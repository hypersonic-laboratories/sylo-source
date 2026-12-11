// How a routine reads in Tasks' Routines section: when it runs next in a few words, the order of the rows, what Delete asks, and the page's address.
import { describe, expect, it } from "vitest";

import { defaultCaption, inOrder, type RoutineRow, routineHref, soonWords, stopQuestion } from "./model";

const NOW = new Date(2026, 9, 12, 9, 41).getTime();
const MIN = 60_000;
const HOUR = 60 * MIN;

describe("when a routine runs next", () => {
  it("counts minutes inside the hour, and hours through the half day", () => {
    expect(soonWords(NOW + 20 * 1000, NOW)).toBe("now");
    expect(soonWords(NOW + 25 * MIN, NOW)).toBe("in 25 min");
    expect(soonWords(NOW + 3 * HOUR, NOW)).toBe("in 3 h");
  });

  it("names the day with the time once it is further off than half a day", () => {
    expect(soonWords(new Date(2026, 9, 12, 22, 30).getTime(), NOW)).toMatch(/^today /);
    expect(soonWords(new Date(2026, 9, 13, 7, 30).getTime(), NOW)).toMatch(/^tomorrow .*7:30|^tomorrow .*07:30/);
    expect(soonWords(new Date(2026, 9, 16, 7, 30).getTime(), NOW)).not.toMatch(/^(today|tomorrow|in )/);
  });
});

describe("the rows", () => {
  const row = (id: string, at?: number): RoutineRow => ({ id, title: id, ...(at === undefined ? {} : { at }) }) as RoutineRow;

  it("come soonest first across the groups, those with no next time last, ties in the order they came", () => {
    const view = {
      groups: [{ rows: [row("late", NOW + 5 * HOUR), row("none")] }, { rows: [row("soon", NOW + HOUR), row("same", NOW + 5 * HOUR)] }],
    } as unknown as Parameters<typeof inOrder>[0];
    expect(inOrder(view).map((each) => each.id)).toEqual(["soon", "late", "same", "none"]);
  });

  it("say a routine comes with Sylo in plain words", () => {
    expect(defaultCaption()).toBe("Comes with Sylo");
  });
});

describe("deleting and the page's address", () => {
  it("asks about the routine by its name, and plainly when it has none", () => {
    expect(stopQuestion("Morning plan").title).toBe("Delete “Morning plan”?");
    expect(stopQuestion("A routine").title).toBe("Delete this routine?");
    expect(stopQuestion("x").line).not.toMatch(/—|agent|assistant|bot/i);
  });

  it("is one address for a routine, with the dev sample carried when there is one", () => {
    expect(routineHref("abc")).toBe("/routine/abc");
    expect(routineHref("a b", "paused")).toBe("/routine/a%20b?routines=paused");
  });
});
