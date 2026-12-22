## Why
Caregivers need one private timeline for logging infant care from conversation and generating reports without manually reconciling separate notes.

## What Changes
- Create a child profile and share it with a specifically invited caregiver who uses their own Better Auth account.
- Record feedings, diaper changes, sleep, weight and observations as typed events.
- Provide separate MCP tools for logging and read-only event queries so a connected assistant can build custom reports.
- Target a dedicated Cloudflare Worker and database, with synthetic staging validation before handling family data.

## Capabilities

### New Capabilities
- `caregiver-event-tracking`: Private shared profiles, typed activity logging, and scoped reporting queries.

### Modified Capabilities
- None.

## Impact
New authentication, storage and MCP service. No historical import, medical recommendations, reminders, or public deployment in this change.
