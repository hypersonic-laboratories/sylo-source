/**
 * What the app keeps of the person's data on this device between launches, so a launch paints what they last saw at once and the network only
 * brings what changed. Each slot (a chat's newest page, the feed's edition, the Mepedia pages) is one envelope the crypto core seals with this
 * device's keys (crypto objects spec, rule 199): JSON in, sealed bytes on the shelf, and nothing of the person's in the clear on disk. Only
 * this device opens it, for this account: another account's or another device's envelope doesn't open, and is dropped.
 *
 * Kept small and disposable: at most `limits.total` bytes in all and `limits.slot` per slot, the least recently written slots dropped first;
 * a slot that doesn't open, or doesn't read, is dropped; signing out wipes the shelf. The cache is never the record: what comes from your Sylo
 * always replaces it.
 */

/** Seals and opens one slot's bytes with this device's keys; undefined where the core refuses (another account's keys, a stale epoch). */
export interface CacheSealer {
  /** Who the envelopes are sealed for (the account and this device, as text): a shelf kept for anyone else is wiped before use. */
  readonly owner: string;
  seal(slot: string, plaintext: Uint8Array): Uint8Array | undefined;
  open(slot: string, envelope: Uint8Array): Uint8Array | undefined;
}

/** Where the sealed bytes lie: a key-value store of the app's own, apart from its settings (MMKV on a phone, IndexedDB on the web: ./idb-shelf.ts). */
export interface CacheShelf {
  getBytes(key: string): Uint8Array | undefined;
  setBytes(key: string, value: Uint8Array): void;
  getText(key: string): string | undefined;
  setText(key: string, value: string): void;
  remove(key: string): void;
  clear(): void;
}

export interface CacheLimits {
  /** Bytes of sealed envelopes on the shelf, in all. */
  readonly total: number;
  /** Bytes of one slot's envelope: a larger value is not kept. */
  readonly slot: number;
}

export const CACHE_LIMITS: CacheLimits = { total: 8 * 1024 * 1024, slot: 1024 * 1024 };

/**
 * A slot's name: a kind and at most two ids. It may name what it holds (a page's address), so it never lies on the shelf in the clear: the index
 * that maps each name to its shelf key is itself sealed, and the shelf keys are counters (`s:17`) that say nothing.
 */
const SLOT = /^[a-z][a-z0-9-]{0,31}(:[A-Za-z0-9_./-]{1,96}){0,2}$/;
export const OWNER_KEY = "owner";
export const INDEX_KEY = "index";
/** The sealed index's own slot in its context: no slot name can be it (`isSlotName` refuses `#`). */
export const INDEX_SLOT = "#index";
export const shelfKey = (key: number) => `s:${key}`;

type Entry = { readonly key: number; readonly bytes: number; readonly at: number };
/** What the sealed index says: the next shelf key, and each slot's key, size and when it was written. The chats' store keeps the same (core/chats/sealed-chats.ts). */
export type Index = { readonly next: number; readonly slots: Readonly<Record<string, Entry>> };
export const EMPTY_INDEX: Index = { next: 1, slots: {} };

/** Who the envelopes on a shelf are sealed for, as its cache wrote it; none on one that holds nothing. */
export const ownerOn = (shelf: CacheShelf): string | undefined => shelf.getText(OWNER_KEY);

export function isSlotName(slot: string): boolean {
  return SLOT.test(slot);
}

export class SealedCache {
  readonly #shelf: CacheShelf;
  readonly #sealer: CacheSealer;
  readonly #limits: CacheLimits;
  readonly #now: () => number;
  #index: Index;

  constructor(shelf: CacheShelf, sealer: CacheSealer, limits: CacheLimits = CACHE_LIMITS, now: () => number = Date.now) {
    this.#shelf = shelf;
    this.#sealer = sealer;
    this.#limits = limits;
    this.#now = now;
    // a shelf kept for another account or device opens nothing here: it goes before anything is read
    if (shelf.getText(OWNER_KEY) !== sealer.owner) {
      shelf.clear();
      shelf.setText(OWNER_KEY, sealer.owner);
    }
    this.#index = this.#readIndex();
  }

  /** Whether `slot` has something kept (read or not). */
  has(slot: string): boolean {
    return isSlotName(slot) && this.#index.slots[slot] !== undefined;
  }

  /** The value kept in `slot`, opened and parsed, when `isValue` takes it; a slot that doesn't open or read is dropped. */
  read<T>(slot: string, isValue: (value: unknown) => value is T): T | undefined {
    const entry = isSlotName(slot) ? this.#index.slots[slot] : undefined;
    if (entry === undefined) {
      return undefined;
    }
    const value = this.#open(slot, this.#shelf.getBytes(shelfKey(entry.key)));
    if (value === undefined || !isValue(value)) {
      this.drop(slot);
      return undefined;
    }
    return value;
  }

  /**
   * Keeps `value` in `slot`, sealed, in place of what was there; false when it is not kept. A value too large drops what the slot held (it is
   * older than what the app now has); one the core won't seal (keys not open yet) leaves the slot as it was.
   */
  write(slot: string, value: unknown): boolean {
    const text = JSON.stringify(value);
    return text !== undefined && this.writeJson(slot, new TextEncoder().encode(text));
  }

  /** `write` of a value already turned into JSON's UTF-8 bytes, for a caller that had them anyway (a size check), so the value is not turned into text twice. */
  writeJson(slot: string, json: Uint8Array): boolean {
    if (!isSlotName(slot)) {
      return false;
    }
    const envelope = this.#sealer.seal(slot, json);
    if (envelope === undefined) {
      return false;
    }
    if (envelope.byteLength > this.#limits.slot) {
      this.drop(slot);
      return false;
    }
    const before = this.#index;
    const was = before.slots[slot];
    const key = was?.key ?? before.next;
    if (!this.#put(shelfKey(key), envelope)) {
      return false;
    }
    this.#index = {
      next: was === undefined ? before.next + 1 : before.next,
      slots: { ...before.slots, [slot]: { key, bytes: envelope.byteLength, at: this.#now() } },
    };
    // where nothing is ever let go, an index that names the slot already says all it has to
    if (was !== undefined && this.#limits.total === Number.POSITIVE_INFINITY) {
      return true;
    }
    this.#evict(slot);
    if (!this.#writeIndex() && was === undefined) {
      // a slot the index on the shelf doesn't name is gone at the next launch: it was never kept
      this.#remove(shelfKey(key));
      this.#index = before;
      return false;
    }
    return true;
  }

  /** The slots with something kept that go by `kind`, or by it and more after a colon. */
  slotsOf(kind: string): readonly string[] {
    return Object.keys(this.#index.slots).filter((slot) => slot === kind || slot.startsWith(`${kind}:`));
  }

  drop(slot: string): void {
    const entry = this.#index.slots[slot];
    if (entry === undefined) {
      return;
    }
    this.#remove(shelfKey(entry.key));
    const { [slot]: _gone, ...rest } = this.#index.slots;
    this.#index = { next: this.#index.next, slots: rest };
    this.#writeIndex();
  }

  /** Forgets everything on the shelf, the index with it: for a shelf this cache alone lies on. */
  clear(): void {
    try {
      this.#shelf.clear();
      this.#shelf.setText(OWNER_KEY, this.#sealer.owner);
    } catch {
      // a shelf that can't be cleared holds only what the index no longer names
    }
    this.#index = EMPTY_INDEX;
  }

  get owner(): string {
    return this.#sealer.owner;
  }

  /** Bytes kept, in all. */
  size(): number {
    return Object.values(this.#index.slots).reduce((sum, entry) => sum + entry.bytes, 0);
  }

  /** The least recently written slots go until the shelf is within its total; the one just written stays. */
  #evict(kept: string): void {
    let total = this.size();
    if (total <= this.#limits.total) {
      return;
    }
    const oldest = Object.entries(this.#index.slots)
      .filter(([slot]) => slot !== kept)
      .sort((a, b) => a[1].at - b[1].at);
    const rest = { ...this.#index.slots };
    for (const [slot, entry] of oldest) {
      if (total <= this.#limits.total) {
        break;
      }
      this.#remove(shelfKey(entry.key));
      delete rest[slot];
      total -= entry.bytes;
    }
    this.#index = { next: this.#index.next, slots: rest };
  }

  #seal(slot: string, value: unknown): Uint8Array | undefined {
    const text = JSON.stringify(value);
    return text === undefined ? undefined : this.#sealer.seal(slot, new TextEncoder().encode(text));
  }

  #open(slot: string, envelope: Uint8Array | undefined): unknown {
    const plaintext = envelope === undefined ? undefined : this.#sealer.open(slot, envelope);
    try {
      return plaintext === undefined ? undefined : JSON.parse(new TextDecoder().decode(plaintext));
    } catch {
      return undefined;
    }
  }

  /** The index as sealed on the shelf; a shelf whose index doesn't open is cleared (its envelopes are no one's we can find). */
  #readIndex(): Index {
    if (this.#shelf.getBytes(INDEX_KEY) === undefined) {
      return EMPTY_INDEX;
    }
    const index = readIndex(this.#open(INDEX_SLOT, this.#shelf.getBytes(INDEX_KEY)));
    if (index === undefined) {
      this.#shelf.clear();
      this.#shelf.setText(OWNER_KEY, this.#sealer.owner);
      return EMPTY_INDEX;
    }
    return index;
  }

  #writeIndex(): boolean {
    const envelope = this.#seal(INDEX_SLOT, this.#index);
    return envelope !== undefined && this.#put(INDEX_KEY, envelope);
  }

  /** A shelf that refuses a write (full storage) keeps what it had: the cache never throws into the app. */
  #put(key: string, envelope: Uint8Array): boolean {
    try {
      this.#shelf.setBytes(key, envelope);
      return true;
    } catch {
      return false;
    }
  }

  #remove(key: string): void {
    try {
      this.#shelf.remove(key);
    } catch {
      // what can't be removed is an envelope the index no longer names
    }
  }
}

export function readIndex(value: unknown): Index | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const next: unknown = Reflect.get(value, "next");
  const slots: unknown = Reflect.get(value, "slots");
  if (typeof next !== "number" || !Number.isSafeInteger(next) || next < 1 || typeof slots !== "object" || slots === null) {
    return undefined;
  }
  const kept: Record<string, Entry> = {};
  for (const [slot, entry] of Object.entries(slots)) {
    const key: unknown = Reflect.get(entry ?? {}, "key");
    const bytes: unknown = Reflect.get(entry ?? {}, "bytes");
    const at: unknown = Reflect.get(entry ?? {}, "at");
    if (isSlotName(slot) && typeof key === "number" && key < next && typeof bytes === "number" && typeof at === "number") {
      kept[slot] = { key, bytes, at };
    }
  }
  return { next, slots: kept };
}
