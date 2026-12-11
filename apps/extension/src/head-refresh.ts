// The newest head of the account the extension can verify. The pairing pinned one head, the newest the phone held; a device removed since is
// still listed in it. Each time a view's offer or a take is checked, the extension reads the account's heads from the edge's public route (backend
// API spec, rule 94) and checks every one from the genesis against its pin (crypto objects spec, rule 203: it trusts none that a relay vouches for).
// The pairing's own head stays as it was, which the grant is held to on every connection; the newest verified head is kept beside it, and a chain
// that stops short of it is refused, so the newest only moves forward. A device the newest head no longer lists is then no device of the account.
import type { BundleChain, SyloCrypto } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { ACCOUNT_KEY, HEAD_KEY, type LinkStore, NEWEST_KEY } from "./link.ts";

/** One page of the account's heads, in order from `from`, and where the next page starts when there is one. */
export interface HeadPage {
  readonly heads: readonly Uint8Array[];
  readonly next?: number;
}

/** Where the heads come from: the edge's route, which anyone may read. Undefined when it can't be reached or answers anything but heads. */
export interface HeadSource {
  page(account: Uint8Array, from: number): Promise<HeadPage | undefined>;
}

/** The most pages read: a chain holds at most 1000 heads (backend API spec, rule 22) and a page 100. */
const MAX_PAGES = 11;
const MAX_HEAD_BYTES = 2_097_152;
const READ_MS = 8000;
/** The most bytes one answer may hold: a full page of 100 heads of an account with many devices is well within it, and an edge that sends more is refused. */
export const MAX_PAGE_BYTES = 1_048_576;

/** The answer's body as JSON, read up to `MAX_PAGE_BYTES` and no further. Undefined for one that is bigger, or isn't JSON. */
async function boundedJson(answer: Response): Promise<unknown> {
  const declared = Number(answer.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_PAGE_BYTES) {
    await answer.body?.cancel().catch(() => undefined);
    return undefined;
  }
  const reader = answer.body?.getReader();
  if (reader === undefined) {
    return undefined;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const read = await reader.read();
    if (read.done) {
      break;
    }
    size += read.value.length;
    if (size > MAX_PAGE_BYTES) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(read.value);
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.length;
  }
  return JSON.parse(new TextDecoder().decode(whole));
}

/** The newest verified head, and whether it lists a key; or why none could be had. */
export type Newest =
  | {
      readonly ok: true;
      /** The newest head's bytes, which the pin now is. */
      readonly head: Uint8Array;
      readonly seq: number;
      /** Whether the newest head lists a device key by its key id. */
      lists(kid: Uint8Array): boolean;
    }
  | { readonly ok: false; readonly code: string };

const same = (left: Uint8Array, right: Uint8Array): boolean => left.length === right.length && left.every((byte, at) => byte === right[at]);

const hex = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/** A page as the route answers it: heads in b64u, and where the next page starts. Undefined for anything else. */
function pageOf(body: unknown, from: number): HeadPage | undefined {
  const listed = body !== null && typeof body === "object" ? Reflect.get(body, "heads") : undefined;
  const next = body !== null && typeof body === "object" ? Reflect.get(body, "next") : undefined;
  if (!Array.isArray(listed) || (next !== undefined && !(typeof next === "number" && Number.isSafeInteger(next) && next > from))) {
    return undefined;
  }
  const heads: Uint8Array[] = [];
  for (const each of listed) {
    const head = typeof each === "string" ? decodeBase64url(each) : undefined;
    if (head === undefined || head.length === 0 || head.length > MAX_HEAD_BYTES) {
      return undefined;
    }
    heads.push(head);
  }
  return next === undefined ? { heads } : { heads, next };
}

/** The edge's `edge_heads` route, read from the origin the build names. */
export function edgeHeadSource(origin: string, fetchFn: typeof fetch = (...args) => fetch(...args)): HeadSource {
  return {
    async page(account, from) {
      try {
        const answer = await fetchFn(`${origin}/v1/heads/${encodeBase64url(account)}?from=${from}`, {
          method: "GET",
          credentials: "omit",
          signal: AbortSignal.timeout(READ_MS),
        });
        return answer.ok ? pageOf(await boundedJson(answer), from) : undefined;
      } catch {
        return undefined;
      }
    },
  };
}

/** A head the chain must hold at its place (crypto objects spec, rule 66). */
interface Pin {
  readonly account: Uint8Array;
  readonly seq: number;
  readonly head: Uint8Array;
}

export interface PinnedHeadsInput {
  readonly store: LinkStore;
  readonly crypto: SyloCrypto;
  readonly source: HeadSource;
  /** The clock for how old a verified head is; the platform's unless a test says. */
  readonly now?: () => number;
}

/** The newest head verified last, for the pairing it was read for, and when. */
interface Latest {
  readonly newest: Extract<Newest, { ok: true }>;
  readonly head: string;
  readonly account: string;
  readonly at: number;
}

export class PinnedHeads {
  readonly #input: PinnedHeadsInput;
  #line: Promise<unknown> = Promise.resolve();
  #latest: Latest | undefined;

  constructor(input: PinnedHeadsInput) {
    this.#input = input;
  }

  /** The newest head the account's chain holds that checks from the genesis against the pin; the pin is moved to it when it is later. One read at a time. */
  newest(): Promise<Newest> {
    const run = this.#line.then(() => this.#newest());
    this.#line = run.catch(() => undefined);
    return run;
  }

  /**
   * The newest head as `newest` reads it, unless one verified for this same pairing within the last `maxAgeMs` is at hand, which is then used
   * without another read of the whole chain. A take uses this, as it must answer inside the edge's short wait; an offer reads fresh, or uses the read that began when its view was opened (`ViewSessions.expect`).
   */
  async recent(maxAgeMs: number): Promise<Newest> {
    const latest = this.#latest;
    if (latest !== undefined && (this.#input.now ?? Date.now)() - latest.at <= maxAgeMs) {
      const kept = await this.#input.store.get([HEAD_KEY, ACCOUNT_KEY]);
      if (kept[HEAD_KEY] === latest.head && kept[ACCOUNT_KEY] === latest.account) {
        return latest.newest;
      }
    }
    return this.newest();
  }

  async #newest(): Promise<Newest> {
    const { store, source } = this.#input;
    const pinned = await this.#readPins();
    if (!pinned.ok) {
      return pinned;
    }
    const heads = await this.#read(source, pinned.account);
    if (heads === undefined) {
      return { ok: false, code: "heads_unavailable" };
    }
    const newest = this.#check(heads, pinned.pins);
    if (!newest.ok) {
      return newest;
    }
    // The pairing may have been made anew while the heads were being read: what was verified is of the old one, and is neither kept nor used.
    const again = await store.get([HEAD_KEY, ACCOUNT_KEY]);
    if (again[HEAD_KEY] !== pinned.kept[HEAD_KEY] || again[ACCOUNT_KEY] !== pinned.kept[ACCOUNT_KEY]) {
      return { ok: false, code: "pairing_changed" };
    }
    if (newest.seq > Math.max(...pinned.pins.map((pin) => pin.seq))) {
      await store.set({ [NEWEST_KEY]: encodeBase64url(newest.head) });
    }
    this.#latest = { newest, head: String(pinned.kept[HEAD_KEY]), account: String(pinned.kept[ACCOUNT_KEY]), at: (this.#input.now ?? Date.now)() };
    return newest;
  }

  /** The pairing's head and the newest verified after it, as pins, with the account they belong to. */
  async #readPins(): Promise<
    | { readonly ok: true; readonly account: Uint8Array; readonly pins: Pin[]; readonly kept: Record<string, unknown> }
    | { readonly ok: false; readonly code: string }
  > {
    const kept = await this.#input.store.get([HEAD_KEY, ACCOUNT_KEY, NEWEST_KEY]);
    const pinned = typeof kept[HEAD_KEY] === "string" ? decodeBase64url(kept[HEAD_KEY]) : undefined;
    const account = typeof kept[ACCOUNT_KEY] === "string" ? decodeBase64url(kept[ACCOUNT_KEY]) : undefined;
    if (pinned === undefined || account === undefined) {
      return { ok: false, code: "unpaired" };
    }
    // The pairing's head, and the newest this extension has verified since: the chain must hold both, so it never goes back past either.
    // A newest that is kept but doesn't read is no reason to drop it: the pairing is refused, as for an unreadable pairing head.
    const stored = kept[NEWEST_KEY];
    const newestPin = typeof stored === "string" ? decodeBase64url(stored) : undefined;
    const pins = stored !== undefined && newestPin === undefined ? undefined : this.#pins(account, pinned, newestPin);
    return pins === undefined ? { ok: false, code: "bad_pin" } : { ok: true, account, pins, kept };
  }

  /**
   * Runs `use` on the account's chain made of `heads`, which a call carried and which this extension trusts no more than a route's: the chain is checked
   * from the genesis against the pairing's pin and the newest verified after it (a chain that stops short of either, or forks from it, is refused), and `use`
   * runs while it is open. The newest is moved forward when this chain reaches further. One check at a time with the reads of `newest`.
   */
  chain<T>(
    heads: readonly Uint8Array[],
    use: (chain: BundleChain) => T,
  ): Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string }> {
    const run = this.#line.then(() => this.#withChain(heads, use));
    this.#line = run.catch(() => undefined);
    return run;
  }

  async #withChain<T>(
    heads: readonly Uint8Array[],
    use: (chain: BundleChain) => T,
  ): Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string }> {
    const pinned = await this.#readPins();
    if (!pinned.ok) {
      return pinned;
    }
    const [genesis, ...rest] = heads;
    const opened = genesis === undefined ? undefined : this.#input.crypto.openChain({ heads: [genesis], pinned: null });
    if (opened === undefined || !opened.ok) {
      return { ok: false, code: opened === undefined ? "chain_broken" : opened.code };
    }
    try {
      const held = this.#hold(opened.chain, rest, pinned.pins);
      if (!held.ok) {
        return held;
      }
      if (!same(opened.account, pinned.account)) {
        return { ok: false, code: "wrong_account" };
      }
      const value = use(opened.chain);
      const again = await this.#input.store.get([HEAD_KEY, ACCOUNT_KEY]);
      if (again[HEAD_KEY] !== pinned.kept[HEAD_KEY] || again[ACCOUNT_KEY] !== pinned.kept[ACCOUNT_KEY]) {
        return { ok: false, code: "pairing_changed" };
      }
      const last = opened.chain.last();
      const newest = heads.at(-1);
      if (newest !== undefined && last.seq > Math.max(...pinned.pins.map((pin) => pin.seq))) {
        await this.#input.store.set({ [NEWEST_KEY]: encodeBase64url(newest) });
      }
      return { ok: true, value };
    } finally {
      opened.chain.drop();
    }
  }

  /** The rest of the heads added to a chain that holds the genesis, and every pin held at its place. */
  #hold(chain: BundleChain, rest: readonly Uint8Array[], pins: readonly Pin[]): { readonly ok: true } | { readonly ok: false; readonly code: string } {
    for (const head of rest) {
      const extended = chain.extend(head);
      if (!extended.ok) {
        return { ok: false, code: extended.code };
      }
    }
    // The chain must hold each pinned head at its place and reach at least as far: one that stops short is a rollback, one that forks is a fork.
    for (const pin of pins) {
      const checked = chain.checkPin(pin);
      if (!checked.ok) {
        return { ok: false, code: checked.code };
      }
    }
    return chain.last().seq < Math.max(...pins.map((pin) => pin.seq)) ? { ok: false, code: "chain_rollback" } : { ok: true };
  }

  /** The heads from the genesis, checked head by head, and held to every pin. */
  #check(heads: readonly Uint8Array[], pins: readonly Pin[]): Newest {
    const [genesis, ...rest] = heads;
    const opened = genesis === undefined ? undefined : this.#input.crypto.openChain({ heads: [genesis], pinned: null });
    if (opened === undefined || !opened.ok) {
      return { ok: false, code: opened === undefined ? "chain_broken" : opened.code };
    }
    try {
      const held = this.#hold(opened.chain, rest, pins);
      if (!held.ok) {
        return held;
      }
      const last = opened.chain.last();
      const newest = heads.at(-1);
      if (newest === undefined) {
        return { ok: false, code: "chain_rollback" };
      }
      const kids = new Set(last.devices.flatMap((device) => device.keys.map((key) => hex(key.kid))));
      return { ok: true, head: newest, seq: last.seq, lists: (kid) => kids.has(hex(kid)) };
    } finally {
      opened.chain.drop();
    }
  }

  /** The pins the chain is held to: the pairing's head, and the newest kept after it when there is one. Either that doesn't decode is no pins at all. */
  #pins(account: Uint8Array, pinned: Uint8Array, newest: Uint8Array | undefined): Pin[] | undefined {
    const pins: Pin[] = [];
    for (const bytes of newest === undefined ? [pinned] : [pinned, newest]) {
      const decoded = this.#input.crypto.decodeObject("bundle", bytes);
      const seq = decoded.ok ? Number(decoded.object.seq) : Number.NaN;
      if (!decoded.ok || !Number.isSafeInteger(seq) || seq < 0) {
        return undefined;
      }
      pins.push({ account, seq, head: decoded.id });
    }
    return pins;
  }

  /** Every head from the genesis, page by page. */
  async #read(source: HeadSource, account: Uint8Array): Promise<Uint8Array[] | undefined> {
    const heads: Uint8Array[] = [];
    let from: number | undefined = 0;
    for (let pages = 0; from !== undefined; pages += 1) {
      const page: HeadPage | undefined = pages < MAX_PAGES ? await source.page(account, from) : undefined;
      if (page === undefined) {
        return undefined;
      }
      heads.push(...page.heads);
      from = page.next;
    }
    return heads;
  }
}

/** How often the newest head is read while the link is up, whether or not a view is open: about a quarter of an hour. */
export const WATCH_MS = 15 * 60 * 1000;

/**
 * Reads the newest head ahead of any view: when the link to the edge is admitted, and then every `WATCH_MS` while it stays up. A removal an honest
 * edge has served is then latched in the pin as soon as it is, and an edge that later serves the chain without it is refused as a rollback, not
 * believed. It lives with the link, whose keepalive holds the service worker awake; it ends when the link goes.
 *
 * What it cannot do is tell an edge that withheld the removal from the first: a second, independent source of heads is the only thing that does.
 */
export class HeadWatch {
  readonly #heads: { newest(): Promise<Newest> };
  readonly #timers: { every(run: () => void, ms: number): unknown; clear(timer: unknown): void };
  #timer: unknown;

  constructor(
    heads: { newest(): Promise<Newest> },
    timers: { every(run: () => void, ms: number): unknown; clear(timer: unknown): void } = {
      every: (run, ms) => setInterval(run, ms),
      clear: (timer) => clearInterval(timer as ReturnType<typeof setInterval>),
    },
  ) {
    this.#heads = heads;
    this.#timers = timers;
  }

  /** The link was admitted: the newest head is read now, and again each interval until the link goes. */
  admitted(): void {
    this.stop();
    this.#read();
    this.#timer = this.#timers.every(() => this.#read(), WATCH_MS);
  }

  /** The link is gone: nothing is read until it is admitted again. */
  stop(): void {
    if (this.#timer !== undefined) {
      this.#timers.clear(this.#timer);
      this.#timer = undefined;
    }
  }

  #read(): void {
    // A read that fails changes nothing: the pin stays where it was, and the next read tries again.
    void this.#heads.newest().catch(() => undefined);
  }
}
