SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- Linking two people (docs/specs/backend-api/v1.md, rules 229 to 234, and rules 121, 178, 186 to 188 and 204 as 1.76 amends them;
-- docs/specs/people/v1.md, rules 50 to 60): what an invite keeps of its redemption, each account's contact rows, the sealed contact cards
-- between contacts, and each reader's counter of the cards stored for it. The backend never opens a card: it keeps its bytes, its size,
-- its `rev` and its time. The new tables are new and empty, so no index needs a concurrent build.

-- From 1.76 an invite keeps the inviter's invite card's box (rule 186), and once redeemed the join proof and the redeemer's first id the
-- redemption carried (rule 188), and when the inviter answered "Not them" (rule 230). An invite made before 1.76 has no card, and one
-- redeemed before has no proof or first id. Each goes with the invite, 90 days after it was made. Adding nullable columns with no default
-- rewrites nothing, and each check passes for every row there is.
ALTER TABLE api.invites
  ADD COLUMN card BYTEA CHECK (octet_length(card) BETWEEN 1 AND 1024),
  ADD COLUMN join_proof BYTEA CHECK (octet_length(join_proof) = 32),
  ADD COLUMN first_id BYTEA CHECK (octet_length(first_id) = 32),
  ADD COLUMN undone BIGINT,
  ADD CONSTRAINT invites_joined CHECK ((join_proof IS NULL) = (first_id IS NULL) AND (join_proof IS NULL OR used IS NOT NULL)),
  ADD CONSTRAINT invites_undone CHECK (undone IS NULL OR (used IS NOT NULL AND undone >= used));

-- The invites an account used, newest first (`list_redemptions`, rule 231), and the purge of the redeemer, which deletes them (rule 121).
CREATE INDEX invites_used_by ON api.invites (used_by, used DESC, id DESC) WHERE used_by IS NOT NULL;

-- Each reader's counter of the boxes stored for it (rule 233): a member of the reader's own user row, so it is taken under rule 234's one
-- order of locks, with the row. A constant default rewrites nothing.
ALTER TABLE api.users ADD COLUMN contact_seq BIGINT NOT NULL DEFAULT 0 CHECK (contact_seq BETWEEN 0 AND 9007199254740991);

-- A contact row (rule 232): its owner, by user, the contact, by account id, and when a redemption made it. An account holds at most 5000,
-- counted while its user row is held. It goes with its owner, and the purge deletes every row naming the purged account too.
CREATE TABLE api.contacts (
  user_id TEXT NOT NULL REFERENCES api.users (id) ON DELETE CASCADE,
  contact BYTEA NOT NULL CHECK (octet_length(contact) = 32),
  made BIGINT NOT NULL CHECK (made >= 0),
  PRIMARY KEY (user_id, contact)
);

-- The rows naming an account: `get_person`'s relation either way (rule 204) and the purge (rule 121).
CREATE INDEX contacts_contact ON api.contacts (contact);

-- A contact card (rule 233): one box for each pair of writer (`user_id`) and reader, with its `rev`, when it was stored, and `seq`, the
-- reader's counter when it was stored. A box replaced by a higher `rev` takes a new `seq`. It goes with either account.
CREATE TABLE api.contact_cards (
  user_id TEXT NOT NULL REFERENCES api.users (id) ON DELETE CASCADE,
  reader TEXT NOT NULL REFERENCES api.users (id) ON DELETE CASCADE,
  rev BIGINT NOT NULL CHECK (rev BETWEEN 1 AND 4294967295),
  card BYTEA NOT NULL CHECK (octet_length(card) BETWEEN 1 AND 1024),
  stored BIGINT NOT NULL CHECK (stored >= 0),
  seq BIGINT NOT NULL CHECK (seq BETWEEN 1 AND 9007199254740991),
  PRIMARY KEY (user_id, reader),
  CHECK (user_id <> reader)
);

-- A reader's boxes in the order of its counter (`list_contact_cards`), one box to a number; the purge of a reader.
CREATE UNIQUE INDEX contact_cards_reader_seq ON api.contact_cards (reader, seq);

-- The card puts a user made this UTC day (rule 233's 100), counted in the database so every instance shares the count. It goes with the user.
CREATE TABLE api.contact_card_puts (
  user_id TEXT PRIMARY KEY REFERENCES api.users (id) ON DELETE CASCADE,
  day BIGINT NOT NULL CHECK (day >= 0),
  n INTEGER NOT NULL CHECK (n >= 0)
);
