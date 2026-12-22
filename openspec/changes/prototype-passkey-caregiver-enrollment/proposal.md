## Why
Caregivers want to connect Mina without filling out a name, email, and password form. Validate invite-only account enrollment without weakening access to the baby log.

## What Changes
- Add a synthetic TypeScript reference for private passkey enrollment and passwordless sign-in before MCP authorization.
- Keep account creation separate from approval to read or log events for a child.
- Preserve the existing Cloudflare staging Worker and the Rust production target.

## Capabilities
### New Capabilities
- `passkey-caregiver-enrollment`: Invite-only passkey accounts and browser sign-in for MCP authorization.
### Modified Capabilities
- None.

## Impact
Adds an additive D1 migration and a local browser test. No production enrollment, runtime switch, or existing staging deploy.
