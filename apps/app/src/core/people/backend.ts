// The backend's people routes the app calls in this version (backend API spec, rules 178, 184, 185, 220 and 221; people spec, rules 1 to 4, 13 to
// 15): the person's own blocks (listed, made and removed, each write with this device's request proof), their own standing, and the records of the
// Terms version they accepted and of the AI consent they said yes to, each a date and no word of the text. Nothing here is about anyone but the
// person: a block names an account id, and no answer says whether that account exists or whether anyone blocked the person. The same in lab and in
// the default mode. Every proof is the crypto core's; this module moves bytes.
import { responseSchemas } from "@sylo/protocol/api/routes";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { NoCredentials } from "../chat/connection.ts";
import { type EnrollingDevice, proveRequest } from "../device/enroll.ts";
import type { BackendTarget } from "../recovery/backend.ts";

/** What the people routes need from this device: its account and its request proofs. `AppDevice` has both; the tests stand in for it. */
export type PeopleSigner = Pick<EnrollingDevice, "account" | "requestProof" | "requestProofAsync">;

/** A block as the backend answers it: the blocked account's id (b64u of 32 bytes), and when the block was first stored. */
export interface Block {
  readonly account: string;
  readonly at: number;
}

/**
 * The person's own standing (rule 184): restricted or not, the newest warning, the Terms version recorded, the one the deployment requires, and the
 * version of the AI consent the account said yes to (rule 220; never answered for the deployment's review address).
 */
export interface PeopleStanding {
  readonly restricted: boolean;
  readonly reason?: string;
  readonly warning?: { readonly reason: string; readonly at: number };
  readonly terms?: { readonly version: string; readonly at: number };
  readonly required?: string;
  readonly aiConsent?: { readonly version: string; readonly at: number };
}

/**
 * How a call ended: its answer; or the session is gone; or this device can't sign for the account just now; or the backend refused it, with
 * its code; or no answer came worth more than asking again.
 */
export type PeopleAnswer<T> = { readonly ok: true; readonly value: T } | PeopleFailure;

export interface PeopleBackend {
  /** Every block the person holds, read page by page (at most 5000 in all, rule 178). */
  listBlocks(): Promise<PeopleAnswer<readonly Block[]>>;
  /** Blocks `account`: a retry answers when the block was first stored. */
  block(account: string): Promise<PeopleAnswer<Block>>;
  /** Removes the person's block of `account`; answers alike whether there was one. */
  unblock(account: string): Promise<PeopleAnswer<null>>;
  standing(): Promise<PeopleAnswer<PeopleStanding>>;
  /** Records the Terms version the person accepted (`YYYY-MM-DD`); an older one than the backend holds changes nothing. Answers the record. */
  recordTerms(version: string): Promise<PeopleAnswer<{ readonly version: string; readonly at: number }>>;
  /** Records the version of the AI consent the person said yes to (rule 220), as `recordTerms` does the Terms'. Answers the record. */
  recordAiConsent(version: string): Promise<PeopleAnswer<{ readonly version: string; readonly at: number }>>;
  /** Withdraws the person's AI consent (rule 221): the record goes; answers alike whether there was one. */
  withdrawAiConsent(): Promise<PeopleAnswer<null>>;
}

const REQUEST_TIMEOUT_MS = 15_000;
/** The most `list_blocks` answers at once (rule 178). */
const PAGE = 1000;
/** A list longer than the most a person holds (5000) is not followed further: a backend that keeps answering `next` can't hold the app. */
const MAX_PAGES = 6;
const EMPTY = new Uint8Array();

/** A call that didn't end in an answer: every failure a people route reports. */
export type PeopleFailure =
  | { readonly ok: false; readonly reason: "signed_out" | "no_device" | "network" }
  | {
      readonly ok: false;
      readonly reason: "refused";
      readonly code: string;
      /** How many seconds the backend asks to wait before another try, where it says (`Retry-After`). */
      readonly retryAfter?: number;
    };

/** What a people route answered: its JSON on a 200, or why not. */
export type Called = { readonly ok: true; readonly json: unknown } | PeopleFailure;

/** One request to a people route: with `proof`, it carries this device's request proof for exactly these bytes (rule 85). */
export interface Call {
  readonly method: "GET" | "PUT" | "POST" | "DELETE";
  readonly path: string;
  readonly body?: string;
  readonly proof?: boolean;
}

/** The session's backend token as a header, or why there is none: a session that ended is signed out, anything else asks again later. */
async function bearer(target: BackendTarget): Promise<{ readonly ok: true; readonly authorization: string } | PeopleFailure> {
  try {
    return { ok: true, authorization: `Bearer ${await target.backendToken()}` };
  } catch (error) {
    return error instanceof NoCredentials && error.reason === "signed_out" ? { ok: false, reason: "signed_out" } : { ok: false, reason: "network" };
  }
}

/** This device's request proof for exactly this request (rule 85), or `no_device` when it can't sign for the session's account. */
async function proofOf(open: () => Promise<PeopleSigner | undefined>, call: Call): Promise<string | PeopleFailure> {
  const device = await open().catch(() => undefined);
  if (device === undefined) {
    return { ok: false, reason: "no_device" };
  }
  const body = call.body === undefined ? EMPTY : new TextEncoder().encode(call.body);
  try {
    return encodeBase64url(await proveRequest(device, { method: call.method, target: call.path, body, account: device.account() }));
  } catch {
    return { ok: false, reason: "no_device" };
  }
}

/** A response as the routes answer: its JSON on a 200, signed out on the backend's 401, a refusal's code on a 4xx that names one, else no answer. */
async function answerOf(response: Response): Promise<Called> {
  const json: unknown = await response.json().catch(() => undefined);
  if (response.status === 200) {
    return { ok: true, json };
  }
  const code = errorOf(json);
  if (response.status === 401 && code === "unauthenticated") {
    return { ok: false, reason: "signed_out" };
  }
  if (response.status < 400 || response.status >= 500 || code === undefined) {
    return { ok: false, reason: "network" };
  }
  const seconds = Number(response.headers.get("retry-after") ?? Number.NaN);
  return { ok: false, reason: "refused", code, ...(Number.isInteger(seconds) && seconds > 0 ? { retryAfter: seconds } : {}) };
}

/** A call to the people routes at `target`, with the session's token and, where asked, this device's request proof. */
export function peopleCaller(open: () => Promise<PeopleSigner | undefined>, target: BackendTarget): (request: Call) => Promise<Called> {
  const send = target.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
  return async (request: Call): Promise<Called> => {
    const auth = await bearer(target);
    if (!auth.ok) {
      return auth;
    }
    const headers: Record<string, string> = {
      authorization: auth.authorization,
      ...(request.body === undefined ? {} : { "content-type": "application/json" }),
    };
    if (request.proof === true) {
      const proof = await proofOf(open, request);
      if (typeof proof !== "string") {
        return proof;
      }
      headers["sylo-proof"] = proof;
    }
    try {
      const init = { method: request.method, headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) };
      return await answerOf(await send(`${target.origin}${request.path}`, request.body === undefined ? init : { ...init, body: request.body }));
    } catch {
      return { ok: false, reason: "network" };
    }
  };
}

export function peopleBackend(open: () => Promise<PeopleSigner | undefined>, target: BackendTarget): PeopleBackend {
  const call = peopleCaller(open, target);
  return {
    listBlocks: async () => {
      const blocks: Block[] = [];
      let after: string | undefined;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const query = after === undefined ? `?limit=${PAGE}` : `?after=${after}&limit=${PAGE}`;
        const answer = await call({ method: "GET", path: `/v1/blocks${query}` });
        if (!answer.ok) {
          return answer;
        }
        const parsed = responseSchemas.list_blocks.safeParse(answer.json);
        if (!parsed.success) {
          return { ok: false, reason: "network" };
        }
        blocks.push(...parsed.data.blocks.map((block) => ({ account: block.account, at: block.at })));
        after = parsed.data.next;
        if (after === undefined) {
          return { ok: true, value: blocks };
        }
      }
      return { ok: true, value: blocks };
    },
    block: async (account) => {
      const answer = await call({ method: "PUT", path: `/v1/blocks/${account}`, proof: true });
      if (!answer.ok) {
        return answer;
      }
      const parsed = responseSchemas.put_block.safeParse(answer.json);
      return parsed.success ? { ok: true, value: { account: parsed.data.account, at: parsed.data.at } } : { ok: false, reason: "network" };
    },
    unblock: async (account) => {
      const answer = await call({ method: "DELETE", path: `/v1/blocks/${account}`, proof: true });
      if (!answer.ok) {
        return answer;
      }
      return responseSchemas.delete_block.safeParse(answer.json).success ? { ok: true, value: null } : { ok: false, reason: "network" };
    },
    standing: async () => {
      const answer = await call({ method: "GET", path: "/v1/standing" });
      if (!answer.ok) {
        return answer;
      }
      const parsed = responseSchemas.get_standing.safeParse(answer.json);
      if (!parsed.success) {
        return { ok: false, reason: "network" };
      }
      const { restricted, reason, warning, terms, required, ai_consent: aiConsent } = parsed.data;
      return {
        ok: true,
        value: {
          restricted,
          ...(reason === undefined ? {} : { reason }),
          ...(warning === undefined ? {} : { warning: { reason: warning.reason, at: warning.at } }),
          ...(terms === undefined ? {} : { terms: { version: terms.version, at: terms.at } }),
          ...(required === undefined ? {} : { required }),
          ...(aiConsent === undefined ? {} : { aiConsent: { version: aiConsent.version, at: aiConsent.at } }),
        },
      };
    },
    recordTerms: async (version) => {
      const answer = await call({ method: "PUT", path: "/v1/terms", body: JSON.stringify({ version }), proof: true });
      if (!answer.ok) {
        return answer;
      }
      const parsed = responseSchemas.put_terms.safeParse(answer.json);
      return parsed.success ? { ok: true, value: { version: parsed.data.version, at: parsed.data.at } } : { ok: false, reason: "network" };
    },
    recordAiConsent: async (version) => {
      const answer = await call({ method: "PUT", path: "/v1/ai-consent", body: JSON.stringify({ version }), proof: true });
      if (!answer.ok) {
        return answer;
      }
      const parsed = responseSchemas.put_ai_consent.safeParse(answer.json);
      return parsed.success ? { ok: true, value: { version: parsed.data.version, at: parsed.data.at } } : { ok: false, reason: "network" };
    },
    withdrawAiConsent: async () => {
      const answer = await call({ method: "DELETE", path: "/v1/ai-consent", proof: true });
      if (!answer.ok) {
        return answer;
      }
      return responseSchemas.delete_ai_consent.safeParse(answer.json).success ? { ok: true, value: null } : { ok: false, reason: "network" };
    },
  };
}

function errorOf(json: unknown): string | undefined {
  if (typeof json !== "object" || json === null) {
    return undefined;
  }
  const code = Reflect.get(json, "error");
  return typeof code === "string" ? code : undefined;
}
