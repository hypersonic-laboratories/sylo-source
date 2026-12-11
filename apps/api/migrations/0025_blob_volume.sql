SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- Which volume holds a blob's object (the Drive spec, section 2.2: volumes are the places bytes live, behind one interface). A blob's bytes live on
-- exactly one volume, and everything that reads one asks the store that routes by this column. Every blob so far is in the backend's own bucket,
-- the volume `cloud`, which the default says for the rows already here, so nothing is rewritten. The column is an id, never a name or an address.
ALTER TABLE api.blobs ADD COLUMN volume TEXT NOT NULL DEFAULT 'cloud' CHECK (volume ~ '^[A-Za-z0-9_-]{1,64}$');
