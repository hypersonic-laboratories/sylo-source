SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- The billing routes' hourly limits (docs/specs/backend-api/v1.md, rules 177 and 222), counted here so every instance shares them: `n` asks of one
-- kind in one clock hour (`hour` is the time in milliseconds over 3,600,000, rounded down), by a person or, for code checks across people, at one
-- creator code in the form the backend checks codes in. Content-free: no address, nor anything made from one, and no text but a code's. The core's
-- sweep forgets an hour once the next one has passed, and the purge a person's rows.
CREATE TABLE api.billing_counts (
  kind TEXT NOT NULL CHECK (kind ~ '^[a-z_]{1,32}$'),
  user_id TEXT REFERENCES api.users (id),
  code TEXT CHECK (code ~ '^[A-Z0-9]{3,20}$'),
  hour BIGINT NOT NULL CHECK (hour >= 0),
  n INTEGER NOT NULL CHECK (n >= 1),
  CHECK (num_nonnulls(user_id, code) = 1),
  UNIQUE NULLS NOT DISTINCT (kind, user_id, code, hour)
);
