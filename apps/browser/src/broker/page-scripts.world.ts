// What a real Chrome answers the broker's settle probe (settle.ts) and its page scans (shown.ts) with, for the fake Chromes of the tests: a page that has been
// still a while, shows everything it lays out and draws no field as dots. A fake that has no page of its own to say more passes its address and counts.
import { PROBE_SCRIPT } from "./settle.ts";
import { DOTTED_SCRIPT, TRANSPARENT_SCRIPT } from "./shown.ts";

/** The object an empty scan answers with: its properties are none. */
export const EMPTY_SCAN = "scan:empty";

/** Chrome's answer to one of the broker's page scripts, or undefined for any other expression, which the fake answers itself. */
export function pageScriptAnswer(expression: unknown, page: { readonly url: string; readonly count?: number; readonly doc?: number }): unknown {
  if (expression === PROBE_SCRIPT) {
    return { result: { type: "object", value: [10_000, "complete", page.url, page.count ?? 0, page.doc ?? 1] } };
  }
  if (expression === TRANSPARENT_SCRIPT || expression === DOTTED_SCRIPT) {
    return { result: { type: "object", subtype: "array", objectId: EMPTY_SCAN } };
  }
  return undefined;
}
