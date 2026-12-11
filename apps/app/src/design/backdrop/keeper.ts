/**
 * What a device keeps of a person's backgrounds between launches, on a shelf, sealed: the list of records (./kept.ts) and, for each, its picture
 * as it is shown and its tidy original. Everything that goes on the shelf is an envelope only this device's keys open for this account (the crypto
 * objects spec, rule 199: nothing of the person's lies on a disk in the clear), as the app's cache is (core/cache/sealed-cache.ts) and as Remote's
 * files are. A picture is opened into memory and drawn from there; no opened copy is ever written.
 *
 *   const keeper = new Keeper(shelf, sealer);       // reads the list: one that does not open (another account's, damaged) is nothing, and is cleared
 *   const kept = keeper.add(record, { shown, original });   // sealed and written; the list held to four, the files of the one that fell off removed
 *   const bytes = keeper.shown(kept.id);            // the picture's bytes, or undefined: its file is gone or does not open, and its record goes too
 *
 * No phone, no browser and no keys here: the shelf (a folder of the app's own on a phone) and the seal (the cache's) are handed in, so the rules run
 * in a test over a shelf in memory.
 */
import { type Kept, type KeptAs, type KeptList, MOST_KEPT, NOTHING_KEPT, readKept, withAdded, withCurrent, withDark, withRemoved } from "./kept";

/** Where the envelopes lie. A name is the app's own (`list`, `<id>.shown`, `<id>.original`), never the person's. */
export interface PictureShelf {
  read(name: string): Uint8Array | undefined;
  /** Whether it was written whole. */
  write(name: string, bytes: Uint8Array): boolean;
  remove(name: string): void;
  list(): string[];
  clear(): void;
}

/** The seal: the cache's own (core/cache/sealed-cache.ts `CacheSealer`). Undefined where the keys refuse. */
export interface PictureSeal {
  seal(slot: string, plaintext: Uint8Array): Uint8Array | undefined;
  open(slot: string, envelope: Uint8Array): Uint8Array | undefined;
}

const LIST = "list";
const LIST_SLOT = "background-list";
/** A shown copy made again in the editor is a file of a new name (`rev`): the list names the one it means, so the two never disagree. */
const fileOf = (id: string, which: "shown" | "original", rev = 0) => (which === "shown" && rev > 0 ? `${id}.shown${rev}` : `${id}.${which}`);
const slotOf = (id: string, which: "shown" | "original", rev = 0) =>
  which === "shown" && rev > 0 ? `background:${id}:shown${rev}` : `background:${id}:${which}`;

const toBytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const toText = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

let made = 0;
/** A record's id: when it was made and a count, in the app's own characters. Names a file; says nothing of the picture. */
export function newId(now: number): string {
  made += 1;
  return `${Math.floor(now).toString(36)}${(made % 1296).toString(36).padStart(2, "0")}`.padStart(8, "0");
}

export class Keeper {
  readonly #shelf: PictureShelf;
  readonly #seal: PictureSeal;
  #list: KeptList;

  constructor(shelf: PictureShelf, seal: PictureSeal) {
    this.#shelf = shelf;
    this.#seal = seal;
    const { list, read } = this.#read();
    this.#list = list;
    // only what a list that WAS read does not name is swept. A list the shelf could not give this once (a read that failed) names nothing, and
    // sweeping by it deleted every picture while the list itself lay whole on the disk
    if (read) this.#sweep();
  }

  /** The records, newest first, and which is in use. */
  get list(): KeptList {
    return this.#list;
  }

  /** The list as the shelf has it. `read`: the shelf answered (with a list, or that there is none); false when asking it failed. */
  #read(): { list: KeptList; read: boolean } {
    let envelope: Uint8Array | undefined;
    try {
      envelope = this.#shelf.read(LIST);
    } catch {
      return { list: NOTHING_KEPT, read: false };
    }
    if (envelope === undefined) return { list: NOTHING_KEPT, read: true };
    try {
      const plain = this.#seal.open(LIST_SLOT, envelope);
      if (plain !== undefined) return { list: readKept(JSON.parse(toText(plain))), read: true };
    } catch {
      // not a list
    }
    // sealed for someone else, or damaged: none of it is this account's to show, and none of it stays
    this.#clearShelf();
    return { list: NOTHING_KEPT, read: true };
  }

  #write(next: KeptList): boolean {
    try {
      const envelope = this.#seal.seal(LIST_SLOT, toBytes(JSON.stringify(next)));
      if (envelope === undefined || !this.#shelf.write(LIST, envelope)) return false;
    } catch {
      return false;
    }
    this.#list = next;
    return true;
  }

  #clearShelf(): void {
    try {
      this.#shelf.clear();
    } catch {
      // nothing to clear
    }
  }

  #removeFiles(id: string, rev = 0): void {
    for (const name of [fileOf(id, "shown", rev), fileOf(id, "shown"), fileOf(id, "original")]) {
      try {
        this.#shelf.remove(name);
      } catch {
        // already gone
      }
    }
  }

  /** Files no record names (a write that was cut short, a record that was dropped) are removed: nothing lies on the shelf that the list does not know. */
  #sweep(): void {
    let names: string[];
    try {
      names = this.#shelf.list();
    } catch {
      return;
    }
    const known = new Set<string>([LIST]);
    for (const it of this.#list.items) {
      known.add(fileOf(it.id, "shown", it.rev));
      known.add(fileOf(it.id, "original"));
    }
    for (const name of names) {
      if (!known.has(name)) {
        try {
          this.#shelf.remove(name);
        } catch {
          // the next sweep tries again
        }
      }
    }
  }

  #open(id: string, which: "shown" | "original", rev = 0): Uint8Array | undefined {
    try {
      const envelope = this.#shelf.read(fileOf(id, which, rev));
      return envelope === undefined ? undefined : this.#seal.open(slotOf(id, which, rev), envelope);
    } catch {
      return undefined;
    }
  }

  /**
   * A picture as it is shown: its softened copy where it has one, else its original. Undefined when it is not kept, or its file is gone or does not
   * open: its record is then dropped, so the app never waits on a picture that is not there.
   */
  shown(id: string): Uint8Array | undefined {
    const record = this.#list.items.find((it) => it.id === id);
    if (record === undefined) return undefined;
    const bytes = record.soft ? this.#open(id, "shown", record.rev) : this.#open(id, "original");
    if (bytes === undefined) this.remove(id);
    return bytes;
  }

  /** A picture's tidy original, for an editor. Undefined when it is gone; the record stays while what is shown still opens. */
  original(id: string): Uint8Array | undefined {
    return this.#list.items.some((it) => it.id === id) ? this.#open(id, "original") : undefined;
  }

  /**
   * Keeps a picture and makes it the one in use. `files.shown`: its softened copy, where it has one apart from the original. Null when it could not
   * be kept (the keys refused, no room on the disk): nothing of it is left on the shelf and the list is as it was.
   */
  add(record: Omit<Kept, "id" | "at" | "soft">, files: { original: Uint8Array; shown?: Uint8Array }, now: number, as: KeptAs = "current"): Kept | null {
    const id = newId(now);
    const kept: Kept = { ...record, id, at: now, soft: files.shown !== undefined };
    const write = (which: "shown" | "original", bytes: Uint8Array): boolean => {
      try {
        const envelope = this.#seal.seal(slotOf(id, which), bytes);
        return envelope !== undefined && this.#shelf.write(fileOf(id, which), envelope);
      } catch {
        return false;
      }
    };
    const { list, dropped } = withAdded(this.#list, kept, as);
    const ok = write("original", files.original) && (files.shown === undefined || write("shown", files.shown)) && this.#write(list);
    if (!ok) {
      this.#removeFiles(id);
      return null;
    }
    for (const gone of dropped) this.#removeFiles(gone.id, gone.rev);
    return kept;
  }

  /**
   * Changes a kept picture (the editor's Done): its record, and where `shown` is given, the copy that is shown (null: it is shown from its original
   * now). The new copy is written under a new name before the list names it, and the old one is removed after, so whatever the device was doing
   * when it stopped, the list and the file it names belong together. Null when it is not kept or could not be written: everything is as it was.
   */
  update(id: string, change: Omit<Kept, "id" | "at" | "soft" | "rev">, shown?: Uint8Array | null): Kept | null {
    const was = this.#list.items.find((it) => it.id === id);
    if (was === undefined) return null;
    let next: Kept = { ...change, id, at: was.at, soft: was.soft, ...(was.rev !== undefined ? { rev: was.rev } : {}) };
    if (shown !== undefined) {
      const rev = (was.rev ?? 0) + 1;
      if (shown !== null) {
        try {
          const envelope = this.#seal.seal(slotOf(id, "shown", rev), shown);
          if (envelope === undefined || !this.#shelf.write(fileOf(id, "shown", rev), envelope)) return null;
        } catch {
          return null;
        }
      }
      next = { ...next, soft: shown !== null, rev };
    }
    const items = this.#list.items.map((it) => (it.id === id ? next : it));
    if (!this.#write({ ...this.#list, items })) {
      if (shown !== undefined && shown !== null) {
        try {
          this.#shelf.remove(fileOf(id, "shown", next.rev));
        } catch {
          // the next sweep takes it
        }
      }
      return null;
    }
    if (shown !== undefined && was.soft) {
      try {
        this.#shelf.remove(fileOf(id, "shown", was.rev));
      } catch {
        // the next sweep takes it
      }
    }
    return next;
  }

  /** Makes `id` the one in use (null: none is). False when it is not kept, or the list could not be written. */
  choose(id: string | null): boolean {
    if (id !== null && !this.#list.items.some((it) => it.id === id)) return false;
    return this.#write(withCurrent(this.#list, id));
  }

  /**
   * Makes `id` the picture for the device's dark mode (null: none, the one in use is shown in both). False when it is not kept, there is no picture
   * in use for it to stand in for, or the list could not be written.
   */
  setDark(id: string | null): boolean {
    if (id !== null && (this.#list.current === null || !this.#list.items.some((it) => it.id === id))) return false;
    return this.#write(withDark(this.#list, id));
  }

  /** Forgets one: its record and its files. */
  remove(id: string): void {
    if (!this.#list.items.some((it) => it.id === id)) return;
    const rev = this.#list.items.find((it) => it.id === id)?.rev;
    this.#write(withRemoved(this.#list, id));
    // the files go whether or not the list was written: a record whose files are gone is dropped when it is next asked for
    this.#removeFiles(id, rev);
  }

  /** Forgets everything (signing out, another account). */
  clear(): void {
    this.#list = NOTHING_KEPT;
    this.#clearShelf();
  }
}

export { MOST_KEPT };
