use super::support::{Fixture, failure};
use reqwest::Method;

#[tokio::test(flavor = "multi_thread")]
async fn project_commands_preserve_identity_and_require_delete_confirmation() {
  let fixture = Fixture::new().await;
  let created = fixture.json(&["project", "create", "billing"]).await;
  let id = created["id"].as_str().unwrap();
  assert_eq!(created["name"], "billing");
  assert_eq!(
    fixture.json(&["project", "show", id]).await["name"],
    "billing"
  );
  let listed = fixture.json(&["project", "list"]).await;
  assert_eq!(listed.as_array().unwrap().len(), 1);
  assert_eq!(listed[0]["id"], id);
  let renamed = fixture
    .json(&["project", "rename", "billing", "payments"])
    .await;
  assert_eq!(renamed["id"], id);
  assert_eq!(renamed["name"], "payments");
  failure(
    &fixture.run(&["project", "delete", "payments"]).await,
    "Pass --yes",
  );
  assert_eq!(
    fixture
      .request(Method::GET, "/api/v1/projects", None)
      .await
      .as_array()
      .unwrap()
      .len(),
    1
  );
  let deleted = fixture
    .json(&["project", "delete", "payments", "--yes"])
    .await;
  assert_eq!(deleted["affected"]["projects"], 1);
  assert!(
    fixture
      .json(&["project", "list"])
      .await
      .as_array()
      .unwrap()
      .is_empty()
  );
}

#[tokio::test(flavor = "multi_thread")]
async fn agent_metadata_project_commands_use_environment_and_saved_credentials() {
  use super::support::{output, success};
  let fixture = Fixture::new().await;
  let environment = fixture.environment().await;
  let created = fixture.agent_token().await;
  let token = created["plaintextToken"].as_str().unwrap();
  for saved in [false, true] {
    if saved {
      app::cli::session::save(&fixture.resolved(), token, None).unwrap();
    }
    for arguments in [
      ["project", "list"].as_slice(),
      ["project", "show", "fixture"].as_slice(),
    ] {
      let mut command = fixture.command();
      if !saved {
        command.env("DOPBASE_TOKEN", token);
      }
      command.args(["--json"]).args(arguments);
      let result = output(command, None).await;
      let value = success(&result);
      assert_eq!(
        if value.is_array() {
          &value[0]["name"]
        } else {
          &value["name"]
        },
        "fixture"
      );
      assert!(!String::from_utf8_lossy(&result.stdout).contains(token));
    }
  }
  assert!(!environment.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn agent_metadata_rejects_invalid_expired_and_revoked_tokens_without_fallback() {
  use super::support::{failure, output};
  let fixture = Fixture::new().await;
  let id = fixture.environment().await;
  let created = fixture.agent_token().await;
  let token = created["plaintextToken"].as_str().unwrap();
  let token_id = created["token"]["id"].as_str().unwrap();
  for scenario in ["invalid", "expired", "revoked"] {
    let credential = if scenario == "invalid" {
      "dpa_unknown_credential"
    } else {
      token
    };
    let column = if scenario == "expired" {
      "expires_at"
    } else {
      "revoked_at"
    };
    if scenario != "invalid" {
      sqlx::query(&format!("UPDATE personal_tokens SET {column}=? WHERE id=?"))
        .bind((chrono::Utc::now() - chrono::Duration::seconds(1)).to_rfc3339())
        .bind(token_id)
        .execute(fixture.state.db.pool())
        .await
        .unwrap();
    }
    for arguments in [
      vec!["project", "list"],
      vec!["project", "show", "fixture"],
      vec!["env", "list", "fixture"],
      vec!["env", "show", &id],
      vec!["secret", "list", &id],
      vec!["secret", "get", &id, "API_KEY"],
    ] {
      let mut command = fixture.command();
      command.env("DOPBASE_TOKEN", credential).args(arguments);
      let result = output(command, None).await;
      failure(&result, "AUTHENTICATION_INVALID");
      assert!(result.stdout.is_empty());
      assert!(!String::from_utf8_lossy(&result.stderr).contains(credential));
    }
    if scenario != "invalid" {
      // Personal tokens always expire, so an expired one gets a future
      // expiry back rather than none.
      let reset = (column == "expires_at")
        .then(|| (chrono::Utc::now() + chrono::Duration::days(1)).to_rfc3339());
      sqlx::query(&format!("UPDATE personal_tokens SET {column}=? WHERE id=?"))
        .bind(reset)
        .bind(token_id)
        .execute(fixture.state.db.pool())
        .await
        .unwrap();
    }
  }
}

#[tokio::test(flavor = "multi_thread")]
async fn agent_metadata_requests_skip_the_human_session_preflight() {
  use super::support::{command, output, serve, success};
  use axum::{
    Json, Router, extract::State, http::StatusCode, response::IntoResponse, routing::get,
  };
  use serde_json::json;
  use std::sync::{Arc, Mutex};
  async fn session(State(requests): State<Arc<Mutex<Vec<&'static str>>>>) -> impl IntoResponse {
    requests.lock().unwrap().push("session");
    (
      StatusCode::FORBIDDEN,
      Json(json!({"error":{"AUTHORIZATION_DENIED":"Human sessions only."}})),
    )
  }
  async fn projects(
    State(requests): State<Arc<Mutex<Vec<&'static str>>>>
  ) -> Json<serde_json::Value> {
    requests.lock().unwrap().push("projects");
    Json(json!({"data":[{"id":"prj_fixture","name":"fixture"}]}))
  }
  let requests = Arc::new(Mutex::new(Vec::new()));
  let router = Router::new()
    .route("/api/v1/auth/session", get(session))
    .route("/api/v1/projects", get(projects))
    .with_state(requests.clone());
  let (url, server) = serve(router).await;
  let directory = tempfile::TempDir::new().unwrap();
  let mut cmd = command(directory.path());
  cmd
    .env("DOPBASE_TOKEN", "dpa_fixture_metadata")
    .args(["--server", &url, "--json", "project", "list"]);
  let result = output(cmd, None).await;
  server.abort();
  assert_eq!(success(&result)[0]["name"], "fixture");
  assert_eq!(*requests.lock().unwrap(), ["projects"]);
}

// Production review, must fix 6: `project delete 'app#old'` sent
// `/projects/app#old`, and the server deleted the project `app`.
#[tokio::test(flavor = "multi_thread")]
async fn a_name_with_url_syntax_reaches_no_other_project() {
  let fixture = Fixture::new().await;
  fixture.json(&["project", "create", "app"]).await;
  for name in ["app#old", "app?force=1", "app/environments"] {
    let result = fixture.run(&["project", "delete", name, "--yes"]).await;
    failure(&result, "PROJECT_NOT_FOUND");
  }
  let listed = fixture.json(&["project", "list"]).await;
  assert_eq!(listed[0]["name"], "app", "{listed}");
}

/// A server whose session route answers `status`, for the credential check
/// every person's command makes first.
async fn session_answers(status: axum::http::StatusCode) -> (String, tokio::task::JoinHandle<()>) {
  use super::support::serve;
  use axum::{Json, Router, routing::get};
  let router = Router::new().route(
    "/api/v1/auth/session",
    get(move || async move {
      (
        status,
        Json(serde_json::json!({"error":{"SERVER_FAILED":"The server failed."}})),
      )
    }),
  );
  serve(router).await
}

// Production review, must fix 7: any failed session check meant "not
// signed in", so an outage read as a bad credential or a password prompt.
#[tokio::test(flavor = "multi_thread")]
async fn a_failing_server_is_reported_as_that_and_not_as_a_bad_credential() {
  use super::support::{command, output};
  use axum::http::StatusCode;
  let directory = tempfile::TempDir::new().unwrap();
  let run = |url: String| {
    let mut cmd = command(directory.path());
    cmd
      .env("DOPBASE_TOKEN", "dbc_fixture_session")
      .args(["--server", &url, "project", "list"]);
    output(cmd, None)
  };

  let (url, server) = session_answers(StatusCode::INTERNAL_SERVER_ERROR).await;
  let result = run(url).await;
  server.abort();
  failure(&result, "SERVER_FAILED: The server failed.");
  assert!(!String::from_utf8_lossy(&result.stderr).contains("the token in DOPBASE_TOKEN"));

  let result = run("http://127.0.0.1:1".into()).await;
  failure(
    &result,
    "Could not connect to Dopbase at http://127.0.0.1:1",
  );
  assert!(!String::from_utf8_lossy(&result.stderr).contains("the token in DOPBASE_TOKEN"));

  // A credential the server refuses still reads as one, and an unknown
  // token reads differently from one that can't act for a person.
  for (status, expected) in [
    (
      StatusCode::UNAUTHORIZED,
      "the token in DOPBASE_TOKEN is invalid, expired or revoked",
    ),
    (
      StatusCode::FORBIDDEN,
      "the token in DOPBASE_TOKEN can't run this command",
    ),
  ] {
    let (url, server) = session_answers(status).await;
    let result = run(url).await;
    server.abort();
    failure(&result, expected);
  }
}

#[tokio::test(flavor = "multi_thread")]
async fn project_list_prints_a_row_per_project() {
  use super::support::row;
  let fixture = Fixture::new().await;
  let billing = fixture.json(&["project", "create", "billing"]).await;
  let search = fixture.json(&["project", "create", "search"]).await;
  let listed = fixture.run(&["project", "list"]).await;
  assert!(listed.status.success());
  for project in [billing, search] {
    let cells = row(&listed.stdout, project["id"].as_str().unwrap());
    assert_eq!(cells[0], project["name"]);
  }
}

#[tokio::test(flavor = "multi_thread")]
async fn project_show_prints_the_project_s_name_and_id() {
  use super::support::field;
  let fixture = Fixture::new().await;
  let created = fixture.json(&["project", "create", "billing"]).await;
  let shown = fixture.run(&["project", "show", "billing"]).await;
  assert!(shown.status.success());
  assert_eq!(field(&shown.stdout, "Name:"), "billing");
  assert_eq!(field(&shown.stdout, "ID:"), created["id"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn project_rename_reports_the_new_name_and_keeps_the_id() {
  let fixture = Fixture::new().await;
  let created = fixture.json(&["project", "create", "billing"]).await;
  let id = created["id"].as_str().unwrap();
  let renamed = fixture
    .run(&["project", "rename", "billing", "payments"])
    .await;
  assert!(renamed.status.success());
  let text = String::from_utf8_lossy(&renamed.stdout);
  assert!(text.contains(&format!("payments ({id})")), "{text}");
  assert_eq!(
    fixture.json(&["project", "show", id]).await["name"],
    "payments"
  );
}

#[tokio::test(flavor = "multi_thread")]
async fn project_delete_counts_what_it_removed() {
  use super::support::field;
  let fixture = Fixture::new().await;
  let id = fixture.environment().await;
  for key in ["FIRST", "SECOND"] {
    fixture
      .request(
        Method::PUT,
        &format!("/api/v1/environments/{id}/secrets/{key}"),
        Some(serde_json::json!({"value":"private"})),
      )
      .await;
  }
  fixture
    .json(&["token", "create", &id, "--name", "deploy"])
    .await;
  let deleted = fixture
    .run(&["project", "delete", "fixture", "--yes"])
    .await;
  assert!(deleted.status.success());
  for (label, count) in [
    ("Projects:", "1"),
    ("Environments:", "1"),
    ("Secrets:", "2"),
    ("Tokens:", "1"),
  ] {
    assert_eq!(field(&deleted.stdout, label), count, "{label}");
  }
}
