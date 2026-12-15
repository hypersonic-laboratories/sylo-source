// The edge's side of key release (docs/specs/key-release/v1.md, rules 20, 25 to 29; backend API spec, rules 90 to 94). The edge Worker and
// your Sylo reach the key-release Worker only over the service binding `KEYRELEASE`, each naming the account your Sylo's own name gives:
// the edge's routes `edge_cancel` and `edge_heads` go to its `cancel` and `heads`, your Sylo passes on each session intent it takes as its
// device's stamp, redeems a routine's deposit at each occurrence and a browser's grant for each activation it proves itself to, and reads
// the object's `state`. A deployment without the binding (staging until the Worker is set up) answers those routes `unavailable`.
import { decodeEdgeRequest, type RequestCredentials } from "@sylo/protocol/api/routes";
import { serviceHeaders } from "@sylo/protocol/api/service";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import {
  bindingErrorSchema,
  type KeySet,
  lockPwAnswerSchema,
  lockPwSetAnswerSchema,
  lockPwStateAnswerSchema,
  redeemAnswerSchema,
  type StateAnswer,
  stateAnswerSchema,
} from "@sylo/protocol/keyrelease/binding";
import { readKeySet } from "@sylo/protocol/keyrelease/key-set";
import type { Deployment } from "./env.ts";
import type { LockPasswordPort, PwCode, PwTry } from "./files/locked/lock-password.ts";
import { type Log, logEvent } from "./log.ts";
import type { ReleaseReceipts, Service } from "./services/services.ts";

/** The binding, where this deployment has one, and local's key set (rule 4's text), which only a local build takes from its configuration. */
export interface KeyReleaseEnv {
  /** The key-release Worker's binding, or at home the keeper's `/release` routes, which answer as it does (home spec, rule 35). */
  readonly KEYRELEASE?: Pick<Fetcher, "fetch">;
  readonly KEYRELEASE_KEY_SET?: string;
}

/**
 * What a home's receipts are checked against instead of a key set: the home device's background key, named by the pinned chain's home head
 * (key release spec, rule 67; crypto objects spec, rule 281).
 */
export const HOME_RECEIPTS = "home";

/** What a release's receipt is checked against: the key set this build carries, or at home the home device's key. */
export type ReceiptKeys = KeySet | typeof HOME_RECEIPTS;

/**
 * The key set this build carries (rule 5): staging's and production's built in, local's from `KEYRELEASE_KEY_SET`. None where there is none
 * yet, or where the set breaks rule 4: then no receipt checks, and no routine runs.
 */
export function buildKeySet(env: KeyReleaseEnv, deployment: Deployment, log: Log = logEvent): KeySet | undefined {
  const read = readKeySet(deployment, deployment === "local" ? env.KEYRELEASE_KEY_SET : undefined);
  if (!read.ok) {
    log("keyrelease.key_set_refused", {});
    return undefined;
  }
  return read.set;
}

/**
 * What a release's receipt is checked against where this Sylo runs (`Services.receipts`): the key set this build carries, or at home the home device's key
 * (rule 67). None for an unknown deployment, or a place with neither (a standalone server), so no receipt checks there and nothing released is taken.
 */
export function receiptKeysFor(
  env: KeyReleaseEnv,
  deployment: Deployment | undefined,
  receipts: Service<ReleaseReceipts>,
  log: Log = logEvent,
): ReceiptKeys | undefined {
  if (deployment === undefined || "notHere" in receipts) {
    return undefined;
  }
  return receipts.against === "home_device" ? HOME_RECEIPTS : buildKeySet(env, deployment, log);
}

/** What one redemption came to (rule 27's `redeem`): a release, a refusal with its code, or nothing worth more than asking again. */
export type Redeemed =
  | {
      readonly kind: "released";
      readonly receipt: Uint8Array;
      readonly release: Uint8Array;
      readonly retry: boolean;
      /** Whether the Worker put the receipt in the Unlock Log, through the backend, before it answered (key release spec, rule 31): then the object logs nothing. */
      readonly logged: boolean;
    }
  | { readonly kind: "refused"; readonly code: string; readonly detail?: string }
  | { readonly kind: "unanswered" };

/**
 * The members of a redemption (rule 27): the newest intent, a renewal's parent, the activation asking, a routine's occurrence, and for a
 * browser's grant the companion proof its connection carried (rule 54).
 */
export interface RedeemRequest {
  readonly intent: Uint8Array;
  readonly parent?: Uint8Array;
  readonly activation: Uint8Array;
  readonly occurrence?: number;
  readonly proof?: Uint8Array;
  /** At home, with a browser's channel proof: the channel's hash, which the proof signs in place of a challenge (key release spec, rule 60). */
  readonly hash?: Uint8Array;
}

/** An object's answer on the cancel route (backend API spec, rule 93): its pin, and what it made of the head and the statement. */
export interface ObjectAnswer {
  readonly pin?: { readonly seq: number; readonly id: string };
  readonly head?: string;
  readonly cancel?: string;
}

/** Your Sylo's side of the cancel route: the Durable Object of the account the route names. */
export type SyloCancel = (name: string, input: { readonly head?: Uint8Array; readonly cancel?: Uint8Array }) => Promise<ObjectAnswer>;

const ORIGIN = "https://keyrelease.internal";
/**
 * How long a request over the binding may take, its answer read, before it counts as none: a redemption asks the backend for a deposit and
 * logs the release, well inside it, and a hung one must not hold your Sylo's alarm, and with it the conversation, for the alarm's whole time.
 */
export const KEYRELEASE_TIMEOUT_MS = 30_000;

/** An answer over the binding: its status, and its body as JSON, undefined when it holds none. */
interface Answer {
  readonly status: number;
  readonly body: unknown;
}

/**
 * One request over the binding to the per-person object of `account` (rule 26), its answer read as JSON. Undefined when it can't be had: no
 * binding, no answer, or none within `KEYRELEASE_TIMEOUT_MS`.
 */
async function send(env: KeyReleaseEnv, method: string, target: string, body?: unknown): Promise<Answer | undefined> {
  const binding = env.KEYRELEASE;
  if (binding === undefined) {
    return undefined;
  }
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), KEYRELEASE_TIMEOUT_MS);
  try {
    const init = { method, signal: abort.signal, ...(body === undefined ? {} : { body: JSON.stringify(body) }) };
    const response = await binding.fetch(`${ORIGIN}${target}`, init);
    const text = await response.text();
    return { status: response.status, body: parsed(text) };
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Passes a session intent your Sylo took to the per-person object of its account as a stamp (rules 20 and 21). Logs only the outcome's code.
 * True when the object took it, which ends a pause for inactivity (client protocol, rule 118).
 */
export async function passStamp(env: KeyReleaseEnv, account: Uint8Array, intent: Uint8Array, log: Log = logEvent): Promise<boolean> {
  if (env.KEYRELEASE === undefined) {
    return false;
  }
  const response = await send(env, "POST", `/v1/stamp/${encodeBase64url(account)}`, { intent: encodeBase64url(intent) });
  const answer = response?.body;
  const code = typeof answer === "object" && answer !== null ? Reflect.get(answer, "error") : undefined;
  log("stamp.passed", { status: response?.status ?? 0, code: typeof code === "string" ? code : undefined });
  return response?.status === 200;
}

/**
 * Asks the per-person object of `account` to redeem (rules 27 and 30). `unanswered` for no binding, no answer, a failure (500) or an object
 * or backend that can't serve (503), all of which may be asked again. Logs the status and code alone (rule 28).
 */
export async function redeem(env: KeyReleaseEnv, account: Uint8Array, request: RedeemRequest, log: Log = logEvent): Promise<Redeemed> {
  const body = {
    intent: encodeBase64url(request.intent),
    ...(request.parent === undefined ? {} : { parent: encodeBase64url(request.parent) }),
    activation: encodeBase64url(request.activation),
    ...(request.occurrence === undefined ? {} : { occurrence: request.occurrence }),
    ...(request.proof === undefined ? {} : { proof: encodeBase64url(request.proof) }),
    ...(request.hash === undefined ? {} : { hash: encodeBase64url(request.hash) }),
  };
  const response = await send(env, "POST", `/v1/redeem/${encodeBase64url(account)}`, body);
  const redeemed = redeemedOf(response?.status, response?.body);
  log("keyrelease.redeemed", { status: response?.status ?? 0, code: redeemed.kind === "refused" ? redeemed.code : undefined });
  return redeemed;
}

function redeemedOf(status: number | undefined, received: unknown): Redeemed {
  if (status === 200) {
    const answer = redeemAnswerSchema.safeParse(received);
    const receipt = answer.success ? decodeBase64url(answer.data.receipt) : undefined;
    const release = answer.success ? decodeBase64url(answer.data.release) : undefined;
    return answer.success && receipt !== undefined && release !== undefined
      ? { kind: "released", receipt, release, retry: answer.data.retry, logged: answer.data.logged === true }
      : { kind: "unanswered" };
  }
  const refused = bindingErrorSchema.safeParse(received);
  if (status === undefined || status >= 500 || !refused.success) {
    return { kind: "unanswered" };
  }
  return { kind: "refused", code: refused.data.error, ...(refused.data.detail === undefined ? {} : { detail: refused.data.detail }) };
}

/**
 * Asks the per-person object of `account` (base64url) to delete everything it keeps, as the backend purged the account (rule 52). True once
 * it did; true too where this deployment has no key-release Worker, which then holds nothing of anyone's.
 */
export async function purgeKeyRelease(env: KeyReleaseEnv, account: string): Promise<boolean> {
  if (env.KEYRELEASE === undefined) {
    return true;
  }
  const response = await send(env, "POST", `/v1/purge/${account}`);
  return response?.status === 200;
}

/** The per-person object's `state` (rule 27): its storage start and receipt chain head, which `routines` lists; undefined without an answer. */
export async function releaseState(env: KeyReleaseEnv, account: Uint8Array, log: Log = logEvent): Promise<StateAnswer | undefined> {
  if (env.KEYRELEASE === undefined) {
    return undefined;
  }
  const response = await send(env, "GET", `/v1/state/${encodeBase64url(account)}`);
  const answer = stateAnswerSchema.safeParse(response?.body);
  log("keyrelease.state", { status: response?.status ?? 0 });
  return response?.status === 200 && answer.success ? answer.data : undefined;
}

/** A refusal of the password's routes in the frames' words: no binding, or a Worker with no such route (a computer's keeper), is `not_here`; one that couldn't answer, `unavailable`. */
function pwRefusal(response: Answer | undefined, binding: boolean): PwCode {
  if (!binding) {
    return "not_here";
  }
  if (response === undefined || response.status >= 500) {
    return "unavailable";
  }
  return response.status === 404 ? "not_here" : "refused";
}

/** The Worker's word on a try, as the port says it. */
function pwTryOf(answer: {
  readonly outcome: string;
  readonly answer?: string | undefined;
  readonly left?: number | undefined;
  readonly seconds?: number | undefined;
}): PwTry {
  switch (answer.outcome) {
    case "ok":
      return answer.answer === undefined ? { kind: "refused", code: "unavailable" } : { kind: "ok", answer: answer.answer };
    case "wrong":
      return { kind: "wrong", left: answer.left ?? 0, ...(answer.seconds === undefined ? {} : { seconds: answer.seconds }) };
    case "wait":
      return { kind: "wait", seconds: answer.seconds ?? 60 };
    case "off":
    case "not_set":
    case "stale":
      return { kind: answer.outcome };
    default:
      return { kind: "refused", code: "unavailable" };
  }
}

/**
 * Your Sylo's side of the Locked folder's password (key release spec, rules 73 to 75): the Worker's `lockpw`, `lockpwset` and `lockpwstate` routes for the account. Nothing but ids and
 * counts is logged; a request, an answer and a statement pass through and are kept nowhere.
 */
export function lockPasswordPort(env: KeyReleaseEnv, account: Uint8Array, log: Log = logEvent): LockPasswordPort {
  const path = (route: string) => `/v1/${route}/${encodeBase64url(account)}`;
  const ids = (input: { readonly lock: Uint8Array; readonly kid: Uint8Array }) => ({ lock: encodeBase64url(input.lock), kid: encodeBase64url(input.kid) });
  const has = env.KEYRELEASE !== undefined;
  return {
    async attempt(input) {
      const body = { generation: input.generation, ...ids(input), request: encodeBase64url(input.request) };
      const response = await send(env, "POST", path("lockpw"), body);
      const answer = lockPwAnswerSchema.safeParse(response?.body);
      log("keyrelease.lock_pw", { status: response?.status ?? 0, outcome: answer.success ? answer.data.outcome : undefined });
      if (response?.status !== 200 || !answer.success) {
        return { kind: "refused", code: pwRefusal(response, has) };
      }
      return pwTryOf(answer.data);
    },
    async set(input) {
      const body = {
        generation: input.generation,
        ...ids(input),
        statement: encodeBase64url(input.statement),
        ...(input.request === undefined ? {} : { request: encodeBase64url(input.request) }),
      };
      const response = await send(env, "POST", path("lockpwset"), body);
      const answer = lockPwSetAnswerSchema.safeParse(response?.body);
      log("keyrelease.lock_pw_set", { status: response?.status ?? 0 });
      if (response?.status !== 200 || !answer.success) {
        return { kind: "refused", code: pwRefusal(response, has) };
      }
      return { kind: "done", ...(answer.data.answer === undefined ? {} : { answer: answer.data.answer }) };
    },
    async state(input) {
      const response = await send(env, "POST", path("lockpwstate"), ids(input));
      const answer = lockPwStateAnswerSchema.safeParse(response?.body);
      if (response?.status !== 200 || !answer.success) {
        return { kind: "refused", code: pwRefusal(response, has) };
      }
      const { set, seq, generation, off, seconds } = answer.data;
      return { kind: "state", set, seq, off, ...(generation === undefined ? {} : { generation }), ...(seconds === undefined ? {} : { seconds }) };
    },
  };
}

function json(status: number, body: unknown): Response {
  return Response.json(body, { status });
}

function credentialsOf(request: Request): RequestCredentials {
  const bearer = request.headers.has("authorization");
  const signature = request.headers.has(serviceHeaders.signature);
  if (bearer && signature) {
    return "both";
  }
  if (signature) {
    return "signature";
  }
  return bearer ? "bearer" : "none";
}

const DECODE_STATUSES = { invalid_request: 400, not_found: 404, too_large: 413, malformed: 400 } as const;

/** The target exactly as the request carried it. */
function targetOf(request: Request): string {
  const url = new URL(request.url);
  return `${url.pathname}${url.search}`;
}

/** Whether a request names one of the edge's routes for key release, so the Worker routes it here. */
export function isKeyReleaseRoute(pathname: string): boolean {
  return pathname.startsWith("/v1/cancel/") || pathname.startsWith("/v1/heads/");
}

/**
 * `edge_cancel` and `edge_heads` (backend API spec, rules 90 to 94): checked as rule 92's first steps say, then the cancel route's head and
 * statement passed to both objects of the account, the per-person object's and your Sylo's, each of which checks them against its own kept
 * heads; and the heads route answered by the per-person object. Either object out of reach answers `unavailable`, and the device sends again.
 */
export async function keyreleaseRoute(request: Request, env: KeyReleaseEnv, toSylo: SyloCancel): Promise<Response> {
  const response = request.method === "OPTIONS" ? new Response(null, { status: 204 }) : await answerRoute(request, env, toSylo);
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(CORS)) {
    headers.set(name, value);
  }
  return new Response(response.body, { status: response.status, headers });
}

/** Any origin may read these routes' answers, as the web app does from its own: they take no credential, so a page sends nothing a device couldn't. */
const CORS: Readonly<Record<string, string>> = Object.freeze({
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "600",
});

async function answerRoute(request: Request, env: KeyReleaseEnv, toSylo: SyloCancel): Promise<Response> {
  const body = request.method === "GET" ? "" : await request.text();
  const decoded = decodeEdgeRequest({ credentials: credentialsOf(request), method: request.method, target: targetOf(request), body });
  if (!decoded.ok) {
    const status = decoded.code in DECODE_STATUSES ? DECODE_STATUSES[decoded.code as keyof typeof DECODE_STATUSES] : 400;
    return json(status, { error: decoded.code });
  }
  const account = String(decoded.params.account);
  if (decoded.route.name === "edge_heads") {
    const answer = await send(env, "GET", `/v1/heads/${account}${new URL(request.url).search}`);
    // An answer that isn't JSON, a refusal included, is one the device can't read: it is `unavailable`, and the device asks again.
    return answer === undefined || answer.status >= 500 || answer.body === undefined ? json(503, { error: "unavailable" }) : json(answer.status, answer.body);
  }
  return cancelBoth(env, toSylo, account, decoded.body as { readonly head?: Uint8Array; readonly cancel?: Uint8Array });
}

// The cancel route's head and statement, to both objects of the account.
async function cancelBoth(
  env: KeyReleaseEnv,
  toSylo: SyloCancel,
  account: string,
  { head, cancel }: { readonly head?: Uint8Array; readonly cancel?: Uint8Array },
): Promise<Response> {
  const sent = { ...(head === undefined ? {} : { head: encodeBase64url(head) }), ...(cancel === undefined ? {} : { cancel: encodeBase64url(cancel) }) };
  const [keyrelease, sylo] = await Promise.all([
    send(env, "POST", `/v1/cancel/${account}`, sent).then((answer) =>
      answer?.status === 200 && typeof answer.body === "object" && answer.body !== null ? (answer.body as ObjectAnswer) : undefined,
    ),
    toSylo(`${account}.main`, { ...(head === undefined ? {} : { head }), ...(cancel === undefined ? {} : { cancel }) }).catch(() => undefined),
  ]);
  if (keyrelease === undefined || sylo === undefined) {
    return json(503, { error: "unavailable" });
  }
  return json(200, { keyrelease, sylo });
}
