// The plan store and the words under the meter: the sample's numbers until your Sylo's own are read, then only those.
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DAY, HOUR } from "../things/time";
import { bytes, PLANS, planShown, plansShown, refillLine, sparksLeft, usedPercent, usePlanStore } from "./sparks";

// The clock words are the real ones: the module is reached by the alias the app's bundler knows and the tests' runner does not.
vi.mock("@/features/things/time", async () => await import("../things/time"));
// A signed-in build, which reads its plan from your Sylo (the sample-data build always has the sample).
vi.mock("@/api", () => ({ MOCK: false }));

// 2026-10-19 12:00 UTC; the zone these run in decides the clock words, so only the day and the Sparks are compared.
const NOW = Date.UTC(2026, 9, 19, 12);
const week = (more: { used?: number; limit?: number; renews?: number } = {}) => ({
  plan: "free" as const,
  used: 0,
  limit: 250_000_000,
  renews: NOW + 3 * DAY,
  ...more,
});

beforeEach(() => {
  usePlanStore.setState({ live: false });
});

describe("the plan store", () => {
  it("starts as the sample, and is replaced by your Sylo's own reading of the week", () => {
    expect(usePlanStore.getState().live).toBe(false);
    usePlanStore.getState().setLive(week({ used: 5_200_000 }));
    const { plan, live } = usePlanStore.getState();
    expect(live).toBe(true);
    expect(plan).toMatchObject({ tier: "free", name: "Free", sparks: { used: 5_200_000, limit: 250_000_000, refillsAt: NOW + 3 * DAY, exact: true } });
    expect(sparksLeft(plan)).toBe(244_800_000);
    expect(usedPercent(plan)).toBe(2);
  });

  it("names the plan your Sylo says, whatever the sample showed", () => {
    usePlanStore.getState().setLive({ ...week({ limit: 1_250_000_000 }), plan: "plus" });
    expect(usePlanStore.getState().plan).toMatchObject({ tier: "plus", name: "Plus" });
  });

  it("lists Free and Plus for them, and adds Max as the person's own plan when the Sylo says they are on it", () => {
    usePlanStore.getState().setLive(week());
    expect(plansShown(usePlanStore.getState().plan).map((p) => p.name)).toEqual(["Free", "Plus"]);
    usePlanStore.getState().setLive({ ...week({ limit: 10_000_000_000 }), plan: "max" });
    const { plan } = usePlanStore.getState();
    expect(plan).toMatchObject({ tier: "max", name: "Max" });
    const shown = plansShown(plan);
    expect(shown.map((p) => p.name)).toEqual(["Free", "Plus", "Max"]);
    expect(shown.filter((p) => p.tier === plan.tier).map((p) => `${p.sparks} · ${p.storage}`)).toEqual(["10B Sparks a week · 100 GB"]);
  });

  it("shows a week used up as nothing left and 100 percent, even when the last call took it past the limit", () => {
    usePlanStore.getState().setLive(week({ used: 250_731_204 }));
    const { plan } = usePlanStore.getState();
    expect(sparksLeft(plan)).toBe(0);
    expect(usedPercent(plan)).toBe(100);
  });
});

describe("the plan a signed-in build shows", () => {
  it("is none before your Sylo says which plan you're on: offline or still connecting is not Free", () => {
    const { plan } = usePlanStore.getState();
    expect(plan.tier).toBe("free");
    expect(planShown(plan, false, undefined)).toBeUndefined();
    expect(planShown(plan, false, { used: 4_000_000, limit: 5e9 })).toBeUndefined();
    usePlanStore.getState().setLive({ ...week({ limit: 10_000_000_000 }), plan: "max" });
    const read = usePlanStore.getState();
    expect(planShown(read.plan, read.live, { used: 4_000_000, limit: 100e9 })).toMatchObject({
      tier: "max",
      name: "Max",
      storage: { used: 4_000_000, limit: 100e9 },
    });
  });

  it("is none again after a reset (sign-out), never the last person's plan", () => {
    usePlanStore.getState().setLive({ ...week({ limit: 10_000_000_000 }), plan: "max" });
    usePlanStore.getState().reset();
    const { plan, live } = usePlanStore.getState();
    expect(live).toBe(false);
    expect(plan.tier).toBe("free");
    expect(planShown(plan, live, undefined)).toBeUndefined();
  });
});

describe("the plans on offer", () => {
  it("are Free and Plus: self-hosting doesn't change the Sparks, so it isn't one of them", () => {
    expect(PLANS.map((p) => p.name)).toEqual(["Free", "Plus"]);
  });
});

describe("the line under the meter", () => {
  it("says when the Sparks refill, to the time", () => {
    vi.setSystemTime(NOW);
    usePlanStore.getState().setLive(week({ used: 1_000_000, renews: NOW + DAY + 3 * HOUR }));
    const line = refillLine(usePlanStore.getState().plan, NOW);
    expect(line).toMatch(/^Your weekly Sparks refill tomorrow at \d/);
  });

  it("says the week is used up, and when it refills", () => {
    usePlanStore.getState().setLive(week({ used: 250_000_000, renews: NOW + 2 * DAY }));
    expect(refillLine(usePlanStore.getState().plan, NOW)).toMatch(/^This week’s Sparks are used up\. They refill on \w+ at \d/);
  });
});

describe("storage in bytes", () => {
  it("never reads a little used as nothing", () => {
    expect(bytes(0)).toBe("0\u00a0MB");
    expect(bytes(755)).toBe("1\u00a0KB");
    expect(bytes(412_000)).toBe("412\u00a0KB");
    expect(bytes(18_400_000)).toBe("18\u00a0MB");
    expect(bytes(5_000_000_000)).toBe("5\u00a0GB");
  });
});
