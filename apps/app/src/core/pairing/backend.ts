// The backend's pairing routes as the app calls them (backend API spec, rules 127 to 137), and the edge's place token (rule 141). A joiner
// has no session: its requests carry no credential, and its ticket, in each body, ties them to its pairing. An approver's are app requests
// with the person's backend token and, where the route takes one, a request proof its device signs for exactly the bytes sent. Nothing here
// logs: a pairing's id, lookup, shares, boxes, ticket, place and session never leave this module but to the route they are for.
import { edgeResponseSchemas, type PlaceToken, placeTokenSchema, responseSchemas } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { PRODUCTION_LINK_HOST, STAGING_LINK_HOST } from "@sylo/protocol/deployments";
import type { FetchFn } from "../device/enroll.ts";
import { sendRegistration } from "../device/registration.ts";
import { type Applied, postChangeset, type RecordChange } from "../devices/backend.ts";
import { homeRouted } from "../home/records.ts";
import { CHAIN_BOUND, PagingRefused, readPages } from "../paging.ts";
import { postHead as postHeadAt } from "../recovery/backend.ts";
import { isPinned } from "../server/pinned.ts";

/**
 * What a route answered: its value, or the backend's error code, `network` when it couldn't be reached, `unexpected` for another answer. A
 * `rate_limited` carries the milliseconds its `Retry-After` said to wait, where the answer gave one this side could read.
 */
export type Answered<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string; readonly retryAfter?: number };

export type PairingKind = "device" | "browser";
export type PairingSide = "joiner" | "approver";

/** A pairing as `find_pairing` answers it: its terms and the initiator's share (rule 130). */
export interface FoundPairing {
  readonly id: Uint8Array;
  readonly kind: PairingKind;
  readonly initiator: PairingSide;
  readonly exp: number;
  readonly share: Uint8Array;
}

/** The session a claim gives (rule 133), in the sign-in's shape: the secret is base64url of 32 bytes. */
export interface ClaimedSession {
  readonly session: string;
  readonly backendToken: string;
  readonly edgeToken: string;
  readonly expires: number;
  readonly user: string;
}

/** A joiner's poll (rule 133): the state, the approver's share once it answered, and once claimed the transfer and the session. */
export interface Polled {
  readonly state: string;
  readonly share?: Uint8Array;
  readonly transfer?: Uint8Array;
  readonly session?: ClaimedSession;
}

/** Where the edge saw the joiner, as the backend kept it from the place token (rule 141): a country code, and a region and city it gave. */
export interface Place {
  readonly country: string;
  readonly region?: string;
  readonly city?: string;
}

/** A pairing as `get_pairing` answers the approver (rule 137). */
export interface HeldPairing {
  readonly id: Uint8Array;
  readonly kind: PairingKind;
  readonly initiator: PairingSide;
  readonly exp: number;
  readonly state: string;
  readonly share?: Uint8Array;
  readonly offer?: Uint8Array;
  readonly place?: Place;
}

/**
 * `post_approval`'s body (rule 136): the transfer, and for a device the id of the entry its head adds and, from version 1.26, that signed head,
 * which lets any key of this device sign the request's proof, or for a browser the grant, the web intent's bytes.
 */
export type ApprovalBody =
  | { readonly transfer: Uint8Array; readonly device: Uint8Array; readonly head?: Uint8Array; readonly web?: true }
  | { readonly transfer: Uint8Array; readonly grant: Uint8Array };

/** A request a proof signs: its method, its target and the exact bytes of its body (crypto objects spec, rule 96). */
export interface ProvenRequest {
  readonly method: string;
  readonly target: string;
  readonly body: Uint8Array;
}

/** A request proof for exactly that request, or why there is none (the person dismissed the check, none is set up, the core refused). */
export type Proof = { readonly ok: true; readonly proof: Uint8Array } | { readonly ok: false; readonly code: string };

/** A joiner's requests (rule 127), and, once it holds the claimed session, the routes it finishes joining with. */
export interface JoinerBackend {
  post(made: {
    readonly id: Uint8Array;
    readonly kind: PairingKind;
    readonly exp: number;
    readonly share: Uint8Array;
    readonly ticket: Uint8Array;
  }): Promise<Answered<{ readonly lookup: string; readonly exp: number }>>;
  find(lookup: string): Promise<Answered<FoundPairing>>;
  offer(
    pairing: Uint8Array,
    body: { readonly ticket: Uint8Array; readonly offer: Uint8Array; readonly place: PlaceToken; readonly share?: Uint8Array },
  ): Promise<Answered<Record<string, never>>>;
  poll(pairing: Uint8Array, ticket: Uint8Array): Promise<Answered<Polled>>;
  /** A place token from the edge, asked for just before the offer (rule 141). */
  place(): Promise<Answered<PlaceToken>>;
  /** Every head of the account, from its genesis, with the claimed session's backend token (rule 23). */
  chain(backendToken: string): Promise<Answered<readonly Uint8Array[]>>;
  /** Stores the transfer's head with the claimed session (rules 22 and 133): `head_conflict` when another device's took its place first. */
  postHead(backendToken: string, head: Uint8Array): Promise<Answered<Record<string, never>>>;
  /** Registers the joined device by its own proof (rule 24). */
  /** `put_device` (rule 24), with the core's version where the device's core says one (from 1.51). */
  register(
    backendToken: string,
    device: Uint8Array,
    platform: string,
    prove: (request: ProvenRequest) => Uint8Array,
    core?: number,
  ): Promise<Answered<Record<string, never>>>;
}

/** An approver's requests: app requests with the person's backend token, proven by its device where the route takes a proof. */
export interface ApproverBackend {
  post(
    made: { readonly id: Uint8Array; readonly kind: PairingKind; readonly exp: number; readonly share: Uint8Array },
    prove: (request: ProvenRequest) => Promise<Proof>,
  ): Promise<Answered<{ readonly lookup: string; readonly exp: number }>>;
  find(lookup: string): Promise<Answered<FoundPairing>>;
  answer(pairing: Uint8Array, share: Uint8Array, prove: (request: ProvenRequest) => Promise<Proof>): Promise<Answered<Record<string, never>>>;
  get(pairing: Uint8Array): Promise<Answered<HeldPairing>>;
  /** Every head of the account, from its genesis (rule 23): where this phone sees the head the new device stored as it claimed. */
  chain(): Promise<Answered<readonly Uint8Array[]>>;
  /** Stores a head (rule 22): the one dropping web entries that lapsed, which goes before an approval's head (crypto objects spec, rules 251 and 257). */
  postHead(head: Uint8Array): Promise<"stored" | "conflict" | "failed">;
  /**
   * Stores an approval's head with the `set` statement that states it, in the one request (rules 22 and 209; crypto objects spec, rule
   * 357): the backend stores both or neither. `conflict` when another head took its place; the backend's code, or the line's, when it
   * refused them; `network` when it didn't answer.
   */
  postHeadOnLine?(head: Uint8Array, line: Uint8Array): Promise<"stored" | "conflict" | "network" | { readonly refused: string }>;
  /** A changeset this device proves (rules 37 and 85): the sealed record naming the device it added (rule 138), at the computer on a home account. */
  changeset(changes: readonly RecordChange[], prove: (request: ProvenRequest) => Uint8Array): Promise<Applied>;
  approve(pairing: Uint8Array, body: ApprovalBody, prove: (request: ProvenRequest) => Promise<Proof>): Promise<Answered<Record<string, never>>>;
  decline(pairing: Uint8Array, prove: (request: ProvenRequest) => Promise<Proof>): Promise<Answered<Record<string, never>>>;
  /** Puts a web login's deposit (`put_deposit`, rule 100), before its approval, which the backend takes only with one held. */
  deposit(intent: Uint8Array, deposit: Uint8Array, prove: (request: ProvenRequest) => Promise<Proof>): Promise<Answered<Record<string, never>>>;
}

/**
 * The link host a build's QR links name (the pairing code spec, rule 8): its environment's own; a local build, and an install pinned to a
 * person's server, show the code alone and read no link.
 */
export function linkHostFor(environment: string): string | undefined {
  if (isPinned()) {
    return undefined;
  }
  switch (environment) {
    case "staging":
      return STAGING_LINK_HOST;
    case "production":
      return PRODUCTION_LINK_HOST;
    default:
      return undefined;
  }
}

const REQUEST_TIMEOUT_MS = 15_000;
const CODE = /^[a-z_]{1,40}$/;

interface Sent {
  readonly method: "GET" | "POST" | "PUT" | "DELETE";
  readonly url: string;
  readonly target: string;
  readonly body?: string;
  readonly bearer?: string;
  readonly proof?: Uint8Array;
}

interface Received {
  readonly status: number;
  readonly json: unknown;
  /** The `Retry-After` header's whole seconds, as milliseconds, when it has one. */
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
      ...(sent.body === undefined ? {} : { body: sent.body }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const retryAfter = secondsOf(response.headers.get("retry-after"));
    return { status: response.status, json: await response.json().catch(() => undefined), ...(retryAfter === undefined ? {} : { retryAfter }) };
  } catch {
    return undefined;
  }
}

/** A `Retry-After` of whole seconds (RFC 9110, section 10.2.3), in milliseconds; a date or anything else is no wait this side reads. */
function secondsOf(header: string | null): number | undefined {
  return header !== null && /^[0-9]{1,6}$/.test(header) ? Number(header) * 1000 : undefined;
}

/** The code a refusal carries: its `error`, or for a refused request proof the `detail` that says why (backend API spec, rule 136). */
function refusalCode(json: unknown): string {
  const body = typeof json === "object" && json !== null ? json : undefined;
  const error = body === undefined ? undefined : Reflect.get(body, "error");
  const detail = error === "proof_refused" && body !== undefined ? Reflect.get(body, "detail") : undefined;
  const named = typeof detail === "string" ? detail : error;
  return typeof named === "string" && CODE.test(named) ? named : "unexpected";
}

/** The backend's `detail` for a head it takes only with its line statement (rule 22). */
export const LINE_MISSING = "line_missing";

function lineMissing(json: unknown): boolean {
  const body = typeof json === "object" && json !== null ? json : undefined;
  return body !== undefined && Reflect.get(body, "error") === "bundle_refused" && Reflect.get(body, "detail") === LINE_MISSING;
}

/** The answer as `schema` reads it, or the backend's code for a refusal. */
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

const EMPTY = { safeParse: (value: unknown) => ({ success: true as const, data: value }) };
const nothing = (): Record<string, never> => ({});

function bytesOf(text: string | undefined): Uint8Array | undefined {
  return text === undefined ? undefined : decodeBase64url(text);
}

function found(data: { id: string; kind: PairingKind; initiator: PairingSide; exp: number; share: string }): FoundPairing | undefined {
  const id = decodeBase64url(data.id);
  const share = decodeBase64url(data.share);
  return id === undefined || share === undefined ? undefined : { id, kind: data.kind, initiator: data.initiator, exp: data.exp, share };
}

function place(data: { country: string; region?: string | undefined; city?: string | undefined } | undefined): Place | undefined {
  if (data === undefined) {
    return undefined;
  }
  return { country: data.country, ...(data.region === undefined ? {} : { region: data.region }), ...(data.city === undefined ? {} : { city: data.city }) };
}

function pathOf(pairing: Uint8Array, rest = ""): string {
  return `/v1/pairings/${encodeBase64url(pairing)}${rest}`;
}

/** The JSON `post_approval` carries for `body`: what `approvalRequest` makes its proof sign. */
export function approvalText(body: ApprovalBody): string {
  return "device" in body
    ? JSON.stringify({
        transfer: encodeBase64url(body.transfer),
        device: encodeBase64url(body.device),
        ...(body.head === undefined ? {} : { head: encodeBase64url(body.head) }),
        ...(body.web === true ? { web: true } : {}),
      })
    : JSON.stringify({ transfer: encodeBase64url(body.transfer), grant: encodeBase64url(body.grant) });
}

/**
 * `post_approval`'s request (rule 136), exactly as `approve` sends it: what its presence key's proof signs, asked for before anything of the
 * approval is sent.
 */
export function approvalRequest(pairing: Uint8Array, body: ApprovalBody): ProvenRequest {
  return { method: "POST", target: pathOf(pairing, "/approval"), body: new TextEncoder().encode(approvalText(body)) };
}

/** A page of the chain that could not be had, carried out of `readPages` with the answer to give for it. */
class Unread extends Error {
  readonly answer: Extract<Answered<never>, { readonly ok: false }>;

  constructor(answer: Extract<Answered<never>, { readonly ok: false }>) {
    super(answer.code);
    this.answer = answer;
  }
}

async function chainOf(fetchFn: FetchFn, origin: string, bearer: string): Promise<Answered<readonly Uint8Array[]>> {
  try {
    const heads = await readPages<Uint8Array, number>(
      async (from) => {
        const target = `/v1/bundle?from=${from ?? 0}`;
        const read = answered(await send(fetchFn, { method: "GET", url: `${origin}${target}`, target, bearer }), responseSchemas.get_bundle, (data) => data);
        if (!read.ok) {
          throw new Unread(read);
        }
        const items = read.value.heads.map((text) => {
          const head = decodeBase64url(text);
          if (head === undefined) {
            throw new Unread({ ok: false, code: "unexpected" });
          }
          return head;
        });
        return { items, ...(read.value.next === undefined ? {} : { next: read.value.next }) };
      },
      { start: 0, order: "rising", bound: CHAIN_BOUND },
    );
    return { ok: true, value: heads };
  } catch (error) {
    if (error instanceof Unread) {
      return error.answer;
    }
    if (error instanceof PagingRefused) {
      return { ok: false, code: "unexpected" };
    }
    throw error;
  }
}

/** The joiner's routes at the backend `apiOrigin` and the edge `edgeOrigin`. */
export function joinerBackend(input: { readonly apiOrigin: string; readonly edgeOrigin: string; readonly fetch?: FetchFn }): JoinerBackend {
  const fetchFn: FetchFn = input.fetch ?? ((url, init) => fetch(url, init));
  const api = (sent: Omit<Sent, "url">): Promise<Received | undefined> => send(fetchFn, { ...sent, url: `${input.apiOrigin}${sent.target}` });
  return {
    post: async (made) => {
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
    find: async (lookup) => answered(await api({ method: "GET", target: `/v1/pairings/find/${lookup}` }), responseSchemas.find_pairing, found),
    offer: async (pairing, offered) => {
      const body = JSON.stringify({
        ticket: encodeBase64url(offered.ticket),
        offer: encodeBase64url(offered.offer),
        place: offered.place,
        ...(offered.share === undefined ? {} : { share: encodeBase64url(offered.share) }),
      });
      return answered(await api({ method: "POST", target: pathOf(pairing, "/offer"), body }), EMPTY, nothing);
    },
    poll: async (pairing, ticket) => {
      const body = JSON.stringify({ ticket: encodeBase64url(ticket) });
      return answered(await api({ method: "POST", target: pathOf(pairing, "/poll"), body }), responseSchemas.poll_pairing, (data) => {
        const share = bytesOf(data.share);
        const transfer = bytesOf(data.transfer);
        return {
          state: data.state,
          ...(share === undefined ? {} : { share }),
          ...(transfer === undefined ? {} : { transfer }),
          ...(data.session === undefined ? {} : { session: data.session }),
        };
      });
    },
    place: async () => {
      const received = await send(fetchFn, { method: "GET", url: `${input.edgeOrigin}/v1/place`, target: "/v1/place" });
      return answered(received, edgeResponseSchemas.edge_place, (data) => {
        const token = placeTokenSchema.safeParse(data.place);
        return token.success ? token.data : undefined;
      });
    },
    chain: (backendToken) => chainOf(fetchFn, input.apiOrigin, backendToken),
    postHead: async (backendToken, head) => {
      const received = await api({ method: "POST", target: "/v1/bundle", body: JSON.stringify({ head: encodeBase64url(head) }), bearer: backendToken });
      // A head that changes the trusted set of an account that has a line is stored only with its statement (rule 22), which the phone
      // that approved it sends: said by its own code, so the new device waits for the head instead of ending.
      if (received !== undefined && received.status !== 200 && lineMissing(received.json)) {
        return { ok: false, code: LINE_MISSING };
      }
      return answered(received, EMPTY, nothing);
    },
    register: async (backendToken, device, platform, prove, core) => {
      const target = `/v1/devices/${encodeBase64url(device)}`;
      const received = await sendRegistration(
        platform,
        core,
        (body) => api({ method: "PUT", target, body, bearer: backendToken, proof: prove({ method: "PUT", target, body: new TextEncoder().encode(body) }) }),
        (answer) => answer?.status === 400,
      );
      return answered(received, EMPTY, nothing);
    },
  };
}

/** The approver's routes at the backend `apiOrigin`, with the person's backend token. */
export function approverBackend(input: {
  readonly apiOrigin: string;
  readonly backendToken: () => Promise<string>;
  readonly fetch?: FetchFn;
}): ApproverBackend {
  const fetchFn: FetchFn = input.fetch ?? ((url, init) => fetch(url, init));
  const call = async (
    method: Sent["method"],
    target: string,
    body?: string,
    prove?: (request: ProvenRequest) => Promise<Proof>,
  ): Promise<Received | { readonly refused: string } | undefined> => {
    let bearer: string;
    try {
      bearer = await input.backendToken();
    } catch {
      return undefined;
    }
    let proof: Uint8Array | undefined;
    if (prove !== undefined) {
      const proven = await prove({ method, target, body: new TextEncoder().encode(body ?? "") });
      if (!proven.ok) {
        return { refused: proven.code };
      }
      proof = proven.proof;
    }
    return send(fetchFn, {
      method,
      target,
      url: `${input.apiOrigin}${target}`,
      bearer,
      ...(body === undefined ? {} : { body }),
      ...(proof === undefined ? {} : { proof }),
    });
  };
  const read = <T, U>(
    received: Received | { readonly refused: string } | undefined,
    schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
    reader: (data: T) => U | undefined,
  ): Answered<U> => (received !== undefined && "refused" in received ? { ok: false, code: received.refused } : answered(received, schema, reader));
  return {
    post: async (made, prove) => {
      const body = JSON.stringify({ id: encodeBase64url(made.id), kind: made.kind, exp: made.exp, share: encodeBase64url(made.share) });
      return read(await call("POST", "/v1/pairings", body, prove), responseSchemas.post_pairing, (data) => ({ lookup: data.lookup, exp: data.exp }));
    },
    find: async (lookup) => read(await call("GET", `/v1/pairings/find/${lookup}`), responseSchemas.find_pairing, found),
    answer: async (pairing, share, prove) =>
      read(await call("POST", pathOf(pairing, "/answer"), JSON.stringify({ share: encodeBase64url(share) }), prove), EMPTY, nothing),
    get: async (pairing) =>
      read(await call("GET", pathOf(pairing)), responseSchemas.get_pairing, (data) => {
        const id = decodeBase64url(data.id);
        const share = bytesOf(data.share);
        const offer = bytesOf(data.offer);
        const where = place(data.place);
        return id === undefined
          ? undefined
          : {
              id,
              kind: data.kind,
              initiator: data.initiator,
              exp: data.exp,
              state: data.state,
              ...(share === undefined ? {} : { share }),
              ...(offer === undefined ? {} : { offer }),
              ...(where === undefined ? {} : { place: where }),
            };
      }),
    chain: async () => {
      let bearer: string;
      try {
        bearer = await input.backendToken();
      } catch {
        return { ok: false, code: "network" };
      }
      return chainOf(fetchFn, input.apiOrigin, bearer);
    },
    postHead: async (head) => {
      const posted = await postHeadAt({ origin: input.apiOrigin, backendToken: input.backendToken, fetch: fetchFn }, head).catch(() => undefined);
      return posted === "stored" || posted === "conflict" ? posted : "failed";
    },
    postHeadOnLine: async (head, line) => {
      const posted = await postHeadAt({ origin: input.apiOrigin, backendToken: input.backendToken, fetch: fetchFn }, head, line).catch(() => undefined);
      if (posted === undefined) {
        return "network";
      }
      return typeof posted === "object" ? { refused: posted.detail ?? posted.refused } : posted;
    },
    // the record goes where the person's records are: their computer's, through the chat's channel, on a home account (client protocol, rule 956)
    changeset: (changes, prove) => postChangeset(homeRouted({ origin: input.apiOrigin, backendToken: input.backendToken, fetch: fetchFn }), changes, prove),
    approve: async (pairing, body, prove) => read(await call("POST", pathOf(pairing, "/approval"), approvalText(body), prove), EMPTY, nothing),
    decline: async (pairing, prove) => read(await call("DELETE", pathOf(pairing), undefined, prove), EMPTY, nothing),
    deposit: async (intent, deposit, prove) => {
      const body = JSON.stringify({ intent: encodeBase64url(intent), deposit: encodeBase64url(deposit) });
      return read(await call("POST", "/v1/deposits", body, prove), responseSchemas.put_deposit, nothing);
    },
  };
}
