// The image's entry, run as root: checks the person's variables, prepares the volume, makes the first start's secrets and keeps the server's identity
// key (a new one only for a volume and a database no server used), then starts Postgres (unless DATABASE_URL names the person's own), runs the
// migrations, and starts the backend, the edge on workerd and the front door, each as its own user under the supervisor, and prints what is known about
// the server, its fingerprint among it. It exits 2 for something the person must change, 1 otherwise.
import { randomBytes } from "node:crypto";
import { existsSync, linkSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { caddyfile } from "./caddyfile.ts";
import { folder, isEmptyFile, Refusal, secureOwned, writeOwned } from "./files.ts";
import { IMAGE, ROOT, RUN, RUNTIME, USERS, VOLUME } from "./layout.ts";
import { ModelWords } from "./model-words.ts";
import { readAnswer } from "./own-database.ts";
import { clusterFolder, clusterState, HBA, makeRoleStatements, newPasswordStatement, otherMajorRefusal } from "./postgres.ts";
import {
  backendService,
  CADDYFILE,
  EDGE_CONFIG,
  edgeService,
  edgeVariableNames,
  frontService,
  initdbSpec,
  keyToolSpec,
  migrateSpec,
  postgresService,
  STOP_BUDGET_MS,
  serverDatabaseSpec,
  serverKeyToolSpec,
  singleUserSpec,
} from "./processes.ts";
import {
  databaseFile,
  ensureKeys,
  ensureServerKey,
  ensureUnlistedKey,
  KEY_FILES,
  type KeyDatabase,
  type KeyPair,
  keepFile,
  type SecretsIo,
  type ServerKeyPublic,
} from "./secrets.ts";
import { spawnProcess } from "./spawn.ts";
import { StartError, Supervisor } from "./supervisor.ts";
import { BACKEND_BINDING, banner, readSettings, type Settings } from "./variables.ts";
import { type BundleDescription, edgeConfig } from "./workerd-config.ts";

function log(event: string, fields: Readonly<Record<string, string | number>> = {}): void {
  process.stdout.write(`${JSON.stringify({ event, ...fields })}\n`);
}

function readIfThere(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** The volume's folders, each its one reader's, and the runtime folders, made new. Only the top of each is fixed: its contents keep their owners. */
function prepareFolders(): void {
  folder(VOLUME.postgres, USERS.postgres, 0o700);
  folder(VOLUME.objects, USERS.edge, 0o700);
  folder(VOLUME.blobs, USERS.backend, 0o700);
  takesHardLinks(VOLUME.blobs);
  folder(VOLUME.caddy, USERS.front, 0o700);
  // Each key file is its reader's; the folder lets them reach their own and list nothing.
  folder(VOLUME.keys, ROOT, 0o711);
  rmSync(RUN, { recursive: true, force: true });
  folder(RUN, ROOT, 0o755);
  folder(RUNTIME.postgresSocket, USERS.postgres, 0o755);
  folder(RUNTIME.edge, USERS.edge, 0o700);
  folder(RUNTIME.front, USERS.front, 0o700);
}

/**
 * The backend's disk store links each blob into place once its bytes are checked, so the volume's file system must take hard links; one that
 * doesn't (some network shares) would fail every upload, so the start says so first.
 */
function takesHardLinks(path: string): void {
  const probe = `${path}/.link-probe`;
  rmSync(probe, { force: true });
  rmSync(`${probe}-linked`, { force: true });
  try {
    writeFileSync(probe, "");
    linkSync(probe, `${probe}-linked`);
  } catch (error) {
    throw new Refusal(`The volume's file system at ${path} takes no hard links, which the server's blob store needs: use a local disk or a Docker volume.`, {
      cause: error,
    });
  } finally {
    rmSync(probe, { force: true });
    rmSync(`${probe}-linked`, { force: true });
  }
}

function isKeyPair(value: unknown): value is KeyPair {
  return typeof value === "object" && value !== null && "private" in value && typeof value.private === "string" && "public" in value;
}

function isServerKeyPublic(value: unknown): value is ServerKeyPublic {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { identity, server, fingerprint } = value as Record<string, unknown>;
  return typeof identity === "string" && typeof server === "string" && typeof fingerprint === "string";
}

/** What the server-key tool printed, as the start reads it: `public`'s parts, and with `new` the seed beside them. */
async function serverKeyRun(
  supervisor: Supervisor,
  mode: "new" | "public",
  seed?: string,
): Promise<{ readonly private?: unknown; readonly public: ServerKeyPublic }> {
  const printed: unknown = JSON.parse(await supervisor.run(serverKeyToolSpec(mode, seed)));
  const known = typeof printed === "object" && printed !== null ? (printed as Record<string, unknown>) : {};
  if (!isServerKeyPublic(known.public)) {
    throw new StartError(`server-key ${mode} printed something else than a server key`);
  }
  return { private: known.private, public: known.public };
}

function secretsIo(supervisor: Supervisor): SecretsIo {
  return {
    exists: existsSync,
    isEmpty: isEmptyFile,
    write: writeOwned,
    secure: secureOwned,
    keyTool: async (tool, name) => {
      const pair: unknown = JSON.parse(await supervisor.run(keyToolSpec(tool, name)));
      if (!isKeyPair(pair)) {
        throw new StartError(`${tool} printed something else than a key pair`);
      }
      return pair;
    },
    randomHex: (bytes) => randomBytes(bytes).toString("hex"),
    read: (path) => readFileSync(path, "utf8"),
    newServerKey: async () => {
      const made = await serverKeyRun(supervisor, "new");
      if (typeof made.private !== "string") {
        throw new StartError("server-key new printed no key");
      }
      return { private: made.private, public: made.public };
    },
    serverKeyPublic: async (seed) => (await serverKeyRun(supervisor, "public", seed)).public,
    // A file system's own folder aside: a new disk mounted at /data/blobs, as the README offers, comes with one.
    holdsAnything: (path) => readdirSync(path).some((name) => name !== "lost+found"),
  };
}

async function preparePostgres(supervisor: Supervisor, io: SecretsIo): Promise<string> {
  const entries = readdirSync(VOLUME.postgres).map((name) => ({ name, pgVersion: readIfThere(`${VOLUME.postgres}/${name}/PG_VERSION`) }));
  const state = clusterState(entries);
  if (state.kind === "other") {
    throw new Refusal(otherMajorRefusal(state.majors));
  }
  const cluster = clusterFolder();
  if (state.kind === "fresh") {
    // Made aside and moved in whole, so a start cut short leaves nothing that reads as a cluster.
    const making = `${cluster}.init`;
    rmSync(making, { recursive: true, force: true });
    folder(making, USERS.postgres, 0o700);
    await supervisor.run(initdbSpec(making));
    writeOwned(`${making}/pg_hba.conf`, HBA, USERS.postgres);
    const password = randomBytes(32).toString("hex");
    await supervisor.run(singleUserSpec(making, makeRoleStatements(password)));
    renameSync(making, cluster);
    writeOwned(KEY_FILES.database, databaseFile(password), USERS.backend);
    log("postgres.made", { major: Number(cluster.split("/").at(-1)) });
  } else if (existsSync(KEY_FILES.database)) {
    keepFile(io, KEY_FILES.database, USERS.backend);
  } else {
    const password = randomBytes(32).toString("hex");
    await supervisor.run(singleUserSpec(cluster, newPasswordStatement(password)));
    writeOwned(KEY_FILES.database, databaseFile(password), USERS.backend);
    log("postgres.password_made");
  }
  writeOwned(`${cluster}/pg_hba.conf`, HBA, USERS.postgres);
  return cluster;
}

/** The edge's configuration, in a folder of links to the bundle's files, as workerd reads each module beside it. */
function writeEdgeConfig(settings: Settings, bundle: BundleDescription): void {
  for (const file of readdirSync(IMAGE.edgeBundle)) {
    symlinkSync(`${IMAGE.edgeBundle}/${file}`, `${RUNTIME.edge}/${file}`);
  }
  const config = edgeConfig({ bundle, environment: edgeVariableNames(settings), backendBinding: BACKEND_BINDING, outbound: settings.runsAs.outbound });
  writeOwned(EDGE_CONFIG, config, USERS.edge);
}

async function serve(settings: Settings, supervisor: Supervisor): Promise<number> {
  prepareFolders();
  const bundle = JSON.parse(readFileSync(`${IMAGE.edgeBundle}/bundle.json`, "utf8")) as BundleDescription;
  const io = secretsIo(supervisor);
  log("keys", { state: await ensureKeys(io) });
  if (settings.runsAs.allowlist) {
    log("unlisted_key", { state: ensureUnlistedKey(io) });
  }
  // The person's own database is asked as the backend's user, before the backend's configuration (which names the key's id) can exist.
  const database: KeyDatabase =
    settings.database.kind === "own" ? { kind: "own", ask: async () => readAnswer(await supervisor.run(serverDatabaseSpec(settings))) } : { kind: "inside" };
  const identity = settings.runsAs.identity ? await ensureServerKey(io, database) : undefined;
  if (identity !== undefined) {
    log("server_key", { state: identity.state });
  }
  if (settings.database.kind === "inside") {
    await supervisor.start(postgresService(await preparePostgres(supervisor, io)));
  }
  await supervisor.run(migrateSpec(settings));
  await supervisor.start(backendService(settings));
  writeEdgeConfig(settings, bundle);
  const words = new ModelWords({ models: settings.models, carried: bundle.settings }, () => performance.now());
  await supervisor.start(edgeService(settings, (line) => process.stdout.write(`${line}\n`), words));
  writeOwned(CADDYFILE, caddyfile({ address: settings.address, certificates: settings.certificates, renewInterval: settings.renewInterval }), USERS.front);
  await supervisor.start(frontService());
  const image = { carried: bundle.settings, release: bundle.release, ...(identity === undefined ? {} : { fingerprint: identity.key.fingerprint }) };
  process.stdout.write(`${banner(settings, image).join("\n")}\n`);
  const ended = await supervisor.ended;
  log("server.stopping", { because: ended.name });
  await supervisor.stop();
  return 1;
}

async function main(): Promise<number> {
  // biome-ignore lint/style/noProcessEnv: the image is configured by the container's environment, read here once and nowhere else.
  const read = readSettings(process.env);
  if (!read.ok) {
    process.stderr.write(`This Sylo server can't start:\n${read.problems.map((problem) => `  - ${problem}`).join("\n")}\n`);
    return 2;
  }
  // Made before anything of the start runs: its first reading of the clock is the start's time, which the edge is given (`began`).
  const supervisor = new Supervisor({ spawn: spawnProcess, log, sleep: (ms) => sleep(ms), now: () => Date.now(), stopBudgetMs: STOP_BUDGET_MS });
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => {
      log("server.stopping", { because: signal });
      void supervisor.stop().then(() => process.exit(0));
    });
  }
  try {
    return await serve(read.settings, supervisor);
  } catch (error) {
    const stopping = supervisor.stopping;
    await supervisor.stop();
    return stopping && !(error instanceof Refusal) ? 0 : failed(error);
  }
}

/** What a start that couldn't go on says, and its exit code. */
function failed(error: unknown): number {
  if (error instanceof Refusal) {
    process.stderr.write(`${error.message}\n`);
    return 2;
  }
  // A step's own message names the step and its exit; any other error is logged by its kind alone.
  if (error instanceof StartError) {
    log("start.failed", { reason: error.message });
  } else {
    log("start.failed", {
      error: error instanceof Error ? error.name : "unknown",
      code: error instanceof Error && "code" in error ? String(error.code) : "none",
    });
  }
  return 1;
}

process.exitCode = await main();
// Timers left by a stop (a wait that lost its race) would hold the exit back.
process.exit();
