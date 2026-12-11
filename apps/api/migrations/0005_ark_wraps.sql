SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- Each user's recovery wrap (docs/specs/backend-api/v1.md, rules 95 to 97): the account root key sealed to the person's recovery words, which the
-- backend can't open. At most one per user: storing a new one replaces the row, so the wrap it replaces leaves live storage at once. `id` is the
-- envelope's id, as the crypto core computes it; `at` is when this wrap was stored.
CREATE TABLE api.ark_wraps (
  user_id TEXT PRIMARY KEY REFERENCES api.users (id),
  wrap BYTEA NOT NULL CHECK (octet_length(wrap) BETWEEN 1 AND 8192),
  id BYTEA NOT NULL CHECK (octet_length(id) = 32),
  at BIGINT NOT NULL CHECK (at >= 0)
);
