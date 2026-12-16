SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- Evidence in a person report (docs/specs/backend-api/v1.md, rule 208; docs/specs/people/v1.md, rule 49): the signed peer items a reporter
-- sent with an entry, with the reporter's okay, and what the backend could tell of each signature when the entry came. An item holds the
-- words another person wrote, so it is read by the review page alone (`get_evidence`), is in no log line, and goes with its report: when the
-- report is deleted 90 days after its newest entry, and when the reporter is. The table is new and empty, so no index needs a concurrent build.

-- An entry that carries evidence names it by an id of its own; an entry without, a repeat past the report's 50 and an entry whose evidence was dropped past
-- the report's 4194304 bytes name none. Adding a nullable column with no default rewrites nothing, and its check passes for every row there is.
ALTER TABLE api.person_report_entries
  ADD COLUMN evidence TEXT CHECK (evidence ~ '^[A-Za-z0-9_-]{22}$'),
  ADD CONSTRAINT person_report_entries_evidence_kept CHECK (evidence IS NULL OR target IS NOT NULL);

-- One row an item, `entry` its entry's evidence id and `n` its place as the reporter sent it. `checked` is rule 208's check, made by the backend's clock when the entry came and
-- never again: `unchecked`, or how the card that verifies the item stood then, with `replaced`, when that card was replaced. `mine` says the
-- item names the reporter's account as its `from`: the reporter's own keys signed it, or would have.
CREATE TABLE api.person_report_evidence (
  entry TEXT NOT NULL CHECK (entry ~ '^[A-Za-z0-9_-]{22}$'),
  n SMALLINT NOT NULL CHECK (n BETWEEN 0 AND 20),
  report TEXT NOT NULL REFERENCES api.person_reports (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES api.users (id) ON DELETE CASCADE,
  item BYTEA NOT NULL CHECK (octet_length(item) BETWEEN 1 AND 61424),
  checked TEXT NOT NULL CHECK (checked IN ('unchecked', 'current', 'earlier', 'rotated', 'restarted')),
  mine BOOLEAN NOT NULL,
  replaced BIGINT CHECK (replaced >= 0),
  PRIMARY KEY (entry, n),
  CHECK ((replaced IS NOT NULL) = (checked IN ('earlier', 'rotated', 'restarted')))
);

-- A report's evidence, for its size and for `get_evidence`; the reporter's, for the purge.
CREATE INDEX person_report_evidence_report ON api.person_report_evidence (report);
CREATE INDEX person_report_evidence_user ON api.person_report_evidence (user_id);

-- From 1.74 each card keeps its peer signing key (`spk`, crypto objects rule 346), read from the card when it is stored: rule 203 counts an
-- epoch's keys by it, and rule 208 checks an item against one card per key. A card stored before has none, and is read from its bytes when
-- it is counted. Adding a nullable column with no default rewrites nothing, and its check passes for every row there is.
ALTER TABLE api.peer_cards ADD COLUMN spk BYTEA CHECK (octet_length(spk) = 32);

-- From 1.74 a reviewer's read of a report's evidence is recorded where the review actions are (rule 208): the action `read`, with the report, its
-- account, the reviewer and the time, and no reason, no note and nothing of the evidence. The three checks that name the actions are made again
-- with `read` among them, in one statement; every row there is passes the new ones, and the table holds a year of records at most.
ALTER TABLE api.review_records
  DROP CONSTRAINT review_records_action_check,
  DROP CONSTRAINT review_records_check1,
  DROP CONSTRAINT review_records_check2,
  ADD CONSTRAINT review_records_action_check CHECK (action IN ('dismiss', 'warn', 'restrict', 'escalate', 'lift', 'read')),
  ADD CONSTRAINT review_records_check1 CHECK ((action IN ('lift', 'read')) = (reason IS NULL)),
  ADD CONSTRAINT review_records_check2 CHECK ((action <> 'lift' OR note IS NOT NULL) AND (action <> 'read' OR note IS NULL));
