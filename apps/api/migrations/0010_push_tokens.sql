SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- Push tokens (docs/specs/backend-api/v1.md, rules 105 to 110): at most one per registration, with its APNs environment and when it was set,
-- all four or none; never logged or answered. Postgres takes no repeat count above 255, hence the length apart.
ALTER TABLE api.devices
  ADD COLUMN push_service TEXT CHECK (push_service IN ('apns', 'fcm')),
  ADD COLUMN push_token TEXT CHECK (push_token ~ '^[A-Za-z0-9_:-]+$' AND char_length(push_token) <= 4096),
  ADD COLUMN push_environment TEXT CHECK (push_environment IN ('development', 'production')),
  ADD COLUMN push_at BIGINT CHECK (push_at >= 0),
  ADD CONSTRAINT devices_push_whole CHECK (
    (push_service IS NULL AND push_token IS NULL AND push_environment IS NULL AND push_at IS NULL)
    OR (push_service = 'apns' AND push_token ~ '^([0-9a-f]{2}){8,100}$' AND push_environment IS NOT NULL AND push_at IS NOT NULL)
    OR (push_service = 'fcm' AND push_token IS NOT NULL AND push_environment IS NULL AND push_at IS NOT NULL)
  );
