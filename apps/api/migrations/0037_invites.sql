SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- Invites at the backend (docs/specs/people/v1.md, rules 16 to 20; docs/specs/backend-api/v1.md, rules 186 to 188). 0036 is the device core version's
-- (multiplayer phase 0, PR 4), so this takes 0037. The table is new and empty, so no index needs a concurrent build.

-- An invite: its id, which the inviter's device made; the inviter, by user; its kind; its lookup, the hash of its lookup key (rule 25 there), and
-- never the secret, the lookup key or the MAC key; when it was made and when it runs out, 7 days later; and once redeemed, the redeemer's account
-- id and when, or once cancelled, when. An id is taken once while the invite is kept, 90 days from `made`, which the hourly sweep then deletes. It
-- goes with the inviter. `used_by` is an account id and no reference: the redeemer's purge leaves the inviter's record of who redeemed it.
CREATE TABLE api.invites (
  id BYTEA PRIMARY KEY CHECK (octet_length(id) = 16),
  user_id TEXT NOT NULL REFERENCES api.users (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('person')),
  lookup BYTEA NOT NULL CHECK (octet_length(lookup) = 32),
  made BIGINT NOT NULL CHECK (made >= 0),
  expires BIGINT NOT NULL CHECK (expires = made + 604800000),
  used_by BYTEA CHECK (octet_length(used_by) = 32),
  used BIGINT CHECK (used >= made),
  cancelled BIGINT CHECK (cancelled >= made),
  CHECK ((used_by IS NULL) = (used IS NULL)),
  CHECK (used IS NULL OR cancelled IS NULL)
);

-- A user's invites newest first (`list_invites`), the open ones and the day's count among them (rule 186's limits); the sweep by `made`.
CREATE INDEX invites_user_made ON api.invites (user_id, made DESC, id DESC);
CREATE INDEX invites_made ON api.invites (made);
