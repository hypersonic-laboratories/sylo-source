import { once } from "node:events";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createSession } from "./auth/sessions.ts";
import { userForEmail } from "./auth/users.ts";
import { readMigrations } from "./db/migrate.ts";
import { openEdition } from "./edition-open.ts";
import { createTestDatabase, type TestDatabase } from "./test/database.ts";
import { entryFile, freePort, KEYS, killLaunched, launch as launchEntry, run as runEntry } from "./test/entry.ts";

// The process as the image's default command runs it: the open edition.
const MAIN = entryFile("main.ts");
const PASSWORD = "not-a-real-password";
// What the open edition says of a variable of another's it finds set.
const FOREIGN = "a variable of another edition, which this one refuses to start beside: start that edition's entry, or unset it";

afterEach(killLaunched);

const launch = (args: readonly string[], env: Record<string, string>) => launchEntry(MAIN, args, env);
const run = (args: readonly string[], env: Record<string, string>) => runEntry(MAIN, args, env);

describe("main", () => {
  let db: TestDatabase;
  let env: Record<string, string>;
  beforeAll(async () => {
    db = await createTestDatabase();
    const { user, password, host, port, database } = db.config;
    env = { ...KEYS, SYLO_ENV: "local", DATABASE_URL: `postgres://${user}:${password}@${host}:${port}/${database}`, DATABASE_TLS: "off" };
  });
  afterAll(async () => {
    await db.drop();
  });

  it("refuses to start on a bad environment, naming the variables but never a value", async () => {
    const { code, lines } = await run([], {
      ...KEYS,
      SYLO_ENV: "local",
      DATABASE_URL: `postgres://u:${PASSWORD}@example.invalid/db?sslmode=disable`,
      PORT: "x",
    });
    expect(code).toBe(1);
    expect(lines).toEqual([{ event: "config.invalid", variables: "DATABASE_TLS,DATABASE_URL,PORT", details: expect.any(String) }]);
    expect(JSON.stringify(lines)).not.toContain(PASSWORD);
  });

  it("migrates as its own command, once, and fails the deploy on a database it doesn't know", async () => {
    const count = (await readMigrations(new URL("../migrations/", import.meta.url))).length;
    const first = await run(["migrate"], env);
    expect(first.code).toBe(0);
    expect(first.lines.at(-1)).toMatchObject({ event: "migrate.done", applied: count, version: count });
    const second = await run(["migrate"], env);
    expect(second.code).toBe(0);
    expect(second.lines).toEqual([{ event: "migrate.done", applied: 0, version: count, ms: expect.any(Number) }]);
    const client = await db.connect();
    await client
      .query("INSERT INTO api.schema_migrations (version, name, checksum) VALUES ($1, 'from_a_newer_build', repeat('0', 64))", [count + 1])
      .finally(() => client.end());
    const older = await run(["migrate"], env);
    expect(older.code).toBe(1);
    expect(older.lines).toEqual([{ event: "migrate.failed", err_name: "MigrateError", err_code: "migrate.unknown_version", detail: expect.any(String) }]);
  });

  it("serves /health, and stops cleanly on SIGTERM", async () => {
    const port = await freePort();
    const { child, lines } = launch([], { ...env, PORT: String(port), HOST: "127.0.0.1" });
    await expect.poll(() => lines.find((line) => line.event === "server.listening"), { timeout: 10_000 }).toMatchObject({ port, deployment: "local" });
    const response = await fetch(`http://127.0.0.1:${port}/health`);
    expect(await response.text()).toBe("ok");
    // Windows has no SIGTERM: kill() there ends the process outright, so only the exit is checked.
    child.kill("SIGTERM");
    const [code] = await once(child, "exit");
    if (process.platform !== "win32") {
      expect(code).toBe(0);
      expect(lines.at(-1)).toMatchObject({ event: "server.stopped", forced: false });
    }
  });
});

describe("the open edition's process", () => {
  const databases: TestDatabase[] = [];
  afterAll(async () => {
    await Promise.all(databases.map((db) => db.drop()));
  });

  /** A local deployment's variables, on a fresh database of its own. */
  async function deployment(): Promise<Record<string, string> & { readonly DATABASE_URL: string }> {
    const db = await createTestDatabase();
    databases.push(db);
    const { user, password, host, port, database } = db.config;
    return { ...KEYS, SYLO_ENV: "local", DATABASE_URL: `postgres://${user}:${password}@${host}:${port}/${database}`, DATABASE_TLS: "off" };
  }

  it.each([
    ["names the open edition", { SYLO_EDITION: "open" }],
    ["names none", {}],
  ])("migrates and serves where SYLO_EDITION %s, its startup line naming it with billing and the counts off", async (_, named) => {
    const env = { ...(await deployment()), ...named };
    const migrated = await run(["migrate"], env);
    expect(migrated.code).toBe(0);
    expect(migrated.lines.at(-1)).toMatchObject({ event: "migrate.done" });
    const port = await freePort();
    const { lines } = launch([], { ...env, PORT: String(port), HOST: "127.0.0.1" });
    const listening = () => lines.find((line) => line.event === "server.listening");
    await expect.poll(listening, { timeout: 10_000 }).toMatchObject({ port });
    expect(listening()).toMatchObject({ event: "server.listening", deployment: "local", edition: "open", billing: "off", counts_pull: "off" });
    expect(lines.filter((line) => line.event === "config.invalid")).toEqual([]);
  });

  it("migrates as the login DATABASE_MIGRATOR_URL names, and serves as one that holds the backend's role alone", async () => {
    const owner = await deployment();
    const url = new URL(owner.DATABASE_URL);
    const db = databases.at(-1);
    const login = `serves_${url.pathname.slice(1)}`;
    const admin = await db?.connect();
    try {
      await admin?.query(`CREATE ROLE ${login} LOGIN PASSWORD '${PASSWORD}'`);
      const env = { ...owner, DATABASE_URL: `postgres://${login}:${PASSWORD}@${url.host}${url.pathname}` };
      // Without the migrator's login, the serving one is what migrates, as before, and it may not.
      expect((await run(["migrate"], env)).lines.at(-1)).toMatchObject({ event: "migrate.failed", err_code: "42501" });
      const migrated = await run(["migrate"], { ...env, DATABASE_MIGRATOR_URL: owner.DATABASE_URL });
      expect([migrated.code, migrated.lines.at(-1)]).toEqual([0, expect.objectContaining({ event: "migrate.done" })]);
      await admin?.query(`GRANT api_app TO ${login}`);
      const port = await freePort();
      const { child, lines } = launch([], { ...env, PORT: String(port), HOST: "127.0.0.1" });
      await expect.poll(() => lines.find((line) => line.event === "server.listening"), { timeout: 10_000 }).toMatchObject({ port });
      expect(await (await fetch(`http://127.0.0.1:${port}/health`)).text()).toBe("ok");
      child.kill("SIGTERM");
      await once(child, "exit");
    } finally {
      await admin?.query(`DROP OWNED BY ${login}`).catch(() => undefined);
      await admin?.query(`DROP ROLE IF EXISTS ${login}`);
      await admin?.end();
    }
  });

  it("refuses to serve or migrate where SYLO_EDITION names the commercial edition, before it reaches the database", async () => {
    const env = { ...(await deployment()), SYLO_EDITION: "commercial" };
    const refusal = {
      event: "config.invalid",
      variables: "SYLO_EDITION",
      details: "SYLO_EDITION: names the commercial edition, and this entry starts the open one",
    };
    const [serving, migrating] = await Promise.all([run([], env), run(["migrate"], env)]);
    expect(serving).toEqual({ code: 1, lines: [refusal] });
    expect(migrating).toEqual({ code: 1, lines: [refusal] });
  });

  it.each(openEdition().variables.foreign)(
    "refuses to serve or migrate where %s, another edition's variable, is set, before it reaches the database",
    async (name) => {
      const env = { ...(await deployment()), [name]: "set" };
      const refusal = { event: "config.invalid", variables: name, details: `${name}: ${FOREIGN}` };
      const [serving, migrating] = await Promise.all([run([], env), run(["migrate"], env)]);
      expect(serving).toEqual({ code: 1, lines: [refusal] });
      expect(migrating).toEqual({ code: 1, lines: [refusal] });
    },
  );

  it("names every variable of another edition's that is set in one refusal, beside a bad one of its own", async () => {
    const names = openEdition().variables.foreign;
    const env = { ...(await deployment()), ...Object.fromEntries(names.map((name) => [name, "set"])), PORT: "x" };
    const { code, lines } = await run(["migrate"], env);
    expect(code).toBe(1);
    expect(lines).toEqual([{ event: "config.invalid", variables: ["PORT", ...names].sort().join(","), details: expect.any(String) }]);
    for (const name of names) {
      expect(lines[0]?.details).toContain(`${name}: ${FOREIGN}`);
    }
  });

  it("migrates where each of another edition's variables is set but empty, as unset", async () => {
    const env = { ...(await deployment()), ...Object.fromEntries(openEdition().variables.foreign.map((name) => [name, ""])) };
    const migrated = await run(["migrate"], env);
    expect(migrated.code).toBe(0);
    expect(migrated.lines.at(-1)).toMatchObject({ event: "migrate.done" });
  });
});

describe("a standalone server's process", () => {
  let db: TestDatabase;
  afterAll(async () => {
    await db?.drop();
  });

  it("checks under production, counts by the connection, and prints a listed address's sign-in code on standard error alone", async () => {
    db = await createTestDatabase();
    const { user, password, host, port: dbPort, database } = db.config;
    const env = {
      ...KEYS,
      SYLO_ENV: "standalone",
      DATABASE_URL: `postgres://${user}:${password}@${host}:${dbPort}/${database}`,
      DATABASE_TLS: "off",
      EDGE_URL: "http://127.0.0.1:8787",
      ALLOWED_EMAILS: "ana@example.com",
      SERVER_KEY_ID: Buffer.alloc(32, 0x51).toString("base64url"),
      UNLISTED_CHALLENGE_KEY: "5a".repeat(32),
    };
    expect((await run(["migrate"], env)).code).toBe(0);
    const port = await freePort();
    const { child, lines } = launch([], { ...env, PORT: String(port), HOST: "127.0.0.1" });
    let printed = "";
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      printed += chunk;
    });
    const listening = () => lines.find((line) => line.event === "server.listening");
    await expect.poll(listening, { timeout: 10_000 }).toMatchObject({ port });
    expect(listening()).toMatchObject({ deployment: "standalone", environment: "production", source: "connection", allowed: 1, codes: "printed" });
    const started = await fetch(`http://127.0.0.1:${port}/auth/email/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "ana@example.com" }),
    });
    expect(started.status).toBe(200);
    // Node may write its own warnings there too; the code is one line of its own.
    const codeLines = () => printed.split("\n").filter((line) => line.startsWith("Sylo sign-in code"));
    await expect.poll(codeLines, { timeout: 5_000 }).toHaveLength(1);
    expect(codeLines()[0]).toMatch(/^Sylo sign-in code for ana@example\.com: [A-Z]{4}-[A-Z]{4} \(it works once, for 10 minutes\)$/);
    const code = codeLines()[0]?.match(/: ([A-Z]{4}-[A-Z]{4}) /)?.[1] ?? "";
    expect(JSON.stringify(lines)).not.toContain("ana@");
    expect(lines.flatMap((line) => Object.values(line).map(String)).filter((value) => value === code || value === code.replace("-", ""))).toEqual([]);
  });

  it("ends every session of an address its list no longer holds before it opens its port, and says how many in a line naming nobody", async () => {
    const own = await createTestDatabase();
    const { user, password, host, port: dbPort, database } = own.config;
    const env = {
      ...KEYS,
      SYLO_ENV: "standalone",
      DATABASE_URL: `postgres://${user}:${password}@${host}:${dbPort}/${database}`,
      DATABASE_TLS: "off",
      EDGE_URL: "http://127.0.0.1:8787",
      ALLOWED_EMAILS: "ana@example.com",
      SERVER_KEY_ID: Buffer.alloc(32, 0x51).toString("base64url"),
      UNLISTED_CHALLENGE_KEY: "5a".repeat(32),
    };
    try {
      expect((await run(["migrate"], env)).code).toBe(0);
      // Sessions an earlier start gave: one to a listed address, one to an address its list held then and doesn't now.
      const client = await own.connect();
      const watcher = await own.connect();
      const before = Date.now();
      const sessionOf = async (email: string) =>
        (await createSession(client, { user: await userForEmail(client, email, before), method: "email", identity: null }, before)).session.id;
      const [listed, unlisted] = [await sessionOf("ana@example.com"), await sessionOf("dan@example.com")];
      // The unlisted session's row held, so the start's ending waits on it: while it waits, nothing may answer on the port.
      await client.query("BEGIN");
      await client.query("SELECT 1 FROM api.sessions WHERE id = $1 FOR UPDATE", [unlisted]);
      const port = await freePort();
      const { lines } = launch([], { ...env, PORT: String(port), HOST: "127.0.0.1" });
      const waiting = async () =>
        (
          await watcher.query(
            "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1 AND application_name = 'sylo-api' AND wait_event_type = 'Lock'",
            [database],
          )
        ).rows[0]?.n;
      await expect.poll(waiting, { timeout: 15_000, interval: 50 }).toBeGreaterThan(0);
      const answered = await fetch(`http://127.0.0.1:${port}/health`).then(
        () => true,
        () => false,
      );
      expect(answered).toBe(false);
      await client.query("ROLLBACK");
      await expect.poll(() => lines.find((line) => line.event === "server.listening"), { timeout: 10_000 }).toMatchObject({ port });
      const ended = lines.findIndex((line) => line.event === "auth.unlisted_ended");
      expect(lines[ended]).toEqual({ event: "auth.unlisted_ended", sessions: 1 });
      expect(ended).toBeLessThan(lines.findIndex((line) => line.event === "server.listening"));
      const revoked = async (id: Uint8Array) => (await client.query("SELECT revoked FROM api.sessions WHERE id = $1", [id])).rows[0]?.revoked;
      expect(await revoked(listed)).toBeNull();
      expect(await revoked(unlisted)).toBeGreaterThanOrEqual(before);
      expect(JSON.stringify(lines)).not.toContain("example.com");
      await client.end();
      await watcher.end();
    } finally {
      killLaunched();
      await own.drop();
    }
  });
});
