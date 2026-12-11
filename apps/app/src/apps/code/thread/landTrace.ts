// From sylo3-rs app/src/features/thread/landTrace.ts @ fe58b765
/**
 * A short trace of one landing (a thread opened at a message): when the window was read, when rows were drawn, every
 * scroll to the row and every layout change, as `RSLAND +<ms> <event> <data>` lines on the console (logcat's ReactNativeJS
 * on Android). On for 15 s after a landing starts and silent otherwise, so it costs nothing in ordinary reading. It is how
 * the Android landing was measured (rs-search fix1) and how the next regression will be.
 */
let t0 = 0;
let until = 0;

/** A landing starts: the trace runs for the next 15 s. */
export function landStart(what: Record<string, unknown>): void {
  t0 = Date.now();
  until = t0 + 15_000;
  land("start", what);
}

/** One event of the landing in progress (nothing when none is). */
export function land(event: string, data?: Record<string, unknown>): void {
  if (Date.now() > until) return;
  console.info(`RSLAND +${Date.now() - t0} ${event}${data ? ` ${JSON.stringify(data)}` : ""}`);
}

export function landTracing(): boolean {
  return Date.now() <= until;
}
