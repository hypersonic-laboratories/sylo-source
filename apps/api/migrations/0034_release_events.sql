SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- Release events (docs/ops/counts-dashboard.md, "The release timeline"): what the release pipeline did, pushed by one job, kept 30 days. They are ops
-- records, not counts of people, so they live in a schema of their own that the app's role never reaches, and the role below reaches nothing else.
CREATE SCHEMA IF NOT EXISTS ops;

CREATE TABLE IF NOT EXISTS ops.release_events (
  id         text PRIMARY KEY,
  env        text NOT NULL,
  kind       text NOT NULL,
  state      text NOT NULL,
  started_at timestamptz NOT NULL,
  ended_at   timestamptz,
  body       jsonb NOT NULL CHECK (pg_column_size(body) <= 4096),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS release_events_started_at ON ops.release_events (started_at DESC);

-- One row per pusher: when it last pushed and which of its collectors worked, which is what "as of" and "stale" read.
CREATE TABLE IF NOT EXISTS ops.release_feed (
  source     text PRIMARY KEY,
  pushed_at  timestamptz NOT NULL,
  collectors jsonb NOT NULL CHECK (pg_column_size(collectors) <= 2048)
);

-- The dash gate's role for them: no login until an operator gives it a password, `USAGE` on `ops` and the two tables above and nothing in `api`. The gate's
-- read pool sets its sessions read-only itself; this role must write because the push listener uses it too. The race handling is `counts_app`'s migration's.
DO $$
DECLARE
  tries integer := 0;
BEGIN
  LOOP
    BEGIN
      CREATE ROLE releases_app NOLOGIN;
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
      ALTER ROLE releases_app SET statement_timeout = '5s';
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
GRANT USAGE ON SCHEMA ops TO releases_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ops.release_events, ops.release_feed TO releases_app;
