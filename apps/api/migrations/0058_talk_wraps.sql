SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- Talk wraps (docs/specs/backend-api/v1.md, rule 244, from change `talk-wraps`; crypto objects rule 389): a talk secret of the account's, sealed by
-- a full device to a web entry's recipient key, kept as the bytes that came (an envelope of at most 1024 bytes the backend can't open) for that web
-- device alone to read. One for each device, count of rotations and number; a wrap put again replaces it. At most 1024 for a device, which the route
-- holds. A head that no longer lists the device deletes its rows, as does its retire, and a full device deletes them when the person takes the
-- browser's chats back. A wrap of an earlier rotation stays while the device does. The table is new and empty, so its key needs no concurrent build,
-- and the key serves the reads, by user and device. It goes with the user, listed in the purge.
--
-- Going back to the backend before this one is safe and needs no migration: it has no talk-wrap route, reads nothing of the table, and a head it
-- stores leaves rows that no route serves.
CREATE TABLE api.talk_wraps (
  user_id TEXT NOT NULL REFERENCES api.users (id),
  device BYTEA NOT NULL CHECK (octet_length(device) = 16),
  rotations BIGINT NOT NULL CHECK (rotations BETWEEN 0 AND 4294967295),
  n BIGINT NOT NULL CHECK (n BETWEEN 1 AND 4294967295),
  envelope BYTEA NOT NULL CHECK (octet_length(envelope) BETWEEN 1 AND 1024),
  at BIGINT NOT NULL CHECK (at >= 0),
  PRIMARY KEY (user_id, device, rotations, n)
);
