use super::{
  error::RuntimeError,
  model::{RuntimeSecretsQuery, RuntimeSnapshot},
  service::{self, RuntimeSecrets},
};
use crate::{
  http::{HttpError, HttpResponse, HttpResponseFormat},
  models::AuthIdentity,
  state::AppState,
};
use axum::{
  extract::{Query, State},
  http::{HeaderMap, HeaderValue, StatusCode, header},
  response::{IntoResponse, Response},
};

/// Fetch runtime secrets
///
/// Return every secret of the runner token's environment. The token decides
/// the environment; `reference` only checks it. Send the last `ETag` back
/// as `If-None-Match` to get `304 Not Modified` while nothing has changed;
/// a 304 decrypts nothing and writes no audit event.
#[utoipa::path(
  get,
  path = crate::constants::api::runtime::SECRETS,
  tag = "runtime",
  security(("bearerAuth" = [])),
  params(RuntimeSecretsQuery, ("If-None-Match" = Option<String>, Header, description = "The ETag from an earlier response")),
  responses(
    (status = 200, description = "Runtime secrets fetched", body = inline(HttpResponseFormat<RuntimeSnapshot>), headers(("ETag" = String, description = "Changes with the revision or a rename of the project or environment"))),
    (status = 304, description = "Nothing changed since the ETag in If-None-Match", headers(("ETag" = String, description = "The current ETag"))),
    (status = 401, description = "The runner token is missing, revoked or expired", body = crate::http::ErrorBody),
    (status = 403, description = "The credential is not a runner token, or reference names another environment", body = crate::http::ErrorBody),
  ),
)]
pub async fn secrets(
  State(state): State<AppState>,
  identity: AuthIdentity,
  Query(query): Query<RuntimeSecretsQuery>,
  headers: HeaderMap,
) -> Result<Response, RuntimeError> {
  respond(state, identity, query, headers, None).await
}
/// Read one explicitly granted folder with a runner token.
#[utoipa::path(get,path=crate::constants::api::runtime::FOLDER,tag="runtime",
 security(("bearerAuth"=[])),params(RuntimeSecretsQuery,("X-Dopbase-Folder"=String,Header)),
 responses((status=200,description="Folder runtime snapshot",body=inline(HttpResponseFormat<RuntimeSnapshot>)),(status=304,description="Unchanged")))]
pub async fn folder(
  State(state): State<AppState>,
  identity: AuthIdentity,
  Query(query): Query<RuntimeSecretsQuery>,
  headers: HeaderMap,
) -> Result<Response, RuntimeError> {
  let folder = headers
    .get("x-dopbase-folder")
    .and_then(|v| v.to_str().ok())
    .filter(|s| s.starts_with("fld_"))
    .ok_or_else(|| HttpError::bad_request("FOLDER_INVALID", "Supply a folder ID."))?
    .to_string();
  respond(state, identity, query, headers, Some(folder)).await
}
async fn respond(
  state: AppState,
  identity: AuthIdentity,
  query: RuntimeSecretsQuery,
  headers: HeaderMap,
  folder: Option<String>,
) -> Result<Response, RuntimeError> {
  let if_none_match = headers
    .get(header::IF_NONE_MATCH)
    .and_then(|value| value.to_str().ok());
  Ok(
    match service::secrets(
      &state,
      &identity,
      query.reference.as_deref(),
      if_none_match,
      folder.as_deref(),
    )
    .await?
    {
      RuntimeSecrets::Unchanged { tag } => {
        (StatusCode::NOT_MODIFIED, [(header::ETAG, etag(&tag)?)]).into_response()
      }
      RuntimeSecrets::Fetched { tag, snapshot } => {
        HttpResponse::ok(snapshot, "RUNTIME_SECRETS_FETCHED")
          .with_header(header::ETAG, etag(&tag)?)
          .into_response()
      }
    },
  )
}

fn etag(tag: &str) -> Result<HeaderValue, HttpError> {
  HeaderValue::from_str(&format!("\"{tag}\"")).map_err(|_| HttpError::internal())
}
