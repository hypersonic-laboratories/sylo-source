SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- A web device's session (docs/specs/backend-api/v1.md, rule 148): the approval says `web`, the pairing keeps it, and the session it gives keeps it, so
-- the backend holds the session to a web device's allow-list from the claim, whether or not a stored head lists the device yet. Both default to false,
-- which is every row there was: no session was a web device's before.
ALTER TABLE api.pairings ADD COLUMN web BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE api.sessions ADD COLUMN web BOOLEAN NOT NULL DEFAULT false;
