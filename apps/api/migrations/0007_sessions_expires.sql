-- sylo:no-transaction
SET lock_timeout = '2s';
SET statement_timeout = '5min';

-- The hourly sweep finds sessions a day past their end by this, rather than reading the whole table.
CREATE INDEX CONCURRENTLY IF NOT EXISTS sessions_expires ON api.sessions (expires);
