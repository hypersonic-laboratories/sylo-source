SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- Pairings (docs/specs/backend-api/v1.md, rules 127 to 137): what the backend relays between a joiner and an approver for at most minutes,
-- opening none of it. The shares and boxes are kept as the bytes that came, the place as the token's country, region and city, and the
-- joiner's ticket only as its SHA-256. Each request's body digest lets a retry be answered as its first try. A row past its time (rule 128)
-- is answered as none, and the minute's sweep deletes it.
CREATE TABLE api.pairings (
  id BYTEA PRIMARY KEY CHECK (octet_length(id) = 16),
  kind TEXT NOT NULL CHECK (kind IN ('device', 'browser')),
  initiator TEXT NOT NULL CHECK (initiator IN ('joiner', 'approver')),
  lookup TEXT NOT NULL CHECK (lookup ~ '^[2-9A-HJKMNP-Z]{4}$'),
  exp BIGINT NOT NULL CHECK (exp >= 0),
  made BIGINT NOT NULL CHECK (made >= 0),
  state TEXT NOT NULL CHECK (state IN ('open', 'answered', 'offered', 'approved', 'claimed', 'declined')),
  initiator_share BYTEA CHECK (octet_length(initiator_share) = 32),
  responder_share BYTEA CHECK (octet_length(responder_share) = 32),
  offer BYTEA CHECK (octet_length(offer) BETWEEN 1 AND 8192),
  country TEXT CHECK (char_length(country) BETWEEN 1 AND 64),
  region TEXT CHECK (char_length(region) BETWEEN 1 AND 64),
  city TEXT CHECK (char_length(city) BETWEEN 1 AND 64),
  transfer BYTEA CHECK (octet_length(transfer) BETWEEN 1 AND 2105344),
  ticket_hash BYTEA CHECK (octet_length(ticket_hash) = 32),
  -- The approver's user and device: the maker's for an approver's pairing, the answerer's for a joiner's.
  user_id TEXT REFERENCES api.users (id),
  device BYTEA CHECK (octet_length(device) = 16),
  answer_digest BYTEA CHECK (octet_length(answer_digest) = 32),
  offer_digest BYTEA CHECK (octet_length(offer_digest) = 32),
  approval_digest BYTEA CHECK (octet_length(approval_digest) = 32),
  approved BIGINT CHECK (approved >= made),
  -- What the approval named: the new device's id, or the grant's id and when it ends; and the session the claim made.
  joined BYTEA CHECK (octet_length(joined) = 16),
  grant_id BYTEA CHECK (octet_length(grant_id) = 32),
  grant_exp BIGINT CHECK (grant_exp >= 0),
  session_id BYTEA CHECK (octet_length(session_id) = 16)
);
-- A lookup finds the newest pairing holding it; no two pairings whose codes still work hold one (rule 128).
CREATE INDEX pairings_lookup ON api.pairings (lookup, made);
CREATE INDEX pairings_made ON api.pairings (made);
CREATE INDEX pairings_user ON api.pairings (user_id) WHERE user_id IS NOT NULL;

-- The pairing ids taken in the last day, which no pairing takes again (rule 128); the hourly sweep forgets older ones.
CREATE TABLE api.pairing_ids (
  id BYTEA PRIMARY KEY CHECK (octet_length(id) = 16),
  taken BIGINT NOT NULL CHECK (taken >= 0)
);
CREATE INDEX pairing_ids_taken ON api.pairing_ids (taken);

-- A device that joined by a pairing: when its pairing was approved and by which device, for its registration to come (rule 138).
CREATE TABLE api.joins (
  user_id TEXT NOT NULL REFERENCES api.users (id),
  device BYTEA NOT NULL CHECK (octet_length(device) = 16),
  added BIGINT NOT NULL CHECK (added >= 0),
  by_device BYTEA NOT NULL CHECK (octet_length(by_device) = 16),
  PRIMARY KEY (user_id, device)
);

-- Web logins (rule 138): the content-free half of the device list. Kept until 30 days after one ended: by a cancel, the removal of the device
-- that signed its grant, the browser's sign-out, or its grant's end, which no row records and every read takes from `exp`.
CREATE TABLE api.logins (
  user_id TEXT NOT NULL REFERENCES api.users (id),
  grant_id BYTEA NOT NULL CHECK (octet_length(grant_id) = 32),
  by_device BYTEA NOT NULL CHECK (octet_length(by_device) = 16),
  at BIGINT NOT NULL CHECK (at >= 0),
  exp BIGINT NOT NULL CHECK (exp > at),
  seen BIGINT CHECK (seen >= 0),
  ended BIGINT CHECK (ended >= 0),
  end_reason TEXT CHECK (end_reason IN ('cancelled', 'removed', 'signed-out')),
  CHECK ((ended IS NULL) = (end_reason IS NULL)),
  PRIMARY KEY (user_id, grant_id)
);
CREATE INDEX logins_kept ON api.logins ((coalesce(ended, exp)));

-- A registration's last use, to the hour (rule 138).
ALTER TABLE api.devices ADD COLUMN seen BIGINT CHECK (seen >= 0);

-- A session a pairing gave, beside sign-in's; the device whose registration it came with, which ends it when the device is removed (rule
-- 140); and a companion session's grant (rule 134).
ALTER TABLE api.sessions DROP CONSTRAINT sessions_method_check;
ALTER TABLE api.sessions
  ADD CONSTRAINT sessions_method_check CHECK (method IN ('dev', 'email', 'pairing')),
  ADD COLUMN device BYTEA CHECK (octet_length(device) = 16),
  ADD COLUMN grant_id BYTEA CHECK (octet_length(grant_id) = 32);

-- A browser's grant is a web intent (crypto objects spec, rule 116), registered as any other (rule 136).
ALTER TABLE api.intents DROP CONSTRAINT intents_kind_check;
ALTER TABLE api.intents ADD CONSTRAINT intents_kind_check CHECK (kind IN ('session', 'sub', 'routine', 'task', 'renewal', 'web'));
