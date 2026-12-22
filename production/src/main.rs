use mina_production_core::{
    CaregiverStore,
    gateway::{IntrospectionVerifier, Settings, router},
};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions, PgSslMode};

#[tokio::main]
async fn main() {
    if let Err(message) = serve().await {
        eprintln!("Mina gateway stopped: {message}");
        std::process::exit(1);
    }
}
fn env(name: &'static str) -> Result<String, &'static str> {
    std::env::var(name).map_err(|_| name)
}
async fn serve() -> Result<(), &'static str> {
    let settings = Settings::new(
        &env("MINA_OAUTH_ISSUER")?,
        &env("MINA_MCP_URL")?,
        &env("MINA_INTROSPECTION_URL")?,
        env("MINA_INTROSPECTION_CLIENT_ID")?,
        env("MINA_INTROSPECTION_CLIENT_SECRET")?,
    )
    .map_err(|_| "invalid OAuth configuration")?;
    let verifier =
        IntrospectionVerifier::new(settings.clone()).map_err(|_| "OAuth client unavailable")?;
    let mut database = env("DATABASE_URL")?
        .parse::<PgConnectOptions>()
        .map_err(|_| "invalid database configuration")?
        .ssl_mode(PgSslMode::VerifyFull);
    if let Ok(cert) = std::env::var("MINA_DB_CA_FILE") {
        database = database.ssl_root_cert(cert);
    }
    let pool = PgPoolOptions::new()
        .max_connections(10)
        .connect_with(database)
        .await
        .map_err(|_| "database unavailable")?;
    // Apply migrations out of band with the migration role, not at service startup.
    let address = match (
        std::env::var("MINA_LISTEN").ok(),
        std::env::var("PORT").ok(),
    ) {
        (Some(address), _) => address,
        (None, Some(port)) => format!(
            "0.0.0.0:{}",
            port.parse::<u16>().map_err(|_| "invalid port")?
        ),
        (None, None) => "127.0.0.1:8080".to_owned(),
    };
    let listener = tokio::net::TcpListener::bind(address)
        .await
        .map_err(|_| "bind failed")?;
    axum::serve(
        listener,
        router(CaregiverStore::new(pool), settings, verifier),
    )
    .await
    .map_err(|_| "HTTP listener failed")
}
