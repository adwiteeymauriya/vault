use std::{sync::atomic::Ordering, time::Duration};

use anyhow::{Context, Result, ensure};
use reqwest::{Client, header::HeaderValue, redirect::Policy};
use serde_json::json;
use sqlx::{SqliteConnection, SqlitePool};
use tokio::task::JoinHandle;
use ulid::Ulid;
use url::Url;
use zeroize::Zeroizing;

use super::token;
use crate::{modules::secrets::repository::NewVersion, state::AppState};

pub(crate) async fn enqueue(
  conn: &mut SqliteConnection,
  destination: &Url,
  rotation: &NewVersion<'_>,
) -> Result<(), sqlx::Error> {
  sqlx::query(
    "INSERT INTO rotation_webhook_outbox
     (id, destination, environment_id, folder_path, key, version, change_type, occurred_at)
     SELECT ?, ?, environment_id, path, ?, ?, ?, ? FROM secret_folders WHERE id = ?",
  )
  .bind(Ulid::new().to_string())
  .bind(token::hash(destination.as_str()))
  .bind(rotation.key)
  .bind(rotation.version)
  .bind(rotation.change.as_str())
  .bind(rotation.now)
  .bind(rotation.environment_id)
  .execute(conn)
  .await?;
  Ok(())
}

#[derive(sqlx::FromRow)]
struct Rotation {
  id: String,
  environment_id: String,
  folder_path: String,
  key: String,
  version: i64,
  change_type: String,
  occurred_at: String,
  attempts: u32,
}

pub(crate) fn start(state: &AppState) -> Result<Option<JoinHandle<()>>> {
  let Some(url) = state.config.rotation_webhook_url.clone() else {
    return Ok(None);
  };
  let authorization = state
    .config
    .rotation_webhook_token_file
    .as_ref()
    .map(|path| {
      let token = Zeroizing::new(
        std::fs::read_to_string(path).context("could not read rotation webhook token file")?,
      );
      let token = token.trim();
      ensure!(
        !token.is_empty() && !token.bytes().any(|b| b.is_ascii_whitespace()),
        "invalid rotation webhook token"
      );
      let mut header = HeaderValue::from_str(&format!("Bearer {token}"))
        .context("invalid rotation webhook token")?;
      header.set_sensitive(true);
      Ok::<_, anyhow::Error>(header)
    })
    .transpose()?;
  let client = Client::builder()
    .redirect(Policy::none())
    .no_proxy()
    .timeout(Duration::from_secs(8))
    .build()?;
  let state = state.clone();
  Ok(Some(tokio::spawn(async move {
    let destination = token::hash(url.as_str());
    let mut tick = tokio::time::interval(Duration::from_secs(2));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
      tick.tick().await;
      if state.maintenance.load(Ordering::SeqCst) {
        continue;
      }
      let pool = state.db.pool();
      if sqlx::query("DELETE FROM rotation_webhook_outbox WHERE expires_at <= unixepoch()")
        .execute(pool)
        .await
        .is_err()
      {
        tracing::warn!("Could not prune the rotation webhook outbox");
        continue;
      }
      for _ in 0..25 {
        if state.maintenance.load(Ordering::SeqCst) {
          break;
        }
        match deliver(pool, &client, &url, &destination, authorization.as_ref()).await {
          Ok(true) => {}
          Ok(false) => break,
          Err(_) => {
            tracing::warn!("Could not process the rotation webhook outbox");
            break;
          }
        }
      }
    }
  })))
}

async fn deliver(
  pool: &SqlitePool,
  client: &Client,
  url: &Url,
  destination: &[u8],
  authorization: Option<&HeaderValue>,
) -> Result<bool, sqlx::Error> {
  let rotation: Option<Rotation> = sqlx::query_as(
    "SELECT id, environment_id, folder_path, key, version, change_type, occurred_at, attempts
     FROM rotation_webhook_outbox WHERE destination = ? AND next_attempt <= unixepoch()
     ORDER BY next_attempt, rowid LIMIT 1",
  )
  .bind(destination)
  .fetch_optional(pool)
  .await?;
  let Some(rotation) = rotation else {
    return Ok(false);
  };
  let mut request = client
    .post(url.clone())
    .header("Idempotency-Key", &rotation.id)
    .json(&json!({
      "id": rotation.id,
      "type": "secret.rotated",
      "environmentId": rotation.environment_id,
      "folderPath": rotation.folder_path,
      "key": rotation.key,
      "version": rotation.version,
      "changeType": rotation.change_type,
      "occurredAt": rotation.occurred_at,
    }));
  if let Some(value) = authorization {
    request = request.header(reqwest::header::AUTHORIZATION, value);
  }
  if request
    .send()
    .await
    .is_ok_and(|response| response.status().is_success())
  {
    sqlx::query("DELETE FROM rotation_webhook_outbox WHERE id = ?")
      .bind(&rotation.id)
      .execute(pool)
      .await?;
  } else {
    let delay = 10_i64 << rotation.attempts.min(8);
    sqlx::query("UPDATE rotation_webhook_outbox SET attempts = attempts + 1, next_attempt = unixepoch() + ? WHERE id = ?")
      .bind(delay).bind(&rotation.id).execute(pool).await?;
    tracing::warn!(event_id = %rotation.id, "Rotation webhook delivery failed and will be retried");
  }
  Ok(true)
}

#[cfg(test)]
mod tests {
  use super::*;
  use axum::{
    Json, Router,
    http::{HeaderMap, StatusCode},
    routing::post,
  };
  use serde_json::Value;

  #[tokio::test]
  async fn delivery_retries_with_the_same_event_id_and_metadata_only() {
    let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
    sqlx::raw_sql(include_str!(
      "../../migrations/20261220000000_rotation_webhook.up.sql"
    ))
    .execute(&pool)
    .await
    .unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = Url::parse(&format!(
      "http://{}/rotation",
      listener.local_addr().unwrap()
    ))
    .unwrap();
    let (sent, mut received) = tokio::sync::mpsc::channel(2);
    let server = tokio::spawn(async move {
      let attempts = std::sync::Arc::new(std::sync::atomic::AtomicU32::new(0));
      let handler = move |headers: HeaderMap, Json(body): Json<Value>| {
        let first = attempts.fetch_add(1, Ordering::SeqCst) == 0;
        let sent = sent.clone();
        async move {
          sent.send((headers, body)).await.unwrap();
          if first {
            StatusCode::SERVICE_UNAVAILABLE
          } else {
            StatusCode::NO_CONTENT
          }
        }
      };
      axum::serve(listener, Router::new().route("/rotation", post(handler)))
        .await
        .unwrap();
    });

    let destination = token::hash(url.as_str());
    sqlx::query(
      "INSERT INTO rotation_webhook_outbox        (id,destination,environment_id,folder_path,key,version,change_type,occurred_at)        VALUES ('event-1',?,'env_01','/app','API_KEY',2,'updated','2026-12-20T00:00:00Z')",
    ).bind(&destination).execute(&pool).await.unwrap();
    let client = Client::builder()
      .no_proxy()
      .timeout(Duration::from_secs(3))
      .build()
      .unwrap();
    let auth = HeaderValue::from_static("Bearer synthetic-hook-token");
    assert!(
      deliver(&pool, &client, &url, &destination, Some(&auth))
        .await
        .unwrap()
    );
    assert!(
      !deliver(&pool, &client, &url, &destination, Some(&auth))
        .await
        .unwrap()
    );
    sqlx::query("UPDATE rotation_webhook_outbox SET next_attempt = unixepoch()")
      .execute(&pool)
      .await
      .unwrap();
    assert!(
      deliver(&pool, &client, &url, &destination, Some(&auth))
        .await
        .unwrap()
    );
    assert!(
      !deliver(&pool, &client, &url, &destination, Some(&auth))
        .await
        .unwrap()
    );
    for _ in 0..2 {
      let (headers, body) = received.try_recv().unwrap();
      assert_eq!(headers["idempotency-key"], "event-1");
      assert_eq!(headers["authorization"], auth);
      assert_eq!(
        body,
        json!({
          "id": "event-1", "type": "secret.rotated", "environmentId": "env_01",
          "folderPath": "/app", "key": "API_KEY", "version": 2, "changeType": "updated",
          "occurredAt": "2026-12-20T00:00:00Z"
        })
      );
    }
    server.abort();
  }
}
