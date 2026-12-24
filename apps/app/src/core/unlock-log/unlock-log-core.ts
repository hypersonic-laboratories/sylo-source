// The Unlock Log on this device (backend API spec, rules 69 to 78; key release spec, rule 37): read from the backend a page at a time, each
// page checked by the core's `verify_log` against the log pin and the entries this device appended before anything is shown, each entry
// opened by the core, said as what it is, and the `release` entries compared with the receipt chain head your Sylo lists. While a screen
// watches, it reads again every half minute and whenever your Sylo lists a new head, so a background release shows within a minute.
import type { LogFork, LogHead } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { RoutinesFrame } from "@sylo/protocol/client/frames";
import type { RoutineEvent } from "../chat/store.ts";
import { type BackendTarget, BackendUnreachable, fetchChain } from "../recovery/backend.ts";
import { fetchLogPage, fetchPlatforms, type ServedLogEntry } from "./backend.ts";
import type { LogReader } from "./core-reader.ts";
import { type DeviceRef, describe, deviceRef, type OpenedEntry, openEntry, pageHashes, type UnlockLogEntry } from "./entries.ts";
import { type KeptLog, KeptLogUnavailable, type LogKeeper } from "./keeper.ts";
import { checkReleases, noteHead, noteMatched, type ReleasesCheck, type ReleasesHead } from "./receipts.ts";

/** What reading needs of this device: its id, the core's reader, and taking the account's newer heads, whose devices sign carried pins. */
export interface UnlockLogDevice {
  readonly id: Uint8Array;
  logReader(): LogReader;
  adoptChain(heads: readonly Uint8Array[]): Promise<boolean>;
}

/** What reading needs of the chat: the routines your Sylo lists, for the receipt chain's head and the routines' titles. */
export interface UnlockLogChat {
  getSnapshot(): { readonly routines: RoutinesFrame | undefined };
  onRoutines(listener: (event: RoutineEvent) => void): () => void;
}

export interface UnlockLogSource {
  /** This device, or undefined where it can't run the crypto core. */
  readonly device: () => Promise<UnlockLogDevice | undefined>;
  readonly target: BackendTarget;
  readonly keeper: LogKeeper;
  readonly chat?: UnlockLogChat;
  readonly now?: () => number;
}

/** The log's checks: the hash chain and the pins as `verify_log` found them (undefined before the first read), and the receipt chain's. */
export interface UnlockLogChecks {
  readonly chain?: { readonly ok: true; readonly seq: number } | { readonly ok: false; readonly code: string; readonly fork?: UnlockLogFork };
  readonly releases: ReleasesCheck;
  /** How many keys' carried pins the person set aside on this device (rule 73), said for good since nothing brings them back; absent for none. */
  readonly setAside?: number;
}

/**
 * A fork as this device shows it (backend API spec, rule 73): the entry whose hash it holds, that hash and the one the log now gives it (in
 * base64url), and, when an entry's carried log pin showed it, that entry, the key that signed the pin and what became of that key.
 */
export interface UnlockLogFork {
  readonly seq: number;
  readonly held: string;
  readonly served: string;
  readonly pin?: ForkSigner;
}

/** The key whose carried log pin showed a fork, as the chain this device holds says of it. */
export interface ForkSigner {
  /** The entry that carried the pin. */
  readonly entry: number;
  /** The key id, base64url: what `setAside` takes. */
  readonly key: string;
  /** The device the key belongs to; `unlisted` once the last head lists that device no more. */
  readonly device: DeviceRef;
  /** The first head after the key's last listing that doesn't list it, and when its device made it; absent while the last head lists it. */
  readonly unlisted?: { readonly seq: number; readonly at: number };
  /** The key's device is gone from the account too: it was removed, rather than its key replaced. */
  readonly isDeviceRemoved: boolean;
  /** The last head no longer lists the key, so the person may set its pins aside on this device; a listed key's never can be. */
  readonly canSetAside: boolean;
}

/**
 * Why a read failed: the backend wasn't reached (no connection, or an answer that isn't the spec's), this device's store couldn't be read
 * or written, or the crypto core couldn't check what was served.
 */
export type ReadFailure = "unreachable" | "storage" | "crypto";

export interface UnlockLogSnapshot {
  /** `reading` the first time; `unavailable` where this device can't read the log (no crypto core). */
  readonly status: "idle" | "reading" | "ready" | "unavailable";
  /** Why the last read failed, when it did: what was read before stays. */
  readonly failure?: ReadFailure;
  /** Every entry, newest first; none while the chain check fails, as a device shows a log only once it verified it (rule 71). */
  readonly entries: readonly UnlockLogEntry[];
  readonly checks: UnlockLogChecks;
  readonly readAt?: number;
}

/** How often a watched log is read again: half a minute, so a release shows within a minute of being logged. */
export const WATCH_MS = 30_000;
/** A page of 100 entries each; a log longer than this many pages is read no further. */
const MAX_PAGES = 1000;

const INITIAL: UnlockLogSnapshot = Object.freeze({
  status: "idle",
  entries: [],
  checks: { releases: { state: "unknown", restarts: [] } },
} satisfies UnlockLogSnapshot);

export class UnlockLogCore {
  readonly #source: UnlockLogSource;
  readonly #now: () => number;
  readonly #listeners = new Set<() => void>();
  readonly #stopHearing: () => void;
  #snapshot: UnlockLogSnapshot = INITIAL;
  #watchers = 0;
  #timer: ReturnType<typeof setInterval> | undefined;
  #reading: Promise<void> | undefined;
  #again: boolean = false;
  /** What this run of the app verified: the pin it reached, every entry opened, and the hashes carried pins may name. */
  #pin: LogHead | undefined;
  #loaded: boolean = false;
  #opened: OpenedEntry[] = [];
  readonly #hashes = new Map<number, Uint8Array>();
  #platforms: ReadonlyMap<string, string> = new Map();
  #lastHead: string | undefined;

  constructor(source: UnlockLogSource) {
    this.#source = source;
    this.#now = source.now ?? Date.now;
    this.#stopHearing =
      source.chat?.onRoutines((event) => {
        if (event.kind === "routines") {
          void this.#heardHead(event.routines.releases);
        }
      }) ?? (() => undefined);
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): UnlockLogSnapshot => this.#snapshot;

  /** Reads while the returned function isn't called: now, then every half minute and at each new receipt head. */
  watch(): () => void {
    this.#watchers += 1;
    if (this.#watchers === 1) {
      this.#timer = setInterval(() => void this.refresh(), WATCH_MS);
    }
    void this.refresh();
    return () => {
      this.#watchers -= 1;
      if (this.#watchers === 0 && this.#timer !== undefined) {
        clearInterval(this.#timer);
        this.#timer = undefined;
      }
    };
  }

  /**
   * Reads what is new, or everything the first time; a read asked for while one runs follows it. Settles, never rejecting, once the read it
   * asked for is done, however it went: the snapshot then says how.
   */
  refresh(): Promise<void> {
    if (this.#reading !== undefined) {
      this.#again = true;
      return this.#reading;
    }
    const reading = (async () => {
      do {
        this.#again = false;
        await this.#read().catch((error: unknown) => this.#set({ failure: failureOf(error), status: this.#loaded ? "ready" : "idle" }));
      } while (this.#again);
      // in the same step as the last look at `#again`, so a read asked for after it starts a new reading instead of joining one that ended
      this.#reading = undefined;
    })();
    this.#reading = reading;
    return reading;
  }

  dispose(): void {
    this.#stopHearing();
    if (this.#timer !== undefined) {
      clearInterval(this.#timer);
    }
    this.#listeners.clear();
  }

  async #read(): Promise<void> {
    const { target, keeper } = this.#source;
    const device = await this.#source.device();
    if (device === undefined) {
      this.#set({ status: "unavailable" });
      return;
    }
    const isFirst = !this.#loaded;
    if (isFirst) {
      this.#set({ status: "reading" });
      // Newer heads first, so pins carried by a device added since are judged against its keys (rule 75); the log is read without them.
      await fetchChain(target).then(
        (heads) => device.adoptChain(heads),
        () => false,
      );
      this.#platforms = await fetchPlatforms(target).catch(() => this.#platforms);
    }
    const reader = device.logReader();
    const account = reader.account();
    const kept = await keeper.read(account);
    // The first read goes from the log's start, holding the kept pin as a kept hash, so every entry shown is one this read verified.
    const read = await this.#readPages(
      device,
      reader,
      isFirst ? undefined : this.#pin,
      isFirst ? [...kept.appended, ...(kept.pin === undefined ? [] : [kept.pin])] : kept.appended,
      kept.setAside,
    );
    if (!read.ok) {
      // nothing of the read before is kept: its releases were compared with entries no longer shown
      const fork = read.fork === undefined ? undefined : await this.#forkSeen(reader, read.fork);
      const chain = { ok: false, code: read.code, ...(fork === undefined ? {} : { fork }) } as const;
      const checks = { chain, releases: { state: "unknown", restarts: kept.restarts }, ...asideOf(kept) } as const;
      this.#set({ status: "ready", failure: undefined, entries: [], checks, readAt: this.#now() });
      return;
    }
    const { pin } = read;
    this.#opened = isFirst ? read.opened : [...this.#opened, ...read.opened];
    this.#loaded = true;
    this.#pin = pin;
    await keeper.change(account, (current) => ({
      ...current,
      ...(pin === undefined ? {} : { pin }),
      appended: current.appended.filter((entry) => pin === undefined || entry.seq > pin.seq),
    }));
    await this.#show(reader, account, pin);
  }

  /**
   * Reads every page after `pin`, each checked by `verify_log` with the hashes held and those of earlier entries a carried pin names, and
   * opened: the entries and the pin reached, or the code the first page that fails is refused with.
   */
  async #readPages(
    device: UnlockLogDevice,
    reader: LogReader,
    from: LogHead | undefined,
    held: readonly LogHead[],
    dismissed: readonly Uint8Array[],
  ): Promise<
    | { readonly ok: true; readonly opened: OpenedEntry[]; readonly pin: LogHead | undefined }
    | { readonly ok: false; readonly code: string; readonly fork?: LogFork }
  > {
    let pin = from;
    let after = from?.seq ?? 0;
    const opened: OpenedEntry[] = [];
    const open = this.#pageOpener(device, reader);
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const served = await fetchLogPage(this.#source.target, after);
      const checked = await open(served.entries);
      const named = checked.flatMap(({ checked: entry }) => {
        const hash = entry.pin === undefined ? undefined : this.#hashes.get(entry.pin.seq);
        return entry.pin === undefined || hash === undefined ? [] : [{ seq: entry.pin.seq, hash }];
      });
      const verified = reader.verify({
        ...(pin === undefined ? {} : { pin }),
        kept: [...held, ...named],
        ...(served.head === undefined ? {} : { head: served.head }),
        entries: checked.map((each) => each.checked),
        dismissed,
      });
      if (!verified.ok) {
        return verified;
      }
      for (const [seq, hash] of pageHashes(served.entries, verified.pin)) {
        this.#hashes.set(seq, hash);
      }
      opened.push(...checked.map((each) => each.opened));
      pin = verified.pin ?? pin;
      if (served.next === undefined) {
        break;
      }
      after = served.next;
    }
    return { ok: true, opened, pin };
  }

  /**
   * Opens each page of one read. A pin by a key no head held here lists is judged only once the newer heads are in (rule 75): they are fetched
   * for the first such pin of the read, and its page opened again. Heads that can't be had fail the read, which the next one makes again: judged
   * without them, the entry would be kept as suspect for as long as the app runs.
   */
  #pageOpener(device: UnlockLogDevice, reader: LogReader): (entries: readonly ServedLogEntry[]) => Promise<ReturnType<typeof openEntry>[]> {
    let isFetched = false;
    return async (entries) => {
      const opened = entries.map((entry) => openEntry(reader, entry));
      const isUnknown = opened.some(({ checked: { pinSigner } }) => pinSigner !== undefined && reader.keyHistory(pinSigner.by) === undefined);
      if (isFetched || !isUnknown) {
        return opened;
      }
      const heads = await fetchChain(this.#source.target);
      isFetched = true;
      return (await device.adoptChain(heads)) ? entries.map((entry) => openEntry(reader, entry)) : opened;
    };
  }

  /** Compares the releases with the head your Sylo lists, keeps the head matched, and shows every entry with its checks. */
  async #show(reader: LogReader, account: Uint8Array, pin: LogHead | undefined): Promise<void> {
    const { keeper } = this.#source;
    const routines = this.#source.chat?.getSnapshot().routines;
    const head = routines?.releases;
    let kept = head === undefined ? await keeper.read(account) : await keeper.change(account, (current) => noteHead(current, head, this.#now()));
    const releases = checkReleases({
      head,
      entries: this.#opened,
      kept,
      now: this.#now(),
      verify: (receipt, previous) => reader.verifyReceipt(receipt, previous),
    });
    if (head !== undefined && releases.matched !== undefined) {
      const matched = releases.matched;
      kept = await keeper.change(account, (current) => noteMatched(current, head.since, matched));
    }
    const titles = new Map((routines?.routines ?? []).flatMap((listed) => (listed.title === undefined ? [] : [[listed.routine, listed.title] as const])));
    const device = await this.#source.device();
    const entries = describe(this.#opened, {
      thisDevice: device === undefined ? "" : encodeBase64url(device.id),
      platforms: this.#platforms,
      titles,
      releases: releases.entries,
    });
    this.#set({
      status: "ready",
      failure: undefined,
      entries,
      checks: { chain: { ok: true, seq: pin?.seq ?? 0 }, releases: { ...releases.check, restarts: kept.restarts }, ...asideOf(kept) },
      readAt: this.#now(),
    });
  }

  /**
   * Sets aside, on this device, the carried log pins of the key whose pin showed the fork the log was refused for (rule 73), as the person
   * asked after seeing it, and reads again. Only that key, and only while the last head no longer lists it; whether it is set aside.
   */
  async setAside(key: string): Promise<boolean> {
    const { chain } = this.#snapshot.checks;
    const signer = chain?.ok === false ? chain.fork?.pin : undefined;
    const kid = decodeBase64url(key);
    const device = await this.#source.device();
    if (signer?.key !== key || !signer.canSetAside || kid === undefined || device === undefined) {
      return false;
    }
    await this.#source.keeper.change(device.logReader().account(), (kept) => ({ ...kept, setAside: [...kept.setAside, kid] }));
    await this.refresh();
    return true;
  }

  /** A fork the core found, as the person sees it: the hashes, and for a carried pin's, whose key signed it and what became of it. */
  async #forkSeen(reader: LogReader, fork: LogFork): Promise<UnlockLogFork> {
    const seen = { seq: fork.seq, held: encodeBase64url(fork.held), served: encodeBase64url(fork.served) };
    const history = fork.pin === null ? undefined : reader.keyHistory(fork.pin.by);
    if (fork.pin === null || history === undefined) {
      return seen;
    }
    const device = await this.#source.device();
    const context = { thisDevice: device === undefined ? "" : encodeBase64url(device.id), platforms: this.#platforms };
    const pin: ForkSigner = {
      entry: fork.pin.entry,
      key: encodeBase64url(fork.pin.by),
      device: history.deviceListed ? deviceRef(encodeBase64url(history.device), context) : { kind: "unlisted" },
      ...(history.unlisted === null ? {} : { unlisted: { seq: history.unlisted.seq, at: history.unlisted.at } }),
      isDeviceRemoved: !history.deviceListed,
      canSetAside: !fork.pin.current,
    };
    return { ...seen, pin };
  }

  /** A head your Sylo lists: noted with when it was first seen, and read at once while a screen watches. */
  async #heardHead(head: ReleasesHead | undefined): Promise<void> {
    const named = head === undefined ? undefined : `${head.since}:${head.seq ?? ""}:${head.id ?? ""}`;
    if (head === undefined || named === this.#lastHead) {
      return;
    }
    this.#lastHead = named;
    const device = await this.#source.device();
    if (device === undefined) {
      return;
    }
    await this.#source.keeper.change(device.logReader().account(), (current) => noteHead(current, head, this.#now()));
    if (this.#watchers > 0) {
      void this.refresh();
    }
  }

  /** Changes the snapshot; a `failure` given as undefined clears it. */
  #set(change: Partial<Omit<UnlockLogSnapshot, "failure">> & { readonly failure?: ReadFailure | undefined }): void {
    const { failure, ...rest } = { ...this.#snapshot, ...change };
    this.#snapshot = { ...rest, ...(failure === undefined ? {} : { failure }) };
    for (const listener of this.#listeners) {
      listener();
    }
  }
}

const asideOf = (kept: KeptLog): Pick<UnlockLogChecks, "setAside"> => (kept.setAside.length === 0 ? {} : { setAside: kept.setAside.length });

function failureOf(error: unknown): ReadFailure {
  if (error instanceof BackendUnreachable) {
    return "unreachable";
  }
  return error instanceof KeptLogUnavailable ? "storage" : "crypto";
}
