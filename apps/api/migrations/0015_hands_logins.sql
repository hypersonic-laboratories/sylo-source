SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- A login's grant is a browser's web intent or an extension's hands intent (rules 138 and 143). A hands grant opens no data, so it is
-- never registered as an intent and has no deposit: its login record alone says it is there.
ALTER TABLE api.logins ADD COLUMN kind TEXT NOT NULL DEFAULT 'web' CHECK (kind IN ('web', 'hands'));
