//! Read-only OpenBao KV v2 compatibility using the native permission and storage layers.
use std::collections::{BTreeMap, BTreeSet};

use axum::{
  Json, Router,
  extract::{Path, State},
  http::{HeaderMap, Method, StatusCode, Uri, header},
  response::{IntoResponse, Response},
  routing::any,
};
use serde_json::{Value, json};
use sqlx::SqliteConnection;

use crate::{
  http::HttpError,
  models::AuthIdentity,
  modules::{
    common::audit_standalone,
    secrets::{folders, references, repository, service},
  },
  services::{authx::Level, credentials, events::Action},
  state::AppState,
  utils::slug,
};

pub(crate) const PREFIX: &str = "/v1/";

pub(super) fn routes(state: &AppState) -> Router<AppState> {
  let Some(mount) = &state.config.openbao_mount else {
    return Router::new();
  };
  let metadata = format!("{PREFIX}{mount}/metadata");
  Router::new()
    .route(&format!("{PREFIX}{mount}/data/{{*path}}"), any(read))
    .route(&metadata, any(list_root))
    .route(&format!("{metadata}/"), any(list_root))
    .route(&format!("{metadata}/{{*path}}"), any(list))
}

pub(crate) fn error(
  status: StatusCode,
  message: &str,
) -> Response {
  respond(status, json!({"errors":[message]}))
}

fn respond(
  status: StatusCode,
  body: Value,
) -> Response {
  (status, [(header::CACHE_CONTROL, "no-store")], Json(body)).into_response()
}

fn result(response: Result<Value, HttpError>) -> Response {
  match response {
    Ok(data) => respond(StatusCode::OK, json!({"data":data})),
    Err(err) => match err.status {
      StatusCode::UNAUTHORIZED => error(StatusCode::FORBIDDEN, "permission denied"),
      StatusCode::FORBIDDEN | StatusCode::NOT_FOUND => {
        error(StatusCode::NOT_FOUND, "secret path not found")
      }
      StatusCode::BAD_REQUEST => error(StatusCode::BAD_REQUEST, "invalid path or query"),
      StatusCode::METHOD_NOT_ALLOWED => {
        error(StatusCode::METHOD_NOT_ALLOWED, "unsupported operation")
      }
      _ => error(
        StatusCode::INTERNAL_SERVER_ERROR,
        "could not complete the request",
      ),
    },
  }
}

fn missing() -> HttpError {
  HttpError::not_found("OPENBAO_PATH_NOT_FOUND", "Secret path not found.")
}

fn invalid() -> HttpError {
  HttpError::bad_request("OPENBAO_PATH_INVALID", "Invalid path or query.")
}

fn unsupported() -> HttpError {
  HttpError::new(
    StatusCode::METHOD_NOT_ALLOWED,
    "OPENBAO_METHOD",
    "Unsupported operation.",
  )
}

async fn authenticate(
  state: &AppState,
  headers: &HeaderMap,
) -> Result<AuthIdentity, HttpError> {
  let denied = || HttpError::unauthorized("OPENBAO_TOKEN_INVALID", "Permission denied.");
  // OpenBao's Go SDK can send "root" as the explicit namespace.
  if headers
    .get("x-vault-namespace")
    .is_some_and(|ns| !matches!(ns.to_str(), Ok("" | "/" | "root" | "root/")))
  {
    return Err(denied());
  }
  let mut tokens = headers.get_all("x-vault-token").iter();
  let raw = tokens
    .next()
    .and_then(|token| token.to_str().ok())
    .filter(|token| !token.is_empty() && token.len() <= 512)
    .ok_or_else(denied)?;
  if tokens.next().is_some() {
    return Err(denied());
  }
  match credentials::resolve(state, raw, false).await? {
    identity @ (AuthIdentity::Runner { .. } | AuthIdentity::Token { audit: false, .. }) => {
      Ok(identity)
    }
    _ => Err(denied()),
  }
}

struct Location<'a> {
  project: Option<&'a str>,
  environment: Option<&'a str>,
  folder: String,
}

impl<'a> Location<'a> {
  fn parse(
    path: &'a str,
    uri: &Uri,
  ) -> Result<Self, HttpError> {
    let raw = uri.path().to_ascii_lowercase();
    if raw.contains("%2f") || raw.contains("%5c") || raw.contains("//") {
      return Err(invalid());
    }
    let path = path.strip_suffix('/').unwrap_or(path);
    let mut parts = path.splitn(3, '/');
    let project = parts.next().filter(|part| !part.is_empty());
    let environment = parts.next();
    if project.is_some_and(|name| !slug::is_valid(name))
      || environment.is_some_and(|name| !slug::is_valid(name))
    {
      return Err(invalid());
    }
    let folder = match parts.next() {
      Some(path) => {
        let path = format!("/{path}");
        folders::validate(&path).map_err(|_| invalid())?;
        path
      }
      None => "/".to_owned(),
    };
    Ok(Self {
      project,
      environment,
      folder,
    })
  }

  async fn collection(
    &self,
    conn: &mut SqliteConnection,
  ) -> Result<(String, String), HttpError> {
    let (Some(project), Some(environment)) = (self.project, self.environment) else {
      return Err(missing());
    };
    sqlx::query_as(
      "SELECT f.id, e.id FROM secret_folders f JOIN environments e ON e.id=f.environment_id
       JOIN projects p ON p.id=e.project_id WHERE p.name=? AND e.name=? AND f.path=?",
    )
    .bind(project)
    .bind(environment)
    .bind(&self.folder)
    .fetch_optional(conn)
    .await?
    .ok_or_else(missing)
  }
}

async fn read(
  State(state): State<AppState>,
  method: Method,
  headers: HeaderMap,
  uri: Uri,
  Path(path): Path<String>,
) -> Response {
  result(
    async {
      if method != Method::GET {
        return Err(unsupported());
      }
      if uri
        .query()
        .is_some_and(|query| query != "version=0" && !query.is_empty())
      {
        return Err(invalid());
      }
      let identity = authenticate(&state, &headers).await?;
      let location = Location::parse(&path, &uri)?;
      let mut tx = state.db.pool().begin().await?;
      let (id, environment_id) = location.collection(&mut tx).await?;
      let env = folders::authorize(&mut tx, &identity, &id, Level::Read).await?;
      let rows = repository::rows(&mut *tx, &id).await?;
      tx.rollback().await?;
      let mut entries = service::decrypt_rows(&state, &id, &rows)?;
      references::resolve_when_on(&state, &mut entries, &rows);
      let mut metadata = json!({"destroyed":false,"deletion_time":""});
      // A one-key collection can report the actual current version. A folder
      // containing multiple independently versioned values has no KV version.
      if let [row] = rows.as_slice() {
        metadata["version"] = json!(row.version);
        metadata["created_time"] = json!(row.updated_at);
      }
      audit(
        &state,
        &identity,
        Some(&env.project_id),
        Some(&environment_id),
        Some(&id),
        "read",
        entries.len(),
      )
      .await?;
      let data: BTreeMap<_, _> = entries
        .into_iter()
        .map(|entry| (entry.key, entry.value))
        .collect();
      Ok(json!({"data":data,"metadata":metadata}))
    }
    .await,
  )
}

async fn list_root(
  State(state): State<AppState>,
  method: Method,
  headers: HeaderMap,
  uri: Uri,
) -> Response {
  respond_list(state, method, headers, uri, "").await
}

async fn list(
  State(state): State<AppState>,
  method: Method,
  headers: HeaderMap,
  uri: Uri,
  Path(path): Path<String>,
) -> Response {
  respond_list(state, method, headers, uri, &path).await
}

async fn respond_list(
  state: AppState,
  method: Method,
  headers: HeaderMap,
  uri: Uri,
  path: &str,
) -> Response {
  result(
    async {
      if method.as_str() != "LIST" && !(method == Method::GET && uri.query() == Some("list=true")) {
        return Err(unsupported());
      }
      let identity = authenticate(&state, &headers).await?;
      let loc = Location::parse(path, &uri)?;
      let mut tx = state.db.pool().begin().await?;
      let mut keys = BTreeSet::new();
      let scope = if loc.environment.is_some() {
        let (id, environment_id) = loc.collection(&mut tx).await?;
        let env = folders::authorize(&mut tx, &identity, &id, Level::Read).await?;
        let prefix = format!("{}/", loc.folder.trim_end_matches('/'));
        let children: Vec<(String, String)> = sqlx::query_as(
        "SELECT id,path FROM secret_folders WHERE environment_id=? AND substr(path,1,length(?))=?",
      ).bind(&environment_id).bind(&prefix).bind(&prefix).fetch_all(&mut *tx).await?;
        for (child, path) in children {
          let name = &path[prefix.len()..];
          if !name.is_empty() && !name.contains('/') && visible(&mut tx, &identity, &child).await? {
            keys.insert(format!("{name}/"));
          }
        }
        Some((env.project_id, environment_id, id))
      } else {
        let candidates: Vec<(String, String, String)> = sqlx::query_as(
          "SELECT e.id,p.name,e.name FROM environments e JOIN projects p ON p.id=e.project_id
         WHERE (? IS NULL OR p.name=?) AND (? IS NULL OR e.id=?)",
        )
        .bind(loc.project)
        .bind(loc.project)
        .bind(runner_environment(&identity))
        .bind(runner_environment(&identity))
        .fetch_all(&mut *tx)
        .await?;
        for (id, project, environment) in candidates {
          if visible(&mut tx, &identity, &id).await? {
            let name = if loc.project.is_some() {
              environment
            } else {
              project
            };
            keys.insert(format!("{name}/"));
          }
        }
        if loc.project.is_some() && keys.is_empty() {
          return Err(missing());
        }
        None
      };
      tx.rollback().await?;
      let (project, environment, collection) = match &scope {
        Some((p, e, c)) => (Some(p.as_str()), Some(e.as_str()), Some(c.as_str())),
        None => (None, None, None),
      };
      audit(
        &state,
        &identity,
        project,
        environment,
        collection,
        "list",
        keys.len(),
      )
      .await?;
      Ok(json!({"keys":keys}))
    }
    .await,
  )
}

fn runner_environment(identity: &AuthIdentity) -> Option<&str> {
  match identity {
    AuthIdentity::Runner { environment_id, .. } => Some(environment_id),
    _ => None,
  }
}

async fn visible(
  conn: &mut SqliteConnection,
  identity: &AuthIdentity,
  id: &str,
) -> Result<bool, HttpError> {
  match folders::authorize(conn, identity, id, Level::Read).await {
    Ok(_) => Ok(true),
    Err(err) if matches!(err.status, StatusCode::FORBIDDEN | StatusCode::NOT_FOUND) => Ok(false),
    Err(err) => Err(err),
  }
}

#[allow(clippy::too_many_arguments)]
async fn audit(
  state: &AppState,
  identity: &AuthIdentity,
  project: Option<&str>,
  environment: Option<&str>,
  collection: Option<&str>,
  operation: &str,
  count: usize,
) -> Result<(), HttpError> {
  let (actor_id, label) = match identity {
    AuthIdentity::Runner { token_id, .. } => (token_id.as_str(), None),
    AuthIdentity::Token {
      admin_id, email, ..
    } => (admin_id.as_str(), Some(email.as_str())),
    _ => return Err(HttpError::internal()),
  };
  audit_standalone(
    state.db.pool(),
    identity.audit_actor_type(),
    Some(actor_id),
    label,
    Action::SecretRuntimeAccessed,
    project,
    environment,
    Some("openbao"),
    collection,
    json!({"protocol":"openbao_kv_v2","operation":operation,"count":count}),
  )
  .await?;
  Ok(())
}
