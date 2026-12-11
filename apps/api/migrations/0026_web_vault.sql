SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- A vault-only web device's wraps and retire (docs/specs/backend-api/v1.md, rules 149 to 151). A scope wrap is the secret of one epoch of a scope,
-- sealed to a web entry's recipient key by a full device, kept as the bytes that came (an envelope of at most 8192 bytes the backend can't open) for the
-- web device to read. A head that no longer lists the device or the epoch deletes the row, as does a retire. A retire is kept for good, since the chain
-- records none and the device's request proofs are refused from then on (rule 148).
CREATE TABLE api.scope_wraps (
  user_id TEXT NOT NULL REFERENCES api.users (id),
  device BYTEA NOT NULL CHECK (octet_length(device) = 16),
  scope TEXT NOT NULL CHECK (scope IN ('connectors', 'conversation', 'core', 'files', 'profile', 'vault')),
  epoch BIGINT NOT NULL CHECK (epoch BETWEEN 1 AND 4294967295),
  envelope BYTEA NOT NULL CHECK (octet_length(envelope) BETWEEN 1 AND 8192),
  at BIGINT NOT NULL CHECK (at >= 0),
  PRIMARY KEY (user_id, device, scope, epoch)
);

CREATE TABLE api.retired_devices (
  user_id TEXT NOT NULL REFERENCES api.users (id),
  device BYTEA NOT NULL CHECK (octet_length(device) = 16),
  at BIGINT NOT NULL CHECK (at >= 0),
  PRIMARY KEY (user_id, device)
);
