## 1. Foundation
- [ ] 1.1 Verify Better Auth and the intended MCP client's authentication flow on a synthetic Cloudflare staging deployment.
- [ ] 1.2 Define profile, membership, invite and event storage; separate staging and production configuration.
- [ ] 1.3 Implement owner invite acceptance/revocation and enforce membership at all entry points.

## 2. Events and reporting
- [ ] 2.1 Implement typed event validation, timestamps, retry deduplication, receipts, and correction history.
- [ ] 2.2 Implement bounded read-only queries and report examples for feeding totals, last feeding, diapers and weight trends.
- [ ] 2.3 Test measured versus estimated/unknown amounts, offered versus consumed, local day boundaries, retries and missing records.

## 3. Acceptance
- [ ] 3.1 Verify synthetic owner and invited caregiver can log and query, while an outsider and revoked caregiver cannot.
- [ ] 3.2 Confirm reporting never writes, and application logs contain no child records.
- [ ] 3.3 Review connected-client data exposure, export/deletion and production readiness before admitting real records.

### Local first-slice evidence
- [x] Test real authorization-code sign-in and MCP against a disposable Cloudflare Worker runtime with D1.
- [x] Verify separate caregiver accounts, single-use invitations, outsider denial, typed events, retry deduplication, bounded queries, and revocation of a previously issued token.
- [x] Build the staging configuration locally with the Cloudflare CLI.
- [ ] Repeat acceptance using the intended MCP client against the deployed staging Worker; do not enter real data.
