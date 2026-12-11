import { describe, expect, it } from "vitest";
import { holdWrote, scrollVerdict, TAKEN_SLOP, WRITTEN_KEPT } from "./scroll-verdict";

// PlaceScrollView's rule (Android's Today, Library, Feed, Ideas), as the view applies it: `held` is whether a place is held, `was` the offset before the event.
const view = { content: 5000, view: 800 };
const base = { held: true, written: [] as number[], ...view };

describe("a scroll event of a view with a held place", () => {
  it("is the person's when it moves the view and is no write of the hold's: the hold lets go (a wheel notch, a key, the scroll bar, TalkBack)", () => {
    const r = scrollVerdict({ ...base, y: 2000 - 256, was: 2000 });
    expect(r.verdict).toBe("taken");
    expect(r.written).toEqual([]);
    expect(scrollVerdict({ ...base, y: 2000 + 100, was: 2000 }).verdict).toBe("taken");
  });

  it("is the hold's own when it lands at an offset the hold wrote", () => {
    const r = scrollVerdict({ ...base, y: 2300, was: 2300, written: [2300] });
    expect(r.verdict).toBe("scroll");
    expect(r.written).toEqual([]);
  });

  it("is the hold's own for the first of two writes whose events had not arrived (S2: the view's last offset is already the second write's)", () => {
    // apply wrote 2300 and then 2310 before the first event; the view's `was` is 2310
    const first = scrollVerdict({ ...base, y: 2300, was: 2310, written: [2300, 2310] });
    expect(first.verdict).toBe("scroll");
    expect(first.written).toEqual([2310]);
    const second = scrollVerdict({ ...base, y: 2310, was: 2300, written: first.written });
    expect(second.verdict).toBe("scroll");
    expect(second.written).toEqual([]);
  });

  it("is not the person's when the view's own clamp lowers the offset (the content became shorter than the offset)", () => {
    // 5000 of content in a 800 view ends at 4200; the offset was 4600 before a text size shortened the content
    const r = scrollVerdict({ ...base, y: 4200, was: 4600 });
    expect(r.verdict).toBe("scroll");
  });

  it("a move toward the end is never a clamp, and a move of a point is rounding", () => {
    expect(scrollVerdict({ ...base, y: 4500, was: 4200 }).verdict).toBe("taken");
    expect(scrollVerdict({ ...base, y: 2000 + TAKEN_SLOP, was: 2000 }).verdict).toBe("scroll");
    expect(scrollVerdict({ ...base, y: 2000 + TAKEN_SLOP + 0.5, was: 2000 }).verdict).toBe("taken");
  });

  it("is a plain scroll when nothing is held, and forgets the writes", () => {
    const r = scrollVerdict({ ...base, held: false, y: 100, was: 2000, written: [2300] });
    expect(r.verdict).toBe("scroll");
    expect(r.written).toEqual([]);
  });

  it("keeps the writes a notch did not land on (the hold's write is still in flight)", () => {
    const r = scrollVerdict({ ...base, y: 1500, was: 2000, written: [2300] });
    expect(r.verdict).toBe("taken");
    expect(r.written).toEqual([]);
    const small = scrollVerdict({ ...base, y: 2000.5, was: 2000, written: [2300] });
    expect(small.verdict).toBe("scroll");
    expect(small.written).toEqual([2300]);
  });
});

describe("the writes of the hold that wait for their events", () => {
  it("records each, and the same offset once", () => {
    expect(holdWrote([], 2300)).toEqual([2300]);
    expect(holdWrote([2300], 2300.5)).toEqual([2300.5]);
    expect(holdWrote([2300], 2400)).toEqual([2300, 2400]);
  });
  it("keeps the last few", () => {
    let w: number[] = [];
    for (let i = 1; i <= 10; i++) w = holdWrote(w, i * 100);
    expect(w.length).toBe(WRITTEN_KEPT);
    expect(w.at(-1)).toBe(1000);
  });
});
