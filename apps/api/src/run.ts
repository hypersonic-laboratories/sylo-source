import pg from "pg";
import * as z from "zod";
import { endUnlistedAtStart } from "./auth/allowlist.ts";
import { cloudflareSender, type EmailSender } from "./auth/email.ts";
import { firebaseVerifier } from "./auth/firebase.ts";
import { codeDelivery } from "./auth/printed-codes.ts";
import { createBackend, startSweeps } from "./backend.ts";
import { type BlobStore, bucketStore, diskStore } from "./blob-store.ts";
import {
  type Config,
  ConfigError,
  checkEdition,
  type DatabaseConfig,
  loadProcessConfig,
  loadProcessMigratorDatabaseConfig,
  refusedKeyVariables,
} from "./config.ts";
import { loadCore } from "./core-wasm.ts";
import { API_SCHEMA, MigrateError, migrate, readMigrations } from "./db/migrate.ts";
import { clientConfig, createPool } from "./db/pool.ts";
import { isFolder } from "./disk-volume.ts";
import type { Edition } from "./edition.ts";
import { ErrorReports } from "./error-reports.ts";
import { errFields } from "./errors.ts";
import { createHealthCheck } from "./health.ts";
import { createLogger, type LogFields, type Logger } from "./log.ts";
import { apnsSender } from "./push/apns.ts";
import { fcmSender } from "./push/fcm.ts";
import { readRelease } from "./release.ts";
import { bucket } from "./s3.ts";
import { boundPort, listen } from "./server.ts";
import { createShutdown } from "./shutdown.ts";
import { emailNotice } from "./v1/feedback.ts";

// The process an entry starts with its edition: `node dist/<entry>.js` serves, and `node dist/<entry>.js migrate` applies the migrations and exits
// (the deploy's pre-deploy step). Serving never migrates, so a deploy's replicas never race each other's DDL.

const MIGRATIONS_DIR = new URL("../migrations/", import.meta.url);
const RELEASE_FILE = new URL("./RELEASE", import.meta.url);
// Under the host's wait between SIGTERM and SIGKILL (the service's draining time), with room to close the pool.
const SHUTDOWN_GRACE_MS = 10_000;
// A fatal error's event gets the flush's 2 s to leave, and no more.
const FATAL_EXIT_MS = 3_000;

/** What `load` reads of the environment, or undefined once a refusal of it is logged. */
function readable<T>(load: () => T, log: Logger): T | undefined {
  try {
    return load();
  } catch (error) {
    if (error instanceof ConfigError) {
      log.event("config.invalid", { variables: error.variables.join(","), details: error.message });
      return undefined;
    }
    throw error;
  }
}

function readConfig<Settings extends object>(edition: Edition<Settings>, log: Logger): (Config & Settings) | undefined {
  return readable(() => {
    const config = loadProcessConfig(edition.variables);
    checkEdition(config, edition);
    return config;
  }, log);
}

async function runMigrations(database: DatabaseConfig, log: Logger, reports: ErrorReports): Promise<number> {
  const client = new pg.Client(clientConfig(database));
  client.on("error", (error) => log.event("db.pool_error", errFields(error)));
  try {
    await client.connect();
    await migrate(client, { schema: API_SCHEMA, migrations: await readMigrations(MIGRATIONS_DIR), log });
    return 0;
  } catch (error) {
    // Our own message names the file, and the cause's SQLSTATE says what the database refused; neither carries data.
    const detail = error instanceof MigrateError ? { detail: error.message, cause_code: errFields(error.cause).err_code } : {};
    log.event("migrate.failed", { ...errFields(error), ...detail });
    reports.report(error, "migrate");
    await reports.flush();
    return 1;
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** The one store blobs go to: a folder, the bucket, or none, when the blob routes answer 503. */
function blobStoreOf(config: Pick<Config, "blobs" | "blobDir">): BlobStore | undefined {
  if (config.blobDir !== undefined) {
    return diskStore(config.blobDir);
  }
  return config.blobs === undefined ? undefined : bucketStore(bucket(config.blobs));
}

/** A blob folder that is not there, refused at start: a mistyped path, or a volume not mounted, would otherwise fail every upload while serving. */
async function blobFolderMissing(config: Pick<Config, "blobDir">, log: Logger): Promise<boolean> {
  if (config.blobDir === undefined || (await isFolder(config.blobDir))) {
    return false;
  }
  log.event("config.invalid", { variables: "BLOB_DIR", details: "not a folder this process can reach" });
  return true;
}

async function serve<Settings extends object>(
  edition: Edition<Settings>,
  config: Config & Settings,
  log: Logger,
  reports: ErrorReports,
  release: string | undefined,
): Promise<void> {
  const migrations = await readMigrations(MIGRATIONS_DIR);
  const core = await loadCore(config);
  const refused = refusedKeyVariables(config, (key) => core.checkPublicKey(key));
  if (refused.length > 0) {
    log.event("config.invalid", { variables: refused.join(","), details: "an Ed25519 public key the crypto core refuses" });
    process.exitCode = 1;
    return;
  }
  if (await blobFolderMissing(config, log)) {
    process.exitCode = 1;
    return;
  }
  const pool = createPool(config.database, log);
  let draining = false;
  const health = createHealthCheck({ pool, schema: API_SCHEMA, expectedVersion: migrations.length, isDraining: () => draining, log });
  const email = config.email === undefined ? undefined : cloudflareSender(config.email, log);
  // Standard error, outside the structured log on standard output: a standalone server with no sender prints its sign-in codes there.
  const codes = codeDelivery(config, email, (line) => process.stderr.write(line));
  const now = (): number => Date.now();
  const blobs = blobStoreOf(config);
  const phone = config.firebaseProjectId === undefined ? undefined : firebaseVerifier(config.firebaseProjectId, log);
  const push = {
    ...(config.apns === undefined ? {} : { apns: apnsSender(config.apns, log) }),
    ...(config.fcm === undefined ? {} : { fcm: fcmSender(config.fcm, log) }),
  };
  const notice = email === undefined || config.feedbackEmailTo === undefined ? undefined : emailNotice(email, config.feedbackEmailTo, log, config.reviewPage);
  const alert = (error: Error): void => void reports.report(error, "alert");
  const backend = createBackend({
    config,
    settings: config,
    pool,
    core,
    email,
    codes,
    phone,
    blobs,
    push,
    feedback: { notice },
    edition,
    health,
    now,
    log,
    report: (error) => reports.report(error, "request"),
    alert,
  });
  // Before the port is open, so no request meets a session of a person the list no longer holds; a database that fails it stops the start.
  await endUnlistedAtStart(pool, config.standalone, now(), log);
  const server = await listen(backend.listener, { port: config.port, host: config.host, log });
  // The reminders (rule 213) go with the hourly jobs, after the edition's own; the queued notices (rules 211 and 212) and the asking to close groups
  // (rule 242) each minute.
  const stopSweeps = startSweeps(
    pool,
    now,
    log,
    backend.purge,
    [...edition.hourly({ pool, now, log, fetch, alert }, config), backend.nudges],
    [backend.notices, backend.closes],
  );
  log.event("server.listening", {
    port: boundPort(server),
    deployment: config.deployment,
    environment: config.environment,
    ...startFields(config, email),
    edition: edition.name,
    migrations: migrations.length,
    release: release ?? "none",
    reporting: reports.state,
    email: email === undefined ? "off" : "on",
    feedback_email: notice === undefined ? "off" : "on",
    blobs: blobs === undefined ? "off" : "on",
    apns: push.apns === undefined ? "off" : "on",
    fcm: push.fcm === undefined ? "off" : "on",
    deletion_wait_ms: config.deletionWaitMs,
    edge_wipe: config.edgeOrigin === undefined ? "off" : "on",
    ...edition.startup(config),
  });
  const shutdown = createShutdown({
    server,
    pool,
    graceMs: SHUTDOWN_GRACE_MS,
    log,
    onDraining: () => {
      draining = true;
      stopSweeps();
      push.apns?.close();
      push.fcm?.close();
    },
  });
  const onSignal = (): void => {
    // A last resort if draining hangs; unref'd, so it never holds a clean exit back.
    setTimeout(() => process.exit(1), SHUTDOWN_GRACE_MS + 5_000).unref();
    shutdown()
      .then(() => reports.flush())
      .catch((error: unknown) => {
        log.event("process.fatal", errFields(error));
        process.exitCode = 1;
      });
  };
  process.once("SIGTERM", onSignal);
  process.once("SIGINT", onSignal);
}

/**
 * The start line's word on what the limits count a requester by (`source`: the connection's own address, or the header a front door writes), so an
 * operator behind a front door sees at once that it names none; and on a standalone server how many addresses may sign in (a count, never an address)
 * and whether codes are emailed or printed.
 */
function startFields(config: Config, email: EmailSender | undefined): LogFields {
  const source = config.clientAddressHeader === undefined ? "connection" : "header";
  return config.standalone === undefined
    ? { source }
    : { source, allowed: config.standalone.allowedEmails.size, codes: email === undefined ? "printed" : "email" };
}

/** Runs the backend's process with the edition its entry wires in, from reading the variables to serving or migrating; the exit code says how it went. */
export async function run<Settings extends object>(processEdition: Edition<Settings>): Promise<void> {
  z.config({ jitless: true });
  const processLog = createLogger((line) => process.stdout.write(line));
  let processReports: ErrorReports | undefined;
  // Unhandled rejections arrive here too (Node's default is to throw them). Node would print the raw error; we log its class and code only,
  // and send its content-free event before exiting.
  process.on("uncaughtException", (error) => {
    processLog.event("process.fatal", errFields(error));
    setTimeout(() => process.exit(1), FATAL_EXIT_MS).unref();
    processReports?.report(error, "process");
    (processReports?.flush() ?? Promise.resolve(true)).then(
      () => process.exit(1),
      () => process.exit(1),
    );
  });

  const processConfig = readConfig(processEdition, processLog);
  if (processConfig === undefined) {
    process.exitCode = 1;
  } else {
    const release = readRelease(RELEASE_FILE);
    processReports = new ErrorReports({
      dsn: processConfig.glitchtipDsn,
      glitchtipHost: processConfig.glitchtipHost,
      release,
      environment: processConfig.deployment,
    });
    if (process.argv[2] === "migrate") {
      const database = readable(loadProcessMigratorDatabaseConfig, processLog);
      process.exitCode = database === undefined ? 1 : await runMigrations(database, processLog, processReports);
    } else {
      await serve(processEdition, processConfig, processLog, processReports, release);
    }
  }
}
