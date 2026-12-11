SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- The iOS app an APNs token is for (docs/specs/backend-api/v1.md, rule 105): its bundle id, which is the topic a notification to it names. Null
-- for every token set before this column and by a build that names none, which is the deployment's default app. It is read only beside an APNs
-- token. No check ties it to one: a backend from before this column clears and replaces a token without touching it, so after a rollback a row
-- may hold an app with no token, or beside an FCM token, and that must not fail the write. Such a leftover is read as nothing.
ALTER TABLE api.devices
  ADD COLUMN push_app TEXT CHECK (char_length(push_app) <= 155 AND push_app ~ '^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$');
