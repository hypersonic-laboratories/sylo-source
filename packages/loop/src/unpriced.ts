// What a model call is counted at when its provider reported tokens but no cost: dearer than any model we run, so a count of spend is never under-counted.
// One source for the edge, which books such a call to the account's day at it, and for a run's own spend cap, which counts it there too.

/** Per million input tokens. */
export const LOST_INPUT_USD_PER_MILLION = 0.5;

/** Per million tokens streamed back. */
export const LOST_OUTPUT_USD_PER_MILLION = 2;

/** What a call whose provider reported tokens but no cost is counted at: the dear rates above, from the tokens it reported. */
export function unpricedUsd(inputTokens: number, outputTokens: number): number {
  const usd = (Math.max(0, inputTokens) * LOST_INPUT_USD_PER_MILLION + Math.max(0, outputTokens) * LOST_OUTPUT_USD_PER_MILLION) / 1_000_000;
  return Math.round(usd * 1e6) / 1e6;
}
