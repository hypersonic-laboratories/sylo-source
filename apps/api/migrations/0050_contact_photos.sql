SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- Contact photos (docs/specs/backend-api/v1.md, rule 235, and rules 121, 188 and 230 as 1.77 amends them; docs/specs/people/v1.md, rules 61
-- to 63): the sealed photo a person shows a contact, beside their card. The backend never opens a box: it keeps its bytes, its size, its
-- `rev` and its time. Both tables are new and empty, so no index needs a concurrent build.

-- A photo box: one for each pair of writer (`user_id`) and reader, with its `rev`, when it was stored, and `seq`, the reader's counter when it
-- was stored, the counter its cards take theirs from (`api.users.contact_seq`), so no number is given to both. It goes with either account.
CREATE TABLE api.contact_photos (
  user_id TEXT NOT NULL REFERENCES api.users (id) ON DELETE CASCADE,
  reader TEXT NOT NULL REFERENCES api.users (id) ON DELETE CASCADE,
  rev BIGINT NOT NULL CHECK (rev BETWEEN 1 AND 4294967295),
  photo BYTEA NOT NULL CHECK (octet_length(photo) BETWEEN 1 AND 16896),
  stored BIGINT NOT NULL CHECK (stored >= 0),
  seq BIGINT NOT NULL CHECK (seq BETWEEN 1 AND 9007199254740991),
  PRIMARY KEY (user_id, reader),
  CHECK (user_id <> reader)
);

-- A reader's boxes in the order of its counter (`list_contact_photos`), one box to a number; the purge of a reader.
CREATE UNIQUE INDEX contact_photos_reader_seq ON api.contact_photos (reader, seq);

-- The photo puts a user made this UTC day (rule 235's 400), counted in the database so every instance shares the count. It goes with the user.
CREATE TABLE api.contact_photo_puts (
  user_id TEXT PRIMARY KEY REFERENCES api.users (id) ON DELETE CASCADE,
  day BIGINT NOT NULL CHECK (day >= 0),
  n INTEGER NOT NULL CHECK (n >= 0)
);
