// The per-person object as a caller of the backend's own (backend API spec, rule 104): `get_bundle` and `get_deposit` for its account, and `post_release` for the
// receipt of each release it makes (rule 175), each a service request signed with the Worker's service key in its crypto core, with no intent. It calls nothing
// else there.
import type { ServiceKey } from "@sylo/crypto";
import { BODY_DIGEST_HEADER, serviceHeaders } from "@sylo/protocol/api/service";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";

/** A request the backend doesn't answer in time is given up as unreachable; the Durable Object asks again (key release spec, rule 50). */
const REQUEST_TIMEOUT_MS = 10_000;
/** The backend couldn't be had: unreachable, too slow, or answering a failure rather than a refusal (key release spec, rule 32). */
export class BackendUnavailable extends Error {
  override readonly name = "BackendUnavailable";
  /** What the backend answered, when it answered: its status, and its `error` and `detail` codes (names only, never text it could not name). */
  readonly status: number | undefined;
  readonly code: string | undefined;
  readonly detail: string | undefined;

  constructor(message: string, options?: ErrorOptions & { readonly status?: number; readonly code?: string; readonly detail?: string }) {
    super(message, options);
    this.status = options?.status;
    this.code = options?.code;
    this.detail = options?.detail;
  }
}

const CODE = /^[a-z][a-z0-9_]{0,63}$/;

/** A refusal's codes, for a log line: only a name of the shape the API's codes have. */
async function codesOf(response: Response): Promise<{ readonly code?: string; readonly detail?: string }> {
  const body: unknown = await response.json().catch(() => undefined);
  const name = (key: string): string | undefined => {
    const value = typeof body === "object" && body !== null ? Reflect.get(body, key) : undefined;
    return typeof value === "string" && CODE.test(value) ? value : undefined;
  };
  const code = name("error");
  const detail = name("detail");
  return { ...(code === undefined ? {} : { code }), ...(detail === undefined ? {} : { detail }) };
}

export interface BackendOptions {
  /** The backend's origin. */
  readonly url: string;
  /** The account the object derives from its own name: `Sylo-Account` (rule 104). */
  readonly account: Uint8Array;
  /** The service key's name, which `Sylo-Key` carries and the backend's `KEYRELEASE_SERVICE_KEYS` lists. */
  readonly keyName: string;
  readonly key: ServiceKey;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

const MAX_PAGES = 1_000;

export class KeyReleaseBackend {
  readonly #options: BackendOptions;

  constructor(options: BackendOptions) {
    this.#options = options;
  }

  /** Every head the backend serves for the account, from its genesis (`get_bundle`, every page). */
  async chain(): Promise<Uint8Array[]> {
    const heads: Uint8Array[] = [];
    let from = 0;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const answer = await this.#json(await this.#get(`/v1/bundle?from=${from}&limit=100`));
      const listed = Array.isArray(answer.heads) ? answer.heads : [];
      for (const text of listed) {
        const head = typeof text === "string" ? decodeBase64url(text) : undefined;
        if (head === undefined) {
          throw new BackendUnavailable("a head that isn't base64url");
        }
        heads.push(head);
      }
      if (typeof answer.next !== "number") {
        return heads;
      }
      from = answer.next;
    }
    throw new BackendUnavailable("more pages than a chain holds");
  }

  /** The deposit the backend holds for an intent (`get_deposit`), or undefined for none (`deposit_not_found`). */
  async deposit(intent: Uint8Array): Promise<Uint8Array | undefined> {
    const response = await this.#get(`/v1/deposits/${encodeBase64url(intent)}`);
    if (response.status === 404) {
      const refused = await response.json().catch(() => undefined);
      if (typeof refused === "object" && refused !== null && Reflect.get(refused, "error") === "deposit_not_found") {
        return undefined;
      }
      throw new BackendUnavailable("a 404 that isn't deposit_not_found");
    }
    const answer = await this.#json(response);
    const deposit = typeof answer.deposit === "string" ? decodeBase64url(answer.deposit) : undefined;
    if (deposit === undefined) {
      throw new BackendUnavailable("a deposit that isn't base64url");
    }
    return deposit;
  }

  /**
   * Hands the backend the receipt of a release (`post_release`, rule 175), which seals a `release` entry for it in the Unlock Log. Done once it answers 200: the entry
   * is in the log, and a receipt handed over again is answered as the first time. Anything else, a refusal included, is `BackendUnavailable`: the
   * release is not answered (key release spec, rule 31).
   */
  async logRelease(receipt: Uint8Array): Promise<void> {
    const response = await this.#send("POST", "/v1/releases", new TextEncoder().encode(JSON.stringify({ receipt: encodeBase64url(receipt) })));
    if (response.status !== 200) {
      throw new BackendUnavailable(`the backend answered ${response.status} to a receipt`, { status: response.status, ...(await codesOf(response)) });
    }
  }

  async #json(response: Response): Promise<Record<string, unknown>> {
    if (response.status !== 200) {
      throw new BackendUnavailable(`the backend answered ${response.status}`);
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      throw new BackendUnavailable("an answer that isn't a JSON object");
    }
    return body as Record<string, unknown>;
  }

  /** One signed GET: a new nonce and time each, so a retry is a new request (rule 16). */
  #get(target: string): Promise<Response> {
    return this.#send("GET", target);
  }

  /** One signed request, with the body's own hash in what the core signs (rule 12). */
  async #send(method: "GET" | "POST", target: string, body?: Uint8Array): Promise<Response> {
    const { url, account, keyName, key } = this.#options;
    const time = String((this.#options.now ?? Date.now)());
    const nonce = encodeBase64url(crypto.getRandomValues(new Uint8Array(16)));
    const accountText = encodeBase64url(account);
    // The body's own hash, not Sylo protocol crypto: the core signs over it (rule 12).
    const bodyDigest = new Uint8Array(await crypto.subtle.digest("SHA-256", body ?? new Uint8Array()));
    const signature = key.sign({ key: keyName, method, target, account: accountText, time, nonce, bodyDigest });
    const headers = {
      [serviceHeaders.key]: keyName,
      [serviceHeaders.account]: accountText,
      [serviceHeaders.time]: time,
      [serviceHeaders.nonce]: nonce,
      [serviceHeaders.signature]: encodeBase64url(signature),
      [BODY_DIGEST_HEADER]: encodeBase64url(bodyDigest),
    };
    try {
      return await (this.#options.fetch ?? fetch)(new URL(target, url), {
        method,
        headers,
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      throw new BackendUnavailable("the backend couldn't be reached", { cause: error });
    }
  }
}
