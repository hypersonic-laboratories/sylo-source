/**
 * The sample-data build's Import: the designed screen run on the sample pages, through the same small interface a build with a backend
 * fills from your Sylo (./source `BringsSource`). Nothing here is reachable from that build (./use-noted picks by `MOCK`, which is never
 * true in a shipped app).
 *
 *   const brings = new SampleBrings({ leftOut: (line) => underALeftOutTopic(line), keep: (lines, from) => store.importLines(lines, from) });
 *
 * Bringing lines in puts them on the sample "you" page at once, each marked with the assistant it came from. The one thing held back
 * is a line under a topic listed in the sample "What Sylo keeps → Leave out" (../memory `leftOutBy`, handed in by ./use-noted), counted
 * as a build with a backend's Sylo counts it. There is no part on its way, nothing to send again, and no taking an import out again: the sample pages
 * forget a line at a time.
 */
import type { BringsSource, ImportReading, NotedFrom, NotedImport, NotedLine } from "./source";

export type SampleKeeps = {
  /** Whether a line falls under a topic the sample choices leave out, as they stand now. */
  leftOut: (line: string) => boolean;
  /** Puts lines on the sample "you" page, as brought in from `from`. */
  keep: (lines: readonly string[], from: NotedFrom) => void;
};

const NO_LINES: readonly NotedLine[] = [];

export class SampleBrings implements BringsSource {
  readonly #keeps: SampleKeeps;
  readonly #listeners = new Set<() => void>();
  #state: ReturnType<BringsSource["getState"]> = { status: "ready", lines: NO_LINES, more: false };
  #imports = 0;

  constructor(keeps: SampleKeeps) {
    this.#keeps = keeps;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getState = (): ReturnType<BringsSource["getState"]> => this.#state;

  readonly refresh = (): Promise<void> => Promise.resolve();

  readonly does: BringsSource["does"] = {
    removes: false,
    bringIn: (reading, from) => this.#bringIn(reading, from),
    // the sample pages take every line at once: an import never stops part-way
    resumeImport: () => {},
    stopImport: () => {},
    settleImport: () => this.#set(undefined),
    // the sample pages have no Sylo to file what came in: an import there stays as it came
    fileImport: () => {},
  };

  #bringIn(reading: ImportReading, from: NotedFrom): void {
    if (reading.lines.length === 0) return;
    const kept = reading.lines.filter((line) => !this.#keeps.leftOut(line));
    if (kept.length > 0) this.#keeps.keep(kept, from);
    const { skipped, split, over, own } = reading;
    this.#imports += 1;
    this.#set({
      kind: "done",
      batch: `sample-${this.#imports}`,
      from,
      lines: reading.lines.length,
      answered: reading.lines.length,
      came: kept.length,
      same: 0,
      leftOut: reading.lines.length - kept.length,
      read: { skipped, split, over, ...(own === undefined ? {} : { own }) },
      rest: 0,
    });
  }

  #set(importing: NotedImport | undefined): void {
    this.#state = { status: "ready", lines: NO_LINES, more: false, ...(importing === undefined ? {} : { importing }) };
    for (const listener of [...this.#listeners]) listener();
  }
}

/** An assistant's answer to the prompt (../assistants `EXPORT_PROMPT`): what a dev link brings straight in, and what the pretend fetch brings back. */
export const SAMPLE_ANSWER = `- Prefers aisle seats on long flights
- Has a dog named Pepper, a two-year-old beagle
- Is training for a half marathon in the spring
- Works as a product designer at a small studio
- Lives in Toronto, near Trinity Bellwoods
- Loves Portuguese food, especially bifanas
- Has a health check-up every May
- Is learning to play the cello
- Sister Maya lives in Lisbon`;
