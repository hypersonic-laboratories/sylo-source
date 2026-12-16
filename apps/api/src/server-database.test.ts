import { createServer } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type DatabaseConfig, loadDatabaseConfig } from "./config.ts";
import { API_SCHEMA, migrate, parseMigration } from "./db/migrate.ts";
import { createLogger } from "./log.ts";
import { askDatabase, type DatabaseAnswer, serverDatabaseTool } from "./server-database.ts";
import { createTestDatabase, type TestDatabase } from "./test/database.ts";

const quiet = createLogger(() => undefined);
const FIRST = parseMigration("0001_first.sql", `CREATE TABLE ${API_SCHEMA}.first (id BIGINT PRIMARY KEY);\n`);
const SECOND = parseMigration("0002_second.sql", `CREATE TABLE ${API_SCHEMA}.second (id BIGINT PRIMARY KEY);\n`);

/** A local port nothing listens on: taken from the system, then let go. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (address === null || typeof address === "string") {
    throw new RangeError("no TCP port");
  }
  return address.port;
}

/** What the tool prints for `config`, read back. */
async function printed(load: () => DatabaseConfig): Promise<{ readonly code: number; readonly text: string; readonly answer: DatabaseAnswer }> {
  let text = "";
  const code = await serverDatabaseTool(load, { write: (chunk: string) => (text += chunk) });
  return { code, text, answer: JSON.parse(text) as DatabaseAnswer };
}

describe("asking a database whether it already belongs to a server", () => {
  let database: TestDatabase;
  beforeEach(async () => {
    database = await createTestDatabase();
  });
  afterEach(async () => {
    await database.drop();
  });

  it("answers new for an empty database, and for one whose migrations' record was made with no migration applied", async () => {
    expect(await askDatabase(database.config)).toEqual({ database: "new" });
    const client = await database.connect();
    try {
      await migrate(client, { schema: API_SCHEMA, migrations: [], log: quiet });
    } finally {
      await client.end();
    }
    expect(await askDatabase(database.config)).toEqual({ database: "new" });
  });

  it("answers used, with the version, once the backend's migrations ran there", async () => {
    const client = await database.connect();
    try {
      await migrate(client, { schema: API_SCHEMA, migrations: [FIRST], log: quiet });
      expect(await askDatabase(database.config)).toEqual({ database: "used", version: 1 });
      await migrate(client, { schema: API_SCHEMA, migrations: [FIRST, SECOND], log: quiet });
    } finally {
      await client.end();
    }
    expect(await askDatabase(database.config)).toEqual({ database: "used", version: 2 });
    // Another schema's record is no server's: only the backend's own schema counts.
    const other = await database.connect();
    try {
      await other.query(`ALTER SCHEMA ${API_SCHEMA} RENAME TO elsewhere`);
    } finally {
      await other.end();
    }
    expect(await askDatabase(database.config)).toEqual({ database: "new" });
  });

  it("answers with the database's own code when it refuses the connection, and never a credential, an address or a message", async () => {
    const strangerPassword = "not-the-password-0123456789";
    const wrong = { ...database.config, user: "nobody_here", password: strangerPassword };
    const refused = await printed(() => wrong);
    // Class 28 is the authorization's: a wrong password (28P01), or a role a server that trusts every connection doesn't know (28000).
    expect(refused.answer).toMatchObject({ database: "refused" });
    expect(refused.answer.database === "refused" ? refused.answer.code : "").toMatch(/^28[0-9A-Z]{3}$/);
    const missing = await askDatabase({ ...database.config, database: "no_such_database" });
    expect(missing).toEqual({ database: "refused", code: "3D000" });
    for (const secret of [strangerPassword, "nobody_here", database.config.host, database.config.password, "authentication"]) {
      expect(refused.text).not.toContain(secret);
    }
    expect(refused.code).toBe(0);
  });

  it("answers unreachable when nothing answers, and when TLS is asked of a database that can't give it as the variables say", async () => {
    const closed = await askDatabase({ ...database.config, host: "127.0.0.1", port: await closedPort() });
    expect(closed).toEqual({ database: "unreachable", code: "ECONNREFUSED" });
    // The test server takes no TLS, or none this process trusts: with DATABASE_TLS=verify the backend can't connect, and nor may the check.
    const verified = await askDatabase({ ...database.config, tls: "verify" });
    expect(verified.database).toBe("unreachable");
  });

  it("answers misconfigured for the variables a start refuses, naming them alone", async () => {
    const inTheUrl = "words-in-the-url";
    const env = { DATABASE_URL: `postgres://u:${inTheUrl}@db.example.invalid/sylo?sslmode=require`, DATABASE_TLS: "verify" };
    const answer = await printed(() => loadDatabaseConfig(env));
    expect(answer.answer).toMatchObject({ database: "misconfigured", variables: "DATABASE_URL" });
    expect(answer.text).not.toContain(inTheUrl);
    expect(answer.text).not.toContain("db.example.invalid");
    expect(answer.code).toBe(0);
    const socket = await printed(() => loadDatabaseConfig({ DATABASE_URL: `postgres://u:${inTheUrl}@%2Frun%2Fsylo%2Fpostgres/sylo`, DATABASE_TLS: "verify" }));
    expect(socket.answer).toMatchObject({ database: "misconfigured", variables: "DATABASE_TLS,DATABASE_URL" });
  });

  it("answers with a code when the client can't even be made, as for any other failure", async () => {
    const broken: DatabaseConfig = Object.defineProperty({ ...database.config }, "tls", {
      get: () => {
        throw Object.assign(new TypeError("a setting the client refuses"), { code: "ERR_INVALID_ARG_VALUE" });
      },
    });
    const answer = await printed(() => broken);
    expect(answer.answer).toEqual({ database: "unreachable", code: "ERR_INVALID_ARG_VALUE" });
    expect(answer.text).not.toContain("a setting the client refuses");
  });

  it("writes one line of JSON and nothing else", async () => {
    const { text } = await printed(() => database.config);
    expect(text).toBe('{"database":"new"}\n');
  });
});
