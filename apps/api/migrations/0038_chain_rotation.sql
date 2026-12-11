SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- What the backend keeps with a user's chain for a root key rotation (docs/specs/backend-api/v1.md, rules 199 and 201), both by its own clock
-- and both content-free. `chain_rotated` is when it stored the newest rotation head: an epoch older than a scope's rotation epoch takes a write
-- only within 2 minutes of it. `chain_held` is when the hold ends: until then `post_bundle_head` stores only heads that carry an authority. No
-- caller sets or clears either.
ALTER TABLE api.users
  ADD COLUMN chain_rotated BIGINT CHECK (chain_rotated >= 0),
  ADD COLUMN chain_held BIGINT CHECK (chain_held >= 0);
