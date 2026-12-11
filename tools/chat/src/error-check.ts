// `pnpm --filter @sylo/chat errors:check`: the live check of error reporting. Has a dev user's Sylo throw an error holding a fresh canary, then
// reads the event back from GlitchTip and fails if the canary is anywhere in it. Never prints a token or the event.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { MAINTAINER_STATE_FOLDER } from "@sylo/protocol/box/sylo-config";
import { credentialsFor } from "./credentials.ts";
import { address, defaultUser, ENVIRONMENTS, type Environment, UsageError } from "./options.ts";
import { SignInError } from "./sign-in.ts";
import { TokenError } from "./tokens.ts";

export const HELP = `Usage:
  pnpm --filter @sylo/chat errors:check --env staging --glitchtip <https address> [--user <id>]
    [--organization <slug>] [--project <slug>] [--timeout <seconds>]

Has the --user's Sylo throw an error holding a fresh canary, through the edge's dev-only /dev/error-check, then reads that event back from
our GlitchTip and checks the canary isn't in it.

  --env       where the edge runs: staging (local reports nothing: it has no DSN)
  --glitchtip the GlitchTip the environment reports to: https://errors.sylo.im, or the address Railway generated for staging's
  --user      the dev user (default: SYLO_DEV_USER, else dev-me): signed in on staging with its key in ~/.sylo/dev-sign-in-staging.json
  --organization  the GlitchTip organization's slug (default hypersonic)
  --project   the GlitchTip project the environment reports to (default: the environment's name)
  --timeout   how long to wait for the event to show in GlitchTip, in seconds (default 90)

The GlitchTip API token, with event:read, comes from ~/.sylo/glitchtip-api-token or GLITCHTIP_API_TOKEN.
Exit codes: 0 the event arrived without the canary; 1 it didn't arrive, or the canary is in it; 2 bad arguments or a missing token.`;

/** Where the API token may go: production's GlitchTip, or one on an address Railway generated, as the edge Worker's host lock allows. */
const GLITCHTIP_HOST = /^(?:errors\.sylo\.im|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.up\.railway\.app)$/;
/** The organization our GlitchTip's projects belong to. */
export const DEFAULT_ORGANIZATION = "hypersonic";
export const API_TOKEN_ENV = "GLITCHTIP_API_TOKEN";
const DEFAULT_TIMEOUT_SECONDS = 90;
const MAX_TIMEOUT_SECONDS = 900;
const POLL_MS = 3000;
const REQUEST_MS = 20_000;
const API_TOKEN = /^[A-Za-z0-9_.-]{16,256}$/;
const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const EVENT_ID = /^[0-9a-f]{32}$/;

export const exitCodes = { passed: 0, failed: 1, setup: 2 } as const;

export class CheckSetupError extends Error {
  override readonly name = "CheckSetupError";
}

export interface CheckOptions {
  readonly env: Exclude<Environment, "local">;
  readonly user: string;
  readonly organization: string;
  readonly project: string;
  /** The GlitchTip's origin, `https://<host>`. */
  readonly glitchtip: string;
  readonly timeoutMs: number;
}

export function parseCheckArgs(argv: readonly string[], environ: Readonly<Record<string, string | undefined>>): CheckOptions | "help" {
  let parsed: ReturnType<typeof parseOptions>;
  try {
    parsed = parseOptions(argv);
  } catch (error) {
    throw new CheckSetupError(error instanceof Error ? error.message : "couldn't read the arguments", { cause: error });
  }
  const { values } = parsed;
  if (values.help) {
    return "help";
  }
  const env = ENVIRONMENTS.find((name) => name === values.env);
  if (env === undefined || env === "local") {
    throw new CheckSetupError("--env must be staging: the deployment with a GlitchTip project");
  }
  const organization = slug(values.organization ?? DEFAULT_ORGANIZATION, "organization");
  const project = slug(values.project ?? env, "project");
  const seconds = values.timeout === undefined ? DEFAULT_TIMEOUT_SECONDS : Number(values.timeout);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_TIMEOUT_SECONDS) {
    throw new CheckSetupError(`--timeout takes whole seconds, 1 to ${MAX_TIMEOUT_SECONDS}`);
  }
  const glitchtip = glitchtipOrigin(values.glitchtip);
  return { env, user: devUser(values.user, environ), organization, project, glitchtip, timeoutMs: seconds * 1000 };
}

/** `--user`, else `SYLO_DEV_USER`, else dev-me. */
function devUser(given: string | undefined, environ: Readonly<Record<string, string | undefined>>): string {
  try {
    return given ?? defaultUser(environ);
  } catch (error) {
    if (error instanceof UsageError) {
      throw new CheckSetupError(error.message, { cause: error });
    }
    throw error;
  }
}

function slug(value: string, kind: "organization" | "project"): string {
  if (!SLUG.test(value)) {
    throw new CheckSetupError(`--${kind} takes a GlitchTip ${kind} slug: lowercase letters, digits, - and _`);
  }
  return value;
}

/** The GlitchTip's origin from `--glitchtip`: https, on a host the API token may go to, and nothing after the host. */
export function glitchtipOrigin(text: string | undefined): string {
  const url = text === undefined ? null : URL.parse(text);
  const isPlain = url !== null && url.username === "" && url.password === "" && url.port === "" && url.search === "" && url.hash === "";
  if (url === null || url.protocol !== "https:" || !GLITCHTIP_HOST.test(url.hostname) || !isPlain || (url.pathname !== "/" && url.pathname !== "")) {
    throw new CheckSetupError("--glitchtip takes our GlitchTip's address: https://errors.sylo.im, or https://<name>.up.railway.app for staging");
  }
  return url.origin;
}

function parseOptions(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    strict: true,
    options: {
      env: { type: "string" },
      user: { type: "string" },
      organization: { type: "string" },
      project: { type: "string" },
      glitchtip: { type: "string" },
      timeout: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
}

/** `/dev/error-check` on the host `/connect` is on. */
export function checkUrl(connectUrl: string): string {
  const url = new URL(connectUrl);
  url.protocol = url.protocol === "wss:" ? "https:" : "http:";
  url.pathname = "/dev/error-check";
  url.search = "";
  url.hash = "";
  return url.href;
}

/** The API token from the environment or `~/.sylo/glitchtip-api-token`, checked for shape; an error never quotes it. */
export function loadApiToken(home: string, environ: Readonly<Record<string, string | undefined>>, readText = defaultRead): string {
  const fromEnv = environ[API_TOKEN_ENV];
  const path = join(home, MAINTAINER_STATE_FOLDER, "glitchtip-api-token");
  let token: string;
  if (fromEnv !== undefined && fromEnv !== "") {
    token = fromEnv.trim();
  } else {
    try {
      token = readText(path).trim();
    } catch (error) {
      throw new CheckSetupError(`no GlitchTip API token: set ${API_TOKEN_ENV} or put one in ${path}`, { cause: error });
    }
  }
  if (!API_TOKEN.test(token)) {
    throw new CheckSetupError(`the GlitchTip API token from ${fromEnv === undefined || fromEnv === "" ? path : API_TOKEN_ENV} isn't one`);
  }
  return token;
}

function defaultRead(path: string): string {
  return readFileSync(path, "utf8");
}

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export interface CheckDeps {
  readonly fetch: Fetch;
  readonly devToken: string;
  readonly apiToken: string;
  readonly canary: string;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
}

export type CheckResult = { readonly passed: true; readonly eventId: string } | { readonly passed: false; readonly reason: string; readonly eventId?: string };

/** Runs the check: the edge's answer first, then GlitchTip's copy of the event, which must not hold the canary. */
export async function runCheck(options: CheckOptions, deps: CheckDeps): Promise<CheckResult> {
  const host = new URL(checkUrl(address(options.env, undefined))).host;
  const answer = await askEdge(options, deps);
  if (typeof answer === "string") {
    return { passed: false, reason: `${host}: ${answer}` };
  }
  const { eventId } = answer;
  const bodies = await readEvent(options, deps, eventId);
  if (typeof bodies === "string") {
    return { passed: false, reason: bodies, eventId };
  }
  if (bodies.some((body) => body.includes(deps.canary))) {
    return { passed: false, reason: `the canary is in GlitchTip's copy of event ${eventId}: the scrubber let it through`, eventId };
  }
  return { passed: true, eventId };
}

async function askEdge(options: CheckOptions, deps: CheckDeps): Promise<{ readonly eventId: string } | string> {
  let response: Response;
  try {
    response = await deps.fetch(checkUrl(address(options.env, undefined)), {
      method: "POST",
      headers: { authorization: `Bearer ${deps.devToken}`, "content-type": "application/json" },
      body: JSON.stringify({ canary: deps.canary }),
      signal: AbortSignal.timeout(REQUEST_MS),
    });
  } catch {
    return "couldn't be reached";
  }
  if (response.status !== 200) {
    await response.body?.cancel();
    return response.status === 404 ? "offers no error check (404): production never does" : `answered HTTP ${response.status}`;
  }
  const answer: unknown = await response.json().catch(() => undefined);
  const reporting = field(answer, "reporting");
  const eventId = field(answer, "eventId");
  if (reporting === "off") {
    return "reports nothing: its GLITCHTIP_DSN secret isn't set";
  }
  if (reporting === "refused") {
    return "refused its GLITCHTIP_DSN: the DSN must name our GlitchTip's host";
  }
  if (typeof eventId !== "string" || !EVENT_ID.test(eventId)) {
    return "answered without an event id";
  }
  return field(answer, "sent") === true ? { eventId } : `couldn't send event ${eventId} to GlitchTip`;
}

/** The event's detail and its raw JSON from GlitchTip, waiting for it to be processed; or why it couldn't be read. */
async function readEvent(options: CheckOptions, deps: CheckDeps, eventId: string): Promise<string[] | string> {
  const detailUrl = `${options.glitchtip}/api/0/projects/${options.organization}/${options.project}/events/${eventId}/`;
  const deadline = deps.now() + options.timeoutMs;
  let onlyNotFound = true;
  for (;;) {
    const detail = await getText(deps, detailUrl);
    if (detail.status === 200) {
      return [detail.text, ...(await readRawEvent(deps, options, detail.text, eventId))];
    }
    if (detail.status === 401 || detail.status === 403) {
      return `GlitchTip refused the API token (HTTP ${detail.status}): it needs event:read on ${options.organization}`;
    }
    onlyNotFound &&= detail.status === 404;
    if (deps.now() >= deadline) {
      return onlyNotFound
        ? `event ${eventId} not found under ${options.organization}/${options.project}: check the organization and project slugs`
        : `event ${eventId} didn't show in GlitchTip's ${options.project} project within ${options.timeoutMs / 1000} s`;
    }
    await deps.sleep(POLL_MS);
  }
}

/** The event as GlitchTip stored it, through its issue, which the detail names; nothing when the detail names none. */
async function readRawEvent(deps: CheckDeps, options: CheckOptions, detail: string, eventId: string): Promise<string[]> {
  const issue = field(parseJson(detail), "groupID") ?? field(parseJson(detail), "groupId");
  if (typeof issue !== "string" || !/^\d+$/.test(issue)) {
    return [];
  }
  const raw = await getText(deps, `${options.glitchtip}/api/0/organizations/${options.organization}/issues/${issue}/events/${eventId}/json/`);
  return raw.status === 200 ? [raw.text] : [];
}

async function getText(deps: CheckDeps, url: string): Promise<{ readonly status: number; readonly text: string }> {
  try {
    const response = await deps.fetch(url, { headers: { authorization: `Bearer ${deps.apiToken}` }, signal: AbortSignal.timeout(REQUEST_MS) });
    return { status: response.status, text: await response.text() };
  } catch {
    return { status: 0, text: "" };
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null && Object.hasOwn(value, name) ? Reflect.get(value, name) : undefined;
}

interface Setup {
  readonly options: CheckOptions;
  readonly devToken: string;
  readonly apiToken: string;
}

/** The options and both tokens, or the exit code when there's nothing to check with. */
async function setup(argv: readonly string[]): Promise<Setup | number> {
  try {
    const options = parseCheckArgs(argv, process.env);
    if (options === "help") {
      process.stdout.write(`${HELP}\n`);
      return exitCodes.passed;
    }
    const credentials = credentialsFor({ home: homedir(), env: options.env, user: options.user, api: undefined, environ: process.env });
    return { options, devToken: await credentials.token(), apiToken: loadApiToken(homedir(), process.env) };
  } catch (error) {
    if (error instanceof CheckSetupError || error instanceof TokenError || error instanceof SignInError) {
      process.stderr.write(`errors:check: ${error.message}\n`);
      return exitCodes.setup;
    }
    throw error;
  }
}

async function main(argv: readonly string[]): Promise<number> {
  const ready = await setup(argv);
  if (typeof ready === "number") {
    return ready;
  }
  const { options, devToken, apiToken } = ready;
  const canary = `canary-${randomUUID()}`;
  const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
  const result = await runCheck(options, { fetch: (url, init) => fetch(url, init), devToken, apiToken, canary, sleep, now: () => Date.now() });
  if (result.passed) {
    process.stdout.write(`errors:check: event ${result.eventId} reached GlitchTip's ${options.project} project, and the canary isn't in it.\n`);
    return exitCodes.passed;
  }
  process.stderr.write(`errors:check: ${result.reason}\n`);
  return exitCodes.failed;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
