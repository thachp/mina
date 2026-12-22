## ADDED Requirements
### Requirement: Provider-independent caregiver authorization
The service SHALL associate each caregiver with a verified issuer and subject and apply the current profile membership on every event read and write.

#### Scenario: Revoke access
- **WHEN** a profile owner revokes a caregiver's membership
- **THEN** any new read or write by that caregiver for that profile is denied independently of their sign-in session

### Requirement: Retry-safe caregiver events
The service SHALL scope an event idempotency key to a profile and caregiver and keep measured, estimated, and unknown intake distinct.

#### Scenario: Retried logging request
- **WHEN** an authorized caregiver resubmits an identical event with the same key
- **THEN** the service returns the original record without creating a duplicate
- **AND** changing that event while reusing the key returns a conflict
