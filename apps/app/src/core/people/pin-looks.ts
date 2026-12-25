// When the pin keeper reads a contact's record from the backend (the people spec, rule 35), for each contact by itself: at once when there is a reason,
// and again at growing gaps while the look brings nothing, up to one an hour, however often a Sylo speaks. A look that can bring nothing any more, a line
// that isn't the one pinned or a pin that is no start, is made once for each pin kept.

/** How often one contact's record is read at most while nothing waits for it (as the Sylo's own reads, people spec rule 35.7). */
export const PERSON_EVERY_MS = 600_000;
/** The first gap after a look that brought nothing, and the longest. */
const FIRST_GAP_MS = 30_000;
const LONGEST_GAP_MS = 3_600_000;

/** Why a record is read: something waits for it (a contact who moved, a chat past the pin), or not (a pin gone stale, a statement the Sylo walked to). */
export type LookFor = "awaited" | "other";

/** How a look ended for good, for the pin it was made from. */
type Over = "mismatch" | "no_start";

interface Look {
  /** The version of the pin's record it was made from: a pin kept since makes the next one the first again. */
  readonly version: number;
  readonly at: number;
  /** The looks in a row that brought nothing. */
  readonly tries: number;
  readonly over?: Over;
}

function gapOf(tries: number): number {
  return tries === 0 ? 0 : Math.min(LONGEST_GAP_MS, FIRST_GAP_MS * 2 ** (tries - 1));
}

export class PinLooks {
  readonly #now: () => number;
  readonly #looks = new Map<string, Look>();
  /** When the next look that waits its time is due, of those this pass came to. */
  #next: number | undefined;

  constructor(now: () => number) {
    this.#now = now;
  }

  /** A pass begins: what waits is found anew. */
  begin(): void {
    this.#next = undefined;
  }

  /** How long until a look that waits is due, undefined with none waiting. */
  get waitMs(): number | undefined {
    return this.#next === undefined ? undefined : Math.max(0, this.#next - this.#now());
  }

  /** Whether `account`'s record is to be read now, from its pin at `version`. */
  isDue(account: string, version: number, why: LookFor): boolean {
    const due = this.#dueAt(account, version, why);
    return due !== undefined && due <= this.#now();
  }

  /** What `account` is looked at for is still to come: its next look waits for its time, if there is one. */
  wait(account: string, version: number, why: LookFor): void {
    const due = this.#dueAt(account, version, why);
    if (due !== undefined) {
      this.#next = Math.min(this.#next ?? due, due);
    }
  }

  /** A look begins. It counts as one that brought nothing: a pin kept by it is a new version of the record, and starts the count again. */
  began(account: string, version: number): void {
    const last = this.#looks.get(account);
    this.#looks.set(account, { version, at: this.#now(), tries: last?.version === version ? last.tries + 1 : 1 });
  }

  /** No look from the pin at `version` can bring anything. */
  end(account: string, version: number, over: Over): void {
    this.#looks.set(account, { version, at: this.#now(), tries: 0, over });
  }

  /**
   * How the looks at `account` ended for good, undefined where another may bring something: from the pin at `version`, or from one kept after it, which the
   * records may not show yet.
   */
  overOf(account: string, version: number): Over | undefined {
    const last = this.#looks.get(account);
    return last !== undefined && last.version >= version ? last.over : undefined;
  }

  /** When the next look is due, undefined for never. */
  #dueAt(account: string, version: number, why: LookFor): number | undefined {
    const last = this.#looks.get(account);
    // a clock set back would hold every look up until it was there again
    if (last === undefined || this.#now() < last.at) {
      return this.#now();
    }
    const isSame = last.version === version;
    if (isSame && last.over !== undefined) {
      return undefined;
    }
    const gap = isSame ? gapOf(last.tries) : 0;
    return last.at + (why === "awaited" ? gap : Math.max(PERSON_EVERY_MS, gap));
  }
}
