import { describe, expect, it } from "vitest";
import { nextRead, READ_AHEAD_ROWS, READ_AHEAD_SCREENS, reachedOpening, readAheadRows } from "./scroll-history";

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `r${i}` }));
const LIVE = {
  windowed: false,
  before: false,
  after: false,
  exhausted: new Set<string>(),
  opened: new Set<string>(),
  bare: false,
  reading: false,
  connection: 1,
};
const WINDOW = { ...LIVE, windowed: true, before: true, after: true };

describe("when the chat reads further", () => {
  it("reads earlier as one of the first rows comes into view", () => {
    expect(nextRead(rows(80), ["r3", "r4"], LIVE, null)).toEqual({ kind: "earlier" });
    expect(nextRead(rows(80), [`r${READ_AHEAD_ROWS - 1}`], LIVE, null)).toEqual({ kind: "earlier" });
  });

  it("waits while the first rows are further than the read-ahead", () => {
    expect(nextRead(rows(80), [`r${READ_AHEAD_ROWS}`, "r30"], LIVE, null)).toBeNull();
  });

  it("reads when the first rows are within two screens, counted in the rows a screen shows now", () => {
    const screen = Array.from({ length: 10 }, (_, i) => `r${i + 12}`);
    // ten rows on screen, the first of them the 13th of the chat: 12 rows above, inside two screens (20 rows)
    expect(readAheadRows(screen.length)).toBe(READ_AHEAD_SCREENS * 10);
    expect(nextRead(rows(200), screen, LIVE, null)).toEqual({ kind: "earlier" });
    // the 22nd row first: 21 rows above, past two screens
    expect(
      nextRead(
        rows(200),
        screen.map((_, i) => `r${i + 21}`),
        LIVE,
        null,
      ),
    ).toBeNull();
  });

  it("never reads fewer rows ahead than READ_AHEAD_ROWS, however few rows a screen shows (one tall picture)", () => {
    expect(readAheadRows(1)).toBe(READ_AHEAD_ROWS);
    expect(nextRead(rows(200), [`r${READ_AHEAD_ROWS - 1}`], LIVE, null)).toEqual({ kind: "earlier" });
    expect(nextRead(rows(200), [`r${READ_AHEAD_ROWS}`], LIVE, null)).toBeNull();
  });

  it("chains: the next page is asked as soon as the previous one has entered, while the reader is still within two screens", () => {
    const screen = ["r5", "r6", "r7", "r8", "r9", "r10"];
    // before the page: the reader is 5 rows from the top
    expect(nextRead(rows(100), screen, LIVE, null)).toEqual({ kind: "earlier" });
    // the page is on its way
    expect(nextRead(rows(100), screen, { ...LIVE, reading: true }, null)).toBeNull();
    // the page entered above (30 rows), the reader's rows are the same ones, now 35 rows from the top: far enough, nothing more to ask yet
    const grown = [...Array.from({ length: 30 }, (_, i) => ({ id: `p${i}` })), ...rows(100)];
    expect(nextRead(grown, screen, LIVE, null)).toBeNull();
    // the reader flicked on and is again within two screens of the top of what is loaded: the next page is asked at once
    expect(nextRead(grown, ["p3", "p4", "p5", "p6", "p7", "p8"], LIVE, null)).toEqual({ kind: "earlier" });
  });

  it("reads on at a window's last rows by the same distance", () => {
    const screen = Array.from({ length: 6 }, (_, i) => `r${i + 20}`);
    // 6 rows on screen: 12 rows ahead; the last row is the 40th: 14 rows below the reader's last, past it
    expect(nextRead(rows(40), screen, WINDOW, null)).toBeNull();
    expect(nextRead(rows(34), screen, WINDOW, null)).toEqual({ kind: "newer" });
  });

  it("names the side chat it reads for", () => {
    expect(nextRead(rows(80), ["r0"], LIVE, "side-1")).toEqual({ kind: "earlier", thread: "side-1" });
  });

  it("reads nothing before the rows are measured, while a page is on its way, or at the start of the chat", () => {
    expect(nextRead(rows(80), null, LIVE, null)).toBeNull();
    expect(nextRead(rows(80), ["r0"], { ...LIVE, reading: true }, null)).toBeNull();
    expect(nextRead(rows(80), ["r0"], { ...LIVE, exhausted: new Set([""]) }, null)).toBeNull();
    expect(nextRead(rows(80), ["r0"], { ...LIVE, exhausted: new Set([""]) }, "side-1")).toEqual({ kind: "earlier", thread: "side-1" });
  });

  it("reads the newest page of a chat that shows no row at all, with nothing on screen to wait for", () => {
    expect(nextRead(rows(0), null, LIVE, "side-1")).toEqual({ kind: "latest", thread: "side-1" });
    expect(nextRead(rows(0), [], LIVE, "side-1")).toEqual({ kind: "latest", thread: "side-1" });
  });

  it("reads the main chat's newest page too: a day in side chats can leave it out of the sync", () => {
    expect(nextRead(rows(0), null, LIVE, null)).toEqual({ kind: "latest" });
  });

  it("reads nothing for an empty chat while a page is on its way or once its newest page was read on this connection", () => {
    expect(nextRead(rows(0), null, { ...LIVE, reading: true }, "side-1")).toBeNull();
    expect(nextRead(rows(0), null, { ...LIVE, opened: new Set(["side-1"]) }, "side-1")).toBeNull();
    expect(nextRead(rows(0), null, { ...LIVE, opened: new Set([""]) }, null)).toBeNull();
    // another chat's read is not this one's
    expect(nextRead(rows(0), null, { ...LIVE, opened: new Set(["side-2"]) }, "side-1")).toEqual({ kind: "latest", thread: "side-1" });
    // a read of the earlier page of a chat is not the read of its newest
    expect(nextRead(rows(0), null, { ...LIVE, exhausted: new Set(["side-1"]) }, "side-1")).toEqual({ kind: "latest", thread: "side-1" });
  });

  it("in a window reads on at its last rows, and further back only while messages are kept before it", () => {
    expect(nextRead(rows(40), ["r39"], WINDOW, null)).toEqual({ kind: "newer" });
    expect(nextRead(rows(40), ["r39"], { ...WINDOW, after: false }, null)).toBeNull();
    expect(nextRead(rows(40), ["r0"], { ...WINDOW, before: false }, null)).toBeNull();
    expect(nextRead(rows(40), ["r0"], WINDOW, null)).toEqual({ kind: "earlier" });
  });

  it("a window's newer rows wait until the person has touched the list, and earlier ones do not", () => {
    expect(nextRead(rows(40), ["r39"], WINDOW, null, false)).toBeNull();
    expect(nextRead(rows(40), ["r39"], WINDOW, null, true)).toEqual({ kind: "newer" });
    expect(nextRead(rows(40), ["r0"], WINDOW, null, false)).toEqual({ kind: "earlier" });
  });

  it("the live chat never reads newer", () => {
    expect(nextRead(rows(40), ["r39"], { ...LIVE, after: true }, null)).toBeNull();
  });
});

describe("whether a chat has reached where it opens", () => {
  it("not while the list is still on its way to its end, its first rows in view", () => {
    expect(reachedOpening(rows(80), ["r0", "r1"], false)).toBe(false);
    expect(reachedOpening(rows(80), null, false)).toBe(false);
    expect(reachedOpening([], [], false)).toBe(false);
  });

  it("once its last row has been in view", () => {
    expect(reachedOpening(rows(80), ["r78", "r79"], false)).toBe(true);
  });

  it("at once when it opened somewhere else on purpose", () => {
    expect(reachedOpening(rows(80), ["r0"], true)).toBe(true);
  });
});

describe("a chat that draws rows but holds no message of its own", () => {
  const cards = [{ id: "started:run-1" }, { id: "receipt:rem-1" }];
  const BARE = { ...LIVE, bare: true };
  it("reads its newest page, the main chat and a side chat alike, whatever the cards in view", () => {
    expect(nextRead(cards, ["started:run-1"], BARE, null)).toEqual({ kind: "latest" });
    expect(nextRead(cards, null, BARE, "side-1")).toEqual({ kind: "latest", thread: "side-1" });
  });
  it("not while a page is on its way, once read on this connection, or in a window", () => {
    expect(nextRead(cards, ["started:run-1"], { ...BARE, reading: true }, null)).toBeNull();
    expect(nextRead(cards, ["started:run-1"], { ...BARE, opened: new Set([""]) }, null)).toBeNull();
    expect(nextRead(cards, ["started:run-1"], { ...BARE, windowed: true }, null)).toBeNull();
  });
  it("a chat that holds its messages pages earlier as before", () => {
    expect(nextRead(rows(80), ["r0"], LIVE, null)).toEqual({ kind: "earlier" });
  });
});
