SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- Groups at the backend (docs/specs/backend-api/v1.md, rules 242 and 243): a person report's evidence may come from a group, and a reviewer may close
-- that group, a fifth review action. The backend still holds no group, member or message of one beyond a report's evidence.
--
-- Going back to the backend before this one is safe and needs no migration: it names its columns when it stores a resolution record, reads none of the
-- new one, never closes a group, and a report closed by `close` is a closed report to it.

-- Evidence from a group (rule 243): an entry's chat may be a group's name, `g.` and 22 characters, beside a direct chat's. The check is made again
-- with both forms in one statement; every row there is passes the new one.
ALTER TABLE api.person_report_chat_evidence
  DROP CONSTRAINT person_report_chat_evidence_chat_check,
  ADD CONSTRAINT person_report_chat_evidence_chat_check CHECK (chat ~ '^(d\.[A-Za-z0-9_-]{43}|g\.[A-Za-z0-9_-]{22})$');

-- `close` closes a report as `dismiss`, `warn` and `restrict` do (rule 242). Every row there is passes the new check.
ALTER TABLE api.person_reports
  DROP CONSTRAINT person_reports_closed_check,
  ADD CONSTRAINT person_reports_closed_check CHECK (closed IN ('dismiss', 'warn', 'restrict', 'close'));

-- A `close` resolution record keeps the group's name to close, `closing`, only until the edge answers that the group is closed, or that chats aren't
-- open there: the backend then clears it, and the record keeps no name of a group. Only a `close` record holds one. The record names no user and
-- outlasts both accounts' purges for its year, so a close the edge hasn't answered yet is never lost to a purge. Adding a nullable column with no
-- default rewrites nothing, and the checks pass for every row there is. No index: the asking reads the table's year of records once a minute, few.
ALTER TABLE api.review_records
  DROP CONSTRAINT review_records_action_check,
  ADD CONSTRAINT review_records_action_check CHECK (action IN ('dismiss', 'warn', 'restrict', 'escalate', 'lift', 'read', 'close')),
  ADD COLUMN closing TEXT CHECK (closing ~ '^g\.[A-Za-z0-9_-]{22}$'),
  ADD CONSTRAINT review_records_closing CHECK (closing IS NULL OR action = 'close');
