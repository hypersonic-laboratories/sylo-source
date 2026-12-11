SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- A person's computer appends the entries of its own releases to the Unlock Log as `host` (docs/specs/backend-api/v1.md, rule 165), counted in
-- the service callers' cap.
ALTER TABLE api.unlock_log DROP CONSTRAINT unlock_log_writer_check;
ALTER TABLE api.unlock_log ADD CONSTRAINT unlock_log_writer_check CHECK (writer IN ('backend', 'service', 'app', 'host'));

-- A package's manifest (rule 162) is a blob of its own that is no envelope: stored, it has no header and no key id, and its bytes are served
-- from their start. Every other stored blob keeps its header, its key id and where its payload starts, and a tombstone keeps none of them.
ALTER TABLE api.blobs DROP CONSTRAINT blobs_check;
ALTER TABLE api.blobs DROP CONSTRAINT blobs_payload_start_check;
ALTER TABLE api.blobs
  ADD CONSTRAINT blobs_check CHECK (
    (object IS NULL) = (deleted_by IS NOT NULL)
    AND (header IS NULL) = (kid IS NULL)
    AND (header IS NOT NULL OR deleted_by IS NOT NULL OR id ~ '^pkg-[A-Za-z0-9_-]{22}-m$')
    AND (deleted_by IS NOT NULL OR (header IS NULL) = (payload_start = 0))
  ),
  ADD CONSTRAINT blobs_payload_start_check CHECK (payload_start >= 0);
