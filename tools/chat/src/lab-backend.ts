// The joiner's side of the pairing routes (backend API spec, rules 127 to 133) and the edge's place token (rule 141), as a terminal calls them.
// A joiner has no session: its requests carry no credential, and its ticket, in each body, ties them to its pairing. Once the claim gave the
// session, the routes that finish joining take its backend token. Nothing here logs: an id, lookup, share, box, ticket and session leave this
// module only to the route they are for.
import { edgeResponseSchemas, type PlaceToken, placeTokenSchema, responseSchemas } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_PAGES = 20;
const CODE = /^[a-z_]{1,40}$/;

/** A refusal or a failure to reach a route: `code` is the backend's own, or `network` / `unexpected`. `retryAfter` is a `rate_limited`'s wait. */
export class LabError extends Error {
  override readonly name = "LabError";
  readonly code: string;
  readonly retryAfter: number | undefined;

  constructor(code: string, options: { readonly retryAfter?: number; readonly cause?: unknown } = {}) {
    super(code, "cause" in options ? { cause: options.cause } : undefined);
    this.code = code;
    this.retryAfter = options.retryAfter;
  }
}

/** The session a claim gives (rule 133), in the sign-in's shape. */
export interface ClaimedSession {
  readonly session: string;
  readonly backendToken: string;
  readonly edgeToken: string;
  readonly expires: number;
  readonly user: string;
}

export interface Polled {
  readonly state: string;
  readonly share?: Uint8Array;
  readonly transfer?: Uint8Array;
  readonly session?: ClaimedSession;
}

interface Schema<T> {
  safeParse(value: unknown): { readonly success: true; readonly data: T } | { readonly success: false };
}

interface Received {
  readonly status: number;
  readonly json: unknown;
  readonly retryAfter?: number;
}

export interface LabBackendInput {
  /** The backend's origin. */
  readonly api: string;
  /** The edge's http origin, for the place token. */
  readonly edge: string;
  readonly fetch?: typeof fetch;
}

/** The edge's http origin for its websocket address: `wss://host/connect` is `https://host`. */
export function edgeOrigin(wsUrl: string): string {
  const url = new URL(wsUrl);
  return `${url.protocol === "wss:" ? "https:" : "http:"}//${url.host}`;
}

export class LabBackend {
  readonly #api: string;
  readonly #edge: string;
  readonly #fetch: typeof fetch;

  constructor(input: LabBackendInput) {
    this.#api = input.api;
    this.#edge = input.edge;
    this.#fetch = input.fetch ?? fetch;
  }

  get host(): string {
    return new URL(this.#api).host;
  }

  /** Makes the pairing as the side that shows the code (rule 129); the lookup is what the code is written from. */
  async post(made: { id: Uint8Array; exp: number; share: Uint8Array; ticket: Uint8Array }): Promise<{ readonly lookup: string; readonly exp: number }> {
    const body = JSON.stringify({
      id: encodeBase64url(made.id),
      kind: "device",
      exp: made.exp,
      share: encodeBase64url(made.share),
      ticket: encodeBase64url(made.ticket),
    });
    const answer = await this.#call({ method: "POST", target: "/v1/pairings", body }, responseSchemas.post_pairing);
    return { lookup: answer.lookup, exp: answer.exp };
  }

  /** A joiner's poll (rule 133). */
  async poll(pairing: Uint8Array, ticket: Uint8Array): Promise<Polled> {
    const body = JSON.stringify({ ticket: encodeBase64url(ticket) });
    const data = await this.#call({ method: "POST", target: pathOf(pairing, "/poll"), body }, responseSchemas.poll_pairing);
    const share = data.share === undefined ? undefined : decodeBase64url(data.share);
    const transfer = data.transfer === undefined ? undefined : decodeBase64url(data.transfer);
    return {
      state: data.state,
      ...(share === undefined ? {} : { share }),
      ...(transfer === undefined ? {} : { transfer }),
      ...(data.session === undefined ? {} : { session: data.session }),
    };
  }

  /** A place token from the edge, asked for just before the offer (rule 141). */
  async place(): Promise<PlaceToken> {
    const received = await this.#send({ method: "GET", url: `${this.#edge}/v1/place` });
    const data = this.#read(received, edgeResponseSchemas.edge_place);
    const token = placeTokenSchema.safeParse(data.place);
    if (!token.success) {
      throw new LabError("unexpected");
    }
    return token.data;
  }

  async offer(pairing: Uint8Array, body: { ticket: Uint8Array; offer: Uint8Array; place: PlaceToken }): Promise<void> {
    const text = JSON.stringify({ ticket: encodeBase64url(body.ticket), offer: encodeBase64url(body.offer), place: body.place });
    await this.#call({ method: "POST", target: pathOf(pairing, "/offer"), body: text }, ANY);
  }

  /** Every head of the account from its genesis, with a session's backend token (rule 23). */
  async chain(backendToken: string): Promise<Uint8Array[]> {
    const heads: Uint8Array[] = [];
    let from = 0;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const answer = await this.#call({ method: "GET", target: `/v1/bundle?from=${from}`, bearer: backendToken }, responseSchemas.get_bundle);
      for (const text of answer.heads) {
        const head = decodeBase64url(text);
        if (head === undefined) {
          throw new LabError("unexpected");
        }
        heads.push(head);
      }
      if (answer.next === undefined) {
        return heads;
      }
      from = answer.next;
    }
    throw new LabError("unexpected");
  }

  /** Stores the transfer's head with the claimed session (rules 22 and 133): `head_conflict` when another device's took its place first. */
  async postHead(backendToken: string, head: Uint8Array): Promise<void> {
    await this.#call({ method: "POST", target: "/v1/bundle", body: JSON.stringify({ head: encodeBase64url(head) }), bearer: backendToken }, ANY);
  }

  /** Registers the joined device by its own proof (rule 24). */
  async register(
    backendToken: string,
    device: Uint8Array,
    platform: string,
    prove: (request: { method: string; target: string; body: Uint8Array }) => Uint8Array,
  ): Promise<void> {
    const target = `/v1/devices/${encodeBase64url(device)}`;
    const body = JSON.stringify({ platform });
    const proof = prove({ method: "PUT", target, body: new TextEncoder().encode(body) });
    await this.#call({ method: "PUT", target, body, bearer: backendToken, proof }, ANY);
  }

  async #call<T>(sent: { method: string; target: string; body?: string; bearer?: string; proof?: Uint8Array }, schema: Schema<T>): Promise<T> {
    return this.#read(await this.#send({ ...sent, url: `${this.#api}${sent.target}` }), schema);
  }

  #read<T>(received: Received, schema: Schema<T>): T {
    if (received.status !== 200) {
      const error = typeof received.json === "object" && received.json !== null ? Reflect.get(received.json, "error") : undefined;
      // A 5xx is the backend failing, not saying no: it never counts as a refusal.
      const code = typeof error === "string" && CODE.test(error) && received.status < 500 ? error : "unexpected";
      throw new LabError(code, code === "rate_limited" && received.retryAfter !== undefined ? { retryAfter: received.retryAfter } : {});
    }
    const parsed = schema.safeParse(received.json);
    if (!parsed.success) {
      throw new LabError("unexpected");
    }
    return parsed.data;
  }

  async #send(sent: { method: string; url?: string; target?: string; body?: string; bearer?: string; proof?: Uint8Array }): Promise<Received> {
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
      const response = await this.#fetch(sent.url ?? `${this.#api}${sent.target ?? ""}`, {
        method: sent.method,
        headers,
        ...(sent.body === undefined ? {} : { body: sent.body }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const after = response.headers.get("retry-after");
      const retryAfter = after !== null && /^[0-9]{1,6}$/.test(after) ? Number(after) * 1000 : undefined;
      return { status: response.status, json: await response.json().catch(() => undefined), ...(retryAfter === undefined ? {} : { retryAfter }) };
    } catch (error) {
      throw new LabError("network", { cause: error });
    }
  }
}

const ANY: Schema<unknown> = { safeParse: (value) => ({ success: true, data: value }) };

function pathOf(pairing: Uint8Array, rest: string): string {
  return `/v1/pairings/${encodeBase64url(pairing)}${rest}`;
}
