// What the supervisor starts, each built as a spec with no side effect: its command, its whole environment and the user it runs as, which a test
// reads without starting anything. The start writes the files they read (the edge's configuration, the Caddyfile) before starting them.
import { execFile } from "node:child_process";
import { request } from "node:http";
import { connect } from "node:net";
import { IMAGE, PORTS, RUNTIME, USERS, VOLUME } from "./layout.ts";
import type { ModelWords } from "./model-words.ts";
import { initdbArgs, postgresBinary, readyArgs, serverArgs, singleUserArgs } from "./postgres.ts";
import { edgeReadiness, edgeWarnings } from "./readiness.ts";
import { EDGE_SECRETS, KEY_FILES, SERVER_KEY_ID, SERVER_SECRET } from "./secrets.ts";
import type { ProcessSpec, Service } from "./supervisor.ts";
import { backendEnvironment, edgeEnvironment, type Settings } from "./variables.ts";
import { edgeArgs } from "./workerd-config.ts";

export const PATH = "/usr/local/bin:/usr/bin:/bin";
/** The backend's own command line, as its image runs it. */
const NODE_FLAGS = ["--disallow-code-generation-from-strings", "--disable-proto=throw", "--disable-sigusr1"];
const POSTGRES_ENV = { PATH, LANG: "C.UTF-8" };

export const EDGE_CONFIG = `${RUNTIME.edge}/config.capnp`;
export const CADDYFILE = `${RUNTIME.front}/Caddyfile`;

/**
 * How long the whole stop may take, inside Docker's default 10 s between SIGTERM and SIGKILL, and each service's own most, newest first. The others
 * stop in milliseconds, so Postgres's shutdown checkpoint gets nearly all of it: on a Docker Desktop volume it was measured taking over 3.5 s.
 */
export const STOP_BUDGET_MS = 9_500;
export const STOP_MS = { front: 1_500, edge: 1_500, backend: 3_000, postgres: STOP_BUDGET_MS } as const;

function httpOk(port: number, path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const asked = request({ host: "127.0.0.1", port, path, timeout: 2_000 }, (answer) => {
      answer.resume();
      resolve(answer.statusCode === 200);
    });
    asked.once("error", () => resolve(false));
    asked.once("timeout", () => asked.destroy(new Error("timed out")));
    asked.end();
  });
}

/** A health route's status, its body (the edge names its misconfiguration there) and its warnings header; undefined while nothing answers. */
async function healthAnswer(port: number): Promise<{ readonly status: number; readonly body: string; readonly warnings: string | null } | undefined> {
  try {
    const answer = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2_000) });
    return { status: answer.status, body: (await answer.text()).slice(0, 200), warnings: answer.headers.get("sylo-warnings") };
  } catch {
    return undefined;
  }
}

function tcpOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port, timeout: 2_000 }, () => {
      socket.end();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
  });
}

function postgresAccepts(): Promise<boolean> {
  return new Promise((resolve) => {
    const { uid, gid } = USERS.postgres;
    execFile(postgresBinary("pg_isready"), readyArgs(), { uid, gid, timeout: 2_000, env: POSTGRES_ENV }, (error) => resolve(error === null));
  });
}

/**
 * The backend's server-key tool, run as the edge's user, the key's one reader, its JSON read from a pipe: `new` makes a key in the crypto core, `public`
 * reads a kept key's public parts from its seed on standard input. The backend's own user never sees the key.
 */
export function serverKeyToolSpec(mode: "new" | "public", seed?: string): ProcessSpec {
  return {
    name: `server-key ${mode}`,
    command: process.execPath,
    args: [IMAGE.serverKeyTool, mode],
    user: USERS.edge,
    env: { PATH },
    cwd: IMAGE.app,
    capture: true,
    ...(seed === undefined ? {} : { input: `${seed}\n` }),
  };
}

/** One of the backend's key tools, run as the backend's user, its JSON read from a pipe. */
export function keyToolSpec(tool: "session-key" | "service-key", name: string): ProcessSpec {
  return {
    name: tool,
    command: process.execPath,
    args: [tool === "session-key" ? IMAGE.sessionKeyTool : IMAGE.serviceKeyTool, name],
    user: USERS.backend,
    env: { PATH },
    cwd: IMAGE.app,
    capture: true,
  };
}

export function initdbSpec(folder: string): ProcessSpec {
  return { name: "initdb", command: postgresBinary("initdb"), args: initdbArgs(folder), user: USERS.postgres, env: POSTGRES_ENV };
}

/** Single-user Postgres reading `statements`, its output kept from the container's (it echoes a prompt per statement). */
export function singleUserSpec(folder: string, statements: string): ProcessSpec {
  return {
    name: "postgres-setup",
    command: postgresBinary("postgres"),
    args: singleUserArgs(folder),
    user: USERS.postgres,
    env: POSTGRES_ENV,
    input: statements,
    capture: true,
  };
}

export function postgresService(cluster: string): Service {
  return {
    name: "postgres",
    command: postgresBinary("postgres"),
    args: serverArgs(cluster),
    user: USERS.postgres,
    env: POSTGRES_ENV,
    ready: postgresAccepts,
    readyTimeoutMs: 60_000,
    // Fast shutdown: it ends the sessions, writes a checkpoint and stops, so the next start needs no recovery.
    stopSignal: "SIGINT",
    stopTimeoutMs: STOP_MS.postgres,
  };
}

function backendCommand(settings: Settings, args: readonly string[]): Pick<ProcessSpec, "command" | "args" | "user" | "env" | "cwd"> {
  const envFiles = [
    KEY_FILES.backend,
    ...(settings.database.kind === "inside" ? [KEY_FILES.database] : []),
    // The server key's id, public, which the backend's crypto core is made for; never the key, which is the edge's alone.
    ...(settings.runsAs.identity ? [KEY_FILES.serverId] : []),
    ...(settings.runsAs.allowlist ? [KEY_FILES.unlisted] : []),
  ].map((file) => `--env-file=${file}`);
  return {
    command: process.execPath,
    args: [...NODE_FLAGS, ...envFiles, IMAGE.backendEntry, ...args],
    user: USERS.backend,
    env: { PATH, NODE_ENV: "production", ...backendEnvironment(settings) },
    cwd: IMAGE.app,
  };
}

/**
 * The backend's database check (`server-database`), for a database of the person's own, run before the server key is decided: as the backend's user,
 * who alone holds the database's credentials, with the backend's own Node and `DATABASE_*` variables, so it connects exactly as the migrations and the
 * backend will, and nothing else of its environment (no key file, as the key and its id don't exist yet). Its JSON answer is read from a pipe.
 */
export function serverDatabaseSpec(settings: Settings): ProcessSpec {
  const database = Object.entries(backendEnvironment(settings)).filter(([name]) => name.startsWith("DATABASE_"));
  return {
    name: "server-database",
    command: process.execPath,
    args: [...NODE_FLAGS, IMAGE.serverDatabaseTool],
    user: USERS.backend,
    env: { PATH, NODE_ENV: "production", ...Object.fromEntries(database) },
    cwd: IMAGE.app,
    capture: true,
  };
}

export function migrateSpec(settings: Settings): ProcessSpec {
  return { name: "migrate", ...backendCommand(settings, ["migrate"]) };
}

export function backendService(settings: Settings): Service {
  return {
    name: "backend",
    ...backendCommand(settings, []),
    ready: () => httpOk(PORTS.backend, "/health"),
    readyTimeoutMs: 60_000,
    stopSignal: "SIGTERM",
    stopTimeoutMs: STOP_MS.backend,
  };
}

/**
 * When the container started, which the edge is given by this name (`startTimeIn`, the supervisor's `began`): a standalone edge takes no session or purge
 * token issued before it, as the list of who may sign in changes only at a start (backend API spec, rule 228).
 */
export const SERVER_STARTED = "SERVER_STARTED";

/** The names the edge's configuration binds from its environment: its own variables, the start's time and its keys files'. */
export function edgeVariableNames(settings: Settings): string[] {
  return [...Object.keys(edgeEnvironment(settings)), SERVER_STARTED, ...EDGE_SECRETS, ...(settings.runsAs.identity ? [SERVER_SECRET, SERVER_KEY_ID] : [])];
}

/** The files the edge's shell reads into workerd's environment, each readable by the edge's user: its keys, and the server key with its id where it has one. */
export function edgeKeyFiles(settings: Settings): string[] {
  return [KEY_FILES.edge, ...(settings.runsAs.identity ? [KEY_FILES.server, KEY_FILES.serverId] : [])];
}

/**
 * The edge on workerd, reading the configuration at `EDGE_CONFIG`; `say` takes the warnings a healthy edge names, and what `words` makes of the model calls
 * its output logs. The supervisor gives it the start's time in `SERVER_STARTED`.
 */
export function edgeService(settings: Settings, say: (line: string) => void, words: ModelWords): Service {
  const args = edgeArgs({ config: EDGE_CONFIG, objects: VOLUME.objects, listen: `127.0.0.1:${PORTS.edge}`, backend: `127.0.0.1:${PORTS.backend}` });
  return {
    name: "edge",
    // workerd reads no env file, so a shell running as the edge's user reads its own, each up to the `--`, and hands them on.
    command: "/bin/sh",
    args: [
      "-c",
      'set -a && while [ "$1" != -- ]; do . "$1" && shift; done && shift && set +a && exec "$@"',
      "sh",
      ...edgeKeyFiles(settings),
      "--",
      IMAGE.workerd,
      ...args,
    ],
    user: USERS.edge,
    env: { PATH, ...edgeEnvironment(settings) },
    startTimeIn: SERVER_STARTED,
    watch: (line) => {
      const said = words.read(line);
      if (said !== undefined) {
        say(said);
      }
    },
    ready: async () => {
      const answer = await healthAnswer(PORTS.edge);
      const ready = edgeReadiness(answer);
      if (ready === true) {
        for (const line of edgeWarnings(answer?.warnings)) {
          say(line);
        }
      }
      return ready;
    },
    readyTimeoutMs: 60_000,
    stopSignal: "SIGTERM",
    stopTimeoutMs: STOP_MS.edge,
  };
}

/** Caddy, reading the Caddyfile at `CADDYFILE`. */
export function frontService(): Service {
  return {
    name: "front",
    command: IMAGE.caddy,
    args: ["run", "--config", CADDYFILE, "--adapter", "caddyfile"],
    user: USERS.front,
    env: { PATH, HOME: RUNTIME.front, XDG_CONFIG_HOME: `${RUNTIME.front}/config`, XDG_DATA_HOME: VOLUME.caddy },
    ready: () => tcpOpen(PORTS.https),
    readyTimeoutMs: 30_000,
    stopSignal: "SIGTERM",
    stopTimeoutMs: STOP_MS.front,
  };
}
