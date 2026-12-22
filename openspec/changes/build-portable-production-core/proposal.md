## Why
Move Mina toward an invite-only production service without depending on Cloudflare. Keep the synthetic Sites demo separate; do not copy its credentials, accounts, or fixture data.

## What Changes
- Build a native Rust caregiver data core and portable PostgreSQL schema.
- Preserve separate caregiver accounts, owner-approved profile sharing, bounded event queries, retry safety, and revocation.
- Treat external sign-in, MCP OAuth, production hosting, and actual enrollment as separate stages. This change does not deploy a server or authorize using real records.

## Capabilities
### New Capabilities
- `portable-caregiver-core`: Provider-independent caregiver access and event storage.

### Modified Capabilities
- None.

## Impact
Adds a separate Rust crate and PostgreSQL integration test. Does not modify Sites or Workers.
