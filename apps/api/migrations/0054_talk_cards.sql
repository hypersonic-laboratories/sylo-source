SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- Talk cards (docs/specs/backend-api/v1.md, rules 236 and 237; crypto objects rule 375): the public card that says which keys an account's
-- chats with other people are sealed to. The backend checks each against the stored chain before it stores one, and holds no key. The table is
-- new and empty, so no index needs a concurrent build. It goes with the user.

-- Every talk card the backend stored: the count of rotation heads the chain held, which says the identity it verified under, the card's own
-- number, its bytes, and when. One card for each number of an identity, the first stored. The account's newest is the one row with no
-- `replaced`: the next card or a rotation marks it, and the hourly sweep deletes it 90 days after.
CREATE TABLE api.talk_cards (
  user_id TEXT NOT NULL REFERENCES api.users (id) ON DELETE CASCADE,
  rotations BIGINT NOT NULL CHECK (rotations BETWEEN 0 AND 4294967295),
  n BIGINT NOT NULL CHECK (n BETWEEN 1 AND 4294967295),
  card BYTEA NOT NULL CHECK (octet_length(card) BETWEEN 1 AND 2048),
  stored BIGINT NOT NULL CHECK (stored >= 0),
  replaced BIGINT CHECK (replaced >= 0),
  PRIMARY KEY (user_id, rotations, n)
);

-- One newest talk card an account; the talk cards of a day (rule 236, step 1); the sweep.
CREATE UNIQUE INDEX talk_cards_newest ON api.talk_cards (user_id) WHERE replaced IS NULL;
CREATE INDEX talk_cards_stored ON api.talk_cards (user_id, stored);
CREATE INDEX talk_cards_replaced ON api.talk_cards (replaced) WHERE replaced IS NOT NULL;
