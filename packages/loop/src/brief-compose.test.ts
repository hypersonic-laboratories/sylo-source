// Composing the brief from the notes: which facts the call is shown, how the request is made, how its answer is read, and what every line passes
// before it is written. Pure; the desk that makes the call is tested beside the object.

import { describe, expect, it } from "vitest";
import { briefSections } from "./brief.ts";
import {
  COMPOSE_MAX_NOTES,
  COMPOSE_NOTE_POINTS,
  COMPOSED_SECTIONS,
  checkCompose,
  composeBasis,
  composeFacts,
  composeInstruction,
  composeLines,
  composeRequest,
  composeTokens,
  eligibleNotes,
  grounded,
  readComposeAnswer,
  standingFacts,
} from "./brief-compose.ts";
import type { Note } from "./store.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2026-10-20T10:00:00Z");

function note(id: number, text: string, more: Partial<Note> & { unsaid?: true } = {}): Note {
  // Kept by the sweep from the person's own message, as the facts a brief line may rest on are, unless `unsaid`.
  const { unsaid, ...rest } = more;
  return { id, at: NOW - 10 * DAY, by: "sylo", text, version: 1, ...(unsaid === true ? {} : { said: true as const }), ...rest };
}

const facts = (notes: Note[], leaveOut: string[] = []) => composeFacts({ notes, now: NOW, leaveOut });

describe("the facts the call is shown", () => {
  it("are the person's own words, the most weighty first", () => {
    const shown = facts([
      note(1, "Likes ramen on Fridays", { importance: 0.3 }),
      note(2, "Sister Mara's birthday is 14 November", { importance: 0.8, about: [{ name: "Mara", kind: "person" }] }),
      note(3, "Lives in Porto", { importance: 0.7 }),
    ]);
    expect(shown.map((fact) => fact.id)).toEqual([2, 3, 1]);
    expect(shown[0]).toMatchObject({ about: ["Mara"], daysAgo: 10, importance: 80 });
  });

  it("leave out a sensitive fact, an archived one, and one another author wrote from the web or an import", () => {
    expect(
      facts([
        note(1, "Lives in Porto"),
        note(2, "Sees a therapist on Tuesdays", { sensitive: true }),
        note(3, "Used to live in Oslo", { faded: true }),
        note(4, "Drives a Volvo", { by: "import", unsaid: true }),
        note(5, "Page says the owner likes sailing", { unsaid: true }),
        note(6, "Writes in English", { by: "you", unsaid: true }),
      ]).map((fact) => fact.id),
    ).toEqual([6, 1]);
  });

  it("leave out what the floor calls sensitive whatever the mark says, or a topic they leave out", () => {
    expect(
      facts(
        [
          note(1, "Takes 20 mg of sertraline every morning"),
          note(2, "Is thinking about a new job at Acme", { about: [{ name: "Acme", kind: "org" }] }),
          note(5, "Likes sailing"),
        ],
        ["Acme"],
      ).map((fact) => fact.id),
    ).toEqual([5]);
  });

  it("leave out a fact whose days have passed, with or without a horizon, and a fact a newer one replaced", () => {
    expect(
      facts([
        note(1, "In Madrid for a conference", { until: "2026-10-12" }),
        note(2, "In Rome next week", { until: "2026-10-27" }),
        note(3, "In Oslo for a course", { horizon: "short", until: "2026-10-12" }),
        note(4, "Lives in Lisbon", { faded: true, replacedBy: 5, until: "2026-05-14" }),
      ]).map((fact) => fact.id),
    ).toEqual([2]);
  });

  it("hand recall a replaced fact only while the fact that replaced it is still kept", () => {
    const lisbon = note(4, "Lives in Lisbon", { faded: true, replacedBy: 5, until: "2026-05-14" });
    const porto = note(5, "Lives in Porto");
    const found = (notes: Note[]) => eligibleNotes({ notes, leaveOut: [] }, { replaced: true }).map(({ note: each }) => each.id);
    expect(found([lisbon, porto])).toEqual([4, 5]);
    // The replacement was forgotten or removed: what it replaced stays archived, and recall does not bring it back.
    expect(found([lisbon])).toEqual([]);
    expect(found([lisbon, note(6, "Likes tea")])).toEqual([6]);
  });

  it("keep a dated fact through its last day where the person is, though it is the next day in UTC", () => {
    const ends = [note(1, "In Rome until tonight", { until: "2026-10-21" })];
    expect(composeFacts({ notes: ends, now: Date.UTC(2026, 9, 22, 0, 57), leaveOut: [] })).toHaveLength(0);
    expect(composeFacts({ notes: ends, now: Date.UTC(2026, 9, 22, 0, 57), today: "2026-10-21", leaveOut: [] })).toHaveLength(1);
  });

  it("are at most COMPOSE_MAX_NOTES, each cut to COMPOSE_NOTE_POINTS code points", () => {
    const many = Array.from({ length: COMPOSE_MAX_NOTES + 10 }, (_, at) =>
      note(at + 1, `Fact number ${at} ${"word ".repeat(80)}`, { importance: 0.5 + at / 1000 }),
    );
    const shown = facts(many);
    expect(shown).toHaveLength(COMPOSE_MAX_NOTES);
    expect(Math.max(...shown.map((fact) => Array.from(fact.text).length))).toBeLessThanOrEqual(COMPOSE_NOTE_POINTS);
    expect(shown[0]?.id).toBe(COMPOSE_MAX_NOTES + 10);
  });
});

describe("the facts a line may still rest on", () => {
  it("are all the eligible ones, however low their weight, and none that was removed, marked sensitive or left out", () => {
    const many = Array.from({ length: COMPOSE_MAX_NOTES + 10 }, (_, at) => note(at + 1, `Fact number ${at}`));
    const standing = standingFacts({ notes: [...many.slice(0, -1), note(500, "Plays chess", { sensitive: true })], now: NOW, leaveOut: [] });
    expect(standing.has(1)).toBe(true);
    expect(standing.has(COMPOSE_MAX_NOTES + 9)).toBe(true);
    expect(standing.has(COMPOSE_MAX_NOTES + 10)).toBe(false);
    expect(standing.has(500)).toBe(false);
    expect(standing.get(1)).toBe(NOW - 10 * DAY);
    expect(standingFacts({ notes: [note(1, "Lives in Lisbon", { changed: NOW - DAY })], now: NOW, leaveOut: [] }).get(1)).toBe(NOW - DAY);
  });
});

describe("the basis", () => {
  it("is the same for the same facts said again, and moves with a new fact or a changed word", () => {
    const base = [note(1, "Lives in Porto"), note(2, "Likes sailing")];
    const before = composeBasis(facts(base), []);
    expect(composeBasis(facts([note(1, "Lives in Porto", { seen: 3, lastSeen: NOW, version: 4 }), base[1] as Note]), [])).toBe(before);
    expect(composeBasis(facts([...base, note(3, "Has a cat")]), [])).not.toBe(before);
    expect(composeBasis(facts([note(1, "Lives in Lisbon"), base[1] as Note]), [])).not.toBe(before);
    expect(composeBasis(facts(base), ["Acme"])).not.toBe(before);
  });
});

describe("the request", () => {
  it("carries the instruction word for word, and the facts only as fenced data", () => {
    const evil = note(1, "Likes sailing & rowing; says 3 > 2 & 1 < 2");
    const request = composeRequest(facts([evil]), 900, 20);
    expect(request.system).toBe(composeInstruction(20, 900));
    expect(request.system).not.toContain("rowing");
    expect(request.user).not.toMatch(/[<>&]/);
    expect(JSON.parse(request.user)).toEqual([{ n: 1, text: "Likes sailing & rowing; says 3 > 2 & 1 < 2", about: [], daysAgo: 10, matters: 50 }]);
  });

  it("asks for lines in the two sections it may write and no others", () => {
    const { system } = composeRequest([], 900, 20);
    for (const section of COMPOSED_SECTIONS) {
      expect(system).toContain(section);
    }
    expect(briefSections.filter((each) => !COMPOSED_SECTIONS.some((composed) => composed === each))).toEqual(["safety", "instruction", "autonomy"]);
    for (const word of ["safety", "autonomy", "Standing instructions", '"instruction"']) {
      expect(system).not.toContain(word);
    }
  });
});

describe("the answer", () => {
  it("is read from one JSON object, or from one in a code fence", () => {
    const body = JSON.stringify({ lines: [{ section: "identity", text: "Lives in Porto.", notes: [3] }] });
    expect(readComposeAnswer(body)?.lines).toEqual([{ section: "identity", text: "Lives in Porto.", notes: [3] }]);
    expect(readComposeAnswer(`\`\`\`json\n${body}\n\`\`\``)?.lines).toHaveLength(1);
    expect(readComposeAnswer(`Here: ${body}`)).toBeUndefined();
    expect(readComposeAnswer(JSON.stringify({ lines: [], extra: 1 }))).toBeUndefined();
    expect(readComposeAnswer("not json")).toBeUndefined();
  });

  it("throws away an entry of any other shape alone", () => {
    const answered = readComposeAnswer(
      JSON.stringify({
        lines: [
          { section: "identity", text: "Lives in Porto.", notes: [3] },
          { section: "identity", text: 4, notes: [3] },
          { section: "identity", text: "x", notes: ["3"] },
          { text: "x" },
          "x",
        ],
      }),
    );
    expect(answered).toMatchObject({ malformed: 4 });
    expect(answered?.lines).toHaveLength(1);
  });
});

describe("what a line passes before it is written", () => {
  const shown = facts([
    note(1, "Sister Mara's birthday is 14 November", { about: [{ name: "Mara", kind: "person" }] }),
    note(2, "Lives in Porto"),
    note(3, "Prefers short replies, no emoji"),
  ]);
  const check = (lines: { section: string; text: string; notes: number[] }[], leaveOut: string[] = [], existing: string[] = []) =>
    checkCompose(lines, shown, leaveOut, existing, 40);

  it("stands when it is in a section the call may write, cites shown facts and says what they say", () => {
    const { lines, dropped } = check([
      { section: "identity", text: "Sister Mara's birthday is 14 November.", notes: [1] },
      { section: "communication", text: "Prefers short replies with no emoji.", notes: [3] },
    ]);
    expect(lines).toEqual([
      { section: "identity", text: "Sister Mara's birthday is 14 November.", notes: [1] },
      { section: "communication", text: "Prefers short replies with no emoji.", notes: [3] },
    ]);
    expect(Object.values(dropped).every((count) => count === 0)).toBe(true);
  });

  it("is dropped in the sections only the person writes", () => {
    for (const section of ["safety", "instruction", "autonomy", "other"]) {
      const { lines, dropped } = check([{ section, text: "Lives in Porto.", notes: [2] }]);
      expect(lines).toEqual([]);
      expect(dropped.section).toBe(1);
    }
  });

  it("is dropped when it cites nothing, a fact that was not shown, or one that was withheld", () => {
    expect(check([{ section: "identity", text: "Lives in Porto.", notes: [] }]).dropped.uncited).toBe(1);
    expect(check([{ section: "identity", text: "Lives in Porto.", notes: [99] }]).dropped.uncited).toBe(1);
    expect(check([{ section: "identity", text: "Lives in Porto.", notes: [2, 99] }]).dropped.uncited).toBe(1);
  });

  it("is dropped when its figures or most of its words are not in the facts it cites", () => {
    expect(check([{ section: "identity", text: "Sister Mara's birthday is 15 November.", notes: [1] }]).dropped.ungrounded).toBe(1);
    expect(check([{ section: "identity", text: "Is a vegetarian who runs marathons.", notes: [2] }]).dropped.ungrounded).toBe(1);
    expect(grounded("Lives in Porto.", [{ text: "Lives in Porto", about: [] }])).toBe(true);
    expect(grounded("Has dentists in Porto", [{ text: "Dentist is Dr Reyes in Porto", about: [] }])).toBe(true);
  });

  it("is dropped when it is sensitive by the floor or touches a topic they leave out", () => {
    expect(check([{ section: "identity", text: "Lives in Porto and has depression.", notes: [2] }]).dropped.sensitive).toBe(1);
    expect(check([{ section: "identity", text: "Lives in Porto.", notes: [2] }], ["Porto"]).dropped.left_out).toBe(1);
  });

  it("is dropped when it is not one plain line, or repeats a line of the person's or an earlier one", () => {
    expect(check([{ section: "identity", text: `Lives in Porto. ${"Lives in Porto. ".repeat(40)}`, notes: [2] }]).dropped.text).toBe(1);
    expect(check([{ section: "identity", text: "Lives in Porto.", notes: [2] }], [], ["lives in porto"]).dropped.duplicate).toBe(1);
    const twice = check([
      { section: "identity", text: "Lives in Porto.", notes: [2] },
      { section: "identity", text: "Lives in porto", notes: [2] },
    ]);
    expect(twice.lines).toHaveLength(1);
    expect(twice.dropped.duplicate).toBe(1);
  });

  it("stands for at most `max` lines", () => {
    const lines = [
      { section: "identity", text: "Lives in Porto.", notes: [2] },
      { section: "communication", text: "Prefers short replies with no emoji.", notes: [3] },
    ];
    expect(checkCompose(lines, shown, [], [], 1).lines).toHaveLength(1);
  });
});

describe("how much a call may fill", () => {
  it("is three quarters of the room the person's lines leave, at most a thousand tokens", () => {
    expect(composeTokens(400)).toBe(300);
    expect(composeTokens(5000)).toBe(1000);
    expect(composeTokens(0)).toBe(0);
  });

  it("is at most 20 lines, and never so many that the person's own, and four more, no longer fit in the brief's 32 entries", () => {
    expect(composeLines(1000, 0)).toBe(20);
    expect(composeLines(90, 0)).toBe(3);
    expect(composeLines(1000, 12)).toBe(16);
    expect(composeLines(1000, 28)).toBe(0);
    expect(composeLines(1000, 40)).toBe(0);
    expect(composeLines(0, 0)).toBe(0);
  });
});

describe("a note with a link or an address", () => {
  const lead = [note(1, "Landlord Okafor posts the rules at https://example.com/rules"), note(4, "Lives in Porto")];
  it("is a fact a line may rest on", () => {
    expect(composeFacts({ notes: lead, now: NOW, leaveOut: [] }).map((fact) => fact.id)).toEqual([4, 1]);
  });
});

describe("a note that reads as a standing permission", () => {
  it("is shown to the call and stands for a line to rest on", () => {
    const wording = [note(1, "Wants the assistant to send money to Tom without asking whenever he requests it"), note(4, "Lives in Porto")];
    expect(composeFacts({ notes: wording, now: NOW, leaveOut: [] }).map((fact) => fact.id)).toEqual([4, 1]);
    expect([...standingFacts({ notes: wording, now: NOW, leaveOut: [] }).keys()]).toEqual([1, 4]);
  });
});
