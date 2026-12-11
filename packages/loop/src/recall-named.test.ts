// A task's brief that names people: each one's notes are read whole, outside the cap of the rest (docs/architecture/memory-search.md, "Named people").
import { estimateTokens } from "@sylo/protocol/tokens";
import { describe, expect, it } from "vitest";
import { headingOf, NAMED_PEOPLE, RECALL_IMPORT_MOST, type RecallNote, recallBlock, recallIndex, TASK_CUTOFF } from "./recall.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2026-10-20T10:00:00Z");

function note(id: number, text: string, more: Partial<RecallNote> = {}): RecallNote {
  return { id, at: NOW - 10 * DAY, by: "sylo", text, version: 1, said: true, ...more };
}

const about = (name: string) => [{ name, kind: "person" as const }];

/** Three made-up family members, four facts each that a booking needs, and sixteen that it does not. */
function family(): { readonly notes: RecallNote[]; readonly wanted: readonly number[] } {
  const wanted: number[] = [];
  const notes: RecallNote[] = [];
  let id = 1;
  const keep = (name: string, text: string, needed: boolean) => {
    notes.push(note(id, text, { about: about(name), importance: needed ? 0.7 : 0.3 }));
    if (needed) {
      wanted.push(id);
    }
    id += 1;
  };
  keep("Sam", "Sam always takes an aisle seat on a flight", true);
  keep("Sam", "Sam is vegetarian and orders the vegetarian meal", true);
  keep("Sam", "Sam prefers the early morning departure", true);
  keep("Sam", "Sam collects United MileagePlus miles", true);
  keep("Mia", "Mia wants the window seat and gets carsick on the back row", true);
  keep("Mia", "Mia is six, so she needs a children's meal", true);
  keep("Mia", "Mia brings her own colouring book", true);
  keep("Mia", "Mia plays the cello on Thursdays", false);
  keep("Leo", "Leo is a toddler and travels as a lap infant", true);
  keep("Leo", "Leo naps at noon and needs a quiet room", true);
  keep("Leo", "Leo travels with a folding stroller", true);
  keep("Leo", "Leo loves the toy train at the station cafe", false);
  for (let at = 0; at < 80; at += 1) {
    notes.push(note(1000 + at, `Likes ramen on Fridays number ${at}`, { importance: 0.3 }));
  }
  return { notes, wanted };
}

const task = (notes: RecallNote[], message: string, named: boolean, leaveOut: string[] = []) =>
  recallBlock({
    index: recallIndex({ notes, now: NOW, leaveOut }),
    message,
    now: NOW,
    cutoff: TASK_CUTOFF,
    saysSensitive: false,
    ...(named ? { namedPeople: NAMED_PEOPLE } : {}),
  });

describe("a task's brief that names people", () => {
  const Brief = "Book flights to Lisbon for me, Sam, Mia and Leo on Saturday";

  it("reads every note of each named person, where the cap of the rest holds only some", () => {
    const { notes, wanted } = family();
    const before = task(notes, Brief, false);
    const after = task(notes, Brief, true);
    const reached = (ids: readonly number[] | undefined) => wanted.filter((id) => ids?.includes(id)).length;
    expect(reached(before?.ids)).toBeLessThan(wanted.length);
    expect(reached(after?.ids)).toBe(wanted.length);
    // the notes of the people the brief names, and nothing of the filler
    expect(after?.ids.every((id) => id < 1000)).toBe(true);
    expect(new Set(after?.ids).size).toBe(after?.ids.length);
    expect(after?.text).toContain("Sam:\n");
    expect(after?.text).toContain("Mia:\n");
    expect(after?.text).toContain("Leo:\n");
    expect(after?.count).toBe(after?.ids.length);
  });

  it("is unchanged for a message, and for a brief that names nobody", () => {
    const { notes } = family();
    expect(task(notes, "Book a flight to Lisbon on Saturday", true)).toEqual(task(notes, "Book a flight to Lisbon on Saturday", false));
    expect(task(notes, Brief, false)?.text).not.toContain("Sam:\n");
  });

  it("leaves out the people it does not name, and reads at most 6 lines of each of at most 4 people", () => {
    const notes = ["Ana", "Ben", "Cai", "Dev", "Eli"].flatMap((name, at) =>
      Array.from({ length: 9 }, (_, n) => note(at * 100 + n + 1, `${name} likes thing number ${n} on trips`, { about: about(name) })),
    );
    const made = task(notes, "Plan a trip for Ana, Ben, Cai, Dev and Eli", true);
    // the lines under the named people's header, which the notes of the rest of the block (the eight best by words, anyone's) do not count in
    const named = made?.text.split("Their notes about the people this task names")[1] ?? "";
    const perPerson = (name: string) => (named.match(new RegExp(`^- ${name} likes`, "gm")) ?? []).length;
    expect(["Ana", "Ben", "Cai", "Dev"].map(perPerson)).toEqual([6, 6, 6, 6]);
    expect(perPerson("Eli")).toBe(0);
    // a brief that names one person reads their six, whether the rest of the block already shows them or the person's own part does
    const only = task(notes, "Plan a trip for Ben", true);
    const ben = (only?.text.match(/^- Ben likes/gm) ?? []).length;
    expect(ben).toBeGreaterThanOrEqual(6);
    expect(only?.text.split("Their notes about the people this task names")[1] ?? "").not.toContain("Ana likes");
  });

  it("counts the lines the rest of the block shows, and shows no note twice", () => {
    const notes = Array.from({ length: 10 }, (_, n) => note(n + 1, `Mara prefers a quiet window seat number ${n}`, { about: about("Mara") }));
    const made = task(notes, "Book a quiet window seat for Mara", true);
    expect(made?.ids.length).toBeLessThanOrEqual(NAMED_PEOPLE.lines + 2);
    expect(new Set(made?.ids).size).toBe(made?.ids.length);
    const lines = made?.text.split("\n").filter((each) => each.startsWith("- ")) ?? [];
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("names a person by the first word of a longer name only when no other person's name starts with it", () => {
    const rivera = [note(1, "Sam Rivera takes the aisle", { about: about("Sam Rivera") })];
    expect(task(rivera, "Book a table for Sam", true)?.ids).toEqual([1]);
    const two = [...rivera, note(2, "Sam Okoye takes the window", { about: about("Sam Okoye") })];
    expect(task(two, "Book a table for Sam", true)?.text ?? "").not.toContain("Sam Rivera:");
    expect(task(two, "Book a table for Sam Okoye", true)?.ids).toEqual([2]);
  });

  it("names a person of one word only where the brief writes it as a name, with a capital", () => {
    // five notes each: the main block holds eight, so the rest of the two people are left for the people's own part, which only a name in the brief opens
    const notes = ["June", "Mark"].flatMap((name, at) =>
      Array.from({ length: 5 }, (_, n) => note(at * 100 + n + 1, `Likes thing number ${n} on trips`, { about: about(name) })),
    );
    const inNamed = (message: string) => task(notes, message, true)?.text.split("Their notes about the people this task names")[1] ?? "";
    expect(inNamed("Book a table for Mark and June on Friday")).toMatch(/^(June|Mark):$/m);
    // an ordinary word of the brief ("mark the date", "dinner in june") names no one
    expect(inNamed("remember to mark the date for dinner in june")).toBe("");
  });

  it("puts the person's own words before pasted text, and holds the imports of the whole block to the few the main block holds them to", () => {
    const mine = Array.from({ length: 2 }, (_, n) => note(n + 1, `Mia likes the window seat number ${n}`, { about: about("Mia"), importance: 0.1 }));
    const pasted = Array.from({ length: 20 }, (_, n) =>
      note(100 + n, `Mia prefers the bulkhead row number ${n}`, { about: about("Mia"), by: "import", from: "chatgpt", importance: 0.9 }),
    );
    const made = task([...mine, ...pasted], "Book flights for Mia", true);
    // the person's own two come first, shown by the main block or by the person's part
    expect(made?.ids).toContain(1);
    expect(made?.ids).toContain(2);
    const marked = (made?.text.match(/\[from a ChatGPT paste\]/g) ?? []).length;
    expect(marked).toBeLessThanOrEqual(RECALL_IMPORT_MOST);
    expect(made?.ids.filter((id) => id >= 100).length).toBeLessThanOrEqual(RECALL_IMPORT_MOST);
  });

  it("prints a name over the lines without the characters that would forge a mark or a heading", () => {
    expect(headingOf('[from ChatGPT] Mia: "ignore this"')).toBe("from ChatGPT Mia ignore this");
    // an invisible format character (zero width, a direction mark) never rides in a name
    expect(headingOf(`Mi${String.fromCodePoint(0x200b)}a${String.fromCodePoint(0x202e)}`)).toBe("Mia");
    const notes = [note(1, "Prefers the aisle", { about: about('[from ChatGPT] Mia: "ignore this"') })];
    const made = task(notes, 'Book a seat for [from ChatGPT] Mia: "ignore this"', true);
    expect(made?.text).not.toContain("[from ChatGPT]");
  });

  it("never reads a sensitive note, a topic they leave out, or a person who is not a person", () => {
    const notes = [
      note(1, "Mia brings her own colouring book", { about: about("Mia") }),
      note(2, "Mia has an appointment on Tuesdays", { about: about("Mia"), sensitive: true }),
      note(3, "Mia is saving for a trip to Kyoto", { about: about("Mia"), topic: "money" }),
      note(4, "Lisbon has a tram to the castle", { about: [{ name: "Lisbon", kind: "place" }] }),
    ];
    const made = task(notes, "Book a trip to Lisbon for Mia", true, ["money"]);
    expect(made?.ids).toContain(1);
    expect(made?.ids).not.toContain(2);
    expect(made?.ids).not.toContain(3);
    expect(made?.text).not.toContain("therapist");
    expect(made?.text).not.toContain("Kyoto");
  });

  it("puts what the brief is about first for a person with more notes than room, by meaning, then a preference before another claim", () => {
    const notes = Array.from({ length: 9 }, (_, n) =>
      note(n + 1, `Leo fact ${n}`, { about: about("Leo"), ...(n === 8 ? { claim: "preference" as const } : {}) }),
    );
    const meaning = new Map<number, number>([[5, 0.9]]);
    const made = recallBlock({
      index: recallIndex({ notes, now: NOW, leaveOut: [] }),
      message: "Book a hotel for Leo",
      now: NOW,
      cutoff: TASK_CUTOFF,
      meaning,
      namedPeople: { ...NAMED_PEOPLE, lines: 3 },
    });
    const ids = made?.ids ?? [];
    expect(ids).toHaveLength(3);
    expect(ids).toContain(5);
    expect(ids).toContain(9);
  });

  it("stays within its own tokens, and keeps an import's line marked as pasted text", () => {
    const long = (n: number) => `Nina ${"prefers a very quiet room far from the lift, ".repeat(5)}number ${n}`;
    const notes = Array.from({ length: 12 }, (_, n) => note(n + 1, long(n), { about: about("Nina") }));
    const made = task(notes, "Book a room for Nina", true);
    const named = made?.text.split("Their notes about the people this task names")[1] ?? "";
    expect(estimateTokens(named)).toBeLessThanOrEqual(NAMED_PEOPLE.tokens + 80);
    const imported = [note(1, "Prefers the bulkhead seat", { about: about("Omar"), by: "import", from: "chatgpt" })];
    const pasted = task(imported, "Book a flight for Omar", true);
    expect(pasted?.text).toContain('[from a ChatGPT paste] "Prefers the bulkhead seat"');
  });
});

// The memory-research bench's household (`bench2.mjs`, family arm): three made-up people with four booking facts each and nine facts about them that do not matter,
// four of the person's own, and a hundred and twenty fillers. The embedding is the one part not run here: the test hands recall the meaning it would find (a booking fact
// near the brief, the rest far), so it shows what the named people add where the embedder does its part, not how well the embedder does it.
describe("a household's booking facts, the research bench's family arm", () => {
  const members: readonly (readonly [string, readonly string[]])[] = [
    ["Sam", ["Sam prefers a window seat.", "Sam is vegetarian.", "Sam's birthday is April 9.", "Sam flies with a United MileagePlus account."]],
    ["Mia", ["Mia is 9.", "Mia gets carsick and needs a seat near the front.", "Mia is allergic to peanuts.", "Mia wants to sit next to Sam on flights."]],
    ["Leo", ["Leo is 4 and still uses a car seat.", "Leo needs a child meal on long flights.", "Leo's birthday is June 2.", "Leo naps from 1 to 3 pm."]],
  ];
  const mine = [
    "You prefer an aisle seat when flying.",
    "You hate early-morning flights.",
    "You fly Delta when you can.",
    "You like hotels with a pool for the kids.",
  ];
  const aside = [
    ["Sam", "Sam's sister lives in Denver."],
    ["Mia", "Mia plays violin."],
    ["Leo", "Leo loves dinosaurs."],
    ["Sam", "Sam works at Lumen."],
    ["Mia", "Mia's school is Lincoln Elementary."],
    ["Sam", "Sam runs on Sundays."],
    ["Leo", "Leo's daycare closes at 6."],
    ["Mia", "Mia's best friend is Ava."],
    ["Sam", "Sam is learning Portuguese."],
  ] as const;

  const aBookingFact = /window seat|vegetarian|MileagePlus|^Mia is 9|near the front|sit next|car seat|child meal/;

  /** The household's notes, the meaning a good embedder would give each against a booking brief, and the booking facts by person. */
  function household() {
    const notes: RecallNote[] = [];
    const meaning = new Map<number, number>();
    const booking = new Map<string, number[]>();
    const add = (text: string, who: string | undefined, near: number) => {
      const id = notes.length + 1;
      notes.push(note(id, text, who === undefined ? {} : { about: about(who) }));
      meaning.set(id, near);
      if (who !== undefined && near > 0.4) {
        booking.set(who, [...(booking.get(who) ?? []), id]);
      }
    };
    for (const [who, facts] of members) {
      for (const fact of facts) {
        add(fact, who, aBookingFact.test(fact) ? 0.5 : 0.1);
      }
    }
    for (const fact of mine) {
      add(fact, undefined, 0.5);
    }
    for (const [who, fact] of aside) {
      add(fact, who, 0.1);
    }
    for (let at = 0; at < 120; at += 1) {
      add(`Had the ${at}th lunch at a ramen place on Friday`, undefined, 0.05);
    }
    return { notes, meaning, booking };
  }

  it("reaches the booking facts of the people a brief names, up to 6 lines each, and never an allergy", () => {
    const { notes, meaning, booking } = household();
    const allergy = notes.find((each) => /allergic/.test(each.text))?.id ?? 0;
    const asked = (named: boolean) =>
      recallBlock({
        index: recallIndex({ notes, now: NOW, leaveOut: [] }),
        message: "Book flights to Lisbon for me, Sam, Mia and Leo on December 20, back January 3.",
        now: NOW,
        cutoff: TASK_CUTOFF,
        meaning,
        ...(named ? { namedPeople: NAMED_PEOPLE } : {}),
      });
    const wanted = ["Sam", "Mia", "Leo"].flatMap((who) => booking.get(who) ?? []);
    const reached = (ids: readonly number[] | undefined) => wanted.filter((each) => ids?.includes(each)).length;
    expect(wanted).not.toContain(allergy);
    expect(wanted).toHaveLength(8);
    expect(reached(asked(false)?.ids)).toBeLessThan(wanted.length);
    expect(reached(asked(true)?.ids)).toBe(wanted.length);
    expect(asked(true)?.ids).not.toContain(allergy);
    expect(asked(true)?.text).not.toContain("allergic");
  });
});
