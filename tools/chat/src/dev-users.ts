// `pnpm --filter @sylo/chat dev-users`: adds dev users to the local token file, a new token each, and with --dev-vars hands it to the local edge
// itself. It never prints a token, and never rewrites a file it can't read. Staging takes no dev tokens: its dev users sign in with `dev-key`.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { tokenFile } from "./tokens.ts";

export const HELP = `Usage:
  pnpm --filter @sylo/chat dev-users --env local <user id>...
  pnpm --filter @sylo/chat dev-users --env local --dev-vars [<user id>...]

Adds each user that isn't in ~/.sylo/dev-tokens-local.json yet, with a new token, and keeps every token already there. Prints the users,
never a token. With --dev-vars it writes the file into apps/edge/.dev.vars itself, as its DEV_TOKENS line, and leaves the other lines there
as they were. Only the local edge takes dev tokens: staging signs dev users in at its backend, with keys from dev-key --env staging.`;

/** The local edge's secrets, which `wrangler dev` reads and git ignores. */
export const DEV_VARS = fileURLToPath(new URL("../../../apps/edge/.dev.vars", import.meta.url));

// The edge Worker's rules for the secret: a user id is 1 to 64 of these characters, and the secret holds at most 256 tokens.
const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const TOKEN = /^[A-Za-z0-9_-]{32,256}$/;
const MAX_TOKENS = 256;
// 24 random bytes: 32 base64url characters, the shortest token the edge Worker takes.
const TOKEN_BYTES = 24;

export class DevUsersError extends Error {
  override readonly name = "DevUsersError";
}

export interface DevUsersRequest {
  readonly env: "local";
  readonly users: readonly string[];
  /** Write the token file into the local edge's `.dev.vars` too. */
  readonly devVars: boolean;
}

export function parseDevUsersArgs(argv: readonly string[]): DevUsersRequest | "help" {
  let parsed: ReturnType<typeof parseOptions>;
  try {
    parsed = parseOptions(argv);
  } catch (error) {
    throw new DevUsersError(error instanceof Error ? error.message : "couldn't read the arguments", { cause: error });
  }
  const { values, positionals } = parsed;
  if (values.help) {
    return "help";
  }
  if (values.env === "staging" || values.env === "dev") {
    throw new DevUsersError(`${values.env} takes no dev tokens: it signs dev users in at its backend, with keys from dev-key --env ${values.env}`);
  }
  if (values.env !== "local") {
    throw new DevUsersError("--env is local: only the local edge takes dev tokens");
  }
  if (positionals.length === 0 && !values["dev-vars"]) {
    throw new DevUsersError("name at least one user id to add");
  }
  const bad = positionals.find((user) => !USER_ID.test(user));
  if (bad !== undefined) {
    throw new DevUsersError(`${bad} isn't a user id: 1 to 64 letters, digits, - and _`);
  }
  return { env: "local", users: [...new Set(positionals)], devVars: values["dev-vars"] };
}

function parseOptions(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    allowPositionals: true,
    strict: true,
    options: { env: { type: "string" }, "dev-vars": { type: "boolean", default: false }, help: { type: "boolean", short: "h", default: false } },
  });
}

export interface DevUsersResult {
  readonly path: string;
  readonly added: readonly string[];
  readonly kept: readonly string[];
}

/** Adds the users missing from the env's token file and writes it back whole, through a temporary file so a failed write leaves the old one. */
export function addDevUsers(home: string, request: Pick<DevUsersRequest, "env" | "users">, newToken: () => string = randomToken): DevUsersResult {
  const path = tokenFile(home, request.env);
  const tokens = readTokens(path);
  const present = new Set(tokens.values());
  const added = request.users.filter((user) => !present.has(user));
  if (tokens.size + added.length > MAX_TOKENS) {
    throw new DevUsersError(`${path} would hold more than ${MAX_TOKENS} tokens, more than the edge Worker takes`);
  }
  for (const user of added) {
    let token = newToken();
    while (tokens.has(token)) {
      token = newToken();
    }
    tokens.set(token, user);
  }
  if (added.length > 0) {
    mkdirSync(dirname(path), { recursive: true });
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(Object.fromEntries(tokens), null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, path);
  }
  return { path, added, kept: request.users.filter((user) => present.has(user)) };
}

function randomToken(): string {
  return randomBytes(TOKEN_BYTES).toString("base64url");
}

export interface DevVarsWritten {
  readonly path: string;
  readonly users: number;
}

// An assignment of DEV_TOKENS as dotenv reads one, which is how wrangler reads .dev.vars.
const DEV_TOKENS_LINE = /^\s*(?:export\s+)?DEV_TOKENS\s*[=:]/;

/**
 * Sets the DEV_TOKENS line of `devVars` to the token file's JSON on one line, as the edge takes the secret: replaces the first such line, drops
 * any later one, or adds one, and keeps every other line and the file's line endings. Written through a temporary file, like the token file.
 */
export function writeDevVars(tokensPath: string, devVars: string): DevVarsWritten {
  const tokens = readTokens(tokensPath);
  if (tokens.size === 0) {
    throw new DevUsersError(`${tokensPath} holds no dev user yet: name one to add`);
  }
  const assignment = `DEV_TOKENS=${JSON.stringify(Object.fromEntries(tokens))}`;
  const before = readDevVars(devVars);
  const eol = before.includes("\r\n") ? "\r\n" : "\n";
  let isSet = false;
  const lines: string[] = [];
  for (const line of before.split(/(?<=\n)/)) {
    if (!DEV_TOKENS_LINE.test(line)) {
      lines.push(line);
    } else if (!isSet) {
      lines.push(`${assignment}${lineEnd(line) ?? eol}`);
      isSet = true;
    }
  }
  if (!isSet) {
    lines.push(`${before === "" || lineEnd(before) !== undefined ? "" : eol}${assignment}${eol}`);
  }
  const temporary = `${devVars}.${process.pid}.tmp`;
  writeFileSync(temporary, lines.join(""), { mode: 0o600 });
  renameSync(temporary, devVars);
  return { path: devVars, users: tokens.size };
}

function lineEnd(text: string): string | undefined {
  if (text.endsWith("\r\n")) {
    return "\r\n";
  }
  return text.endsWith("\n") ? "\n" : undefined;
}

/** The file as it is, or nothing when there's none yet. Worded without its text, which holds secrets. */
function readDevVars(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return "";
    }
    throw new DevUsersError(`couldn't read ${path}; nothing was changed`, { cause: error });
  }
}

/** The file's tokens, or none when there's no file. Anything else it can't take refuses, worded without the file's text, which holds tokens. */
function readTokens(path: string): Map<string, string> {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return new Map();
    }
    throw new DevUsersError(`couldn't read ${path}`, { cause: error });
  }
  const value = parseJson(text);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new DevUsersError(`${path} must hold a JSON object from each dev token to its user id; nothing was changed`);
  }
  const tokens = new Map<string, string>();
  for (const [token, user] of Object.entries(value)) {
    if (!TOKEN.test(token) || typeof user !== "string" || !USER_ID.test(user)) {
      throw new DevUsersError(`${path} holds an entry the edge Worker would refuse, which refuses the whole secret; nothing was changed`);
    }
    tokens.set(token, user);
  }
  return tokens;
}

// JSON.parse's errors quote the text around the fault, which here is a token: the error is dropped, never passed on.
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** What to tell the person: the users, and what was written to `.dev.vars` or how to write it. Never a token. */
export function report(result: DevUsersResult, written?: DevVarsWritten): string {
  const lines = [
    ...(result.added.length > 0 ? [`Added ${result.added.join(", ")} to ${result.path}.`] : []),
    ...(result.added.length === 0 && result.kept.length > 0 ? [`No user added: ${result.path} has them all.`] : []),
    ...(result.kept.length === 0 ? [] : [`Already there, tokens unchanged: ${result.kept.join(", ")}.`]),
  ];
  if (written !== undefined) {
    const users = written.users === 1 ? "1 dev user" : `${written.users} dev users`;
    return [...lines, `Wrote DEV_TOKENS, ${users}, to ${written.path}. Restart pnpm dev to take it.`].join("\n");
  }
  if (result.added.length === 0) {
    return lines.join("\n");
  }
  return [...lines, "", "Run it again with --dev-vars to write the file into apps/edge/.dev.vars as its DEV_TOKENS line, then restart pnpm dev."].join("\n");
}

function main(argv: readonly string[]): number {
  try {
    const request = parseDevUsersArgs(argv);
    if (request === "help") {
      process.stdout.write(`${HELP}\n`);
      return 0;
    }
    const result = addDevUsers(homedir(), request);
    const written = request.devVars ? writeDevVars(result.path, DEV_VARS) : undefined;
    process.stdout.write(`${report(result, written)}\n`);
    return 0;
  } catch (error) {
    if (error instanceof DevUsersError) {
      process.stderr.write(`dev-users: ${error.message}\n`);
      return 2;
    }
    throw error;
  }
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
