SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- The id of the signed head an approval carried (docs/specs/backend-api/v1.md, rule 136): the head that adds the device, checked in place of a
-- second presence signature. A head approves one pairing, once: no two pairings that are not declined hold the same one, which this index
-- keeps true when two approvals arrive together.
ALTER TABLE api.pairings ADD COLUMN head_id BYTEA CHECK (octet_length(head_id) = 32);
CREATE UNIQUE INDEX pairings_head ON api.pairings (head_id) WHERE head_id IS NOT NULL AND state <> 'declined';
