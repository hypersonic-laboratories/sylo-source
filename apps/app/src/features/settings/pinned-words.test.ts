// What a pinned install says where an install with no pin names a plan, a limit or our services: the storage screen, the plan card and the
// consent words. An install with no pin keeps its words byte for byte.
import { afterEach, describe, expect, it } from "vitest";
import { setPinned } from "../../core/server/pinned.ts";
import { usedWords, viewOf } from "../library/storage/model.ts";
import { CONSENT, CONSENT_SHORT } from "../onboarding/consent-words.ts";
import { noLimitWords, planCardLabel, storageWords } from "./plan-card.ts";
import { type Plan, usePlanStore } from "./sparks.ts";

afterEach(() => setPinned("no"));

const GB = 1e9;
/** Words with every kind of space written as one, as the sizes put a no-break space before the unit. */
const plain = (words: string): string => words.replace(/\s/gu, " ");
// what a self-hosted backend answers for a person with no plan: the largest whole number a frame carries
const NO_PLAN_LIMIT = Number.MAX_SAFE_INTEGER;

describe("the storage screen", () => {
  it("says what is used of the plan's room on an install with no pin, as before", () => {
    const view = viewOf({ used: 1.2 * GB, limit: 5 * GB }, "Plus");
    expect(plain(usedWords(view))).toBe("1.2 GB of 5 GB used");
    expect(view.plan).toBe("Plus");
    expect(view.unbounded).toBeUndefined();
  });

  it("says only what is used on a pinned install: no plan, no limit, nothing a bar would measure against", () => {
    setPinned("yes", "https://sylo.example.com");
    const view = viewOf({ used: 1.2 * GB, limit: NO_PLAN_LIMIT }, "Max");
    expect(plain(usedWords(view))).toBe("1.2 GB used");
    expect(view.plan).toBeUndefined();
    expect(view.unbounded).toBe(true);
    expect(usedWords(view)).not.toMatch(/TB|plan/);
  });
});

describe("the plan card's words", () => {
  const plan = (limit: number | null): Plan => ({ tier: "max", sparks: { used: 25, limit }, resets: Date.UTC(2026, 11, 21) }) as unknown as Plan;
  const now = Date.UTC(2026, 11, 14);

  it("name the plan on an install with no pin, as before", () => {
    expect(planCardLabel(plan(100), now, "asking")).toMatch(/^Max plan, 25% used, refills /);
  });

  it("name no plan on a pinned install, and say when its server sets no limit", () => {
    expect(planCardLabel(plan(100), now, "asking", true)).toMatch(/^This week, 25% used, refills /);
    expect(planCardLabel(plan(null), now, "asking", true)).toBe("This week, no limit on your server.");
  });

  it("read a week sent with the largest exact number as a week with no limit, where the reading comes in", () => {
    usePlanStore.getState().setLive({ plan: "max", used: 25, limit: NO_PLAN_LIMIT, renews: Date.UTC(2026, 11, 21) });
    expect(usePlanStore.getState().plan.sparks.limit).toBeNull();
    expect(planCardLabel(usePlanStore.getState().plan, now, "asking", true)).toBe("This week, no limit on your server.");
    usePlanStore.getState().setLive({ plan: "plus", used: 25, limit: 100, renews: Date.UTC(2026, 11, 21) });
    expect(usePlanStore.getState().plan.sparks.limit).toBe(100);
    usePlanStore.getState().reset();
  });

  it("give the Plan screen's storage as what is used of the plan's room with its bar, and on a pinned install only what is used", () => {
    expect(storageWords("1.2 GB", "5 GB", false)).toEqual({ line: "1.2 GB of 5 GB", label: "Storage: 1.2 GB of 5 GB", bar: true });
    expect(storageWords("1.2 GB", "", false)).toEqual({ line: "1.2 GB of your own disk", label: "Storage: 1.2 GB of unlimited", bar: true });
    expect(storageWords("1.2 GB", "9007.2 TB", true)).toEqual({ line: "1.2 GB used", label: "Storage: 1.2 GB used", bar: false });
  });

  it("call a week with no limit the server's on a pinned install, and the person's own keys' otherwise, as before", () => {
    expect(noLimitWords(true)).toEqual({ title: "No limit on your server", line: "No limit on your server." });
    expect(noLimitWords(false)).toEqual({ title: "Unlimited with your own keys", line: "Unlimited with your own keys." });
  });
});

describe("the consent words", () => {
  it("name our recipients and contact on an install with no pin, as before", () => {
    expect(CONSENT.sentTo).toMatch(/^Sent to: OpenRouter/);
    expect(CONSENT.deleteLine).toContain("hello@sylo.im");
    expect(CONSENT_SHORT.lede).toMatch(/OpenRouter/);
  });

  it("name the person's own server on a pinned install, and nothing of ours", () => {
    setPinned("yes", "https://sylo.example.com");
    for (const words of [CONSENT.sentTo, CONSENT.deleteLine, CONSENT_SHORT.lede]) {
      expect(words).toMatch(/your server/);
      expect(words).not.toMatch(/sylo\.im|OpenRouter/);
    }
  });
});
