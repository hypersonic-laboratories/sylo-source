SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- A chat's messages as evidence in a person report (docs/specs/backend-api/v1.md, rule 240; docs/specs/chats/v1.md, rule 35): the signed messages a
-- reporter sent with an entry, with their okay, each with the talk card it names, and what the backend could tell of each when the entry came. A message
-- holds the words another person wrote, so it is read by the review page alone (`get_evidence`), is in no log line, and goes with its report, as rule 208's
-- items do. The entry names it by its `evidence` id, as it names those. The table is new and empty, so no index needs a concurrent build.

-- One row a message, `entry` its entry's evidence id and `n` its place as the reporter sent it; `chat` the chat's name, the same on every row of an entry, and
-- `seq` the message's number there as the reporter's device had it. `card` is the talk card it names, which each message naming it repeats: an entry holds
-- each card once, so a report's bytes count each distinct card of an entry once. `checked`, `line` and `known` are rule 240's, made by the backend's clock
-- when the entry came and never again. `mine` says the message names the reporter's account as its sender.
CREATE TABLE api.person_report_chat_evidence (
  entry TEXT NOT NULL CHECK (entry ~ '^[A-Za-z0-9_-]{22}$'),
  n SMALLINT NOT NULL CHECK (n BETWEEN 0 AND 20),
  report TEXT NOT NULL REFERENCES api.person_reports (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES api.users (id) ON DELETE CASCADE,
  chat TEXT NOT NULL CHECK (chat ~ '^d\.[A-Za-z0-9_-]{43}$'),
  message BYTEA NOT NULL CHECK (octet_length(message) BETWEEN 1 AND 20480),
  seq BIGINT NOT NULL CHECK (seq BETWEEN 1 AND 9007199254740991),
  card BYTEA NOT NULL CHECK (octet_length(card) BETWEEN 1 AND 2048),
  checked TEXT NOT NULL CHECK (checked IN ('unchecked', 'current', 'earlier', 'rotated')),
  line TEXT NOT NULL CHECK (line IN ('now', 'replaced', 'none')),
  known BOOLEAN NOT NULL,
  mine BOOLEAN NOT NULL,
  PRIMARY KEY (entry, n)
);

-- A report's evidence, for its size and for `get_evidence`; the reporter's, for the purge.
CREATE INDEX person_report_chat_evidence_report ON api.person_report_chat_evidence (report);
CREATE INDEX person_report_chat_evidence_user ON api.person_report_chat_evidence (user_id);
