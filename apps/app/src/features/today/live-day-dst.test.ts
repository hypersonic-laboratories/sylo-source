// A signed-in build's day (./live-day.ts) across a change of the clocks, in the person's own zone: today ends at the next midnight, and each
// day of Coming up starts at its own midnight, on a day of 25 hours or of 23, so no routine moves into the wrong day and no heading names the
// wrong weekday.
import { afterAll, describe, expect, it } from "vitest";

// Toronto, the owner's zone: its clocks go back an hour on 1 November 2026 and forward on 14 March 2027. Each test file runs in a process of
// its own, so the zone is set here before any date is made, and put back after.
const zone = process.env.TZ;
process.env.TZ = "America/Toronto";
afterAll(() => {
  process.env.TZ = zone;
});

const { liveComingUp, liveDay } = await import("./live-day");
type LiveFacts = Parameters<typeof liveDay>[0];

const quiet = (now: number): LiveFacts => ({ now, running: [], ended: [], turn: null, routines: [], routinesHeld: false, replies: [], stickers: [] });
const routine = (id: string, next: number) => ({ id, title: id, when: "Every day", next, state: "active" as const });

describe("today, on a day the clocks change", () => {
  it("keeps a routine at 11:30 PM on the day the clocks go back (25 hours) on today", () => {
    const now = new Date(2026, 10, 1, 9, 0).getTime();
    const late = new Date(2026, 10, 1, 23, 30).getTime();
    const day = liveDay({ ...quiet(now), routines: [routine("late", late)] });
    expect(day.later.map((row) => row.at)).toEqual([late]);
  });

  it("leaves tomorrow's 12:30 AM off today on the day the clocks go forward (23 hours)", () => {
    const now = new Date(2027, 2, 14, 9, 0).getTime();
    const tomorrow = new Date(2027, 2, 15, 0, 30).getTime();
    expect(liveDay({ ...quiet(now), routines: [routine("early", tomorrow)] }).later).toEqual([]);
  });
});

describe("Coming up, across a change of the clocks", () => {
  it("starts each day at its own midnight, so Sunday's late routine stays on Sunday and Monday is headed Monday", () => {
    const now = new Date(2026, 9, 27, 9, 0).getTime();
    const sunday = new Date(2026, 10, 1, 23, 30).getTime();
    const monday = new Date(2026, 10, 2, 8, 0).getTime();
    const ahead = liveComingUp({ ...quiet(now), routines: [routine("sunday", sunday), routine("monday", monday)] });
    expect(ahead.map((day) => [day.day, day.items.map((item) => item.id)])).toEqual([
      [new Date(2026, 10, 1).getTime(), ["routine-sunday"]],
      [new Date(2026, 10, 2).getTime(), ["routine-monday"]],
    ]);
  });

  it("heads the last day at its own midnight when the clocks went forward that week", () => {
    const now = new Date(2027, 2, 10, 9, 0).getTime();
    const last = new Date(2027, 2, 16, 23, 30).getTime();
    const ahead = liveComingUp({ ...quiet(now), routines: [routine("last", last)] });
    expect(ahead.map((day) => [day.day, day.items.map((item) => item.id)])).toEqual([[new Date(2027, 2, 16).getTime(), ["routine-last"]]]);
  });
});
