SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- What a person stores sealed, and the Unlock Log (docs/specs/backend-api/v1.md, rules 26 to 80). Every envelope here is ciphertext the backend
-- can't open; scopes, kinds, ids, versions, sizes and times are the content-free metadata it keeps beside them. Times are milliseconds since 1970.

-- Intents your Sylo registered before using them (rules 27 to 29). `number` is what request logs name an intent by, never its id. `reads` is
-- the budget of the intent's root, and the root's own row counts in `used` every read served under it and its renewals (rule 28).
CREATE TABLE api.intents (
  user_id TEXT NOT NULL REFERENCES api.users (id),
  id BYTEA NOT NULL CHECK (octet_length(id) = 32),
  number BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('session', 'sub', 'routine', 'task', 'renewal')),
  root BYTEA NOT NULL CHECK (octet_length(root) = 32),
  intent BYTEA NOT NULL CHECK (octet_length(intent) BETWEEN 1 AND 4096),
  scopes JSONB NOT NULL,
  nbf BIGINT NOT NULL CHECK (nbf >= 0),
  exp BIGINT NOT NULL CHECK (exp > nbf),
  reads BIGINT NOT NULL CHECK (reads BETWEEN 1 AND 1000000),
  used BIGINT NOT NULL DEFAULT 0 CHECK (used BETWEEN 0 AND reads),
  registered BIGINT NOT NULL CHECK (registered >= 0),
  PRIMARY KEY (user_id, id)
);

-- Cancel records, kept for good (rules 87 and 88): what a verified cancel statement names, an intent by its id in base64url, a routine or a
-- task by its id. A statement naming a pin reset is recorded nowhere here.
CREATE TABLE api.cancels (
  user_id TEXT NOT NULL REFERENCES api.users (id),
  names TEXT NOT NULL CHECK (names IN ('intent', 'routine', 'task')),
  target TEXT NOT NULL CHECK (target ~ '^[A-Za-z0-9_-]{22,43}$'),
  recorded BIGINT NOT NULL CHECK (recorded >= 0),
  PRIMARY KEY (user_id, names, target)
);

-- Each record's newest version (rules 30 and 31): an envelope, or a deletion, which keeps the version number so none is written twice. `kid`
-- is the envelope's key id, which says what epoch it is sealed to. `size` is what it counts toward the quota (rule 79): the envelope's bytes,
-- or 256 for a deletion. Ids compare as ASCII (rule 45), hence the C collation.
CREATE TABLE api.records (
  user_id TEXT NOT NULL REFERENCES api.users (id),
  scope TEXT NOT NULL,
  kind TEXT NOT NULL,
  id TEXT COLLATE "C" NOT NULL CHECK (id ~ '^[A-Za-z0-9_-]{1,64}$'),
  version BIGINT NOT NULL CHECK (version >= 1),
  envelope BYTEA CHECK (octet_length(envelope) >= 1),
  kid BYTEA CHECK (octet_length(kid) = 32),
  size BIGINT NOT NULL CHECK (size >= 0),
  at BIGINT NOT NULL CHECK (at >= 0),
  PRIMARY KEY (user_id, scope, kind, id),
  CHECK ((envelope IS NULL) = (kid IS NULL))
);
CREATE INDEX records_kid ON api.records (user_id, kid) WHERE kid IS NOT NULL;

-- Applied changesets (rules 37 to 42): the idempotency key, the cursor the changeset was given, the SHA-256 of the body applied, and when.
CREATE TABLE api.changesets (
  user_id TEXT NOT NULL REFERENCES api.users (id),
  id BYTEA NOT NULL CHECK (octet_length(id) = 16),
  cursor BIGINT NOT NULL CHECK (cursor >= 1),
  body BYTEA NOT NULL CHECK (octet_length(body) = 32),
  at BIGINT NOT NULL CHECK (at >= 0),
  PRIMARY KEY (user_id, id),
  UNIQUE (user_id, cursor)
);

-- The change feed (rule 46): each change of each applied changeset, in its place. Never an envelope.
CREATE TABLE api.changes (
  user_id TEXT NOT NULL,
  cursor BIGINT NOT NULL,
  place INTEGER NOT NULL CHECK (place BETWEEN 0 AND 99),
  op TEXT NOT NULL CHECK (op IN ('put', 'delete', 'rewrap')),
  scope TEXT NOT NULL,
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  version BIGINT NOT NULL CHECK (version >= 1),
  at BIGINT NOT NULL CHECK (at >= 0),
  PRIMARY KEY (user_id, cursor, place),
  FOREIGN KEY (user_id, cursor) REFERENCES api.changesets (user_id, cursor)
);

-- Blobs (rules 47 to 52). The bucket object `object` holds the bytes first uploaded, whose SHA-256 is `digest`; `header` is the envelope's header
-- as it stands now, after any re-wraps, so `get_blob` serves `header` and then the object's bytes from `payload_start`, where the first header ended. A
-- delete leaves a tombstone for good: the id, scope, digest and the delete's key, with no header and no object.
CREATE TABLE api.blobs (
  user_id TEXT NOT NULL REFERENCES api.users (id),
  id TEXT NOT NULL CHECK (id ~ '^[A-Za-z0-9_-]{1,64}$'),
  scope TEXT NOT NULL,
  digest BYTEA NOT NULL CHECK (octet_length(digest) = 32),
  first_size BIGINT NOT NULL CHECK (first_size >= 1),
  first_at BIGINT NOT NULL CHECK (first_at >= 0),
  payload BIGINT NOT NULL CHECK (payload >= 0),
  header BYTEA CHECK (octet_length(header) BETWEEN 1 AND 4096),
  kid BYTEA CHECK (octet_length(kid) = 32),
  object TEXT CHECK (object ~ '^[A-Za-z0-9_/-]{1,200}$'),
  payload_start BIGINT NOT NULL CHECK (payload_start >= 1),
  at BIGINT NOT NULL CHECK (at >= 0),
  deleted_by BYTEA CHECK (octet_length(deleted_by) = 16),
  PRIMARY KEY (user_id, id),
  CHECK ((header IS NULL) = (deleted_by IS NOT NULL) AND (header IS NULL) = (kid IS NULL) AND (header IS NULL) = (object IS NULL))
);
CREATE INDEX blobs_kid ON api.blobs (user_id, kid) WHERE kid IS NOT NULL;

-- Applied blob re-wraps by their key, kept for good (rules 42 and 51), with the blob, the SHA-256 of the body and what was answered.
CREATE TABLE api.blob_rewraps (
  user_id TEXT NOT NULL REFERENCES api.users (id),
  key BYTEA NOT NULL CHECK (octet_length(key) = 16),
  blob TEXT NOT NULL,
  body BYTEA NOT NULL CHECK (octet_length(body) = 32),
  scope TEXT NOT NULL,
  size BIGINT NOT NULL CHECK (size >= 1),
  at BIGINT NOT NULL CHECK (at >= 0),
  PRIMARY KEY (user_id, key)
);

-- Applied blob deletes by their key (rule 52): one that made a tombstone is kept for good, beside it.
CREATE TABLE api.blob_deletes (
  user_id TEXT NOT NULL REFERENCES api.users (id),
  idem BYTEA NOT NULL CHECK (octet_length(idem) = 16),
  blob TEXT NOT NULL,
  at BIGINT NOT NULL CHECK (at >= 0),
  PRIMARY KEY (user_id, idem)
);

-- The Unlock Log (rules 64 to 70), one chain per user, appended one entry at a time. `key` is an appender's idempotency key; the backend's own
-- entries have none. `cap` is the callers' daily cap an entry counts toward (rule 80): its appender's, the service callers' for the backend's
-- `write` entries, none for its `read` entries.
CREATE TABLE api.unlock_log (
  user_id TEXT NOT NULL REFERENCES api.users (id),
  seq BIGINT NOT NULL CHECK (seq >= 1),
  at BIGINT NOT NULL CHECK (at >= 0),
  writer TEXT NOT NULL CHECK (writer IN ('backend', 'service', 'app')),
  prev BYTEA CHECK (octet_length(prev) = 32),
  envelope BYTEA NOT NULL CHECK (octet_length(envelope) BETWEEN 1 AND 65536),
  hash BYTEA NOT NULL CHECK (octet_length(hash) = 32),
  key BYTEA CHECK (octet_length(key) = 16),
  cap TEXT CHECK (cap IN ('service', 'app')),
  PRIMARY KEY (user_id, seq),
  UNIQUE (user_id, key),
  CHECK ((seq = 1) = (prev IS NULL))
);
CREATE INDEX unlock_log_cap ON api.unlock_log (user_id, cap, at) WHERE cap IS NOT NULL;

-- Append-only: an entry, once written, is never changed or removed here.
CREATE FUNCTION api.unlock_log_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'the Unlock Log is append-only' USING ERRCODE = 'integrity_constraint_violation';
END;
$$;
CREATE TRIGGER unlock_log_append_only BEFORE UPDATE OR DELETE ON api.unlock_log FOR EACH ROW EXECUTE FUNCTION api.unlock_log_append_only();
