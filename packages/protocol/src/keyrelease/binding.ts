// What your Sylo and the edge Worker ask the key-release Worker over their binding, and what it answers (docs/specs/key-release/v1.md, rules
// 25 to 33); and the key set every build carries of the Worker's public keys (rules 4 and 5). Bodies follow the backend API's JSON rules.
import * as z from "zod";
import { decodeBase64url, encodeBase64url } from "../base64url.ts";
import { parseStrictJson, utf8Length } from "../json.ts";

const MAX_U32 = 4_294_967_295;
const BASE64URL = /^[A-Za-z0-9_-]*$/;
const CODE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

/** The binding's refusal codes with their HTTP statuses, in the order of the spec's rule 32. */
export const bindingErrorStatuses = {
  invalid_request: 400,
  not_found: 404,
  too_large: 413,
  malformed: 400,
  activation_refused: 400,
  chain_refused: 409,
  intent_refused: 403,
  invalid_schedule: 403,
  not_an_occurrence: 403,
  not_due: 409,
  too_late: 410,
  inactive: 403,
  budget_exhausted: 403,
  no_deposit: 404,
  deposit_refused: 403,
  nothing_released: 409,
  // From 1.12 (rule 81): every epoch left is older than its scope's rotation epoch; the deposit is spent.
  rotated_epoch: 409,
  stamp_refused: 403,
  companion_refused: 403,
  cancel_refused: 400,
  home_account: 409,
  lock_refused: 403,
} as const;
export type BindingErrorCode = keyof typeof bindingErrorStatuses;
/** The codes whose refusal carries the crypto objects spec's code as `detail` (rule 26). */
export const bindingDetailCodes = [
  "activation_refused",
  "chain_refused",
  "intent_refused",
  "deposit_refused",
  "stamp_refused",
  "companion_refused",
  "lock_refused",
] as const;
/** Not refusals, and worth trying again: a failure, and a backend or object that can't serve (rule 32). */
export const bindingFailureStatuses = { internal: 500, unavailable: 503 } as const;

/** The binding's routes (rule 27). `{account}` is base64url of the account id; the slot is `main`. */
export const bindingRoutes = {
  redeem: { method: "POST", path: "/v1/redeem/{account}", bodyLimit: 16_384 },
  stamp: { method: "POST", path: "/v1/stamp/{account}", bodyLimit: 8192 },
  cancel: { method: "POST", path: "/v1/cancel/{account}", bodyLimit: 3_145_728 },
  heads: { method: "GET", path: "/v1/heads/{account}", bodyLimit: 0 },
  state: { method: "GET", path: "/v1/state/{account}", bodyLimit: 0 },
  purge: { method: "POST", path: "/v1/purge/{account}", bodyLimit: 0 },
  lockpw: { method: "POST", path: "/v1/lockpw/{account}", bodyLimit: 4096 },
  lockpwset: { method: "POST", path: "/v1/lockpwset/{account}", bodyLimit: 8192 },
  lockpwstate: { method: "POST", path: "/v1/lockpwstate/{account}", bodyLimit: 1024 },
} as const;
export type BindingRouteName = keyof typeof bindingRoutes;

const encodedLength = (count: number) => Math.ceil((count * 4) / 3);

/** Base64url text of `min` to `max` bytes, decoded to the bytes. */
function bytes(min: number, max: number) {
  return z
    .string()
    .min(encodedLength(min))
    .max(encodedLength(max))
    .regex(BASE64URL)
    .transform((text, context) => {
      const data = decodeBase64url(text);
      if (data === undefined || data.length < min || data.length > max) {
        context.addIssue({ code: "custom", message: `not base64url of ${min} to ${max} bytes` });
        return z.NEVER;
      }
      return data;
    });
}

const time = z.int().min(0).max(Number.MAX_SAFE_INTEGER);
const encoded = (length?: number) => (length === undefined ? z.string().min(1).regex(BASE64URL) : z.string().length(encodedLength(length)).regex(BASE64URL));
const pin = z.looseObject({ seq: z.int().min(0).max(MAX_U32), id: encoded(32) });

// Requests: strict, so a member the spec doesn't list is refused.

/**
 * `redeem`: the intent your Sylo presents (a renewal with the intent it renews), its activation key, for a routine the occurrence, and for a
 * web intent the companion proof the browser signed for that activation (rule 54).
 */
export const redeemBodySchema = z.strictObject({
  intent: bytes(1, 4096),
  parent: bytes(1, 4096).exactOptional(),
  activation: bytes(1, 2048),
  occurrence: time.exactOptional(),
  proof: bytes(1, 2048).exactOptional(),
});
/** `stamp`: a session intent your Sylo took, as its device's last-seen stamp (rules 20 and 21). */
export const stampBodySchema = z.strictObject({ intent: bytes(1, 4096) });
/** `cancel`: what devices send on the edge's cancel route, one head, one statement or both (the backend API spec's rule 91). */
export const cancelBodySchema = z
  .strictObject({ head: bytes(1, 2_097_152).exactOptional(), cancel: bytes(1, 2048).exactOptional() })
  .refine((body) => body.head !== undefined || body.cancel !== undefined, "neither a head nor a cancel statement");
/** The most attempts a Locked password gets before the Worker waits a minute, an hour, then turns it off (key release spec, rule 74). */
export const LOCK_PW_LIMITS = { firstWait: 5, secondWait: 10, off: 20, firstWaitMs: 60_000, secondWaitMs: 3_600_000 } as const;
/** The sealed request of a password try: HPKE's `enc`, `h`, the one-time key, the time and the tag (crypto objects spec, rule 307). */
const LOCK_PW_REQUEST_BYTES = 120;
const lockId = bytes(16, 16);
const lockGeneration = z.int().min(1).max(MAX_U32);
/**
 * `lockpw`: one try at the Locked folder's password. `request` is the device's `h` and one-time key sealed to the generation's lock key, which the edge
 * relays and can't open.
 */
export const lockPwBodySchema = z.strictObject({
  generation: lockGeneration,
  lock: lockId,
  kid: lockId,
  request: bytes(LOCK_PW_REQUEST_BYTES, LOCK_PW_REQUEST_BYTES),
});
/** `lockpwset`: a presence-signed `lock-pw` statement, and for a set the sealed request it names (by its hash). */
export const lockPwSetBodySchema = z.strictObject({
  generation: lockGeneration,
  lock: lockId,
  kid: lockId,
  statement: bytes(1, 2048),
  request: bytes(LOCK_PW_REQUEST_BYTES, LOCK_PW_REQUEST_BYTES).exactOptional(),
});
/** `lockpwstate`: whether the lock has a password, and the number the next statement carries. */
export const lockPwStateBodySchema = z.strictObject({ lock: lockId, kid: lockId });
/** `heads`' query, as the edge's `edge_heads` takes it. */
export const headsQuerySchema = z.strictObject({
  from: z.int().min(0).max(MAX_U32).exactOptional(),
  limit: z.int().min(1).max(100).exactOptional(),
});

// Answers: loose, so a caller ignores members a later minor adds.

/** `logged`: the Worker holds the backend's 200 for this receipt, which puts it in the Unlock Log, before it answered (rule 31), a retry's included; absent only from a Worker from before. */
export const redeemAnswerSchema = z.looseObject({ receipt: encoded(), release: encoded(), retry: z.boolean(), logged: z.boolean().exactOptional() });
export const stampAnswerSchema = z.looseObject({ pin: pin.exactOptional() });
const outcome = z.string().regex(CODE);
export const cancelAnswerSchema = z.looseObject({ pin: pin.exactOptional(), head: outcome.exactOptional(), cancel: outcome.exactOptional() });
export const headsAnswerSchema = z.looseObject({ heads: z.array(encoded()), next: z.int().min(0).max(MAX_U32).exactOptional() });
/** `state`: the object's public, content-free data (rule 27). */
export const stateAnswerSchema = z.looseObject({
  since: time,
  pin: pin.exactOptional(),
  identity: encoded(32).exactOptional(),
  head: encoded().exactOptional(),
  receipts: z.looseObject({ seq: z.int().min(1).max(Number.MAX_SAFE_INTEGER), id: encoded(32) }).exactOptional(),
});
/** The answers of `lockpw`: a right password hands back `t` sealed to the request's one-time key; the rest say why not. */
export const lockPwAnswerSchema = z.looseObject({
  outcome: z.enum(["ok", "wrong", "wait", "off", "not_set", "stale"]),
  answer: encoded().exactOptional(),
  left: z.int().min(0).max(MAX_U32).exactOptional(),
  seconds: z.int().min(0).max(MAX_U32).exactOptional(),
});
/** The answer of `lockpwset`: the sealed `t` for a set (the device wraps the lock's secret under it), nothing for a removal. */
export const lockPwSetAnswerSchema = z.looseObject({ answer: encoded().exactOptional() });
export const lockPwStateAnswerSchema = z.looseObject({
  set: z.boolean(),
  seq: z.int().min(0).max(MAX_U32),
  generation: lockGeneration.exactOptional(),
  off: z.boolean(),
  seconds: z.int().min(0).max(MAX_U32).exactOptional(),
});
export const bindingErrorSchema = z.looseObject({ error: z.string().regex(CODE), detail: z.string().regex(CODE).exactOptional() });

/** The environments a key set names (rule 4). */
export const keySetEnvironments = ["local", "staging", "production"] as const;

/** An environment's key set, the text a build carries (rule 4): 1 to 4 generations, oldest first, each numbered higher than the one before. */
export const keySetSchema = z
  .strictObject({
    env: z.enum(keySetEnvironments),
    generations: z
      .array(
        z.strictObject({
          generation: z.int().min(1).max(MAX_U32),
          sign: bytes(32, 32),
          recipient: bytes(32, 32),
          kem: z.literal(32),
          /** The lock key password requests are sealed to (rule 73): absent from a generation made before the password. */
          lock: bytes(32, 32).exactOptional(),
        }),
      )
      .min(1)
      .max(4),
  })
  .refine((set) => set.generations.every((entry, index) => index === 0 || entry.generation > (set.generations[index - 1]?.generation ?? 0)), {
    message: "generations not increasing",
  });

export type RedeemBody = z.infer<typeof redeemBodySchema>;
export type StampBody = z.infer<typeof stampBodySchema>;
export type CancelBody = z.infer<typeof cancelBodySchema>;
export type LockPwBody = z.infer<typeof lockPwBodySchema>;
export type LockPwSetBody = z.infer<typeof lockPwSetBodySchema>;
export type LockPwStateBody = z.infer<typeof lockPwStateBodySchema>;
export type LockPwAnswer = z.infer<typeof lockPwAnswerSchema>;
export type RedeemAnswer = z.infer<typeof redeemAnswerSchema>;
export type StateAnswer = z.infer<typeof stateAnswerSchema>;
export type KeySet = z.infer<typeof keySetSchema>;

/** The generation a device seals deposits to: the newest its key set lists (rule 5). */
export function depositRecipient(set: KeySet): KeySet["generations"][number] {
  const newest = set.generations.at(-1);
  if (newest === undefined) {
    throw new Error("a key set lists a generation");
  }
  return newest;
}

const TARGET = /^(?:\/[A-Za-z0-9_:-]+)+(?:\?[a-z]+=[A-Za-z0-9_:-]+(?:&[a-z]+=[A-Za-z0-9_:-]+)*)?$/;
const DECIMAL = /^(?:0|[1-9][0-9]{0,9})$/;
const ACCOUNT = /^[A-Za-z0-9_-]{43}$/;

/** A request over the binding, decoded (rules 26 and 27): its route, the account its path names, and its body or query. */
export type DecodedBindingRequest =
  | { readonly ok: true; readonly route: "redeem"; readonly account: Uint8Array; readonly body: RedeemBody }
  | { readonly ok: true; readonly route: "stamp"; readonly account: Uint8Array; readonly body: StampBody }
  | { readonly ok: true; readonly route: "cancel"; readonly account: Uint8Array; readonly body: CancelBody }
  | { readonly ok: true; readonly route: "heads"; readonly account: Uint8Array; readonly query: HeadsQuery }
  | { readonly ok: true; readonly route: "state"; readonly account: Uint8Array }
  | { readonly ok: true; readonly route: "purge"; readonly account: Uint8Array }
  | { readonly ok: true; readonly route: "lockpw"; readonly account: Uint8Array; readonly body: LockPwBody }
  | { readonly ok: true; readonly route: "lockpwset"; readonly account: Uint8Array; readonly body: LockPwSetBody }
  | { readonly ok: true; readonly route: "lockpwstate"; readonly account: Uint8Array; readonly body: LockPwStateBody }
  | { readonly ok: false; readonly code: "invalid_request" | "not_found" | "too_large" | "malformed" };

export type HeadsQuery = z.infer<typeof headsQuerySchema>;

const BODIES = {
  redeem: redeemBodySchema,
  stamp: stampBodySchema,
  cancel: cancelBodySchema,
  lockpw: lockPwBodySchema,
  lockpwset: lockPwSetBodySchema,
  lockpwstate: lockPwStateBodySchema,
} as const;

/**
 * Rule 26's checks of a request, in the backend API spec's rule 10 order for the steps that need no state: the target, the route, the body's
 * length, the account in the path and the query, then the body as strict JSON holding an object, then its members.
 */
export function decodeBindingRequest(request: { readonly method: string; readonly target: string; readonly body: string }): DecodedBindingRequest {
  if (!TARGET.test(request.target)) {
    return { ok: false, code: "invalid_request" };
  }
  const [path = "", query] = request.target.split("?");
  const [, version, name, accountText, ...rest] = path.split("/");
  const route = Object.entries(bindingRoutes).find(([key, entry]) => key === name && entry.method === request.method)?.[0] as BindingRouteName | undefined;
  if (version !== "v1" || route === undefined || accountText === undefined || rest.length > 0) {
    return { ok: false, code: "not_found" };
  }
  if (utf8Length(request.body) > bindingRoutes[route].bodyLimit) {
    return { ok: false, code: "too_large" };
  }
  const account = ACCOUNT.test(accountText) ? decodeBase64url(accountText) : undefined;
  const params = readQuery(query, route === "heads");
  if (account?.length !== 32 || encodeBase64url(account) !== accountText || params === undefined) {
    return { ok: false, code: "invalid_request" };
  }
  if (route === "heads") {
    const checked = headsQuerySchema.safeParse(params);
    return checked.success ? { ok: true, route, account, query: checked.data } : { ok: false, code: "invalid_request" };
  }
  if (route === "state" || route === "purge") {
    return { ok: true, route, account };
  }
  const parsed = parseStrictJson(request.body);
  if (!parsed.ok || typeof parsed.value !== "object" || parsed.value === null || Array.isArray(parsed.value) || jsonDepth(request.body) > 16) {
    return { ok: false, code: "malformed" };
  }
  const checked = BODIES[route].safeParse(parsed.value);
  if (!checked.success) {
    return { ok: false, code: "invalid_request" };
  }
  return { ok: true, route, account, body: checked.data } as DecodedBindingRequest;
}

// Rule 3 of the backend API spec: each name the route lists, once, a decimal integer; `heads` alone takes a query.
function readQuery(query: string | undefined, takesQuery: boolean): Record<string, number> | undefined {
  const params: Record<string, number> = {};
  for (const member of query === undefined ? [] : query.split("&")) {
    const [key = "", text = ""] = member.split("=");
    if (!takesQuery || (key !== "from" && key !== "limit") || Object.hasOwn(params, key) || !DECIMAL.test(text)) {
      return undefined;
    }
    params[key] = Number(text);
  }
  return params;
}

/** How deep a JSON text's arrays and objects nest, counting brackets outside strings. */
function jsonDepth(text: string): number {
  let depth = 0;
  let deepest = 0;
  let inString = false;
  let escaped = false;
  for (const char of text) {
    if (inString) {
      inString = escaped || char !== '"';
      escaped = !escaped && char === "\\";
    } else if (char === '"') {
      inString = true;
    } else if (char === "[" || char === "{") {
      depth += 1;
      deepest = Math.max(deepest, depth);
    } else if (char === "]" || char === "}") {
      depth -= 1;
    }
  }
  return deepest;
}
