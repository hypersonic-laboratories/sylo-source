// The hero (./hero.ts): one or two short sentences in your Sylo's words, made of the day's facts. The first always says whether anything
// needs you; the second, the most useful thing after it.
import { describe, expect, it } from "vitest";

import { buildDay, NO_EDITS } from "./day";
import { factsOfDay, type HeroFacts, heroLines } from "./hero";
import { liveDay } from "./live-day";

const NINE = new Date(2026, 9, 15, 9, 41).getTime();
const NONE: HeroFacts = { needs: 0, answering: false, working: 0, next: null, done: 0 };

describe("the hero's lines", () => {
  it("says what needs you first, then what it is on", () => {
    expect(heroLines({ ...NONE, needs: 1, working: 2 }, NINE)).toEqual({ lead: "One thing needs you.", rest: "I’m working on two things." });
    expect(heroLines({ ...NONE, needs: 3, working: 1 }, NINE)).toEqual({ lead: "Three things need you.", rest: "I’m working on one thing." });
    expect(heroLines({ ...NONE, needs: 12 }, NINE)).toEqual({ lead: "12 things need you.", rest: null });
  });

  it("says the turn in the conversation apart from the background", () => {
    expect(heroLines({ ...NONE, answering: true }, NINE).rest).toBe("I’m answering you now.");
    expect(heroLines({ ...NONE, answering: true, working: 1 }, NINE).rest).toBe("I’m answering you, and working on one more thing.");
    expect(heroLines({ ...NONE, answering: true, working: 2 }, NINE).rest).toBe("I’m answering you, and working on two more things.");
  });

  it("says what's next today when nothing is running, with noon by name", () => {
    const noon = new Date(2026, 9, 15, 12, 0).getTime();
    expect(heroLines({ ...NONE, next: { title: "Inbox sweep", at: noon } }, NINE)).toEqual({
      lead: "Nothing needs you.",
      rest: "Next up: Inbox sweep at noon.",
    });
  });

  it("says what it has done when nothing is ahead", () => {
    expect(heroLines({ ...NONE, done: 1 }, NINE).rest).toBe("I’ve done one thing today.");
    expect(heroLines({ ...NONE, done: 4 }, NINE).rest).toBe("I’ve done four things today.");
  });

  it("says a quiet day is quiet, by the part of the day", () => {
    expect(heroLines(NONE, NINE)).toEqual({ lead: "Nothing needs you.", rest: "A quiet morning so far." });
    expect(heroLines(NONE, new Date(2026, 9, 15, 14, 0).getTime()).rest).toBe("A quiet afternoon so far.");
    expect(heroLines(NONE, new Date(2026, 9, 15, 21, 0).getTime()).rest).toBe("A quiet evening.");
    expect(heroLines(NONE, new Date(2026, 9, 15, 2, 0).getTime()).rest).toBe("A quiet evening.");
  });
});

describe("the facts, off a built day", () => {
  it("counts a live day's turn as the turn, never also as background work", () => {
    const day = liveDay({
      now: NINE,
      running: [{ runId: "r1", title: "Dinner", thread: null, chat: "Main chat" }],
      ended: [{ runId: "r0", title: "Flights", thread: null, chat: "Main chat", ending: "done", endedAt: NINE - 3_600_000 }],
      turn: { label: "Thinking", thread: null },
      routines: [{ id: "b", title: "Evening brief", when: "Every day at 6:00 PM", next: new Date(2026, 9, 15, 18).getTime(), state: "active" }],
      routinesHeld: false,
      replies: [],
      stickers: [],
    });
    expect(factsOfDay(day, 0, true)).toEqual({
      needs: 0,
      answering: true,
      working: 1,
      next: { title: "Evening brief", at: new Date(2026, 9, 15, 18).getTime() },
      done: 1,
    });
  });

  it("reads the sample day's next check in the future tense", () => {
    const at = new Date(2026, 9, 15, 16, 30).getTime();
    const lesson = { id: "cello", kind: "event" as const, title: "Maya’s cello lesson", at, from: "calendar" as const };
    // no things: only what is on the calendar
    const day = { ...buildDay([], NINE, true, NO_EDITS), later: [{ kind: "agenda" as const, id: lesson.id, at, item: lesson }] };
    expect(factsOfDay(day, 0).next).toEqual({ title: lesson.title, at });
  });
});
