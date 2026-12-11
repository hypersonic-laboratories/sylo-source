SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- The version of a device's crypto core, as it last registered (docs/specs/backend-api/v1.md, rule 24): a whole number the core states, the same for every
-- device of one build, so another device of the account can see whether all of them can follow a head an older core refuses. A device that predates it never
-- says one, and its row keeps none.
ALTER TABLE api.devices ADD COLUMN core INTEGER CHECK (core BETWEEN 1 AND 65535);
