SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- Whether the app holding a push token opens a sealed notice (docs/specs/backend-api/v1.md, rules 105 and 108): only such a token is sent the
-- notice's envelope, and an app that doesn't gets the fixed alert it always did. Held with the token, so it goes with it.
ALTER TABLE api.devices
  ADD COLUMN push_sealed BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT devices_push_sealed_with_token CHECK (NOT push_sealed OR push_token IS NOT NULL);
