// What a Sylo's events cost in the crypto core, by record kind: the Workers clock stands still while code runs, so a timing log can't say where an
// event's CPU went, and these counts can, beside the runtime's CPU time. Names and counts only; one per Durable Object, in an instance field.
import type { LogFields } from "./log.ts";

/** What `SyloKeys` tells as it opens and seals: the context's kind (a record kind, or `blob`, `connect-flow`), never what the record holds. */
export interface CostCounter {
  opened(kind: string, bytes: number): void;
  sealed(kind: string, bytes: number): void;
}

/** The counts at one moment, to subtract from later ones. */
export interface CostMark {
  readonly opens: number;
  readonly seals: number;
  readonly openBytes: number;
  readonly sealBytes: number;
  readonly byKind: ReadonlyMap<string, number>;
  readonly sealsByKind: ReadonlyMap<string, number>;
}

/** An event costs enough to log once it opened or sealed this many records. */
export const COST_LOGGED_AT = 20;

/** How many kinds a log line names, most opened first. */
const KINDS_NAMED = 6;

export class CostMeter implements CostCounter {
  #opens = 0;
  #seals = 0;
  #openBytes = 0;
  #sealBytes = 0;
  #plainRows = 0;
  readonly #byKind = new Map<string, number>();
  readonly #sealsByKind = new Map<string, number>();

  /** Records opened so far. */
  get opens(): number {
    return this.#opens;
  }

  /** Rows read so far: every record opened is a row, and a read of plain rows adds its own (`rowsRead`). */
  get rows(): number {
    return this.#opens + this.#plainRows;
  }

  /** A read of `count` rows that opened nothing (a count, a list of ids). */
  rowsRead(count: number): void {
    this.#plainRows += count;
  }

  opened(kind: string, bytes: number): void {
    this.#opens += 1;
    this.#openBytes += bytes;
    this.#byKind.set(kind, (this.#byKind.get(kind) ?? 0) + 1);
  }

  sealed(kind: string, bytes: number): void {
    this.#seals += 1;
    this.#sealBytes += bytes;
    this.#sealsByKind.set(kind, (this.#sealsByKind.get(kind) ?? 0) + 1);
  }

  mark(): CostMark {
    return {
      opens: this.#opens,
      seals: this.#seals,
      openBytes: this.#openBytes,
      sealBytes: this.#sealBytes,
      byKind: new Map(this.#byKind),
      sealsByKind: new Map(this.#sealsByKind),
    };
  }

  /**
   * What was opened and sealed since `since`, as log fields, or undefined when it is under `COST_LOGGED_AT`. Events of one object interleave at
   * their awaits, so an event's count can hold another's that ran beside it: an upper bound for each.
   */
  since(since: CostMark, at = COST_LOGGED_AT): LogFields | undefined {
    const opens = this.#opens - since.opens;
    const seals = this.#seals - since.seals;
    if (opens + seals < at) {
      return undefined;
    }
    return {
      opens,
      seals,
      open_kb: Math.round((this.#openBytes - since.openBytes) / 1024),
      seal_kb: Math.round((this.#sealBytes - since.sealBytes) / 1024),
      kinds: named(this.#byKind, since.byKind),
      seal_kinds: named(this.#sealsByKind, since.sealsByKind),
    };
  }
}

/** The kinds counted since `before`, most first, as `kind:count` joined by commas. */
function named(now: ReadonlyMap<string, number>, before: ReadonlyMap<string, number>): string {
  return [...now]
    .map(([kind, count]) => [kind, count - (before.get(kind) ?? 0)] as const)
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, KINDS_NAMED)
    .map(([kind, count]) => `${kind}:${count}`)
    .join(",");
}

/** The context's kind as a counter names it: a record's kind, else what the context is for. */
export function costKind(ctx: { readonly use: string; readonly kind?: string }): string {
  return ctx.kind ?? ctx.use;
}
