// Which messages the export leaves out because a side thread was erased: the read-back's own rule (apps/edge history.ts; client protocol,
// rules 63, 64 and 68), applied to each store's messages by that store's erasures, and what this device knows of erasures the backend may
// not hold yet (rule 65). The main thread can't be erased (rule 61), so none of its messages is ever left out here.
//
// - An erasure took every message of its thread committed before it: a message of that thread with a lower seq is left out; one written in
//   the thread since has a higher seq, and stays.
// - An erasure the backend listed that this device can't read (it doesn't open, or doesn't read as an erasure) names no thread, only its seq
//   by its record id, `<store>-e<seq>`: every side-thread message of that store older than it is left out, whichever thread it is in.
// - A side thread this device asked to erase whose erasure hasn't come yet, or one erased and not written in since, as the session shows
//   them: every message of it is left out, wherever it is listed, as the backend may still hold them while the history lags.
// - A side thread the session heard erased and that was written in since: every message of it older than that erasure is left out, in
//   whichever store it is listed, as the backend may still hold them (and no erasure) while the history lags.
import type { ExportErasure, ExportMessage } from "./payloads.ts";

/** What this device's session shows of erasures: the threads it asked to erase, and those erased and not written in since. */
export interface SessionErasures {
  readonly erasing: readonly string[];
  readonly erased: readonly string[];
  /** Each side thread's latest erasure the session heard of, by seq, written in since or not. */
  readonly erasures?: ReadonlyMap<string, number>;
}

export class ErasureFilter {
  /** The highest erasure seq of each thread, by store. */
  readonly #latest = new Map<string, Map<string, number>>();
  /** Every erasure record listed that didn't read as one. */
  readonly #unread: readonly string[];
  /** The highest seq of an unread erasure, by store, worked out once a store's message is first asked about. */
  readonly #unreadBelow = new Map<string, number>();
  readonly #gone: ReadonlySet<string>;
  /** The session's erasures by thread, whatever the store: a thread id is the device's own, never another start's. */
  readonly #heard: ReadonlyMap<string, number>;

  /** `read`: the erasures that opened and read as such; `unread`: the record ids of every other erasure the backend listed. */
  constructor(read: readonly ExportErasure[], unread: readonly string[], session: SessionErasures = { erasing: [], erased: [] }) {
    for (const { store, thread, seq } of read) {
      const threads = this.#latest.get(store) ?? new Map<string, number>();
      threads.set(thread, Math.max(threads.get(thread) ?? 0, seq));
      this.#latest.set(store, threads);
    }
    this.#unread = unread;
    this.#gone = new Set([...session.erasing, ...session.erased]);
    this.#heard = session.erasures ?? new Map();
  }

  /** How many erasures the backend listed that this device couldn't read. */
  get unreadCount(): number {
    return this.#unread.length;
  }

  /** Whether `message` stays: false for one an erasure took, or may have taken. */
  keeps(message: Pick<ExportMessage, "store" | "seq" | "thread">): boolean {
    const { thread, store, seq } = message;
    if (thread === undefined) {
      return true;
    }
    if (this.#gone.has(thread) || seq < (this.#heard.get(thread) ?? 0)) {
      return false;
    }
    if (seq < (this.#latest.get(store)?.get(thread) ?? 0)) {
      return false;
    }
    return seq >= this.#unreadSeq(store);
  }

  /**
   * Whether a journal entry of `thread` stays (client protocol, rule 323): false for one of a thread any erasure took, in any store, and, as
   * the read-back does, for any side thread's while an erasure couldn't be read, since nothing says which thread that erasure took. Entries
   * are numbered apart from messages, so no seq is compared: the edge writes none for a thread once it is erased.
   */
  keepsEntry(thread: string | undefined): boolean {
    if (thread === undefined) {
      return true;
    }
    if (this.#gone.has(thread) || this.#heard.has(thread) || this.#unread.length > 0) {
      return false;
    }
    return ![...this.#latest.values()].some((threads) => threads.has(thread));
  }

  #unreadSeq(store: string): number {
    const known = this.#unreadBelow.get(store);
    if (known !== undefined) {
      return known;
    }
    const prefix = `${store}-e`;
    const highest = this.#unread.reduce((max, record) => {
      const seq = record.startsWith(prefix) ? record.slice(prefix.length) : "";
      return /^[1-9][0-9]{0,14}$/.test(seq) ? Math.max(max, Number(seq)) : max;
    }, 0);
    this.#unreadBelow.set(store, highest);
    return highest;
  }
}
