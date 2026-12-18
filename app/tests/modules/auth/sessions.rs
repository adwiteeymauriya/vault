use super::*;
use app::utils::time::Stamp;

/// The session's `last_used_at` and `idle_expires_at`, as stored.
async fn session_times(state: &app::state::AppState) -> (String, String) {
  sqlx::query_as("SELECT last_used_at, idle_expires_at FROM sessions WHERE kind = 'cli'")
    .fetch_one(state.db.pool())
    .await
    .unwrap()
}

/// Moves the session's last use `seconds` into the past and returns the
/// stored pair.
async fn last_used_ago(
  state: &app::state::AppState,
  seconds: i64,
) -> (String, String) {
  sqlx::query("UPDATE sessions SET last_used_at = $1 WHERE kind = 'cli'")
    .bind((chrono::Utc::now() - chrono::Duration::seconds(seconds)).stamp())
    .execute(state.db.pool())
    .await
    .unwrap();
  session_times(state).await
}

#[tokio::test]
async fn a_session_records_its_last_use_at_most_once_a_minute() {
  let (_dir, state, router) = test_app().await;
  let token = bootstrap_admin(&state, &router).await;

  let recent = last_used_ago(&state, 30).await;
  let (status, _, _) = call(&router, "GET", "/api/v1/projects", Some(&token), None).await;
  assert_eq!(status, 200);
  assert_eq!(session_times(&state).await, recent);

  let old = last_used_ago(&state, 61).await;
  let (status, _, _) = call(&router, "GET", "/api/v1/projects", Some(&token), None).await;
  assert_eq!(status, 200);
  let (last_used, idle) = session_times(&state).await;
  assert!(last_used > old.0, "{last_used} <= {}", old.0);
  assert!(idle > old.1, "{idle} <= {}", old.1);

  // Skipping the write never keeps a session past its idle deadline.
  sqlx::query("UPDATE sessions SET last_used_at = $1, idle_expires_at = $2 WHERE kind = 'cli'")
    .bind(chrono::Utc::now().stamp())
    .bind((chrono::Utc::now() - chrono::Duration::seconds(1)).stamp())
    .execute(state.db.pool())
    .await
    .unwrap();
  let (status, _, _) = call(&router, "GET", "/api/v1/projects", Some(&token), None).await;
  assert_eq!(status, 401);
  state.db.close().await;
}

#[tokio::test]
async fn a_cli_session_token_is_refused_as_a_browser_cookie() {
  let (_dir, state, router) = test_app().await;
  let token = bootstrap_admin(&state, &router).await;

  let request = Request::builder()
    .method("GET")
    .uri("/api/v1/projects")
    .header(header::COOKIE, format!("dopbase_session={token}"))
    .body(Body::empty())
    .unwrap();
  let response = router.clone().oneshot(request).await.unwrap();
  let status = response.status().as_u16();
  let body: Value =
    serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
  assert_eq!(status, 401, "{body}");
  assert_eq!(
    body["error"]["AUTHENTICATION_INVALID"],
    "The session type is invalid."
  );
  state.db.close().await;
}
