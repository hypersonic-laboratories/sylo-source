SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- What the team does with a report to it (docs/specs/backend-api/v1.md, rule 241): who read it, who handled it, and what they answered. All of it
-- goes with the report, 90 days after it came (rule 115), and so with its user: both tables reference the report alone, which references the user.
--
-- Going back to the backend before this one is safe and needs no migration: it names its columns when it stores a report, reads none of these, and its
-- deletes of reports and users take these rows by their cascades.

-- Who marked it handled, and when: both or neither. Nullable with no default, so adding them rewrites nothing, and every row there is passes the check.
ALTER TABLE api.feedback
  ADD COLUMN handled_by TEXT CHECK (char_length(handled_by) BETWEEN 3 AND 320),
  ADD COLUMN handled_at BIGINT CHECK (handled_at >= 0),
  ADD CONSTRAINT feedback_handled CHECK ((handled_by IS NULL) = (handled_at IS NULL));

-- One row each time a report is opened: which, by whom and when, and nothing it says.
CREATE TABLE api.feedback_reads (
  report TEXT NOT NULL REFERENCES api.feedback (id) ON DELETE CASCADE,
  reviewer TEXT NOT NULL CHECK (char_length(reviewer) BETWEEN 3 AND 320),
  at BIGINT NOT NULL CHECK (at >= 0)
);
CREATE INDEX feedback_reads_report ON api.feedback_reads (report);

-- One row an answer, kept before its email is sent. `id` is the form's, so a form sent twice is one row and one email. `outcome` is how the send
-- ended, and null until it has: a row left null by a process that stopped is an email that may or may not have gone, and is never sent again.
CREATE TABLE api.feedback_answers (
  id TEXT PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{22}$'),
  report TEXT NOT NULL REFERENCES api.feedback (id) ON DELETE CASCADE,
  text TEXT NOT NULL CHECK (char_length(text) BETWEEN 1 AND 4000),
  reviewer TEXT NOT NULL CHECK (char_length(reviewer) BETWEEN 3 AND 320),
  outcome TEXT CHECK (outcome IN ('sent', 'refused', 'unknown')),
  at BIGINT NOT NULL CHECK (at >= 0)
);
CREATE INDEX feedback_answers_report ON api.feedback_answers (report);
