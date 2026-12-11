SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- Sylo's emails past the sign-in code (docs/specs/backend-api/v1.md, rules 210 to 215; apps/api/src/mail/EMAILS.md). New columns are
-- nullable with no default, so adding them rewrites nothing; the two tables are new and empty, so their indexes need no concurrent build. Both
-- go with the user (rule 121, step 3).

-- The language a person's emails are written in, kept from the sign-in that sent their code (rule 210): one of the three the emails speak,
-- or none (English). The code row carries it from the start, which reads the request's Accept-Language, to the verify, which makes the user.
ALTER TABLE api.email_codes ADD COLUMN lang TEXT CHECK (lang IN ('en', 'ko', 'es'));
ALTER TABLE api.users ADD COLUMN lang TEXT CHECK (lang IN ('en', 'ko', 'es'));

-- The nudge (rule 213): when the one reminder went, and when the person said not to send reminders (rule 214). Neither is ever cleared.
ALTER TABLE api.users ADD COLUMN nudged BIGINT CHECK (nudged >= 0);
ALTER TABLE api.users ADD COLUMN mail_stop BIGINT CHECK (mail_stop >= 0);

-- The key a reminder's stop link carries (rule 214), as its SHA-256: the link holds the key, the backend only its hash. One per user, made
-- with the reminder.
CREATE TABLE api.mail_keys (
  key_hash BYTEA PRIMARY KEY CHECK (octet_length(key_hash) = 32),
  user_id TEXT NOT NULL UNIQUE REFERENCES api.users (id) ON DELETE CASCADE,
  made BIGINT NOT NULL CHECK (made >= 0)
);

-- Notices waiting to be emailed (rules 211 and 212): written in the transaction that decides one, sent by the minute's sweep, which deletes
-- the row before it sends, so a notice goes once at most. `platform` is a device notice's (rule 24's names); `at` is when the event happened.
CREATE TABLE api.mail_outbox (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES api.users (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('welcome', 'device', 'recovery')),
  platform TEXT CHECK (platform IN ('ios', 'android', 'windows', 'macos', 'linux', 'web', 'terminal')),
  at BIGINT NOT NULL CHECK (at >= 0),
  CHECK ((kind = 'device') = (platform IS NOT NULL))
);
CREATE INDEX mail_outbox_user ON api.mail_outbox (user_id);
