// Dreaming's pure half: which facts are shown, and which proposals code accepts, without a model.
import { describe, expect, it } from "vitest";
import { appFactWords, DREAM_MAX_NEW, type DreamContext, dreamable, nearBar, proposalId, readProposals, recentFacts } from "./dreaming.ts";
import type { Note, NoteSubject } from "./store.ts";

const DANA: NoteSubject = { name: "Dana Reyes", kind: "person" };
const LUMEN: NoteSubject = { name: "Lumen", kind: "org" };
const DAY = 24 * 60 * 60_000;

function note(id: number, text: string, about?: readonly NoteSubject[], over: Partial<Note> = {}): Note {
  return { id, at: 1_000, by: "sylo", text, version: 1, ...(about === undefined ? {} : { about }), ...over };
}

function context(notes: readonly Note[], over: Partial<DreamContext> = {}): DreamContext {
  return {
    shown: new Map(notes.map((each) => [each.id, each])),
    allNotes: notes,
    pageTitles: new Set(),
    person: "Mira",
    proposed: new Set(),
    leftOut: () => false,
    ...over,
  };
}

describe("which facts dreaming may see", () => {
  it("leaves out archived, marked and secret facts", () => {
    expect(dreamable(note(1, "Mira walks on Sundays."))).toBe(true);
    expect(dreamable(note(2, "Old.", undefined, { faded: true }))).toBe(false);
    expect(dreamable(note(3, "Hidden.", undefined, { sensitive: true }))).toBe(false);
    expect(dreamable(note(4, "Mira takes 20 mg of her medication."))).toBe(false);
  });

  it("shows the newest dreamable facts inside three weeks", () => {
    const now = 100 * DAY;
    const notes = [
      note(1, "Old fact.", undefined, { at: now - 40 * DAY }),
      note(2, "Recent one.", undefined, { at: now - DAY }),
      note(3, "Seen again.", undefined, { at: 1, lastSeen: now - 2 * DAY }),
    ];
    expect(recentFacts(notes, now).map((each) => each.id)).toEqual([3, 2]);
  });
});

describe("proposals", () => {
  const facts = [
    note(1, "Dana Reyes joined the team in March.", [DANA]),
    note(2, "Dana Reyes runs the Friday review.", [DANA]),
    note(3, "Mira meets Priya for coffee every Tuesday.", undefined),
    note(4, "Mira met Priya at the climbing gym.", undefined),
    note(5, "Mira has been meaning to book the dentist.", undefined),
    note(6, "Mira said she would book the dentist next week.", undefined),
    note(7, "Mira still has not booked the dentist.", undefined),
    note(8, "Lumen ships the new probe in May.", [LUMEN]),
  ];

  it("accepts a page for a named person two facts are about, with the card's words built from the name", () => {
    const answer = JSON.stringify({ proposals: [{ kind: "page", name: "Priya", subject_kind: "person", refs: ["n3", "n4"] }] });
    const [proposal] = readProposals(answer, context(facts));
    expect(proposal).toMatchObject({ kind: "page", title: "A page for Priya", refs: [3, 4], subject: { name: "Priya", kind: "person" } });
    expect(proposal?.id).toBe(proposalId("page", "priya"));
  });

  it("makes no card for a name the notes hold in another spelling, which keeping it would open as a second subject", () => {
    const silo: NoteSubject = { name: "Silo", kind: "project" };
    const held = [
      note(1, "Mira is building Silo, an operating system.", [silo]),
      note(2, "Silo runs its apps in iframes.", [silo]),
      note(3, "Mira wants Sylo to work quietly in the background.", undefined),
      note(4, "Sylo is free and works with API keys.", undefined),
    ];
    const answer = JSON.stringify({ proposals: [{ kind: "page", name: "Sylo", subject_kind: "project", refs: ["n3", "n4"] }] });
    expect(readProposals(answer, context(held))).toEqual([]);
    expect(readProposals(answer, context(held.filter((each) => each.id > 2)))).toHaveLength(1);
  });

  it("refuses a page below the bar, for a subject that has one, for the person, or on facts it was not shown", () => {
    const below = JSON.stringify({ proposals: [{ kind: "page", name: "Gym", subject_kind: "work", refs: ["n3", "n4"] }] });
    const faint = facts.map((each) => (each.id === 3 || each.id === 4 ? { ...each, importance: 0.1 } : each));
    expect(readProposals(below, context(faint))).toEqual([]);
    const has = JSON.stringify({ proposals: [{ kind: "page", name: "Priya", subject_kind: "person", refs: ["n3", "n4"] }] });
    expect(readProposals(has, context(facts))).toHaveLength(1);
    expect(readProposals(has, context(facts, { pageTitles: new Set(["priya"]) }))).toEqual([]);
    const self = JSON.stringify({ proposals: [{ kind: "page", name: "Mira", subject_kind: "person", refs: ["n3", "n4"] }] });
    expect(readProposals(self, context(facts))).toEqual([]);
    const unseen = JSON.stringify({ proposals: [{ kind: "page", name: "Priya", subject_kind: "person", refs: ["n3", "n99"] }] });
    expect(readProposals(unseen, context(facts))).toEqual([]);
  });

  it("does not propose what was proposed before, kept or dropped", () => {
    const answer = JSON.stringify({ proposals: [{ kind: "page", name: "Priya", subject_kind: "person", refs: ["n3", "n4"] }] });
    const [first] = readProposals(answer, context(facts));
    expect(first).toBeDefined();
    expect(readProposals(answer, context(facts, { proposed: new Set([first?.id ?? ""]) }))).toEqual([]);
  });

  it("accepts a pattern on three facts in one short line and refuses a long, thin or secret one", () => {
    const line = "You keep meaning to book the dentist.";
    const good = JSON.stringify({ proposals: [{ kind: "habit", text: line, refs: ["n5", "n6", "n7"] }] });
    expect(readProposals(good, context(facts))[0]).toMatchObject({ kind: "habit", title: line, text: line, refs: [5, 6, 7] });
    const thin = JSON.stringify({ proposals: [{ kind: "habit", text: line, refs: ["n5", "n6"] }] });
    expect(readProposals(thin, context(facts))).toEqual([]);
    const secret = JSON.stringify({ proposals: [{ kind: "habit", text: "You take 20 mg of medication daily.", refs: ["n5", "n6", "n7"] }] });
    expect(readProposals(secret, context(facts))).toEqual([]);
    const long = JSON.stringify({ proposals: [{ kind: "habit", text: "x".repeat(400), refs: ["n5", "n6", "n7"] }] });
    expect(readProposals(long, context(facts))[0]?.title.length).toBeLessThanOrEqual(140);
  });

  it("links two subjects the facts name, only when each fact already names one of them", () => {
    const linked = [...facts, note(9, "Dana Reyes works at Lumen.", [DANA]), note(10, "Dana Reyes leads Lumen's sales.", [DANA])];
    const answer = JSON.stringify({ proposals: [{ kind: "link", from: "Dana Reyes", to: "Lumen", refs: ["n9", "n10"] }] });
    expect(readProposals(answer, context(linked))[0]).toMatchObject({ kind: "link", title: "Link Dana Reyes and Lumen", refs: [9, 10], subject: LUMEN });
    const unknown = JSON.stringify({ proposals: [{ kind: "link", from: "Dana Reyes", to: "Nowhere", refs: ["n9", "n10"] }] });
    expect(readProposals(unknown, context(linked))).toEqual([]);
  });

  it("makes at most a night's share and skips what a topic left out", () => {
    const many = JSON.stringify({
      proposals: Array.from({ length: 6 }, (_, at) => ({ kind: "habit", text: `You do thing ${at} often.`, refs: ["n5", "n6", `n${7}`] })),
    });
    expect(readProposals(many, context(facts))).toHaveLength(DREAM_MAX_NEW);
    expect(readProposals(many, context(facts, { leftOut: (each) => each.id === 5 }))).toEqual([]);
  });

  it("knows a subject near the bar of its kind", () => {
    expect(nearBar("person", [], [note(1, "a")])).toBe(true);
    expect(nearBar("work", [], [note(1, "a")])).toBe(false);
    expect(nearBar("org", [], [note(1, "a")])).toBe(true);
  });
});

describe("a fact an app proposes, whatever invisible characters it carries", () => {
  it("loses the bidi, zero-width and tag characters a person never sees but a model reads, and keeps the words", () => {
    expect(
      appFactWords(["Lives in ", "\u202E", "nodnol", "\u202C", " ", "\u200B", "now", "\u{E0041}", "\uFE01", "\u{E0101}", "\u3164", "\u115F"].join("")),
    ).toBe("Lives in nodnol now");
  });
});
