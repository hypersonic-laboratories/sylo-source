// How a test claims "this stays linear" (or "this does not look at every fact") without a wall-clock ceiling. A ceiling in milliseconds
// measures the runner's load, not the code. Here a size and a multiple of it run in the same process, back to back, doing the same total
// work, and the claim is the ratio of their times: load slows both alike, and a quadratic loop reads as many times slower as the multiple, not a bit slower.

/** The span, in milliseconds, one timed run fills at least. */
const GRAIN_MS = 2;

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
  // a clock that reads whole milliseconds (workerd's) cannot time a few microseconds: each timed run is as many calls as fill `GRAIN_MS` at the small size
  let calls = 0;
  for (const began = performance.now(); performance.now() - began < GRAIN_MS; calls += 1) {
    little();
  }
  const each = Math.max(calls, 1);
  const small = fastest(() => {
    for (let again = 0; again < factor * each; again += 1) {
      little();
    }
  }, runs);
  const large = fastest(() => {
    for (let again = 0; again < each; again += 1) {
      big();
    }
  }, runs);
  return { small, large, ratio: large / Math.max(small, 0.01) };
}
