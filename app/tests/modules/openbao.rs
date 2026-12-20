use super::*;

const READ: &str = "/v1/secret/data/concurrency-test/production";

async fn read(
  router: &Router,
  runner: &str,
) -> (u16, Value) {
  let request = Request::builder()
    .uri(READ)
    .header("x-vault-token", runner)
    .body(Body::empty())
    .unwrap();
  let response = router.clone().oneshot(request).await.unwrap();
  let status = response.status().as_u16();
  let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
  (status, serde_json::from_slice(&bytes).unwrap())
}

#[tokio::test]
async fn openbao_defaults_off_and_rejects_expired_runner_tokens() {
  let (_dir, mut state, default_router, token, environment) = admin_environment().await;
  let (status, created, _) = call(
    &default_router,
    "POST",
    &format!("/api/v1/environments/{environment}/tokens"),
    Some(&token),
    Some(json!({"name":"doco","role":"runner","expiresIn":"1h"})),
  )
  .await;
  assert_eq!(status, 201, "{created}");
  let runner = created["data"]["plaintextToken"].as_str().unwrap();
  assert_eq!(read(&default_router, runner).await.0, 404);

  std::sync::Arc::make_mut(&mut state.config).openbao_mount = Some("secret".into());
  let router = app::server::router(state.clone());
  assert_eq!(read(&router, runner).await.0, 200);
  assert_eq!(read(&router, &token).await.0, 403);

  sqlx::query("UPDATE runner_tokens SET expires_at='2020-01-01T00:00:00Z' WHERE id=?")
    .bind(created["data"]["token"]["id"].as_str().unwrap())
    .execute(state.db.pool())
    .await
    .unwrap();
  assert_eq!(
    read(&router, runner).await,
    (403, json!({"errors":["permission denied"]}))
  );
}
