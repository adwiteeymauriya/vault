use super::{
  PAGE, PREFIX, bad_request, hide_denied, public_enabled, resolve_collection, unavailable,
};
use axum::{
  Json, Router,
  extract::{Path, State},
  http::HeaderMap,
  routing::{delete, get},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use utoipa::{OpenApi, ToSchema};

use crate::{
  constants::api,
  extractors::{require_browser, require_mutation, require_recent_browser_auth},
  http::{HttpError, HttpResponse},
  models::AuthIdentity,
  modules::secrets::{folders, repository, service},
  services::{
    access::Reach,
    authx::{self, Level, SignIn},
    change::{Change, Event},
    crypto::EncryptedValue,
    events::Action,
    token,
  },
  state::AppState,
  utils::env_layout::valid_key,
};

const MAX_MINUTES: i64 = 7 * 24 * 60;
const MAX_VIEWS: u32 = 100;
const MAX_TEXT_BYTES: usize = 64 * 1024;

pub(super) fn routes() -> Router<AppState> {
  Router::new()
    .route(api::SHARES, get(list).post(create))
    .route(api::SHARE_ITEM, delete(revoke))
}

#[derive(OpenApi)]
#[openapi(paths(list, create, revoke), components(schemas(Create, Source)))]
struct Doc;

pub(super) fn openapi() -> utoipa::openapi::OpenApi {
  Doc::openapi()
}

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Create {
  #[schema(value_type = String, format = DateTime)]
  expires_at: DateTime<Utc>,
  views: u32,
  source: Source,
}

#[derive(Deserialize, ToSchema)]
#[serde(
  tag = "kind",
  rename_all = "snake_case",
  rename_all_fields = "camelCase",
  deny_unknown_fields
)]
enum Source {
  Text { title: String, value: String },
  Saved { collection_id: String, key: String },
}

#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
  id: String,
  title: String,
  expires_at: i64,
  views: u32,
  remaining: u32,
}

#[utoipa::path(get, path = api::SHARES, tag = "Secret sharing", security(("cookieAuth" = [])),
 responses((status = 200, description = "Browser share settings and the signed-in person's active shares")))]
async fn list(
  State(state): State<AppState>,
  identity: AuthIdentity,
) -> Result<HttpResponse<Value>, HttpError> {
  let (account, _) = require_browser(&identity)?;
  let enabled = super::public_enabled(&state).is_ok();
  let shares: Vec<Summary> = sqlx::query_as("SELECT id,title,expires_at,views,remaining FROM browser_secret_shares WHERE owner_id=? AND expires_at>? AND remaining>0 ORDER BY expires_at,id")
    .bind(account).bind(Utc::now().timestamp()).fetch_all(state.db.pool()).await?;
  Ok(HttpResponse::ok(
    json!({"enabled":enabled,"maxMinutes":MAX_MINUTES,"maxViews":MAX_VIEWS,"shares":shares}),
    "SHARES_LISTED",
  ))
}

#[utoipa::path(post, path = api::SHARES, tag = "Secret sharing", security(("cookieAuth" = [], "csrfHeader" = [])),
 request_body = Create, responses((status = 201, description = "Public link created")))]
async fn create(
  State(state): State<AppState>,
  identity: AuthIdentity,
  headers: HeaderMap,
  Json(request): Json<Create>,
) -> Result<HttpResponse<Value>, HttpError> {
  let (account, label) = require_browser(&identity)?;
  require_mutation(&identity, &headers)?;
  require_recent_browser_auth(&state, &identity)?;
  let mut public_url = public_enabled(&state)?;
  let mut change = Change::begin(state.db.pool()).await?;
  let now = Utc::now().timestamp();
  let expiry = request.expires_at.timestamp();
  if expiry <= now || expiry > now + MAX_MINUTES * 60 || !(1..=MAX_VIEWS).contains(&request.views) {
    return Err(bad_request(
      "Choose an expiration in the next 7 days and a limit of 1 to 100 views.",
    ));
  }
  let access = authx::load_access(&mut change, account, &state.config.features)
    .await?
    .ok_or_else(unavailable)?;
  let mut checked = identity.clone();
  if let AuthIdentity::Admin {
    access: current, ..
  } = &mut checked
  {
    *current = access;
  }
  sqlx::query("DELETE FROM browser_secret_shares WHERE expires_at <= ?")
    .bind(now)
    .execute(&mut *change)
    .await?;
  let count: i64 =
    sqlx::query_scalar("SELECT COUNT(*) FROM browser_secret_shares WHERE owner_id=?")
      .bind(account)
      .fetch_one(&mut *change)
      .await?;
  if count >= 100 {
    return Err(bad_request(
      "Revoke an existing share before creating another.",
    ));
  }

  let id = token::public_id("shr_");
  let raw = token::generate(PREFIX).map_err(|_| HttpError::internal())?;
  let hash = token::hash(&raw);
  let (title, project, collection) = match request.source {
    Source::Text { title, value } => {
      let value = zeroize::Zeroizing::new(value);
      let title = title.trim();
      if title.is_empty()
        || title.len() > 96
        || title.chars().any(char::is_control)
        || value.is_empty()
        || value.len() > MAX_TEXT_BYTES
      {
        return Err(bad_request(
          "Enter a title up to 96 bytes and text up to 64 KiB.",
        ));
      }
      let encrypted = state
        .crypto
        .encrypt(value.as_bytes(), &id, title, 1)
        .map_err(|_| HttpError::internal())?;
      sqlx::query("INSERT INTO browser_secret_shares (id,token_hash,owner_id,title,expires_at,views,remaining,ciphertext,value_nonce,wrapped_key,key_nonce) VALUES(?1,?2,?3,?4,?5,?6,?6,?7,?8,?9,?10)")
        .bind(&id).bind(&hash).bind(account).bind(title).bind(expiry).bind(request.views)
        .bind(encrypted.ciphertext).bind(encrypted.value_nonce).bind(encrypted.wrapped_key).bind(encrypted.key_nonce).execute(&mut *change).await?;
      (title.to_owned(), None, None)
    }
    Source::Saved { collection_id, key } => {
      if !valid_key(&key) {
        return Err(bad_request("Choose a valid key."));
      }
      let collection = resolve_collection(&mut change, &collection_id).await?;
      let env = folders::authorize(&mut change, &checked, &collection, Level::Write).await?;
      let row = repository::find(&mut *change, &collection, &key)
        .await?
        .ok_or_else(unavailable)?;
      if row.file.file().is_some() {
        return Err(bad_request("Public sharing supports text only."));
      }
      sqlx::query("INSERT INTO browser_secret_shares (id,token_hash,owner_id,title,expires_at,views,remaining,collection_id,secret_key,version) VALUES(?1,?2,?3,?4,?5,?6,?6,?7,?4,?8)")
        .bind(&id).bind(&hash).bind(account).bind(&key).bind(expiry).bind(request.views)
        .bind(&collection).bind(row.version).execute(&mut *change).await?;
      (key, Some(env.project_id), Some(collection))
    }
  };
  change
    .record(Event {
      actor_type: identity.audit_actor_type(),
      actor_id: Some(account),
      actor_label: Some(label),
      action: Action::SecretShareCreated,
      project_id: project.as_deref(),
      environment_id: collection.as_deref(),
      resource_type: Some("secret_share"),
      resource_id: Some(&id),
      metadata: json!({"expiresAt":expiry,"views":request.views}),
    })
    .await?;
  change.commit().await?;
  public_url.set_path(PAGE);
  public_url.set_fragment(Some(&raw));
  Ok(HttpResponse::created(
    json!({"url":public_url.as_str(),"share":{"id":id,"title":title,"expiresAt":expiry,"views":request.views,"remaining":request.views}}),
    "SHARE_CREATED",
  ))
}

#[utoipa::path(delete, path = api::SHARE_ITEM, tag = "Secret sharing", security(("cookieAuth" = [], "csrfHeader" = [])),
 params(("id"=String,Path)), responses((status = 200, description = "Share revoked")))]
async fn revoke(
  State(state): State<AppState>,
  identity: AuthIdentity,
  headers: HeaderMap,
  Path(id): Path<String>,
) -> Result<HttpResponse<Value>, HttpError> {
  let (account, label) = require_browser(&identity)?;
  require_mutation(&identity, &headers)?;
  let mut change = Change::begin(state.db.pool()).await?;
  let result = sqlx::query("DELETE FROM browser_secret_shares WHERE id=? AND owner_id=?")
    .bind(&id)
    .bind(account)
    .execute(&mut *change)
    .await?;
  if result.rows_affected() == 0 {
    return Err(unavailable());
  }
  change
    .record(Event {
      actor_type: identity.audit_actor_type(),
      actor_id: Some(account),
      actor_label: Some(label),
      action: Action::SecretShareRevoked,
      project_id: None,
      environment_id: None,
      resource_type: Some("secret_share"),
      resource_id: Some(&id),
      metadata: json!({}),
    })
    .await?;
  change.commit().await?;
  Ok(HttpResponse::done("SHARE_REVOKED"))
}

#[derive(sqlx::FromRow)]
struct Claim {
  id: String,
  owner_id: String,
  title: String,
  remaining: u32,
  collection_id: Option<String>,
  secret_key: Option<String>,
  version: Option<i64>,
  ciphertext: Option<Vec<u8>>,
  value_nonce: Option<Vec<u8>>,
  wrapped_key: Option<Vec<u8>>,
  key_nonce: Option<Vec<u8>>,
}

pub(super) async fn consume(
  state: &AppState,
  mut change: Change,
  raw: &str,
) -> Result<Value, HttpError> {
  let share: Claim = sqlx::query_as("UPDATE browser_secret_shares SET remaining=remaining-1 WHERE token_hash=? AND expires_at>? AND remaining>0 RETURNING id,owner_id,title,remaining,collection_id,secret_key,version,ciphertext,value_nonce,wrapped_key,key_nonce")
    .bind(token::hash(raw)).bind(Utc::now().timestamp()).fetch_optional(&mut *change).await?.ok_or_else(unavailable)?;
  let access = authx::load_access(&mut change, &share.owner_id, &state.config.features)
    .await?
    .filter(|access| access.sign_in == SignIn::Interactive)
    .ok_or_else(unavailable)?;
  let (value, project) = if let (Some(collection), Some(key), Some(version)) =
    (&share.collection_id, &share.secret_key, share.version)
  {
    let (environment, project): (String,String) = sqlx::query_as("SELECT e.id,e.project_id FROM secret_folders f JOIN environments e ON e.id=f.environment_id WHERE f.id=?")
      .bind(collection).fetch_optional(&mut *change).await?.ok_or_else(unavailable)?;
    let reach = Reach::of_account(&mut change, &share.owner_id, &access).await?;
    let level = reach.environment(&environment).ok_or_else(unavailable)?;
    let level = folders::account_level(&mut change, &share.owner_id, collection, level)
      .await
      .map_err(hide_denied)?;
    if level < Level::Write {
      return Err(unavailable());
    }
    let version = repository::find(&mut *change, collection, key)
      .await?
      .filter(|row| row.version == version)
      .ok_or_else(unavailable)?;
    (
      service::decrypt_row(state, collection, &version)?,
      Some(project),
    )
  } else {
    let (Some(ciphertext), Some(value_nonce), Some(wrapped_key), Some(key_nonce)) = (
      share.ciphertext,
      share.value_nonce,
      share.wrapped_key,
      share.key_nonce,
    ) else {
      return Err(HttpError::internal());
    };
    let clear = state
      .crypto
      .decrypt(
        &EncryptedValue {
          ciphertext,
          value_nonce,
          wrapped_key,
          key_nonce,
        },
        &share.id,
        &share.title,
        1,
      )
      .map_err(|_| HttpError::internal())?;
    (
      String::from_utf8(clear.to_vec()).map_err(|_| HttpError::internal())?,
      None,
    )
  };
  if share.remaining == 0 {
    sqlx::query("DELETE FROM browser_secret_shares WHERE id=?")
      .bind(&share.id)
      .execute(&mut *change)
      .await?;
  }
  change
    .record(Event {
      actor_type: "public_share",
      actor_id: None,
      actor_label: None,
      action: Action::SecretShareRedeemed,
      project_id: project.as_deref(),
      environment_id: share.collection_id.as_deref(),
      resource_type: Some("secret_share"),
      resource_id: Some(&share.id),
      metadata: json!({"remainingViews":share.remaining}),
    })
    .await?;
  change.commit().await?;
  Ok(json!({"key":share.title,"value":value,"remainingViews":share.remaining}))
}
