import { describe, expect, it } from "vitest";

import type { LinkState } from "../../core/chat/link-state.ts";
import { barWordsFor } from "./connection-bar";

describe("the bar over the thread", () => {
  it("says something only while the phone can't reach its Sylo", () => {
    const states: LinkState[] = ["online", "connecting", "blocked"];
    for (const state of states) expect(barWordsFor(state)).toBeNull();
    expect(barWordsFor("offline")?.line).toBe("Offline. Messages send when you’re back.");
    expect(barWordsFor("unreachable")?.line).toBe("Can’t reach your Sylo. Trying again.");
  });

  it("keeps to the house rules: no dashes, and never agent, assistant or bot", () => {
    for (const state of ["offline", "unreachable"] as const) {
      expect(barWordsFor(state)?.line).not.toMatch(/[–—]|\b(agent|assistant|bot)\b/i);
    }
  });
});
