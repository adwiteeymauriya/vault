use super::secrets_import::{
  browser_call, browser_login, expire_confirmation, metadata_agent_token,
};
use super::*;

async fn put_secret(
  router: &Router,
  token: &str,
  environment_id: &str,
  key: &str,
  value: &str,
) {
  let (status, body, _) = call(
    router,
    "PUT",
    &format!("/api/v1/environments/{environment_id}/secrets/{key}"),
    Some(token),
    Some(json!({ "value": value })),
  )
  .await;
  assert_eq!(status, 200, "{body}");
}

async fn history(
  router: &Router,
  token: &str,
  environment_id: &str,
  key: &str,
  query: &str,
) -> Value {
  let (status, body, _) = call(
    router,
    "GET",
    &format!("/api/v1/environments/{environment_id}/secrets/{key}/versions{query}"),
    Some(token),
    None,
  )
  .await;
  assert_eq!(status, 200, "{body}");
  body["data"].clone()
}

async fn rollback(
  router: &Router,
  token: &str,
  environment_id: &str,
  key: &str,
  body: Value,
) -> (u16, Value) {
  let (status, body, _) = call(
    router,
    "POST",
    &format!("/api/v1/environments/{environment_id}/secrets/{key}/rollback"),
    Some(token),
    Some(body),
  )
  .await;
  (status, body)
}

async fn runtime_value(
  router: &Router,
  token: &str,
  environment_id: &str,
  key: &str,
) -> String {
  let (status, body, _) = call(
    router,
    "GET",
    &format!("/api/v1/environments/{environment_id}/secrets/runtime"),
    Some(token),
    None,
  )
  .await;
  assert_eq!(status, 200, "{body}");
  body["data"]["entries"]
    .as_array()
    .unwrap()
    .iter()
    .find(|entry| entry["key"] == key)
    .map(|entry| entry["value"].as_str().unwrap().to_owned())
    .unwrap()
}

fn versions(page: &Value) -> Vec<i64> {
  page["items"]
    .as_array()
    .unwrap()
    .iter()
    .map(|item| item["version"].as_i64().unwrap())
    .collect()
}

#[tokio::test]
async fn every_write_records_a_version_with_its_change_and_actor() {
  let (_dir, state, router, token, id) = admin_environment().await;
  put_secret(&router, &token, &id, "API_KEY", "first-value").await;
  put_secret(&router, &token, &id, "API_KEY", "second-value").await;
  let (status, body, _) = call(
    &router,
    "POST",
    &format!("/api/v1/environments/{id}/secrets/import"),
    Some(&token),
    Some(json!({"mode":"merge","entries":[{"key":"API_KEY","value":"third-value"}]})),
  )
  .await;
  assert_eq!(status, 200, "{body}");

  let page = history(&router, &token, &id, "API_KEY", "").await;
  assert_eq!(versions(&page), [3, 2, 1]);
  let changes: Vec<&str> = page["items"]
    .as_array()
    .unwrap()
    .iter()
    .map(|item| item["changeType"].as_str().unwrap())
    .collect();
  assert_eq!(changes, ["imported", "updated", "created"]);
  for item in page["items"].as_array().unwrap() {
    assert_eq!(item["actorType"], "root");
    assert_eq!(item["actorLabel"], "admin@dopbase.com");
    assert_eq!(item["restorable"], true);
    assert_eq!(item["current"], item["version"] == 3);
    assert!(item.get("value").is_none(), "history never returns values");
  }
  assert_eq!(page["nextBefore"], Value::Null);
  assert_eq!(page["retainedVersions"], 20);
  assert!(!page.to_string().contains("-value"));

  let first = history(&router, &token, &id, "API_KEY", "?limit=2").await;
  assert_eq!(versions(&first), [3, 2]);
  assert_eq!(first["nextBefore"], 2);
  let second = history(&router, &token, &id, "API_KEY", "?limit=2&before=2").await;
  assert_eq!(versions(&second), [1]);
  assert_eq!(second["nextBefore"], Value::Null);

  // Project init writes its secrets through the same path.
  let (status, initialized, _) = call(
    &router,
    "POST",
    "/api/v1/projects/init",
    Some(&token),
    Some(json!({"projectName":"init-history","environmentName":"dev","entries":[{"key":"DB_URL","value":"postgres://init"}]})),
  )
  .await;
  assert_eq!(status, 201);
  let init_id = initialized["data"]["environmentId"].as_str().unwrap();
  let page = history(&router, &token, init_id, "DB_URL", "").await;
  assert_eq!(versions(&page), [1]);
  assert_eq!(page["items"][0]["changeType"], "created");

  let (status, missing, _) = call(
    &router,
    "GET",
    &format!("/api/v1/environments/{id}/secrets/MISSING/versions"),
    Some(&token),
    None,
  )
  .await;
  assert_eq!(status, 404);
  assert!(missing["error"]["SECRET_NOT_FOUND"].is_string());
  state.db.close().await;
}

#[tokio::test]
async fn rollback_saves_the_earlier_value_as_a_new_version() {
  let (_dir, state, router, token, id) = admin_environment().await;
  for value in ["value-one", "value-two", "value-three"] {
    put_secret(&router, &token, &id, "API_KEY", value).await;
  }
  let before = history(&router, &token, &id, "API_KEY", "").await;

  let (status, body) = rollback(
    &router,
    &token,
    &id,
    "API_KEY",
    json!({"version":1,"expectedVersion":3}),
  )
  .await;
  assert_eq!(status, 200, "{body}");
  assert_eq!(body["data"]["version"], 4);
  assert_eq!(body["data"]["sourceVersion"], 1);
  assert_eq!(body["data"]["previousVersion"], 3);
  assert_eq!(
    runtime_value(&router, &token, &id, "API_KEY").await,
    "value-one"
  );

  let after = history(&router, &token, &id, "API_KEY", "").await;
  assert_eq!(versions(&after), [4, 3, 2, 1]);
  assert_eq!(after["items"][0]["changeType"], "rolled_back");
  assert_eq!(after["items"][0]["sourceVersion"], 1);
  assert_eq!(after["items"][0]["current"], true);
  // Earlier versions are untouched apart from no longer being current.
  let mut unchanged = before["items"].as_array().unwrap().clone();
  unchanged[0]["current"] = json!(false);
  assert_eq!(after["items"].as_array().unwrap()[1..], unchanged[..]);

  // Rolling back to the version that was rolled away from also works.
  let (status, body) = rollback(&router, &token, &id, "API_KEY", json!({"version":3})).await;
  assert_eq!(status, 200, "{body}");
  assert_eq!(body["data"]["version"], 5);
  assert_eq!(
    runtime_value(&router, &token, &id, "API_KEY").await,
    "value-three"
  );

  let (status, revealed, _) = call(
    &router,
    "POST",
    &format!("/api/v1/environments/{id}/secrets/API_KEY/versions/2/reveal"),
    Some(&token),
    None,
  )
  .await;
  assert_eq!(status, 200, "{revealed}");
  assert_eq!(revealed["data"]["value"], "value-two");
  assert_eq!(revealed["data"]["version"], 2);

  let audit: Vec<(String, String)> = sqlx::query_as(
    "SELECT action,metadata FROM audit_events WHERE action IN ('secret.rolled_back','secret.version_revealed') ORDER BY created_at,id",
  )
  .fetch_all(state.db.pool())
  .await
  .unwrap();
  assert_eq!(
    audit
      .iter()
      .map(|(action, _)| action.as_str())
      .collect::<Vec<_>>(),
    [
      "secret.rolled_back",
      "secret.rolled_back",
      "secret.version_revealed"
    ]
  );
  let first: Value = serde_json::from_str(&audit[0].1).unwrap();
  assert_eq!(
    first,
    json!({"key":"API_KEY","sourceVersion":1,"previousVersion":3,"version":4})
  );
  for (_, metadata) in &audit {
    assert!(!metadata.contains("value-"), "audit stores no values");
  }
  state.db.close().await;
}

#[tokio::test]
async fn rollback_refuses_bad_targets_without_writing() {
  let (_dir, state, router, token, id) = admin_environment().await;
  put_secret(&router, &token, &id, "API_KEY", "value-one").await;
  put_secret(&router, &token, &id, "API_KEY", "value-two").await;

  for (body, status, code) in [
    (json!({"version":2}), 409, "SECRET_VERSION_IS_CURRENT"),
    (json!({"version":7}), 404, "SECRET_VERSION_NOT_FOUND"),
    (
      json!({"version":1,"expectedVersion":1}),
      409,
      "SECRET_VERSION_CONFLICT",
    ),
  ] {
    let (actual, response) = rollback(&router, &token, &id, "API_KEY", body.clone()).await;
    assert_eq!(actual, status, "{body}: {response}");
    assert!(response["error"][code].is_string(), "{body}: {response}");
  }
  let (status, response) = rollback(&router, &token, &id, "OTHER", json!({"version":1})).await;
  assert_eq!(status, 404);
  assert!(response["error"]["SECRET_NOT_FOUND"].is_string());
  let (status, _) = rollback(
    &router,
    &token,
    "env_missing",
    "API_KEY",
    json!({"version":1}),
  )
  .await;
  assert_eq!(status, 404);

  // Ciphertext that no longer authenticates is refused and nothing is written.
  sqlx::query(
    "UPDATE secret_versions SET ciphertext=X'00112233' WHERE key='API_KEY' AND version=1",
  )
  .execute(state.db.pool())
  .await
  .unwrap();
  let (status, _) = rollback(&router, &token, &id, "API_KEY", json!({"version":1})).await;
  assert_eq!(status, 500);

  let page = history(&router, &token, &id, "API_KEY", "").await;
  assert_eq!(versions(&page), [2, 1]);
  assert_eq!(
    runtime_value(&router, &token, &id, "API_KEY").await,
    "value-two"
  );
  let rolled_back: i64 =
    sqlx::query_scalar("SELECT COUNT(*) FROM audit_events WHERE action='secret.rolled_back'")
      .fetch_one(state.db.pool())
      .await
      .unwrap();
  assert_eq!(rolled_back, 0);
  state.db.close().await;
}

#[tokio::test]
async fn retention_keeps_values_for_the_newest_versions_only() {
  let (_dir, state, router, token, id) = admin_environment().await;
  for value in 1..=22 {
    put_secret(&router, &token, &id, "API_KEY", &format!("value-{value}")).await;
  }
  let page = history(&router, &token, &id, "API_KEY", "").await;
  assert_eq!(page["items"].as_array().unwrap().len(), 22);
  let expired: Vec<i64> = page["items"]
    .as_array()
    .unwrap()
    .iter()
    .filter(|item| item["restorable"] == false)
    .map(|item| item["version"].as_i64().unwrap())
    .collect();
  assert_eq!(expired, [2, 1]);
  let stored: i64 = sqlx::query_scalar(
    "SELECT COUNT(*) FROM secret_versions WHERE key='API_KEY' AND ciphertext IS NOT NULL",
  )
  .fetch_one(state.db.pool())
  .await
  .unwrap();
  assert_eq!(stored, 20);

  for path in [
    format!("/api/v1/environments/{id}/secrets/API_KEY/versions/1/reveal"),
    format!("/api/v1/environments/{id}/secrets/API_KEY/rollback"),
  ] {
    let body = path.ends_with("rollback").then(|| json!({"version":1}));
    let (status, response, _) = call(&router, "POST", &path, Some(&token), body).await;
    assert_eq!(status, 410, "{path}: {response}");
    assert!(response["error"]["SECRET_VERSION_EXPIRED"].is_string());
  }
  let (status, _) = rollback(&router, &token, &id, "API_KEY", json!({"version":3})).await;
  assert_eq!(status, 200);
  assert_eq!(
    runtime_value(&router, &token, &id, "API_KEY").await,
    "value-3"
  );
  state.db.close().await;
}

#[tokio::test]
async fn deleting_a_secret_removes_its_history() {
  let (_dir, state, router, token, id) = admin_environment().await;
  for key in ["DELETED", "REPLACED", "KEPT"] {
    put_secret(&router, &token, &id, key, "value-one").await;
    put_secret(&router, &token, &id, key, "value-two").await;
  }
  let (status, _, _) = call(
    &router,
    "DELETE",
    &format!("/api/v1/environments/{id}/secrets/DELETED"),
    Some(&token),
    None,
  )
  .await;
  assert_eq!(status, 200);
  let base = format!("/api/v1/environments/{id}/secrets/import");
  let request = json!({"mode":"replace","entries":[{"key":"KEPT","value":"value-two"}]});
  let (_, preview, _) = call(
    &router,
    "POST",
    &base,
    Some(&token),
    Some(json!({"mode":"replace","dryRun":true,"entries":request["entries"]})),
  )
  .await;
  let mut apply = request.clone();
  apply["expectedRevision"] = preview["data"]["revision"].clone();
  let (status, body, _) = call(&router, "POST", &base, Some(&token), Some(apply)).await;
  assert_eq!(status, 200, "{body}");
  assert_eq!(body["data"]["deletedKeys"], json!(["REPLACED"]));

  let keys: Vec<(String, i64)> = sqlx::query_as(
    "SELECT key,COUNT(*) FROM secret_versions WHERE environment_id=? GROUP BY key ORDER BY key",
  )
  .bind(&id)
  .fetch_all(state.db.pool())
  .await
  .unwrap();
  assert_eq!(keys, [("KEPT".to_owned(), 2)]);

  // A secret created again under the same key starts a fresh history.
  put_secret(&router, &token, &id, "DELETED", "fresh").await;
  let page = history(&router, &token, &id, "DELETED", "").await;
  assert_eq!(versions(&page), [1]);
  state.db.close().await;
}

#[tokio::test]
async fn rollback_and_version_reveal_need_a_confirmed_project_manager() {
  let (_dir, state, router, token, id) = admin_environment().await;
  put_secret(&router, &token, &id, "API_KEY", "value-one").await;
  put_secret(&router, &token, &id, "API_KEY", "value-two").await;
  let rollback_path = format!("/api/v1/environments/{id}/secrets/API_KEY/rollback");
  let reveal_path = format!("/api/v1/environments/{id}/secrets/API_KEY/versions/1/reveal");
  let request = json!({"version":1});

  let (cookie, csrf) = browser_login(&router).await;
  for path in [&rollback_path, &reveal_path] {
    let (status, body) = browser_call(&router, path, &cookie, None, request.clone()).await;
    assert_eq!(status, 403, "{path} without CSRF: {body}");
  }
  expire_confirmation(&state).await;
  for path in [&rollback_path, &reveal_path] {
    let (status, body) = browser_call(&router, path, &cookie, Some(&csrf), request.clone()).await;
    assert_eq!(status, 403, "{path}: {body}");
    assert!(body["error"]["RECENT_AUTHENTICATION_REQUIRED"].is_string());
  }
  let (status, _) = browser_call(
    &router,
    "/api/v1/auth/reauthenticate",
    &cookie,
    Some(&csrf),
    json!({"password":"correct-horse-123"}),
  )
  .await;
  assert_eq!(status, 200);
  let (status, body) =
    browser_call(&router, &reveal_path, &cookie, Some(&csrf), request.clone()).await;
  assert_eq!(status, 200, "{body}");
  let (status, body) = browser_call(
    &router,
    &rollback_path,
    &cookie,
    Some(&csrf),
    request.clone(),
  )
  .await;
  assert_eq!(status, 200, "{body}");
  assert_eq!(body["data"]["version"], 3);

  // Machine credentials can read metadata at most, never values.
  let (_, runner, _) = call(
    &router,
    "POST",
    &format!("/api/v1/environments/{id}/tokens"),
    Some(&token),
    Some(json!({"name":"deploy","role":"runner"})),
  )
  .await;
  let runner = runner["data"]["plaintextToken"]
    .as_str()
    .or_else(|| runner["data"]["token"]["plaintextToken"].as_str())
    .map(str::to_owned)
    .unwrap_or_else(|| panic!("runner token: {runner}"));
  let agent_token =
    metadata_agent_token(&router, &cookie, &csrf, "history-agent", "concurrency-test").await;
  let agent_token = agent_token.as_str();

  history(&router, agent_token, &id, "API_KEY", "").await;
  for credential in [runner.as_str(), agent_token] {
    for path in [&rollback_path, &reveal_path] {
      let (status, body, _) = call(
        &router,
        "POST",
        path,
        Some(credential),
        Some(request.clone()),
      )
      .await;
      assert_eq!(status, 403, "{path}: {body}");
    }
  }
  let page = history(&router, &token, &id, "API_KEY", "").await;
  assert_eq!(versions(&page), [3, 2, 1]);
  state.db.close().await;
}

#[tokio::test]
async fn recursive_lookup_includes_canonical_names_only_when_requested() {
  let (_dir, _state, router, token, id) = admin_environment().await;
  let folders = format!("/api/v1/environments/{id}/folders");
  put_secret(&router, &token, &id, "API_KEY", "hidden-value").await;
  for path in [
    "/api-key",
    "/api-key/cache",
    "/api_D_key",
    "/café now.v1",
    "/empty",
  ] {
    let (status, body, _) = call(
      &router,
      "POST",
      &folders,
      Some(&token),
      Some(json!({"op":"create","path":path})),
    )
    .await;
    assert_eq!(status, 200, "{body}");
    if path != "/empty" {
      let folder = body["data"]["id"].as_str().unwrap();
      put_secret(
        &router,
        &token,
        &format!("{id}~{folder}"),
        "API_KEY",
        "hidden-value",
      )
      .await;
    }
  }

  let index = format!("{folders}?keysUnder={id}&includeSelf=true");
  let (_, original, _) = call(&router, "GET", &index, Some(&token), None).await;
  let original = original["data"].as_array().unwrap();
  assert!(
    original
      .iter()
      .all(|folder| folder.get("keyEntries").is_none())
  );

  let (status, body, _) = call(
    &router,
    "GET",
    &format!("{index}&includeCanonicalNames=true"),
    Some(&token),
    None,
  )
  .await;
  assert_eq!(status, 200, "{body}");
  let entries = body["data"].as_array().unwrap();
  for (path, suffix) in [
    ("/", "API_U_KEY"),
    ("/api-key", "api_D_key__API_U_KEY"),
    ("/api-key/cache", "api_D_key__cache__API_U_KEY"),
    ("/api_D_key", "api_U_D_U_key__API_U_KEY"),
    ("/café now.v1", "caf_XC3__XA9__X20_now_P_v1__API_U_KEY"),
  ] {
    let folder = entries
      .iter()
      .find(|folder| folder["path"] == path)
      .unwrap();
    assert_eq!(folder["keys"], json!(["API_KEY"]));
    assert_eq!(
      folder["keyEntries"],
      json!([{"key":"API_KEY","canonicalName":format!("concurrency_D_test__production__{suffix}")}])
    );
  }
  let empty = entries
    .iter()
    .find(|folder| folder["path"] == "/empty")
    .unwrap();
  assert_eq!(empty["keyEntries"], json!([]));
  assert!(!body.to_string().contains("hidden-value"));
}

#[tokio::test]
async fn nested_folder_isolation_and_runner_access() {
  let (_dir, _state, router, token, id) = admin_environment().await;
  let endpoint = format!("/api/v1/environments/{id}/folders");
  let change = |op| call(&router, "POST", &endpoint, Some(&token), Some(op));
  let mut folder = String::new();
  for path in ["/a", "/a/b"] {
    let (status, data, _) = change(json!({"op":"create","path":path})).await;
    assert_eq!(status, 200, "{data}");
    folder = data["data"]["id"].as_str().unwrap().to_owned();
  }
  put_secret(&router, &token, &id, "KEY", "root").await;
  put_secret(&router, &token, &folder, "KEY", "first").await;
  put_secret(&router, &token, &format!("{id}~{folder}"), "KEY", "nested").await;
  assert_eq!(
    change(json!({"op":"move","path":"/a","to":"/a/b/c"}))
      .await
      .0,
    400
  );
  assert_eq!(
    change(json!({"op":"move","path":"/a","to":"/new"})).await.0,
    200
  );
  assert_eq!(change(json!({"op":"delete","path":"/new/b"})).await.0, 409);
  assert_eq!(
    versions(&history(&router, &token, &folder, "KEY", "").await),
    [2, 1]
  );
  assert_eq!(
    versions(&history(&router, &token, &id, "KEY", "").await),
    [1]
  );
  assert_eq!(runtime_value(&router, &token, &id, "KEY").await, "root");
  let (_, data, _) = call(
    &router,
    "POST",
    &format!("/api/v1/environments/{id}/tokens"),
    Some(&token),
    Some(json!({"name":"deploy","role":"runner"})),
  )
  .await;
  let runner = data["data"]["plaintextToken"].as_str().unwrap();
  let subject = format!("runner:{}", data["data"]["token"]["id"].as_str().unwrap());
  let search = format!("{endpoint}?keysUnder={id}");
  assert_eq!(
    call(
      &router,
      "GET",
      &format!("{search}&includeCanonicalNames=true"),
      Some(runner),
      None
    )
    .await
    .0,
    403
  );
  let (_, listing, _) = call(&router, "GET", &endpoint, Some(&token), None).await;
  let listing = listing["data"].as_array().unwrap();
  assert!(listing.iter().all(|row| row.get("keys").is_none()));
  let parent = listing.iter().find(|f| f["path"] == "/new").unwrap()["id"]
    .as_str()
    .unwrap();
  let (_, sibling, _) = change(json!({"op":"create","path":"/newer"})).await;
  put_secret(
    &router,
    &token,
    sibling["data"]["id"].as_str().unwrap(),
    "KEY",
    "other",
  )
  .await;
  let (status, result, _) = call(&router, "GET", &search, Some(&token), None).await;
  assert_eq!(status, 200);
  assert_eq!(result["data"].as_array().unwrap().len(), 3);
  assert_eq!(result["data"][1]["keys"], json!(["KEY"]));
  assert_eq!(result["data"][2]["keys"], json!(["KEY"]));
  assert!(!result.to_string().contains("nested"));
  let (_, subtree, _) = call(
    &router,
    "GET",
    &format!("{endpoint}?keysUnder={parent}"),
    Some(&token),
    None,
  )
  .await;
  assert_eq!(subtree["data"].as_array().unwrap().len(), 1);
  assert_eq!(subtree["data"][0]["path"], "/new/b");
  assert_eq!(
    call(
      &router,
      "GET",
      &format!("{endpoint}?keysUnder=missing"),
      Some(&token),
      None
    )
    .await
    .0,
    404
  );
  let export = format!("/api/v1/environments/{folder}/secrets/export");
  assert_eq!(
    call(&router, "POST", &export, Some(runner), None).await.0,
    403
  );
  for (path, level) in [("/new/b", "read"), ("/", "none")] {
    assert_eq!(
      change(json!({"op":"access","subject":subject,"path":path,"level":level}))
        .await
        .0,
      200
    );
  }
  assert_eq!(
    runtime_value(&router, runner, &folder, "KEY").await,
    "nested"
  );
  assert_eq!(
    call(
      &router,
      "GET",
      "/api/v1/runtime/secrets",
      Some(runner),
      None
    )
    .await
    .0,
    403
  );
  assert_eq!(
    call(
      &router,
      "POST",
      &format!("/api/v1/environments/{folder}/secrets/import"),
      Some(runner),
      Some(json!({"mode":"replace","entries":[]}))
    )
    .await
    .0,
    403
  );
}

#[tokio::test]
async fn infisical_1900_secrets_round_trip() {
  use app::cli::{
    client::ApiClient,
    commands::environment::infisical::{Collision, migrate},
    local_config::{ResolvedServer, ServerSource},
  };
  let (dir, state, router, token, _) = admin_environment().await;
  let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
  let server = ResolvedServer {
    url: format!("http://{}", socket.local_addr().unwrap()),
    source: ServerSource::Argument,
    config_path: dir.path().join("config"),
    config: Default::default(),
    project_file: None,
  };
  let task = tokio::spawn(async move { axum::serve(socket, router).await.unwrap() });
  let api = ApiClient::new(&server, Some(token)).unwrap();
  let file = dir.path().join("synthetic.json");
  let entries:Vec<_>=(0..1900).map(|i|json!({"project":"synthetic","environment":if i<1000{"dev"}else{"stage"},"secretPath":format!("/services/worker-{}",i/100),"secretKey":format!("KEY_{}",i%100),"secretValue":format!("synthetic-{i}")})).collect();
  std::fs::write(&file, serde_json::to_vec(&entries).unwrap()).unwrap();
  let pool = state.db.pool();
  assert_eq!(
    migrate(&api, &file, Collision::Fail, false).await.unwrap()["secrets"],
    1900
  );
  assert_eq!(
    sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM projects")
      .fetch_one(pool)
      .await
      .unwrap(),
    1
  );
  assert_eq!(
    migrate(&api, &file, Collision::Fail, true).await.unwrap()["secrets"],
    1900
  );
  assert!(migrate(&api, &file, Collision::Fail, true).await.is_err());
  assert_eq!(
    migrate(&api, &file, Collision::Skip, false).await.unwrap()["secrets"],
    0
  );
  assert_eq!(
    sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM secrets")
      .fetch_one(pool)
      .await
      .unwrap(),
    1900
  );
  // The same 100 names occur in every leaf. Count every occurrence, but
  // keep the two environments independent and values out of the index.
  for (name, expected) in [("dev", 1000), ("stage", 900)] {
    let env: String = sqlx::query_scalar(
      "SELECT e.id FROM environments e JOIN projects p ON p.id=e.project_id WHERE p.name='synthetic' AND e.name=?",
    )
    .bind(name)
    .fetch_one(pool)
    .await
    .unwrap();
    let index = api
      .request(
        reqwest::Method::GET,
        &format!("/api/v1/environments/{env}/folders?keysUnder={env}"),
        None,
      )
      .await
      .unwrap();
    let hits = index
      .as_array()
      .unwrap()
      .iter()
      .flat_map(|f| f["keys"].as_array().unwrap())
      .collect::<Vec<_>>();
    assert_eq!(hits.len(), expected);
    assert_eq!(
      hits
        .iter()
        .filter(|key| key.as_str() == Some("KEY_99"))
        .count(),
      expected / 100
    );
    assert!(!index.to_string().contains("synthetic-"));
  }
  let folder:String=sqlx::query_scalar("SELECT f.id FROM secret_folders f JOIN environments e ON f.environment_id=e.id JOIN projects p ON p.id=e.project_id WHERE p.name='synthetic' AND e.name='stage' AND f.path='/services/worker-18'").fetch_one(pool).await.unwrap();
  let data = api
    .request(
      reqwest::Method::GET,
      &format!("/api/v1/environments/{folder}/secrets/runtime"),
      None,
    )
    .await
    .unwrap();
  assert!(
    data["entries"]
      .as_array()
      .unwrap()
      .iter()
      .any(|e| e["key"] == "KEY_99" && e["value"] == "synthetic-1899")
  );
  task.abort();
}

#[tokio::test]
async fn pre_folder_database_and_backup_keep_encrypted_history() {
  use app::services::db::MIGRATOR;
  let (_dir, state, router, token, id) = admin_environment().await;
  for value in ["before", "after"] {
    put_secret(&router, &token, &id, "OLD", value).await;
  }
  let pool = state.db.pool();
  MIGRATOR.undo(pool, 20261127225333).await.unwrap();
  let ciphertexts = || {
    sqlx::query_scalar::<_, Vec<u8>>("SELECT ciphertext FROM secret_versions ORDER BY version")
      .fetch_all(pool)
  };
  let original = ciphertexts().await.unwrap();
  let (status, data, _) = call(
    &router,
    "POST",
    "/api/v1/backups",
    Some(&token),
    Some(json!({"name":"pre-folders"})),
  )
  .await;
  assert_eq!(status, 201, "{data}");
  MIGRATOR.run(pool).await.unwrap();
  assert_eq!(original, ciphertexts().await.unwrap());
  assert_eq!(runtime_value(&router, &token, &id, "OLD").await, "after");
  put_secret(&router, &token, &id, "OLD", "temporary").await;
  let (status, data, _) = call(
    &router,
    "POST",
    "/api/v1/backups/pre-folders.dop/restore",
    Some(&token),
    None,
  )
  .await;
  assert_eq!(status, 200, "{data}");
  assert_eq!(original, ciphertexts().await.unwrap());
  assert_eq!(
    versions(&history(&router, &token, &id, "OLD", "").await),
    [2, 1]
  );
  assert_eq!(runtime_value(&router, &token, &id, "OLD").await, "after");
}

#[tokio::test]
async fn rotation_outbox_only_contains_committed_replacements() {
  let (_dir, mut state, _, token, id) = admin_environment().await;
  std::sync::Arc::make_mut(&mut state.config).rotation_webhook_url =
    Some("https://webhook.example.test/rotation".parse().unwrap());
  let router = app::server::router(state.clone());
  put_secret(&router, &token, &id, "API_KEY", "synthetic-first").await;
  assert_eq!(outbox(&state).await, vec![]);
  put_secret(&router, &token, &id, "API_KEY", "synthetic-second").await;
  let (status, _) = rollback(&router, &token, &id, "API_KEY", json!({"version":1})).await;
  assert_eq!(status, 200);
  assert_eq!(
    outbox(&state).await,
    vec![
      (
        id.clone(),
        "/".to_owned(),
        "API_KEY".to_owned(),
        2,
        "updated".to_owned()
      ),
      (
        id,
        "/".to_owned(),
        "API_KEY".to_owned(),
        3,
        "rolled_back".to_owned()
      ),
    ]
  );
}

async fn outbox(state: &app::state::AppState) -> Vec<(String, String, String, i64, String)> {
  sqlx::query_as(
    "SELECT environment_id, folder_path, key, version, change_type FROM rotation_webhook_outbox ORDER BY rowid",
  )
  .fetch_all(state.db.pool())
  .await
  .unwrap()
}

#[tokio::test]
async fn public_sharing_defaults_off_and_expired_links_do_not_redeem() {
  let (_dir, mut state, default_router, admin, id) = admin_environment().await;
  put_secret(
    &default_router,
    &admin,
    &id,
    "DEMO",
    "synthetic-share-value",
  )
  .await;
  let root = super::grants_access::sign_in(&default_router, "admin@dopbase.com").await;
  let issuer =
    super::grants_access::person(&default_router, &root, "share@dopbase.com", "member").await;
  let (status, grant) = super::grants_access::grant(
    &default_router,
    &root,
    ("user", &issuer.id),
    ("environment", Some(&id)),
    "write",
  )
  .await;
  assert_eq!(status, 200, "{grant}");
  let (status, created) = browser_call(
    &default_router,
    &format!("/api/v1/users/{}/tokens", issuer.id),
    &issuer.cookie,
    Some(&issuer.csrf),
    json!({"name":"share", "level":"write", "scopeType":"environment", "scope":id, "expiresIn":"1h"}),
  ).await;
  assert_eq!(status, 201, "{created}");
  let personal = created["data"]["plaintextToken"].as_str().unwrap();
  let create = json!({
    "jsonrpc":"2.0","id":1,"method":"tools/call",
    "params":{"name":"create_secret_share","arguments":{"collectionId":id,"key":"DEMO","minutes":1}}
  });
  let (_, denied, _) = call(
    &default_router,
    "POST",
    "/api/v1/mcp",
    Some(personal),
    Some(create.clone()),
  )
  .await;
  assert_eq!(denied["result"]["isError"], true);
  std::sync::Arc::make_mut(&mut state.config).public_sharing = true;
  let router = app::server::router(state.clone());
  let (_, reply, _) = call(&router, "POST", "/api/v1/mcp", Some(personal), Some(create)).await;
  let share: Value =
    serde_json::from_str(reply["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
  let raw = url::Url::parse(share["url"].as_str().unwrap())
    .unwrap()
    .fragment()
    .unwrap()
    .to_owned();
  let stored: Vec<u8> = sqlx::query_scalar("SELECT token_hash FROM secret_shares WHERE id=?")
    .bind(share["shareId"].as_str().unwrap())
    .fetch_one(state.db.pool())
    .await
    .unwrap();
  assert_ne!(stored.as_slice(), raw.as_bytes());
  sqlx::query("UPDATE secret_shares SET expires_at=0 WHERE id=?")
    .bind(share["shareId"].as_str().unwrap())
    .execute(state.db.pool())
    .await
    .unwrap();
  let (status, _, _) = call(
    &router,
    "POST",
    "/api/v1/secret-shares/redeem",
    None,
    Some(json!({"token":raw})),
  )
  .await;
  assert_eq!(status, 404);
}
