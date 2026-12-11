SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- Where an account's documents and pictures are held (docs/specs/backend-api/v1.md, rule 176): true once the edge told the backend they are `core` blobs here,
-- which takes their 256 MiB out of the reserve the quota keeps for what only the person's object holds. A content-free flag the edge sets, and only in a
-- deployment that is not production; every row there was is false, so production behaves as it did.
ALTER TABLE api.users ADD COLUMN docs_in_blobs BOOLEAN NOT NULL DEFAULT false;
