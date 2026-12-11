-- sylo:no-transaction
SET lock_timeout = '2s';
SET statement_timeout = '5min';

-- And the sessions signed out more than a day ago, by this: only signed-out sessions are in it, so it stays small.
CREATE INDEX CONCURRENTLY IF NOT EXISTS sessions_revoked ON api.sessions (revoked) WHERE revoked IS NOT NULL;
