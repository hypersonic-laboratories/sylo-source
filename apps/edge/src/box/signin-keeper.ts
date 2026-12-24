// The sign-in requests that are open, kept across a restart or an eviction of the object (box/signins.ts). A request lives as long as its task waits on
// it, and a restart used to forget it while the task that waits on it stayed in storage: nothing then told the task, and a device that answered late
// was refused. Each open request is written when it opens and dropped when it ends. What it holds names a site the
// person signs in at, so it is sealed with their other words (scope `core`, kind `signin`) once their session is open, and opened again when keys
// are next held: the way a place is kept (`place-keeper.ts`). It holds no seal and no login: only the box's offer (its fill key and the page it
// is for), which the box itself keeps for as long as the request lives.
import type { RecordContext } from "../sealed-store.ts";
import { SIGNIN_MAX_MS, type SignInOffer } from "./signins.ts";

/** Where the sealed requests sit in the object's storage. */
export const SIGNINS_KEY = "box.signins";
/**
 * Where the window in which a code is awaited sits: plain, keyless and content-free (times and the random ids of messages judged to be codes, never a site, a
 * run, a digit or a word). It is what decides, with no key held and no request restored, whether a code-shaped message is a code.
 */
export const CODE_WINDOW_KEY = "box.signins.code";
/**
 * Where the ids of messages judged codes while this Sylo is held back from a computer sit: plain, keyless and content-free (random ids and when each was noted). The move
 * back keeps it over the package that replaces the storage (`home/back.ts`), and the next save folds it into the window (`SigninKeeper.save`).
 */
export const HELD_IDS_KEY = "box.signins.held";
/** How long after the last code request that was open (or after it ended) a code-shaped message is still judged a code: 15 minutes. */
export const CODE_TAIL_MS = 15 * 60_000;
/** How long a message id judged a code is remembered, and how many are: a resend of it is judged a code whatever has ended since. */
export const JUDGED_MS = 7 * 24 * 3_600_000;
export const JUDGED_MAX = 256;

const CONTEXT: RecordContext = Object.freeze({ use: "record", scope: "core", kind: "signin", id: "open", version: 1 });

/** An open request as it is kept: everything the request needs to be offered to a device again, none of it an answer. */
export interface KeptRequest {
  readonly requestId: string;
  readonly runId: string;
  readonly offer: SignInOffer;
  readonly expires: number;
  readonly submit: number | undefined;
  readonly mail: boolean;
  /** For a link's request: the mail the task's last link was opened from, and what came before it, is not read for it (a replay); kept so an eviction does not forget it. */
  readonly after?: number | undefined;
  /** Whether the look by itself was begun for it already (rule 739): a device's word after a restart begins no other. */
  readonly autoTried?: boolean | undefined;
  /** Whether that look is over (a restart after it begins none), and whether a look a restart cut short was begun again, once (`SignIns.#afterRestart`). */
  readonly mailOver?: boolean | undefined;
  readonly lookResumed?: boolean | undefined;
  /** Whether a device asked the person for it (`signin_hold` `level`): after a restart it is still theirs to answer. */
  readonly asked?: boolean | undefined;
  /** For a code's request: the address the page said the code was emailed to (rule 739); only that inbox is read. Content: kept sealed, never logged. */
  readonly sentTo?: string | undefined;
}

/** What the keeper reads of the object's storage and keys. */
export interface SigninKeeperHost {
  readonly kv: { get(key: string): unknown; put(key: string, value: unknown): void; delete(key: string): void };
  /** The keys, or nothing while the object holds none (a Sylo without a sealed store). */
  keys():
    | { readonly unlocked: boolean; seal(ctx: RecordContext, plaintext: Uint8Array): Uint8Array; open(ctx: RecordContext, sealed: Uint8Array): Uint8Array }
    | undefined;
  /** Whether this Sylo is held back from a computer: the ids noted then wait under `HELD_IDS_KEY` until the package is in (they are not folded into a window it replaces). */
  holding?(): boolean;
}

/** The window as it is kept: when a code stops being awaited, and the ids judged to be codes with when each was judged, oldest first. */
export interface CodeWindow {
  readonly until: number;
  readonly ids: readonly (readonly [string, number])[];
}

export class SigninKeeper {
  readonly #host: SigninKeeperHost;
  /** The latest set written or read, kept for the moments no key opens the storage. */
  #latest: readonly KeptRequest[] = [];
  /** Whether a write was refused for want of keys: written as soon as keys are held. */
  #pending = false as boolean;

  constructor(host: SigninKeeperHost) {
    this.#host = host;
  }

  /**
   * The open requests now, sealed at once when keys are held, else as soon as they are (`flush`). The window in which a code is awaited is written first and
   * whatever the keys: it is raised to a code request's end plus the tail while one is open, and lowered (to the tail from now at most) only when none is.
   */
  save(requests: readonly KeptRequest[], now: number): void {
    this.#latest = requests;
    const ends = requests.flatMap((each) => (awaitsCode(each) ? [each.expires] : []));
    const held = this.#window(now);
    const until = ends.length > 0 ? Math.max(held.until, ...ends.map((end) => end + CODE_TAIL_MS)) : Math.min(held.until, now + CODE_TAIL_MS);
    // The ids noted while this Sylo was held back are folded in once the package is in (while it is still to come, the window here is one it replaces).
    const folding = this.#host.holding?.() !== true;
    this.#windowIs({ until, ids: folding ? this.#withHeld(held.ids, now) : held.ids });
    if (folding) {
      this.#host.kv.delete(HELD_IDS_KEY);
    }
    this.#write();
  }

  /**
   * Whether a message whose words are code-shaped is judged a code at `now`: the window is open, or its id was judged one before. Read and noted in one
   * synchronous step (no await between the test and the write), so a resend of a judged id is a code whatever has ended, restarted or been lost since. A
   * Sylo that kept requests before the window was kept (a record of requests and none of the window) counts as open until its next save.
   */
  judge(id: string, now: number, awaitedUntil?: number): boolean {
    const held = this.#window(now);
    const legacy = this.#host.kv.get(CODE_WINDOW_KEY) === undefined && this.#host.kv.get(SIGNINS_KEY) !== undefined;
    // An id noted while this Sylo was held back from a computer is judged too (`judgeHeld`).
    if (
      !(held.until > now || legacy || awaitedUntil !== undefined) &&
      !held.ids.some(([each]) => each === id) &&
      !this.#heldIds(now).some(([each]) => each === id)
    ) {
      return false;
    }
    // Writing the ids makes the record exist, which ends "legacy": so a legacy window is written open, as long as a request can be, until the next save lowers it.
    // A code request open in memory (`awaitedUntil`, its end) raises the window as a save would, so a save that failed to write it leaves no live request with a shut window.
    const until = Math.max(held.until, legacy ? now + SIGNIN_MAX_MS + CODE_TAIL_MS : 0, awaitedUntil === undefined ? 0 : awaitedUntil + CODE_TAIL_MS);
    this.#windowIs({ until, ids: [...held.ids.filter(([each]) => each !== id), [id, now]] });
    return true;
  }

  /**
   * While this Sylo is held back from a computer, a code-shaped message is judged a code by its shape alone: the object holds no window then (the move home wiped it, and the
   * Sylo's own is at the computer until the package is in), so none can be read. Its id is noted in one synchronous step under `HELD_IDS_KEY`, which the move back keeps over
   * the package, and judged a code from then on (`judge`) whatever window the package brings. The next save folds it into the window.
   */
  judgeHeld(id: string, now: number): true {
    this.#host.kv.put(HELD_IDS_KEY, {
      ids: this.#heldIds(now)
        .filter(([each]) => each !== id)
        .concat([[id, now]])
        .slice(-JUDGED_MAX),
    });
    return true;
  }

  /** Keys came: a write that waited for them is made now. */
  flush(): void {
    if (this.#pending) {
      this.#write();
    }
  }

  /** The requests kept, opened; none when no key opens them or the value is unreadable. A missing or unreadable value is kept as it is. */
  load(): readonly KeptRequest[] {
    const keys = this.#host.keys();
    const held = this.#host.kv.get(SIGNINS_KEY);
    if (keys === undefined || !keys.unlocked || !(held instanceof ArrayBuffer || ArrayBuffer.isView(held))) {
      return this.#latest;
    }
    try {
      const bytes = held instanceof ArrayBuffer ? new Uint8Array(held) : new Uint8Array(held.buffer, held.byteOffset, held.byteLength);
      const json: unknown = JSON.parse(new TextDecoder().decode(keys.open(CONTEXT, bytes)));
      return Array.isArray(json) ? json.flatMap((each) => (kept(each) ? [each] : [])) : [];
    } catch {
      return [];
    }
  }

  // The window as kept, the ids that have lapsed let go; an unreadable or missing value is no window.
  #window(now: number): CodeWindow {
    const held = this.#host.kv.get(CODE_WINDOW_KEY) as { until?: unknown; ids?: unknown } | undefined;
    const ids = idsOf(held, now);
    return { until: typeof held?.until === "number" ? held.until : 0, ids };
  }

  // The ids noted while held back from a computer, those that have lapsed let go; an unreadable or missing value is none.
  #heldIds(now: number): readonly (readonly [string, number])[] {
    return idsOf(this.#host.kv.get(HELD_IDS_KEY), now);
  }

  // The window's ids with the held ones joined (an id in both kept once, at the later time), oldest first.
  #withHeld(ids: readonly (readonly [string, number])[], now: number): readonly (readonly [string, number])[] {
    const noted = this.#heldIds(now);
    if (noted.length === 0) {
      return ids;
    }
    const joined = new Map<string, number>();
    for (const [id, at] of [...ids, ...noted]) {
      joined.set(id, Math.max(at, joined.get(id) ?? 0));
    }
    return [...joined].sort((one, other) => one[1] - other[1]);
  }

  // Written with the oldest ids let go past the most kept. Always written, so that a Sylo with a window is told from one that kept
  // requests before it (`judge`).
  #windowIs(window: CodeWindow): void {
    const ids = window.ids.slice(-JUDGED_MAX);
    this.#host.kv.put(CODE_WINDOW_KEY, { until: window.until, ids });
  }

  #write(): void {
    const keys = this.#host.keys();
    if (keys === undefined) {
      return;
    }
    if (this.#latest.length === 0) {
      this.#host.kv.delete(SIGNINS_KEY);
      this.#pending = false;
      return;
    }
    if (!keys.unlocked) {
      // never plaintext: held in memory until a key can seal it
      this.#pending = true;
      return;
    }
    try {
      this.#host.kv.put(SIGNINS_KEY, keys.seal(CONTEXT, new TextEncoder().encode(JSON.stringify(this.#latest))));
      this.#pending = false;
    } catch {
      this.#pending = true;
    }
  }
}

// The ids a record keeps, those that have lapsed let go; an unreadable value keeps none.
function idsOf(record: unknown, now: number): readonly (readonly [string, number])[] {
  const ids = (record as { ids?: unknown } | undefined)?.ids;
  return Array.isArray(ids)
    ? ids.flatMap((each: unknown) =>
        Array.isArray(each) && typeof each[0] === "string" && typeof each[1] === "number" && now - each[1] < JUDGED_MS ? [[each[0], each[1]] as const] : [],
      )
    : [];
}

/** Whether a request waits for a code the person can type: a code's field, not a link's. */
function awaitsCode(request: KeptRequest): boolean {
  return request.offer.field === "code" && !("link" in request.offer);
}

function kept(value: unknown): value is KeptRequest {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const each = value as Record<string, unknown>;
  const offer = each.offer as Record<string, unknown> | undefined;
  return (
    typeof each.requestId === "string" &&
    typeof each.runId === "string" &&
    typeof each.expires === "number" &&
    typeof each.mail === "boolean" &&
    (each.after === undefined || typeof each.after === "number") &&
    (each.autoTried === undefined || typeof each.autoTried === "boolean") &&
    (each.mailOver === undefined || typeof each.mailOver === "boolean") &&
    (each.lookResumed === undefined || typeof each.lookResumed === "boolean") &&
    (each.asked === undefined || typeof each.asked === "boolean") &&
    (each.sentTo === undefined || typeof each.sentTo === "string") &&
    typeof offer === "object" &&
    offer !== null &&
    (typeof offer.fill === "string" || (offer.link === true && (offer.where === "cloud" || offer.where === "chrome"))) &&
    typeof offer.origin === "string" &&
    typeof offer.top === "string" &&
    typeof offer.field === "string" &&
    typeof offer.username === "boolean" &&
    (offer.identifier === undefined || offer.identifier === true)
  );
}

// ---- the attempts

/** Where the sealed attempts sit in the object's storage. */
export const ATTEMPTS_KEY = "box.signin-attempts";

const ATTEMPTS_CONTEXT: RecordContext = Object.freeze({ use: "record", scope: "core", kind: "signin", id: "attempts", version: 1 });

/**
 * A sign-in attempt as it is kept (`signin-flow.ts`), so an evicted or restarted object resumes it instead of leaving its task with a false word and its card
 * with no attempt behind it. It holds the machine's counters and the person's own words it was told (the account they named, the address the page said the code went
 * to), sealed with the open requests; never a password, a code, a seed or a link, and nothing the page said.
 */
export interface KeptAttempt {
  readonly id: string;
  readonly runId: string;
  readonly site: string;
  readonly sentTo?: string | undefined;
  readonly as?: string | undefined;
  readonly byCode: boolean;
  /** The page said the code went to the person's phone by text (`--texted`); absent for no. */
  readonly texted?: true | undefined;
  /** Why the person was asked to type the code, while the attempt waited on them for one. */
  readonly codeAsk?: "texted" | "missing" | undefined;
  /** Where the person's own email stands in this attempt (`ownEmail`): the state only, never the address; absent for none. */
  readonly own?: "pending" | "typed" | undefined;
  readonly named: number;
  readonly approved: boolean;
  /**
   * The login site of the request the device's answer approved (crypto objects rule 181); absent in a record kept before it was, whose approval then covers no
   * further request: the next one asks the device again (fails closed).
   */
  readonly approvedSite?: string | undefined;
  /** The login site the attempt is bound to, from its first ask; absent before it asked, or in a record kept before it was. */
  readonly loginSite?: string | undefined;
  /** The task's live word, one of the fixed set. */
  readonly word: string;
  /** The time the automatic part has used, the running stretch included. */
  readonly autoMs: number;
  readonly personWaiting: boolean;
  readonly needsSteps: number;
  readonly wayIns: number;
  readonly tries: readonly (readonly [string, number])[];
  readonly passwordRefused: boolean;
  readonly passwordFilled: boolean;
  readonly submitted: boolean;
  readonly movedDevice: boolean;
  /** No saved login is filled in this attempt: the person called it wrong earlier in the task. */
  readonly barred: boolean;
  /** The request the attempt waited on, and the kind of field it was for. */
  readonly request?: string | undefined;
  readonly waitKind?: "password" | "code" | "identifier" | undefined;
}

/** A site where a saved login was called wrong in a task: it is not filled again there in that task. */
export interface KeptWrong {
  readonly runId: string;
  readonly site: string;
}

export interface KeptAttempts {
  readonly attempts: readonly KeptAttempt[];
  readonly wrong: readonly KeptWrong[];
}

export class AttemptKeeper {
  readonly #host: SigninKeeperHost;
  #latest: KeptAttempts = { attempts: [], wrong: [] };
  #pending = false as boolean;
  #written = "";

  constructor(host: SigninKeeperHost) {
    this.#host = host;
  }

  save(list: KeptAttempts): void {
    this.#latest = list;
    this.#write();
  }

  flush(): void {
    if (this.#pending) {
      this.#write();
    }
  }

  load(): KeptAttempts {
    const keys = this.#host.keys();
    const held = this.#host.kv.get(ATTEMPTS_KEY);
    if (keys === undefined || !keys.unlocked || !(held instanceof ArrayBuffer || ArrayBuffer.isView(held))) {
      return this.#latest;
    }
    try {
      const bytes = held instanceof ArrayBuffer ? new Uint8Array(held) : new Uint8Array(held.buffer, held.byteOffset, held.byteLength);
      const json: unknown = JSON.parse(new TextDecoder().decode(keys.open(ATTEMPTS_CONTEXT, bytes)));
      const each = (json ?? {}) as { attempts?: unknown; wrong?: unknown };
      return {
        attempts: Array.isArray(each.attempts) ? each.attempts.filter(keptAttempt) : [],
        wrong: Array.isArray(each.wrong) ? each.wrong.filter(keptWrong) : [],
      };
    } catch {
      return { attempts: [], wrong: [] };
    }
  }

  #write(): void {
    const keys = this.#host.keys();
    if (keys === undefined) {
      return;
    }
    if (this.#latest.attempts.length === 0 && this.#latest.wrong.length === 0) {
      this.#host.kv.delete(ATTEMPTS_KEY);
      this.#pending = false;
      this.#written = "";
      return;
    }
    if (!keys.unlocked) {
      this.#pending = true;
      return;
    }
    const json = JSON.stringify(this.#latest);
    if (json === this.#written && !this.#pending) {
      return;
    }
    try {
      this.#host.kv.put(ATTEMPTS_KEY, keys.seal(ATTEMPTS_CONTEXT, new TextEncoder().encode(json)));
      this.#written = json;
      this.#pending = false;
    } catch {
      this.#pending = true;
    }
  }
}

const isKind = (value: unknown): boolean => value === "password" || value === "code" || value === "identifier";

function keptAttempt(value: unknown): value is KeptAttempt {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const each = value as Record<string, unknown>;
  const text = (name: string): boolean => typeof each[name] === "string";
  const count = (name: string): boolean => typeof each[name] === "number" && Number.isFinite(each[name]);
  const flag = (name: string): boolean => typeof each[name] === "boolean";
  return (
    text("id") &&
    text("runId") &&
    text("site") &&
    text("word") &&
    (each.sentTo === undefined || text("sentTo")) &&
    (each.as === undefined || text("as")) &&
    (each.approvedSite === undefined || text("approvedSite")) &&
    (each.loginSite === undefined || text("loginSite")) &&
    (each.request === undefined || text("request")) &&
    (each.waitKind === undefined || isKind(each.waitKind)) &&
    (each.texted === undefined || each.texted === true) &&
    (each.codeAsk === undefined || each.codeAsk === "texted" || each.codeAsk === "missing") &&
    (each.own === undefined || each.own === "pending" || each.own === "typed") &&
    ["named", "autoMs", "needsSteps", "wayIns"].every(count) &&
    ["byCode", "approved", "personWaiting", "passwordRefused", "passwordFilled", "submitted", "movedDevice", "barred"].every(flag) &&
    Array.isArray(each.tries) &&
    each.tries.every((pair) => Array.isArray(pair) && pair.length === 2 && typeof pair[0] === "string" && typeof pair[1] === "number")
  );
}

function keptWrong(value: unknown): value is KeptWrong {
  const each = value as Record<string, unknown> | null;
  return typeof each === "object" && each !== null && typeof each.runId === "string" && typeof each.site === "string";
}
