/**
 * The calls of an app that the pod refused or did not answer, as this device saw them (the pod's activity list says only that a call did not go through): kept in memory for the
 * detail page, the code and the method and never an argument or a result.
 */
export type Refusal = "not_granted" | "unavailable" | "limited";

export interface RefusalEntry {
  readonly at: number;
  readonly method: string;
  readonly code: Refusal;
}

const MOST = 20;
const kept = new Map<string, RefusalEntry[]>();

/** The pod's codes of the three kinds the page tells apart; any other code is left to the activity's own "didn't go through". */
export function refusalOf(code: string): Refusal | undefined {
  if (code === "not_granted") return "not_granted";
  if (code === "unavailable") return "unavailable";
  return code === "rate_limited" || code === "too_many_calls" || code === "limit_reached" ? "limited" : undefined;
}

export function noteRefusal(app: string, method: string, code: string, at: number = Date.now()): void {
  const refusal = refusalOf(code);
  if (refusal === undefined) return;
  const list = kept.get(app) ?? [];
  list.push({ at, method, code: refusal });
  if (list.length > MOST) list.shift();
  kept.set(app, list);
}

export function refusalsOf(app: string): readonly RefusalEntry[] {
  return kept.get(app) ?? [];
}

/** Test seam: forget every refusal. */
export function resetRefusals(): void {
  kept.clear();
}
