SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- A Sylo brought back from a computer (docs/specs/backend-api/v1.md, rules 166, 172 and 173). When a host request deletes a record or a blob
-- of the Sylo's scopes after a move in, the row keeps what it deleted, for good: the version (records), the envelope's first bytes (its header
-- and as much payload as fills 4096 bytes), its length, and the SHA-256 of its payload. These are the moved marks a put-back is checked against,
-- so the same content may come back at its own version and no other content ever takes it. A box piece (`pkb-`) is a package blob with no
-- header, as a manifest and a file list are.
ALTER TABLE api.records
  ADD COLUMN moved_version BIGINT CHECK (moved_version >= 1),
  ADD COLUMN moved_head BYTEA CHECK (octet_length(moved_head) BETWEEN 1 AND 4096),
  ADD COLUMN moved_length BIGINT CHECK (moved_length >= 1),
  ADD COLUMN moved_payload BYTEA CHECK (octet_length(moved_payload) = 32),
  ADD CONSTRAINT records_moved_check CHECK (
    (moved_version IS NULL) = (moved_head IS NULL)
    AND (moved_head IS NULL) = (moved_length IS NULL)
    AND (moved_length IS NULL) = (moved_payload IS NULL)
    AND (moved_version IS NULL OR envelope IS NULL)
  );

ALTER TABLE api.blobs
  ADD COLUMN moved_head BYTEA CHECK (octet_length(moved_head) BETWEEN 1 AND 4096),
  ADD COLUMN moved_length BIGINT CHECK (moved_length >= 1),
  ADD COLUMN moved_payload BYTEA CHECK (octet_length(moved_payload) = 32),
  ADD CONSTRAINT blobs_moved_check CHECK (
    (moved_head IS NULL) = (moved_length IS NULL)
    AND (moved_length IS NULL) = (moved_payload IS NULL)
    AND (moved_head IS NULL OR object IS NULL)
  );

ALTER TABLE api.blobs DROP CONSTRAINT blobs_check;
ALTER TABLE api.blobs
  ADD CONSTRAINT blobs_check CHECK (
    (object IS NULL) = (deleted_by IS NOT NULL)
    AND (header IS NULL) = (kid IS NULL)
    AND (header IS NOT NULL OR deleted_by IS NOT NULL OR id ~ '^pkg-[A-Za-z0-9_-]{22}-[mf]$' OR id ~ '^pkb-[A-Za-z0-9_-]{22}-(0|[1-9][0-9]{0,3})$')
    AND (deleted_by IS NOT NULL OR (header IS NULL) = (payload_start = 0))
  );
