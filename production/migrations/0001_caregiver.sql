CREATE TABLE caregiver_account (
  id uuid PRIMARY KEY,
  issuer text NOT NULL,
  subject text NOT NULL,
  UNIQUE (issuer, subject)
);

CREATE TABLE child_profile (
  id uuid PRIMARY KEY,
  label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 60)
);

CREATE TABLE profile_membership (
  profile_id uuid NOT NULL REFERENCES child_profile(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES caregiver_account(id),
  role text NOT NULL CHECK (role IN ('owner', 'caregiver')),
  PRIMARY KEY (profile_id, account_id)
);

CREATE UNIQUE INDEX profile_one_owner ON profile_membership (profile_id) WHERE role = 'owner';
CREATE INDEX profiles_by_caregiver ON profile_membership (account_id, profile_id);

CREATE TABLE caregiver_event (
  id uuid PRIMARY KEY,
  profile_id uuid NOT NULL REFERENCES child_profile(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL REFERENCES caregiver_account(id),
  idempotency_key uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  event jsonb NOT NULL,
  UNIQUE (profile_id, actor_id, idempotency_key)
);

CREATE INDEX caregiver_timeline ON caregiver_event (profile_id, occurred_at, id);
