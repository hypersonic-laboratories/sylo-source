SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- The totals endpoint's role (docs/ops/counts-dashboard.md): no login until an operator gives it a password, read-only, and SELECT on `api.daily_totals`
-- alone. It is not `counts_reader`: that role also reads `api.account_months_shown`, which the keyed endpoint must never reach. The race handling is the
-- one `counts_reader`'s migration uses, for the same reason (a role is shared by every database on the server).
DO $$
DECLARE
  tries integer := 0;
BEGIN
  LOOP
    BEGIN
      CREATE ROLE counts_app NOLOGIN;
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
      ALTER ROLE counts_app SET default_transaction_read_only = on;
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
GRANT USAGE ON SCHEMA api TO counts_app;
GRANT SELECT ON api.daily_totals TO counts_app;
