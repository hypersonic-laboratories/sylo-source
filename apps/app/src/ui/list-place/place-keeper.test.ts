import { describe, expect, it } from "vitest";
import { createPlaceKeeper, intoAfter, type ReadingPlace, SETTLE_MS } from "./place-keeper";

const ROW: ReadingPlace = { kind: "row", key: "b", into: 40, before: "a", after: "c" };
const END: ReadingPlace = { kind: "end" };

describe("the place keeper", () => {
  it("records the place of a list at rest, and a missing place changes nothing", () => {
    const keeper = createPlaceKeeper();
    expect(keeper.rest()).toBeNull();
    keeper.sample(ROW, 0);
    keeper.sample(null, 10);
    expect(keeper.rest()).toEqual(ROW);
  });

  it("holds the rest place from the first change, and nothing is held before it", () => {
    const keeper = createPlaceKeeper();
    keeper.sample(ROW, 0);
    expect(keeper.pass(5)).toBeNull();
    expect(keeper.change("epoch", 10)).toEqual({ opened: true, place: ROW });
    expect(keeper.isOpen()).toBe(true);
    expect(keeper.pass(11)).toEqual(ROW);
  });

  it("does not record while a session is open: a second change keeps the first one's place (overlapping changes are one session)", () => {
    const keeper = createPlaceKeeper();
    keeper.sample(ROW, 0);
    keeper.change("epoch", 10);
    keeper.sample({ kind: "row", key: "z", into: 999 }, 20);
    expect(keeper.change("viewport", 30)).toEqual({ opened: false, place: ROW });
    expect(keeper.pass(31)).toEqual(ROW);
    expect(keeper.rest()).toEqual(ROW);
  });

  it("opens a session with nothing to hold when no place is known yet, so nothing is recorded while the layout moves", () => {
    const keeper = createPlaceKeeper();
    expect(keeper.change("rows", 0)).toEqual({ opened: true, place: null });
    keeper.sample(ROW, 5);
    expect(keeper.rest()).toBeNull();
    expect(keeper.pass(6)).toBeNull();
  });

  it("a session that opens with no rest place holds the place the list reads now, when it can say; the rest place comes first", () => {
    const now = (): ReadingPlace | null => ({ kind: "row", key: "z", into: 7 });
    const none = (): ReadingPlace | null => null;
    const a = createPlaceKeeper();
    expect(a.change("epoch", 0, now)).toEqual({ opened: true, place: { kind: "row", key: "z", into: 7 } });
    expect(a.pass(1)).toEqual({ kind: "row", key: "z", into: 7 });
    const b = createPlaceKeeper();
    expect(b.change("epoch", 0, none)).toEqual({ opened: true, place: null });
    const c = createPlaceKeeper();
    c.sample(ROW, 0);
    expect(c.change("epoch", 1, now)).toEqual({ opened: true, place: ROW });
    const e = createPlaceKeeper();
    e.change("epoch", 0, none);
    expect(e.change("rows", 5, now)).toEqual({ opened: false, place: null });
  });

  it("settles after SETTLE_MS of quiet, once, and a change at SETTLE_MS - 1 extends it", () => {
    const keeper = createPlaceKeeper();
    keeper.sample(ROW, 0);
    keeper.change("epoch", 100);
    expect(keeper.tick(100 + SETTLE_MS - 1)).toBe(false);
    keeper.change("rows", 100 + SETTLE_MS - 1);
    expect(keeper.tick(100 + SETTLE_MS)).toBe(false);
    expect(keeper.tick(100 + 2 * SETTLE_MS - 2)).toBe(false);
    expect(keeper.tick(100 + 2 * SETTLE_MS - 1)).toBe(true);
    expect(keeper.tick(100 + 3 * SETTLE_MS)).toBe(false);
    expect(keeper.isOpen()).toBe(false);
    expect(keeper.pass(100 + 3 * SETTLE_MS)).toBeNull();
  });

  it("takes the settle time as an option", () => {
    const keeper = createPlaceKeeper({ settleMs: 50 });
    keeper.change("rows", 0);
    expect(keeper.tick(49)).toBe(false);
    expect(keeper.tick(50)).toBe(true);
  });

  it("a gesture or a scroll request ends the session and forgets the rest place until the next sample", () => {
    for (const end of ["gesture", "scrollRequest"] as const) {
      const keeper = createPlaceKeeper();
      keeper.sample(ROW, 0);
      keeper.change("epoch", 10);
      keeper[end]();
      expect(keeper.isOpen()).toBe(false);
      expect(keeper.pass(11)).toBeNull();
      expect(keeper.rest()).toBeNull();
      keeper.sample(END, 20);
      expect(keeper.rest()).toEqual(END);
    }
  });

  it("holds an end place as the end, through a change of the data (a list whose owner leaves the end to it)", () => {
    const keeper = createPlaceKeeper();
    keeper.sample(END, 0);
    keeper.change("data", 5);
    expect(keeper.resolve(keeper.pass(6) as ReadingPlace, () => false)).toEqual(END);
  });

  describe("a list whose owner follows its end itself (keepEnd false: a chat)", () => {
    const chat = () => createPlaceKeeper({ keepEnd: () => false });

    it("never keeps the end: a list sampled at its end has no rest place and forgets the one before it, and an end read at a change is not held", () => {
      const keeper = chat();
      keeper.sample(ROW, 0);
      keeper.sample(END, 5);
      expect(keeper.rest()).toBeNull();
      // the reader scrolled away and the list never told (it swallowed the event): what a read says is the end, and nothing is held rather than the end
      expect(keeper.change("viewport", 10, () => END)).toEqual({ opened: true, place: null });
      expect(keeper.pass(11)).toBeNull();
    });

    it("holds the row a read gives at the change, never the end sampled before it (the list swallowed the reader's scroll and the keeper never heard of it)", () => {
      const keeper = chat();
      keeper.sample(END, 0);
      expect(keeper.change("viewport", 10, () => ROW)).toEqual({ opened: true, place: ROW });
    });

    it("keeps a row as any list does", () => {
      const keeper = chat();
      keeper.sample(ROW, 0);
      expect(keeper.change("epoch", 10)).toEqual({ opened: true, place: ROW });
    });
  });

  describe("a list scrolled by anything that is not a drag and not the hold's own write (a wheel notch, a key, the scroll bar, TalkBack)", () => {
    const chat = () => createPlaceKeeper({ keepEnd: () => false });

    it("forgets the place recorded before it, so a change right after the scroll holds the row the reader is on, not the one the list was at", () => {
      const keeper = createPlaceKeeper();
      keeper.sample(ROW, 0);
      keeper.moved();
      expect(keeper.rest()).toBeNull();
      const now = (): ReadingPlace | null => ({ kind: "row", key: "z", into: 7 });
      expect(keeper.change("viewport", 10, now)).toEqual({ opened: true, place: { kind: "row", key: "z", into: 7 } });
    });

    it("a notch up from the end is where the reader is, whatever was recorded while the list was at its end", () => {
      const keeper = chat();
      keeper.sample(END, 0);
      keeper.moved();
      expect(keeper.change("viewport", 10, () => ROW)).toEqual({ opened: true, place: ROW });
    });

    it("ends a session that is open: the hold lets go, and a later change does not put the place back", () => {
      const keeper = createPlaceKeeper();
      keeper.sample(ROW, 0);
      keeper.change("epoch", 10);
      keeper.moved();
      expect(keeper.isOpen()).toBe(false);
      expect(keeper.pass(11)).toBeNull();
      expect(keeper.rest()).toBeNull();
    });
  });

  it("resolves a row that is gone to the neighbour it had, above first, then below, at its top", () => {
    const keeper = createPlaceKeeper();
    expect(keeper.resolve(ROW, (key) => key === "b")).toEqual(ROW);
    expect(keeper.resolve(ROW, (key) => key === "a" || key === "c")).toEqual({ kind: "row", key: "a", into: 0 });
    expect(keeper.resolve(ROW, (key) => key === "c")).toEqual({ kind: "row", key: "c", into: 0 });
    expect(keeper.resolve(ROW, () => false)).toEqual(ROW);
  });
});

describe("the line of a row, through a change of its height (intoAfter)", () => {
  it("is the same share of the row: a row twice as tall holds twice the px, a row half as tall half", () => {
    expect(intoAfter(559, 590, 1250)).toBeCloseTo((559 * 1250) / 590, 6);
    expect(intoAfter(300, 600, 300)).toBe(150);
  });

  it("is the px it was when the row did not change, or when either height is not known yet", () => {
    expect(intoAfter(559, 590, 590)).toBe(559);
    expect(intoAfter(559, undefined, 1250)).toBe(559);
    expect(intoAfter(559, 590, undefined)).toBe(559);
    expect(intoAfter(559, 0, 1250)).toBe(559);
    expect(intoAfter(559, 590, 0)).toBe(559);
  });

  it("takes the tail of a tall row to the tail of it (the message below stays where it was in the reader's view)", () => {
    // 559 px into a reply 590 px tall leaves a tail of 31 px; at twice the height the tail is twice as long, not 691 px
    const into = intoAfter(559, 590, 1180);
    expect(1180 - into).toBeCloseTo(62, 6);
  });
});
