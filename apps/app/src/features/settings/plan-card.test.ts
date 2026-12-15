// Settings' plan card is one way in, to Plan & Sparks, read as one; the page it opens holds the week's breakdown, and the breakdown's own address still lands on it.
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { DAY } from "../things/time";
import { PLAN_CARD_TARGET, planCardHint, planCardLabel } from "./plan-card";
import type { Plan } from "./sparks";

// The clock words are the real ones: the module is reached by the alias the app's bundler knows and the tests' runner does not.
vi.mock("@/features/things/time", async () => await import("../things/time"));
vi.mock("@/api", () => ({ MOCK: false }));

const read = (name: string): string => ts.sys.readFile(filePathOf(new URL(`./${name}`, import.meta.url))) ?? "";

// 2026-11-17 12:00 local; a week that refills on the 24th (a day, as the sample has it) and one that refills tomorrow
const NOW = new Date(2026, 10, 17, 12).getTime();
const plan = (used: number, limit: number | null, refillsAt: number): Plan => ({
  tier: "free",
  name: "Free",
  sparks: { used, limit, refillsAt },
  storage: { used: 0, limit: null },
});

describe("the plan card's words", () => {
  it("say the plan, the share used and the refill as one line", () => {
    expect(planCardLabel(plan(70e6, 250e6, new Date(2026, 10, 24).getTime()), NOW, "")).toMatch(/^Free plan, 28% used, refills on .*Nov.*24\.$/);
    expect(planCardLabel(plan(70e6, 250e6, NOW + DAY), NOW, "")).toBe("Free plan, 28% used, refills tomorrow.");
  });

  it("say unlimited for a plan with no limit, and that it is asking before the plan is known", () => {
    expect(planCardLabel({ ...plan(0, null, NOW), tier: "max" }, NOW, "")).toBe("Max plan, unlimited with your own keys.");
    expect(planCardLabel(undefined, NOW, "Asking Sylo for your plan…")).toBe("Asking Sylo for your plan…");
  });

  it("say where a tap goes: the plan, or the week's Sparks on a build that lists no plans", () => {
    expect(planCardHint(true)).toBe("Opens your plan");
    expect(planCardHint(false)).toBe("Opens this week’s Sparks");
  });
});

describe("the plan card", () => {
  const card = read("SparksMeter.tsx").split("export function PlanCard")[1] ?? "";

  it("is one target that opens Plan & Sparks, which has a route", () => {
    expect(PLAN_CARD_TARGET).toBe("/settings/plan");
    expect(read("../../screens/settings/plan.tsx")).toContain("<PlanScreen />");
    expect(card.match(/<PressableScale\b/g)).toHaveLength(1);
    expect(card).toContain("onPress={() => router.push(PLAN_CARD_TARGET as Href)}");
    expect(card).toContain("accessibilityLabel={planCardLabel(plan, now, asking, pinned)}");
    expect(card).toContain("accessibilityHint={planCardHint(plansListed(surfaceOs(Platform.OS), RELEASE.store))}");
    // the meter inside says nothing of its own: the card's label already has the percent
    expect(card).toContain("<SparksMeter percent={pct} quiet />");
  });

  it("has no rows under it leading to Plan & Sparks or to the usage again", () => {
    expect(card).not.toMatch(/<Row\b/);
    expect(card).not.toContain("/settings/sparks-usage");
    expect(card).not.toContain("Plan & Sparks");
  });
});

describe("Plan & Sparks and the week's breakdown", () => {
  const screen = read("PlanScreen.tsx");

  it("shows the breakdown on the page, not as one more row or a tap on the balance", () => {
    expect(screen).toMatch(/\{limited \? <SparksUsageSection title=\{t`Where your Sparks went`\} \/> : null\}/);
    expect(screen).not.toContain("/settings/sparks-usage");
    expect(screen).not.toMatch(/title=\{t`Sparks usage`\}/);
  });

  it("draws what a build may sell from the one surface, which reads the build's flags with the platform", () => {
    expect(screen).toMatch(
      /const surface = planSurface\(\{ os, store: sample\?\.store \?\? RELEASE\.store, billing, unread, tier: plan\?\.tier, apple: side, pinned \}\);/,
    );
    expect(screen).toContain("{yourPlan !== undefined ? (");
    expect(screen).toContain("{surface.cards !== undefined ? (");
    expect(screen).toContain("{surface.restore ? (");
    expect(screen).toContain("{surface.code ? (");
    expect(screen).not.toContain("store.plans");
  });

  it("keeps /settings/sparks-usage for the links that name it, drawing the same card", () => {
    expect(read("../../screens/settings/sparks-usage.tsx")).toContain("<SparksUsageScreen />");
    expect(read("../../app/settings/sparks-usage.tsx")).toContain('lateScreen("settings/sparks-usage")');
    const usage = read("SparksUsageScreen.tsx").split("export function SparksUsageScreen")[1] ?? "";
    expect(usage).toContain("<SparksUsageSection refill />");
  });
});
