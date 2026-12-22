# Mina standalone caregiver service
Native Rust and PostgreSQL. The existing Sites preview is independent and remains a fake-data demo.

The service is an MCP **resource server**, not an OAuth issuer. No browser enrollment or account-management endpoint is exposed. It accepts only enrolled users with a current bearer access token for this MCP URL, the configured issuer, and the `mcp:access` scope. An established OAuth issuer is still required to provide discovery, client registration, consent, and RFC 7662 introspection. An approved issuer integration and an in-client smoke test are release blockers.

## Run the synthetic tests

Run `./scripts/test-local-postgres.sh` in this directory, or supply a disposable PostgreSQL instance via `DATABASE_URL` and run `cargo test --locked`. The tests use synthetic subjects, a fake token verifier, real PostgreSQL migrations and tool requests through the Rust MCP transport. Do not point the test suite at a hosted or non-test database.

## Deployment inputs

- `MINA_MCP_URL`: exact public HTTPS resource ending in `/mcp`. The proxy must preserve its Host and reject untrusted hostnames.
- `MINA_OAUTH_ISSUER`: exact issuer value advertised by the authorization server.
- `MINA_INTROSPECTION_URL`: an HTTPS introspection endpoint on that issuer's origin.
- `MINA_INTROSPECTION_CLIENT_ID` and `MINA_INTROSPECTION_CLIENT_SECRET`: a dedicated confidential client authorized to introspect this resource, made available via host secrets. Never store credentials in source or MCP configuration.
- `DATABASE_URL`: PostgreSQL using a restricted service role; TLS hostname verification is required. Set `MINA_DB_CA_FILE` if the database uses its own certificate authority. Use a separate role to apply the migrations out of band.
- `MINA_LISTEN`: listener address; defaults to loopback. Put HTTPS termination, request timeouts and rate limits in front of a hosted deployment.

Use an empty synthetic environment first. Verify browser invite enrollment, OAuth discovery, delegated consent and refresh in the intended clients, including ChatGPT and MCPJam. The issuer and service must agree on resource audience and the immutable user identifier. Confirm both caregivers' access independently, then revoke one while their token is still valid. Verify retention/export/deletion, logs without record bodies or tokens, and backup restore before any real data or family sharing.

### Existing Google Cloud account
Cloud Run can host this image without a new hosting subscription. This is a candidate, not a provisioned deployment. Build a `linux/amd64` image for Cloud Run. The process uses the platform's `PORT` on all interfaces unless `MINA_LISTEN` is explicitly configured; it otherwise defaults to loopback. Configure at most a small number of instances for the synthetic test, keep secrets out of revision configuration literals, and use a separate project and data store. Do not reuse another app's database, credentials, or billing project. Estimate and approve database, registry, secrets, and network charges before provisioning. Apply schema migrations with a separate role before connecting the runtime service.
