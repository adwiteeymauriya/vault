use tempfile::TempDir;
#[tokio::test]
async fn restore_rejects_when_server_is_offline() {
  use clap::Parser;

  let dir = TempDir::new().unwrap();
  let backup_file = dir.path().join("test_backup.dop");
  std::fs::write(&backup_file, b"dummy content").unwrap();

  let cli = app::cli::args::Cli::try_parse_from([
    "dopbase",
    "--data-dir",
    dir.path().to_str().unwrap(),
    "--server",
    "http://127.0.0.1:1",
    "restore",
    backup_file.to_str().unwrap(),
    "--yes",
  ])
  .unwrap();

  let err = app::cli::commands::execute(cli).await.unwrap_err();
  let msg = err.to_string();
  assert!(
    msg.contains("Cannot perform restore: Vault server at http://127.0.0.1:1 is not connected or offline (live status required)"),
    "unexpected message: {msg}"
  );
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn restore_commands_upload_to_initialized_and_bootstrap_instances() {
  use super::support::{Fixture, PASSWORD, failure, terminal::Terminal};
  let source = Fixture::new().await;
  source.environment().await;
  let path = source.directory.path().join("snapshot.dop");
  source
    .json(&["backup", "cli-restore", "--output", path.to_str().unwrap()])
    .await;
  failure(
    &source.run(&["restore", "missing.dop", "--yes"]).await,
    "Backup file not found",
  );
  let invalid = source.directory.path().join("invalid.txt");
  std::fs::write(&invalid, b"preserve").unwrap();
  failure(
    &source
      .run(&["restore", invalid.to_str().unwrap(), "--yes"])
      .await,
    ".dop extension",
  );
  failure(
    &source.run(&["restore", path.to_str().unwrap()]).await,
    "Pass --yes",
  );
  source.json(&["project", "create", "after-snapshot"]).await;
  let mut command = source.command();
  command.args(["--json", "restore", path.to_str().unwrap(), "--yes"]);
  let mut terminal = Terminal::new(command);
  terminal.reply("Password:", &format!("{PASSWORD}\r"));
  assert!(terminal.finish().success());
  assert!(terminal.transcript.contains("\"restored\": true"));
  assert!(!terminal.transcript.contains(PASSWORD));
  let projects = source.json(&["project", "list"]).await;
  assert_eq!(projects.as_array().unwrap().len(), 1);
  assert_eq!(projects[0]["name"], "fixture");
  let target = Fixture::uninitialized().await;
  failure(
    &target
      .run(&["restore", path.to_str().unwrap(), "--yes"])
      .await,
    "--setup-token is required",
  );
  let token = target.state.setup.read().await.token.clone().unwrap();
  let key = source.data_dir.join("master.key");
  let restored = target
    .json(&[
      "restore",
      path.to_str().unwrap(),
      "--key",
      key.to_str().unwrap(),
      "--setup-token",
      &token,
      "--yes",
    ])
    .await;
  assert_eq!(restored["restored"], true);
  let initialized: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM projects WHERE name='fixture'")
    .fetch_one(target.state.db.pool())
    .await
    .unwrap();
  assert_eq!(initialized, 1);
  assert!(target.state.setup.read().await.token.is_none());
}

/// A server that wants setup and answers a restore with `upgrade`, the
/// report a server sends after upgrading a 0.1.x backup.
async fn upgrading_server(upgrade: serde_json::Value) -> (String, tokio::task::JoinHandle<()>) {
  use axum::{
    Json, Router,
    routing::{get, post},
  };
  use serde_json::json;
  let router = Router::new()
    .route(
      "/api/v1/health",
      get(|| async { Json(json!({"data":{"status":"ok"}})) }),
    )
    .route(
      "/api/v1/bootstrap/status",
      get(|| async { Json(json!({"data":{"state":"setupRequired"}})) }),
    )
    .route(
      "/api/v1/bootstrap/restore",
      post(move || async move { Json(json!({"data":{"restored":true,"upgrade":upgrade}})) }),
    );
  super::support::serve(router).await
}

/// Restores a dummy backup through `url` and returns the CLI's output.
async fn restore_through(url: &str) -> std::process::Output {
  let directory = TempDir::new().unwrap();
  let path = directory.path().join("old.dop");
  std::fs::write(&path, b"sealed").unwrap();
  let mut command = super::support::command(directory.path());
  command.args([
    "--server",
    url,
    "restore",
    path.to_str().unwrap(),
    "--setup-token",
    "setup",
    "--yes",
  ]);
  super::support::output(command, None).await
}

#[tokio::test(flavor = "multi_thread")]
async fn restore_summary_lists_what_upgrading_a_0_1_x_backup_left_out_and_changed() {
  use super::support::field;
  let (url, task) = upgrading_server(serde_json::json!({
    "dropped": [{"rows":2,"table":"sessions","reason":"everyone signs in again"}],
    "changed": [{"rows":3,"table":"personal_tokens","reason":"lifetime capped"}],
    "archivedAuditRecords": 4,
    "auditArchive": "/data/audit-0.1.jsonl"
  }))
  .await;
  let restored = restore_through(&url).await;
  task.abort();
  assert!(
    restored.status.success(),
    "{}",
    String::from_utf8_lossy(&restored.stderr)
  );
  assert_eq!(
    field(&restored.stdout, "Left out:"),
    "2 sessions (everyone signs in again)"
  );
  assert_eq!(
    field(&restored.stdout, "Changed:"),
    "3 personal_tokens (lifetime capped)"
  );
  assert!(field(&restored.stdout, "Audit archive:").starts_with("4 record(s)"));
  assert!(field(&restored.stdout, "Audit archive:").ends_with("/data/audit-0.1.jsonl"));
}

#[tokio::test(flavor = "multi_thread")]
async fn restore_summary_names_no_audit_archive_when_none_was_written() {
  let (url, task) = upgrading_server(serde_json::json!({
    "dropped": [],
    "changed": [],
    "archivedAuditRecords": 0
  }))
  .await;
  let restored = restore_through(&url).await;
  task.abort();
  assert!(restored.status.success());
  let text = String::from_utf8_lossy(&restored.stdout);
  assert!(text.contains("Next:"), "{text}");
  assert!(!text.contains("Audit archive:"), "{text}");
}

#[tokio::test(flavor = "multi_thread")]
async fn restore_takes_the_master_key_as_hex_text_and_names_the_sign_in_page() {
  use super::support::{Fixture, field};
  let source = Fixture::new().await;
  source.environment().await;
  let path = source.directory.path().join("snapshot.dop");
  source
    .json(&["backup", "inline", "--output", path.to_str().unwrap()])
    .await;
  let raw = std::fs::read(source.data_dir.join("master.key")).unwrap();
  let key = if raw.len() == 32 {
    hex::encode(&raw)
  } else {
    String::from_utf8(raw).unwrap().trim().to_owned()
  };
  let target = Fixture::uninitialized().await;
  let token = target.state.setup.read().await.token.clone().unwrap();
  let restored = target
    .run(&[
      "restore",
      path.to_str().unwrap(),
      "--key",
      &key,
      "--setup-token",
      &token,
      "--yes",
    ])
    .await;
  assert!(
    restored.status.success(),
    "{}",
    String::from_utf8_lossy(&restored.stderr)
  );
  assert_eq!(
    field(&restored.stdout, "Sign in:"),
    format!("{}/login", target.url)
  );
  let projects: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM projects WHERE name='fixture'")
    .fetch_one(target.state.db.pool())
    .await
    .unwrap();
  assert_eq!(projects, 1);
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn restore_on_a_running_instance_names_the_uploaded_backup() {
  use super::support::{Fixture, PASSWORD, field, terminal::Terminal};
  let fixture = Fixture::new().await;
  fixture.environment().await;
  let path = fixture.directory.path().join("before.dop");
  fixture
    .json(&["backup", "before", "--output", path.to_str().unwrap()])
    .await;
  fixture.json(&["project", "create", "after-backup"]).await;
  let mut command = fixture.command();
  command.args(["restore", path.to_str().unwrap(), "--yes"]);
  let mut terminal = Terminal::new(command);
  terminal.reply("Password:", &format!("{PASSWORD}\r"));
  assert!(terminal.finish().success(), "{}", terminal.transcript);
  let key = field(terminal.transcript.as_bytes(), "Key:");
  let backups = fixture
    .request(reqwest::Method::GET, "/api/v1/backups", None)
    .await;
  assert!(
    backups
      .as_array()
      .unwrap()
      .iter()
      .any(|backup| backup["key"] == key.as_str()),
    "{key} not in {backups}"
  );
  let projects = fixture.json(&["project", "list"]).await;
  assert_eq!(projects.as_array().unwrap().len(), 1);
}
