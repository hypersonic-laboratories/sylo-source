import { describe, expect, it } from "vitest";

import { type Place, periodOf, placeAt, playFrame, stepped, toMode, toPick, toPlay } from "./transitions";

// Friday 30 Oct 2026, noon
const NOW = new Date(2026, 9, 30, 12).getTime();
const at = (y: number, m: number, d: number) => new Date(y, m, d).getTime();

describe("the tab's moves: the pill, the step, a pick and a play", () => {
  const start = placeAt({}, NOW);

  it("starts on this week, nothing picked or played", () => {
    expect(start).toEqual({ mode: "week", anchor: at(2026, 9, 26), picked: null, played: -1 });
    expect(periodOf(start, NOW).current).toBe(true);
  });
  it("can start n periods back, on a pill, with a bar picked or a frame played", () => {
    expect(placeAt({ mode: "month", back: 2, pick: 3, play: 4 }, NOW)).toEqual({ mode: "month", anchor: at(2026, 7, 1), picked: 3, played: 4 });
  });
  it("step goes back and forth by the calendar and lets go of the bar", () => {
    const picked: Place = { ...start, picked: 2 };
    const back = stepped(picked, -1, NOW);
    expect(back).toEqual({ mode: "week", anchor: at(2026, 9, 19), picked: null, played: -1 });
    expect(periodOf(back, NOW).last).toBe(true);
    expect(stepped(back, 1, NOW).anchor).toBe(start.anchor);
  });
  it("step is capped at the period that holds now (the strip's next is off there)", () => {
    expect(periodOf(stepped(start, 1, NOW), NOW).current).toBe(true);
    expect(periodOf({ ...start, anchor: start.anchor + 40 * 86_400_000 }, NOW).start).toBe(start.anchor);
  });
  it("a pill lands on the period that holds now, from any period, and lets go of the bar", () => {
    const last = stepped(start, -1, NOW);
    const month = toMode({ ...last, picked: 1, played: 3 }, "month", NOW);
    expect(month).toEqual({ mode: "month", anchor: at(2026, 9, 1), picked: null, played: -1 });
    expect(periodOf(month, NOW).current).toBe(true);
    expect(toMode(month, "year", NOW).anchor).toBe(at(2026, 0, 1));
    // Week to Day is Today, not the day the week began on
    const day = toMode(start, "day", NOW);
    expect(day.anchor).toBe(at(2026, 9, 30));
    expect(periodOf(day, NOW).title).toBe("Today");
    // Year (a past one) to Week is this week, not a week of last December
    const pastYear: Place = { mode: "year", anchor: at(2025, 0, 1), picked: null, played: -1 };
    const week = toMode(pastYear, "week", NOW);
    expect(periodOf(week, NOW).title).toBe("This week");
  });
  it("a pick lights a bar, the same bar again lets go, none lets go", () => {
    const one = toPick(start, 3);
    expect(one.picked).toBe(3);
    expect(toPick(one, 3).picked).toBeNull();
    expect(toPick(one, 5).picked).toBe(5);
    expect(toPick(one, null).picked).toBeNull();
  });
  it("a pick stops a play where it was", () => {
    expect(toPick({ ...start, played: 4 }, 2)).toMatchObject({ picked: 2, played: -1 });
  });
  it("a play lets go of the pick", () => {
    expect(toPlay({ ...start, picked: 4 }).picked).toBeNull();
  });
  it("a play fills the bars in turn and ends on none", () => {
    const last = 4;
    expect(playFrame(0, 1000, last)).toEqual({ played: 0, done: false });
    expect(playFrame(500, 1000, last)).toEqual({ played: 2, done: false });
    expect(playFrame(999, 1000, last)).toEqual({ played: 4, done: false });
    expect(playFrame(1000, 1000, last)).toEqual({ played: -1, done: true });
    expect(playFrame(5000, 1000, last)).toEqual({ played: -1, done: true });
    const seen = [0, 100, 250, 400, 600, 800, 999].map((t) => playFrame(t, 1000, last).played);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
  });
});
