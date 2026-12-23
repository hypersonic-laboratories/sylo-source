SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- The purged users whose bucket objects are still to be swept (docs/specs/backend-api/v1.md, rule 121, step 5): written by the purge's step 3 in
-- the transaction that deletes the user, and deleted once nothing is left under their id. `tried` is the last try that failed, none yet for null.
-- Apart from `api.deleted_accounts`, so the edge's wipe and the sweep never wait on each other. The user is gone, so nothing is referenced.
CREATE TABLE api.purge_sweeps (
  user_id TEXT PRIMARY KEY CHECK (user_id ~ '^[A-Za-z0-9_-]{22}$'),
  purged BIGINT NOT NULL CHECK (purged >= 0),
  tried BIGINT CHECK (tried >= 0)
);

-- The accounts already purged whose wipe still waits are the only ones whose user id is still known: swept as the rest are.
INSERT INTO api.purge_sweeps (user_id, purged) SELECT user_id, deleted FROM api.deleted_accounts WHERE user_id IS NOT NULL;
