import { describe, expect, test } from "vitest";

import { answered, keepsSpent, mayTap, NO_ANSWERS, tapped } from "./answers";

describe("Not now", () => {
  test("is sent once for each card, and a second tap changes nothing", () => {
    const first = tapped(NO_ANSWERS, "email", "op-1");
    expect(first?.byStep).toEqual({ email: "answering" });
    expect(first && tapped(first, "email", "op-2")).toBeUndefined();
    expect(first && mayTap(first, "email")).toBe(false);
    // the other card is its own
    expect(first && tapped(first, "import", "op-3")?.byStep).toEqual({ email: "answering", import: "answering" });
  });

  test("leaves the card spent on done and on settled, and on a code this client does not know", () => {
    const sent = tapped(NO_ANSWERS, "email", "op-1");
    expect(sent).toBeDefined();
    if (!sent) return;
    expect(answered(sent, { opId: "op-1", outcome: "done" }).byStep).toEqual({ email: "spent" });
    expect(answered(sent, { opId: "op-1", outcome: "refused", code: "settled" }).byStep).toEqual({ email: "spent" });
    expect(answered(sent, { opId: "op-1", outcome: "refused", code: "a_later_code" }).byStep).toEqual({ email: "spent" });
  });

  test("puts the taps back on any other result, so the person can try again", () => {
    const sent = tapped(NO_ANSWERS, "import", "op-1");
    expect(sent).toBeDefined();
    if (!sent) return;
    for (const result of [
      { opId: "op-1", outcome: "refused", code: "unavailable" },
      { opId: "op-1", outcome: "refused", code: "no_onboarding" },
      { opId: "op-1", outcome: "offline" },
      { opId: "op-1", outcome: "unsupported" },
    ] as const) {
      const back = answered(sent, result);
      expect(back.byStep).toEqual({});
      expect(mayTap(back, "import")).toBe(true);
      expect(back.ops.size).toBe(0);
    }
  });

  test("remembers that a Not now did not go through until the next tap, and not after one that did", () => {
    const sent = tapped(NO_ANSWERS, "email", "op-1");
    expect(sent).toBeDefined();
    if (!sent) return;
    expect(sent.failed).toEqual({});
    const back = answered(sent, { opId: "op-1", outcome: "refused", code: "unavailable" });
    expect(back.failed).toEqual({ email: true });
    // the other card is its own, and a new tap clears the line
    expect(back.failed.import).toBeUndefined();
    expect(tapped(back, "email", "op-2")?.failed).toEqual({});
    const kept = answered(sent, { opId: "op-1", outcome: "done" });
    expect(kept.failed).toEqual({});
  });

  test("ignores the result of an op it did not send", () => {
    const sent = tapped(NO_ANSWERS, "email", "op-1");
    expect(sent && answered(sent, { opId: "other", outcome: "done" })).toBe(sent);
  });

  test("keepsSpent names the two outcomes that stay spent", () => {
    expect(keepsSpent({ outcome: "done" })).toBe(true);
    expect(keepsSpent({ outcome: "refused", code: "settled" })).toBe(true);
    expect(keepsSpent({ outcome: "refused", code: "unavailable" })).toBe(false);
    expect(keepsSpent({ outcome: "offline" })).toBe(false);
  });
});
