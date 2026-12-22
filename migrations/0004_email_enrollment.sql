ALTER TABLE account_enrollment ADD COLUMN email_issued_at INTEGER;
ALTER TABLE account_enrollment ADD COLUMN revoked_at INTEGER;
CREATE INDEX account_enrollment_email_window ON account_enrollment(email_issued_at) WHERE email_issued_at IS NOT NULL;
