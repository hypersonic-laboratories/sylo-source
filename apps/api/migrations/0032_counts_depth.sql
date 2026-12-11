SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- Anonymous rows per monthly pseudonym (docs/architecture/counts.md). An account's own Durable Object makes a random 128-bit id, never derived from anything, and
-- replaces it on the first of each UTC month; the edge writes one row of a day under it and the nightly pull adds the day to its month here. The table has no user
-- column and no foreign key, and nothing in the backend can say which account a pseudonym was: a row lives at most one calendar month and no two months join.
CREATE TABLE api.account_months (
  month DATE NOT NULL CHECK (month = date_trunc('month', month)::date),
  pseudonym TEXT NOT NULL CHECK (pseudonym ~ '^[0-9a-f]{32}$'),
  active_days INTEGER NOT NULL CHECK (active_days >= 0),
  messages BIGINT NOT NULL CHECK (messages >= 0),
  tasks_started BIGINT NOT NULL CHECK (tasks_started >= 0),
  tasks_ended BIGINT NOT NULL CHECK (tasks_ended >= 0),
  spend_cents BIGINT NOT NULL CHECK (spend_cents >= 0),
  -- Each day's distinct connectors, added up over the month.
  connectors BIGINT NOT NULL CHECK (connectors >= 0),
  PRIMARY KEY (month, pseudonym)
);

-- What the dashboard reads, and the only way to these rows: a month with fewer than 20 pseudonyms returns nothing (the floor, `COUNT_FLOOR` in
-- `apps/api/src/counts/floor.ts`), and the pseudonym is cut to its first 8 hex characters. The view runs with its owner's rights; the role has no right on the table.
CREATE VIEW api.account_months_shown AS
SELECT month, left(pseudonym, 8) AS pseudonym, active_days, messages, tasks_started, tasks_ended, spend_cents, connectors
FROM api.account_months
WHERE month IN (SELECT month FROM api.account_months GROUP BY month HAVING count(*) >= 20);

GRANT SELECT ON api.account_months_shown TO counts_reader;
