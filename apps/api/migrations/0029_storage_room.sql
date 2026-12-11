SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- The bytes a person's storage may hold past their plan (docs/specs/backend-api/v1.md, rule 176): content-free numbers the edge sets from the person's
-- Sparks balance, and a smaller limit a test sets outside production. Both default to none, which is every row there was. The check keeps a wrong
-- edge from raising the room without bound: at most 1 TB past the plan.
ALTER TABLE api.users ADD COLUMN storage_extra BIGINT NOT NULL DEFAULT 0 CHECK (storage_extra BETWEEN 0 AND 1000000000000);
ALTER TABLE api.users ADD COLUMN storage_test_limit BIGINT NULL CHECK (storage_test_limit IS NULL OR storage_test_limit >= 1000000);
