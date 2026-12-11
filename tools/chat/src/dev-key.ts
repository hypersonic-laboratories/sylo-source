// `pnpm --filter @sylo/chat dev-key`: makes a dev user's sign-in key for an environment whose backend signs people in, keeps it in
// ~/.sylo/dev-sign-in-<env>.json, and prints the public keys the backend's DEV_SIGN_IN_KEYS takes. It never prints a private key.
import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { DEV_NAME } from "@sylo/protocol/api/auth";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { ENVIRONMENTS, type Environment } from "./options.ts";
import { devKeyFile, diskFiles, ed25519PrivateKey, type Files, newDevKey, readObjectFile, SignInError } from "./sign-in.ts";

export const HELP = `Usage:
  pnpm --filter @sylo/chat dev-key --env local|staging|dev <dev user>...

Makes a sign-in key for each dev user that has none in ~/.sylo/dev-sign-in-<env>.json, keeps every key already there, and prints the
value of the backend's DEV_SIGN_IN_KEYS variable: every user's public key, which isn't a secret. Never prints a private key.`;

export interface DevKeyRequest {
  readonly env: Environment;
  readonly users: readonly string[];
}

export function parseDevKeyArgs(argv: readonly string[]): DevKeyRequest | "help" {
  let parsed: ReturnType<typeof parseOptions>;
  try {
    parsed = parseOptions(argv);
  } catch (error) {
    throw new SignInError(error instanceof Error ? error.message : "couldn't read the arguments", { cause: error });
  }
  const { values, positionals } = parsed;
  if (values.help) {
    return "help";
  }
  const env = ENVIRONMENTS.find((name) => name === values.env);
  if (env === undefined) {
    throw new SignInError("--env is local, staging or dev");
  }
  if (positionals.length === 0) {
    throw new SignInError("name at least one dev user");
  }
  const bad = positionals.find((user) => !DEV_NAME.test(user));
  if (bad !== undefined) {
    throw new SignInError(`${bad} isn't a dev user's name: 1 to 64 letters, digits, - and _`);
  }
  return { env, users: [...new Set(positionals)] };
}

function parseOptions(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    allowPositionals: true,
    strict: true,
    options: { env: { type: "string" }, help: { type: "boolean", short: "h", default: false } },
  });
}

export interface DevKeyResult {
  readonly path: string;
  readonly added: readonly string[];
  /** DEV_SIGN_IN_KEYS: every dev user's public key in the file, by name. */
  readonly publicKeys: Readonly<Record<string, string>>;
}

/** Adds keys for the users the file lacks, and answers every public key it then holds. A file it can't read is never rewritten. */
export function addDevKeys(home: string, request: DevKeyRequest, files: Files = diskFiles): DevKeyResult {
  const path = devKeyFile(home, request.env);
  const seeds = readObjectFile(files, path);
  const added = request.users.filter((user) => !Object.hasOwn(seeds, user));
  const next: Record<string, unknown> = { ...seeds };
  for (const user of added) {
    next[user] = encodeBase64url(newDevKey().seed);
  }
  const publicKeys: Record<string, string> = {};
  for (const [user, seedText] of Object.entries(next)) {
    const seed = typeof seedText === "string" ? Buffer.from(seedText, "base64url") : undefined;
    if (!DEV_NAME.test(user) || seed?.length !== 32 || seed.toString("base64url") !== seedText) {
      throw new SignInError(`${path} holds an entry that isn't a dev user's sign-in key; nothing was changed`);
    }
    const { x } = ed25519PrivateKey(seed).export({ format: "jwk" });
    publicKeys[user] = String(x);
  }
  if (added.length > 0) {
    files.writeText(path, `${JSON.stringify(next, null, 2)}\n`);
  }
  return { path, added, publicKeys };
}

/** What to tell the person: the users, and the variable's value with where it goes. Never a private key. */
export function report(result: DevKeyResult, env: Environment): string {
  const lines = [
    result.added.length === 0 ? `No key made: ${result.path} has them all.` : `Made a sign-in key for ${result.added.join(", ")} in ${result.path}.`,
  ];
  const value = JSON.stringify(result.publicKeys);
  const where =
    env === "local"
      ? "Give it to your local backend as DEV_SIGN_IN_KEYS."
      : `Set it as the variable DEV_SIGN_IN_KEYS on Railway's api service in the ${env} environment (it holds public keys only), then deploy.`;
  return [...lines, "", `DEV_SIGN_IN_KEYS=${value}`, "", where].join("\n");
}

function main(argv: readonly string[]): number {
  try {
    const request = parseDevKeyArgs(argv);
    if (request === "help") {
      process.stdout.write(`${HELP}\n`);
      return 0;
    }
    process.stdout.write(`${report(addDevKeys(homedir(), request), request.env)}\n`);
    return 0;
  } catch (error) {
    if (error instanceof SignInError) {
      process.stderr.write(`dev-key: ${error.message}\n`);
      return 2;
    }
    throw error;
  }
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
