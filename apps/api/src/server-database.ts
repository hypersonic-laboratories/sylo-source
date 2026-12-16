// `node dist/server-database.js` (`pnpm --filter @sylo/api server-database` from a checkout): whether the database the `DATABASE_*` variables name
// already belongs to a server, asked with the backend's own client, connection settings and parsing of those variables, and nothing else of its
// environment. A standalone server's image runs it before it makes an identity key, as the backend's user: every account in a database a server's
// migrations ran on is bound to that server's key, so a new key there would be another server. It writes one line of JSON and exits 0:
//   {"database":"new"}                      reached, and no migration of the backend's was ever applied there
//   {"database":"used","version":N}        reached, and the backend's migrations ran there, up to version N
//   {"database":"unreachable","code":C}    no answer: a network or TLS failure, Node's or OpenSSL's code, or "none"
//   {"database":"refused","code":S}        the database answered with an error, its SQLSTATE (28P01: the password was wrong)
//   {"database":"misconfigured","variables":V,"details":D}   the variables are refused as a start refuses them
// Codes and our own words only: never the address, the user, a password or one of pg's messages, which may carry any of them.
import pg from "pg";
import * as z from "zod";
import { ConfigError, type DatabaseConfig, loadProcessDatabaseConfig } from "./config.ts";
import { API_SCHEMA, schemaVersion } from "./db/migrate.ts";
import { clientConfig } from "./db/pool.ts";

export type DatabaseAnswer =
  | { readonly database: "new" }
  | { readonly database: "used"; readonly version: number }
  | { readonly database: "unreachable"; readonly code: string }
  | { readonly database: "refused"; readonly code: string }
  | { readonly database: "misconfigured"; readonly variables: string; readonly details: string };

const SQL_STATE = /^[0-9A-Z]{5}$/;
// Node's and OpenSSL's codes (ECONNREFUSED, ENOTFOUND, SELF_SIGNED_CERT_IN_CHAIN, ERR_TLS_CERT_ALTNAME_INVALID): fixed names, never data.
const ERROR_CODE = /^[A-Z][A-Z0-9_]{1,63}$/;

/** Why the database couldn't be asked, as codes alone. An answer the database gave is its SQLSTATE; anything else is no answer. */
function failure(error: unknown): DatabaseAnswer {
  if (error instanceof pg.DatabaseError && SQL_STATE.test(error.code ?? "")) {
    return { database: "refused", code: error.code ?? "" };
  }
  const code: unknown = error instanceof Error ? Reflect.get(error, "code") : undefined;
  return { database: "unreachable", code: typeof code === "string" && ERROR_CODE.test(code) ? code : "none" };
}

/** Connects as the backend does and reads the version of its schema, which is above 0 once a server's migrations ran in the database. */
export async function askDatabase(config: DatabaseConfig): Promise<DatabaseAnswer> {
  let client: pg.Client | undefined;
  try {
    // Made inside: a client that can't be made is answered by its code, as every other failure is, never with a stack.
    client = new pg.Client(clientConfig(config));
    // A connection that drops once the answer is read would otherwise throw from the client's emitter.
    client.on("error", () => undefined);
    await client.connect();
    const version = await schemaVersion(client, API_SCHEMA);
    return version > 0 ? { database: "used", version } : { database: "new" };
  } catch (error) {
    return failure(error);
  } finally {
    await client?.end().catch(() => undefined);
  }
}

/** The tool as run: one answer on `out`. A refused variable is an answer too, as the image says what to change; anything else is a crash. */
export async function serverDatabaseTool(load: () => DatabaseConfig, out: { write(text: string): unknown }): Promise<number> {
  let answer: DatabaseAnswer;
  try {
    answer = await askDatabase(load());
  } catch (error) {
    if (!(error instanceof ConfigError)) {
      throw error;
    }
    answer = { database: "misconfigured", variables: error.variables.join(","), details: error.message };
  }
  out.write(`${JSON.stringify(answer)}\n`);
  return 0;
}

if (import.meta.main) {
  // As the backend's own process: its Node refuses code made from strings, which zod's compiled parsers are.
  z.config({ jitless: true });
  process.exitCode = await serverDatabaseTool(loadProcessDatabaseConfig, process.stdout);
}
