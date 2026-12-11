// `pnpm --filter @sylo/tools keyrelease-secret`: makes one of the key-release Worker's secrets in the crypto core and hands it straight to the
// Worker, never to the screen: a generation's master secret (key release spec, rule 2), printing only that generation's public keys as the key
// set builds carry them (rule 4); or its service key for the backend (backend API spec, rule 104), printing only the public half. Staging and
// production get theirs through `wrangler secret put` on stdin; local, as a line of apps/keyrelease/.dev.vars, which git ignores.
import { type ChildProcess, type SpawnOptions, spawn } from "node:child_process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { type PnpmStart, pnpmStart, thisHost } from "./pnpm-start.ts";

export const HELP = `Usage:
  pnpm --filter @sylo/tools keyrelease-secret master --env <local|staging|production> --generation <n>
  pnpm --filter @sylo/tools keyrelease-secret service-key --env <local|staging|production> --name <key name>
  ... --env staging --worker sylo-keyrelease-<owner>     either, for an owner's dev environment's own Worker

master makes generation <n>'s master secret and puts it on the key-release Worker as MASTER_SECRET_<n>, after listing the Worker's secret
names: it refuses a generation the Worker already holds, or one it can't confirm is free (a new secret is a new generation). It prints that generation's key
set, {"env":...,"generations":[{"generation":<n>,"sign":...,"recipient":...,"kem":32,"lock":...}]}, which builds carry. service-key makes the
Worker's service key and puts it on the Worker as KEYRELEASE_SERVICE_KEY, <name>:<secret>; it prints {"<name>": "<public key>"} for the
backend's KEYRELEASE_SERVICE_KEYS. Neither ever prints a secret. Staging and production take the secret through wrangler, which needs
CLOUDFLARE_API_TOKEN (a temporary token for that Worker) and CLOUDFLARE_ACCOUNT_ID set; local writes it into apps/keyrelease/.dev.vars.
--worker puts it on an owner's dev Worker (docs/ops/dev-environment.md) instead of staging's, with wrangler's own sign-in; its key set is named
staging, as everything in a dev environment runs as staging, and goes in ~/.sylo/dev-env.json as keySet.`;

/** The local Worker's secrets, which `wrangler dev` reads and git ignores. */
export const DEV_VARS = fileURLToPath(new URL("../../apps/keyrelease/.dev.vars", import.meta.url));
const WORKER_DIR = fileURLToPath(new URL("../../apps/keyrelease/", import.meta.url));
const ENVIRONMENTS = ["local", "staging", "production"] as const;
const KEY_NAME = /^[A-Za-z0-9_-]{1,64}$/;
/** An owner's dev key-release Worker (tools/src/dev-env/config.ts): never staging's `sylo-cloud-keyrelease-staging` or production's. */
const OWNER_WORKER = /^sylo-keyrelease-[a-z][a-z0-9]{1,20}$/;
const MAX_GENERATION = 4_294_967_295;

type Environment = (typeof ENVIRONMENTS)[number];

export class KeyreleaseSecretError extends Error {
  override readonly name = "KeyreleaseSecretError";
}

export type SecretRequest = (
  | { readonly kind: "master"; readonly env: Environment; readonly generation: number }
  | { readonly kind: "service-key"; readonly env: Environment; readonly name: string }
) & { readonly worker?: string };

export function parseSecretArgs(argv: readonly string[]): SecretRequest | "help" {
  let parsed: ReturnType<typeof parseOptions>;
  try {
    parsed = parseOptions(argv);
  } catch (error) {
    throw new KeyreleaseSecretError(error instanceof Error ? error.message : "couldn't read the arguments", { cause: error });
  }
  const { values, positionals } = parsed;
  if (values.help) {
    return "help";
  }
  const env = ENVIRONMENTS.find((name) => name === values.env);
  if (env === undefined) {
    throw new KeyreleaseSecretError("--env is local, staging or production");
  }
  const worker = workerOf(values.worker, env);
  const [kind, ...rest] = positionals;
  if (rest.length > 0) {
    throw new KeyreleaseSecretError(`unexpected arguments: ${rest.join(" ")}`);
  }
  if (kind === "master") {
    return { kind, env, generation: generationOf(values.generation), ...worker };
  }
  if (kind === "service-key") {
    return { kind, env, name: keyNameOf(values.name), ...worker };
  }
  throw new KeyreleaseSecretError("say master or service-key");
}

function workerOf(text: string | undefined, env: Environment): { readonly worker?: string } {
  if (text === undefined) {
    return {};
  }
  if (env !== "staging" || !OWNER_WORKER.test(text)) {
    throw new KeyreleaseSecretError("--worker is an owner's dev Worker, sylo-keyrelease-<owner>, with --env staging");
  }
  return { worker: text };
}

function generationOf(text: string | undefined): number {
  const generation = Number(text);
  if (!/^[1-9][0-9]{0,9}$/.test(text ?? "") || generation > MAX_GENERATION) {
    throw new KeyreleaseSecretError("--generation is a number from 1 to 4294967295: one more than the newest the Worker holds");
  }
  return generation;
}

function keyNameOf(text: string | undefined): string {
  if (text === undefined || !KEY_NAME.test(text)) {
    throw new KeyreleaseSecretError("--name is 1 to 64 letters, digits, - and _, such as keyrelease-2026-10");
  }
  return text;
}

function parseOptions(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    allowPositionals: true,
    strict: true,
    options: {
      env: { type: "string" },
      generation: { type: "string" },
      name: { type: "string" },
      worker: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
}

/** Puts one secret on the Worker of `env`, or on the owner's dev Worker `worker`, its value never on a command line or the screen. */
export type PutSecret = (env: Environment, name: string, value: string, worker?: string) => Promise<void>;

/** What a run prints: public keys only. */
export type Printed = Readonly<Record<string, unknown>>;

/** The names of the secrets the Worker of `env`, or the owner's dev Worker `worker`, holds now; rejects when it can't tell. */
export type ListSecrets = (env: Environment, worker?: string) => Promise<readonly string[]>;

// A generation's master secret is never replaced: every deposit sealed to the first one would stop opening. So the name must be seen free
// before anything is made, and a listing that fails is a refusal too. There is no way to force it.
async function refuseTakenGeneration(request: Extract<SecretRequest, { kind: "master" }>, name: string, list: ListSecrets): Promise<void> {
  let names: readonly string[];
  try {
    names = await list(request.env, request.worker);
  } catch (error) {
    const why = error instanceof Error ? error.message : "the listing failed";
    throw new KeyreleaseSecretError(`couldn't confirm generation ${request.generation} is free (${why}); nothing was made`, { cause: error });
  }
  if (names.includes(name)) {
    throw new KeyreleaseSecretError(
      `the Worker already holds ${name}. If its key set was ever published (merged, or carried by any build), never replace it: everything ` +
        `sealed to it would become unopenable, and a new secret is a new generation number. ${NEVER_PUBLISHED}`,
    );
  }
}

const NEVER_PUBLISHED =
  "If its key set was never published (a run that failed before printing it), nothing is sealed to it: delete that Worker secret by hand " +
  "(pnpm exec wrangler secret delete, from apps/keyrelease) and run this again, or take the next generation number.";

/** A `wrangler secret put` that started and did not end well: the Worker may hold the secret or not. */
export class PutFailed extends KeyreleaseSecretError {}

function strandedGeneration(name: string, failure: PutFailed): KeyreleaseSecretError {
  return new KeyreleaseSecretError(
    `${failure.message}. The Worker may or may not now hold ${name}, and its public keys were not printed. List its secret names ` +
      `(pnpm exec wrangler secret list, from apps/keyrelease). If ${name} is there, this run's key set is lost with it. ${NEVER_PUBLISHED}`,
    { cause: failure },
  );
}

/**
 * Makes the secret `request` names in the core, puts it with `put`, and answers what to print. The secret is wiped once put. A master secret
 * is made only once `list` shows its generation free on the Worker.
 */
export async function makeSecret(crypto: SyloCrypto, request: SecretRequest, put: PutSecret, list: ListSecrets): Promise<Printed> {
  if (request.kind === "master") {
    const name = `MASTER_SECRET_${request.generation}`;
    await refuseTakenGeneration(request, name, list);
    const { master, keyRelease } = crypto.createKeyRelease();
    try {
      await put(request.env, name, encodeBase64url(master), request.worker).catch((error: unknown) => {
        throw error instanceof PutFailed ? strandedGeneration(name, error) : error;
      });
      const generation = {
        generation: request.generation,
        sign: encodeBase64url(keyRelease.signPk),
        recipient: encodeBase64url(keyRelease.recipientPk),
        kem: 32,
        lock: encodeBase64url(keyRelease.lockPk),
      };
      return { env: request.env, generations: [generation] };
    } finally {
      master.fill(0);
      keyRelease.drop();
    }
  }
  const { secret, publicKey } = crypto.createServiceKey();
  try {
    await put(request.env, "KEYRELEASE_SERVICE_KEY", `${request.name}:${encodeBase64url(secret)}`, request.worker);
    return { [request.name]: encodeBase64url(publicKey) };
  } finally {
    secret.fill(0);
  }
}

/**
 * The `wrangler secret put` command for one secret, which never carries its value: through the pnpm that started this run, not the one on PATH,
 * which on Windows is a .cmd shim that can't be spawned without a shell.
 */
export function wranglerPutCommand(pnpm: PnpmStart | undefined, env: Environment, name: string, worker?: string): { file: string; args: string[] } {
  return wranglerSecretCommand(pnpm, ["put", name], env, worker);
}

/** The `wrangler secret list` command for the Worker, whose JSON output names its secrets and never holds a value. */
export function wranglerListCommand(pnpm: PnpmStart | undefined, env: Environment, worker?: string): { file: string; args: string[] } {
  return wranglerSecretCommand(pnpm, ["list", "--format", "json"], env, worker);
}

function wranglerSecretCommand(pnpm: PnpmStart | undefined, verb: readonly string[], env: Environment, worker?: string): { file: string; args: string[] } {
  if (pnpm === undefined) {
    throw new KeyreleaseSecretError("run this through pnpm (pnpm --filter @sylo/tools keyrelease-secret), which it uses to run wrangler");
  }
  const target = worker === undefined ? ["--env", env] : ["--name", worker];
  return { file: pnpm.file, args: [...pnpm.prefixArgs, "exec", "wrangler", "secret", ...verb, ...target] };
}

/** The secret names in `wrangler secret list --format json`'s output, a JSON array of `{ name }`; throws on anything else. */
export function secretNames(output: string): readonly string[] {
  let listed: unknown;
  try {
    listed = JSON.parse(output);
  } catch (error) {
    throw new KeyreleaseSecretError("wrangler's list of the Worker's secrets isn't JSON", { cause: error });
  }
  if (!Array.isArray(listed)) {
    throw new KeyreleaseSecretError("wrangler's list of the Worker's secrets isn't a list");
  }
  return listed.map((entry: unknown) => {
    const name = typeof entry === "object" && entry !== null && "name" in entry ? entry.name : undefined;
    if (typeof name !== "string" || name === "") {
      throw new KeyreleaseSecretError("wrangler's list of the Worker's secrets has an entry with no name");
    }
    return name;
  });
}

/** What starts wrangler: the pnpm to run it through, and the spawn that starts a child. */
export interface Wrangler {
  readonly pnpm: PnpmStart | undefined;
  readonly spawn: (file: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
}

function thisWrangler(): Wrangler {
  return { pnpm: pnpmStart(process.env.npm_execpath, thisHost()), spawn };
}

/** Staging's or production's Worker: the names `wrangler secret list` prints, read here and never passed on; its other output goes to stderr. */
function wranglerList(wrangler: Wrangler, env: Environment, worker?: string): Promise<readonly string[]> {
  return new Promise((resolve, reject) => {
    const { file, args } = wranglerListCommand(wrangler.pnpm, env, worker);
    const child = wrangler.spawn(file, args, { cwd: WORKER_DIR, stdio: ["ignore", "pipe", 2] });
    const chunks: Buffer[] = [];
    child.stdout?.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new KeyreleaseSecretError(`wrangler secret list failed (exit ${code})`));
        return;
      }
      try {
        resolve(secretNames(Buffer.concat(chunks).toString("utf8")));
      } catch (error) {
        reject(error);
      }
    });
  });
}

/** A developer's own `.dev.vars` is remade at will (the local test rigs do), so nothing is ever taken there. */
export function listSecrets(wrangler: () => Wrangler = thisWrangler): ListSecrets {
  return (env, worker) => (env === "local" ? Promise.resolve([]) : wranglerList(wrangler(), env, worker));
}

/** Staging's or production's Worker: `wrangler secret put` reading the value from stdin, its own output sent to stderr, not the output. */
function wranglerPut(wrangler: Wrangler, env: Environment, name: string, value: string, worker?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const { file, args } = wranglerPutCommand(wrangler.pnpm, env, name, worker);
    const failed = (why: string): void => reject(new PutFailed(`wrangler secret put ${name} --env ${env} failed (${why})`));
    const child = wrangler.spawn(file, args, { cwd: WORKER_DIR, stdio: ["pipe", 2, 2] });
    child.on("error", (error) => failed(error.message));
    child.on("exit", (code) => (code === 0 ? resolve() : failed(`exit ${code}`)));
    // Without a listener, a wrangler that dies before reading stdin is an uncaught EPIPE, which would skip the caller's wipe of the secret.
    child.stdin?.on("error", (error) => failed(`its input closed: ${error.message}`));
    child.stdin?.end(value);
  });
}

/** The local Worker's `.dev.vars`, with `name`'s line replaced or added and every other line kept; written whole, then moved into place. */
export function devVarsPut(path: string, name: string, value: string): void {
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
  const lines = text.split("\n").filter((line) => line !== "" && !line.startsWith(`${name}=`));
  writeFileSync(`${path}.new`, `${[...lines, `${name}=${value}`].join("\n")}\n`, { mode: 0o600 });
  renameSync(`${path}.new`, path);
}

export function putSecret(devVars: string, wrangler: () => Wrangler = thisWrangler): PutSecret {
  return (env, name, value, worker) => {
    if (env === "local") {
      devVarsPut(devVars, name, value);
      return Promise.resolve();
    }
    return wranglerPut(wrangler(), env, name, value, worker);
  };
}

if (import.meta.main) {
  try {
    const request = parseSecretArgs(process.argv.slice(2));
    if (request === "help") {
      process.stdout.write(`${HELP}\n`);
    } else {
      // The instance checks no chain, so the environment it's made for changes nothing here; the keys are the same kind in every one.
      const crypto = SyloCrypto.instantiate(await loadModule(), { environment: "local" });
      const printed = await makeSecret(crypto, request, putSecret(DEV_VARS), listSecrets());
      crypto.dropAll();
      process.stdout.write(`${JSON.stringify(printed)}\n`);
    }
  } catch (error) {
    process.stderr.write(`keyrelease-secret: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = error instanceof KeyreleaseSecretError ? 2 : 1;
  }
}
