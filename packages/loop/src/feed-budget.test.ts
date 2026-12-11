// What one Feed run may spend and when one may start, without a clock or a store.
import { describe, expect, it } from "vitest";
import {
  BRIEF_LIMITS,
  EDITION_FLOOR_MINUTES,
  EDITION_GAP_MINUTES,
  EDITION_LIMITS,
  FeedBudget,
  LEAN_POLICY,
  OPEN_FLOOR_MINUTES,
  OPEN_PICK_ROOM_MIN_USD,
  OPEN_PICKS_DAY_CAP_USD,
  PICK_LIMITS,
  PICTURE_FEE_USD,
  PICTURE_FETCHES_A_POST_MAX,
  PICTURE_FETCHES_A_RUN_MAX,
  PICTURES_A_DAY_MAX,
  PLANNER_RESERVE_USD,
  PULL_GAP_SECONDS,
  PULL_LIMITS,
  PULL_RUN_CAP_USD,
  PULLS_A_DAY_MAX,
  PULLS_AN_HOUR_MAX,
  pickDue,
  pickMoneyHeld,
  RUNS_A_DAY_MAX,
  type RunState,
  runDue,
  SEARCH_RESERVE_USD,
  SPEND_CAP_USD,
  STANDARD_POLICY,
  STEP_MARGIN_USD,
  UPDATE_LIMITS,
} from "./feed-budget.ts";

const DAY = "2026-10-16";
const SEARCH_FEE = 0.007;
const at = (minute: number) => new Date(Date.parse("2026-10-16T06:00:00Z") + minute * 60_000).toISOString().replace(".000Z", "Z");
const fresh: RunState = { refreshesToday: 0, spentTodayUsd: 0 };
const ran = (minuteAgo: number, runs = 1, extra: Partial<RunState> = {}): RunState => ({
  day: DAY,
  lastStartedAt: at(-minuteAgo),
  refreshesToday: runs,
  spentTodayUsd: 0.05,
  ...extra,
});

describe("limits", () => {
  it("are the limits a run is held to", () => {
    expect(EDITION_LIMITS).toEqual({ posts: 5, plannerCalls: 2, searches: 6, reads: 8, steps: 24 });
    expect(UPDATE_LIMITS).toEqual({ posts: 3, plannerCalls: 2, searches: 3, reads: 4, steps: 12 });
    expect(BRIEF_LIMITS).toEqual({ posts: 1, plannerCalls: 1, searches: 2, reads: 3, steps: 8 });
    expect(PULL_LIMITS).toEqual({ posts: 5, plannerCalls: 2, searches: 6, reads: 8, steps: 24 });
    expect(SPEND_CAP_USD).toBe(0.2);
    expect(RUNS_A_DAY_MAX).toBe(5);
  });
});

describe("runDue", () => {
  it("counts a device in an earlier zone as the same day, so switching zones does not lift the cap", () => {
    const due = runDue(ran(120, RUNS_A_DAY_MAX), { now: at(0), localDate: "2026-10-15", trigger: "open" });
    expect(due).toEqual({ run: false, reason: "capped" });
    const later = runDue(ran(120, 2), { now: at(0), localDate: "2026-10-15", trigger: "open" });
    expect(later).toMatchObject({ run: true, started: { day: DAY, refreshesToday: 3 } });
  });

  it("starts the day's first run as a full edition on an open, and records the start", () => {
    const due = runDue(fresh, { now: at(0), localDate: DAY, trigger: "open" });
    expect(due).toEqual({
      run: true,
      kind: "daily",
      limits: EDITION_LIMITS,
      started: { day: DAY, refreshesToday: 1, spentTodayUsd: 0, lastStartedAt: at(0) },
      manual: false,
    });
  });

  it("starts a later open of the day as a whole new edition, the day's first run's size, and what a chat learned as a short update", () => {
    const due = runDue(ran(61), { now: at(0), localDate: DAY, trigger: "open" });
    expect(due).toMatchObject({ run: true, kind: "refresh", limits: EDITION_LIMITS, started: { refreshesToday: 2, spentTodayUsd: 0.05 } });
    expect(runDue(ran(61), { now: at(0), localDate: DAY, trigger: "learned" })).toMatchObject({ run: true, kind: "refresh", limits: UPDATE_LIMITS });
  });

  it("gives a later run the full edition's limits when it is asked for as the person's own edition, and never a brief or the day's first", () => {
    expect(runDue(ran(5), { now: at(0), localDate: DAY, trigger: "learned", full: true })).toMatchObject({
      run: true,
      kind: "refresh",
      limits: EDITION_LIMITS,
    });
    expect(runDue(ran(5), { now: at(0), localDate: DAY, trigger: "learned" })).toMatchObject({ run: true, kind: "refresh", limits: UPDATE_LIMITS });
    expect(runDue(ran(5), { now: at(0), localDate: DAY, trigger: "brief", full: true })).toMatchObject({ run: true, kind: "brief", limits: BRIEF_LIMITS });
    expect(runDue(ran(5, RUNS_A_DAY_MAX), { now: at(0), localDate: DAY, trigger: "learned", full: true })).toEqual({ run: false, reason: "capped" });
  });

  it("starts no edition on an open within an hour of the last run that kept a post", () => {
    const kept = (minuteAgo: number) => at(-minuteAgo);
    expect(EDITION_GAP_MINUTES).toBe(60);
    expect(runDue(ran(20), { now: at(0), localDate: DAY, trigger: "open", keptAt: kept(59) })).toEqual({
      run: false,
      reason: "fresh",
      nextAt: Date.parse(at(1)),
    });
    expect(runDue(ran(20), { now: at(0), localDate: DAY, trigger: "open", keptAt: kept(60) })).toMatchObject({ run: true });
  });

  it("holds no edition back for a run that kept nothing, beyond the quarter of an hour between two starts", () => {
    expect(EDITION_FLOOR_MINUTES).toBe(15);
    expect(runDue(ran(16), { now: at(0), localDate: DAY, trigger: "open" })).toMatchObject({ run: true });
    expect(runDue(ran(14), { now: at(0), localDate: DAY, trigger: "open" })).toMatchObject({ run: false, reason: "fresh", nextAt: Date.parse(at(1)) });
    expect(runDue(ran(61), { now: at(0), localDate: DAY, trigger: "open", keptAt: at(-61) })).toMatchObject({ run: true });
  });

  it("holds back only an open: a brief edit and what a chat learned start at once", () => {
    expect(runDue(ran(1), { now: at(0), localDate: DAY, trigger: "brief", keptAt: at(-1) })).toMatchObject({ run: true, kind: "brief" });
    expect(runDue(ran(1), { now: at(0), localDate: DAY, trigger: "learned", keptAt: at(-1) })).toMatchObject({ run: true });
  });

  describe("a pull", () => {
    const pull = (state: RunState, extra: { pulls?: number[]; now?: string } = {}) =>
      runDue(state, { now: extra.now ?? at(0), localDate: DAY, trigger: "pull", ...(extra.pulls === undefined ? {} : { pulls: extra.pulls }) });
    const ago = (seconds: number) => Date.parse(at(0)) - seconds * 1000;

    it("makes fresh posts every time it is asked, a minute after the last run, an hour after the open, and with the day's runs and money spent", () => {
      expect(pull({ ...ran(0), lastStartedAt: new Date(ago(PULL_GAP_SECONDS)).toISOString() })).toMatchObject({
        run: true,
        kind: "refresh",
        limits: PULL_LIMITS,
        manual: true,
      });
      expect(pull(ran(1))).toMatchObject({ run: true, kind: "refresh", limits: PULL_LIMITS, manual: true });
      expect(pull(ran(500, RUNS_A_DAY_MAX))).toMatchObject({ run: true, manual: true });
      expect(pull(ran(500, 1, { spentTodayUsd: SPEND_CAP_USD + 1 }))).toMatchObject({ run: true, manual: true });
    });

    it("is held back only for a moment after the last run began, with when it would be taken", () => {
      const last = ran(0, 1, { lastStartedAt: new Date(ago(PULL_GAP_SECONDS - 1)).toISOString() });
      expect(pull(last)).toEqual({ run: false, reason: "too_soon", nextAt: Date.parse(last.lastStartedAt ?? "") + PULL_GAP_SECONDS * 1000 });
    });

    it("is the day's first run, a full edition, when nothing ran yet; only that one counts among the day's five, and none draws on the day's money", () => {
      expect(pull(fresh)).toMatchObject({ run: true, kind: "daily", limits: EDITION_LIMITS, manual: true, started: { refreshesToday: 1 } });
      expect(pull(ran(5, 3))).toMatchObject({ run: true, started: { refreshesToday: 3, spentTodayUsd: 0.05 } });
    });

    it("is limited to a few an hour and a day, whatever else happened", () => {
      const hour = Array.from({ length: PULLS_AN_HOUR_MAX }, (_, i) => ago(60 + i * 60));
      expect(pull(ran(5), { pulls: hour })).toEqual({ run: false, reason: "capped" });
      expect(pull(ran(5), { pulls: hour.slice(1) })).toMatchObject({ run: true });
      expect(pull(ran(5), { pulls: [...hour.slice(1), ago(4000)] })).toMatchObject({ run: true });
      const day = Array.from({ length: PULLS_A_DAY_MAX }, (_, i) => ago(4000 + i * 2000));
      expect(pull(ran(5), { pulls: day })).toMatchObject({ run: false, reason: "capped" });
      expect(pull(ran(5), { pulls: day.slice(1) })).toMatchObject({ run: true });
      expect(pull(ran(5), { pulls: [ago(90_000)] })).toMatchObject({ run: true });
    });

    it("says capped, not too soon, when the hour's pulls are used and the last began a moment ago", () => {
      const hour = Array.from({ length: PULLS_AN_HOUR_MAX }, (_, i) => ago(10 + i * 60));
      const last = ran(0, 1, { lastStartedAt: new Date(ago(10)).toISOString() });
      expect(pull(last, { pulls: hour })).toEqual({ run: false, reason: "capped" });
    });

    it("has a spend cap of its own, from nothing", () => {
      expect(PULL_RUN_CAP_USD).toBeGreaterThan(0.05);
      expect(new FeedBudget(PULL_LIMITS, 0, undefined, 0, PULL_RUN_CAP_USD).capReached()).toBe(false);
      const budget = new FeedBudget(PULL_LIMITS, 0, undefined, 0, PULL_RUN_CAP_USD);
      budget.charge(PULL_RUN_CAP_USD - STEP_MARGIN_USD + 0.001);
      expect(budget.capReached()).toBe(true);
    });
  });

  it("starts what the sweep learned at once, as an update after the day's first run and any gap", () => {
    expect(runDue(ran(1), { now: at(1), localDate: DAY, trigger: "learned" })).toMatchObject({ run: true, kind: "refresh", limits: UPDATE_LIMITS });
    expect(runDue(ran(0, 3), { now: at(2), localDate: DAY, trigger: "learned" })).toMatchObject({ run: true, kind: "refresh" });
    expect(runDue(ran(1, RUNS_A_DAY_MAX), { now: at(2), localDate: DAY, trigger: "learned" })).toEqual({ run: false, reason: "capped" });
    expect(runDue({ ...ran(1), spentTodayUsd: 0.195 }, { now: at(2), localDate: DAY, trigger: "learned" })).toEqual({ run: false, reason: "spent" });
  });

  it("starts a brief edit at once, with one post", () => {
    expect(runDue(ran(0), { now: at(0), localDate: DAY, trigger: "brief" })).toMatchObject({ run: true, kind: "brief", limits: BRIEF_LIMITS });
    expect(runDue(fresh, { now: at(0), localDate: DAY, trigger: "brief" })).toMatchObject({ run: true, kind: "brief" });
  });

  it("holds five runs a day, of any trigger, and a new local date starts over", () => {
    for (const trigger of ["open", "brief"] as const) {
      expect(runDue(ran(500, 4), { now: at(0), localDate: DAY, trigger })).toMatchObject({ run: true, started: { refreshesToday: 5 } });
      expect(runDue(ran(500, 5), { now: at(0), localDate: DAY, trigger })).toEqual({ run: false, reason: "capped" });
    }
    const next = runDue(ran(500, 5, { spentTodayUsd: 0.19 }), { now: at(0), localDate: "2026-10-17", trigger: "open" });
    expect(next).toMatchObject({ run: true, kind: "daily", started: { day: "2026-10-17", refreshesToday: 1, spentTodayUsd: 0 } });
  });

  it("starts nothing once the day's money is spent or within one step of the cap, even a brief edit", () => {
    for (const trigger of ["open", "brief"] as const) {
      expect(runDue(ran(500, 1, { spentTodayUsd: 0.2 }), { now: at(0), localDate: DAY, trigger })).toEqual({ run: false, reason: "spent" });
    }
    expect(runDue(ran(500, 1, { spentTodayUsd: SPEND_CAP_USD - STEP_MARGIN_USD + 0.001 }), { now: at(0), localDate: DAY, trigger: "open" })).toMatchObject({
      reason: "spent",
    });
    expect(runDue(ran(500, 1, { spentTodayUsd: SPEND_CAP_USD - STEP_MARGIN_USD }), { now: at(0), localDate: DAY, trigger: "open" })).toMatchObject({
      run: true,
    });
  });

  it("starts with no memory of an unreadable last start", () => {
    expect(runDue(ran(0, 1, { lastStartedAt: "garbage" }), { now: at(0), localDate: DAY, trigger: "open" })).toMatchObject({ run: true });
  });
});

describe("FeedBudget", () => {
  it("counts steps, searches, reads and posts against the limits", () => {
    const budget = new FeedBudget(UPDATE_LIMITS);
    for (let n = 0; n < UPDATE_LIMITS.searches; n += 1) {
      expect(budget.canSearch()).toBe(true);
      budget.search(SEARCH_FEE);
    }
    expect(budget.canSearch()).toBe(false);
    for (let n = 0; n < UPDATE_LIMITS.reads; n += 1) {
      budget.read();
    }
    expect(budget.canRead()).toBe(false);
    for (let n = 0; n < UPDATE_LIMITS.posts; n += 1) {
      budget.post();
    }
    expect(budget.canPost()).toBe(false);
    for (let n = 0; n < UPDATE_LIMITS.steps; n += 1) {
      budget.step(0);
    }
    expect(budget.canStep()).toBe(false);
  });

  it("charges a search its fee and the model's reported cost, and never a negative one", () => {
    const budget = new FeedBudget(EDITION_LIMITS, 0.01);
    budget.search(SEARCH_FEE);
    budget.step(0.002);
    budget.charge(-1);
    expect(budget.state.spentUsd).toBeCloseTo(0.019, 6);
    expect(budget.state).toMatchObject({ searches: 1, steps: 1 });
  });

  it("allows a planner call and one more, each also a step, and the brief edit just one", () => {
    const budget = new FeedBudget(EDITION_LIMITS);
    expect(budget.canPlan()).toBe(true);
    budget.plan(0.001);
    expect(budget.canPlan()).toBe(true);
    budget.plan(0.001);
    expect(budget.canPlan()).toBe(false);
    expect(budget.state.steps).toBe(2);
    const brief = new FeedBudget(BRIEF_LIMITS);
    brief.plan(0.001);
    expect(brief.canPlan()).toBe(false);
  });

  it("reaches the cap when the day's spend plus one step passes it, counting runs before it, and then allows no step or search", () => {
    const budget = new FeedBudget(EDITION_LIMITS, 0.1);
    expect(budget.capReached()).toBe(false);
    budget.charge(0.09);
    expect(budget.capReached()).toBe(false);
    budget.charge(0.001);
    expect(budget.capReached()).toBe(true);
    expect(budget.canStep()).toBe(false);
    expect(budget.canSearch()).toBe(false);
    expect(budget.canPlan()).toBe(false);
  });

  it("keeps money spoken for but not yet counted out of the day's last steps and searches", () => {
    const budget = new FeedBudget(EDITION_LIMITS, 0.175);
    expect(budget.canStep()).toBe(true);
    expect(budget.canSearch()).toBe(true);
    expect(budget.canStep(PLANNER_RESERVE_USD)).toBe(false);
    expect(budget.canSearch(2 * SEARCH_RESERVE_USD)).toBe(false);
    expect(budget.canSearch(SEARCH_RESERVE_USD)).toBe(true);
    expect(budget.capReached(PLANNER_RESERVE_USD)).toBe(true);
    expect(new FeedBudget(EDITION_LIMITS, 0.05).canStep(PLANNER_RESERVE_USD)).toBe(true);
  });

  it("counts a picture's transcode and its fee before the call, up to 30 a day counting those already made today", () => {
    expect([PICTURE_FEE_USD, PICTURES_A_DAY_MAX, PICTURE_FETCHES_A_POST_MAX, PICTURE_FETCHES_A_RUN_MAX]).toEqual([0.0005, 30, 4, 24]);
    const budget = new FeedBudget(EDITION_LIMITS, 0.02, undefined, 27);
    for (let n = 0; n < 3; n += 1) {
      expect(budget.canPicture()).toBe(true);
      budget.picture();
    }
    expect(budget.canPicture()).toBe(false);
    expect(budget.state).toMatchObject({ pictures: 30 });
    expect(budget.state.spentUsd).toBeCloseTo(0.02 + 3 * PICTURE_FEE_USD, 6);
  });

  it("holds a pick's pictures to money, not to a count: every transform and thumbnail paid for, up to 10 cents a person's day", () => {
    expect(PICK_LIMITS.pictureDayUsd).toBe(0.1);
    // the edition's 30 stored pictures do not stop a pick, and a pick's own count is not the cap
    expect(new FeedBudget(PICK_LIMITS, 0, undefined, 30, 0.05).canPicture()).toBe(true);
    expect(new FeedBudget(PICK_LIMITS, 0, undefined, 500, 0.05).canPicture()).toBe(true);
    expect(new FeedBudget(EDITION_LIMITS, 0, undefined, 30).canPicture()).toBe(false);
    // the day's money: what the person's earlier picks paid is carried in, and the last half-cent that fits is allowed
    const before = new FeedBudget(PICK_LIMITS, 0, undefined, 0, 0.5).carryPictureUsd(0.0995);
    expect(before.canPicture()).toBe(true);
    before.picture();
    expect(before.canPicture()).toBe(false);
    expect(before.canThumbnail()).toBe(false);
    expect(new FeedBudget(PICK_LIMITS, 0, undefined, 0, 0.5).carryPictureUsd(0.1).canPicture()).toBe(false);
  });

  it("counts a thumbnail's fee and a refused picture's transform alike, 200 fees to the 10 cents", () => {
    const budget = new FeedBudget(PICK_LIMITS, 0, undefined, 0, 1);
    let fees = 0;
    while (budget.canPicture()) {
      // a picture fetched, transformed and then refused costs its transform; a kept one costs that and its thumbnail
      budget.picture();
      fees += 1;
      if (budget.canThumbnail() && fees % 2 === 0) {
        budget.thumbnail();
        fees += 1;
      }
    }
    expect(fees).toBe(200);
    expect(budget.pictureUsd).toBeCloseTo(0.1, 9);
    expect(budget.state.spentUsd).toBeCloseTo(0.1, 9);
  });

  it("leaves a run with no cap in picture money to the day's count of 30", () => {
    const budget = new FeedBudget(EDITION_LIMITS, 0, undefined, 29);
    expect(budget.canThumbnail()).toBe(true);
    budget.thumbnail();
    expect(budget.canPicture()).toBe(true);
    budget.picture();
    expect(budget.canPicture()).toBe(false);
  });

  it("takes a cost that is no number as the run's cap: an unmeasured call is not a free one", () => {
    const budget = new FeedBudget(PICK_LIMITS, 0, undefined, 0, 0.05);
    budget.charge(Number.NaN);
    expect(budget.state.spentUsd).toBe(0.05);
    expect(budget.capReached()).toBe(true);
    const negative = new FeedBudget(PICK_LIMITS, 0, undefined, 0, 0.05);
    negative.charge(-1);
    negative.charge(Number.POSITIVE_INFINITY);
    expect(negative.state.spentUsd).toBe(0.05);
  });

  it("allows no picture once the day's money is spent, and no more than 24 fetches in a run", () => {
    const spent = new FeedBudget(EDITION_LIMITS, SPEND_CAP_USD - STEP_MARGIN_USD + 0.0001);
    expect(spent.canPicture()).toBe(false);
    expect(spent.canFetch()).toBe(false);
    const budget = new FeedBudget(EDITION_LIMITS);
    for (let n = 0; n < PICTURE_FETCHES_A_RUN_MAX; n += 1) {
      expect(budget.canFetch()).toBe(true);
      budget.fetched();
    }
    expect(budget.canFetch()).toBe(false);
  });

  it("resumes from kept state, leaving it alone", () => {
    const first = new FeedBudget(EDITION_LIMITS);
    first.search(SEARCH_FEE);
    const resumed = new FeedBudget(EDITION_LIMITS, 0, first.state);
    resumed.search(SEARCH_FEE);
    expect(first.state.searches).toBe(1);
    expect(resumed.state.searches).toBe(2);
  });
});

describe("pickDue", () => {
  const open = (state: RunState, extra: { missedDay?: string; keptAt?: string; answeredAt?: string; pickUsd?: number } = {}) =>
    pickDue(state, { now: at(0), localDate: DAY, trigger: "open", ...extra });

  it("takes an open an hour after the last update that kept a post, not once a local day: the gap of the spec", () => {
    expect(EDITION_GAP_MINUTES).toBe(60);
    // a pick earlier today kept posts 61 minutes ago: the open is taken again today
    expect(open(ran(61), { keptAt: at(-61) })).toMatchObject({ run: true, limits: PICK_LIMITS });
    // 59 minutes after it the open is held, and says when the same ask would be taken
    expect(open(ran(59), { keptAt: at(-59) })).toEqual({ run: false, reason: "fresh", nextAt: Date.parse(at(1)) });
    // an update that kept nothing holds nothing back but the floor
    expect(open(ran(10))).toMatchObject({ run: true });
    expect(open(ran(300), { keptAt: at(-300) })).toMatchObject({ run: true });
  });

  it("holds an open an hour from a choice the model answered even when it kept nothing, and the later of that and the last post kept", () => {
    expect(open(ran(30), { answeredAt: at(-30) })).toEqual({ run: false, reason: "fresh", nextAt: Date.parse(at(30)) });
    expect(open(ran(61), { answeredAt: at(-61) })).toMatchObject({ run: true });
    expect(open(ran(70), { keptAt: at(-70), answeredAt: at(-20) })).toEqual({ run: false, reason: "fresh", nextAt: Date.parse(at(40)) });
  });

  it("is held for the rest of the local day once the day's misses are used up, and due again on the next", () => {
    expect(open(ran(300), { missedDay: DAY })).toEqual({ run: false, reason: "fresh" });
    expect(open(ran(300), { missedDay: "2026-10-27" })).toMatchObject({ run: true, limits: PICK_LIMITS });
  });

  it("is held back, whatever it kept, by the floor of five minutes between two starts, and says when the floor ends", () => {
    expect(OPEN_FLOOR_MINUTES).toBe(5);
    expect(open(ran(6))).toMatchObject({ run: true });
    expect(open(ran(4))).toEqual({ run: false, reason: "fresh", nextAt: Date.parse(at(1)) });
    expect(open(ran(4), { keptAt: at(-120) })).toMatchObject({ run: false, reason: "fresh" });
  });

  it("is refused as spent once the opens' picks of the last day have used their money, and a saved brief or a pull is not held by it", () => {
    expect(OPEN_PICKS_DAY_CAP_USD).toBe(0.1);
    // exactly the room is enough; less than it is spent
    expect(open(ran(120), { pickUsd: OPEN_PICKS_DAY_CAP_USD - OPEN_PICK_ROOM_MIN_USD })).toMatchObject({ run: true });
    expect(open(ran(120), { pickUsd: OPEN_PICKS_DAY_CAP_USD - OPEN_PICK_ROOM_MIN_USD + 0.001 })).toEqual({ run: false, reason: "spent" });
    expect(pickDue(ran(120), { now: at(0), localDate: DAY, trigger: "brief", pickUsd: OPEN_PICKS_DAY_CAP_USD })).toMatchObject({ run: true });
    expect(pickDue(ran(120), { now: at(0), localDate: DAY, trigger: "pull", pickUsd: OPEN_PICKS_DAY_CAP_USD })).toMatchObject({ run: true });
  });

  it("takes the opens' money as used when the figure is no number, and says how much room is left", () => {
    expect(pickMoneyHeld(Number.NaN)).toBe(true);
    expect(pickMoneyHeld(Number.POSITIVE_INFINITY)).toBe(true);
    expect(pickMoneyHeld(OPEN_PICKS_DAY_CAP_USD - OPEN_PICK_ROOM_MIN_USD)).toBe(false);
    expect(pickMoneyHeld(OPEN_PICKS_DAY_CAP_USD - OPEN_PICK_ROOM_MIN_USD + 0.001)).toBe(true);
    expect(open(ran(120), { pickUsd: Number.NaN })).toEqual({ run: false, reason: "spent" });
  });

  it("asks a saved brief at once, even on a day that already has its choice", () => {
    expect(pickDue(ran(1), { now: at(0), localDate: DAY, trigger: "brief", missedDay: DAY, keptAt: at(-1) })).toMatchObject({ run: true, manual: false });
  });

  it("draws on neither the day's five runs nor its 20 cents, and leaves both as they were", () => {
    const spentAndCapped = ran(60, RUNS_A_DAY_MAX, { spentTodayUsd: SPEND_CAP_USD });
    expect(open(spentAndCapped)).toMatchObject({
      run: true,
      started: { refreshesToday: RUNS_A_DAY_MAX, spentTodayUsd: SPEND_CAP_USD, lastStartedAt: at(0) },
      manual: false,
    });
    expect(runDue(spentAndCapped, { now: at(0), localDate: DAY, trigger: "open" })).toEqual({ run: false, reason: "spent" });
  });

  it("makes no model call, search or page read, and is the day's first run only for a feed that never ran", () => {
    expect(PICK_LIMITS).toMatchObject({ posts: 5, plannerCalls: 0, searches: 0, reads: 0, steps: 0 });
    expect(open(fresh)).toMatchObject({ run: true, kind: "daily", started: { refreshesToday: 0 } });
    expect(open(ran(60))).toMatchObject({ run: true, kind: "refresh" });
  });

  it("answers a pull by the pull's gap and its few an hour, whatever the day's money", () => {
    const pull = (state: RunState, pulls: number[] = []) => pickDue(state, { now: at(0), localDate: DAY, trigger: "pull", pulls });
    const ago = (seconds: number) => Date.parse(at(0)) - seconds * 1000;
    expect(pull({ ...ran(0), lastStartedAt: new Date(ago(PULL_GAP_SECONDS - 1)).toISOString() })).toMatchObject({ run: false, reason: "too_soon" });
    expect(pull({ ...ran(0, 1, { spentTodayUsd: SPEND_CAP_USD }), lastStartedAt: new Date(ago(PULL_GAP_SECONDS)).toISOString() })).toMatchObject({
      run: true,
      manual: true,
    });
    expect(
      pull(
        ran(60),
        Array.from({ length: PULLS_AN_HOUR_MAX }, (_, each) => ago(60 + each)),
      ),
    ).toEqual({ run: false, reason: "capped" });
    expect(
      pull(
        ran(60),
        Array.from({ length: PULLS_A_DAY_MAX }, (_, each) => ago(3600 * 2 + each)),
      ),
    ).toEqual({ run: false, reason: "capped" });
  });
});

describe("the lean policy (the lab's)", () => {
  it("holds the standard policy to the numbers above and the lean one well under them", () => {
    expect(STANDARD_POLICY).toMatchObject({
      spendCapUsd: SPEND_CAP_USD,
      dayRunsMax: RUNS_A_DAY_MAX,
      editionGapMinutes: EDITION_GAP_MINUTES,
      daily: EDITION_LIMITS,
    });
    expect(LEAN_POLICY.spendCapUsd).toBeLessThanOrEqual(SPEND_CAP_USD / 2);
    expect(LEAN_POLICY.dayRunsMax).toBeLessThan(RUNS_A_DAY_MAX);
    expect(LEAN_POLICY.daily.searches).toBeLessThan(EDITION_LIMITS.searches);
    expect(LEAN_POLICY.refresh.searches).toBeLessThan(UPDATE_LIMITS.searches);
  });

  it("starts fewer runs a day and spends less of it", () => {
    const ask = { now: at(0), localDate: DAY, trigger: "learned" as const };
    expect(runDue(ran(500, LEAN_POLICY.dayRunsMax), { ...ask, policy: LEAN_POLICY })).toEqual({ run: false, reason: "capped" });
    expect(runDue(ran(500, LEAN_POLICY.dayRunsMax), ask)).toMatchObject({ run: true });
    expect(runDue(ran(500, 1, { spentTodayUsd: 0.075 }), { ...ask, policy: LEAN_POLICY })).toEqual({ run: false, reason: "spent" });
    expect(runDue(ran(500, 1, { spentTodayUsd: 0.075 }), ask)).toMatchObject({ run: true });
  });

  it("holds a saved brief to the lean day as well", () => {
    const ask = { now: at(0), localDate: DAY, trigger: "brief" as const };
    expect(runDue(ran(500, LEAN_POLICY.dayRunsMax), { ...ask, policy: LEAN_POLICY })).toEqual({ run: false, reason: "capped" });
    expect(runDue(ran(500, LEAN_POLICY.dayRunsMax), ask)).toMatchObject({ run: true, kind: "brief" });
  });

  it("gives its runs fewer searches, and holds an open for three hours after a post was kept", () => {
    expect(runDue(fresh, { now: at(0), localDate: DAY, trigger: "open", policy: LEAN_POLICY })).toMatchObject({ run: true, limits: LEAN_POLICY.daily });
    expect(runDue(ran(500), { now: at(0), localDate: DAY, trigger: "learned", policy: LEAN_POLICY })).toMatchObject({ run: true, limits: LEAN_POLICY.refresh });
    const keptTwoHoursAgo = { now: at(0), localDate: DAY, trigger: "open" as const, keptAt: at(-120) };
    expect(runDue(ran(120), keptTwoHoursAgo)).toMatchObject({ run: true });
    expect(runDue(ran(120), { ...keptTwoHoursAgo, policy: LEAN_POLICY })).toMatchObject({ run: false, reason: "fresh" });
  });

  it("holds the opens' picks and the pulls to smaller ceilings", () => {
    expect(pickMoneyHeld(0.03, LEAN_POLICY)).toBe(true);
    expect(pickMoneyHeld(0.03)).toBe(false);
    const ago = (seconds: number) => Date.parse(at(0)) - seconds * 1000;
    const pulls = Array.from({ length: LEAN_POLICY.dayPullsMax }, (_, each) => ago(3600 * (1 + each * 2) + 30));
    expect(runDue(fresh, { now: at(0), localDate: DAY, trigger: "pull", pulls, policy: LEAN_POLICY })).toEqual({ run: false, reason: "capped" });
    expect(runDue(fresh, { now: at(0), localDate: DAY, trigger: "pull", pulls })).toMatchObject({ run: true });
  });
});
