// The chats' store as it lies on its shelf (./chat-shelf.ts): the sealed cache's own form (../cache/sealed-cache.ts), slot for slot, so a store a build before
// this one kept opens as it was, sealed and opened by a device that answers by promise. A phone's native core and the desktop's answer at once; a browser's
// key page, a frame of another origin, only by `postMessage`.
//
// So every slot is opened once, when the store opens, and what it holds is kept here as the JSON it was sealed from: a read answers from that at once, as the
// engine reads its store wherever it works out what it shows. A write is taken here at once, so the next read, and the next write worked out from it, has it;
// it is sealed and put on the shelf after the writes before it, in the order they were made, and says once it is there whether it was kept. One that wasn't
// leaves the slot as the shelf has it, unless a later write took its place meanwhile. Nothing is let go for room, as nothing of the chats may be.
//
// An open changes nothing on the shelf after its first await (`settle` does, once the open is known to be the store's), and a store closed for good
// (`discard`) changes nothing at all; one only closed still writes what it took.
import { type CacheShelf, EMPTY_INDEX, INDEX_KEY, INDEX_SLOT, type Index, isSlotName, OWNER_KEY, ownerOn, readIndex, shelfKey } from "../cache/sealed-cache.ts";

/**
 * Seals and opens one slot's bytes with this device's keys, by promise: undefined where the core refuses. An open that refuses while the keys themselves don't
 * open throws instead (./chat-shelf.ts `ChatsShut`), so a store is never taken for damaged, and let go, while it is the keys that are missing.
 */
export interface ChatsSealer {
  readonly owner: string;
  seal(slot: string, plaintext: Uint8Array): Promise<Uint8Array | undefined>;
  open(slot: string, envelope: Uint8Array): Promise<Uint8Array | undefined>;
}

const decoder = new TextDecoder();

/** The JSON a slot's bytes say; undefined for bytes that don't read. */
function parsed(json: Uint8Array | undefined): unknown {
  try {
    return json === undefined ? undefined : JSON.parse(decoder.decode(json));
  } catch {
    return undefined;
  }
}

/** The first step of an open: the shelf made `owner`'s, cleared where it was anyone else's, and its sealed index; none on a shelf with none. */
export function indexOn(shelf: CacheShelf, owner: string): Uint8Array | undefined {
  if (ownerOn(shelf) !== owner) {
    shelf.clear();
    shelf.setText(OWNER_KEY, owner);
  }
  return shelf.getBytes(INDEX_KEY);
}

/**
 * The second: the index, from what its envelope opened to (none on a shelf with none), and the envelope of each slot it names, read from the shelf at once.
 * `isLost` says the index didn't open or read: what lies on the shelf can't be found, and `settle` clears it. Nothing here changes the shelf.
 */
export function slotsIn(
  shelf: CacheShelf,
  sealed: { readonly json: Uint8Array | undefined } | undefined,
): { readonly index: Index; readonly isLost: boolean; readonly named: readonly { readonly slot: string; readonly envelope: Uint8Array | undefined }[] } {
  const read = sealed === undefined ? EMPTY_INDEX : readIndex(parsed(sealed.json));
  const index = read ?? EMPTY_INDEX;
  return {
    index,
    isLost: read === undefined,
    named: Object.entries(index.slots).map(([slot, entry]) => ({ slot, envelope: shelf.getBytes(shelfKey(entry.key)) })),
  };
}

export class SealedChats {
  readonly #shelf: CacheShelf;
  readonly #sealer: ChatsSealer;
  /** Each slot's JSON as the engine has it: what the shelf holds, and every write taken since that isn't on it yet. */
  readonly #slots = new Map<string, Uint8Array>();
  /** Each slot's JSON as the shelf holds it. */
  readonly #kept = new Map<string, Uint8Array>();
  /** The index as the shelf holds it: only the writes, one after another, move it. */
  #index: Index;
  /** The writes, one after another; it never fails. */
  #queue: Promise<unknown> = Promise.resolve();
  /** Takes nothing more: what it took already still goes to the shelf, unless it is let go of (`discard`). */
  #isClosed: boolean = false;
  /** Writes nothing more on the shelf, not even what it took: the shelf was wiped, or is another account's. */
  #isDiscarded: boolean = false;
  /** What `settle` does once this open is known to be the store's: the shelf cleared where its index didn't read, and the slots that didn't open let go of. */
  #unsettled: { readonly isLost: boolean; readonly slots: readonly string[] } | undefined;
  readonly #now: () => number;

  private constructor(shelf: CacheShelf, sealer: ChatsSealer, index: Index, opened: ReadonlyMap<string, Uint8Array>, now: () => number) {
    this.#shelf = shelf;
    this.#sealer = sealer;
    this.#index = index;
    this.#now = now;
    for (const [slot, json] of opened) {
      this.#slots.set(slot, json);
      this.#kept.set(slot, json);
    }
  }

  /**
   * Opens the store on `shelf`: its index, and then every slot it names (`indexOn`, `slotsIn`, `from`). A shelf kept for another account or device is cleared
   * first. After the awaits nothing here touches the shelf: a wipe, or another open, may have come meanwhile. `settle` clears a shelf whose index didn't open
   * and lets go of a slot that didn't open or read, as the sealed cache lets go of one when it is read, once the caller knows this open is the store's.
   *
   * @throws what `sealer.open` throws while the keys don't open: nothing is cleared or let go of then.
   */
  static async open(shelf: CacheShelf, sealer: ChatsSealer, now: () => number = Date.now): Promise<SealedChats> {
    const sealedIndex = indexOn(shelf, sealer.owner);
    const read = slotsIn(shelf, sealedIndex === undefined ? undefined : { json: await sealer.open(INDEX_SLOT, sealedIndex) });
    // what lay on the shelf when the index was read: all of it is opened before anything here is written
    const opened = await Promise.all(
      read.named.map(async ({ slot, envelope }) => ({ slot, json: envelope === undefined ? undefined : await sealer.open(slot, envelope) })),
    );
    return SealedChats.from(shelf, sealer, read, opened, now);
  }

  /** The store, once every slot `index` names was opened: `opened` gives each one's JSON, none for one that didn't open. It changes nothing on the shelf. */
  static from(
    shelf: CacheShelf,
    sealer: ChatsSealer,
    { index, isLost }: { readonly index: Index; readonly isLost: boolean },
    opened: readonly { readonly slot: string; readonly json: Uint8Array | undefined }[],
    now: () => number = Date.now,
  ): SealedChats {
    const good = new Map(opened.flatMap(({ slot, json }) => (json !== undefined && parsed(json) !== undefined ? [[slot, json] as const] : [])));
    const store = new SealedChats(shelf, sealer, index, good, now);
    store.#unsettled = { isLost, slots: Object.keys(index.slots).filter((each) => !good.has(each)) };
    return store;
  }

  /**
   * Makes the shelf what this open found, once it is known to be the store's: cleared where the index didn't read, and with the slots that didn't open let go
   * of. Before any write; once only.
   */
  settle(): void {
    const unsettled = this.#unsettled;
    this.#unsettled = undefined;
    if (unsettled === undefined || this.#isClosed) {
      return;
    }
    if (unsettled.isLost) {
      this.#shelf.clear();
      this.#shelf.setText(OWNER_KEY, this.#sealer.owner);
      return;
    }
    for (const slot of unsettled.slots) {
      void this.#dropKept(slot);
    }
  }

  get owner(): string {
    return this.#sealer.owner;
  }

  /** Whether `slot` has something kept. */
  has(slot: string): boolean {
    return isSlotName(slot) && this.#slots.has(slot);
  }

  /** The value kept in `slot`, when `isValue` takes it; a slot whose value it doesn't take is let go of. */
  read<T>(slot: string, isValue: (value: unknown) => value is T): T | undefined {
    const json = isSlotName(slot) ? this.#slots.get(slot) : undefined;
    if (json === undefined) {
      return undefined;
    }
    const value = parsed(json);
    if (!isValue(value)) {
      void this.drop(slot);
      return undefined;
    }
    return value;
  }

  /**
   * Keeps a value already turned into JSON's UTF-8 bytes in `slot`, in place of what was there: it is read from here at once, and the promise says once it is
   * sealed on the shelf whether it was kept. One that wasn't leaves what the shelf has, unless a later write to the slot came meanwhile.
   */
  writeJson(slot: string, json: Uint8Array): Promise<boolean> {
    if (this.#isClosed || !isSlotName(slot)) {
      return Promise.resolve(false);
    }
    this.#slots.set(slot, json);
    const written = this.#after(() => this.#put(slot, json));
    return written.then((isKept) => {
      if (!isKept && this.#slots.get(slot) === json) {
        const kept = this.#kept.get(slot);
        if (kept === undefined) {
          this.#slots.delete(slot);
        } else {
          this.#slots.set(slot, kept);
        }
      }
      return isKept;
    });
  }

  /** The slots with something kept that go by `kind`, or by it and more after a colon. */
  slotsOf(kind: string): readonly string[] {
    return [...this.#slots.keys()].filter((slot) => slot === kind || slot.startsWith(`${kind}:`));
  }

  /** Lets go of a slot: at once here, and on the shelf after the writes before it, when the promise is settled. */
  drop(slot: string): Promise<void> {
    if (this.#isClosed || !this.#slots.delete(slot)) {
      return Promise.resolve();
    }
    return this.#dropKept(slot);
  }

  /**
   * Takes nothing more, and reads as empty. What it took already still goes to the shelf, in order: a write the engine was told is being kept, as a `send` that
   * returned true, isn't lost to a store opened again on the same shelf, which reads it once `settled`.
   */
  close(): void {
    this.#isClosed = true;
    this.#slots.clear();
    this.#kept.clear();
  }

  /** Closes, and writes nothing more on the shelf, not even what it took: the shelf is wiped, or is another account's. */
  discard(): void {
    this.close();
    this.#isDiscarded = true;
  }

  /**
   * Settles once every write it took has gone to the shelf, or given up. A discarded store writes nothing more, whatever it took: it settles at once, so a seal
   * that never answers (a browser's key page gone or stuck) holds up nothing that waits for it.
   */
  settled(): Promise<void> {
    return this.#isDiscarded ? Promise.resolve() : this.#queue.then(() => undefined);
  }

  /** What the writes before it ended, then `run`; the queue goes on whatever `run` came to. */
  #after<T>(run: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(run);
    this.#queue = next.catch(() => undefined);
    return next;
  }

  #dropKept(slot: string): Promise<void> {
    return this.#after(async () => {
      const entry = this.#index.slots[slot];
      if (this.#isDiscarded || entry === undefined) {
        return;
      }
      this.#remove(shelfKey(entry.key));
      const { [slot]: _gone, ...rest } = this.#index.slots;
      this.#index = { next: this.#index.next, slots: rest };
      this.#kept.delete(slot);
      // an index that still names the slot names an envelope that is gone, which the next open lets go of
      await this.#putIndex(this.#index);
    });
  }

  /** Seals `json` for `slot` and puts it on the shelf, and the index after it where it names a new slot; false where the core or the shelf refused. */
  async #put(slot: string, json: Uint8Array): Promise<boolean> {
    const envelope = await this.#sealer.seal(slot, json).catch(() => undefined);
    if (this.#isDiscarded || envelope === undefined) {
      return false;
    }
    const before = this.#index;
    const was = before.slots[slot];
    const key = was?.key ?? before.next;
    if (!this.#putBytes(shelfKey(key), envelope)) {
      return false;
    }
    const index: Index = {
      next: was === undefined ? before.next + 1 : before.next,
      slots: { ...before.slots, [slot]: { key, bytes: envelope.byteLength, at: this.#now() } },
    };
    // where nothing is ever let go, an index that names the slot already says all it has to
    if (was === undefined && !(await this.#putIndex(index))) {
      // a slot the index on the shelf doesn't name is gone at the next open: it was never kept
      if (!this.#isDiscarded) {
        this.#remove(shelfKey(key));
      }
      return false;
    }
    this.#index = index;
    this.#kept.set(slot, json);
    return true;
  }

  async #putIndex(index: Index): Promise<boolean> {
    const envelope = await this.#sealer.seal(INDEX_SLOT, new TextEncoder().encode(JSON.stringify(index))).catch(() => undefined);
    return !this.#isDiscarded && envelope !== undefined && this.#putBytes(INDEX_KEY, envelope);
  }

  /** A shelf that refuses a write (full storage) keeps what it had: the store never throws into the app. */
  #putBytes(key: string, envelope: Uint8Array): boolean {
    if (this.#isDiscarded) {
      return false;
    }
    try {
      this.#shelf.setBytes(key, envelope);
      return true;
    } catch {
      return false;
    }
  }

  #remove(key: string): void {
    if (this.#isDiscarded) {
      return;
    }
    try {
      this.#shelf.remove(key);
    } catch {
      // what can't be removed is an envelope the index no longer names
    }
  }
}
