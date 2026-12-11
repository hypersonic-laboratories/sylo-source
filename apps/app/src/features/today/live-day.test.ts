// A signed-in build's day (./live-day.ts): only what this device has heard of your Sylo is on it, each at its time, in its tense. Every
// case here is a fact a person would read on Today: a run that ended this morning, a note kept, a routine at 6 PM, nothing from a calendar.
import { describe, expect, it } from "vitest";

import { type LiveFacts, liveComingUp, liveDay, needsOf, notedWords } from "./live-day";

/** Thursday, October 15, 2026, 9:41 AM, on this machine's clock (the day is the device's own). */
const NOW = new Date(2026, 9, 15, 9, 41).getTime();
const at = (h: number, m = 0, dayOffset = 0) => new Date(2026, 9, 15 + dayOffset, h, m).getTime();

const QUIET: LiveFacts = { now: NOW, running: [], ended: [], turn: null, routines: [], routinesHeld: false, replies: [], stickers: [] };

describe("a quiet day", () => {
  it("has nothing on it, and never a calendar's events or all-day items", () => {
    expect(liveDay(QUIET)).toEqual({ earlier: [], now: [], later: [], allDay: [] });
    expect(liveComingUp(QUIET)).toEqual([]);
  });
});

describe("earlier today", () => {
  it("lists the runs that ended since midnight, each with how, and leaves yesterday's off", () => {
    const day = liveDay({
      ...QUIET,
      ended: [
        { runId: "r1", title: "Find flights to Lisbon", thread: null, chat: "Main chat", ending: "done", endedAt: at(8, 4) },
        { runId: "r2", title: "Compare headphone prices", thread: "s1", chat: "Shopping", ending: "stopped", endedAt: at(9, 2) },
        { runId: "r3", title: "Book a table", thread: null, chat: "Main chat", ending: "failed", endedAt: at(7, 30) },
        { runId: "r4", title: "Read the news", thread: null, chat: "Main chat", ending: "unseen", endedAt: at(6, 0) },
        { runId: "old", title: "Yesterday’s errand", thread: null, chat: "Main chat", ending: "done", endedAt: at(22, 0, -1) },
      ],
    });
    expect(day.earlier.map((r) => (r.kind === "moment" ? [r.title, r.sub, r.mark] : null))).toEqual([
      ["Read the news", "Ended", "ended"],
      ["Book a table", "Didn’t finish", "failed"],
      ["Find flights to Lisbon", undefined, "done"],
      ["Compare headphone prices", "Stopped · Shopping", "stopped"],
    ]);
    expect(day.earlier[2]).toMatchObject({ open: { to: "thing", id: "r1" } });
  });

  it("says once what a reply did to your notes, and leaves out what was taken back", () => {
    const day = liveDay({
      ...QUIET,
      replies: [
        {
          id: "m1",
          at: at(8, 30),
          thread: null,
          notes: [
            { what: "added", standing: "made", about: "Maya" },
            { what: "added", standing: "made" },
            { what: "changed", standing: "made" },
            { what: "added", standing: "removed" },
          ],
          pages: [],
        },
        { id: "m2", at: at(9, 0), thread: null, notes: [{ what: "added", standing: "undone" }], pages: [] },
      ],
    });
    expect(day.earlier).toEqual([
      { kind: "moment", id: "noted-m1", at: at(8, 30), mark: "note", title: "Kept two facts and changed one", sub: "About Maya", open: { to: "mepedia" } },
    ]);
  });

  it("lists the pages your Sylo wrote, each opening its page, and a removed one not at all", () => {
    const day = liveDay({
      ...QUIET,
      replies: [
        {
          id: "m1",
          at: at(9, 10),
          thread: null,
          notes: [],
          pages: [
            { change: "made", standing: "made", title: "Lisbon", address: "place/lisbon" },
            { change: "written", standing: "made", address: "person/you" },
            { change: "made", standing: "removed", title: "Gone" },
          ],
        },
      ],
    });
    expect(day.earlier.map((r) => (r.kind === "moment" ? [r.title, r.open] : null))).toEqual([
      ["Wrote Lisbon’s page", { to: "page", title: "Lisbon", address: "place/lisbon" }],
      ["Changed your page", { to: "page", title: undefined, address: "person/you" }],
    ]);
  });

  it("lists the stickers earned today by name", () => {
    const day = liveDay({
      ...QUIET,
      stickers: [
        { id: "hello-connected", at: at(9, 1), name: "Plugged in" },
        { id: "old", at: at(12, 0, -2), name: "Old" },
      ],
    });
    expect(day.earlier).toEqual([
      {
        kind: "moment",
        id: "sticker-hello-connected",
        at: at(9, 1),
        mark: "sticker",
        title: "Earned “Plugged in”",
        sub: "A new sticker",
        open: { to: "sylo", section: "stickers", sticker: "hello-connected" },
      },
    ]);
  });
});

describe("now", () => {
  it("is the conversation's turn first, then every run still going, by its own label", () => {
    const day = liveDay({
      ...QUIET,
      turn: { label: "Searching the web", thread: null },
      running: [
        { runId: "r1", title: "Dinner for four", thread: null, chat: "Main chat", label: "Reading reviews of Casa Lume" },
        { runId: "r2", title: "Passport renewal", thread: "s1", chat: "Maya" },
      ],
    });
    expect(day.now.map((r) => (r.kind === "moment" ? [r.title, r.sub, r.at] : null))).toEqual([
      ["Searching the web", "In Chat", NOW],
      ["Reading reviews of Casa Lume", "Dinner for four", NOW],
      ["Passport renewal", "Maya", NOW],
    ]);
  });
});

describe("later today", () => {
  const routines: LiveFacts["routines"] = [
    { id: "brief", title: "Evening brief", when: "Every day at 6:00 PM", next: at(18), state: "active" },
    { id: "noon", title: "Inbox sweep", when: "Every weekday at noon", next: at(12), state: "active" },
    { id: "paused", title: "Paused one", when: "Every day at 3:00 PM", next: at(15), state: "paused" },
    { id: "leaving", title: "Leaving", when: "Every day at 4:00 PM", next: at(16), state: "active", isRemoving: true },
    { id: "tomorrow", when: "Every morning at 7:00 AM", next: at(7, 0, 1), state: "active" },
    { id: "past", title: "Past", when: "Every day at 9:00 AM", next: at(9), state: "active" },
  ];

  it("is each running routine's next time still today, in time order", () => {
    const day = liveDay({ ...QUIET, routines });
    expect(day.later.map((r) => (r.kind === "moment" ? [r.title, r.sub, r.at] : null))).toEqual([
      ["Inbox sweep", "Every weekday at noon", at(12)],
      ["Evening brief", "Every day at 6:00 PM", at(18)],
    ]);
  });

  it("opens a routine's own page from its moment", () => {
    const day = liveDay({ ...QUIET, routines });
    expect(day.later.map((r) => (r.kind === "moment" ? r.open : null))).toEqual([
      { to: "routine", id: "noon" },
      { to: "routine", id: "brief" },
    ]);
  });

  it("is empty while background work is held", () => {
    expect(liveDay({ ...QUIET, routines, routinesHeld: true }).later).toEqual([]);
    expect(liveComingUp({ ...QUIET, routines, routinesHeld: true })).toEqual([]);
  });

  it("leaves the days after today to Coming up, a routine without a title named plainly", () => {
    expect(liveComingUp({ ...QUIET, routines })).toEqual([
      {
        day: at(0, 0, 1),
        items: [
          {
            id: "routine-tomorrow",
            kind: "routine",
            title: "A routine",
            at: at(7, 0, 1),
            from: "sylo",
            note: "Every morning at 7:00 AM",
            routineId: "tomorrow",
          },
        ],
      },
    ]);
  });
});

describe("what a reply did to your notes, in words", () => {
  it("says each change once, counts as words", () => {
    expect(notedWords({ added: 1, changed: 0, forgot: 0 })).toBe("Kept a fact");
    expect(notedWords({ added: 3, changed: 0, forgot: 0 })).toBe("Kept three facts");
    expect(notedWords({ added: 0, changed: 1, forgot: 0 })).toBe("Changed a fact");
    expect(notedWords({ added: 0, changed: 0, forgot: 2 })).toBe("Forgot two facts");
    expect(notedWords({ added: 1, changed: 2, forgot: 1 })).toBe("Kept a fact, changed two and forgot one");
    expect(notedWords({ added: 0, changed: 0, forgot: 0 })).toBeNull();
  });
});

describe("needs you", () => {
  it("is the cards first, then the waiting runs no card stands for", () => {
    const asks = [{ key: "approval", runId: "r1" }, { key: "confirm" }];
    const runs = [{ id: "r1" }, { id: "r2" }];
    expect(needsOf(asks, runs)).toEqual([{ key: "approval", runId: "r1" }, { key: "confirm" }, { id: "r2" }]);
  });
});
