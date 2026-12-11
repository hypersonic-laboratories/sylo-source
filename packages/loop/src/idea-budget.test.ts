// When the Ideas' daily call may be made and what it may spend, without a clock or a store.
import { describe, expect, it } from "vitest";
import { SPEND_CAP_USD } from "./feed-budget.ts";
import { canPlan, IDEA_CALL_MARGIN_USD, IDEA_CALLS_A_DAY_MAX, IDEA_RETRY_GAP_MINUTES, IDEAS_LIVE_MAX, ideasDue, type RoundState } from "./idea-budget.ts";

const DAY = "2026-10-16";
const at = (minute: number) => new Date(Date.parse("2026-10-16T06:00:00Z") + minute * 60_000).toISOString();
const fresh: RoundState = { roundsToday: 0, newToday: 0 };
const ask = (over: Partial<{ now: string; localDate: string; live: number; spentUsd: number }> = {}) => ({
  now: at(0),
  localDate: DAY,
  live: 0,
  spentUsd: 0,
  ...over,
});

describe("ideasDue", () => {
  it("starts the day's call and counts it", () => {
    const due = ideasDue(fresh, ask());
    expect(due).toEqual({ run: true, started: { day: DAY, roundsToday: 1, newToday: 0, lastStartedAt: at(0) } });
  });

  it("makes one call a day: a day that wrote ideas of the person's own is fresh, and so is a full list", () => {
    const written: RoundState = { day: DAY, roundsToday: 1, newToday: 6, lastStartedAt: at(-600) };
    expect(ideasDue(written, ask())).toEqual({ run: false, reason: "fresh" });
    expect(ideasDue(fresh, ask({ live: IDEAS_LIVE_MAX }))).toEqual({ run: false, reason: "fresh" });
    expect(ideasDue(fresh, ask({ live: IDEAS_LIVE_MAX - 1 }))).toMatchObject({ run: true });
  });

  it("starts the counts over on a new local day, and never back on an earlier zone's date", () => {
    const yesterday: RoundState = { day: "2026-10-15", roundsToday: 2, newToday: 6, lastStartedAt: at(-600) };
    expect(ideasDue(yesterday, ask())).toMatchObject({ run: true });
    const today: RoundState = { day: DAY, roundsToday: IDEA_CALLS_A_DAY_MAX, newToday: 0, lastStartedAt: at(-600) };
    expect(ideasDue(today, ask({ localDate: "2026-10-15" }))).toEqual({ run: false, reason: "capped" });
  });

  it("retries a call that wrote nothing of the person's own after a short gap, not at once", () => {
    const state: RoundState = { day: DAY, roundsToday: 1, newToday: 0, lastStartedAt: at(-5) };
    expect(ideasDue(state, ask({ live: 4 }))).toEqual({ run: false, reason: "too_soon", nextAt: Date.parse(at(-5)) + IDEA_RETRY_GAP_MINUTES * 60_000 });
    expect(ideasDue({ ...state, lastStartedAt: at(-IDEA_RETRY_GAP_MINUTES - 1) }, ask({ live: 4 }))).toMatchObject({ run: true });
  });

  it("caps the day's calls", () => {
    const state: RoundState = { day: DAY, roundsToday: IDEA_CALLS_A_DAY_MAX, newToday: 0, lastStartedAt: at(-1000) };
    expect(ideasDue(state, ask())).toEqual({ run: false, reason: "capped" });
  });

  it("shares the day's money with the Feed: nothing starts when the call could not be paid for", () => {
    expect(ideasDue(fresh, ask({ spentUsd: SPEND_CAP_USD - IDEA_CALL_MARGIN_USD + 0.001 }))).toEqual({ run: false, reason: "spent" });
    expect(ideasDue(fresh, ask({ spentUsd: SPEND_CAP_USD - IDEA_CALL_MARGIN_USD }))).toMatchObject({ run: true });
  });
});

describe("canPlan", () => {
  it("is the same margin", () => {
    expect(canPlan(0)).toBe(true);
    expect(canPlan(SPEND_CAP_USD - IDEA_CALL_MARGIN_USD)).toBe(true);
    expect(canPlan(SPEND_CAP_USD)).toBe(false);
  });
});
