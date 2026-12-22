## ADDED Requirements
### Requirement: Private passwordless caregiver account
The service SHALL allow a profile owner to issue an expiring one-use account invitation that permits creating an account with a verified passkey and without supplying a name, email address, or password.

#### Scenario: Complete a private invitation
- **WHEN** an invited person completes passkey verification before the link expires
- **THEN** the service creates an account and establishes a session without granting any profile membership

#### Scenario: Reject expired or used links
- **WHEN** a person presents an invalid, expired, or consumed invitation
- **THEN** the service denies enrollment and grants no access

### Requirement: Keep MCP authorization separate
The service SHALL continue MCP authorization after passkey sign-in and enforce current profile membership on data access.

#### Scenario: Owner approves later and can revoke
- **WHEN** a passkey user consents to an MCP connection
- **THEN** the client can only access profiles independently shared with that account and loses that access when the owner revokes it
