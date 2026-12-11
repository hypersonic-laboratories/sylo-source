// The backend's routes a rotation and a recovery commitment use (backend API spec, rules 22, 97 and 195 to 200), with the person's backend
// token: a head stored with the recovery wrap it names in the one request, and the account's wrap read. Every answer is the backend's own
// code or `network`; nothing a server says here is trusted for more than whether to try again.
import { responseSchemas } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { FetchFn } from "../device/enroll.ts";

export interface RotationTarget {
  readonly origin: string;
  readonly backendToken: () => Promise<string>;
  readonly fetch?: FetchFn;
}

/**
 * What storing a head came to: stored; another head at its place first (`conflict`); no answer (`network`); or refused, with the backend's
 * code, the crypto core's code where the backend gives one (`bundle_refused`'s `detail`), and for a held chain how long to wait, in seconds.
 */
export type HeadPosted = "stored" | "conflict" | "network" | { readonly refused: string; readonly detail?: string; readonly retryAfter?: number };

/** What goes to the backend with a head in the one request, on an account that has a line: its statement, and a rotation's new card. */
export interface HeadCompany {
  readonly line?: Uint8Array | undefined;
  readonly card?: Uint8Array | undefined;
  /**
   * Told what the backend said of the card when it stored the head (rule 22): `stored`, the code that refused it, or undefined when its
   * answer said nothing. The head is stored either way; a card that wasn't is sent again by itself (crypto objects spec, rule 348).
   */
  readonly cardAnswered?: (answer: string | undefined) => void;
}

export interface RotationRoutes {
  /**
   * Stores `head` and, when it names one, the recovery wrap, in one request (rule 196). The same bytes again are a safe retry (rule 22).
   * `withIt`, on an account that has a line: the line statement that states the head, which the backend stores with it or stores neither,
   * and at a rotation the new card (rules 22 and 209). Left out, the request is the one it always was.
   */
  postHead(head: Uint8Array, wrap: Uint8Array | undefined, withIt?: HeadCompany): Promise<HeadPosted>;
  /** The account's recovery wrap (rule 97): its bytes, `null` when it has none, or `network` when the backend didn't say. */
  wrap(): Promise<Uint8Array | null | "network">;
}

const REQUEST_TIMEOUT_MS = 15_000;
const CODE = /^[a-z_]{1,40}$/;
/** The longest wait a held chain is told (rule 199): five minutes. */
const MAX_RETRY_AFTER = 300;

function codeOf(json: unknown, member: string): string | undefined {
  const value = typeof json === "object" && json !== null ? Reflect.get(json, member) : undefined;
  return typeof value === "string" && CODE.test(value) ? value : undefined;
}

/** What a refusal says: another head first, or the backend's code with the core's and the wait where it gives them. */
async function refusedOf(response: Response): Promise<HeadPosted> {
  const json: unknown = await response.json().catch(() => undefined);
  const refused = codeOf(json, "error") ?? "unexpected";
  if (refused === "head_conflict") {
    return "conflict";
  }
  const detail = codeOf(json, "detail");
  const seconds = Number(response.headers.get("retry-after"));
  const retryAfter = Number.isInteger(seconds) && seconds > 0 ? Math.min(seconds, MAX_RETRY_AFTER) : undefined;
  return { refused, ...(detail === undefined ? {} : { detail }), ...(retryAfter === undefined ? {} : { retryAfter }) };
}

export function rotationRoutes(target: RotationTarget): RotationRoutes {
  const send = async (method: "GET" | "POST", path: string, body?: string): Promise<Response | undefined> => {
    try {
      const bearer = await target.backendToken();
      const fetchFn: FetchFn = target.fetch ?? ((url, init) => fetch(url, init));
      return await fetchFn(`${target.origin}${path}`, {
        method,
        headers: { authorization: `Bearer ${bearer}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return undefined;
    }
  };
  return {
    postHead: async (head, wrap, withIt) => {
      const body = JSON.stringify({
        head: encodeBase64url(head),
        ...(wrap === undefined ? {} : { wrap: encodeBase64url(wrap) }),
        ...(withIt?.line === undefined ? {} : { line: encodeBase64url(withIt.line) }),
        ...(withIt?.card === undefined ? {} : { card: encodeBase64url(withIt.card) }),
      });
      const response = await send("POST", "/v1/bundle", body);
      if (response === undefined || response.status >= 500) {
        return "network";
      }
      if (response.status === 200) {
        if (withIt?.card !== undefined) {
          const json: unknown = await response.json().catch(() => undefined);
          withIt.cardAnswered?.(codeOf(json, "card"));
        }
        return "stored";
      }
      return refusedOf(response);
    },
    wrap: async () => {
      const response = await send("GET", "/v1/ark-wrap");
      if (response === undefined) {
        return "network";
      }
      const json: unknown = await response.json().catch(() => undefined);
      if (response.status === 404 && codeOf(json, "error") === "wrap_not_found") {
        return null;
      }
      const parsed = response.status === 200 ? responseSchemas.get_ark_wrap.safeParse(json) : undefined;
      const wrap = parsed?.success === true ? decodeBase64url(parsed.data.wrap) : undefined;
      return wrap ?? "network";
    },
  };
}
