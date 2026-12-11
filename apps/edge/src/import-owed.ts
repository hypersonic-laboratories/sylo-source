// An import's end is owed until it is said and written (docs/architecture/journal.md, "An import's end is owed"). The end of an import used to be one event told
// at the moment it happened: with the keys not held (a long import is a task that holds only its own key, released as the run ends), Sylo's message and the
// Journal line were silently dropped and nothing remembered that they were owed. Now the end is kept first, as ids, numbers and days in this object's own storage,
// and runs from that record; it goes when the end is done, and stays, to be run again when the keys return, when it could not be. The end is owed whole: the reading's
// final extraction is part of the record (counts, days and fixed words only), written with the status by the first step of the run, so a paste that ends with no keys reads done when they
// return, and the replay and the reader never write the source themselves.
//
// What the record holds is never a word: the run, the source, the counts, the extraction's numbers and days, the time and how often it was tried. The names the filing used (beat 9's tail) are
// kept in memory for the first try alone, as the guided start keeps them.

import type { KeptValues } from "@sylo/loop/reaction-turns";
import type { SourceExtraction } from "@sylo/loop/sources";
import type { ImportEndProgress } from "./import-brought.ts";
import { type Log, logEvent } from "./log.ts";
import { readExtraction } from "./note-sources.ts";

const OWED_KEY = "importEndsOwed";
/** The most ends owed at once; the oldest is let go beyond it. */
const MOST_OWED = 20;
/** Tries that fail for a reason other than the keys, after which an end is let go (reported each time). */
const MOST_TRIES = 5;

/** An end that is owed: all ids, numbers and days. `source` is absent for the lines of a task, which has no source to count. */
export interface OwedEnd {
  readonly runId: string;
  readonly source?: string;
  readonly kept: number;
  readonly read: number;
  readonly failed: boolean;
  readonly at: number;
  /** Tries that failed for a reason other than the keys. */
  readonly tries: number;
  /** Sylo's message about it was dealt with already (said, left to beat 9, or nothing owed), so a run again does not tell it again. */
  readonly told: boolean;
  /** The reading as it ended, which the end writes with its status; absent for a task's lines. */
  readonly extraction?: SourceExtraction;
  /** The reading's first begin (a time), which the span of its status starts at. */
  readonly began?: number;
  /** The extraction and the settled status are stored; false until the first step of the end is done. */
  readonly written: boolean;
}

/** What an import's end hands to be owed: ids, numbers and days. */
export interface EndOf {
  readonly runId: string;
  readonly source?: string;
  readonly kept: number;
  readonly read: number;
  readonly failed: boolean;
  readonly extraction?: SourceExtraction;
  readonly began?: number;
}

export interface OwedEndsHost {
  /** This object's own storage, plain. */
  readonly kept: KeptValues;
  /** Runs one end as it stands; an end that is `done` is let go. */
  readonly run: (end: OwedEnd, names: readonly string[]) => Promise<ImportEndProgress>;
  readonly now: () => number;
  /** A failure that was not the keys, for the error tracker; never anything of the import. */
  readonly failed: (error: unknown) => void;
  readonly log?: Log;
}

export class OwedEnds {
  readonly #host: OwedEndsHost;
  readonly #log: Log;
  /** The names a run's filing used, for the first try; lost with a restart. */
  readonly #names = new Map<string, readonly string[]>();
  /** The run in hand, so ends run one at a time and a second call looks once more after the one going. */
  #going: Promise<void> | undefined;
  #again = false;
  /** The last time a record was made at, so no two records of one object share one (a record is known by it while its end runs). */
  #last = 0;

  constructor(host: OwedEndsHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** The keys went: the names kept for beat 9 are the person's words and go with them (the ends stay owed, and are said without them). */
  forget(): void {
    this.#names.clear();
  }

  /** The ends owed now, oldest first. */
  owed(): readonly OwedEnd[] {
    return read(this.#host.kept.get(OWED_KEY));
  }

  /**
   * An import ended: it is kept as owed before anything is said or written, then run. The same run told again replaces its record (the latest end of a run is the
   * one that stands, a stopped one then done) and keeps whether its message was dealt with only when it is the same ending.
   */
  owe(given: EndOf, names: readonly string[]): Promise<void> {
    // Kept as the store would keep the reading: its members and no other, so nothing a reading carried beyond its numbers is written to this storage.
    const reading = given.extraction === undefined ? undefined : readExtraction(given.extraction);
    const { extraction: _, ...rest } = given;
    const end: EndOf = { ...rest, ...(reading === undefined ? {} : { extraction: reading }) };
    this.#last = Math.max(this.#host.now(), this.#last + 1);
    const now = this.#last;
    const others = this.owed().filter((each) => each.runId !== end.runId);
    const before = this.owed().find((each) => each.runId === end.runId);
    const same =
      before !== undefined &&
      before.source === end.source &&
      before.kept === end.kept &&
      before.read === end.read &&
      before.failed === end.failed &&
      sameValue(before.extraction, end.extraction);
    this.#names.set(end.runId, names);
    // A task's lines have no reading to write: nothing is left to write for them.
    const all = [...others, { ...end, at: now, tries: 0, told: same && before.told, written: end.extraction === undefined || (same && before.written) }];
    if (all.length > MOST_OWED) {
      // The oldest is let go; said in the log, with no word of it.
      this.#log("import.ended", { stage: "owed_let_go", reason: "most_owed" });
    }
    this.#host.kept.put(OWED_KEY, all.slice(-MOST_OWED));
    this.#log("import.ended", { stage: "owed", failed: end.failed, lines: end.read, notes: end.kept });
    return this.run();
  }

  /** Runs every end that is owed; a call while ends run makes them look once more before it resolves. Never fails what called it. */
  run(): Promise<void> {
    this.#again = true;
    this.#going ??= this.#loop();
    return this.#going;
  }

  async #loop(): Promise<void> {
    try {
      // Yields once so `#going` is set before anything can clear it.
      await Promise.resolve();
      while (this.#askedAgain()) {
        this.#again = false;
        for (const end of this.owed()) {
          await this.#one(end);
        }
      }
    } finally {
      this.#going = undefined;
    }
  }

  // A method, so the loop reads the flag as a call set it meanwhile.
  #askedAgain(): boolean {
    return this.#again;
  }

  async #one(end: OwedEnd): Promise<void> {
    let progress: ImportEndProgress;
    try {
      progress = await this.#host.run(end, this.#names.get(end.runId) ?? []);
    } catch (error) {
      progress = { done: false, told: end.told, written: end.written, error };
    }
    if (progress.done) {
      this.#names.delete(end.runId);
      this.#let(end);
      this.#log("import.ended", { stage: "owed_done" });
      return;
    }
    if (progress.error !== undefined) {
      this.#host.failed(progress.error);
      if (end.tries + 1 >= MOST_TRIES) {
        this.#names.delete(end.runId);
        this.#let(end);
        this.#log("import.ended", { stage: "owed_let_go", reason: "tries" });
        return;
      }
    }
    // Still owed: kept as it got, for the keys' return. A newer record of the same run (told again meanwhile) is not overwritten by this older one, and a try that
    // moved nothing writes nothing.
    const tries = end.tries + (progress.error === undefined ? 0 : 1);
    if (progress.told !== end.told || progress.written !== end.written || tries !== end.tries) {
      this.#host.kept.put(
        OWED_KEY,
        this.owed().map((each) => (each.runId === end.runId && each.at === end.at ? { ...each, told: progress.told, written: progress.written, tries } : each)),
      );
    }
    this.#log("import.ended", { stage: "owed", reason: progress.error === undefined ? "no_keys" : "failed" });
  }

  #let(end: OwedEnd): void {
    // Only the record it ran from: a newer one of the same run (told again while this ran) stays owed.
    const rest = this.owed().filter((each) => !(each.runId === end.runId && each.at === end.at));
    this.#host.kept.put(OWED_KEY, rest.length === 0 ? undefined : rest);
  }
}

/** Whether two values are the same, whatever the order of the members of the objects in them. */
function sameValue(one: unknown, other: unknown): boolean {
  if (Array.isArray(one) || Array.isArray(other)) {
    return Array.isArray(one) && Array.isArray(other) && one.length === other.length && one.every((each, at) => sameValue(each, other[at]));
  }
  if (typeof one === "object" && one !== null && typeof other === "object" && other !== null) {
    const [mine, theirs] = [Object.entries(one).filter(([, each]) => each !== undefined), Object.entries(other).filter(([, each]) => each !== undefined)];
    return mine.length === theirs.length && mine.every(([key, each]) => sameValue(each, (other as Record<string, unknown>)[key]));
  }
  return one === other;
}

/** One end a kept value holds, or undefined for one this version did not write. */
function readEnd(each: unknown): OwedEnd | undefined {
  if (typeof each !== "object" || each === null) {
    return undefined;
  }
  const { runId, source, kept, read: lines, failed, at, tries, told, extraction, began, written } = each as Record<string, unknown>;
  if (
    typeof runId !== "string" ||
    (source !== undefined && typeof source !== "string") ||
    typeof kept !== "number" ||
    typeof lines !== "number" ||
    typeof failed !== "boolean" ||
    typeof at !== "number" ||
    typeof tries !== "number" ||
    typeof told !== "boolean"
  ) {
    return undefined;
  }
  const reading = extraction === undefined ? undefined : readExtraction(extraction);
  return {
    runId,
    ...(source === undefined ? {} : { source }),
    kept,
    read: lines,
    failed,
    at,
    tries,
    told,
    ...(reading === undefined ? {} : { extraction: reading }),
    ...(typeof began === "number" && Number.isSafeInteger(began) && began >= 0 ? { began } : {}),
    // An end owed before the reading was part of it had its source written by the run that ended it.
    written: reading === undefined || written !== false,
  };
}

/** The ends a kept value holds; a value this version does not write reads as none, so nothing unreadable runs. */
function read(value: unknown): readonly OwedEnd[] {
  return Array.isArray(value) ? value.flatMap((each) => readEnd(each) ?? []) : [];
}
