// The key page's calls to the backend and the edge (DESIGN-3 section 2.5, D4): the join's relay and the device's own routes. The page makes
// every one itself, so the pairing's code, shares, ticket, boxes and session never touch the app's origin. A joiner has no session: its
// requests carry no credential, and its ticket, in each body, ties them to its pairing. The device's routes carry the claimed session's
// backend token and a request proof the background key signs for exactly the bytes sent. Nothing here logs.

import { authPaths, tokenSchema } from "@sylo/protocol/api/auth";
import { edgeResponseSchemas, type PlaceToken, placeTokenSchema, responseSchemas } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";

/** What a route answered: its value, or the backend's error code, `network` when it couldn't be reached, `unexpected` for another answer. A
 * `rate_limited` carries the milliseconds its `Retry-After` said to wait. */
export type Answered<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string; readonly retryAfter?: number };

/** The session a claim gives (backend API rule 133): the secret is base64url of 32 bytes. */
export interface ClaimedSession {
  readonly session: string;
  readonly backendToken: string;
  readonly edgeToken: string;
  readonly expires: number;
  readonly user: string;
}

/** A joiner's poll: the state, the approver's share once it answered, and once claimed the transfer and the session. */
export interface Polled {
  readonly state: string;
  readonly share?: Uint8Array;
  readonly transfer?: Uint8Array;
  readonly session?: ClaimedSession;
}

/** A request a proof signs: its method, its target and the exact bytes of its body (crypto objects rule 96). */
export interface ProvenRequest {
  readonly method: string;
  readonly target: string;
  readonly body: Uint8Array;
}

/** Makes the request proof for exactly `request`, or throws when it can't. */
export type Prove = (request: ProvenRequest) => Promise<Uint8Array>;

/** The session tokens `/auth/token` renews. */
export interface Tokens {
  readonly backendToken: string;
  readonly edgeToken: string;
  readonly expires: number;
}

export interface Relay {
  postPairing(made: {
    readonly id: Uint8Array;
    readonly kind: "device";
    readonly exp: number;
    readonly share: Uint8Array;
    readonly ticket: Uint8Array;
  }): Promise<Answered<{ readonly lookup: string; readonly exp: number }>>;
  pollPairing(pairing: Uint8Array, ticket: Uint8Array): Promise<Answered<Polled>>;
  postOffer(
    pairing: Uint8Array,
    body: { readonly ticket: Uint8Array; readonly offer: Uint8Array; readonly place: PlaceToken },
  ): Promise<Answered<Record<string, never>>>;
  /** A place token from the edge, asked for just before the offer (rule 141). */
  place(): Promise<Answered<PlaceToken>>;
  /** Every head of the account, from its genesis, with a session's backend token. */
  getBundle(backendToken: string): Promise<Answered<readonly Uint8Array[]>>;
  /** Stores the transfer's head with the claimed session (rules 22 and 133): `head_conflict` when another device's took its place first. */
  postHead(backendToken: string, head: Uint8Array): Promise<Answered<Record<string, never>>>;
  /** Registers the joined device by its own proof (rule 24). */
  putDevice(backendToken: string, device: Uint8Array, platform: "web", prove: Prove): Promise<Answered<Record<string, never>>>;
  /** The scope wraps held for this device (rule 150), read with its request proof. */
  getScopeWraps(
    backendToken: string,
    device: Uint8Array,
    prove: Prove,
  ): Promise<Answered<readonly { readonly scope: string; readonly epoch: number; readonly envelope: Uint8Array }[]>>;
  /** The talk wraps held for this device (backend API rule 244, from change `talk-wraps`), read with its request proof, oldest number first. */
  getTalkWraps(
    backendToken: string,
    device: Uint8Array,
    prove: Prove,
  ): Promise<Answered<readonly { readonly rotations: number; readonly n: number; readonly envelope: Uint8Array }[]>>;
  /**
   * The newest talk card of the device's own account (backend API rules 148, 204 and 237), read with the session's backend token: its bytes, or null
   * when the account has none. An answer for another account is `unexpected`. The page takes it on no one's word: it checks it on its own chain.
   */
  getOwnTalkCard(backendToken: string, account: Uint8Array): Promise<Answered<Uint8Array | null>>;
  /** Sends a retire statement to the edge (rule 150): no token, the edge verifies the statement. */
  edgeCancel(account: Uint8Array, cancel: Uint8Array): Promise<Answered<Record<string, never>>>;
  /** New session tokens for the claimed session's secret (`/auth/token`). */
  renew(session: string): Promise<Answered<Tokens>>;
}

const REQUEST_TIMEOUT_MS = 15_000;
/** `get_person`'s `n` past any line's tip, so the record comes with no line statement: the page reads only its talk card. */
const PAST_EVERY_LINE = 4_294_967_295;
const MAX_PAGES = 20;
const CODE = /^[a-z_]{1,40}$/;

type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

interface Sent {
  readonly method: "GET" | "POST" | "PUT";
  readonly url: string;
  readonly body?: string;
  readonly bearer?: string;
  readonly proof?: Uint8Array;
}

interface Received {
  readonly status: number;
  readonly json: unknown;
  readonly retryAfter?: number;
}

async function send(fetchFn: FetchFn, sent: Sent): Promise<Received | undefined> {
  const headers: Record<string, string> = {};
  if (sent.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  if (sent.bearer !== undefined) {
    headers.authorization = `Bearer ${sent.bearer}`;
  }
  if (sent.proof !== undefined) {
    headers["sylo-proof"] = encodeBase64url(sent.proof);
  }
  try {
    const response = await fetchFn(sent.url, {
      method: sent.method,
      headers,
      credentials: "omit",
      referrerPolicy: "no-referrer",
      ...(sent.body === undefined ? {} : { body: sent.body }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const header = response.headers.get("retry-after");
    const retryAfter = header !== null && /^[0-9]{1,6}$/.test(header) ? Number(header) * 1000 : undefined;
    return { status: response.status, json: await response.json().catch(() => undefined), ...(retryAfter === undefined ? {} : { retryAfter }) };
  } catch {
    return undefined;
  }
}

/** The code a refusal carries: its `error`, or for a refused request proof the `detail` that says why (rule 136). */
function refusalCode(json: unknown): string {
  const body = typeof json === "object" && json !== null ? json : undefined;
  const error = body === undefined ? undefined : Reflect.get(body, "error");
  const detail = error === "proof_refused" && body !== undefined ? Reflect.get(body, "detail") : undefined;
  const named = typeof detail === "string" ? detail : error;
  return typeof named === "string" && CODE.test(named) ? named : "unexpected";
}

function answered<T, U>(
  received: Received | undefined,
  schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
  read: (data: T) => U | undefined,
): Answered<U> {
  if (received === undefined) {
    return { ok: false, code: "network" };
  }
  if (received.status !== 200) {
    const code = refusalCode(received.json);
    return code === "rate_limited" && received.retryAfter !== undefined ? { ok: false, code, retryAfter: received.retryAfter } : { ok: false, code };
  }
  const parsed = schema.safeParse(received.json);
  const value = parsed.success ? read(parsed.data) : undefined;
  return value === undefined ? { ok: false, code: "unexpected" } : { ok: true, value };
}

const ANY = { safeParse: (value: unknown) => ({ success: true as const, data: value }) };
const nothing = (): Record<string, never> => ({});
const bytesOf = (text: string | undefined): Uint8Array | undefined => (text === undefined ? undefined : decodeBase64url(text));
const pairingPath = (pairing: Uint8Array, rest = ""): string => `/v1/pairings/${encodeBase64url(pairing)}${rest}`;

/** The relay at the backend `api` and the edge `edge` (https origins the page's content policy names). */
export function httpRelay(input: { readonly api: string; readonly edge: string; readonly fetch?: FetchFn }): Relay {
  const fetchFn: FetchFn = input.fetch ?? ((url, init) => fetch(url, init));
  const api = (sent: Omit<Sent, "url"> & { readonly target: string }): Promise<Received | undefined> =>
    send(fetchFn, { ...sent, url: `${input.api}${sent.target}` });
  const heads = async (bearer: string): Promise<Answered<readonly Uint8Array[]>> => {
    const out: Uint8Array[] = [];
    let from = 0;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const read = answered(await api({ method: "GET", target: `/v1/bundle?from=${from}`, bearer }), responseSchemas.get_bundle, (data) => data);
      if (!read.ok) {
        return read;
      }
      for (const text of read.value.heads) {
        const head = decodeBase64url(text);
        if (head === undefined) {
          return { ok: false, code: "unexpected" };
        }
        out.push(head);
      }
      if (read.value.next === undefined) {
        return { ok: true, value: out };
      }
      from = read.value.next;
    }
    return { ok: false, code: "unexpected" };
  };
  const proven = async (method: "PUT" | "GET", target: string, body: string | undefined, bearer: string, prove: Prove): Promise<Received | undefined> => {
    let proof: Uint8Array;
    try {
      proof = await prove({ method, target, body: new TextEncoder().encode(body ?? "") });
    } catch {
      return { status: 0, json: { error: "unexpected" } };
    }
    return api({ method, target, bearer, proof, ...(body === undefined ? {} : { body }) });
  };
  return {
    postPairing: async (made) => {
      const body = JSON.stringify({
        id: encodeBase64url(made.id),
        kind: made.kind,
        exp: made.exp,
        share: encodeBase64url(made.share),
        ticket: encodeBase64url(made.ticket),
      });
      return answered(await api({ method: "POST", target: "/v1/pairings", body }), responseSchemas.post_pairing, (data) => ({
        lookup: data.lookup,
        exp: data.exp,
      }));
    },
    pollPairing: async (pairing, ticket) =>
      answered(
        await api({ method: "POST", target: pairingPath(pairing, "/poll"), body: JSON.stringify({ ticket: encodeBase64url(ticket) }) }),
        responseSchemas.poll_pairing,
        (data) => {
          const share = bytesOf(data.share);
          const transfer = bytesOf(data.transfer);
          return {
            state: data.state,
            ...(share === undefined ? {} : { share }),
            ...(transfer === undefined ? {} : { transfer }),
            ...(data.session === undefined ? {} : { session: data.session }),
          };
        },
      ),
    postOffer: async (pairing, offered) => {
      const body = JSON.stringify({ ticket: encodeBase64url(offered.ticket), offer: encodeBase64url(offered.offer), place: offered.place });
      return answered(await api({ method: "POST", target: pairingPath(pairing, "/offer"), body }), ANY, nothing);
    },
    place: async () =>
      answered(await send(fetchFn, { method: "GET", url: `${input.edge}/v1/place` }), edgeResponseSchemas.edge_place, (data) => {
        const token = placeTokenSchema.safeParse(data.place);
        return token.success ? token.data : undefined;
      }),
    getBundle: heads,
    postHead: async (backendToken, head) =>
      answered(await api({ method: "POST", target: "/v1/bundle", body: JSON.stringify({ head: encodeBase64url(head) }), bearer: backendToken }), ANY, nothing),
    putDevice: async (backendToken, device, platform, prove) =>
      answered(await proven("PUT", `/v1/devices/${encodeBase64url(device)}`, JSON.stringify({ platform }), backendToken, prove), ANY, nothing),
    getScopeWraps: async (backendToken, device, prove) =>
      answered(await proven("GET", `/v1/scope-wraps/${encodeBase64url(device)}`, undefined, backendToken, prove), responseSchemas.get_scope_wraps, (data) => {
        const wraps = data.wraps.map((wrap) => ({ scope: wrap.scope, epoch: wrap.epoch, envelope: bytesOf(wrap.envelope) }));
        return wraps.every((wrap) => wrap.envelope !== undefined)
          ? wraps.map((wrap) => ({ scope: wrap.scope, epoch: wrap.epoch, envelope: wrap.envelope ?? new Uint8Array() }))
          : undefined;
      }),
    getTalkWraps: async (backendToken, device, prove) =>
      answered(await proven("GET", `/v1/talk-wraps/${encodeBase64url(device)}`, undefined, backendToken, prove), responseSchemas.get_talk_wraps, (data) => {
        const wraps = data.wraps.map((wrap) => ({ rotations: wrap.rotations, n: wrap.n, envelope: bytesOf(wrap.envelope) }));
        return wraps.every((wrap) => wrap.envelope !== undefined)
          ? wraps.map((wrap) => ({ rotations: wrap.rotations, n: wrap.n, envelope: wrap.envelope ?? new Uint8Array() }))
          : undefined;
      }),
    getOwnTalkCard: async (backendToken, account) => {
      const own = encodeBase64url(account);
      return answered(
        await api({ method: "GET", target: `/v1/people/${own}?n=${PAST_EVERY_LINE}`, bearer: backendToken }),
        responseSchemas.get_person,
        (data) => {
          if (data.account !== own) {
            return undefined;
          }
          return data.talk === undefined ? null : bytesOf(data.talk);
        },
      );
    },
    edgeCancel: async (account, cancel) =>
      answered(
        await send(fetchFn, {
          method: "POST",
          url: `${input.edge}/v1/cancel/${encodeBase64url(account)}`,
          body: JSON.stringify({ cancel: encodeBase64url(cancel) }),
        }),
        ANY,
        nothing,
      ),
    renew: async (session) =>
      answered(await send(fetchFn, { method: "POST", url: `${input.api}${authPaths.token}`, body: JSON.stringify({ session }) }), tokenSchema, (data) => data),
  };
}
