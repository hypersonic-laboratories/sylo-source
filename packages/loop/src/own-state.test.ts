// Sylo's own working state is no fact of the person's life: the sweep and an import keep none: the model's `assistant` flag drops it, and no list of words does.
import { describe, expect, it } from "vitest";
import { type CheckContext, checkedFact, EXTRACT_INSTRUCTION, groundingForm, type ProposedFact } from "./extract.ts";
import { SWEEP_INSTRUCTION } from "./sweep.ts";

const CONTEXT: CheckContext = { leaveOut: [], personName: "Jack" };
const SAID = "Sign in to npmjs in my Chrome using my saved login, then sign out. I always use Chrome, never Safari, and I shop at Best Buy.";

function fact(text: string, quote: string, more: Partial<ProposedFact> = {}): ProposedFact {
  return { text, about: [], sensitive: false, importance: 0.5, confidence: 0.9, quote, ...more };
}

describe("a fact of Sylo's own working state", () => {
  it("is dropped as an assistant fact when the model flags it, and a fact of the life is kept", () => {
    const grounding = groundingForm(SAID);
    const flagged = checkedFact(fact("Jack signed in to npmjs and out again.", "Sign in to npmjs in my Chrome", { assistant: true }), grounding, CONTEXT);
    expect(flagged).toEqual({ dropped: "assistant" });
    const unflagged = checkedFact(fact("Jack never keeps saved logins in his browser.", "using my saved login"), grounding, CONTEXT);
    expect("kept" in unflagged).toBe(true);
    const kept = checkedFact(fact("Jack always uses Chrome and never Safari.", "I always use Chrome, never Safari"), grounding, CONTEXT);
    expect("kept" in kept).toBe(true);
    const shop = checkedFact(fact("Jack shops at Best Buy.", "I shop at Best Buy"), grounding, CONTEXT);
    expect("kept" in shop).toBe(true);
  });

  it("is asked for in both instructions", () => {
    for (const instruction of [SWEEP_INSTRUCTION, EXTRACT_INSTRUCTION]) {
      expect(instruction).toContain('"assistant": true');
      expect(instruction).toContain("their Sylo or its tools");
      expect(instruction).toContain("Chrome");
    }
  });
});
