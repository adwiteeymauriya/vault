use super::grants_access::{As, instance, person, send};
use super::*;
use axum::http::HeaderMap;

const GATE: &str = "/api/v1/runtime/secrets";

/// `GET` the gate with a runner token and an optional `If-None-Match`.
async fn fetch(
  router: &Router,
  token: &str,
  if_none_match: Option<&str>,
) -> (u16, Value, HeaderMap) {
  fetch_path(router, GATE, token, if_none_match).await
}

async fn fetch_path(
  router: &Router,
  path: &str,
  token: &str,
  if_none_match: Option<&str>,
) -> (u16, Value, HeaderMap) {
  let mut request = Request::builder()
    .uri(path)
    .header(header::AUTHORIZATION, format!("Bearer {token}"));
  if let Some(tag) = if_none_match {
    request = request.header(header::IF_NONE_MATCH, tag);
  }
  let response = router
    .clone()
    .oneshot(request.body(Body::empty()).unwrap())
    .await
    .unwrap();
  let status = response.status().as_u16();
  let headers = response.headers().clone();
  let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
  if status == 304 {
    assert!(bytes.is_empty(), "a 304 has no body");
  }
  (
    status,
    serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    headers,
  )
}

async fn runner(
  router: &Router,
  root: &super::grants_access::Person,
  environment_id: &str,
) -> (String, String) {
  let (status, body) = send(
    router,
    "POST",
    &format!("/api/v1/environments/{environment_id}/tokens"),
    root.cli(),
    Some(json!({"name":"deploy","role":"runner"})),
  )
  .await;
  assert_eq!(status, 201, "{body}");
  (
    body["data"]["plaintextToken"].as_str().unwrap().to_owned(),
    body["data"]["token"]["id"].as_str().unwrap().to_owned(),
  )
}

async fn set_secret(
  router: &Router,
  root: &super::grants_access::Person,
  environment_id: &str,
  key: &str,
  value: &str,
) -> u16 {
  send(
    router,
    "PUT",
    &format!("/api/v1/environments/{environment_id}/secrets/{key}"),
    root.cli(),
    Some(json!({"value":value})),
  )
  .await
  .0
}

async fn runtime_reads(state: &app::state::AppState) -> i64 {
  sqlx::query_scalar("SELECT COUNT(*) FROM audit_events WHERE action = 'secret.runtime_accessed'")
    .fetch_one(state.db.pool())
    .await
    .unwrap()
}

#[tokio::test]
async fn a_runner_token_fetches_its_own_environment_and_polls_with_etags() {
  let (_dir, state, router) = test_app().await;
  let (root, env) = instance(&state, &router).await;
  let dev = &env["payments/dev"];
  assert_eq!(
    set_secret(&router, &root, dev, "DATABASE_URL", "postgres://dev").await,
    200
  );
  let (token, _) = runner(&router, &root, dev).await;

  let (status, body, headers) = fetch(&router, &token, None).await;
  assert_eq!(status, 200, "{body}");
  let data = &body["data"];
  assert_eq!(data["project"], "payments");
  assert_eq!(data["environment"], "dev");
  assert_eq!(data["environmentId"], dev.as_str());
  assert!(data["projectId"].as_str().unwrap().starts_with("prj_"));
  assert_eq!(
    data["entries"],
    json!([{"key":"DATABASE_URL","value":"postgres://dev"}])
  );
  let revision = data["revision"].as_str().unwrap().to_owned();
  let tag = headers[header::ETAG].to_str().unwrap().to_owned();
  assert!(tag.starts_with('"') && tag.ends_with('"'), "{tag}");
  assert_eq!(headers[header::CACHE_CONTROL], "no-store");
  assert_eq!(runtime_reads(&state).await, 1);

  // The same revision as the export route.
  let (status, export) = send(
    &router,
    "POST",
    &format!("/api/v1/environments/{dev}/secrets/export"),
    As::Token(&token),
    None,
  )
  .await;
  assert_eq!(status, 200, "{export}");
  assert_eq!(export["data"]["revision"], revision.as_str());

  // Unchanged: a bare 304, whichever way the tag is written, and no audit.
  for header in [tag.clone(), format!("W/{tag}"), format!("\"other\", {tag}")] {
    let (status, _, headers) = fetch(&router, &token, Some(&header)).await;
    assert_eq!(status, 304, "{header}");
    assert_eq!(headers[header::ETAG], tag.as_str());
  }
  assert_eq!(runtime_reads(&state).await, 1);

  // A stale tag gets the values again.
  let (status, _, _) = fetch(&router, &token, Some("\"stale\"")).await;
  assert_eq!(status, 200);
  assert_eq!(runtime_reads(&state).await, 2);

  // A revision sent as a tag doesn't match: poll with the ETag.
  let (status, _, _) = fetch(&router, &token, Some(&format!("\"{revision}\""))).await;
  assert_eq!(status, 200);
  assert_eq!(runtime_reads(&state).await, 3);

  // A write moves the revision, so the old tag no longer matches.
  assert_eq!(
    set_secret(&router, &root, dev, "API_KEY", "dev-key").await,
    200
  );
  let (status, body, headers) = fetch(&router, &token, Some(&tag)).await;
  assert_eq!(status, 200);
  assert_ne!(body["data"]["revision"], revision.as_str());
  assert_ne!(headers[header::ETAG], tag.as_str());
  assert_eq!(body["data"]["entries"].as_array().unwrap().len(), 2);

  // A rename keeps the revision but changes the tag, so a poller learns
  // the new name.
  let tag = headers[header::ETAG].to_str().unwrap().to_owned();
  let revision = body["data"]["revision"].as_str().unwrap().to_owned();
  let (status, body) = send(
    &router,
    "PATCH",
    &format!("/api/v1/environments/{dev}"),
    root.cli(),
    Some(json!({"name":"development"})),
  )
  .await;
  assert_eq!(status, 200, "{body}");
  let (status, body, headers) = fetch(&router, &token, Some(&tag)).await;
  assert_eq!(status, 200);
  assert_eq!(body["data"]["environment"], "development");
  assert_eq!(body["data"]["revision"], revision.as_str());
  assert_ne!(headers[header::ETAG], tag.as_str());
  state.db.close().await;
}

// Runtime reads must not take SQLite's write lock: a fleet of runners
// polling would otherwise queue behind every writer.
#[tokio::test]
async fn an_unchanged_poll_answers_while_another_connection_holds_the_write_lock() {
  let (_dir, state, router) = test_app().await;
  let (root, env) = instance(&state, &router).await;
  let dev = &env["payments/dev"];
  assert_eq!(
    set_secret(&router, &root, dev, "DATABASE_URL", "postgres://dev").await,
    200
  );
  let (token, _) = runner(&router, &root, dev).await;
  let (status, _, headers) = fetch(&router, &token, None).await;
  assert_eq!(status, 200);
  let tag = headers[header::ETAG].to_str().unwrap().to_owned();
  // last_used_at is written at most once a minute and a 304 records no
  // audit event, so the poll below writes nothing of its own.

  let mut writer = state.db.pool().acquire().await.unwrap();
  sqlx::query("BEGIN IMMEDIATE")
    .execute(&mut *writer)
    .await
    .unwrap();
  let poll = tokio::time::timeout(
    std::time::Duration::from_secs(2),
    fetch(&router, &token, Some(&tag)),
  )
  .await;
  sqlx::query("ROLLBACK").execute(&mut *writer).await.unwrap();
  let (status, _, _) = poll.expect("the poll waited for the write lock");
  assert_eq!(status, 304);
}

#[tokio::test]
async fn a_reference_only_checks_the_token_s_environment_and_reads_nothing_when_wrong() {
  let (_dir, state, router) = test_app().await;
  let (root, env) = instance(&state, &router).await;
  let dev = &env["payments/dev"];
  let (token, _) = runner(&router, &root, dev).await;
  let (_, body, _) = fetch(&router, &token, None).await;
  let project_id = body["data"]["projectId"].as_str().unwrap();
  let with = |reference: &str| format!("{GATE}?reference={reference}");

  for reference in [
    dev.clone(),
    "payments/dev".into(),
    format!("{project_id}/dev"),
  ] {
    let (status, body, _) = fetch_path(&router, &with(&reference), &token, None).await;
    assert_eq!(status, 200, "{reference}: {body}");
  }
  let reads = runtime_reads(&state).await;
  // Another environment, real or not, gets the same answer and no read.
  for reference in [
    "payments/prod",
    "search/dev",
    "payments/nope",
    &env["payments/prod"],
  ] {
    let (status, body, _) = fetch_path(&router, &with(reference), &token, None).await;
    assert_eq!(status, 403, "{reference}");
    assert_eq!(
      body["error"]["TOKEN_SCOPE_INVALID"],
      format!("The runner token cannot access {reference}."),
    );
  }
  // A reference with a control character isn't echoed into the refusal.
  let (status, body, _) = fetch_path(
    &router,
    &with("x%0AAUTHENTICATION_INVALID:%20y"),
    &token,
    None,
  )
  .await;
  assert_eq!(status, 403);
  assert_eq!(
    body["error"]["TOKEN_SCOPE_INVALID"],
    "The runner token cannot access this environment.",
  );
  assert_eq!(runtime_reads(&state).await, reads);
  state.db.close().await;
}

#[tokio::test]
async fn the_older_routes_refuse_a_runner_the_same_way_whether_or_not_the_target_exists() {
  let (_dir, state, router) = test_app().await;
  let (root, env) = instance(&state, &router).await;
  let (token, _) = runner(&router, &root, &env["payments/dev"]).await;

  for reference in ["payments/prod", "payments/nope"] {
    let path = format!("/api/v1/environments/resolve?reference={reference}");
    let (status, body, _) = fetch_path(&router, &path, &token, None).await;
    assert_eq!(status, 403, "{reference}: {body}");
    assert_eq!(
      body["error"]["TOKEN_SCOPE_INVALID"],
      format!("The runner token cannot access {reference}."),
    );
  }

  let mut refusals = Vec::new();
  for id in [env["payments/prod"].as_str(), "env_000000"] {
    let path = format!("/api/v1/environments/{id}/secrets/runtime");
    let (status, body, _) = fetch_path(&router, &path, &token, None).await;
    refusals.push((status, body));
  }
  assert_eq!(refusals[0].0, 403, "{}", refusals[0].1);
  assert_eq!(refusals[0], refusals[1]);
  state.db.close().await;
}

// Pentest 2026-11 vuln-0002: a browser session that reveal and export turned
// away could still read every value from the older runtime route.
#[tokio::test]
async fn a_stale_browser_session_reads_no_values_from_the_runtime_route() {
  use super::secrets_import::{browser_call, browser_login, expire_confirmation};

  let (_dir, state, router, cli, id) = admin_environment().await;
  let base = format!("/api/v1/environments/{id}/secrets");
  let runtime = format!("{base}/runtime");
  let (status, _, _) = call(
    &router,
    "PUT",
    &format!("{base}/API_KEY"),
    Some(&cli),
    Some(json!({"value":"stored-fixture-value"})),
  )
  .await;
  assert_eq!(status, 200);
  let (status, created, _) = call(
    &router,
    "POST",
    &format!("/api/v1/environments/{id}/tokens"),
    Some(&cli),
    Some(json!({"name":"deploy","role":"runner"})),
  )
  .await;
  assert_eq!(status, 201, "{created}");
  let runner = created["data"]["plaintextToken"].as_str().unwrap();

  let (cookie, csrf) = browser_login(&router).await;
  let from_browser = || async {
    let request = Request::builder()
      .uri(&runtime)
      .header(header::COOKIE, &cookie)
      .body(Body::empty())
      .unwrap();
    let response = router.clone().oneshot(request).await.unwrap();
    let status = response.status().as_u16();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice::<Value>(&bytes).unwrap())
  };

  // Right after signing in the browser may read them, like reveal.
  let (status, body) = from_browser().await;
  assert_eq!(status, 200, "{body}");
  assert_eq!(body["data"]["entries"][0]["value"], "stored-fixture-value");
  let reads = runtime_reads(&state).await;

  expire_confirmation(&state).await;
  let (status, body) = from_browser().await;
  assert_eq!(status, 403, "{body}");
  assert!(
    body["error"]["RECENT_AUTHENTICATION_REQUIRED"].is_string(),
    "{body}"
  );
  assert!(!body.to_string().contains("stored-fixture-value"));
  assert_eq!(runtime_reads(&state).await, reads, "nothing was read");
  // Reveal and export refuse the same session the same way.
  for path in [format!("{base}/API_KEY/reveal"), format!("{base}/export")] {
    let (status, body) = browser_call(&router, &path, &cookie, Some(&csrf), json!({})).await;
    assert_eq!(status, 403, "{path}: {body}");
    assert!(
      body["error"]["RECENT_AUTHENTICATION_REQUIRED"].is_string(),
      "{path}: {body}"
    );
  }

  // `vault run` signs in with a CLI session or a runner token, and
  // neither is asked to confirm.
  sqlx::query("UPDATE sessions SET recent_auth_at=? WHERE kind='cli'")
    .bind(
      (chrono::Utc::now() - state.config.reauth_interval().unwrap() - chrono::Duration::minutes(1))
        .to_rfc3339(),
    )
    .execute(state.db.pool())
    .await
    .unwrap();
  for token in [cli.as_str(), runner] {
    let (status, body, _) = call(&router, "GET", &runtime, Some(token), None).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["data"]["entries"][0]["value"], "stored-fixture-value");
  }
  state.db.close().await;
}

#[tokio::test]
async fn only_runner_tokens_reach_the_runtime_gate() {
  let (_dir, state, router) = test_app().await;
  let (root, _) = instance(&state, &router).await;
  let (status, body) = send(&router, "GET", GATE, root.cli(), None).await;
  assert_eq!(status, 403);
  assert!(body["error"]["RUNNER_TOKEN_REQUIRED"].is_string(), "{body}");

  let member = person(&router, &root, "member@dopbase.com", "member").await;
  let (status, body) = send(
    &router,
    "POST",
    "/api/v1/users/me/tokens",
    member.browser(),
    Some(json!({"name":"ci","level":"read"})),
  )
  .await;
  assert_eq!(status, 201, "{body}");
  let personal = body["data"]["plaintextToken"].as_str().unwrap();
  let (status, body) = send(&router, "GET", GATE, As::Token(personal), None).await;
  assert_eq!(status, 403);
  assert!(body["error"]["RUNNER_TOKEN_REQUIRED"].is_string(), "{body}");

  let (status, _, _) = call(&router, "GET", GATE, None, None).await;
  assert_eq!(status, 401);
  state.db.close().await;
}

async fn last_used(
  state: &app::state::AppState,
  id: &str,
) -> Option<String> {
  sqlx::query_scalar("SELECT last_used_at FROM runner_tokens WHERE id = ?")
    .bind(id)
    .fetch_one(state.db.pool())
    .await
    .unwrap()
}

async fn set_last_used(
  state: &app::state::AppState,
  id: &str,
  seconds_ago: i64,
) -> String {
  let at = (chrono::Utc::now() - chrono::Duration::seconds(seconds_ago)).to_rfc3339();
  sqlx::query("UPDATE runner_tokens SET last_used_at = ? WHERE id = ?")
    .bind(&at)
    .bind(id)
    .execute(state.db.pool())
    .await
    .unwrap();
  at
}

#[tokio::test]
async fn a_polling_runner_writes_last_used_at_at_most_once_a_minute() {
  let (_dir, state, router) = test_app().await;
  let (root, env) = instance(&state, &router).await;
  let (token, id) = runner(&router, &root, &env["payments/dev"]).await;
  assert_eq!(fetch(&router, &token, None).await.0, 200);
  assert!(last_used(&state, &id).await.is_some());

  let recent = set_last_used(&state, &id, 30).await;
  assert_eq!(fetch(&router, &token, None).await.0, 200);
  assert_eq!(
    last_used(&state, &id).await.as_deref(),
    Some(recent.as_str())
  );

  let old = set_last_used(&state, &id, 61).await;
  assert_eq!(fetch(&router, &token, None).await.0, 200);
  assert!(last_used(&state, &id).await.unwrap() > old);
  state.db.close().await;
}

/// Puts a text file secret.
async fn set_file(
  router: &Router,
  root: &super::grants_access::Person,
  environment_id: &str,
  key: &str,
  value: &str,
) {
  let (status, body) = send(
    router,
    "PUT",
    &format!("/api/v1/environments/{environment_id}/secrets/{key}"),
    root.cli(),
    Some(json!({"value":value,"file":{"name":"cert.pem","encoding":"text"}})),
  )
  .await;
  assert_eq!(status, 200, "{body}");
}

fn values(body: &Value) -> std::collections::BTreeMap<String, String> {
  body["data"]["entries"]
    .as_array()
    .unwrap()
    .iter()
    .map(|entry| {
      (
        entry["key"].as_str().unwrap().to_owned(),
        entry["value"].as_str().unwrap().to_owned(),
      )
    })
    .collect()
}

#[tokio::test]
async fn references_are_filled_in_only_while_the_flag_is_on() {
  let (_dir, state, router) = test_app().await;
  let (root, env) = instance(&state, &router).await;
  let dev = &env["payments/dev"];
  for (key, value) in [
    ("DB_USER", "app"),
    ("DB_PASS", "s3cret"),
    ("DB_URL", "pgsql://${DB_USER}:${DB_PASS}@db:5432"),
    ("BACKUP_CMD", "tar -czf ${HOME}/backup.tgz /data"),
    ("PORT", "${MISSING_PORT:-5432}"),
    ("CERT_OR_NONE", "${TLS_CERT:-none}"),
  ] {
    assert_eq!(set_secret(&router, &root, dev, key, value).await, 200);
  }
  set_file(&router, &root, dev, "TLS_CERT", "cert for ${DB_USER}").await;
  let (token, _) = runner(&router, &root, dev).await;

  // On, as `Features::all()` has it: final values.
  let (status, body, headers) = fetch(&router, &token, None).await;
  assert_eq!(status, 200, "{body}");
  let on = values(&body);
  assert_eq!(on["DB_URL"], "pgsql://app:s3cret@db:5432");
  assert_eq!(on["BACKUP_CMD"], "tar -czf ${HOME}/backup.tgz /data");
  assert_eq!(on["PORT"], "5432");
  assert_eq!(on["CERT_OR_NONE"], "none");
  assert_eq!(on["TLS_CERT"], "cert for ${DB_USER}");
  let on_tag = headers[header::ETAG].to_str().unwrap().to_owned();

  // A signed-in `vault run` reads the other runtime route: same values.
  let (status, signed_in) = send(
    &router,
    "GET",
    &format!("/api/v1/environments/{dev}/secrets/runtime"),
    root.cli(),
    None,
  )
  .await;
  assert_eq!(status, 200, "{signed_in}");
  assert_eq!(values(&signed_in), on);

  // After a restart with the flag off, the old tag no longer matches and
  // values go out as written.
  let off = with_features(
    &state,
    app::services::features::Features {
      secret_references: false,
      ..app::services::features::Features::all()
    },
  );
  let (status, body, headers) = fetch(&off, &token, Some(&on_tag)).await;
  assert_eq!(status, 200, "a flag change ends the run of 304s: {body}");
  let written = values(&body);
  assert_eq!(written["DB_URL"], "pgsql://${DB_USER}:${DB_PASS}@db:5432");
  assert_eq!(written["PORT"], "${MISSING_PORT:-5432}");
  let off_tag = headers[header::ETAG].to_str().unwrap().to_owned();
  assert_ne!(off_tag, on_tag);
  let (status, _, _) = fetch(&off, &token, Some(&off_tag)).await;
  assert_eq!(status, 304);

  // Changing DB_PASS reaches DB_URL with no edit to it.
  assert_eq!(
    set_secret(&router, &root, dev, "DB_PASS", "rotated").await,
    200
  );
  let (_, body, _) = fetch(&router, &token, None).await;
  assert_eq!(values(&body)["DB_URL"], "pgsql://app:rotated@db:5432");
}
