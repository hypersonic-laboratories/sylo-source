SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- The join notice (docs/specs/backend-api/v1.md, rules 154 and 155): each ask a signed-in device not yet listed made of the person's devices,
-- kept a day with its user, its session's id and when, and nothing else, so the limits per account and per device hold across restarts and
-- instances. The hourly sweep deletes what is a day old; the user's asks go with the user.
CREATE TABLE api.join_notices (
  user_id TEXT NOT NULL REFERENCES api.users (id) ON DELETE CASCADE,
  session BYTEA NOT NULL CHECK (octet_length(session) = 16),
  at BIGINT NOT NULL CHECK (at >= 0)
);

-- An ask is counted by its user and by its session over the last day, and the sweep finds the old ones by time. The table is new and empty.
CREATE INDEX join_notices_user_at ON api.join_notices (user_id, at);
CREATE INDEX join_notices_at ON api.join_notices (at);
