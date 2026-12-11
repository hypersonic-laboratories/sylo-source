SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- A user's deletion (docs/specs/backend-api/v1.md, rules 117 to 125): the request proof that asked for it, as sent, which every device checks
-- for itself; the device whose presence key signed it; when it was recorded and when it is due. `started` is when the purge began, after
-- which it can't be cancelled. The purge deletes the row with the user.
CREATE TABLE api.deletions (
  user_id TEXT PRIMARY KEY REFERENCES api.users (id),
  proof BYTEA NOT NULL CHECK (octet_length(proof) BETWEEN 1 AND 2048),
  device BYTEA NOT NULL CHECK (octet_length(device) = 16),
  requested BIGINT NOT NULL CHECK (requested >= 0),
  due BIGINT NOT NULL CHECK (due >= requested),
  started BIGINT CHECK (started >= requested)
);

-- The purge finds the due deletions by this. The table is new and empty, so the index needs no concurrent build.
CREATE INDEX deletions_due ON api.deletions (due);

-- Every account the backend purged, kept for good so its genesis never starts it again (rule 123), and nothing else of it: when it was purged,
-- and when the edge wiped the person's objects (rule 122). Until then `user_id` names the purged user, whom the purge token names.
CREATE TABLE api.deleted_accounts (
  account BYTEA PRIMARY KEY CHECK (octet_length(account) = 32),
  deleted BIGINT NOT NULL CHECK (deleted >= 0),
  user_id TEXT CHECK (user_id ~ '^[A-Za-z0-9_-]{22}$'),
  wiped BIGINT CHECK (wiped >= deleted),
  CHECK ((wiped IS NULL) = (user_id IS NOT NULL))
);

-- The accounts whose wipe still waits, which only the purge's pass reads. The table is new and empty.
CREATE INDEX deleted_accounts_unwiped ON api.deleted_accounts (deleted) WHERE wiped IS NULL;

-- The Unlock Log stays append-only but for the purge of a deleted account (rule 121), whose transaction names its user, for itself alone,
-- with set_config('sylo.purging', <user id>, true).
CREATE OR REPLACE FUNCTION api.unlock_log_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.user_id = current_setting('sylo.purging', true) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'the Unlock Log is append-only' USING ERRCODE = 'integrity_constraint_violation';
END;
$$;
