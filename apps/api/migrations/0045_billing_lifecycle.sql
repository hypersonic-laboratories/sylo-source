SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- When the hourly reconcile last tried to sync the account from Stripe, whether or not it could (docs/specs/backend-api/v1.md, rule 177): the
-- reconcile takes the accounts whose last sync and last try are both old, so one whose sync keeps failing goes to the back. Null until it first tries.
ALTER TABLE api.billing_accounts ADD COLUMN reconciled_at BIGINT CHECK (reconciled_at >= 0);

-- Stopping a deleting account's renewal (rules 118 and 177): when the edition did it (null until then, and for good where it has no way to), how many
-- tries failed, and the earliest the next may run. They go with the deletion's row, so a cancel or the purge ends the tries with it.
ALTER TABLE api.deletions
  ADD COLUMN renewal_ended BIGINT CHECK (renewal_ended >= 0),
  ADD COLUMN renewal_tries INTEGER NOT NULL DEFAULT 0 CHECK (renewal_tries >= 0),
  ADD COLUMN renewal_next BIGINT CHECK (renewal_next >= 0);
