// How a test claims "this stays linear" (or "this does not look at every fact") without a wall-clock ceiling. A ceiling in milliseconds
// measures the runner's load, not the code. Here a size and a multiple of it run in the same process, back to back, doing the same total
// work, and the claim is the ratio of their times: load slows both alike, and a quadratic loop reads as many times slower as the multiple, not a bit slower.

/**
 * The span, in milliseconds, one timed run at the small size fills at least. A clock that reads whole milliseconds (workerd's) makes a 2 ms
 * run read as 0 or 1: a small run read as 0 against a large one of 3 made a linear cost look 300 times slower (seen on a loaded runner).
 * At 10 ms or more the clock's own step is at most a tenth of the time.
 */
const RUN_MS = 10;
/** The most calls one timed run at the small size makes, so a clock that doesn't move can't keep the calibration doubling for ever. */
const MOST_CALLS = 1 << 20;

/** The fastest of a few runs: load only ever adds time, so the least of them is nearest to the work itself. */
export function fastest(run: () => void, runs = 3): number {
  let least = Number.POSITIVE_INFINITY;
  for (let at = 0; at < runs; at += 1) {
    const started = performance.now();
    run();
    least = Math.min(least, performance.now() - started);
  }
  return least;
}

/**
 * How much slower `size` times `factor` is than `size` done `factor` times over (the same total work if the cost is linear): about 1 for
 * a linear cost, `factor` for a quadratic one (a test bounds it well between). More `runs` smooth the noise of work that allocates. `prepare(size)` builds the input and returns the work on it.
 */
export function growth(
  prepare: (size: number) => () => void,
  size: number,
  factor = 10,
  runs = 3,
): { readonly small: number; readonly large: number; readonly ratio: number } {
  const little = prepare(size);
  const big = prepare(size * factor);
  // warm both up, so neither is the one that pays for compiling the code
  little();
  big();
  // a clock that reads whole milliseconds (workerd's) cannot time a few microseconds: each timed run makes as many calls as fill `RUN_MS` at
  // the small size, doubled until one run does (the large size makes `factor` times fewer calls of `factor` times the size, the same work)
  let each = 1;
  while (factor * each * 2 <= MOST_CALLS && fastest(() => repeat(little, factor * each), 1) < RUN_MS) {
    each *= 2;
  }
  let small = fastest(() => repeat(little, factor * each), runs);
  // a stall during the calibration can end it early: a small run that still reads under half a `RUN_MS` doubles again and is timed again
  while (small < RUN_MS / 2 && factor * each * 2 <= MOST_CALLS) {
    each *= 2;
    small = fastest(() => repeat(little, factor * each), runs);
  }
  const large = fastest(() => repeat(big, each), runs);
  return { small, large, ratio: large / Math.max(small, 0.01) };
}

function repeat(run: () => void, times: number): void {
  for (let again = 0; again < times; again += 1) {
    run();
  }
}
