SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- The plan a person is on (docs/specs/backend-api/v1.md, rule 174): content-free, and Free until a maintainer sets another (apps/api/README.md).
-- No route writes it. It says what the person's Sylo may spend and what their records and blobs may hold (rule 79).
ALTER TABLE api.users ADD COLUMN plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'plus', 'pro', 'max'));
