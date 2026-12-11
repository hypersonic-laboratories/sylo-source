// The grants this device ended. A phone checks a key an extension signed against its own cancel records (crypto objects spec, rule 206), so it
// keeps the id of every intent it signs a cancel for, in its store, until no grant it could name is still running. The edge ends a cancelled
// grant's connection, but the edge is not what this check trusts.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { DeviceStore } from "../platform/device-store.ts";

/** Where the cancelled intents' ids are kept. */
export const CANCELLED_KEY = "sylo.cancelled-intents";
/**
 * How long an id is kept: past the longest grant a phone signs for an extension (3650 days, crypto objects rule 264), so a grant the person ended
 * is still known ended on this phone for as long as its extension could present it. An id is 32 bytes.
 */
const KEPT_MS = (3650 + 31) * 24 * 60 * 60 * 1000;

interface Kept {
  readonly id: string;
  readonly at: number;
}

export class CancelKeeper {
  readonly #store: DeviceStore;
  readonly #now: () => number;
  #kept: Kept[] = [];
  #read: boolean = false;
  #writing: Promise<unknown> = Promise.resolve();

  constructor(store: DeviceStore, now: () => number) {
    this.#store = store;
    this.#now = now;
    void this.#load();
  }

  /** The ids kept as cancel records for the core's check, or undefined while the store's own haven't been read (or couldn't be): a check then refuses. */
  records(): readonly { readonly intent: Uint8Array }[] | undefined {
    if (!this.#read) {
      return undefined;
    }
    const records: { readonly intent: Uint8Array }[] = [];
    for (const { id } of this.#kept) {
      const intent = decodeBase64url(id);
      if (intent !== undefined) {
        records.push({ intent });
      }
    }
    return records;
  }

  /** Remembers that a cancel for the intent with this id was signed: at once in memory, then in the store. */
  record(intent: Uint8Array): void {
    const id = encodeBase64url(intent);
    if (!this.#kept.some((each) => each.id === id)) {
      this.#kept.push({ id, at: this.#now() });
    }
    this.#writing = this.#writing.then(() => this.#write()).catch(() => undefined);
  }

  async #load(): Promise<void> {
    try {
      const stored = this.#parse(await this.#store.get(CANCELLED_KEY));
      for (const each of stored) {
        if (!this.#kept.some((have) => have.id === each.id)) {
          this.#kept.push(each);
        }
      }
      this.#read = true;
    } catch {
      // Unread, so a check refuses: it never passes on a list it could not read.
    }
  }

  #parse(text: string | undefined): Kept[] {
    if (text === undefined) {
      return [];
    }
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value)) {
      throw new Error("not a list");
    }
    return value.flatMap((each: unknown) => {
      const entry = each as Partial<Kept> | null;
      return typeof entry?.id === "string" && typeof entry.at === "number" ? [{ id: entry.id, at: entry.at }] : [];
    });
  }

  async #write(): Promise<void> {
    // Not written over a list that was never read: the ids in it would be lost.
    await this.#loaded();
    const horizon = this.#now() - KEPT_MS;
    this.#kept = this.#kept.filter((each) => each.at >= horizon);
    await this.#store.set(CANCELLED_KEY, JSON.stringify(this.#kept));
  }

  async #loaded(): Promise<void> {
    if (!this.#read) {
      await this.#load();
    }
    if (!this.#read) {
      throw new Error("the cancelled intents were not read");
    }
  }
}
