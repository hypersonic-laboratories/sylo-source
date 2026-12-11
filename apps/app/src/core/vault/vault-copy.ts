// What a device keeps of its Vault between launches, so a launch shows the Vault from this device and the backend only brings what changed
// (the change feed, backend API spec rule 46) instead of every record again. The records kept are the envelopes exactly as the backend holds
// them, sealed to the vault's key and opened only inside the crypto core: nothing a launch could read here is plaintext, and a login's
// password and note never reach this code. They are kept one more time sealed by this device (the same device-cache seal the chat and the feed
// use, crypto objects spec rule 199), in slots of a few hundred records, so a device that isn't this one, or an account that isn't this one,
// opens nothing, and signing out wipes the shelf (core/cache/cache.ts `closeCache`).
//
// Kept apart from the app's small cache because it is larger than that cache's limits are, and never the record: a slot that doesn't open is
// dropped and the Vault is read from the backend as a device with no copy reads it. The web keeps none (its storage sits beside its software
// keys, so sealing there would protect nothing: core/cache/cache.ts `shelfNamed`).
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { type CacheLimits, type CacheSealer, type CacheShelf, SealedCache } from "../cache/sealed-cache.ts";
import type { StoredItem } from "./records.ts";

/** The kinds the vault keeps: a login, a never-fill site and an authenticator's seed (the card store keeps its own). */
export type CopiedKind = "login" | "never-fill" | "otp";

/** A record as the copy keeps it: its kind, address and version, and its envelope. */
export interface CopiedRecord extends StoredItem {
  readonly kind: CopiedKind;
}

/** The room the copy has on its shelf (`VAULT_COPY_SHELF`, apart from the app's cache): a Vault of ten thousand logins is about 7 MB sealed. */
export const VAULT_COPY_LIMITS: CacheLimits = { total: 128 * 1024 * 1024, slot: 4 * 1024 * 1024 };

/** The Vault this device kept, and what it is told to keep. Reading is by slot so a caller can open a few records and let the screen draw between. */
export interface VaultCopy {
  /** The slots that hold records, in the order to read them; none when nothing was kept. */
  slots(): readonly string[];
  /**
   * One slot's records, opened and parsed; a slot that doesn't open is dropped, and `undefined` is answered for it. A slot already held is answered from
   * what is held, never read again: what was put or removed since is newer than what the shelf has.
   */
  readSlot(slot: string): readonly CopiedRecord[] | undefined;
  /** The change feed's cursor the copy is as new as: every vault change up to it is in the records kept. Undefined for a copy that is not known to be. */
  cursor(): number | undefined;
  /** Keeps `record` in place of what was kept for its id. */
  put(record: CopiedRecord): void;
  /** Forgets the record `id`. */
  remove(id: string): void;
  /**
   * Says the records put and removed so far are as new as `cursor`; `undefined` says they are of no known point (a listing that did not end, a record
   * that would not open). What reaches the shelf is a cursor taken together with the slots it covers (see `flush`). `whole` says the vault listed every
   * record to say it: a slot that did not open is out of the copy until one has (its records are only back by a listing), so a cursor from the change
   * feed alone is not taken while one is.
   */
  setCursor(cursor: number | undefined, whole?: boolean): void;
  /**
   * Writes what changed, a slot at a time, giving up its turn between slots (or, given a `pace`, only once the stretch it counts has held the thread for
   * its budget). The cursor is taken in the same step as the slots to write and goes to the shelf only when every one of them was written and none waits
   * (a slot the shelf refused stays queued and the shelf's cursor is none until it is kept): the cursor on the shelf never runs ahead of the records on it.
   */
  flush(pause: () => Promise<void>, pace?: FlushPace): Promise<void>;
  /**
   * The same, taken over now: the pass under way and every pass still queued are let go of, and what waits is written in one. With no `pause` nothing
   * is given up between slots; with one, only when `pace` says the thread was held long enough, so a copy of any size holds it for a few milliseconds
   * at a time. For the app going to the background.
   */
  flushNow(pause?: () => Promise<void>, pace?: FlushPace): Promise<void>;
  /**
   * The copy's lifetime ends: what waits is written (as `flushNow`), then the copy takes no put, remove, cursor or write for good and lets go of what it
   * holds, the shelf left as it is. Everything queued is dropped. A copy belongs to one vault instance, which closes it as it goes away.
   */
  close(pause?: () => Promise<void>, pace?: FlushPace): Promise<void>;
  /** Settles once the copy has let go of its shelf (closed, or wiped): another copy of the same shelf may be opened after. */
  readonly released: Promise<void>;
  /** Forgets everything kept, and keeps nothing more: a copy that was wiped takes no put, no cursor and no write, whatever was under way. */
  wipe(): void;
}

/** How long a write may hold the thread: after `budgetMs` of `clock` it gives its turn up. */
export interface FlushPace {
  readonly budgetMs: number;
  readonly clock: () => number;
}

const META = "vault-meta";
const SLOT_PREFIX = "vault-copy:";
/** Version of what a slot holds: a copy of another shape is dropped. */
const SHAPE = 2;
/** The records a slot holds on average: a slot is opened, parsed and sealed whole, so it stays a few milliseconds' work however large the Vault is. */
const ROWS_PER_SLOT = 64;
/** The most slots there are: two characters of an id are twelve bits. */
const MAX_DEPTH = 12;
/** From this many records a re-cut is made in stretches (given a `pause`): below it, it is a few milliseconds' work and is made at once. */
const REGROUP_SLICED_FROM = 2048;
/** With no pace to count by, a re-cut gives its turn up after this many records. */
const REGROUP_CHUNK = 1024;

const KINDS: ReadonlySet<string> = new Set<CopiedKind>(["login", "never-fill", "otp"]);
const ALPHABET = `${Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i)).join("")}${Array.from({ length: 26 }, (_, i) => String.fromCharCode(97 + i)).join("")}0123456789-_`;

/** The depth for `count` records: slots 2^depth of them, each about `ROWS_PER_SLOT`. */
const depthFor = (count: number): number => Math.min(MAX_DEPTH, count <= ROWS_PER_SLOT ? 0 : Math.ceil(Math.log2(count / ROWS_PER_SLOT)));

/** The slot of `id` at `depth`: the first `depth` of the twelve bits its first two characters give, so ids (random) spread evenly and no read is needed to find it. */
function slotOf(id: string, depth: number): string {
  const first = Math.max(0, ALPHABET.indexOf(id.charAt(0)));
  const second = Math.max(0, ALPHABET.indexOf(id.charAt(1)));
  const bits = first * 64 + second;
  return `${SLOT_PREFIX}${depth}:${depth === 0 ? 0 : bits >> (MAX_DEPTH - depth)}`;
}

/** Whether a stretch of re-cutting is long enough: the budget `pace` counts is used, or with none, `REGROUP_CHUNK` records are placed. */
const stretchUp = (pace: FlushPace | undefined, started: number, since: number): boolean =>
  pace === undefined ? since >= REGROUP_CHUNK : pace.clock() - started >= pace.budgetMs;

interface Meta {
  readonly shape: number;
  readonly cursor: number | null;
  readonly depth: number;
  readonly slots: readonly string[];
}

const isMeta = (value: unknown): value is Meta =>
  typeof value === "object" &&
  value !== null &&
  Reflect.get(value, "shape") === SHAPE &&
  (Reflect.get(value, "cursor") === null || Number.isSafeInteger(Reflect.get(value, "cursor"))) &&
  Number.isSafeInteger(Reflect.get(value, "depth")) &&
  (Reflect.get(value, "depth") as number) >= 0 &&
  (Reflect.get(value, "depth") as number) <= MAX_DEPTH &&
  Array.isArray(Reflect.get(value, "slots")) &&
  (Reflect.get(value, "slots") as unknown[]).every((slot) => typeof slot === "string" && slot.startsWith(SLOT_PREFIX) && slot.length <= 40);

type Rows = readonly (readonly [string, string, number, string])[];
const isSlot = (value: unknown): value is { readonly rows: Rows } =>
  typeof value === "object" &&
  value !== null &&
  Array.isArray(Reflect.get(value, "rows")) &&
  (Reflect.get(value, "rows") as unknown[]).every(
    (row) => Array.isArray(row) && typeof row[0] === "string" && typeof row[1] === "string" && Number.isSafeInteger(row[2]) && typeof row[3] === "string",
  );

/** One pass of a flush: the cursor and the slots it covers, taken in one step, and whether every slot of them reached the shelf. */
interface Pass {
  readonly id: number;
  readonly cursor: number | undefined;
  /** How many times the cursor was voided when the pass was taken: a cursor voided since is not the pass's to write. */
  readonly voided: number;
  readonly slots: readonly string[];
  failed: boolean;
}

/**
 * The copy on a sealed cache: the records grouped into slots of about `ROWS_PER_SLOT` (by the first bits of their ids, so a record's slot is known without
 * reading), and one slot for the cursor, which names the slots and the depth. The cursor on the shelf is written last and only for a pass that wrote
 * everything it set out to, so a launch that finds a cursor finds the records it says it holds.
 */
export class SealedVaultCopy implements VaultCopy {
  readonly #cache: SealedCache;
  /** Whether the shelf is still this copy's: false once the cache was wiped under it (sign-out, another account). */
  readonly #live: () => boolean;
  /** Told each time the copy writes to its shelf, so a copy waiting for this one to let go can see it is still at work. */
  readonly #beat: () => void;
  /** The records by slot, as read or as put: shares each envelope's bytes with the vault, never a second copy of them. */
  #held = new Map<string, Map<string, CopiedRecord>>();
  readonly #dirty = new Set<string>();
  /** The slots on the shelf as its cursor slot names them, and the depth they were made at. */
  readonly #onShelf = new Set<string>();
  #depth: number;
  /** The cursor the vault says the records are as new as, and the one the shelf holds. */
  #cursor: number | undefined;
  #shelved: number | undefined;
  /** The slots the cursor slot on the shelf names. */
  #named: readonly string[];
  /** The slots a change of depth replaced: dropped once the cursor slot that names the new ones is written. */
  #replaced: string[] = [];
  #closed: boolean = false;
  /** Set by `close`: the copy takes nothing more, and writes what it had once. */
  #closing: boolean = false;
  /** A slot did not open and no listing has put its records back since: no cursor from the change feed alone is taken. */
  #lost: boolean = false;
  #pass = 0;
  /** Counts the times the cursor was said to be of no known point: a pass under way at the time does not write the cursor it took. */
  #voided = 0;
  /** Counts the takeovers (`flushNow`, `close`): a flush queued before one is dropped when its turn comes. */
  #turn = 0;
  /** Counts the records put and removed and the slots lost: a re-cut made in stretches is let go of when this moved while it was under way. */
  #edits = 0;
  #flushing: Promise<void> = Promise.resolve();
  readonly released: Promise<void>;
  #release: () => void = () => undefined;

  constructor(cache: SealedCache, live: () => boolean = () => true, beat: () => void = () => undefined) {
    this.#cache = cache;
    this.#live = live;
    this.#beat = beat;
    this.released = new Promise<void>((resolve) => {
      this.#release = resolve;
    });
    const meta = cache.read(META, isMeta);
    this.#cursor = meta?.cursor ?? undefined;
    this.#shelved = this.#cursor;
    this.#depth = meta?.depth ?? 0;
    this.#named = meta?.slots ?? [];
    for (const slot of meta?.slots ?? []) {
      this.#onShelf.add(slot);
    }
  }

  slots(): readonly string[] {
    return this.#gone() ? [] : [...this.#onShelf];
  }

  readSlot(slot: string): readonly CopiedRecord[] | undefined {
    if (this.#gone()) {
      return undefined;
    }
    const held = this.#held.get(slot);
    if (held !== undefined) {
      return [...held.values()];
    }
    if (!this.#onShelf.has(slot)) {
      return undefined;
    }
    const kept = this.#cache.read(slot, isSlot);
    if (kept === undefined) {
      this.#dropSlot(slot);
      return undefined;
    }
    const records: CopiedRecord[] = [];
    for (const [kind, id, version, envelope] of kept.rows) {
      const bytes = KINDS.has(kind) ? decodeBase64url(envelope) : undefined;
      if (bytes !== undefined) {
        records.push({ kind: kind as CopiedKind, id, version, envelope: bytes });
      }
    }
    this.#held.set(slot, new Map(records.map((record) => [record.id, record])));
    return records;
  }

  cursor(): number | undefined {
    return this.#gone() ? undefined : this.#cursor;
  }

  put(record: CopiedRecord): void {
    if (this.#refused()) {
      return;
    }
    this.#edits += 1;
    const slot = slotOf(record.id, this.#depth);
    this.#need(slot);
    const group = this.#held.get(slot) ?? new Map<string, CopiedRecord>();
    group.set(record.id, record);
    this.#held.set(slot, group);
    this.#dirty.add(slot);
  }

  remove(id: string): void {
    if (this.#refused()) {
      return;
    }
    this.#edits += 1;
    const slot = slotOf(id, this.#depth);
    this.#need(slot);
    if (this.#held.get(slot)?.delete(id) === true) {
      this.#dirty.add(slot);
    }
  }

  setCursor(cursor: number | undefined, whole: boolean = false): void {
    if (this.#refused()) {
      return;
    }
    if (whole) {
      // every record was listed and put: what a slot that did not open held is back
      this.#lost = false;
    }
    this.#cursor = this.#lost && !whole ? undefined : cursor;
    if (this.#cursor === undefined) {
      this.#voided += 1;
    }
  }

  flush(pause: () => Promise<void>, pace?: FlushPace): Promise<void> {
    // one flush after another: each writes what is waiting when its turn comes, unless a takeover (flushNow, close) came between
    const turn = this.#turn;
    this.#flushing = this.#flushing.then(() => (turn === this.#turn ? this.#write(false, pause, pace) : undefined)).catch(() => undefined);
    return this.#flushing;
  }

  flushNow(pause?: () => Promise<void>, pace?: FlushPace): Promise<void> {
    this.#turn += 1;
    return this.#write(false, pause, pace);
  }

  async close(pause?: () => Promise<void>, pace?: FlushPace): Promise<void> {
    if (this.#closing || this.#closed) {
      return this.released;
    }
    // from here on the copy takes nothing, and whatever was queued is dropped; what it holds now is written once, whole, and it lets go
    this.#closing = true;
    this.#turn += 1;
    try {
      await this.#write(true, pause, pace);
    } finally {
      this.#shut();
    }
  }

  wipe(): void {
    if (this.#closed) {
      return;
    }
    // the shelf is this copy's alone: everything on it goes, the index of its slots too
    this.#cache.clear();
    this.#shut();
  }

  /** Whether the copy is done with: wiped, or its shelf was wiped under it. Everything it holds is let go of the first time this is asked after. */
  #gone(): boolean {
    if (!this.#closed && !this.#live()) {
      this.#shut();
    }
    return this.#closed;
  }

  /** Whether nothing is taken any more: the copy is gone, or being closed. */
  #refused(): boolean {
    return this.#gone() || this.#closing;
  }

  #shut(): void {
    this.#release();
    this.#closed = true;
    this.#held = new Map();
    this.#dirty.clear();
    this.#onShelf.clear();
    this.#replaced = [];
    this.#cursor = undefined;
    this.#shelved = undefined;
    this.#pass += 1;
  }

  /** A slot on the shelf that was not read yet is read before it changes, so what it holds is never written over by a part of it. */
  #need(slot: string): void {
    if (!this.#held.has(slot) && this.#onShelf.has(slot)) {
      this.readSlot(slot);
    }
  }

  /**
   * The cursor and the slots to write, taken now, in one step. Undefined when there is nothing to do, or the copy is closing (but for its own last write), or
   * a later pass took over while the slots were being re-cut. A Vault that is large re-cuts its slots in stretches (given a `pause`), and the answer is then
   * a promise; a small one answers at once, as it always did.
   */
  #begin(last: boolean, pause: (() => Promise<void>) | undefined, pace: FlushPace | undefined): Pass | undefined | Promise<Pass | undefined> {
    if (this.#gone() || (this.#closing && !last)) {
      return undefined;
    }
    const id = ++this.#pass;
    const taken = (): Pass | undefined =>
      this.#gone() || id !== this.#pass ? undefined : { id, cursor: this.#cursor, voided: this.#voided, slots: [...this.#dirty], failed: false };
    const wanted = this.#recut();
    if (wanted === undefined) {
      return taken();
    }
    if (pause === undefined || this.#count() < REGROUP_SLICED_FROM) {
      this.#regroup(wanted, this.#cutAt(wanted));
      return taken();
    }
    return this.#regroupInStretches(wanted, id, pause, pace).then(taken);
  }

  /**
   * One pass: what waits, a slot at a time. Between slots the thread is given back when `pause` is given and the budget `pace` counts is used up (or, with
   * no `pace`, after every slot); with no `pause` nothing is given back. A shelf that fails leaves what it held, and no cursor says it is whole.
   */
  async #write(last: boolean, pause: (() => Promise<void>) | undefined, pace: FlushPace | undefined): Promise<void> {
    try {
      const begun = this.#begin(last, pause, pace);
      const pass = begun instanceof Promise ? await begun : begun;
      if (pass === undefined) {
        return;
      }
      let started = pace?.clock() ?? 0;
      for (const slot of pass.slots) {
        this.#writeSlot(pass, slot);
        if (pause !== undefined && (pace === undefined || pace.clock() - started >= pace.budgetMs)) {
          await pause();
          started = pace?.clock() ?? 0;
          if (this.#abandoned(pass)) {
            return;
          }
        }
      }
      this.#finish(pass);
    } catch {
      // a pass cut short by a throw writes no cursor (the one on the shelf stays as it was, and what was not written stays queued)
    }
  }

  /** A pass is let go of when the copy was wiped or a later pass (the app going away) took over: what it left is still queued. */
  #abandoned(pass: Pass): boolean {
    return this.#gone() || pass.id !== this.#pass;
  }

  /** Writes one slot of the pass; a slot the shelf will not take stays queued, and no cursor is written for the pass. */
  #writeSlot(pass: Pass, slot: string): void {
    if (this.#abandoned(pass) || !this.#dirty.has(slot)) {
      return;
    }
    if (this.#shelved !== undefined && (pass.cursor === undefined || pass.voided !== this.#voided)) {
      // what this slot now holds may differ from the shelf's cursor in a way the feed never tells (a record that would not open): that cursor goes first
      if (!this.#cache.write(META, { shape: SHAPE, cursor: null, depth: this.#depth, slots: this.#named })) {
        this.#cache.drop(META);
        this.#named = [];
      }
      this.#shelved = undefined;
    }
    const group = this.#held.get(slot);
    if (group === undefined || group.size === 0) {
      this.#dirty.delete(slot);
      this.#cache.drop(slot);
      this.#onShelf.delete(slot);
      return;
    }
    const rows = [...group.values()].map((record) => [record.kind, record.id, record.version, encodeBase64url(record.envelope)]);
    this.#beat();
    if (this.#cache.write(slot, { rows })) {
      this.#dirty.delete(slot);
      this.#onShelf.add(slot);
      return;
    }
    // what the slot held on the shelf is older than what is kept in memory: it goes, the slot stays queued, and the shelf's cursor is none until it is kept
    this.#cache.drop(slot);
    this.#onShelf.delete(slot);
    pass.failed = true;
  }

  /** The cursor slot of a pass: the pass's cursor when every slot it set out to write was written and none waits, else none. */
  #finish(pass: Pass): void {
    if (this.#abandoned(pass)) {
      return;
    }
    // the one place a cursor reaches the shelf: only one taken with the slots written, from a copy still open, and not voided since
    const cursor = pass.failed || pass.voided !== this.#voided || this.#lost || [...pass.slots].some((slot) => this.#dirty.has(slot)) ? undefined : pass.cursor;
    const listed = [...this.#onShelf];
    const unchanged = cursor === this.#shelved && this.#replaced.length === 0 && !this.#slotsChanged(listed);
    if (unchanged) {
      return;
    }
    if (this.#cache.write(META, { shape: SHAPE, cursor: cursor ?? null, depth: this.#depth, slots: listed })) {
      this.#shelved = cursor;
      this.#named = listed;
      for (const slot of this.#replaced) {
        this.#cache.drop(slot);
      }
      this.#replaced = [];
    } else if (this.#shelved !== undefined) {
      // the cursor slot could not be written: the one on the shelf may not name this pass's slots, and a cursor with none of them is none
      this.#cache.drop(META);
      this.#shelved = undefined;
      this.#named = [];
    }
  }

  #slotsChanged(listed: readonly string[]): boolean {
    if (listed.length !== this.#named.length) {
      return true;
    }
    const named = new Set(this.#named);
    return listed.some((slot) => !named.has(slot));
  }

  /** How many records are held. */
  #count(): number {
    let count = 0;
    for (const group of this.#held.values()) {
      count += group.size;
    }
    return count;
  }

  /**
   * The depth the slots are to be re-cut to when the Vault has grown or shrunk by a good deal, so they stay a few dozen records. Undefined where they stay,
   * and while a slot is unread (its records are not known), which is a copy that is being read, not written.
   */
  #recut(): number | undefined {
    const unread = [...this.#onShelf].some((slot) => !this.#held.has(slot));
    if (unread) {
      return undefined;
    }
    const count = this.#count();
    const wanted = depthFor(count);
    const grown = wanted > this.#depth && count > ROWS_PER_SLOT * 2 ** this.#depth * 1.5;
    const shrunk = wanted < this.#depth && count < ROWS_PER_SLOT * 2 ** this.#depth * 0.25;
    return grown || shrunk ? wanted : undefined;
  }

  /** The records as `depth` cuts them, all at once. */
  #cutAt(depth: number): Map<string, Map<string, CopiedRecord>> {
    const regrouped = new Map<string, Map<string, CopiedRecord>>();
    for (const group of this.#held.values()) {
      for (const record of group.values()) {
        this.#place(regrouped, record, depth);
      }
    }
    return regrouped;
  }

  #place(into: Map<string, Map<string, CopiedRecord>>, record: CopiedRecord, depth: number): void {
    const slot = slotOf(record.id, depth);
    const group = into.get(slot) ?? new Map<string, CopiedRecord>();
    group.set(record.id, record);
    into.set(slot, group);
  }

  /**
   * The same cut made in stretches, the thread given back between them (`pause`, when `pace` says the budget is used, else every `REGROUP_CHUNK` records), so a
   * first write of fifty thousand logins holds it no longer than any other. Nothing is changed until the cut is whole; a record put or removed meanwhile, or a
   * pass that took over, lets it go, and a put or remove is then cut at once, as a small Vault is.
   */
  async #regroupInStretches(wanted: number, id: number, pause: () => Promise<void>, pace: FlushPace | undefined): Promise<void> {
    const edits = this.#edits;
    const regrouped = await this.#cutInStretches(wanted, id, pause, pace);
    if (regrouped === undefined) {
      return;
    }
    if (this.#edits !== edits) {
      const again = this.#recut();
      if (again !== undefined) {
        this.#regroup(again, this.#cutAt(again));
      }
      return;
    }
    this.#regroup(wanted, regrouped);
  }

  /** The cut of `#regroupInStretches`, or undefined when the copy was let go of or a later pass took over meanwhile. */
  async #cutInStretches(
    wanted: number,
    id: number,
    pause: () => Promise<void>,
    pace: FlushPace | undefined,
  ): Promise<Map<string, Map<string, CopiedRecord>> | undefined> {
    const regrouped = new Map<string, Map<string, CopiedRecord>>();
    let started = pace?.clock() ?? 0;
    let since = 0;
    for (const group of [...this.#held.values()]) {
      for (const record of group.values()) {
        this.#place(regrouped, record, wanted);
        since += 1;
        if (stretchUp(pace, started, since)) {
          await pause();
          since = 0;
          started = pace?.clock() ?? 0;
          if (this.#gone() || id !== this.#pass) {
            return undefined;
          }
        }
      }
    }
    return regrouped;
  }

  /**
   * Takes the new cut: every record is in its new slot, and the old slots go once the cursor slot naming the new ones is written.
   */
  #regroup(wanted: number, regrouped: Map<string, Map<string, CopiedRecord>>): void {
    const old = new Set([...this.#onShelf, ...this.#held.keys()]);
    this.#replaced = [...new Set([...this.#replaced, ...old])].filter((slot) => !regrouped.has(slot));
    this.#depth = wanted;
    this.#held = regrouped;
    this.#dirty.clear();
    for (const slot of regrouped.keys()) {
      this.#dirty.add(slot);
    }
    // slots of the old cut that the new cut names too are rewritten; the rest wait to be dropped
    for (const slot of [...this.#onShelf]) {
      if (!regrouped.has(slot)) {
        this.#onShelf.delete(slot);
      }
    }
  }

  #dropSlot(slot: string): void {
    // a slot that did not open: what it held is lost, so no cursor says the copy is as new as the feed
    this.#edits += 1;
    this.#cache.drop(slot);
    this.#onShelf.delete(slot);
    this.#lost = true;
    this.#cursor = undefined;
    this.#voided += 1;
  }
}

/** The copy on `shelf`, sealed with this device's keys (`sealer`), within the limits a Vault needs. `live` says whether the shelf is still this copy's. */
export function sealedVaultCopy(shelf: CacheShelf, sealer: CacheSealer, limits: CacheLimits = VAULT_COPY_LIMITS, live: () => boolean = () => true): VaultCopy {
  return new SealedVaultCopy(new SealedCache(shelf, sealer, limits), live);
}

/**
 * How long a copy waits for the one before it to let go of the shelf while that one writes nothing, before it is given none (the Vault is then read as a
 * device with no copy reads it). A predecessor that is still writing is waited for: what it has left to write is what the wait is as long as.
 */
export const SHELF_WAIT_MS = 5000;
const turns = new WeakMap<CacheShelf, Promise<void>>();
/** How many times a copy wrote to the shelf, per shelf: a copy waiting for the shelf sees it is still at work. */
const beats = new WeakMap<CacheShelf, { n: number }>();

/** Whether the shelf was let go of: false once `waitMs` passed with the copy before writing nothing. */
async function released(before: Promise<void>, beat: { n: number }, waitMs: number): Promise<boolean> {
  for (;;) {
    const seen = beat.n;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const idle = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), waitMs);
    });
    const done = await Promise.race([before.then(() => true as const), idle]);
    clearTimeout(timer);
    if (done) {
      return true;
    }
    if (beat.n === seen) {
      return false;
    }
  }
}

/**
 * The copy on `input.shelf` for one vault instance, once the copy before it (the vault it replaces) has let go of the shelf: a shelf has one writer at a time,
 * so a replaced vault finishing its last write cannot run over what the next one writes. None where there is no shelf or no sealer. `wipes` counts the
 * wipes of the shelf (signing out): the copy is born at the count it finds and writes nothing once it has moved.
 */
export async function openVaultCopy(input: {
  readonly shelf: CacheShelf | undefined;
  readonly sealer: () => Promise<CacheSealer | undefined>;
  readonly wipes: () => number;
  readonly limits?: CacheLimits;
  readonly waitMs?: number;
}): Promise<VaultCopy | undefined> {
  const { shelf } = input;
  if (shelf === undefined) {
    return undefined;
  }
  const born = input.wipes();
  const before = turns.get(shelf) ?? Promise.resolve();
  const beat = beats.get(shelf) ?? { n: 0 };
  beats.set(shelf, beat);
  let free: () => void = () => undefined;
  const mine = new Promise<void>((resolve) => {
    free = resolve;
  });
  turns.set(
    shelf,
    before.then(() => mine),
  );
  const clear = await released(before, beat, input.waitMs ?? SHELF_WAIT_MS);
  const sealer = clear ? await input.sealer().catch(() => undefined) : undefined;
  if (sealer === undefined) {
    free();
    return undefined;
  }
  const copy = new SealedVaultCopy(
    new SealedCache(shelf, sealer, input.limits ?? VAULT_COPY_LIMITS),
    () => input.wipes() === born,
    () => {
      beat.n += 1;
    },
  );
  void copy.released.then(free);
  return copy;
}
