SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- The AI consent record (docs/specs/backend-api/v1.md, rules 184, 220 and 221): the newest version of the iPhone app's disclosure of what is sent to
-- the AI services that the account said yes to, a date, and when it was recorded. No word of the disclosure. It goes with the user, and a withdrawal
-- deletes it. The table is new and empty, so its key needs no concurrent build.
CREATE TABLE api.ai_consent (
  user_id TEXT PRIMARY KEY REFERENCES api.users (id) ON DELETE CASCADE,
  version TEXT NOT NULL CHECK (version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  at BIGINT NOT NULL CHECK (at >= 0)
);
