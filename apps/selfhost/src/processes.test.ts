import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { USERS } from "./layout.ts";
import { ModelWords } from "./model-words.ts";
import {
  backendService,
  edgeService,
  edgeVariableNames,
  frontService,
  initdbSpec,
  keyToolSpec,
  migrateSpec,
  postgresService,
  STOP_BUDGET_MS,
  STOP_MS,
  serverDatabaseSpec,
  serverKeyToolSpec,
  singleUserSpec,
} from "./processes.ts";
import { passOn, spawnProcess } from "./spawn.ts";
import type { ProcessSpec } from "./supervisor.ts";
import { readSettings, type Settings } from "./variables.ts";

function settingsOf(env: Record<string, string>): Settings {
  const read = readSettings(env);
  if (!read.ok) {
    throw new Error(read.problems.join("; "));
  }
  return read.settings;
}

const SETTINGS = settingsOf({ SYLO_ADDRESS: "203.0.113.7", OPENROUTER_API_KEY: `sk-or-v1-${"0".repeat(32)}`, SYLO_ALLOWED_EMAILS: "person@example.com" });
const OWN_DATABASE = settingsOf({
  SYLO_ADDRESS: "203.0.113.7",
  OPENROUTER_API_KEY: `sk-or-v1-${"0".repeat(32)}`,
  SYLO_ALLOWED_EMAILS: "person@example.com",
  DATABASE_URL: "postgres://u:p@db.example.com/sylo",
});

/** Every process a start may run, by what it is. */
function everyProcess(settings: Settings) {
  return {
    "session-key": keyToolSpec("session-key", "session-1"),
    "service-key": keyToolSpec("service-key", "edge-1"),
    "server-key new": serverKeyToolSpec("new"),
    "server-key public": serverKeyToolSpec("public", "A".repeat(43)),
    "server-database": serverDatabaseSpec(settings),
    initdb: initdbSpec("/data/postgres/17.init"),
    "postgres-setup": singleUserSpec("/data/postgres/17.init", "SELECT 1;\n"),
    postgres: postgresService("/data/postgres/17"),
    migrate: migrateSpec(settings),
    backend: backendService(settings),
    edge: edgeService(settings, () => undefined, new ModelWords({ models: settings.models, carried: {} }, () => 0)),
    front: frontService(),
  };
}

describe("the processes a start runs", () => {
  it("runs each as its own user and group, and none as root: the supervisor alone is", () => {
    const expected: Readonly<Record<string, (typeof USERS)[keyof typeof USERS]>> = {
      "session-key": USERS.backend,
      "service-key": USERS.backend,
      // The server key's one reader makes it and reads it: the backend's user never holds the key.
      "server-key new": USERS.edge,
      "server-key public": USERS.edge,
      // The database's credentials stay with the one user that holds them.
      "server-database": USERS.backend,
      initdb: USERS.postgres,
      "postgres-setup": USERS.postgres,
      postgres: USERS.postgres,
      migrate: USERS.backend,
      backend: USERS.backend,
      edge: USERS.edge,
      front: USERS.front,
    };
    for (const [name, spec] of Object.entries(everyProcess(SETTINGS))) {
      expect(spec.user, name).toEqual(expected[name]);
      expect(spec.user.uid, name).not.toBe(0);
      expect(spec.user.gid, name).not.toBe(0);
    }
  });

  it("refuses at the spawn seam to start anything as root, before any process starts", () => {
    const spec: ProcessSpec = { name: "anything", command: "/bin/true", args: [], user: { name: "root", uid: 0, gid: 0 }, env: {} };
    expect(() => spawnProcess(spec)).toThrow(/would run as root/);
    expect(() => spawnProcess({ ...spec, user: { name: "group", uid: 998, gid: 0 } })).toThrow(/would run as root/);
  });

  it("has the edge alone ask the supervisor for the start's time, by the name its configuration binds, so it takes no token issued before it", () => {
    const processes = everyProcess(SETTINGS);
    expect(edgeVariableNames(SETTINGS)).toContain("SERVER_STARTED");
    for (const [name, spec] of Object.entries(processes)) {
      expect(spec.startTimeIn, name).toBe(name === "edge" ? "SERVER_STARTED" : undefined);
      expect("SERVER_STARTED" in spec.env, name).toBe(false);
    }
  });

  it("gives each process its own environment only: the model key to the edge alone, the database to the backend alone", () => {
    const processes = everyProcess(OWN_DATABASE);
    for (const [name, spec] of Object.entries(processes)) {
      expect("OPENROUTER_API_KEY" in spec.env, name).toBe(name === "edge");
      expect("DATABASE_URL" in spec.env, name).toBe(name === "migrate" || name === "backend" || name === "server-database");
    }
    // The inside database's URL comes from its keys file, read by the backend's own Node.
    expect(everyProcess(SETTINGS).backend.args).toContain("--env-file=/data/keys/database.env");
    expect(processes.backend.args).not.toContain("--env-file=/data/keys/database.env");
  });

  it("hands the server key to the edge alone, from files its own shell reads, and the key's public id to the backend too", () => {
    const processes = everyProcess(SETTINGS);
    expect(processes.edge.args.slice(3, 7)).toEqual(["/data/keys/edge.env", "/data/keys/server.env", "/data/keys/server-id.env", "--"]);
    expect(processes.backend.args).toContain("--env-file=/data/keys/server-id.env");
    expect(processes.migrate.args).toContain("--env-file=/data/keys/server-id.env");
    expect(processes.backend.args.join(" ")).not.toContain("server.env");
    expect(edgeVariableNames(SETTINGS)).toEqual(expect.arrayContaining(["SERVER_KEY", "SERVER_KEY_ID", "SERVER_ORIGIN", "SIGN_IN_CODE"]));
    for (const [name, spec] of Object.entries(processes)) {
      expect("SERVER_KEY" in spec.env, name).toBe(false);
    }
    // The seed reaches the tool on its standard input alone, never its arguments or environment.
    const read = serverKeyToolSpec("public", "A".repeat(43));
    expect([read.input, read.args.join(" ").includes("AAAA"), read.capture]).toEqual([`${"A".repeat(43)}\n`, false, true]);
  });

  it("gives the backend's key for unlisted addresses' challenges to the backend and its migrations alone, and none where the deployment has no list", () => {
    const processes = everyProcess(SETTINGS);
    for (const [name, spec] of Object.entries(processes)) {
      const reads = spec.args.includes("--env-file=/data/keys/unlisted.env") || spec.args.includes("/data/keys/unlisted.env");
      expect(reads, name).toBe(name === "backend" || name === "migrate");
    }
    const listless = { ...SETTINGS, runsAs: { ...SETTINGS.runsAs, allowlist: false } };
    expect([...backendService(listless).args, ...migrateSpec(listless).args]).not.toContain("--env-file=/data/keys/unlisted.env");
  });

  it("asks the person's own database as the backend will connect to it, with nothing else of the backend's: no key file and no other variable", () => {
    const processes = everyProcess(OWN_DATABASE);
    const ask = processes["server-database"];
    const database = (env: Readonly<Record<string, string>>) => Object.entries(env).filter(([name]) => name.startsWith("DATABASE_"));
    expect(database(ask.env)).toEqual(database(processes.migrate.env));
    expect(database(ask.env)).toEqual([
      ["DATABASE_URL", "postgres://u:p@db.example.com/sylo"],
      ["DATABASE_TLS", "verify"],
    ]);
    expect(Object.keys(ask.env).sort()).toEqual(["DATABASE_TLS", "DATABASE_URL", "NODE_ENV", "PATH"]);
    // The backend's own Node, and no env file: the key files and the key's id don't exist yet when it runs.
    expect(ask.args).toEqual([
      ...processes.migrate.args.filter((arg) => arg.startsWith("--") && !arg.startsWith("--env-file=")),
      "/app/apps/api/dist/server-database.js",
    ]);
    expect(ask.capture).toBe(true);
    expect(ask.input).toBeUndefined();
  });

  it("stops within Docker's default ten seconds between SIGTERM and SIGKILL, the front door first and Postgres last, with what is left", () => {
    expect(STOP_BUDGET_MS).toBeLessThan(10_000);
    expect(STOP_MS.front + STOP_MS.edge + STOP_MS.backend).toBeLessThan(STOP_BUDGET_MS);
    expect(STOP_MS.postgres).toBe(STOP_BUDGET_MS);
    const processes = everyProcess(SETTINGS);
    expect(processes.postgres).toMatchObject({ stopSignal: "SIGINT", stopTimeoutMs: STOP_MS.postgres });
    expect(processes.front).toMatchObject({ stopSignal: "SIGTERM", stopTimeoutMs: STOP_MS.front });
  });
});

describe("the edge's output", () => {
  const refusedKey = JSON.stringify({ event: "model.call", purpose: "turn", outcome: "error", error_code: "http", status: 401, answered_by: "none" });

  it("is read for the model settings by the edge's service alone, which says what it finds beside the line", () => {
    const said: string[] = [];
    const processes = everyProcess(SETTINGS);
    const edge = edgeService(SETTINGS, (line) => said.push(line), new ModelWords({ models: SETTINGS.models, carried: {} }, () => 0));
    edge.watch?.(refusedKey);
    edge.watch?.('{"event":"turn.end","outcome":"failed"}');
    expect(said).toEqual([expect.stringMatching(/^Warning: OpenRouter refused the key in OPENROUTER_API_KEY/)]);
    for (const [name, spec] of Object.entries(processes)) {
      expect("watch" in spec, name).toBe(name === "edge");
    }
  });

  it("passes every line on under the process's name before it is read, and a reader that throws stops neither", async () => {
    const from = new PassThrough();
    const to = new PassThrough();
    let written = "";
    to.on("data", (chunk: Buffer) => {
      written += chunk.toString("utf8");
    });
    const read: string[] = [];
    const done = passOn("edge", from, to, (line) => {
      read.push(line);
      if (line === "second") {
        throw new Error("a reader that fails");
      }
    });
    from.end("first\nsecond\nthird\n");
    await done;
    expect(written).toBe("[edge] first\n[edge] second\n[edge] third\n");
    expect(read).toEqual(["first", "second", "third"]);
  });
});
