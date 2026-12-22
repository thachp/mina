use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode, header},
};
use mina_production_core::{
    CaregiverStore,
    gateway::{AuthorizationFailure, Settings, TokenVerifier, router},
};
use serde_json::{Value, json};
use sqlx::PgPool;
use tower::ServiceExt;
use uuid::Uuid;

#[derive(Clone)]
struct SyntheticVerifier;
impl TokenVerifier for SyntheticVerifier {
    async fn verify(&self, token: &str) -> Result<String, AuthorizationFailure> {
        match token {
            "owner-token" => Ok("owner".into()),
            "caregiver-token" => Ok("caregiver".into()),
            "unknown-account" => Ok("not-enrolled".into()),
            "wrong-scope" => Err(AuthorizationFailure::InsufficientScope),
            "upstream-unavailable" => Err(AuthorizationFailure::Unavailable),
            _ => Err(AuthorizationFailure::Invalid),
        }
    }
}

async fn post(
    app: &Router,
    token: Option<&str>,
    method: &str,
    params: Value,
) -> (StatusCode, Value) {
    let mut request = Request::post("/mcp")
        .header(header::HOST, "mina.example.test")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ACCEPT, "application/json, text/event-stream")
        .header("mcp-protocol-version", "2025-11-25");
    if let Some(token) = token {
        request = request.header(header::AUTHORIZATION, format!("Bearer {token}"));
    }
    let response = app
        .clone()
        .oneshot(
            request
                .body(Body::from(
                    json!({"jsonrpc":"2.0","id":1,"method":method,"params":params}).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let raw = to_bytes(response.into_body(), 64_000).await.unwrap();
    let raw = std::str::from_utf8(&raw).unwrap();
    let payload = raw
        .lines()
        .find_map(|line| line.strip_prefix("data: "))
        .unwrap_or(raw);
    (
        status,
        serde_json::from_str(payload).unwrap_or_else(|_| json!({"raw":raw})),
    )
}

#[sqlx::test(migrator = "mina_production_core::MIGRATOR")]
async fn mcp_connect_log_query_and_revoke(pool: PgPool) {
    let settings = Settings::new(
        "https://issuer.example.test/",
        "https://mina.example.test/mcp",
        "https://issuer.example.test/introspect",
        "synthetic-resource".into(),
        "synthetic-secret-not-production".into(),
    )
    .unwrap();
    let store = CaregiverStore::new(pool);
    let issuer = "https://issuer.example.test/";
    let owner = store.bind_verified_identity(issuer, "owner").await.unwrap();
    let caregiver = store
        .bind_verified_identity(issuer, "caregiver")
        .await
        .unwrap();
    let profile = store
        .create_profile(owner, "Synthetic profile")
        .await
        .unwrap();
    store
        .grant_caregiver(owner, profile, caregiver)
        .await
        .unwrap();
    let app = router(store.clone(), settings, SyntheticVerifier);
    let meta = app
        .clone()
        .oneshot(
            Request::get("/.well-known/oauth-protected-resource/mcp")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(meta.status(), StatusCode::OK);
    let data: Value =
        serde_json::from_slice(&to_bytes(meta.into_body(), 4096).await.unwrap()).unwrap();
    assert_eq!(data["resource"], "https://mina.example.test/mcp");
    assert_eq!(
        post(&app, None, "tools/list", json!({})).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        post(&app, Some("invalid"), "tools/list", json!({})).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        post(&app, Some("wrong-scope"), "tools/list", json!({}))
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        post(&app, Some("unknown-account"), "tools/list", json!({}))
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        post(&app, Some("upstream-unavailable"), "tools/list", json!({}))
            .await
            .0,
        StatusCode::SERVICE_UNAVAILABLE
    );
    let (status,body)=post(&app,Some("caregiver-token"),"initialize",json!({"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"synthetic-harness","version":"0.0.0"}})).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["result"]["protocolVersion"], "2025-11-25", "{body}");
    let (_, tools) = post(&app, Some("caregiver-token"), "tools/list", json!({})).await;
    assert_eq!(
        tools["result"]["tools"].as_array().map(|a| a.len()),
        Some(3),
        "{tools}"
    );
    let key = Uuid::new_v4();
    let add = json!({"name":"log_event","arguments":{"profile_id":profile,"idempotency_key":key,
        "occurred_at":"2025-11-30T09:00:00Z","event":{"kind":"feeding","offered_ml":90,"consumed_ml":60,"certainty":"estimated"}}});
    let (_, logged) = post(&app, Some("caregiver-token"), "tools/call", add.clone()).await;
    assert!(
        logged["result"]["content"][0]["text"]
            .as_str()
            .unwrap_or("")
            .contains("consumed_ml"),
        "{logged}"
    );
    let query = json!({"name":"query_events","arguments":{"profile_id":profile,"from":"2025-11-30T00:00:00Z","to":"2025-12-01T00:00:00Z"}});
    let (_, timeline) = post(&app, Some("owner-token"), "tools/call", query.clone()).await;
    assert!(
        timeline["result"]["content"][0]["text"]
            .as_str()
            .unwrap_or("")
            .contains("estimated"),
        "{timeline}"
    );
    store
        .revoke_caregiver(owner, profile, caregiver)
        .await
        .unwrap();
    for request in [query, add] {
        let (_, result) = post(&app, Some("caregiver-token"), "tools/call", request).await;
        assert_eq!(result["result"]["isError"], true, "{result}");
        assert_eq!(
            result["result"]["content"][0]["text"], "Access denied",
            "{result}"
        );
    }
}
