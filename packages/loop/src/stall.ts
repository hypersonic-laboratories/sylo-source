/**
 * A run going round in circles, read from its own calls: the same one to four commands run back to back with the same results. A call is its command
 * line, whether it failed and what the model read of it, so a paginated read or a list that grows is a different call each time and never a lap.
 */

/** How many of a run's latest calls are read. */
export const STALL_WINDOW = 40;
/** The lap at which the run ends in its wrap-up call. It is told nothing before. */
export const STALL_END_AT = 12;

/** One command the run made and what came back. */
export interface StallCall {
  /** The command line as a repeat of it is counted: the same words, whatever the spaces between them. */
  readonly command: string;
  readonly isError: boolean;
  /** The text of its result, as the model read it. */
  readonly result: string;
  /** Whether it changed something and went through. */
  readonly changed: boolean;
}

export interface StallReading {
  readonly laps: number;
  readonly period: 1 | 2 | 3 | 4;
}

function signature(call: StallCall): string {
  return `${call.command}\u0000${call.isError}\u0000${call.result}`;
}

/**
 * How many times the block of the last one to four calls repeats back to back at the tail, the most of the periods and the smaller on a tie; none under
 * `STALL_END_AT`. A change that went through and was never repeated starts the count over; one that recurs belongs to the cycle.
 */
export function stallLaps(calls: readonly StallCall[], options: { readonly skip?: (command: string) => boolean } = {}): StallReading | undefined {
  // A call left to something else is a break in the sequence, never dropped: the calls on either side of it are not back to back.
  const window = calls.slice(-STALL_WINDOW);
  const signs = window.map((call, at) => (options.skip?.(call.command) === true ? `\u0001${at}` : signature(call)));
  const seen = new Map<string, number>();
  for (const sign of signs) {
    seen.set(sign, (seen.get(sign) ?? 0) + 1);
  }
  const reset =
    window.findLastIndex((call, at) => call.changed && !call.isError && options.skip?.(call.command) !== true && seen.get(signs[at] ?? "") === 1) + 1;
  const tail = signs.slice(reset);
  let best: StallReading | undefined;
  for (const period of [1, 2, 3, 4] as const) {
    let laps = 0;
    while ((laps + 1) * period <= tail.length) {
      const end = tail.length - laps * period;
      const same = tail.slice(end - period, end).every((sign, at) => sign === tail[tail.length - period + at]);
      if (!same) {
        break;
      }
      laps += 1;
    }
    if (laps >= STALL_END_AT && laps > (best?.laps ?? 0)) {
      best = { laps, period };
    }
  }
  return best;
}
