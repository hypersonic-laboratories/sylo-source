// A paste's pages: once a paste's reading ends having kept facts, the pages it touched are written again as articles, the person's own first, on
// what is left of that import's own allowance (`MEMORY_SPEND.import`, rule 460), as a deep import's pages are (`HistoryReplay`'s pages phase). So
// an import is followed by its pages within minutes, not left to the article pass of the day, which waits while anything works, shares the day's
// article money with every chat and in the batch mode may wait for the night. The rebuild that writes them (`ArticlesDesk.rebuild` with the import's
// limits) holds models that do not outlive the object, so they are armed again on every alarm until it ends. Where the pages can't be written so
// (no batch mode, no models, too little left of the allowance for the person's own page, another rebuild going too long), the pages come due as
// before (`filed`); and they come due so after a rebuild too, for the pages its money did not reach or that changed under it.
//
// What is kept, in storage: the source's id, the allowance and what has been booked on it, and whether the rebuild started. Ids and numbers alone.

import type { ImportAccess, ImportLedger } from "./account-spend.ts";
import type { ReplayMoney } from "./history-replay.ts";
import type { Log } from "./log.ts";
import { REBUILD_PAGE_RESERVE_USD, type RebuildAnswer } from "./page-articles.ts";

/** Where the pages owed are kept. */
const OWED_KEY = "import.pages";
/** How soon the rebuild is looked at again while it writes: its models are armed again each time. */
export const IMPORT_PAGES_LOOK_MS = 20_000;
/** How long the pages are owed at most: past it, with no rebuild of theirs going, they are left to the article pass as before. */
export const IMPORT_PAGES_LIFE_MS = 6 * 60 * 60_000;
/**
 * The least left of the allowance the pages are written on: the filing step takes its share first (`filingCap`) and the rebuild takes a page only with
 * `REBUILD_PAGE_RESERVE_USD` in hand, so less than a few pages' worth writes none, and the touched pages would wait for the night with their marks
 * gone. Below it the pages come due for the article pass, as before.
 */
export const IMPORT_PAGES_FLOOR_USD = 5 * REBUILD_PAGE_RESERVE_USD;
/** The least calls left of the allowance for the same: a page's writing takes a handful (the plan, the draft, its checks). */
export const IMPORT_PAGES_FLOOR_CALLS = 20;

/** The pages a paste's reading owes: its source, the allowance left when the reading ended and what the pages booked on it, and whether they started. */
interface Owed {
  readonly source: string;
  readonly capUsd: number;
  readonly capCalls: number;
  readonly usd: number;
  readonly calls: number;
  readonly since: number;
  readonly started: boolean;
}

export interface ImportPagesHost {
  readonly log: Log;
  readonly storage: Pick<DurableObjectStorage, "kv">;
  readonly now: () => number;
  readonly wakeAt: (at: number) => void;
  readonly failed: (error: unknown) => void;
  /** The import's guard, its models and the rebuild that writes the pages (`ReplayMoney`); the pages are owed only where it has a rebuild. */
  readonly money: Pick<ReplayMoney, "guard" | "models"> & { readonly rebuild: NonNullable<ReplayMoney["rebuild"]> };
  /** Whether the rebuild under way is this import's (`ArticlesDesk.importRebuilding`). */
  readonly rebuilding: (source: string) => boolean;
  /** How many pages the import `source`'s rebuild wrote, once it has ended (`ArticlesDesk.importWritten`); undefined where that is not known. */
  readonly written?: (source: string) => number | undefined;
  /** The pages come due for the article pass as they always did: where the import's own pages can't be written, and after they were. */
  readonly filed?: () => void;
}

export class ImportPages {
  readonly #host: ImportPagesHost;

  constructor(host: ImportPagesHost) {
    this.#host = host;
  }

  /** Whether pages are owed: the object's alarm comes for them. */
  pending(): boolean {
    return this.#owed() !== undefined;
  }

  /**
   * A paste's reading ended having kept facts: the pages it touched are owed, on what its allowance has left (`left`, dollars and calls), and asked for
   * at once. Another paste's pages still owed are left to the article pass, which writes what the rebuild under way does not. Too little left for the
   * person's own page (`IMPORT_PAGES_FLOOR_USD`, `IMPORT_PAGES_FLOOR_CALLS`): they come due for the article pass at once, as before.
   */
  async owe(source: string, left: { readonly usd: number; readonly calls: number }): Promise<void> {
    const now = this.#host.now();
    if (!(left.usd >= IMPORT_PAGES_FLOOR_USD && left.calls >= IMPORT_PAGES_FLOOR_CALLS)) {
      this.#host.log("import.pages", { outcome: "too_little", calls: 0, cost_usd: 0 });
      this.#host.filed?.();
      return;
    }
    this.#host.storage.kv.put(OWED_KEY, {
      source,
      capUsd: left.usd,
      capCalls: Math.floor(left.calls),
      usd: 0,
      calls: 0,
      since: now,
      started: false,
    } satisfies Owed);
    await this.alarm();
  }

  /** The alarm: the rebuild asked for, or its models armed again while it writes; what ends it ends what is owed. Never fails its caller. */
  async alarm(): Promise<void> {
    const owed = this.#owed();
    if (owed === undefined) {
      return;
    }
    try {
      await this.#ask(owed);
    } catch (error) {
      this.#host.failed(error);
      this.#host.wakeAt(this.#host.now() + IMPORT_PAGES_LOOK_MS);
    }
  }

  async #ask(owed: Owed): Promise<void> {
    const host = this.#host;
    const now = host.now();
    // Once started, only its own rebuild is armed again: one that ended (or gave way) is not begun a second time.
    if (owed.started && !host.rebuilding(owed.source)) {
      this.#end(owed, this.#ended(owed));
      return;
    }
    if (now - owed.since >= IMPORT_PAGES_LIFE_MS && !host.rebuilding(owed.source)) {
      this.#end(owed, "expired");
      return;
    }
    const guard = host.money.guard(this.#access());
    const models = host.money.models(guard);
    if (models === undefined) {
      this.#end(owed, "unavailable");
      return;
    }
    const answer = await host.money.rebuild({
      id: owed.source,
      guard,
      usd: Math.max(0, owed.capUsd - owed.usd),
      calls: Math.max(0, owed.capCalls - owed.calls),
      model: models.turn,
      ...(models.check === undefined ? {} : { checkModel: models.check }),
      ...(models.writer === undefined ? {} : { writerModel: models.writer }),
      touched: true,
    });
    this.#answered(this.#owed() ?? owed, answer);
  }

  #answered(owed: Owed, answer: RebuildAnswer): void {
    const host = this.#host;
    if (answer.started) {
      host.storage.kv.put(OWED_KEY, { ...owed, started: true } satisfies Owed);
      host.log("import.pages", { outcome: "started", pages: answer.pages });
      host.wakeAt(host.now() + IMPORT_PAGES_LOOK_MS);
      return;
    }
    switch (answer.why) {
      case "running":
        // This import's own, armed again; or another rebuild going (the person's, a deep import's), waited for until the pages' life ends.
        host.wakeAt(host.now() + IMPORT_PAGES_LOOK_MS);
        return;
      case "idle":
        this.#end(owed, this.#ended(owed));
        return;
      default:
        this.#end(owed, answer.why);
    }
  }

  /** What a rebuild that ended came to: pages written, none written (its money reached none, or the checks threw each away), or not known. */
  #ended(owed: Owed): string {
    const written = this.#host.written?.(owed.source);
    if (written === undefined) {
      return "ended";
    }
    return written > 0 ? "written" : "none_written";
  }

  /**
   * The pages are no longer owed, and come due for the article pass as they always did: all of them when the rebuild never started; after one, those its
   * money did not reach (their marks are gone, and they would otherwise wait for the night's upkeep) or that changed while it wrote. A page it wrote is
   * settled, and that pass leaves it.
   */
  #end(owed: Owed, outcome: string): void {
    this.#host.storage.kv.delete(OWED_KEY);
    this.#host.log("import.pages", {
      outcome,
      started: owed.started,
      ...(owed.started ? { pages: this.#host.written?.(owed.source) } : {}),
      calls: owed.calls,
      cost_usd: owed.usd,
    });
    this.#host.filed?.();
  }

  /** The allowance's ledger, read and added to in storage, so an eviction loses none of what the pages booked. */
  #access(): ImportAccess {
    return {
      ledger: (): ImportLedger | undefined => {
        const owed = this.#owed();
        return owed === undefined ? undefined : { source: owed.source, capUsd: owed.capUsd, capCalls: owed.capCalls, usd: owed.usd, calls: owed.calls };
      },
      book: (usd, calls) => {
        const owed = this.#owed();
        if (owed !== undefined) {
          this.#host.storage.kv.put(OWED_KEY, { ...owed, usd: owed.usd + usd, calls: owed.calls + calls } satisfies Owed);
        }
      },
    };
  }

  #owed(): Owed | undefined {
    const held: unknown = this.#host.storage.kv.get(OWED_KEY);
    if (typeof held !== "object" || held === null) {
      return undefined;
    }
    const { source, capUsd, capCalls, usd, calls, since, started } = held as Partial<Owed>;
    if (
      typeof source !== "string" ||
      typeof capUsd !== "number" ||
      typeof capCalls !== "number" ||
      typeof usd !== "number" ||
      typeof calls !== "number" ||
      typeof since !== "number"
    ) {
      return undefined;
    }
    return { source, capUsd, capCalls, usd, calls, since, started: started === true };
  }
}
