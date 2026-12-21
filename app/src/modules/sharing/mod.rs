//! Direct links for signed-in users and expiring, single-use public links.
use std::net::IpAddr;

use axum::{
  Json, Router,
  extract::{DefaultBodyLimit, State},
  http::{HeaderMap, StatusCode, header},
  response::{Html, IntoResponse, Response},
  routing::{get, post},
};
use chrono::{TimeZone, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::SqliteConnection;
use url::{Host, Url};
use utoipa::{OpenApi, ToSchema};

use crate::{
  constants::api,
  http::{HttpError, HttpResponse},
  models::AuthIdentity,
  modules::secrets::{folders, repository, service},
  services::{
    authx::Level,
    change::{Change, Event},
    client_ip, credentials,
    events::Action,
    token,
  },
  state::AppState,
  utils::env_layout::valid_key,
};

mod browser;

const PAGE: &str = "/share/secret";
const SCRIPT: &str = "/share/secret.js";
const STYLES: &str = "/share/secret.css";
const PREFIX: &str = "dpshare_";

pub(super) fn routes(state: &AppState) -> Router<AppState> {
  if !state.config.public_sharing {
    return browser::routes();
  }
  browser::routes().merge(
    Router::new()
      .route(PAGE, get(page))
      .route(SCRIPT, get(script))
      .route(STYLES, get(styles))
      .route(api::SHARE_REDEEM, post(redeem))
      .layer(DefaultBodyLimit::max(1024)),
  )
}

#[derive(OpenApi)]
#[openapi(paths(redeem), components(schemas(Redeem)))]
struct Doc;

pub(super) fn openapi() -> utoipa::openapi::OpenApi {
  let mut spec = Doc::openapi();
  spec.merge(browser::openapi());
  spec
}

fn unavailable() -> HttpError {
  HttpError::not_found("SHARE_UNAVAILABLE", "This link is unavailable.")
}

fn bad_request(message: &str) -> HttpError {
  HttpError::bad_request("SHARE_INVALID", message)
}

fn public_origin(state: &AppState) -> Result<Url, HttpError> {
  let mut url = Url::parse(&state.config.public_url)
    .map_err(|_| bad_request("Configure a valid public HTTPS URL."))?;
  let loopback = match url.host() {
    Some(Host::Domain("localhost")) => true,
    Some(Host::Ipv4(ip)) => IpAddr::V4(ip).is_loopback(),
    Some(Host::Ipv6(ip)) => IpAddr::V6(ip).is_loopback(),
    _ => false,
  };
  if !(url.scheme() == "https" || url.scheme() == "http" && loopback)
    || url.host().is_none()
    || !url.username().is_empty()
    || url.password().is_some()
  {
    return Err(bad_request("Configure a public HTTPS URL."));
  }
  url.set_path("/");
  url.set_query(None);
  url.set_fragment(None);
  Ok(url)
}

fn public_enabled(state: &AppState) -> Result<Url, HttpError> {
  if !state.config.public_sharing {
    return Err(unavailable());
  }
  public_origin(state)
}

async fn resolve_collection(
  conn: &mut SqliteConnection,
  input: &str,
) -> Result<String, HttpError> {
  if let Some((env, folder)) = input.split_once('~') {
    let belongs: bool = sqlx::query_scalar(
      "SELECT EXISTS(SELECT 1 FROM secret_folders WHERE id=? AND environment_id=? AND path<>'/')",
    )
    .bind(folder)
    .bind(env)
    .fetch_one(conn)
    .await?;
    if !belongs {
      return Err(unavailable());
    }
    Ok(folder.to_owned())
  } else {
    Ok(input.to_owned())
  }
}

pub(super) async fn open_link(
  state: &AppState,
  identity: &AuthIdentity,
  collection: &str,
  key: &str,
) -> Result<Value, HttpError> {
  if !state.config.web_ui_enabled || !valid_key(key) {
    return Err(unavailable());
  }
  let mut tx = state.db.pool().begin().await?;
  let id = resolve_collection(&mut tx, collection).await?;
  let env = folders::authorize(&mut tx, identity, &id, Level::Metadata).await?;
  let exists: bool =
    sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM secrets WHERE environment_id=? AND key=?)")
      .bind(&id)
      .bind(key)
      .fetch_one(&mut *tx)
      .await?;
  if !exists {
    return Err(unavailable());
  }
  let folder: String = sqlx::query_scalar("SELECT path FROM secret_folders WHERE id=?")
    .bind(&id)
    .fetch_one(&mut *tx)
    .await?;
  tx.rollback().await?;
  let mut url = public_origin(state)?;
  {
    let mut path = url
      .path_segments_mut()
      .map_err(|()| HttpError::internal())?;
    path
      .clear()
      .extend(["projects", &env.project_name, &env.name]);
    path.extend(folder.split('/').filter(|segment| !segment.is_empty()));
    path.push("secrets");
  }
  url.query_pairs_mut().append_pair("q", key);
  Ok(json!({"url":url.as_str(),"requiresSignIn":true}))
}

#[derive(sqlx::FromRow)]
struct Share {
  id: String,
  issuer_id: String,
  collection_id: String,
  key: String,
  version: i64,
}

fn token_id(identity: &AuthIdentity) -> Result<&str, HttpError> {
  match identity {
    AuthIdentity::Token {
      token_id,
      audit: false,
      ..
    } => Ok(token_id),
    _ => Err(unavailable()),
  }
}

pub(super) async fn create(
  state: &AppState,
  identity: &AuthIdentity,
  collection: &str,
  key: &str,
  minutes: u32,
) -> Result<Value, HttpError> {
  let mut url = public_enabled(state)?;
  if !(1..=60).contains(&minutes) || !valid_key(key) {
    return Err(bad_request(
      "Choose a secret key and a lifetime between 1 and 60 minutes.",
    ));
  }
  let issuer_id = token_id(identity)?;
  let secret = token::generate(PREFIX).map_err(|_| HttpError::internal())?;
  let mut change = Change::begin(state.db.pool()).await?;
  let current_issuer = credentials::personal_in(state, &mut change, None, Some(issuer_id))
    .await?
    .ok_or_else(unavailable)?;
  let id = resolve_collection(&mut change, collection).await?;
  let env = folders::authorize(&mut change, &current_issuer, &id, Level::Write).await?;
  let row = repository::find(&mut *change, &id, key)
    .await?
    .ok_or_else(unavailable)?;
  if row.file.file().is_some() {
    return Err(bad_request(
      "Public sharing is available for text secrets only.",
    ));
  }
  let now = Utc::now().timestamp();
  let expires_at = now + i64::from(minutes) * 60;
  sqlx::query("DELETE FROM secret_shares WHERE expires_at <= ?")
    .bind(now)
    .execute(&mut *change)
    .await?;
  let outstanding: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM secret_shares WHERE issuer_id=?")
    .bind(issuer_id)
    .fetch_one(&mut *change)
    .await?;
  if outstanding >= 100 {
    return Err(bad_request("This token already has 100 active shares."));
  }
  let (actor, label) = crate::extractors::require_account(&current_issuer)?;
  let share_id = token::public_id("shr_");
  sqlx::query("INSERT INTO secret_shares(id,token_hash,issuer_id,collection_id,key,version,expires_at) VALUES(?,?,?,?,?,?,?)")
    .bind(&share_id).bind(token::hash(&secret)).bind(issuer_id).bind(&id).bind(key)
    .bind(row.version).bind(expires_at).execute(&mut *change).await?;
  change
    .record(Event {
      actor_type: current_issuer.audit_actor_type(),
      actor_id: Some(actor),
      actor_label: Some(label),
      action: Action::SecretShareCreated,
      project_id: Some(&env.project_id),
      environment_id: Some(&id),
      resource_type: Some("secret_share"),
      resource_id: Some(&share_id),
      metadata: json!({"key": key, "version":row.version, "expiresAt":expires_at}),
    })
    .await?;
  change.commit().await?;
  url.set_path(PAGE);
  url.set_fragment(Some(&secret));
  let expires_at = Utc
    .timestamp_opt(expires_at, 0)
    .single()
    .ok_or_else(HttpError::internal)?;
  Ok(json!({"url":url.as_str(),"shareId":share_id,"expiresAt":expires_at,"views":1}))
}

pub(super) async fn revoke(
  state: &AppState,
  identity: &AuthIdentity,
  id: &str,
) -> Result<Value, HttpError> {
  let issuer_id = token_id(identity)?;
  let (actor, label) = crate::extractors::require_account(identity)?;
  let mut change = Change::begin(state.db.pool()).await?;
  let collection: String = sqlx::query_scalar(
    "DELETE FROM secret_shares WHERE id=? AND issuer_id=? RETURNING collection_id",
  )
  .bind(id)
  .bind(issuer_id)
  .fetch_optional(&mut *change)
  .await?
  .ok_or_else(unavailable)?;
  change
    .record(Event {
      actor_type: identity.audit_actor_type(),
      actor_id: Some(actor),
      actor_label: Some(label),
      action: Action::SecretShareRevoked,
      project_id: None,
      environment_id: Some(&collection),
      resource_type: Some("secret_share"),
      resource_id: Some(id),
      metadata: json!({}),
    })
    .await?;
  change.commit().await?;
  Ok(json!({"shareId":id,"revoked":true}))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct Redeem {
  token: String,
}

/// Reveal one public share. Available only when public sharing is enabled.
#[utoipa::path(post, path = api::SHARE_REDEEM, tag = "Secret sharing", request_body = Redeem,
  responses((status = 200, description = "Revealed text secret", body = inline(crate::http::HttpResponseFormat<Value>)),
            (status = 404, description = "Share unavailable"),
            (status = 429, description = "Too many redemption attempts")))]
async fn redeem(
  State(state): State<AppState>,
  headers: HeaderMap,
  Json(request): Json<Redeem>,
) -> Result<HttpResponse<Value>, HttpError> {
  let origin = public_enabled(&state)?.origin().ascii_serialization();
  if headers
    .get(header::ORIGIN)
    .is_some_and(|value| value.to_str().ok() != Some(origin.as_str()))
  {
    return Err(HttpError::forbidden(
      "SHARE_ORIGIN_DENIED",
      "Origin is not allowed.",
    ));
  }
  let valid = request.token.strip_prefix(PREFIX).is_some_and(|value| {
    value.len() == 43
      && value
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
  });
  if !valid {
    return Err(unavailable());
  }
  let bucket = format!("public-share:{:?}", client_ip::current());
  let attempt = state
    .rate_limiter
    .reserve_up_to(&bucket, 20)
    .await
    .ok_or_else(|| {
      HttpError::new(
        StatusCode::TOO_MANY_REQUESTS,
        "SHARE_RATE_LIMITED",
        "Too many attempts. Try again later.",
      )
    })?;
  match consume(&state, &request.token).await {
    Ok(data) => {
      attempt.succeed();
      Ok(HttpResponse::ok(data, "SHARE_REDEEMED"))
    }
    Err(error) => {
      if error.status.is_client_error() {
        attempt.fail();
      } else {
        attempt.release();
      }
      Err(error)
    }
  }
}

async fn consume(
  state: &AppState,
  raw: &str,
) -> Result<Value, HttpError> {
  // The write lock serializes permission revalidation, consumption, and audit.
  // No competing request can receive the value after this transaction commits.
  let mut change = Change::begin(state.db.pool()).await?;
  let share: Option<Share> = sqlx::query_as("DELETE FROM secret_shares WHERE token_hash=? AND expires_at > ? RETURNING id, issuer_id, collection_id, key, version")
    .bind(token::hash(raw)).bind(Utc::now().timestamp())
    .fetch_optional(&mut *change).await?;
  let Some(share) = share else {
    return browser::consume(state, change, raw).await;
  };
  let issuer = credentials::personal_in(state, &mut change, None, Some(&share.issuer_id))
    .await
    .map_err(hide_denied)?
    .ok_or_else(unavailable)?;
  let env = folders::authorize(&mut change, &issuer, &share.collection_id, Level::Write)
    .await
    .map_err(hide_denied)?;
  let row = repository::find(&mut *change, &share.collection_id, &share.key)
    .await?
    .filter(|row| row.version == share.version)
    .ok_or_else(unavailable)?;
  let value = service::decrypt_row(state, &share.collection_id, &row)?;
  change
    .record(Event {
      actor_type: "public_share",
      actor_id: None,
      actor_label: None,
      action: Action::SecretShareRedeemed,
      project_id: Some(&env.project_id),
      environment_id: Some(&share.collection_id),
      resource_type: Some("secret_share"),
      resource_id: Some(&share.id),
      metadata: json!({"issuerId":share.issuer_id,"version":share.version}),
    })
    .await?;
  change.commit().await?;
  Ok(json!({"key":share.key,"value":value.as_str()}))
}

fn hide_denied(error: HttpError) -> HttpError {
  if error.status.is_client_error() {
    unavailable()
  } else {
    error
  }
}

async fn page() -> Response {
  ([
    (header::CACHE_CONTROL,"no-store"),
    (header::CONTENT_SECURITY_POLICY,"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"),
  ], Html(include_str!("page.html"))).into_response()
}

async fn script() -> impl IntoResponse {
  (
    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
    include_str!("page.js"),
  )
}

async fn styles() -> impl IntoResponse {
  (
    [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
    include_str!("page.css"),
  )
}
