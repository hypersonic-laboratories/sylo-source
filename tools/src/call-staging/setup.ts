// `pnpm call:staging`: puts phone calls in place on staging, once the Telnyx account's owner has made the account, the numbers, the Voice API
// app and the two keys (docs/ops/phone.md). It makes our own secrets when they are missing, checks the Integration Secret is in Telnyx, makes
// or updates the assistant and checks it keeps nothing, puts the five Worker secrets on staging's edge from stdin, and writes the vars into
// apps/edge/wrangler.jsonc for a pull request. `--check` changes nothing and says what is in place; `--dry-run` says what a run would do.
//
// Staging only: any other environment is refused before anything is read, and every command it runs names staging itself. No secret is
// ever printed: values pass only to a child's stdin or environment, and whatever a child prints is passed through `redact` first.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { STAGING_EDGE_ORIGIN } from "@sylo/protocol/deployments";
import { NOTE_FILES, newSecret, SECRET_FILES, type SecretFile, SecretFolder } from "./secrets.ts";
import { CALL_VARS, type CallVars, type HeldVars, readStagingVars, STAGING_ENVIRONMENTS, VarsError, withStagingVars } from "./vars.ts";

/** The one environment this runs against, the Worker's name there, and its origin. */
export const ENVIRONMENT = "staging";
export const WORKER = "sylo-edge-staging";
export const ORIGIN = STAGING_EDGE_ORIGIN;

export const HELP = `Usage:
  pnpm call:staging [--connection <app id>] [--assistant <id>] [--no-vars]
  pnpm call:staging --check
  pnpm call:staging --dry-run

Puts phone calls in place on staging (docs/ops/phone.md): makes llm-secret, call-token-key and drain-token in
~/.config/sylo-app/telnyx when they are missing; checks Telnyx holds the Integration Secret sylo-call-llm; makes or
updates the assistant and checks it keeps nothing; puts TELNYX_API_KEY, TELNYX_PUBLIC_KEY, TELNYX_LLM_SECRET,
CALL_TOKEN_KEY and CALL_DRAIN_TOKEN on ${WORKER} with wrangler, from stdin; and writes TELNYX_CONNECTION_ID,
TELNYX_ASSISTANT_ID, CALL_EDGE_ORIGIN and CALL_NUMBERS into apps/edge/wrangler.jsonc's staging environments.

  --connection  the Voice API application's id (kept in the folder, so later runs need no flag)
  --assistant   update this assistant instead of the one kept in the folder, or a new one
  --no-vars     leave apps/edge/wrangler.jsonc as it is
  --check       change nothing: say what is in place, and exit 1 if anything isn't
  --dry-run     change nothing and run nothing: say what a run would do
  --env         staging, the only environment this takes

Cloudflare: CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID from this shell, else from ~/.config/sylo-app/cloudflare.env.
Nothing any file holds is ever printed. Exit codes: 0 done; 1 a step failed or something isn't in place; 2 bad arguments.`;

/** A command to run: never through a shell, with exactly the environment given, and what to write to its stdin. */
export interface Command {
  readonly program: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly stdin?: string;
}

export interface Ran {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface SetupIo {
  readonly home: string;
  /** The checkout's root: apps/edge/wrangler.jsonc and the pnpm scripts are under it. */
  readonly repo: string;
  readonly environ: Readonly<Record<string, string | undefined>>;
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  readonly run: (command: Command) => Promise<Ran>;
  readonly fetch: (url: string, init?: RequestInit) => Promise<Response>;
  readonly random: (bytes: number) => Uint8Array;
}

export type Mode = "setup" | "check" | "dry-run";

export interface Options {
  readonly mode: Mode;
  readonly connection?: string;
  readonly assistant?: string;
  readonly vars: boolean;
}

export const exitCodes = { done: 0, failed: 1, usage: 2 } as const;

const TELNYX_ID = /^[A-Za-z0-9_-]{1,128}$/u;
const LLM_SECRET = SECRET_FILES.find((each) => each.file === "llm-secret") as SecretFile;

type Parsed = ReturnType<typeof parse>["values"];

/** Why the flags can't be taken together or as given, if they can't. */
function flagProblem(values: Parsed): string | undefined {
  if (values.env !== undefined && values.env !== ENVIRONMENT) {
    return `Refused: this sets up ${ENVIRONMENT} only, never ${JSON.stringify(values.env)}. Production is set up by its owner.`;
  }
  if (values.check === true && values["dry-run"] === true) {
    return `--check and --dry-run are two ways of changing nothing: take one.\n\n${HELP}`;
  }
  const flags = [
    ["--connection", values.connection],
    ["--assistant", values.assistant],
  ] as const;
  const bad = flags.find(([, value]) => value !== undefined && !TELNYX_ID.test(value));
  return bad === undefined ? undefined : `${bad[0]} takes a Telnyx id: letters, digits, - and _.`;
}

function modeOf(values: Parsed): Mode {
  if (values.check === true) {
    return "check";
  }
  return values["dry-run"] === true ? "dry-run" : "setup";
}

/** The command line as options, or what to say and the exit code. Any environment but staging is refused here, before anything is read. */
export function optionsOf(argv: readonly string[]): Options | { readonly exit: number; readonly text: string } {
  let parsed: Parsed;
  try {
    parsed = parse(argv).values;
  } catch (error) {
    return { exit: exitCodes.usage, text: `${error instanceof Error ? error.message : "couldn't read the arguments"}\n\n${HELP}` };
  }
  if (parsed.help === true) {
    return { exit: exitCodes.done, text: HELP };
  }
  const problem = flagProblem(parsed);
  if (problem !== undefined) {
    return { exit: exitCodes.usage, text: problem };
  }
  return {
    mode: modeOf(parsed),
    vars: parsed["no-vars"] !== true,
    ...(parsed.connection === undefined ? {} : { connection: parsed.connection }),
    ...(parsed.assistant === undefined ? {} : { assistant: parsed.assistant }),
  };
}

function parse(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    options: {
      env: { type: "string" },
      connection: { type: "string" },
      assistant: { type: "string" },
      "no-vars": { type: "boolean" },
      check: { type: "boolean" },
      "dry-run": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
    allowPositionals: false,
  });
}

/** `text` with every secret in `secrets` replaced, so nothing a child echoes back can show one. Values under 8 characters are no secret here. */
export function redact(text: string, secrets: readonly string[]): string {
  let safe = text;
  for (const secret of secrets.filter((each) => each.length >= 8).sort((a, b) => b.length - a.length)) {
    safe = safe.split(secret).join("[redacted]");
  }
  return safe;
}

/** CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID as ~/.config/sylo-app/cloudflare.env holds them, if it does. */
function cloudflareFile(home: string): Partial<Record<"CLOUDFLARE_API_TOKEN" | "CLOUDFLARE_ACCOUNT_ID", string>> {
  const found: Partial<Record<"CLOUDFLARE_API_TOKEN" | "CLOUDFLARE_ACCOUNT_ID", string>> = {};
  let text: string;
  try {
    text = readFileSync(join(home, ".config", "sylo-app", "cloudflare.env"), "utf8");
  } catch {
    return found;
  }
  for (const line of text.split("\n")) {
    const [, name, value] = line.match(/^\s*(?:export\s+)?(CLOUDFLARE_API_TOKEN|CLOUDFLARE_ACCOUNT_ID)=["']?([^"'\s]+)["']?\s*$/u) ?? [];
    if ((name === "CLOUDFLARE_API_TOKEN" || name === "CLOUDFLARE_ACCOUNT_ID") && value !== undefined) {
      found[name] = value;
    }
  }
  return found;
}

/** The Cloudflare credentials wrangler runs with: this shell's, else the file's. Undefined without both. */
export function cloudflareCredentials(io: Pick<SetupIo, "environ" | "home">): { readonly token: string; readonly account: string } | undefined {
  const file = cloudflareFile(io.home);
  const token = io.environ.CLOUDFLARE_API_TOKEN || file.CLOUDFLARE_API_TOKEN;
  const account = io.environ.CLOUDFLARE_ACCOUNT_ID || file.CLOUDFLARE_ACCOUNT_ID;
  return token !== undefined && account !== undefined ? { token, account } : undefined;
}

/** A child's environment: this shell's without any Telnyx or Cloudflare secret, plus exactly what that child needs. */
function childEnv(environ: SetupIo["environ"], add: Readonly<Record<string, string>>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(environ)) {
    if (value !== undefined && !/^(TELNYX_|CLOUDFLARE_API_TOKEN$|CALL_TOKEN_KEY$|CALL_DRAIN_TOKEN$)/u.test(name)) {
      env[name] = value;
    }
  }
  return { ...env, ...add };
}

/** What a check found: a line saying it, and whether it holds. */
interface Finding {
  readonly ok: boolean;
  readonly line: string;
}

class Run {
  readonly io: SetupIo;
  readonly options: Options;
  readonly folder: SecretFolder;
  /** Every secret value read or made, for `redact`. */
  readonly #secrets: string[] = [];
  readonly findings: Finding[] = [];

  constructor(io: SetupIo, options: Options) {
    this.io = io;
    this.options = options;
    this.folder = new SecretFolder(io.home);
  }

  say(line: string): void {
    this.io.out(redact(line, this.#secrets));
  }

  warn(line: string): void {
    this.io.err(redact(line, this.#secrets));
  }

  found(ok: boolean, line: string): boolean {
    this.findings.push({ ok, line });
    this.say(`${ok ? "ok  " : "NO  "} ${line}`);
    return ok;
  }

  keep(value: string): string {
    this.#secrets.push(value);
    return value;
  }

  /** Runs a child and prints only what it said, redacted, when it failed. */
  async run(what: string, command: Command): Promise<Ran | undefined> {
    const ran = await this.io.run(command);
    if (ran.code !== 0) {
      this.warn(`${what} failed (exit ${ran.code}):`);
      for (const line of `${ran.stdout}\n${ran.stderr}`.trim().split("\n").slice(-20)) {
        this.warn(`  ${line}`);
      }
      return undefined;
    }
    return ran;
  }

  get wranglerPath(): string {
    return join(this.io.repo, "apps", "edge", "wrangler.jsonc");
  }

  /** `pnpm call:provision` with the API key in its environment alone. */
  provision(apiKey: string, args: readonly string[]): Command {
    return {
      program: "pnpm",
      args: ["call:provision", "--origin", ORIGIN, ...args],
      cwd: this.io.repo,
      env: childEnv(this.io.environ, { TELNYX_API_KEY: apiKey }),
    };
  }

  /** `wrangler` on staging's edge, with the Cloudflare credentials in its environment alone. */
  wrangler(credentials: { readonly token: string; readonly account: string }, args: readonly string[], stdin?: string): Command {
    return {
      program: "pnpm",
      args: ["exec", "wrangler", ...args, "--env", ENVIRONMENT],
      cwd: join(this.io.repo, "apps", "edge"),
      env: childEnv(this.io.environ, {
        CLOUDFLARE_API_TOKEN: credentials.token,
        CLOUDFLARE_ACCOUNT_ID: credentials.account,
        WRANGLER_SEND_METRICS: "false",
      }),
      ...(stdin === undefined ? {} : { stdin }),
    };
  }
}

/** Reads each secret file, keeping good values for redaction; answers them by file, and a line for each problem. */
function readSecrets(run: Run): { readonly values: Map<string, string>; readonly missing: SecretFile[]; readonly problems: string[] } {
  const values = new Map<string, string>();
  const missing: SecretFile[] = [];
  const problems: string[] = [];
  for (const secret of SECRET_FILES) {
    const read = run.folder.read(secret);
    if (read.state === "ok") {
      values.set(secret.file, run.keep(read.value));
    } else if (read.state === "missing") {
      missing.push(secret);
    } else {
      problems.push(`${secret.file} ${read.problem}`);
    }
  }
  return { values, missing, problems };
}

/** The vars both staging environments agree on, or why they don't. */
function agreedVars(text: string): { readonly vars: HeldVars } | { readonly problem: string } {
  try {
    const held = readStagingVars(text);
    const [first, second] = STAGING_ENVIRONMENTS.map((environment) => JSON.stringify(held[environment]));
    return first === second ? { vars: held.staging } : { problem: "the staging and staging-keyrelease environments hold different phone vars" };
  } catch (error) {
    return { problem: error instanceof VarsError ? error.message : "apps/edge/wrangler.jsonc doesn't read" };
  }
}

/** Runs the setup, the check or the dry run to its exit code. */
export async function runSetup(io: SetupIo, options: Options): Promise<number> {
  const run = new Run(io, options);
  if (!run.folder.exists()) {
    run.warn(`${run.folder.dir} doesn't exist: the Telnyx account's owner makes it when saving the two keys (docs/ops/phone.md).`);
    return exitCodes.failed;
  }
  switch (options.mode) {
    case "dry-run":
      return dryRun(run);
    case "check":
      return check(run);
    default:
      return setup(run);
  }
}

/** What the dry run says of the folder and its files: what would be tightened or made, and what would stop a run. */
function planFiles(run: Run): boolean {
  if (run.folder.looseFolder()) {
    run.say(`- would make ${run.folder.dir} readable by you alone (700)`);
  }
  let stops = false;
  for (const each of SECRET_FILES) {
    const read = run.folder.read(each);
    if (read.state === "ok") {
      run.keep(read.value);
      if (read.loose) {
        run.say(`- would make ${each.file} readable by you alone (600)`);
      }
    } else if (read.state === "bad") {
      run.say(`- stops here: ${each.file} ${read.problem}`);
      stops = true;
    } else if (each.source === "owner") {
      run.say(`- stops here: ${each.file} is missing; the Telnyx account's owner saves it from the portal`);
      stops = true;
    } else {
      run.say(`- would make ${each.file}: 32 random bytes, base64url, readable by you alone`);
    }
  }
  if (run.folder.read(LLM_SECRET).state === "missing") {
    run.say("- would then stop, for the owner to add llm-secret to Telnyx as the Integration Secret sylo-call-llm");
  }
  return !stops;
}

function dryRun(run: Run): number {
  run.say(`Dry run against ${ENVIRONMENT} (${WORKER}, ${ORIGIN}): nothing is changed or run.`);
  const filesFit = planFiles(run);
  const connection = run.options.connection ?? run.folder.note(NOTE_FILES.connection);
  run.say(connection === undefined ? "- stops here: no Voice API app id; give it with --connection" : `- the Voice API app: ${connection}`);
  run.say(cloudflareCredentials(run.io) === undefined ? "- stops here: no Cloudflare token" : "- Cloudflare: a token is set (not shown)");
  run.say(`- would run: pnpm call:provision --origin ${ORIGIN} --line ${connection ?? "<app id>"} (TELNYX_API_KEY from api-key, in its environment only)`);
  const assistant = run.options.assistant ?? run.folder.note(NOTE_FILES.assistant);
  const provisioning = assistant === undefined ? " (makes the assistant)" : ` --assistant ${assistant} (updates it)`;
  run.say(`- would run: pnpm call:provision --origin ${ORIGIN}${provisioning}, then --verify`);
  for (const each of SECRET_FILES) {
    run.say(`- would put ${each.binding} on ${WORKER}: pnpm exec wrangler secret put ${each.binding} --env ${ENVIRONMENT}, the value on stdin`);
  }
  run.say(
    run.options.vars
      ? `- would write ${CALL_VARS.join(", ")} into apps/edge/wrangler.jsonc's staging environments, CALLS left as it is`
      : "- would leave apps/edge/wrangler.jsonc as it is (--no-vars)",
  );
  return filesFit ? exitCodes.done : exitCodes.failed;
}

/**
 * The secrets ready to go on, or the exit code once the run has said why it stops: a file to fix or the owner's two missing (a failure), or
 * llm-secret just made, which the owner puts in Telnyx before anything else can go on (done for now).
 */
function preparedSecrets(run: Run): { readonly values: ReadonlyMap<string, string> } | { readonly exit: number } {
  const tightened = run.folder.tighten();
  if (tightened.length > 0) {
    run.say(`Made readable by you alone: ${tightened.join(", ")}.`);
  }
  const first = readSecrets(run);
  for (const problem of first.problems) {
    run.warn(problem);
  }
  const owners = first.missing.filter((each) => each.source === "owner");
  if (owners.length > 0) {
    run.warn(`Missing: ${owners.map((each) => each.file).join(", ")}. The Telnyx account's owner saves them from the portal (docs/ops/phone.md).`);
  }
  if (first.problems.length > 0 || owners.length > 0) {
    return { exit: exitCodes.failed };
  }
  for (const each of first.missing) {
    run.folder.write(each, run.keep(newSecret(run.io.random)));
    run.say(`Made ${each.file} (32 random bytes, readable by you alone).`);
  }
  if (first.missing.some((each) => each.file === "llm-secret")) {
    run.say("Next: the Telnyx account's owner adds llm-secret as the Integration Secret sylo-call-llm (docs/ops/phone.md), then run this again.");
    return { exit: exitCodes.done };
  }
  return { values: readSecrets(run).values };
}

/** The app's pool, once Telnyx says it holds the Integration Secret. */
async function appPool(run: Run, apiKey: string, connection: string): Promise<string | undefined> {
  const line = await run.run("Reading the Voice API app", run.provision(apiKey, ["--line", connection]));
  const pool = line?.stdout.match(/^CALL_NUMBERS=(\S+)$/mu)?.[1];
  if (line === undefined || pool === undefined || !/^Integration Secret sylo-call-llm: found$/mu.test(line.stdout)) {
    run.warn("The Integration Secret sylo-call-llm must be in Telnyx, holding llm-secret, and the app must have its numbers (docs/ops/phone.md).");
    return undefined;
  }
  run.say(`The app's numbers: CALL_NUMBERS=${pool}; the Integration Secret is in Telnyx.`);
  return pool;
}

/** The assistant made or updated, then read back and checked: its id, or undefined when either step failed. */
async function provisioned(run: Run, apiKey: string): Promise<string | undefined> {
  const existing = run.options.assistant ?? run.folder.note(NOTE_FILES.assistant);
  const made = await run.run("Provisioning the assistant", run.provision(apiKey, existing === undefined ? [] : ["--assistant", existing]));
  const assistant = made?.stdout.match(/^(?:Made|Updated) the assistant: ([A-Za-z0-9_-]{1,128})$/mu)?.[1];
  if (assistant === undefined) {
    return undefined;
  }
  run.folder.writeNote(NOTE_FILES.assistant, assistant);
  if ((await run.run("Checking the assistant", run.provision(apiKey, ["--assistant", assistant, "--verify"]))) === undefined) {
    return undefined;
  }
  run.say(`The assistant ${assistant} keeps nothing: retention off, recording off, our model route.`);
  return assistant;
}

/** The vars written into both staging environments, or printed for the operator with `--no-vars`. */
function writeVars(run: Run, vars: CallVars): void {
  if (run.options.vars) {
    const before = readFileSync(run.wranglerPath, "utf8");
    const after = withStagingVars(before, vars);
    if (after !== before) {
      writeFileSync(run.wranglerPath, after);
    }
    run.say(`${after === before ? "Already in" : "Wrote into"} apps/edge/wrangler.jsonc, both staging environments:`);
  } else {
    run.say("Set these in apps/edge/wrangler.jsonc, both staging environments:");
  }
  for (const name of CALL_VARS) {
    run.say(`  "${name}": "${vars[name]}",`);
  }
}

async function setup(run: Run): Promise<number> {
  const prepared = preparedSecrets(run);
  if ("exit" in prepared) {
    return prepared.exit;
  }
  const { values } = prepared;
  const apiKey = values.get("api-key") ?? "";
  const connection = run.options.connection ?? run.folder.note(NOTE_FILES.connection);
  if (connection === undefined) {
    run.warn("Give the Voice API application's id with --connection <id>: Telnyx shows it on the app's page. It isn't a secret.");
    return exitCodes.failed;
  }
  run.folder.writeNote(NOTE_FILES.connection, connection);
  const credentials = cloudflareCredentials(run.io);
  if (credentials === undefined) {
    run.warn("No Cloudflare token: set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID, or put them in ~/.config/sylo-app/cloudflare.env.");
    return exitCodes.failed;
  }
  run.keep(credentials.token);
  const pool = await appPool(run, apiKey, connection);
  const assistant = pool === undefined ? undefined : await provisioned(run, apiKey);
  if (pool === undefined || assistant === undefined) {
    return exitCodes.failed;
  }
  for (const each of SECRET_FILES) {
    if ((await run.run(`Putting ${each.binding}`, run.wrangler(credentials, ["secret", "put", each.binding], values.get(each.file) ?? ""))) === undefined) {
      return exitCodes.failed;
    }
    run.say(`Put ${each.binding} on ${WORKER}.`);
  }
  writeVars(run, { TELNYX_CONNECTION_ID: connection, TELNYX_ASSISTANT_ID: assistant, CALL_EDGE_ORIGIN: ORIGIN, CALL_NUMBERS: pool });
  run.say("Next: merge that change in a pull request; once staging has deployed it, `pnpm call:staging --check`, then set CALLS to on (docs/ops/phone.md).");
  return exitCodes.done;
}

/** The folder and its files, each found in shape and owner-only, or not; the good values kept for the checks that use them. */
function checkFiles(run: Run): ReadonlyMap<string, string> {
  run.found(!run.folder.looseFolder(), `${run.folder.dir} is readable by you alone`);
  const values = new Map<string, string>();
  for (const each of SECRET_FILES) {
    const read = run.folder.read(each);
    if (read.state === "ok") {
      values.set(each.file, run.keep(read.value));
      run.found(!read.loose, `${each.file} is in shape${read.loose ? ", but others can read it" : ""}`);
    } else {
      run.found(false, read.state === "missing" ? `${each.file} is missing` : `${each.file} ${read.problem}`);
    }
  }
  return values;
}

/** The phone vars of both staging environments, found set and agreeing. */
function checkVars(run: Run): HeldVars {
  const agreed = agreedVars(readFileSync(run.wranglerPath, "utf8"));
  if ("problem" in agreed) {
    run.found(false, agreed.problem);
    return {};
  }
  const { vars } = agreed;
  for (const name of CALL_VARS) {
    run.found(vars[name] !== undefined, `apps/edge/wrangler.jsonc sets ${name}${vars[name] === undefined ? "" : ` (${vars[name]})`}`);
  }
  run.found(vars.CALL_EDGE_ORIGIN === undefined || vars.CALL_EDGE_ORIGIN === ORIGIN, `CALL_EDGE_ORIGIN is ${ORIGIN}`);
  const said = { on: "", testers: ": calls are the CALL_TEST_ACCOUNTS accounts' alone" }[vars.CALLS ?? ""] ?? ": calls are off";
  run.say(`     CALLS is ${JSON.stringify(vars.CALLS ?? "unset")} on staging${said}`);
  return vars;
}

/** The edge's secrets by name (never a value), as wrangler lists them. */
async function checkListed(run: Run): Promise<void> {
  const credentials = cloudflareCredentials(run.io);
  if (!run.found(credentials !== undefined, "a Cloudflare token is set") || credentials === undefined) {
    return;
  }
  run.keep(credentials.token);
  const listed = await run.run("Listing the edge's secrets", run.wrangler(credentials, ["secret", "list"]));
  const names = new Set([...(listed?.stdout ?? "").matchAll(/"name":\s*"([A-Z0-9_]+)"/gu)].map((match) => match[1]));
  for (const each of SECRET_FILES) {
    run.found(names.has(each.binding), `${WORKER} has the secret ${each.binding}`);
  }
}

/** Telnyx's side, read with the API key: the Integration Secret, the app's numbers against the pool, and the assistant as stored. */
async function checkLine(run: Run, apiKey: string | undefined, vars: HeldVars): Promise<void> {
  if (apiKey === undefined) {
    return;
  }
  if (vars.TELNYX_CONNECTION_ID !== undefined) {
    const line = await run.run("Reading the Voice API app", run.provision(apiKey, ["--line", vars.TELNYX_CONNECTION_ID]));
    run.found(/^Integration Secret sylo-call-llm: found$/mu.test(line?.stdout ?? ""), "Telnyx holds the Integration Secret sylo-call-llm");
    const pool = line?.stdout.match(/^CALL_NUMBERS=(\S+)$/mu)?.[1];
    run.found(pool !== undefined && pool === vars.CALL_NUMBERS, "CALL_NUMBERS is the numbers on the app");
  }
  if (vars.TELNYX_ASSISTANT_ID !== undefined) {
    const verified = await run.run("Checking the assistant", run.provision(apiKey, ["--assistant", vars.TELNYX_ASSISTANT_ID, "--verify"]));
    run.found(verified !== undefined, "the assistant keeps nothing (retention off, recording off) and asks our model route");
  }
}

async function check(run: Run): Promise<number> {
  run.say(`Checking ${ENVIRONMENT} (${WORKER}, ${ORIGIN}); nothing is changed.`);
  const values = checkFiles(run);
  const vars = checkVars(run);
  await checkListed(run);
  await checkLine(run, values.get("api-key"), vars);
  await checkEdge(run, values, vars.CALLS === "on" || vars.CALLS === "testers");
  const failed = run.findings.filter((finding) => !finding.ok).length;
  run.say(failed === 0 ? "Everything is in place." : `${failed} thing${failed === 1 ? " isn't" : "s aren't"} in place.`);
  return failed === 0 ? exitCodes.done : exitCodes.failed;
}

/** One GET of the deployed edge, with a bearer if given: its status and the start of its body, or undefined when it couldn't be reached. */
async function edgeGet(run: Run, path: string, bearer?: string): Promise<{ readonly status: number; readonly body: string } | undefined> {
  try {
    const answer = await run.io.fetch(`${ORIGIN}${path}`, bearer === undefined ? {} : { headers: { authorization: `Bearer ${bearer}` } });
    return { status: answer.status, body: (await answer.text()).slice(0, 200).trim() };
  } catch {
    return undefined;
  }
}

/** The deployed edge: healthy; and with calls on, the model route takes llm-secret and the live count takes drain-token. */
async function checkEdge(run: Run, values: ReadonlyMap<string, string>, on: boolean): Promise<void> {
  const health = await edgeGet(run, "/health");
  run.found(health?.status === 200 && health.body === "ok", `${ORIGIN}/health answers ok${health === undefined ? "" : ` (${health.status} ${health.body})`}`);
  if (!on) {
    return;
  }
  const llm = values.get("llm-secret");
  const models = llm === undefined ? undefined : await edgeGet(run, "/phone/llm/v1/models", llm);
  run.found(models?.status === 200 && models.body.includes("sylo-call"), "the model route takes llm-secret: the edge holds the same TELNYX_LLM_SECRET");
  const drain = values.get("drain-token");
  const live = drain === undefined ? undefined : await edgeGet(run, "/phone/live", drain);
  run.found(live?.status === 200 && /"live":\d+/u.test(live.body), `the live count takes drain-token${live === undefined ? "" : ` (${live.body})`}`);
}
