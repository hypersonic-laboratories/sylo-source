SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- An ask an approval answered (docs/specs/backend-api/v1.md, rules 154 and 155). The row stays, so the limits count it for the day it is kept, and
-- the notice read leaves it out. The table is small and the column is new, so rows already there are asks nothing has answered.
ALTER TABLE api.join_notices ADD COLUMN answered BIGINT CHECK (answered >= 0);
