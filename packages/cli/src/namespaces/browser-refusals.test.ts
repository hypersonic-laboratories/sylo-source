import { describe, expect, test } from "vitest";
import * as browser from "./browser.ts";

// No refusal of a press tells the task to have the person press it, tap it or take over, unless only the person's hands or secrets can act there (the
// commands spec, rule 85, change `press-asks-for-a-yes`): the browser is theirs, and "confirm it in your browser" is a limit that does not exist.
const HANDS_BACK = /take over|tap (it|the control|that) (themselves|yourself)|on your side|in your browser|press it themselves/iu;

/** The refusals where only the person acts, and why: another company's sign-in, a field only their device fills, a check for people after two tries, a payment. */
const ONLY_THEIRS: ReadonlySet<string> = new Set([
  "IDENTITY_PAGE",
  "IDENTITY_PAGE_LINE",
  "SECRET_FIELD",
  "FILL_NOT_HERE",
  "LINK_HAND_OVER",
  "SIGNIN_HAND_OVER",
  "CHALLENGE_FIRST",
  "CARD_STORE_NOT_HERE",
  "PAYMENTS_STOPPED",
  "TOTAL_UNSURE",
  // a checkout this browser cannot pay at: the way on is the cloud's browser, or the person paying
  "BROWSER_CANT_PAY",
  // the same where their browser is the only one there is: the way on is the person paying
  "BROWSER_CANT_PAY_ALONE",
]);

/** The two texts of a held press that the default mode still reads, unchanged (a loop mode with `pressAsks` reads `HELD_PRESS` in their place). */
const DEFAULT_MODE_ONLY: ReadonlySet<string> = new Set(["NOT_ASKED", "UNJUDGED"]);

/** Every exported refusal and line of words a task reads, by name: a refusal's message and hint, or a line as it is. */
function wordsOf(): ReadonlyMap<string, string> {
  const words = new Map<string, string>();
  for (const [name, value] of Object.entries(browser)) {
    if (typeof value === "string" && /^[A-Z][A-Z0-9_]+$/u.test(name)) {
      words.set(name, value);
    } else if (typeof value === "object" && value !== null && "code" in value && "message" in value) {
      const error = value as { readonly message: string; readonly hint?: string };
      words.set(name, `${error.message} ${error.hint ?? ""}`);
    }
  }
  return words;
}

describe("the words a refused press reads (rule 85)", () => {
  test("only a step the person alone can take is ever handed back to them, and the default mode's two held-press texts are the only others", () => {
    const handBack = [...wordsOf()]
      .filter(([name, text]) => HANDS_BACK.test(text) && !ONLY_THEIRS.has(name) && !DEFAULT_MODE_ONLY.has(name))
      .map(([name]) => name);
    expect(handBack).toEqual([]);
  });

  test("a press held for their go-ahead asks for a yes with options, and the task presses it itself", () => {
    const text = `${browser.HELD_PRESS.message} ${browser.HELD_PRESS.hint}`;
    expect(text).toContain("go-ahead");
    expect(text).toContain("sylo task ask");
    expect(text).toContain('--option "Yes, go ahead"');
    expect(text).toContain("press it yourself");
    expect(text).toContain("Never hand the press back to them");
  });
});
