// What an account's pre-approval section says: its window, its cap and today's uses, the device's prompt, and how a change that didn't go
// through is said.
import { describe, expect, it } from "vitest";
import { aboutWords, DAYS, LIMITS, onWords, preapprovalFailure, setUpPrompt } from "./connector-preapproval";

const NOW = Date.UTC(2026, 9, 23, 12, 0, 0);
const DAY = 86_400_000;

describe("an account's pre-approval section", () => {
  it("offers 1, 3 or 7 days and limits up to 100 a day, and says what it covers before the person signs", () => {
    expect(DAYS).toEqual([1, 3, 7]);
    expect(LIMITS).toContain(20);
    expect(Math.max(...LIMITS)).toBe(100);
    expect(aboutWords("Maple")).not.toMatch(/wait|second/);
    expect(aboutWords("Maple")).toContain("an email, a page or a reply started still asks you");
    expect(setUpPrompt("Maple", "ana@example.com", 3)).toBe("Confirm it’s you to pre-approve what Maple sends from ana@example.com for 3 days");
    expect(setUpPrompt("Maple", "ana@example.com", 1)).toContain("for 1 day");
  });

  it("says until when it holds, the cap and today's uses, and whether it renews", () => {
    const held = { exp: NOW + 2 * DAY, ceiling: NOW + 20 * DAY, perDay: 20, used: 3, period: 3 * DAY };
    const said = onWords(held, NOW, "UTC");
    expect(said.title).toMatch(/^On until /);
    expect(said.line).toMatch(/^Up to 20 a day · 3 sent today; renews while you use the app, until /);
    expect(onWords({ ...held, exp: held.ceiling, used: 1 }, NOW, "UTC").line).toBe("Up to 20 a day · 1 sent today; then you set it up again");
  });

  it("says why a change didn't go through, and nothing for one made", () => {
    expect(preapprovalFailure({ kind: "done" })).toBeUndefined();
    expect(preapprovalFailure({ kind: "failed", code: "cancelled" })).toBe("Nothing changed: it wasn’t confirmed on this device.");
    expect(preapprovalFailure({ kind: "failed", code: "stale" })).toBe("Your permissions changed meanwhile. Try again.");
    expect(preapprovalFailure({ kind: "failed", code: "unavailable" })).toBe("Couldn’t change that just now. Try again in a moment.");
  });
});
