SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- Reports to the team (docs/specs/backend-api/v1.md, rules 113 to 116): the one table holding a person's words in the clear, which they chose to
-- send. A reply's report keeps its reason, the reply and an optional note; an issue its words, the app's build, and an optional category and
-- screenshot. `at` is when it came: the hourly sweep deletes it 90 days after. The user's reports go with the user, however the user goes.
CREATE TABLE api.feedback (
  id TEXT PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{22}$'),
  user_id TEXT NOT NULL REFERENCES api.users (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('reply', 'issue')),
  reason TEXT CHECK (reason IN ('offensive', 'harmful', 'inaccurate', 'other')),
  reply TEXT CHECK (char_length(reply) BETWEEN 1 AND 32000),
  note TEXT CHECK (char_length(note) BETWEEN 1 AND 1000),
  text TEXT CHECK (char_length(text) BETWEEN 1 AND 4000),
  build JSONB CHECK (jsonb_typeof(build) = 'object'),
  category TEXT CHECK (category ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' AND char_length(category) <= 32),
  screenshot BYTEA CHECK (octet_length(screenshot) BETWEEN 1 AND 4194304),
  at BIGINT NOT NULL CHECK (at >= 0),
  CHECK (
    (kind = 'reply' AND reason IS NOT NULL AND reply IS NOT NULL AND text IS NULL AND build IS NULL AND category IS NULL AND screenshot IS NULL)
    OR (kind = 'issue' AND text IS NOT NULL AND build IS NOT NULL AND reason IS NULL AND reply IS NULL AND note IS NULL)
  )
);

-- A user's reports of the day are counted by the first, and the sweep finds the old ones by the second. The table is new and empty.
CREATE INDEX feedback_user_at ON api.feedback (user_id, at);
CREATE INDEX feedback_at ON api.feedback (at);
