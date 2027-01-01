//! Collection IDs are immutable encryption contexts. Only paths move.
use crate::{
  extractors::{require_metadata_access, require_mutation, require_person},
  http::{HttpError, HttpResponse},
  models::AuthIdentity,
  modules::{
    common,
    environments::{model::EnvironmentResponse, service::authorize_in},
  },
  services::{authx::Level, change::Change, events::Action},
  state::AppState,
};
use axum::{
  Json,
  extract::{Path, Query, State},
  http::HeaderMap,
};
use serde::{Deserialize, Serialize};
use sqlx::SqliteConnection;
use std::fmt::Write as _;

fn invalid() -> HttpError {
  HttpError::bad_request(
    "FOLDER_INVALID",
    "Use a canonical absolute path, an existing parent and a valid operation.",
  )
}
fn missing() -> HttpError {
  HttpError::not_found("FOLDER_NOT_FOUND", "Folder not found.")
}
fn denied() -> HttpError {
  HttpError::forbidden("FOLDER_DENIED", "This credential cannot access the folder.")
}

#[derive(sqlx::FromRow, Serialize, utoipa::ToSchema)]
pub struct Folder {
  pub(crate) id: String,
  pub(crate) path: String,
  #[sqlx(skip)]
  level: Level,
  #[sqlx(skip)]
  #[serde(skip_serializing_if = "Option::is_none")]
  keys: Option<Vec<String>>,
  #[sqlx(skip)]
  /// Present with includeCanonicalNames on recursive key lookups.
  #[serde(rename = "keyEntries", skip_serializing_if = "Option::is_none")]
  key_entries: Option<Vec<CanonicalKeyEntry>>,
}

#[derive(Serialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct CanonicalKeyEntry {
  key: String,
  canonical_name: String,
}

#[derive(Default, Deserialize)]
pub struct FolderQuery {
  #[serde(rename = "keysUnder")]
  keys_under: Option<String>,
  #[serde(default, rename = "includeSelf")]
  include_self: bool,
  #[serde(default, rename = "includeCanonicalNames")]
  include_canonical_names: bool,
}

pub async fn owner(
  state: &AppState,
  id: &str,
) -> Result<String, HttpError> {
  if !id.starts_with("fld_") {
    return Ok(id.into());
  }
  sqlx::query_scalar("SELECT environment_id FROM secret_folders WHERE id=?")
    .bind(id)
    .fetch_optional(state.db.pool())
    .await?
    .ok_or_else(missing)
}

// Folder grants only narrow environment reach. Personal tokens need both
// the account grant and a grant to the specific token.
async fn effective(
  conn: &mut SqliteConnection,
  identity: &AuthIdentity,
  id: &str,
  level: Level,
) -> Result<Level, HttpError> {
  let mut result = level;
  let nested = id.starts_with("fld_");
  let mut subjects = Vec::new();
  match identity {
    AuthIdentity::Admin { admin_id, .. } if level < Level::Manage => {
      subjects.push(format!("account:{admin_id}"))
    }
    AuthIdentity::Admin { .. } => {}
    AuthIdentity::Token {
      admin_id,
      token_id,
      owner_id,
      ..
    } => {
      subjects.push(format!("account:{admin_id}"));
      subjects.push(format!("token:{token_id}"));
      if let Some(owner) = owner_id {
        subjects.push(format!("account:{owner}"))
      }
    }
    AuthIdentity::Runner { token_id, .. } => subjects.push(format!("runner:{token_id}")),
  }
  for subject in subjects {
    result = result.min(subject_cap(conn, id, &subject, nested).await?);
  }
  Ok(result)
}

async fn subject_cap(
  conn: &mut SqliteConnection,
  id: &str,
  subject: &str,
  nested: bool,
) -> Result<Level, HttpError> {
  let cap: Option<String> =
    sqlx::query_scalar("SELECT level FROM folder_access WHERE folder_id=? AND subject=?")
      .bind(id)
      .bind(subject)
      .fetch_optional(conn)
      .await?;
  Ok(match cap {
    Some(value) => Level::parse(&value).unwrap_or_default(),
    None if nested => Level::None,
    None => Level::ProjectManager,
  })
}

pub(crate) async fn account_level(
  conn: &mut SqliteConnection,
  account_id: &str,
  id: &str,
  level: Level,
) -> Result<Level, HttpError> {
  if level >= Level::Manage {
    return Ok(level);
  }
  let cap = subject_cap(
    conn,
    id,
    &format!("account:{account_id}"),
    id.starts_with("fld_"),
  )
  .await?;
  Ok(level.min(cap))
}

pub async fn authorize(
  conn: &mut SqliteConnection,
  identity: &AuthIdentity,
  id: &str,
  needed: Level,
) -> Result<EnvironmentResponse, HttpError> {
  let parent: String = if id.starts_with("fld_") {
    sqlx::query_scalar("SELECT environment_id FROM secret_folders WHERE id=?")
      .bind(id)
      .fetch_optional(&mut *conn)
      .await?
      .ok_or_else(missing)?
  } else {
    id.into()
  };
  let (mut env, _) = authorize_in(conn, identity, &parent, needed).await?;
  env.level = effective(conn, identity, id, env.level).await?;
  if env.level < needed {
    return Err(denied());
  }
  env.id = id.into();
  Ok(env)
}

fn canonical_name(
  project: &str,
  environment: &str,
  folder: &str,
  key: &str,
) -> String {
  let mut name = String::new();
  let segments = [project, environment]
    .into_iter()
    .chain(folder.trim_start_matches('/').split_terminator('/'))
    .chain(std::iter::once(key));
  for (index, segment) in segments.enumerate() {
    if index > 0 {
      name.push_str("__");
    }
    for byte in segment.bytes() {
      match byte {
        b'-' => name.push_str("_D_"),
        b'_' => name.push_str("_U_"),
        b'.' => name.push_str("_P_"),
        b if b.is_ascii_alphanumeric() => name.push(char::from(b)),
        b => write!(name, "_X{b:02X}_").expect("writing to a String cannot fail"),
      }
    }
  }
  name
}

/// List visible folders. With keysUnder, return only accessible descendants
/// of that folder, including key names but never values or versions.
#[utoipa::path(get,path=crate::constants::api::secrets::FOLDERS,tag="secrets",
 security(("bearerAuth"=[]),("cookieAuth"=[])),params(("environment_id"=String,Path),("keysUnder"=Option<String>,Query,description="Parent folder ID for recursive key lookup"),("includeSelf"=Option<bool>,Query,description="Include the selected folder with keysUnder"),("includeCanonicalNames"=Option<bool>,Query,description="Include keyEntries with a canonicalName for each key returned by keysUnder")),
 responses((status=200,description="Visible folders",body=inline(crate::http::HttpResponseFormat<Vec<Folder>>))))]
pub async fn list(
  State(state): State<AppState>,
  identity: AuthIdentity,
  Path(env): Path<String>,
  Query(query): Query<FolderQuery>,
) -> Result<HttpResponse<Vec<Folder>>, HttpError> {
  let visible = list_for(&state, &identity, &env, query).await?;
  Ok(HttpResponse::ok(visible, "FOLDERS_FETCHED"))
}

pub(crate) async fn list_for(
  state: &AppState,
  identity: &AuthIdentity,
  env: &str,
  query: FolderQuery,
) -> Result<Vec<Folder>, HttpError> {
  if query.keys_under.is_some() {
    require_metadata_access(identity)?;
  }
  let mut tx = state.db.pool().begin().await?;
  let (environment, _) = authorize_in(&mut tx, identity, env, Level::Metadata).await?;
  let rows = sqlx::query_as::<_, Folder>(
    "SELECT id,path FROM secret_folders WHERE environment_id=? ORDER BY path",
  )
  .bind(env)
  .fetch_all(&mut *tx)
  .await?;
  let mut visible = Vec::new();
  for mut folder in rows {
    folder.level = effective(&mut tx, identity, &folder.id, environment.level).await?;
    if folder.level >= Level::Metadata {
      visible.push(folder)
    }
  }
  if let Some(parent) = query.keys_under {
    // Resolve the path and check every grant in the same snapshot as the keys.
    // A trailing slash keeps /app separate from /apple, even with SQL wildcards.
    let base = visible
      .iter()
      .find(|f| f.id == parent)
      .ok_or_else(missing)?;
    let prefix = format!("{}/", base.path.trim_end_matches('/'));
    visible.retain(|f| {
      if f.id == parent {
        query.include_self
      } else {
        f.path.starts_with(&prefix)
      }
    });
    for chunk in visible.chunks_mut(500) {
      let mut sql = sqlx::QueryBuilder::<sqlx::Sqlite>::new(
        "SELECT environment_id, key FROM secrets WHERE environment_id IN (",
      );
      let mut ids = sql.separated(",");
      for folder in chunk.iter() {
        ids.push_bind(&folder.id);
      }
      sql.push(") ORDER BY key");
      let rows = sql
        .build_query_as::<(String, String)>()
        .fetch_all(&mut *tx)
        .await?;
      let mut grouped = std::collections::HashMap::<String, Vec<String>>::new();
      for (id, key) in rows {
        grouped.entry(id).or_default().push(key);
      }
      for folder in chunk {
        let keys = grouped.remove(&folder.id).unwrap_or_default();
        if query.include_canonical_names {
          folder.key_entries = Some(
            keys
              .iter()
              .map(|key| CanonicalKeyEntry {
                key: key.clone(),
                canonical_name: canonical_name(
                  &environment.project_name,
                  &environment.name,
                  &folder.path,
                  key,
                ),
              })
              .collect(),
          );
        }
        folder.keys = Some(keys);
      }
    }
  }
  Ok(visible)
}

#[derive(Deserialize, Serialize, utoipa::ToSchema)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
pub enum Operation {
  Create {
    path: String,
  },
  Move {
    path: String,
    to: String,
  },
  Delete {
    path: String,
  },
  Access {
    path: String,
    subject: String,
    level: Level,
  },
}
pub(crate) fn validate(path: &str) -> Result<(), HttpError> {
  if path.len() > 1024
    || !path.starts_with('/')
    || path[1..].split('/').any(|s| {
      s.is_empty()
        || s == "."
        || s == ".."
        || s.trim() != s
        || s.contains('\\')
        || s.chars().any(char::is_control)
    })
  {
    return Err(invalid());
  }
  Ok(())
}
async fn find(
  conn: &mut SqliteConnection,
  env: &str,
  path: &str,
) -> Result<String, HttpError> {
  sqlx::query_scalar("SELECT id FROM secret_folders WHERE environment_id=? AND path=?")
    .bind(env)
    .bind(path)
    .fetch_optional(conn)
    .await?
    .ok_or_else(missing)
}
async fn destination(
  conn: &mut SqliteConnection,
  env: &str,
  path: &str,
) -> Result<(), HttpError> {
  validate(path)?;
  let (parent, _) = path.rsplit_once('/').ok_or_else(invalid)?;
  find(conn, env, if parent.is_empty() { "/" } else { parent }).await?;
  let exists: bool = sqlx::query_scalar(
    "SELECT EXISTS(SELECT 1 FROM secret_folders WHERE environment_id=? AND path=?)",
  )
  .bind(env)
  .bind(path)
  .fetch_one(conn)
  .await?;
  if exists {
    return Err(HttpError::conflict(
      "FOLDER_EXISTS",
      "The destination already exists.",
    ));
  }
  Ok(())
}

/// Create, move, delete or set access on a folder.
#[utoipa::path(post,path=crate::constants::api::secrets::FOLDERS,tag="secrets",request_body=Operation,
 security(("bearerAuth"=[]),("cookieAuth"=[])),params(("environment_id"=String,Path)),
 responses((status=200,description="Changed folder ID"),(status=409,description="Folder exists or is not empty")))]
pub async fn change(
  State(state): State<AppState>,
  headers: HeaderMap,
  identity: AuthIdentity,
  Path(env): Path<String>,
  Json(op): Json<Operation>,
) -> Result<HttpResponse<serde_json::Value>, HttpError> {
  require_mutation(&identity, &headers)?;
  let (actor, label) = require_person(&identity)?;
  let mut tx = Change::begin(state.db.pool()).await?;
  let (environment, _) = authorize_in(&mut tx, &identity, &env, Level::Manage).await?;
  let id = match &op {
    Operation::Create { path } => {
      destination(&mut tx, &env, path).await?;
      sqlx::query_scalar::<_, String>(
        "INSERT INTO secret_folders(id,environment_id,path)
         VALUES('fld_'||lower(hex(randomblob(16))),?,?) RETURNING id",
      )
      .bind(&env)
      .bind(path)
      .fetch_one(&mut *tx)
      .await?
    }
    Operation::Move { path, to } => {
      validate(path)?;
      if to.starts_with(&format!("{path}/")) {
        return Err(invalid());
      }
      let id = find(&mut tx, &env, path).await?;
      destination(&mut tx, &env, to).await?;
      // Compare literal prefixes, including when a name contains % or _.
      let paths: Vec<(String, String)> = sqlx::query_as(
        "SELECT id,path FROM secret_folders
        WHERE environment_id=? AND (path=? OR instr(path,?||'/')=1)",
      )
      .bind(&env)
      .bind(path)
      .bind(path)
      .fetch_all(&mut *tx)
      .await?;
      for (child, old) in paths {
        let new = format!("{to}{}", &old[path.len()..]);
        validate(&new)?;
        sqlx::query("UPDATE secret_folders SET path=? WHERE id=?")
          .bind(new)
          .bind(child)
          .execute(&mut *tx)
          .await?;
      }
      id
    }
    Operation::Delete { path } => {
      validate(path)?;
      let id = find(&mut tx, &env, path).await?;
      let n = sqlx::query(
        "DELETE FROM secret_folders WHERE id=?1
         AND NOT EXISTS(SELECT 1 FROM secrets WHERE environment_id=?1)
         AND NOT EXISTS(SELECT 1 FROM secret_folders WHERE environment_id=?2 AND instr(path,?3||'/')=1)",
      )
      .bind(&id).bind(&env).bind(path).execute(&mut *tx).await?.rows_affected();
      if n == 0 {
        return Err(HttpError::conflict(
          "FOLDER_NOT_EMPTY",
          "Remove child folders and secrets first.",
        ));
      }
      id
    }
    Operation::Access {
      path,
      subject,
      level,
    } => {
      let id = find(&mut tx, &env, path).await?;
      if *level > Level::Write
        || !matches!(subject.split_once(':'),Some(("account"|"token"|"runner",s)) if !s.is_empty() && s.len()<=128)
      {
        return Err(invalid());
      }
      let (kind, principal) = subject.split_once(':').ok_or_else(invalid)?;
      let lookup = match kind {
        "account" => "SELECT EXISTS(SELECT 1 FROM accounts WHERE id=?1)",
        "token" => "SELECT EXISTS(SELECT 1 FROM personal_tokens WHERE id=?1)",
        "runner" => "SELECT EXISTS(SELECT 1 FROM runner_tokens WHERE id=?1 AND environment_id=?2)",
        _ => return Err(invalid()),
      };
      let mut query = sqlx::query_scalar::<_, bool>(lookup).bind(principal);
      if kind == "runner" {
        query = query.bind(&env)
      }
      if !query.fetch_one(&mut *tx).await? {
        return Err(invalid());
      }
      sqlx::query(
        "INSERT INTO folder_access VALUES(?,?,?)
         ON CONFLICT(folder_id,subject) DO UPDATE SET level=excluded.level",
      )
      .bind(&id)
      .bind(subject)
      .bind(level.as_str())
      .execute(&mut *tx)
      .await?;
      id
    }
  };
  common::audit(
    &mut tx,
    identity.audit_actor_type(),
    Some(actor),
    Some(label),
    Action::FolderChanged,
    Some(&environment.project_id),
    Some(&env),
    Some("folder"),
    Some(&id),
    serde_json::json!(op),
  )
  .await?;
  tx.commit().await?;
  Ok(HttpResponse::ok(
    serde_json::json!({"id":id}),
    "FOLDER_CHANGED",
  ))
}

/// CLI selectors also carry the expected environment to prevent a stale
/// folder selection from redirecting a write to a different environment.
pub async fn selected(
  state: &AppState,
  id: String,
) -> Result<String, HttpError> {
  if let Some((env, folder)) = id.split_once('~') {
    if !folder.starts_with("fld_") || owner(state, folder).await? != env {
      return Err(denied());
    }
    return Ok(folder.into());
  }
  Ok(id)
}
