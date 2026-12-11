SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- The person record at the backend (docs/specs/backend-api/v1.md, rules 203 to 207 and 209; docs/specs/people/v1.md, rules 32 to 38): each
-- account's line and its peer cards. Rule 208, evidence in a person report, is not built here and adds its own table when it is. Both are
-- public objects another account may be served (rule 204); the backend checks each against the stored chain before it stores one, and holds
-- no key. Both tables are new and empty, so no index needs a concurrent build. They go with the user.

-- An account's line statements (rule 209; crypto objects rule 356). `gen` counts the account's lines: a line started over is a new `gen`, and
-- the line it replaced keeps its rows, each marked `replaced` with the time, for the review page alone until the hourly sweep deletes them 90
-- days after. The account's line now is the rows with no `replaced`. `id` is the statement's id (crypto objects rule 11), as the core gave it.
CREATE TABLE api.peer_lines (
  user_id TEXT NOT NULL REFERENCES api.users (id) ON DELETE CASCADE,
  gen INTEGER NOT NULL CHECK (gen >= 0),
  n BIGINT NOT NULL CHECK (n BETWEEN 0 AND 4294967295),
  id BYTEA NOT NULL CHECK (octet_length(id) = 32),
  statement BYTEA NOT NULL CHECK (octet_length(statement) BETWEEN 1 AND 2048),
  stored BIGINT NOT NULL CHECK (stored >= 0),
  replaced BIGINT CHECK (replaced >= 0),
  PRIMARY KEY (user_id, gen, n)
);

-- One line an account at a time; the first statements of a day (rule 209, step 1); the sweep.
CREATE UNIQUE INDEX peer_lines_current ON api.peer_lines (user_id, n) WHERE replaced IS NULL;
CREATE INDEX peer_lines_first ON api.peer_lines (user_id, stored) WHERE n = 0;
CREATE INDEX peer_lines_replaced ON api.peer_lines (replaced) WHERE replaced IS NOT NULL;

-- Every card the backend stored (rules 203 and 205; crypto objects rule 346): the card, the identity public key it verified under, the number
-- of rotation heads the chain held then, and when. The account's newest card is the one row with no `replaced`. A replaced card keeps when and
-- by what (`card`, a card of a higher epoch; `rotation`; `line`, a line started over), and the hourly sweep deletes it 90 days after. A line
-- started over has its epoch's card published again, so `seq`, not the epoch, numbers an account's cards.
CREATE TABLE api.peer_cards (
  user_id TEXT NOT NULL REFERENCES api.users (id) ON DELETE CASCADE,
  seq BIGINT GENERATED ALWAYS AS IDENTITY,
  epoch BIGINT NOT NULL CHECK (epoch BETWEEN 1 AND 4294967295),
  card BYTEA NOT NULL CHECK (octet_length(card) BETWEEN 1 AND 4096),
  identity BYTEA NOT NULL CHECK (octet_length(identity) = 32),
  rotations BIGINT NOT NULL CHECK (rotations BETWEEN 0 AND 4294967295),
  stored BIGINT NOT NULL CHECK (stored >= 0),
  replaced BIGINT CHECK (replaced >= 0),
  by TEXT CHECK (by IN ('card', 'rotation', 'line')),
  PRIMARY KEY (user_id, seq),
  CHECK ((replaced IS NULL) = (by IS NULL))
);

-- One newest card an account; the history by epoch, newest first (rule 205); the cards of a day (rule 203, step 1); the sweep.
CREATE UNIQUE INDEX peer_cards_newest ON api.peer_cards (user_id) WHERE replaced IS NULL;
CREATE INDEX peer_cards_history ON api.peer_cards (user_id, epoch DESC, seq DESC);
CREATE INDEX peer_cards_stored ON api.peer_cards (user_id, stored);
CREATE INDEX peer_cards_replaced ON api.peer_cards (replaced) WHERE replaced IS NOT NULL;
