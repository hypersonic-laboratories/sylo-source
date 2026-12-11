import type { LegendListRef } from "@legendapp/list/react-native";
import { beforeEach, describe, expect, it } from "vitest";
import { aimAt, forgetPlaces, notePlace, placeError, placeOf, startAt, startFrom } from "./retain-place";

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `r${i}` }));
/** A list whose rows are `size` tall each, scrolled to `scroll`, `view` tall, showing rows `start` to `end`. */
const list = (n: number, { scroll, size = 100, view = 800 }: { scroll: number; size?: number; view?: number }) => {
  const start = Math.floor(scroll / size);
  return {
    scroll,
    scrollLength: view,
    contentLength: n * size,
    start,
    end: Math.min(n - 1, Math.floor((scroll + view) / size)),
    positionAtIndex: (i: number) => i * size,
    sizeAtIndex: () => size,
    data: rows(n),
  };
};

beforeEach(forgetPlaces);

describe("where a chat was left", () => {
  it("is the first row in view, how far under the top it began, and the first row that begins in view", () => {
    // r12 begins 30 above the top (cut), r13 begins 70 under it
    expect(placeOf(list(50, { scroll: 1230 }), rows(50), 0)).toEqual({ id: "r12", offset: -30, last: "r49", begins: { id: "r13", offset: 70 } });
    // a row at the top begins in view, and is both
    expect(placeOf(list(50, { scroll: 1200 }), rows(50), 0)).toEqual({ id: "r12", offset: 0, last: "r49", begins: { id: "r12", offset: 0 } });
    // a position is a float and a scroll event lags the draw: a row a hair above the top still begins in view
    expect(placeOf(list(50, { scroll: 1200.6 }), rows(50), 0)?.begins?.id).toBe("r12");
  });

  it("stands against the row after a tall one the top cuts, whatever the tall one's height (the guess of a row not drawn is not a place)", () => {
    // r12 is 1,600 tall and the list stands 1,365 into it: the reader saw r12's tail and r13 under it. Coming back, the list guesses r12 at 120 and, were r12 what it stood
    // against, would put r12's top 1,365 above the top of the list, which in its guess is r13 and further down. r13's top stands where it was.
    const tall = { ...list(50, { scroll: 2565 }), start: 12, positionAtIndex: (i: number) => (i <= 12 ? i * 100 : i * 100 + 1500) };
    expect(placeOf(tall, rows(50), 0)).toEqual({ id: "r12", offset: -1365, last: "r49", begins: { id: "r13", offset: 235 } });
  });

  it("is read from the rows' positions: a row whose size is not known (NaN) changes nothing", () => {
    const unknown = { ...list(50, { scroll: 1230 }), sizeAtIndex: () => Number.NaN };
    expect(placeOf(unknown, rows(50), 0)?.begins).toEqual({ id: "r13", offset: 70 });
  });

  it("is nothing to keep at the end, and the room kept under the end does not count", () => {
    expect(placeOf(list(50, { scroll: 4200 }), rows(50), 0)).toBeNull();
    expect(placeOf(list(50, { scroll: 3900 }), rows(50), 300)).toBeNull();
  });

  it("counts the room the list keeps over its first row, as scrollToIndex does", () => {
    // r12 stands 96 under the top of the list (126 of room over the rows, 30 cut): it begins in view
    expect(placeOf(list(50, { scroll: 1230 }), rows(50), 0, 126)).toEqual({ id: "r12", offset: 96, last: "r49", begins: { id: "r12", offset: 96 } });
    expect(placeOf(list(50, { scroll: 1330 }), rows(50), 0, 126)).toEqual({ id: "r13", offset: 96, last: "r49", begins: { id: "r13", offset: 96 } });
  });

  it("stands against the row the top cuts only when no row begins in view (the last row fills it)", () => {
    const last = { ...list(14, { scroll: 1330, view: 700 }), contentLength: 5000 };
    expect(placeOf(last, rows(14), 0)).toEqual({ id: "r13", offset: -30, last: "r13", begins: { id: "r13", offset: -30 } });
  });

  it("is unknown before the list has rows or a size", () => {
    expect(placeOf(list(0, { scroll: 0 }), [], 0)).toBeUndefined();
    expect(placeOf(list(50, { scroll: 100, view: 0 }), rows(50), 0)).toBeUndefined();
  });
});

describe("coming back to a chat", () => {
  const live = (n: number) => list(n, { scroll: 1230 }) as unknown as ReturnType<LegendListRef["getState"]>;
  const ref = (n: number) => ({ getState: () => live(n) }) as unknown as LegendListRef;

  it("starts the list at the row it was left on, with no dot when nothing came meanwhile", () => {
    notePlace("side-1", ref(50), rows(50), 0, false);
    expect(startAt("side-1", rows(50))).toEqual({ id: "r12", index: 12, offset: -30, fresh: false, begins: { id: "r13", offset: 70 } });
  });

  it("says newer rows came when the chat has more at its end than when it was left", () => {
    notePlace(null, ref(50), rows(50), 0, false);
    expect(startAt(null, rows(51))).toEqual({ id: "r12", index: 12, offset: -30, fresh: true, begins: { id: "r13", offset: 70 } });
  });

  it("says nothing new came when the row that was last is no longer held (the chat's rows read another way)", () => {
    notePlace(null, ref(50), rows(50), 0, false);
    const others = [...rows(40), { id: "x1" }, { id: "x2" }];
    expect(startAt(null, others)).toEqual({ id: "r12", index: 12, offset: -30, fresh: false, begins: { id: "r13", offset: 70 } });
  });

  it("aims at the row that began in view, and at the row it opens at for a place kept before it was read so or whose row is gone", () => {
    const start = startFrom({ id: "r12", offset: -30, last: "r49", begins: { id: "r13", offset: 70 } }, rows(50));
    expect(start && aimAt(start)).toEqual({ id: "r13", offset: 70 });
    expect(startFrom({ id: "r12", offset: -30, last: "r49" }, rows(50))?.begins).toBeUndefined();
    const old = startFrom({ id: "r12", offset: -30, last: "r49" }, rows(50));
    expect(old && aimAt(old)).toEqual({ id: "r12", offset: -30 });
    const gone = startFrom({ id: "r12", offset: -30, last: "r49", begins: { id: "x", offset: 70 } }, rows(50));
    expect(gone && aimAt(gone)).toEqual({ id: "r12", offset: -30 });
  });

  it("keeps each chat's place apart", () => {
    notePlace(null, ref(50), rows(50), 0, false);
    expect(startAt("side-1", rows(50))).toBeUndefined();
  });

  it("starts at the end for a chat left at its end, a window, or a row no longer held", () => {
    notePlace(null, { getState: () => list(50, { scroll: 4200 }) } as unknown as LegendListRef, rows(50), 0, false);
    expect(startAt(null, rows(50))).toBeUndefined();
    notePlace("side-1", ref(50), rows(50), 0, true);
    expect(startAt("side-1", rows(50))).toBeUndefined();
    notePlace("side-2", ref(50), rows(50), 0, false);
    expect(startAt("side-2", rows(5))).toBeUndefined();
  });
});

describe("where the row a chat came back to stands, against where it was left", () => {
  /** A list of rows with the heights its rows are laid out at now (guesses for the ones not drawn), scrolled to `scroll`. */
  const laid = (sizes: readonly number[], scroll: number) => {
    const starts: number[] = [];
    let at = 0;
    for (const size of sizes) {
      starts.push(at);
      at += size;
    }
    return { scroll, scrollLength: 800, positionAtIndex: (i: number) => starts[i] ?? 0, data: sizes.map((_, i) => ({ id: `r${i}` })) };
  };
  const left = { id: "r5", offset: 120 };

  it("is none when the row stands where it was left", () => {
    // row 5 at 5 x 100 = 500, the list's room above its rows 130: 500 + 130 - scroll = 120 at scroll 510
    expect(placeError(laid(Array(20).fill(100), 510), left, 130)).toBe(0);
  });

  it("is how far the row moved when the rows above it were measured at other heights than they were guessed at", () => {
    // the five rows above were guessed at 100 and measured at 70: the row now stands 150 higher, and the list is to go up the thread (negative) by that much
    expect(placeError(laid([70, 70, 70, 70, 70, ...Array(15).fill(100)], 510), left, 130)).toBe(-150);
  });

  it("is how far the row moved when the room above the rows changed after the list had opened (the header measured)", () => {
    // the list opened with room for a header guessed at 106 + 16 pt and the header measured 138 + 16: the rows stand 32 lower than they were left
    expect(placeError(laid(Array(20).fill(100), 510), left, 122)).toBe(-8);
    expect(placeError(laid(Array(20).fill(100), 510), left, 154)).toBe(24);
  });

  it("follows the row by its id when rows have come above it", () => {
    const view = { ...laid(Array(22).fill(100), 510), data: [{ id: "n1" }, { id: "n2" }, ...Array.from({ length: 20 }, (_, i) => ({ id: `r${i}` }))] };
    // r5 is now the row at index 7: 700 + 130 - 510 - 120
    expect(placeError(view, left, 130)).toBe(200);
  });

  it("is unknown when the list no longer holds the row, or has no size yet", () => {
    expect(placeError(laid(Array(3).fill(100), 0), left, 130)).toBeUndefined();
    expect(placeError({ ...laid(Array(20).fill(100), 510), scrollLength: 0 }, left, 130)).toBeUndefined();
  });
});

describe("a chat's place across a restart", () => {
  it("is saved as the first row in view with its neighbours, and read back by a fresh run", async () => {
    const { bindPlaceStore } = await import("./retain-place");
    const saved = new Map<string, unknown>();
    bindPlaceStore({ load: (k) => saved.get(k) as never, save: (k, p) => void (p === null ? saved.delete(k) : saved.set(k, p)) });
    notePlace(null, { getState: () => list(50, { scroll: 1230 }) } as unknown as LegendListRef, rows(50), 0, false);
    expect(saved.get("main")).toMatchObject({ id: "r12", near: ["r11", "r13", "r10", "r14", "r9", "r15"] });
    // a fresh run: nothing in memory, the store has it
    const place = saved.get("main") as never;
    forgetPlaces();
    bindPlaceStore({ load: () => place, save: () => {} });
    expect(startAt(null, rows(50))).toMatchObject({ id: "r12", index: 12, offset: -30 });
    // at the end it keeps none
    bindPlaceStore({ load: (k) => saved.get(k) as never, save: (k, p) => void (p === null ? saved.delete(k) : saved.set(k, p)) });
    notePlace(null, { getState: () => list(50, { scroll: 4200 }) } as unknown as LegendListRef, rows(50), 0, false);
    expect(saved.has("main")).toBe(false);
  });
  it("lands on the nearest held row when the message itself is no longer held, at its top", () => {
    const place = { id: "gone", offset: -30, last: "r49", near: ["x1", "r7", "r8"] };
    expect(startFrom(place, rows(20))).toMatchObject({ id: "r7", index: 7, offset: 0, fresh: false });
    expect(startFrom({ ...place, near: ["x1"] }, rows(20))).toBeUndefined();
  });
});
