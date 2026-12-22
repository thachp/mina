create table "passkey" ("id" text not null primary key, "name" text, "publicKey" text not null, "userId" text not null references "user" ("id") on delete cascade, "credentialID" text not null, "counter" integer not null, "deviceType" text not null, "backedUp" integer not null, "transports" text, "createdAt" date, "aaguid" text);
create index "passkey_userId_idx" on "passkey" ("userId");
create index "passkey_credentialID_idx" on "passkey" ("credentialID");
CREATE TABLE account_enrollment (
  digest TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE,
  issued_by TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  redeemed_at INTEGER
);
CREATE TRIGGER provision_passkey_account AFTER UPDATE OF redeemed_at ON account_enrollment
WHEN OLD.redeemed_at IS NULL AND NEW.redeemed_at IS NOT NULL
BEGIN
  INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt)
  VALUES (NEW.user_id,'Mina caregiver',NEW.user_id || '@account.invalid',0,
          strftime('%Y-%m-%dT%H:%M:%fZ',NEW.redeemed_at/1000.0,'unixepoch'),
          strftime('%Y-%m-%dT%H:%M:%fZ',NEW.redeemed_at/1000.0,'unixepoch'));
END;
