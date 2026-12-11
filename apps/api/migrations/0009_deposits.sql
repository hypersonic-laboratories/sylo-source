SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- Deposits (docs/specs/backend-api/v1.md, rules 99 to 104): a routine's, task's or renewal's scope keys, sealed by a device to the key-release
-- Worker's recipient, kept as given for that Worker alone; the backend can't open one. At most one per intent. `root` is the intent itself, or
-- the intent a renewal renews, and `routine` or `task` the id that root names, so a cancel naming any of them finds the deposits it ends
-- (rule 103). `exp` is the intent's, after which the sweep deletes the deposit; `at` is when it was stored.
CREATE TABLE api.deposits (
  user_id TEXT NOT NULL REFERENCES api.users (id),
  intent BYTEA NOT NULL CHECK (octet_length(intent) = 32),
  root BYTEA NOT NULL CHECK (octet_length(root) = 32),
  routine TEXT CHECK (routine ~ '^[A-Za-z0-9_-]{22}$'),
  task TEXT CHECK (task ~ '^[A-Za-z0-9_-]{22}$'),
  deposit BYTEA NOT NULL CHECK (octet_length(deposit) BETWEEN 1 AND 8208),
  exp BIGINT NOT NULL CHECK (exp >= 0),
  at BIGINT NOT NULL CHECK (at >= 0),
  PRIMARY KEY (user_id, intent),
  CHECK (routine IS NULL OR task IS NULL)
);

-- The hourly sweep finds deposits past their intent's exp by this. The table is new and empty, so the index needs no concurrent build.
CREATE INDEX deposits_exp ON api.deposits (exp);
