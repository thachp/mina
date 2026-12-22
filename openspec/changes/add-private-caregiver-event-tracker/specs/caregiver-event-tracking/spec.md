## ADDED Requirements

### Requirement: Shared child profile access
The service SHALL authenticate caregivers individually and authorize every profile operation against current membership.

#### Scenario: Invited caregiver accepts
- **WHEN** the intended signed-in caregiver accepts a valid invite
- **THEN** both owner and caregiver can log and read events for the shared profile

#### Scenario: Unrelated or revoked account requests data
- **WHEN** a caller lacks current membership even with a previously valid session
- **THEN** the service denies access without exposing event details

### Requirement: Typed and attributable logging
The service SHALL store validated event details with occurrence time, recording time and authenticated recorder, preserving unknown or estimated values without guessing.

#### Scenario: Partially consumed bottle
- **WHEN** a caregiver logs a feeding with separate offered and consumed amounts
- **THEN** both are preserved and only consumed volume contributes to intake totals

#### Scenario: Retry of the same write
- **WHEN** an authorized caller retries the same event with the same idempotency key and payload
- **THEN** the service returns the original receipt without creating a second event

### Requirement: Read-only reporting
The service SHALL support authorized event queries by child, type and bounded date range without changing stored events.

#### Scenario: Daily report with incomplete observations
- **WHEN** a caregiver requests a daily report with some amounts unknown or no logged events
- **THEN** the query returns matching entries only and the report distinguishes known totals from missing or estimated data
