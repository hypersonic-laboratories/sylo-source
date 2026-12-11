// The join notice (backend API spec, rules 154 to 156), as the app sends and hears it. A device signed in to an account that doesn't list it
// yet asks the account's listed devices to look once it shows its code (joiner.ts): one app request with its session's backend token, no body
// and no proof. A phone hears of an ask from its push (a fixed alert of kind `join`, core/notifications); the desktop app, which has no push
// token, asks the backend every 20 seconds while it runs signed in on the account, and hears each new ask once (`JoinAskWatch`).
//
// Nothing here approves anything or carries anything that helps to: the ask names no pairing, and approving still takes the code the asking
// device shows and the person's presence on the approving one (approver.ts). Nothing here logs.
import { JOIN_NOTICE_MS, JOIN_NOTICE_POLL_MS, responseSchemas } from "@sylo/protocol/api/routes";
import type { FetchFn } from "../device/enroll.ts";

const TARGET = "/v1/join-notice";
const REQUEST_TIMEOUT_MS = 15_000;
const CODE = /^[a-z_]{1,40}$/;

/** What an ask got: how many of the account's push tokens it reached, or the backend's code (`network` when it couldn't be reached). */
export type AskAnswer = { readonly ok: true; readonly tokens: number; readonly sent: number } | { readonly ok: false; readonly code: string };

/** The newest ask's time while it is under 5 minutes old, none, or that the backend couldn't say. */
export type NewestAsk = { readonly ok: true; readonly at: number | undefined } | { readonly ok: false };

export interface JoinNoticeRoutes {
  /** `post_join_notice`, from this device, which isn't on the account yet. */
  ask(): Promise<AskAnswer>;
  /** `get_join_notice`, from a device on the account. */
  newest(): Promise<NewestAsk>;
}

/** The two routes at the backend `apiOrigin`, with the session's backend token. */
export function joinNoticeRoutes(input: {
  readonly apiOrigin: string;
  readonly backendToken: () => Promise<string>;
  readonly fetch?: FetchFn;
}): JoinNoticeRoutes {
  const fetchFn: FetchFn = input.fetch ?? ((url, init) => fetch(url, init));
  const call = async (method: "GET" | "POST"): Promise<{ readonly status: number; readonly json: unknown } | undefined> => {
    try {
      const token = await input.backendToken();
      const response = await fetchFn(`${input.apiOrigin}${TARGET}`, {
        method,
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      return { status: response.status, json: await response.json().catch(() => undefined) };
    } catch {
      return undefined;
    }
  };
  return {
    ask: async () => {
      const answer = await call("POST");
      if (answer === undefined) {
        return { ok: false, code: "network" };
      }
      if (answer.status !== 200) {
        const error = typeof answer.json === "object" && answer.json !== null ? Reflect.get(answer.json, "error") : undefined;
        return { ok: false, code: typeof error === "string" && CODE.test(error) ? error : "unexpected" };
      }
      const parsed = responseSchemas.post_join_notice.safeParse(answer.json);
      return parsed.success ? { ok: true, tokens: parsed.data.tokens, sent: parsed.data.sent } : { ok: false, code: "unexpected" };
    },
    newest: async () => {
      const answer = await call("GET");
      const parsed = answer?.status === 200 ? responseSchemas.get_join_notice.safeParse(answer.json) : undefined;
      return parsed?.success === true ? { ok: true, at: parsed.data.at } : { ok: false };
    },
  };
}

export interface JoinAskWatchInput {
  readonly newest: () => Promise<NewestAsk>;
  /** Told once of each ask it hears: the ask's time, which names it. */
  readonly heard: (at: number) => void;
  /** Told at each look that finds no ask: one heard earlier has been answered (an approval spends it) or has aged out, so its sheet has nothing left to ask. */
  readonly none?: () => void;
  readonly now?: () => number;
  readonly every?: number;
  /** Runs `act` after `ms`; the returned function cancels it. */
  readonly later?: (act: () => void, ms: number) => () => void;
}

function laterByTimer(act: () => void, ms: number): () => void {
  const timer = setTimeout(act, ms);
  return () => clearTimeout(timer);
}

/**
 * The desktop app's ear for asks: it asks the backend now and every 20 seconds after, one request at a time, and tells `heard` of an ask it
 * hasn't told before, while it is under 5 minutes old by this device's clock too. A failed look is tried at the next one; nothing is kept.
 */
export class JoinAskWatch {
  readonly #input: JoinAskWatchInput;
  readonly #now: () => number;
  readonly #later: (act: () => void, ms: number) => () => void;
  readonly #told = new Set<number>();
  #cancel: (() => void) | undefined;
  /** The watch's current run, while it is started: a look that comes back after a stop, or after a start that followed it, does nothing. */
  #run: object | undefined;

  constructor(input: JoinAskWatchInput) {
    this.#input = input;
    this.#now = input.now ?? Date.now;
    this.#later = input.later ?? laterByTimer;
  }

  start(): void {
    if (this.#run !== undefined) {
      return;
    }
    const run = {};
    this.#run = run;
    void this.#look(run);
  }

  stop(): void {
    this.#run = undefined;
    this.#cancel?.();
    this.#cancel = undefined;
  }

  async #look(run: object): Promise<void> {
    const answer = await this.#input.newest().catch((): NewestAsk => ({ ok: false }));
    if (this.#run !== run) {
      return;
    }
    const at = answer.ok ? answer.at : undefined;
    if (answer.ok && at === undefined) {
      this.#input.none?.();
    }
    // An ask this device's clock already puts past its 5 minutes is one no pairing is left for (rule 156): not worth a sheet.
    if (at !== undefined && !this.#told.has(at) && Math.abs(this.#now() - at) < JOIN_NOTICE_MS) {
      this.#told.add(at);
      this.#input.heard(at);
    }
    this.#cancel = this.#later(() => void this.#look(run), this.#input.every ?? JOIN_NOTICE_POLL_MS);
  }
}
