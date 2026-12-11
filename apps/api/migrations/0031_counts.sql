SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- Anonymous product counts (docs/architecture/counts.md). `active_days` says which accounts used the service on which UTC day, one row each, written when a
-- session is renewed and forgotten after 35 days by the hourly sweep: content-free metadata that only the nightly rollup reads, never a route.
CREATE TABLE api.active_days (
  user_id TEXT NOT NULL REFERENCES api.users (id) ON DELETE CASCADE,
  day DATE NOT NULL,
  PRIMARY KEY (user_id, day)
);

-- The sweep deletes by day and the rollup reads a day's rows. The table is new and empty, so the index needs no concurrent build.
CREATE INDEX active_days_day ON api.active_days (day);

-- What the dashboard reads, and the only table it can: a number per day, metric and dimension. It holds no id, and a dimension cell of fewer than 20
-- accounts or events is folded into `other` before it is written (`apps/api/src/counts/floor.ts`).
CREATE TABLE api.daily_totals (
  day DATE NOT NULL,
  metric TEXT NOT NULL CHECK (metric ~ '^[a-z0-9_]{1,48}$'),
  dimension TEXT NOT NULL DEFAULT '' CHECK (dimension ~ '^[A-Za-z0-9_:<>+./*-]{0,96}$'),
  value BIGINT NOT NULL CHECK (value >= 0),
  PRIMARY KEY (day, metric, dimension)
);

-- The dashboard's role: no login until an operator gives it a password (docs/ops/counts-dashboard.md), read-only, and SELECT on `api.daily_totals` alone.
-- A role is shared by every database on the server, so two migrations racing to make it (as the tests' databases do) see the other's role or its
-- half-written catalog row: each goes on when the role exists and tries again when the catalog was being changed.
DO $$
DECLARE
  tries integer := 0;
BEGIN
  LOOP
    BEGIN
      CREATE ROLE counts_reader NOLOGIN;
      EXIT;
    EXCEPTION
      WHEN duplicate_object OR unique_violation THEN
        EXIT;
      WHEN internal_error THEN
        tries := tries + 1;
        IF tries > 50 THEN
          RAISE;
        END IF;
        PERFORM pg_sleep(0.05);
    END;
  END LOOP;
  tries := 0;
  LOOP
    BEGIN
      ALTER ROLE counts_reader SET default_transaction_read_only = on;
      EXIT;
    EXCEPTION
      WHEN internal_error THEN
        tries := tries + 1;
        IF tries > 50 THEN
          RAISE;
        END IF;
        PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END
$$;
GRANT USAGE ON SCHEMA api TO counts_reader;
GRANT SELECT ON api.daily_totals TO counts_reader;
