SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- Whether the app holding a push token opens the alert of a chat with another person (docs/specs/backend-api/v1.md, rules 105 and 238): only such
-- a token is sent one, and any other gets nothing at all. Held with the token, so it goes with it. As with `push_app`, no check ties it to a
-- token: a backend from before this column clears a token without touching it, and a flag left with no token is read as nothing.
ALTER TABLE api.devices ADD COLUMN push_chats BOOLEAN NOT NULL DEFAULT false;
