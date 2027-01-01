//! Stateless MCP Streamable HTTP backed by the existing secret metadata service.
use axum::{
  Json, Router,
  extract::{DefaultBodyLimit, State},
  http::{HeaderMap, StatusCode, header},
  response::{IntoResponse, Response},
  routing::post,
};
use serde::Deserialize;
use serde_json::{Value, json};
use url::Url;
use utoipa::OpenApi;

use crate::{
  extractors::require_metadata_access,
  http::HttpError,
  models::AuthIdentity,
  modules::{
    secrets::{folders, service},
    sharing,
  },
  state::AppState,
};

const PROTOCOL: &str = "2025-11-25";
const SUPPORTED_PROTOCOLS: &[&str] = &[PROTOCOL, "2025-06-18", "2025-03-26"];

pub(super) fn routes() -> Router<AppState> {
  Router::new().route(
    crate::constants::api::MCP,
    post(handle).layer(DefaultBodyLimit::max(16 * 1024)),
  )
}

#[derive(OpenApi)]
#[openapi(paths(handle))]
struct Doc;

pub(super) fn openapi() -> utoipa::openapi::OpenApi {
  Doc::openapi()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SecretArguments {
  collection_id: String,
  key: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FolderArguments {
  environment_id: String,
}

#[utoipa::path(post, path = crate::constants::api::MCP, tag = "MCP", request_body = Value,
  security(("bearerAuth" = [])),
  responses((status = 200, description = "MCP JSON-RPC response", body = Value),
            (status = 202, description = "Notification accepted"),
            (status = 401, description = "Personal bearer token required"),
            (status = 403, description = "Origin denied")))]
async fn handle(
  State(state): State<AppState>,
  headers: HeaderMap,
  Json(message): Json<Value>,
) -> Result<Response, HttpError> {
  if let Some(origin) = headers.get(header::ORIGIN) {
    let expected = Url::parse(&state.config.public_url)
      .ok()
      .map(|url| url.origin().ascii_serialization());
    if origin.to_str().ok() != expected.as_deref() || expected.is_none() {
      return Err(HttpError::forbidden(
        "ORIGIN_DENIED",
        "MCP origin is not allowed.",
      ));
    }
  }
  let unauthorized = || {
    (
      StatusCode::UNAUTHORIZED,
      [(header::WWW_AUTHENTICATE, "Bearer")],
      Json(json!({"error":"A Vault personal bearer token is required."})),
    )
      .into_response()
  };
  let Some(token) = headers
    .get(header::AUTHORIZATION)
    .and_then(|value| value.to_str().ok())
    .and_then(|value| value.strip_prefix("Bearer "))
  else {
    return Ok(unauthorized());
  };
  let identity = match crate::services::credentials::resolve(&state, token, false).await {
    Ok(identity @ AuthIdentity::Token { audit: false, .. }) => identity,
    Ok(_) => return Ok(unauthorized()),
    Err(error) if error.status == StatusCode::UNAUTHORIZED => return Ok(unauthorized()),
    Err(error) => return Err(error),
  };
  if let Some(version) = headers.get("mcp-protocol-version")
    && !version
      .to_str()
      .is_ok_and(|version| SUPPORTED_PROTOCOLS.contains(&version))
  {
    return Err(HttpError::bad_request(
      "MCP_VERSION_UNSUPPORTED",
      "Unsupported MCP protocol version.",
    ));
  }
  let id = message.get("id");
  let method = message.get("method").and_then(Value::as_str);
  if message["jsonrpc"] != "2.0"
    || method.is_none()
    || id.is_some_and(|id| !id.is_string() && !id.is_i64() && !id.is_u64())
  {
    return Ok(
      (
        StatusCode::BAD_REQUEST,
        Json(rpc_error(&Value::Null, -32600, "Invalid request")),
      )
        .into_response(),
    );
  }
  let method = method.unwrap_or_default();
  let Some(id) = id else {
    return Ok(StatusCode::ACCEPTED.into_response());
  };
  let params = &message["params"];
  let result = match method {
    "initialize" => {
      let Some(version) = params["protocolVersion"].as_str() else {
        return Ok(Json(rpc_error(id, -32602, "Missing protocolVersion")).into_response());
      };
      let version = if SUPPORTED_PROTOCOLS.contains(&version) {
        version
      } else {
        PROTOCOL
      };
      json!({ "protocolVersion": version, "serverInfo": {"name":"vault","version":env!("CARGO_PKG_VERSION")},
        "capabilities":{"tools":{}} })
    }
    "ping" => json!({}),
    "tools/list" => tools(state.config.public_sharing),
    "tools/call" => call(&state, &identity, params).await,
    _ => return Ok(Json(rpc_error(id, -32601, "Method not found")).into_response()),
  };
  Ok(Json(json!({"jsonrpc":"2.0","id":id,"result":result})).into_response())
}

fn rpc_error(
  id: &Value,
  code: i32,
  message: &str,
) -> Value {
  json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}

fn tools(public_sharing: bool) -> Value {
  let collection = json!({"type":"string","description":"Vault environment ID or the environment ID followed by ~ and the folder ID"});
  let mut tools = vec![
    json!({"name":"list_folders","description":"List accessible folder paths and collection IDs in an environment, including nested folders and root when visible. Use a returned collection ID to list keys.",
     "inputSchema":{"type":"object","properties":{"environmentId":{"type":"string","description":"Vault environment ID"}},"required":["environmentId"],"additionalProperties":false},
     "annotations":{"readOnlyHint":true}}),
    json!({"name":"list_secret_keys","description":"List secret key metadata in one environment or folder.",
     "inputSchema":{"type":"object","properties":{"collectionId":collection},"required":["collectionId"],"additionalProperties":false},
     "annotations":{"readOnlyHint":true}}),
    json!({"name":"get_secret_metadata","description":"Read metadata for one key in an environment or folder.",
     "inputSchema":{"type":"object","properties":{"collectionId":collection,"key":{"type":"string"}},"required":["collectionId","key"],"additionalProperties":false},
     "annotations":{"readOnlyHint":true}}),
    json!({"name":"open_secret_link","description":"Get the Vault Admin UI link for a key. The recipient must sign in and have their own access.",
     "inputSchema":{"type":"object","properties":{"collectionId":collection,"key":{"type":"string"}},"required":["collectionId","key"],"additionalProperties":false},
     "annotations":{"readOnlyHint":true}}),
  ];
  if public_sharing {
    tools.push(json!({"name":"create_secret_share","description":"Create a public link that reveals one text secret once. Use only when the user explicitly requests public sharing. Anyone holding the link can reveal it. Returns a sensitive URL. Requires Write access.",
     "inputSchema":{"type":"object","properties":{"collectionId":collection,"key":{"type":"string"},
       "minutes":{"type":"integer","minimum":1,"maximum":60,"default":15}},
       "required":["collectionId","key"],"additionalProperties":false},
     "annotations":{"readOnlyHint":false,"destructiveHint":true,"idempotentHint":false,"openWorldHint":true}}));
    tools.push(json!({"name":"revoke_secret_share","description":"Invalidate an unused public share created by this token.",
     "inputSchema":{"type":"object","properties":{"shareId":{"type":"string"}},"required":["shareId"],"additionalProperties":false},
     "annotations":{"readOnlyHint":false,"destructiveHint":true,"idempotentHint":true,"openWorldHint":false}}));
  }
  json!({"tools":tools})
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ShareArguments {
  collection_id: String,
  key: String,
  minutes: Option<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RevokeArguments {
  share_id: String,
}

async fn dispatch(
  state: &AppState,
  identity: &AuthIdentity,
  name: &str,
  arguments: Value,
) -> Result<Value, HttpError> {
  let invalid = |_| HttpError::bad_request("MCP_INVALID_ARGUMENTS", "Invalid tool arguments.");
  if name == "list_folders" {
    let args = serde_json::from_value::<FolderArguments>(arguments).map_err(invalid)?;
    require_metadata_access(identity)?;
    let visible =
      folders::list_for(state, identity, &args.environment_id, Default::default()).await?;
    return Ok(Value::Array(
      visible
        .into_iter()
        .map(|folder| json!({"path":folder.path,"collectionId":folder.id}))
        .collect(),
    ));
  }
  if name == "create_secret_share" {
    let args = serde_json::from_value::<ShareArguments>(arguments).map_err(invalid)?;
    return sharing::create(
      state,
      identity,
      &args.collection_id,
      &args.key,
      args.minutes.unwrap_or(15),
    )
    .await;
  }
  if name == "revoke_secret_share" {
    let args = serde_json::from_value::<RevokeArguments>(arguments).map_err(invalid)?;
    return sharing::revoke(state, identity, &args.share_id).await;
  }
  let args = serde_json::from_value::<SecretArguments>(arguments).map_err(invalid)?;
  match (name, args.key) {
    ("list_secret_keys", None) => service::list(state, identity, &args.collection_id)
      .await
      .map(|rows| json!(rows)),
    ("get_secret_metadata", Some(key)) => service::get(state, identity, &args.collection_id, &key)
      .await
      .map(|metadata| json!(metadata)),
    ("open_secret_link", Some(key)) => {
      sharing::open_link(state, identity, &args.collection_id, &key).await
    }
    _ => Err(HttpError::bad_request(
      "MCP_UNKNOWN_TOOL",
      "Unknown tool or invalid tool arguments.",
    )),
  }
}

async fn call(
  state: &AppState,
  identity: &AuthIdentity,
  params: &Value,
) -> Value {
  let name = params["name"].as_str().unwrap_or_default();
  let result = dispatch(state, identity, name, params["arguments"].clone()).await;
  match result {
    Ok(data) => json!({"content":[{"type":"text","text":data.to_string()}]}),
    Err(error) if error.status == StatusCode::BAD_REQUEST => tool_error(
      error
        .errors
        .values()
        .next()
        .map(String::as_str)
        .unwrap_or("Invalid tool arguments."),
    ),
    Err(error) if error.status.is_client_error() => {
      tool_error("The requested data is unavailable to this token.")
    }
    Err(_) => tool_error("Vault could not complete the request."),
  }
}

fn tool_error(message: &str) -> Value {
  json!({"isError":true,"content":[{"type":"text","text":message}]})
}
