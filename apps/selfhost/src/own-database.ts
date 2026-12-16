// A database of the person's own (DATABASE_URL), asked before the start makes a server key: the volume can't show that a server used it, as the
// inside database's folder does. The backend's `server-database` tool asks it, connected exactly as the backend will be, and prints one JSON answer
// (`apps/api/src/server-database.ts`); this reads that answer, and says in plain words why a start that couldn't ask stops. Nothing here names the
// database's address, its user or a password: the variable's name stands for them.
import { StartError } from "./supervisor.ts";

/** What the tool answers: the database's state, or why it couldn't be asked, by codes alone. */
export type OwnDatabaseAnswer =
  /** Reached, and no migration of the backend's was ever applied there. */
  | { readonly database: "new" }
  /** Reached, and a server's backend migrated it, up to `version`. */
  | { readonly database: "used"; readonly version: number }
  /** No answer: a network or TLS failure, by Node's or OpenSSL's code, or `none`. */
  | { readonly database: "unreachable"; readonly code: string }
  /** The database answered with an error: its SQLSTATE. */
  | { readonly database: "refused"; readonly code: string }
  /** The backend refuses the variables themselves: their names, and its own words on what is wrong. */
  | { readonly database: "misconfigured"; readonly variables: string; readonly details: string };

// An SQLSTATE, Node's or OpenSSL's fixed name for an error, or the tool's word for none.
const CODE = /^(?:[A-Z0-9][A-Z0-9_]{0,63}|none)$/;
const VARIABLES = /^DATABASE_[A-Z_]+(?:,DATABASE_[A-Z_]+)*$/;
// The backend's own words on a refused variable, which name no value; anything else on that line is not printed.
const DETAILS = /^[\x20-\x7e]{1,500}$/;

/** The tool's one line, read as an answer; any other shape stops the start, as nothing may decide a key from it. */
export function readAnswer(printed: string): OwnDatabaseAnswer {
  let value: unknown;
  try {
    value = JSON.parse(printed);
  } catch {
    value = undefined;
  }
  const known = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const { database, version, code, variables, details } = known;
  if (database === "new" && Object.keys(known).length === 1) {
    return { database };
  }
  if (database === "used" && typeof version === "number" && Number.isSafeInteger(version) && version > 0) {
    return { database, version };
  }
  if ((database === "unreachable" || database === "refused") && typeof code === "string" && CODE.test(code)) {
    return { database, code };
  }
  if (database === "misconfigured" && typeof variables === "string" && VARIABLES.test(variables) && typeof details === "string" && DETAILS.test(details)) {
    return { database, variables, details };
  }
  throw new StartError("server-database printed something else than an answer");
}

/** What a refused connection's SQLSTATE says a person can do, for the codes a misconfigured or busy database gives. */
const REFUSED: Readonly<Record<string, string>> = {
  "28P01": "the user or password in DATABASE_URL is wrong",
  "28000": "the user in DATABASE_URL may not connect to it",
  "3D000": "the database DATABASE_URL names doesn't exist: make it, empty, first",
  "42501": "the user in DATABASE_URL may not read it",
  "53300": "it has no connection to spare",
  "57P03": "it is still starting",
};

// Why the start asks at all, said the same after each way it couldn't.
const WHY =
  "Before this server makes its identity key, it asks your database whether a server already used it, as every account there belongs to that " +
  "server's key; it couldn't ask, so the start stops here and has made no key.";

/** The plain words for an answer that isn't the database's state: why the start stops, and what to change. Undefined for `new` and `used`. */
export function unansweredSaid(answer: OwnDatabaseAnswer): string | undefined {
  switch (answer.database) {
    case "unreachable":
      return (
        `Your database (DATABASE_URL) didn't answer (${answer.code === "none" ? "no error code" : answer.code}). ${WHY} ` +
        "Check that it is running and that this container reaches the address in DATABASE_URL. With DATABASE_TLS=verify, the default, it must " +
        "offer TLS with a certificate this server trusts; DATABASE_TLS=off is for a network that already encrypts. The next start asks again."
      );
    case "refused": {
      const said = REFUSED[answer.code];
      return (
        `Your database (DATABASE_URL) refused the connection (SQLSTATE ${answer.code}${said === undefined ? "" : `: ${said}`}). ${WHY} ` +
        "The next start asks again."
      );
    }
    case "misconfigured":
      return `${answer.variables.replaceAll(",", " and ")} can't be read as the backend reads them: ${answer.details}. ${WHY} Fix it and start again.`;
    default:
      return undefined;
  }
}
