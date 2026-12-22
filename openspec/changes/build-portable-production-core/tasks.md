## 1. Portable caregiver core
- [x] 1.1 Implement native Rust event storage and membership in PostgreSQL.
- [x] 1.2 Verify real PostgreSQL migrations, account isolation, stable paging, concurrent idempotency, and denial after revocation.

## 2. Authenticated MCP canary
- [ ] 2.1 Choose an approved non-Cloudflare host and database; keep the synthetic and production environments separate.
- [ ] 2.2 Implement invite-only identity, recovery, and resource-bound MCP authorization using maintained libraries.
- [ ] 2.3 Test two fake accounts in ChatGPT: enroll, approve resource access, log, query, revoke, and verify fresh requests using an existing token fail.

## 3. Before onboarding
- [ ] 3.1 Prove export, correction, deletion, access audit, redacted logs, and backup restore on fake data.
- [ ] 3.2 Confirm the production domain and approve cutover before enabling real caregiver accounts or importing real records.
