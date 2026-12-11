// A work ledger held in memory, for the desk's tests and the live evals: the same rules as the sealed and plain stores (the store contract in
// `apps/edge/src/store-contract.ts`), none of their storage. Never used by a deployment.
import { isOpenRow, type LedgerRow, MAX_OPEN_ROWS, needsWordsFrom, withoutMessages } from "@sylo/protocol/work-ledger";
import { CLOSED_AGE_MS, LedgerRefused, MAX_CLOSED_ROWS, type SaidFrom, type WorkLedgerStore } from "./work-ledger-store.ts";

export class MemoryLedger implements WorkLedgerStore {
  readonly rows = new Map<string, LedgerRow>();
  readonly counters = { ask: 0, hold: 0, question: 0, coding: 0 };
  readonly #key = { locked: false as boolean };
  /** The messages of each thread, as a store with a transcript reads them from it: what a thread's erasure takes the words of out of the other rows. */
  readonly threadSeqs = new Map<string, number[]>();
  lock(on: boolean): void {
    this.#key.locked = on;
  }
  async put(row: LedgerRow, now?: number): Promise<void> {
    this.#unlocked();
    const held = this.rows.get(row.id);
    const wasOpen = held !== undefined && isOpenRow(held);
    if (isOpenRow(row) && !wasOpen && [...this.rows.values()].filter(isOpenRow).length >= MAX_OPEN_ROWS) {
      throw new LedgerRefused("full");
    }
    this.rows.set(row.id, row);
    if (now !== undefined) {
      // As the stores do: what is past its age goes, and what is past the cap, the oldest closed first.
      const closed = [...this.rows.values()].filter((each) => !isOpenRow(each));
      for (const old of closed.filter((each) => each.updated < now - CLOSED_AGE_MS)) {
        this.rows.delete(old.id);
      }
      const kept = closed.filter((each) => this.rows.has(each.id));
      if (kept.length > MAX_CLOSED_ROWS) {
        for (const old of kept.sort((a, b) => b.updated - a.updated || b.id.localeCompare(a.id)).slice(MAX_CLOSED_ROWS)) {
          this.rows.delete(old.id);
        }
      }
    }
  }
  async get(id: string): Promise<LedgerRow | undefined> {
    this.#unlocked();
    return this.rows.get(id);
  }
  async open(): Promise<readonly LedgerRow[]> {
    this.#unlocked();
    return [...this.rows.values()].filter(isOpenRow).sort((a, b) => a.at - b.at);
  }
  async closed(limit: number, thread: string | undefined): Promise<readonly LedgerRow[]> {
    this.#unlocked();
    return [...this.rows.values()]
      .filter((row) => !isOpenRow(row) && row.thread === thread)
      .sort((a, b) => b.updated - a.updated || b.id.localeCompare(a.id))
      .slice(0, limit);
  }
  async nextId(kind: "ask" | "hold" | "question" | "coding"): Promise<string> {
    this.counters[kind] += 1;
    return `${{ ask: "a", hold: "h", question: "q", coding: "c" }[kind]}${this.counters[kind]}`;
  }
  async eraseThread(thread: string, said: SaidFrom): Promise<number> {
    const dropped = this.#drop((row) => row.thread === thread);
    return dropped + (await this.eraseMessages(this.threadSeqs.get(thread) ?? [], said));
  }
  async eraseMessage(seq: number, said: SaidFrom): Promise<number> {
    return this.eraseMessages([seq], said);
  }
  async eraseMessages(seqs: readonly number[], said: SaidFrom): Promise<number> {
    const gone = new Set(seqs);
    let n = 0;
    for (const [id, row] of [...this.rows]) {
      // As the stores do, with no key too: each row loses the words fed by the messages, and one that is nothing without them goes.
      const words = row.kind === "ask" && needsWordsFrom(row, seqs) ? await said(row.seqs.filter((seq) => !gone.has(seq))) : undefined;
      const kept = withoutMessages(row, seqs, words);
      if (kept === row) {
        continue;
      }
      if (kept === null) {
        this.rows.delete(id);
      } else {
        this.rows.set(id, kept);
      }
      n += 1;
    }
    return n;
  }
  async clear(): Promise<number> {
    return this.#drop(() => true);
  }
  async remove(ids: readonly string[]): Promise<number> {
    const gone = new Set(ids);
    return this.#drop((row) => gone.has(row.id));
  }
  async counts(): Promise<{ open: number; closed: number }> {
    const open = [...this.rows.values()].filter(isOpenRow).length;
    return { open, closed: this.rows.size - open };
  }
  #drop(test: (row: LedgerRow) => boolean): number {
    let n = 0;
    for (const [id, row] of [...this.rows]) {
      if (test(row)) {
        this.rows.delete(id);
        n += 1;
      }
    }
    return n;
  }
  #unlocked(): void {
    if (this.#key.locked) {
      throw new Error("locked");
    }
  }
}
