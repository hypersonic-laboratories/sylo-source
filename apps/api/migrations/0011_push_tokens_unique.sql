-- sylo:no-transaction
SET lock_timeout = '2s';
SET statement_timeout = '5min';

-- A push token is held by at most one registration, of any user (rule 105): setting one takes it from wherever it was. Built without blocking
-- registrations; a build cut short leaves an invalid index that stops the next deploy until it's dropped.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS devices_push_token ON api.devices (push_service, push_token) WHERE push_token IS NOT NULL;
