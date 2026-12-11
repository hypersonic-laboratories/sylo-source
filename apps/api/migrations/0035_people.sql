SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- People at the backend (docs/specs/people/v1.md, rules 1 to 15; docs/specs/backend-api/v1.md, rules 178 to 185): who blocked whom, reports about
-- a person and what a reviewer did with them, each account's restriction and warnings, and the newest Terms version it accepted. The invites
-- (rules 186 to 188) come in their own migration. Every table is new and empty, so no index needs a concurrent build.

-- A user's blocks (rule 178): the blocker by user, the blocked by account id, which needn't be one the backend holds. They go with the user.
CREATE TABLE api.blocks (
  user_id TEXT NOT NULL REFERENCES api.users (id) ON DELETE CASCADE,
  blocked BYTEA NOT NULL CHECK (octet_length(blocked) = 32),
  at BIGINT NOT NULL CHECK (at >= 0),
  PRIMARY KEY (user_id, blocked)
);

-- Person reports (rule 179; the people spec, rules 5 to 11): one per reporter and reported account while it is open, its entries below. `opened`
-- is its first entry's time, which the queue orders by, and `newest` its newest kept entry's, which the hourly sweep deletes it 90 days after.
-- `closed` is the action that closed it, and `escalated_by` the reviewer who last escalated it while open. It goes with the reporter.
CREATE TABLE api.person_reports (
  id TEXT PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{22}$'),
  user_id TEXT NOT NULL REFERENCES api.users (id) ON DELETE CASCADE,
  account BYTEA NOT NULL CHECK (octet_length(account) = 32),
  opened BIGINT NOT NULL CHECK (opened >= 0),
  newest BIGINT NOT NULL CHECK (newest >= 0),
  closed TEXT CHECK (closed IN ('dismiss', 'warn', 'restrict')),
  closed_at BIGINT CHECK (closed_at >= 0),
  escalated_by TEXT CHECK (char_length(escalated_by) BETWEEN 3 AND 320),
  escalated_at BIGINT CHECK (escalated_at >= 0),
  CHECK ((closed IS NULL) = (closed_at IS NULL)),
  CHECK ((escalated_by IS NULL) = (escalated_at IS NULL))
);

-- One open report per reporter and account, which a repeat folds into; the queue in its order; the open reports naming an account; the sweep.
CREATE UNIQUE INDEX person_reports_open ON api.person_reports (user_id, account) WHERE closed IS NULL;
CREATE INDEX person_reports_queue ON api.person_reports (opened, id) WHERE closed IS NULL;
CREATE INDEX person_reports_named ON api.person_reports (account) WHERE closed IS NULL;
CREATE INDEX person_reports_newest ON api.person_reports (newest);

-- A report's entries, each its own target, reason, note and time. A repeat past the report's 50 entries is still counted toward the reporter's 20
-- of the day (rule 113), so it is a row too, holding its time alone and nothing the reporter wrote: `target` is null exactly for such a row.
CREATE TABLE api.person_report_entries (
  report TEXT NOT NULL REFERENCES api.person_reports (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES api.users (id) ON DELETE CASCADE,
  at BIGINT NOT NULL CHECK (at >= 0),
  target TEXT CHECK (target IN ('person', 'request', 'ask', 'group', 'group_message')),
  reason TEXT CHECK (reason IN ('spam', 'harassment', 'hate', 'sexual', 'violence', 'self_harm', 'impersonation', 'other')),
  note TEXT CHECK (char_length(note) BETWEEN 1 AND 1000),
  CHECK ((target IS NULL) = (reason IS NULL)),
  CHECK (note IS NULL OR target IS NOT NULL)
);

CREATE INDEX person_report_entries_report ON api.person_report_entries (report, at);
CREATE INDEX person_report_entries_user_at ON api.person_report_entries (user_id, at);

-- An account's standing (the people spec, rule 13): its restriction, which lasts until a reviewer lifts it, and its warnings, kept 90 days. Both
-- name the user whose account it is, and go with the user.
CREATE TABLE api.restrictions (
  user_id TEXT PRIMARY KEY REFERENCES api.users (id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (reason IN ('spam', 'harassment', 'hate', 'sexual', 'violence', 'self_harm', 'impersonation', 'other')),
  at BIGINT NOT NULL CHECK (at >= 0)
);

CREATE TABLE api.warnings (
  user_id TEXT NOT NULL REFERENCES api.users (id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (reason IN ('spam', 'harassment', 'hate', 'sexual', 'violence', 'self_harm', 'impersonation', 'other')),
  at BIGINT NOT NULL CHECK (at >= 0)
);

CREATE INDEX warnings_user_at ON api.warnings (user_id, at);
CREATE INDEX warnings_at ON api.warnings (at);

-- The terms record (rule 185; the people spec, rule 15): the newest Terms version the account accepted, a date, and when it was recorded. No word
-- of the Terms. It goes with the user.
CREATE TABLE api.terms (
  user_id TEXT PRIMARY KEY REFERENCES api.users (id) ON DELETE CASCADE,
  version TEXT NOT NULL CHECK (version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  at BIGINT NOT NULL CHECK (at >= 0)
);

-- Resolution records (rules 182 and 183; the people spec, rule 11): what a reviewer did, to which account, why, and when, with the report's id and
-- no word of it. They name no user, so the purge of either account leaves them; the hourly sweep deletes them a year after.
CREATE TABLE api.review_records (
  report TEXT CHECK (report ~ '^[A-Za-z0-9_-]{22}$'),
  account BYTEA NOT NULL CHECK (octet_length(account) = 32),
  action TEXT NOT NULL CHECK (action IN ('dismiss', 'warn', 'restrict', 'escalate', 'lift')),
  reason TEXT CHECK (reason IN ('spam', 'harassment', 'hate', 'sexual', 'violence', 'self_harm', 'impersonation', 'other')),
  reviewer TEXT NOT NULL CHECK (char_length(reviewer) BETWEEN 3 AND 320),
  note TEXT CHECK (char_length(note) BETWEEN 1 AND 1000),
  at BIGINT NOT NULL CHECK (at >= 0),
  CHECK ((action = 'lift') = (report IS NULL)),
  CHECK ((action = 'lift') = (reason IS NULL)),
  CHECK (action <> 'lift' OR note IS NOT NULL)
);

CREATE INDEX review_records_at ON api.review_records (at);
