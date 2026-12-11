SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- Times here are milliseconds since 1970, as the backend API spec writes them, so they compare with the times requests carry.

-- A person's account at the backend, made at sign-in. `account` is the id of their genesis bundle head, set once when that head is stored and
-- never changed (docs/specs/backend-api/v1.md, rule 20). Email users hold their address; dev users, which only non-production deployments make,
-- their dev name.
CREATE TABLE api.users (
  id TEXT PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{22}$'),
  email TEXT UNIQUE CHECK (char_length(email) BETWEEN 3 AND 254 AND email = lower(email)),
  dev_name TEXT UNIQUE CHECK (dev_name ~ '^[A-Za-z0-9_-]{1,64}$'),
  account BYTEA UNIQUE CHECK (octet_length(account) = 32),
  created BIGINT NOT NULL CHECK (created >= 0),
  CHECK (num_nonnulls(email, dev_name) = 1)
);

CREATE FUNCTION api.account_set_once() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.account IS NOT NULL AND NEW.account IS DISTINCT FROM OLD.account THEN
    RAISE EXCEPTION 'a user''s account never changes' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER users_account_set_once BEFORE UPDATE OF account ON api.users FOR EACH ROW EXECUTE FUNCTION api.account_set_once();

-- Each user's chain of bundle heads, as the bytes a device posted (rule 21). The head at seq 0 is the genesis, whose id is the account id.
CREATE TABLE api.bundle_heads (
  user_id TEXT NOT NULL REFERENCES api.users (id),
  seq BIGINT NOT NULL CHECK (seq BETWEEN 0 AND 4294967295),
  id BYTEA NOT NULL CHECK (octet_length(id) = 32),
  head BYTEA NOT NULL CHECK (octet_length(head) BETWEEN 1 AND 2097152),
  stored BIGINT NOT NULL CHECK (stored >= 0),
  PRIMARY KEY (user_id, seq)
);

-- Device registrations (rule 24): a device of the bundle and the platform it runs on. `at` is when the registration was first made.
CREATE TABLE api.devices (
  user_id TEXT NOT NULL REFERENCES api.users (id),
  device BYTEA NOT NULL CHECK (octet_length(device) = 16),
  platform TEXT NOT NULL CHECK (platform IN ('ios', 'android', 'windows', 'macos', 'web', 'terminal')),
  at BIGINT NOT NULL CHECK (at >= 0),
  PRIMARY KEY (user_id, device)
);

-- Sessions: what a sign-in makes. The device keeps the secret; the backend keeps only its SHA-256, and issues short-lived session tokens
-- under it until the session expires or is revoked. Each renewal moves `expires` to 30 days after it (`used`), never past `ends`, a year
-- after the sign-in.
CREATE TABLE api.sessions (
  id BYTEA PRIMARY KEY CHECK (octet_length(id) = 16),
  user_id TEXT NOT NULL REFERENCES api.users (id),
  secret_hash BYTEA NOT NULL UNIQUE CHECK (octet_length(secret_hash) = 32),
  method TEXT NOT NULL CHECK (method IN ('dev', 'email')),
  -- The identity public key of the device that signed in, when it said it would make the account: a genesis must name it (rule 22).
  identity BYTEA CHECK (octet_length(identity) = 32),
  created BIGINT NOT NULL CHECK (created >= 0),
  used BIGINT NOT NULL CHECK (used >= created),
  ends BIGINT NOT NULL CHECK (ends > created),
  expires BIGINT NOT NULL CHECK (expires > created AND expires <= ends),
  revoked BIGINT CHECK (revoked >= 0)
);
CREATE INDEX sessions_user ON api.sessions (user_id);

-- Email sign-in codes, by the SHA-256 of their challenge id, which only the client holds: the row keeps SHA-256(challenge id || code), never
-- the code or the challenge id, so reading the table gives nothing to search. A row stays until the sweep, a day later, whatever became of it:
-- every code sent counts toward the address's day. `failed` is a send that didn't go out, which counts toward nothing.
CREATE TABLE api.email_codes (
  id BYTEA PRIMARY KEY CHECK (octet_length(id) = 32),
  email TEXT NOT NULL CHECK (char_length(email) BETWEEN 3 AND 254),
  code_hash BYTEA NOT NULL CHECK (octet_length(code_hash) = 32),
  state TEXT NOT NULL CHECK (state IN ('live', 'used', 'burned', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created BIGINT NOT NULL CHECK (created >= 0),
  expires BIGINT NOT NULL CHECK (expires > created)
);
CREATE INDEX email_codes_email ON api.email_codes (email, created);

-- Nonces already accepted, shared by every replica (rules 15 and 86): a service request's, a request proof's (per user) and a dev sign-in's
-- (per dev name). The insert that fails on a repeat is the replay check. Each is kept until `expires`, after which its time is refused anyway.
CREATE TABLE api.nonces (
  kind TEXT NOT NULL CHECK (kind IN ('service', 'proof', 'dev')),
  owner TEXT NOT NULL CHECK (char_length(owner) <= 64),
  nonce BYTEA NOT NULL CHECK (octet_length(nonce) = 16),
  expires BIGINT NOT NULL,
  PRIMARY KEY (kind, owner, nonce)
);
CREATE INDEX nonces_expires ON api.nonces (expires);
