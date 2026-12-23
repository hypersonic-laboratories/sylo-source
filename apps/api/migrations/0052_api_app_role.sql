SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- The backend's own role, for a deployment that serves as one login and migrates as another (`DATABASE_MIGRATOR_URL`, docs/ops/railway.md): rows only,
-- never the schema. No login until an operator gives it a password, so nothing changes for a deployment that serves as its database's owner. NOBYPASSRLS
-- and the rest are what a new role has, written out. The race handling is `counts_app`'s migration's: a role is shared by every database on the server.
DO $$
DECLARE
  tries integer := 0;
BEGIN
  LOOP
    BEGIN
      CREATE ROLE api_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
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
      -- The backend's client gives up on a query after 30 s (src/db/pool.ts), and so does the server then. No limit on an idle transaction: an upload
      -- holds one open while the bucket takes the bytes (src/v1/blobs.ts), and the server ending it would break the connection under the request.
      ALTER ROLE api_app SET statement_timeout = '30s';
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
GRANT USAGE ON SCHEMA api TO api_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA api TO api_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA api TO api_app;
-- What later migrations make, for as long as the same login runs them.
ALTER DEFAULT PRIVILEGES IN SCHEMA api GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO api_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA api GRANT USAGE, SELECT ON SEQUENCES TO api_app;
-- Health reads which migrations ran; only the migrator writes it.
REVOKE INSERT, UPDATE, DELETE ON api.schema_migrations FROM api_app;
