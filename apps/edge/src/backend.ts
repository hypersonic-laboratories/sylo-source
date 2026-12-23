// Requests your Sylo makes of the backend: service requests, each signed with the edge's service key (docs/specs/backend-api/v1.md, rules 11
// to 13 and 16). The key is the Worker secret EDGE_SERVICE_KEY; the crypto core holds it and signs, and TypeScript only passes the fields in.
import { matchRoute } from "@sylo/protocol/api/routes";
import { BODY_DIGEST_HEADER, serviceHeaders } from "@sylo/protocol/api/service";
import { encodeBase64url } from "@sylo/protocol/base64url";

/** A request the backend doesn't answer in time is given up as unreachable; a retry sends the same write again (rule 16), so giving up is safe. */
const REQUEST_TIMEOUT_MS = 20_000;

/** What a service request's signature covers, as the core's `sign_request` takes it (rule 12), but the environment: the signer's instance's. */
export interface SignedFields {
  readonly key: string;
  readonly method: string;
  readonly target: string;
  readonly account: string;
  readonly intent: string | undefined;
  readonly time: string;
  readonly nonce: string;
  /** The body's SHA-256: the signed string holds it in the body's place (rule 12), so the body itself never enters the core. */
  readonly bodyDigest: Uint8Array;
}

/** The edge's service key inside the crypto core: its name, and signing with it. */
export interface ServiceSigner {
  /** The key's name, which `Sylo-Key` carries and the backend's `SERVICE_KEYS` lists. */
  readonly key: string;
  sign(fields: SignedFields): Promise<Uint8Array>;
}

export interface BackendClientOptions {
  /** The backend's origin, such as `https://api.example.com`. Its environment, which the signed string names, is the signer's. */
  readonly url: string;
  /** The account the requests act for, in base64url: the one this Durable Object's own name gives, never a request's or the model's (rule 17). */
  readonly account: string;
  readonly signer: ServiceSigner;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  /** How long a request may take, its answer's body included, before it is given up: 20 seconds unless given. */
  readonly timeoutMs?: number;
}

/** What an activation request covers besides the account and intent: the request itself, with its own time and nonce (rule 82). */
export interface ActivationFields {
  readonly method: string;
  readonly target: string;
  readonly bodyDigest: Uint8Array;
  readonly at: number;
  readonly nonce: Uint8Array;
}

export interface ServiceInit {
  readonly body?: Uint8Array;
  /** The intent's id in base64url, for a route that takes one. */
  readonly intent?: string;
  /** The headers of rule 82 for a request under an intent, made for this request's time and nonce. */
  readonly activation?: (fields: ActivationFields) => Readonly<Record<string, string>>;
  readonly headers?: Readonly<Record<string, string>>;
}

/** A target this client won't send: one the backend's routes don't have, or one a URL parser would change on the way. */
export class TargetError extends Error {
  override readonly name = "TargetError";
}

export class BackendClient {
  readonly #options: BackendClientOptions;

  constructor(options: BackendClientOptions) {
    this.#options = options;
  }

  /**
   * Sends one signed request. Every call is a new request with a new nonce and time, retries included (rule 16): a writer retrying a write
   * sends the same body under the same idempotency key, which the backend answers as it did the first time. A request that isn't answered in
   * time rejects as a network failure does, and so does reading its body.
   */
  async send(method: string, target: string, init: ServiceInit = {}): Promise<Response> {
    const url = new URL(target, this.#options.url);
    // The signature covers the target as sent; a parser that resolved or escaped anything would send another one.
    if (!matchRoute(method, target).ok || `${url.pathname}${url.search}` !== target) {
      throw new TargetError("not a target the backend's routes have, as the spec writes targets");
    }
    const body = init.body ?? new Uint8Array();
    // The body's own hash, not Sylo protocol crypto: the core signs over it, so a body of any size is one small call.
    const bodyDigest = new Uint8Array(await crypto.subtle.digest("SHA-256", body));
    const time = (this.#options.now ?? Date.now)();
    const nonce = crypto.getRandomValues(new Uint8Array(16));
    const fields: SignedFields = {
      key: this.#options.signer.key,
      method,
      target,
      account: this.#options.account,
      intent: init.intent,
      time: String(time),
      nonce: encodeBase64url(nonce),
      bodyDigest,
    };
    const signature = await this.#options.signer.sign(fields);
    const headers: Record<string, string> = {
      ...init.headers,
      ...init.activation?.({ method, target, bodyDigest, at: time, nonce }),
      [serviceHeaders.key]: fields.key,
      [serviceHeaders.account]: fields.account,
      [serviceHeaders.time]: fields.time,
      [serviceHeaders.nonce]: fields.nonce,
      [serviceHeaders.signature]: encodeBase64url(signature),
      [BODY_DIGEST_HEADER]: encodeBase64url(bodyDigest),
      ...(fields.intent === undefined ? {} : { [serviceHeaders.intent]: fields.intent }),
    };
    const signal = AbortSignal.timeout(this.#options.timeoutMs ?? REQUEST_TIMEOUT_MS);
    return (this.#options.fetch ?? fetch)(url, { method, headers, signal, ...(init.body === undefined ? {} : { body }) });
  }
}
