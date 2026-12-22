## Context
A conversational feeding log can describe what was offered versus what was consumed, include a bottle or milk type, or depend on an approximate visual estimate. Keep measured facts separate from estimates and care plans. Store no real sample entries, photos, or transcripts in fixtures or source control.

## Goals / Non-Goals
- Simple shared logging and custom reports; separate accounts and immediate server-side access checks.
- Not clinical advice, an automated care plan, or a bulk transcript importer.

## Decisions
- Dedicated Cloudflare Worker and D1 database, with distinct staging and production bindings. Better Auth owns identity; child membership is the authorization source on every request. Validate the selected MCP client's OAuth compatibility in staging before production; no shared credentials.
- Child owner creates profiles and approves short-lived, single-use invites bound to the intended verified account. Caregivers can read and log for that child, not invite or revoke. Manage sharing via signed-in owner controls, not conversational MCP tools.
- Every event has a child ID, type, occurrence timestamp, recorded timestamp, recorder ID derived from authentication, and validated type-specific fields. Feeding supports optional milk type, bottle, offered and consumed volumes, optional explicitly reported kcal/fl oz, and measured/estimated/unknown amount. A prescribed concentration is not evidence that a feeding used it. Diapers distinguish wet, soiled, or both; sleep supports start and optional end; weight preserves original value/unit; observations are explicit caregiver notes.
- `log_event` requires clear logging intent in the active interaction; ask about material ambiguity instead of inferring precise values from photos or context. Use a client-supplied idempotency key and return a receipt; repeated keys with changed payload fail. Support correcting or voiding entries with history rather than silently overwriting them.
- `query_events` filters one authorized profile by types and bounded occurrence range, with cursor pagination and stable ordering. Stored times are UTC; interpret date-based reports in the requested or profile timezone. Reports use consumed volume, separate estimates and unknowns, and say “not logged” rather than implying nothing happened.
- Omit child records from infrastructure logs. Return only requested fields, avoid public sharing and unnecessary MCP context, and document export/deletion and what the connected AI client can see.

## Risks / Trade-offs
Unclear language can create false precision; preserve uncertainty or clarify. Access revocation blocks future reads but cannot retract copies already returned to a client. Verify this and cross-profile isolation with two caregiver accounts and an unrelated account before production.
