SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- A package's file list (docs/specs/backend-api/v1.md, rule 162) is a blob of its own that is no envelope, as its manifest is: stored, it has
-- no header and no key id, and its bytes are served from their start. A package's files are envelopes, stored as any blob is.
ALTER TABLE api.blobs DROP CONSTRAINT blobs_check;
ALTER TABLE api.blobs
  ADD CONSTRAINT blobs_check CHECK (
    (object IS NULL) = (deleted_by IS NOT NULL)
    AND (header IS NULL) = (kid IS NULL)
    AND (header IS NOT NULL OR deleted_by IS NOT NULL OR id ~ '^pkg-[A-Za-z0-9_-]{22}-[mf]$')
    AND (deleted_by IS NOT NULL OR (header IS NULL) = (payload_start = 0))
  );
