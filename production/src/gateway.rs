//! MCP resource server. An independent OAuth authorization server issues and introspects tokens.
use crate::{AccountId, CaregiverStore, Cursor, Error, Event};
use axum::{
    Json, Router,
    extract::{Request, State},
    http::{HeaderName, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{any, get},
};
use chrono::{DateTime, Utc};
use reqwest::{Client, Url};
use rmcp::{
    ServerHandler,
    handler::server::wrapper::Parameters,
    model::{CallToolResult, ContentBlock, ErrorData, ServerCapabilities, ServerConfig},
    tool, tool_handler, tool_router,
    transport::streamable_http_server::{
        StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
    },
};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{future::Future, sync::Arc, time::Duration};
use tower::ServiceExt;
use uuid::Uuid;

const SCOPE: &str = "mcp:access";
const METADATA: &str = "/.well-known/oauth-protected-resource/mcp";

#[derive(Clone)]
pub struct Settings {
    issuer: String,
    resource: Url,
    introspection_url: Url,
    introspection_client: String,
    introspection_secret: String,
}

#[derive(Debug, thiserror::Error)]
#[error("Invalid OAuth settings")]
pub struct InvalidSettings;

impl Settings {
    pub fn new(
        issuer: &str,
        resource: &str,
        introspection_url: &str,
        introspection_client: String,
        introspection_secret: String,
    ) -> Result<Self, InvalidSettings> {
        fn endpoint(input: &str) -> Result<Url, InvalidSettings> {
            let u = Url::parse(input).map_err(|_| InvalidSettings)?;
            if u.scheme() != "https"
                || u.host_str().is_none()
                || !u.username().is_empty()
                || u.password().is_some()
                || u.query().is_some()
                || u.fragment().is_some()
                || u.as_str().len() > 512
            {
                return Err(InvalidSettings);
            }
            Ok(u)
        }
        let issuer_url = endpoint(issuer)?;
        let resource = endpoint(resource)?;
        let introspection_url = endpoint(introspection_url)?;
        // Known resource issuer endpoints only. Redirects are not accepted by the HTTP client.
        if resource.path() != "/mcp"
            || introspection_url.origin() != issuer_url.origin()
            || !safe_client_field(&introspection_client, 1)
            || !safe_client_field(&introspection_secret, 24)
        {
            return Err(InvalidSettings);
        }
        Ok(Self {
            issuer: issuer.to_owned(),
            resource,
            introspection_url,
            introspection_client,
            introspection_secret,
        })
    }
}

fn safe_client_field(value: &str, min: usize) -> bool {
    (min..=512).contains(&value.len())
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.' | b'~'))
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Audience {
    One(String),
    Many(Vec<String>),
}

#[derive(Deserialize)]
struct Introspection {
    active: bool,
    iss: Option<String>,
    sub: Option<String>,
    aud: Option<Audience>,
    exp: Option<i64>,
    scope: Option<String>,
    token_type: Option<String>,
}

#[derive(Debug)]
pub enum AuthorizationFailure {
    Invalid,
    InsufficientScope,
    Unavailable,
}

impl Introspection {
    fn validated_subject(
        self,
        settings: &Settings,
        now: i64,
    ) -> Result<String, AuthorizationFailure> {
        let audience = match self.aud {
            Some(Audience::One(ref a)) => a == settings.resource.as_str(),
            Some(Audience::Many(ref a)) => a.iter().any(|item| item == settings.resource.as_str()),
            None => false,
        };
        if !self.active
            || self.iss.as_deref() != Some(settings.issuer.as_str())
            || !audience
            || !self.exp.is_some_and(|e| e > now)
            || !self
                .token_type
                .as_deref()
                .is_some_and(|t| t.eq_ignore_ascii_case("bearer"))
        {
            return Err(AuthorizationFailure::Invalid);
        }
        if !self
            .scope
            .as_deref()
            .is_some_and(|s| s.split_ascii_whitespace().any(|scope| scope == SCOPE))
        {
            return Err(AuthorizationFailure::InsufficientScope);
        }
        self.sub
            .filter(|s| !s.trim().is_empty() && s.len() <= 512)
            .ok_or(AuthorizationFailure::Invalid)
    }
}

pub trait TokenVerifier: Clone + Send + Sync + 'static {
    fn verify<'a>(
        &'a self,
        token: &'a str,
    ) -> impl Future<Output = Result<String, AuthorizationFailure>> + Send + 'a;
}

#[derive(Clone)]
pub struct IntrospectionVerifier {
    settings: Arc<Settings>,
    http: Client,
}

impl IntrospectionVerifier {
    pub fn new(settings: Settings) -> Result<Self, reqwest::Error> {
        Ok(Self {
            settings: Arc::new(settings),
            http: Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .https_only(true)
                .connect_timeout(Duration::from_secs(2))
                .timeout(Duration::from_secs(4))
                .build()?,
        })
    }
}

impl TokenVerifier for IntrospectionVerifier {
    async fn verify(&self, token: &str) -> Result<String, AuthorizationFailure> {
        let mut response = self
            .http
            .post(self.settings.introspection_url.clone())
            .basic_auth(
                &self.settings.introspection_client,
                Some(&self.settings.introspection_secret),
            )
            .form(&[("token", token), ("token_type_hint", "access_token")])
            .send()
            .await
            .map_err(|_| AuthorizationFailure::Unavailable)?;
        if !response.status().is_success() {
            return Err(AuthorizationFailure::Unavailable);
        }
        let mut body = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| AuthorizationFailure::Unavailable)?
        {
            if body.len().saturating_add(chunk.len()) > 16_384 {
                return Err(AuthorizationFailure::Unavailable);
            }
            body.extend_from_slice(&chunk);
        }
        let value: Introspection =
            serde_json::from_slice(&body).map_err(|_| AuthorizationFailure::Unavailable)?;
        value.validated_subject(&self.settings, Utc::now().timestamp())
    }
}

#[derive(Clone)]
struct Gateway<V> {
    store: CaregiverStore,
    verifier: V,
    settings: Arc<Settings>,
}

pub fn router<V: TokenVerifier>(store: CaregiverStore, settings: Settings, verifier: V) -> Router {
    let state = Gateway {
        store,
        verifier,
        settings: Arc::new(settings),
    };
    Router::new()
        .route("/mcp", any(mcp::<V>))
        .route(METADATA, get(metadata::<V>))
        .route("/healthz", get(|| async { StatusCode::NO_CONTENT }))
        .with_state(state)
}

async fn metadata<V: TokenVerifier>(State(state): State<Gateway<V>>) -> impl IntoResponse {
    (
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({
            "resource":state.settings.resource.as_str(),
            "authorization_servers":[state.settings.issuer.as_str()],
            "scopes_supported":[SCOPE],
            "bearer_methods_supported":["header"]
        })),
    )
}

fn challenge(settings: &Settings, status: StatusCode, reason: &str) -> Response {
    let url = settings
        .resource
        .join(METADATA)
        .expect("absolute path on an HTTPS URL");
    let challenge = format!("Bearer resource_metadata=\"{url}\", scope=\"{SCOPE}\"{reason}");
    (
        status,
        [
            (header::WWW_AUTHENTICATE, challenge),
            (header::CACHE_CONTROL, "no-store".to_owned()),
        ],
    )
        .into_response()
}

async fn mcp<V: TokenVerifier>(State(state): State<Gateway<V>>, mut request: Request) -> Response {
    if request.headers().get(header::ORIGIN).is_some_and(|o| {
        o.as_bytes()
            != state
                .settings
                .resource
                .origin()
                .ascii_serialization()
                .as_bytes()
    }) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut headers = request.headers().get_all(header::AUTHORIZATION).iter();
    let token = headers
        .next()
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split_once(' '))
        .and_then(|(scheme, token)| {
            (scheme.eq_ignore_ascii_case("bearer")
                && !token.is_empty()
                && token.len() <= 8192
                && token.bytes().all(|b| {
                    b.is_ascii_alphanumeric()
                        || matches!(b, b'-' | b'.' | b'_' | b'~' | b'+' | b'/' | b'=')
                }))
            .then_some(token)
        });
    let Some(token) = token.filter(|_| headers.next().is_none()) else {
        return challenge(&state.settings, StatusCode::UNAUTHORIZED, "");
    };
    let subject = match state.verifier.verify(token).await {
        Ok(subject) => subject,
        Err(AuthorizationFailure::Invalid) => {
            return challenge(
                &state.settings,
                StatusCode::UNAUTHORIZED,
                ", error=\"invalid_token\"",
            );
        }
        Err(AuthorizationFailure::InsufficientScope) => {
            return challenge(
                &state.settings,
                StatusCode::FORBIDDEN,
                ", error=\"insufficient_scope\"",
            );
        }
        Err(AuthorizationFailure::Unavailable) => {
            return StatusCode::SERVICE_UNAVAILABLE.into_response();
        }
    };
    let actor = match state
        .store
        .find_verified_identity(state.settings.issuer.as_str(), &subject)
        .await
    {
        Ok(Some(actor)) => actor,
        Ok(None) => return StatusCode::FORBIDDEN.into_response(),
        Err(_) => return StatusCode::SERVICE_UNAVAILABLE.into_response(),
    };
    request.headers_mut().remove(header::AUTHORIZATION);
    request.headers_mut().remove(header::COOKIE);
    request
        .headers_mut()
        .remove(HeaderName::from_static("proxy-authorization"));
    let store = state.store.clone();
    let resource = &state.settings.resource;
    let host = resource.host_str().expect("validated HTTPS host");
    let authority = resource
        .port()
        .map_or_else(|| host.to_owned(), |port| format!("{host}:{port}"));
    let config = StreamableHttpServerConfig::default()
        .with_allowed_hosts([authority])
        .with_legacy_session_mode(false)
        .with_json_response(true);
    let service = StreamableHttpService::new(
        move || {
            Ok(CaregiverMcp {
                actor,
                store: store.clone(),
            })
        },
        Arc::new(LocalSessionManager::default()),
        config,
    );
    use axum::body::to_bytes;
    let (parts, body) = request.into_parts();
    let bytes = match to_bytes(body, 32_768).await {
        Ok(bytes) => bytes,
        Err(_) => return StatusCode::PAYLOAD_TOO_LARGE.into_response(),
    };
    let request = Request::from_parts(parts, axum::body::Body::from(bytes));
    let result = service.oneshot(request).await;
    match result {
        Ok(r) => {
            let mut response = r.into_response();
            response.headers_mut().insert(
                header::CACHE_CONTROL,
                header::HeaderValue::from_static("private, no-store"),
            );
            response
        }
        Err(e) => match e {},
    }
}

#[derive(Clone)]
struct CaregiverMcp {
    actor: AccountId,
    store: CaregiverStore,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct LogArgs {
    profile_id: Uuid,
    idempotency_key: Uuid,
    occurred_at: DateTime<Utc>,
    event: Event,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct QueryArgs {
    profile_id: Uuid,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
    cursor: Option<Cursor>,
    limit: Option<u32>,
}

fn output<T: Serialize>(value: Result<T, Error>) -> CallToolResult {
    match value {
        Ok(value) => match serde_json::to_string(&value) {
            Ok(json) => CallToolResult::success(vec![ContentBlock::text(json)]),
            Err(_) => CallToolResult::error(vec![ContentBlock::text("Result unavailable")]),
        },
        Err(error) => CallToolResult::error(vec![ContentBlock::text(error.to_string())]),
    }
}

#[tool_router]
impl CaregiverMcp {
    #[tool(
        description = "List profiles visible to the signed-in caregiver.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            open_world_hint = false
        )
    )]
    async fn list_profiles(&self) -> Result<CallToolResult, ErrorData> {
        Ok(output(self.store.list_profiles(self.actor).await))
    }

    #[tool(
        description = "Record one explicitly requested event. Preserve uncertainty and reuse the same idempotency key on retries. Do not treat offered milk as consumed.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn log_event(
        &self,
        Parameters(a): Parameters<LogArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        Ok(output(
            self.store
                .log_event(
                    self.actor,
                    a.profile_id,
                    a.idempotency_key,
                    a.occurred_at,
                    a.event,
                )
                .await,
        ))
    }

    #[tool(
        description = "Read an inclusive-start, exclusive-end time range for one profile. Follow cursors for totals. No entries means nothing was logged.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            open_world_hint = false
        )
    )]
    async fn query_events(
        &self,
        Parameters(a): Parameters<QueryArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        Ok(output(
            self.store
                .query_events(
                    self.actor,
                    a.profile_id,
                    a.from,
                    a.to,
                    a.cursor,
                    a.limit.unwrap_or(50),
                )
                .await,
        ))
    }
}
#[tool_handler]
impl ServerHandler for CaregiverMcp {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
    }
}

#[cfg(test)]
mod claim_tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn enforces_issuer_resource_scope_expiry_and_token_type() {
        let settings = Settings::new(
            "https://issuer.example.test/",
            "https://mina.example.test/mcp",
            "https://issuer.example.test/introspect",
            "synthetic-resource-client".into(),
            "synthetic-only-test-credential".into(),
        )
        .unwrap();
        let valid = json!({"active":true,"iss":"https://issuer.example.test/","sub":"synthetic-caregiver",
            "aud":["https://mina.example.test/mcp","https://other.example.test"],"exp":101,
            "scope":"openid mcp:access","token_type":"Bearer"});
        let run = |value: Value| {
            serde_json::from_value::<Introspection>(value)
                .unwrap()
                .validated_subject(&settings, 100)
        };
        assert_eq!(run(valid.clone()).unwrap(), "synthetic-caregiver");
        for (key, wrong) in [
            ("active", json!(false)),
            ("iss", json!("https://wrong.example.test/")),
            ("aud", json!("https://mina.example.test/")),
            ("exp", json!(100)),
            ("token_type", json!("DPoP")),
            ("sub", json!(null)),
            ("aud", json!(null)),
        ] {
            let mut claims = valid.clone();
            claims[key] = wrong;
            assert!(matches!(run(claims), Err(AuthorizationFailure::Invalid)));
        }
        let mut missing_scope = valid;
        missing_scope["scope"] = json!("openid mcp:access:extra");
        assert!(matches!(
            run(missing_scope),
            Err(AuthorizationFailure::InsufficientScope)
        ));
    }
}
