SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- When the person last verified a phone number through Firebase's phone step, in milliseconds since 1970: for the demo only, until a sign-in of
-- our own proves a number. The number itself is never stored.
ALTER TABLE api.users ADD COLUMN phone_verified BIGINT CHECK (phone_verified >= 0);
