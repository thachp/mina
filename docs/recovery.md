# Mina recovery: keep permissions current

The Worker uses one Cloudflare D1 database for care entries, profile access, accounts,
passkeys and OAuth. [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)
restores **the entire target database in place**. A database checkpoint is not a
safe application restore by itself: it can reintroduce revoked access, active
login state and data deliberately deleted after the checkpoint.

## Recovery order

1. For a lost entry, prefer an event-only restore from a protected backup or an
   isolated recovery copy. Keep the live identity and permission records current.
   Select specific entries explicitly verified as unintentionally lost. Do not
   bulk-import old events; if deletion history cannot be verified, stop.
2. Approve the exact lost rows and verify target profile, timestamps, authors,
   idempotency keys and current status before import. Do not overwrite changed
   records. Keep backup copies private; do not attach scratch data to public URLs.
3. Check the timeline and denied-access cases using synthetic identities and
   previously issued credentials. Record results without logging medical or care
   details, credential material or backup locations.
4. If a full rewind is the only viable option, isolate all database consumers
   first, including the three Worker hostnames; retain latest known authorization
   and deletion state independently. Reconcile those records and invalidate
   unreconciled login and OAuth credentials, pending legacy invitations, and email invitation challenges before reopening any route. Never restore expired or canceled email invitations or their encrypted addresses from a backup into live state. If any
   current permission or deletion state cannot be established, keep access closed.
   This repo does not implement an automated full rewind.

## Rehearsal and outstanding gates

`node --test test/worker.test.mjs` runs a disposable local D1 rehearsal: take a
synthetic care-entry checkpoint before revocation, revoke both a caregiver and an
MCP connection, simulate a lost entry, restore only the selected row, and assert
exact timeline equality and continued denial using the prior session/token.
It does not invoke the provider's Time Travel restore mechanism or access real
records. [D1 SQL import/export](https://developers.cloudflare.com/d1/best-practices/import-export-data/)
still needs an isolated hosted test. Account recovery is a separate gate:
enroll an independent backup credential for the same account and verify login
from a fresh browser with only that credential, with the existing profile access.
A new-account invite is not recovery. Do not consider the real-data rollout
ready based on the local rehearsal or on bookmark availability alone.

Do not roll back to a Worker version without archive-aware access checks after
archiving has been used. Keep routes offline if no compatible version is
available, rather than reopening archived profiles via an older Worker.

Care photos live separately from entries. Restoring an entry does not restore
its old photo. Do not restore a photo from a backup unless it was independently
confirmed as accidentally lost rather than intentionally removed.

Same-account backup sign-in now has a synthetic Chromium rehearsal. The test
enrolls a separate authenticator, opens a fresh browser with only that backup,
then verifies the original account ID and profile membership. Each caregiver
still needs to enroll and test their own backup. This does not verify loss of
all keys or a hosted D1 restore.

## Hosted D1 rehearsal

The native Time Travel drill ran against a separate Cloudflare D1 database with
synthetic records, no public routes, and no access to the live store. A full
rewind reproduced the risk: it recovered the entries and revived both revoked
grants. The drill then returned to the newest permission state, restored only
the accidentally lost entry, and recovered its ID, values and timestamps
exactly. The revoked caregiver and app could read zero entries, retained access
still worked, and current grant rows were unchanged. The scratch database was
removed. Access was verified with hosted SQL, not OAuth against a public Worker.

Permanent profile deletion records an opaque profile ID and deletion time, with
no care data, in `profile_deletion`. Before a full database rewind, preserve the
latest deletion markers outside the database being rewound and keep restored
routes closed until those deletions and current revocations are reconciled.
Never restore a deleted profile or photo merely because it appears in a backup.
