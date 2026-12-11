// biome-ignore-all lint/style/noProcessEnv: the table is printed when the run asks for it from its own process env; nothing here runs in a Worker.
// A recall eval for the weight a person gives a page: 300 made-up notes about 30 subjects, two kinds of question, and the same question asked with no page
// weighed and with a third of the pages marked "a lot", a third "a little" and a third left alone. Pure and seeded, so it runs in CI and gives the same numbers every time.
// A second eval, below it, is for a question that holds another form of a word of the note that answers it.
// It reports (SYLO_RECALL_EVAL=1 prints the table) and holds three lines:
//   - a question that names its subject and its attribute is answered as well as before: the wanted note is as often in the block, and as often first;
//   - a question that fits many notes alike puts more of a "a lot" page's facts in the block and fewer of a "a little" page's, while a question about a "a little" page's fact
//     still finds it every time it did before (damped, not hidden);
//   - with no page weighed, the block is the same as without `pages`.
import { describe, expect, it } from "vitest";
import { RECALL_MAX_NOTES, type RecallNote, recallIndex, recallNotes } from "./recall.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2026-10-20T10:00:00Z");

/** A small deterministic generator, so the corpus is the same on every run. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
}

const NAMES = [
  "Okafor",
  "Tamsin",
  "Marek",
  "Ingrid",
  "Pavel",
  "Noor",
  "Lucia",
  "Henrik",
  "Zainab",
  "Tomas",
  "Aiko",
  "Bruno",
  "Celeste",
  "Dmitri",
  "Elena",
  "Farid",
  "Greta",
  "Hamza",
  "Ivana",
  "Jonas",
  "Kiri",
  "Leila",
  "Mateo",
  "Nadia",
  "Oskar",
  "Priya",
  "Quentin",
  "Rosa",
  "Soren",
  "Talia",
];
const ATTRIBUTES = [
  ["favourite film", ["Heat", "Alien", "Amelie", "Ran", "Solaris", "Brazil", "Stalker", "Paterson", "Persona", "Drive"]],
  ["favourite food", ["ramen", "paella", "falafel", "gnocchi", "pho", "tacos", "dumplings", "risotto", "laksa", "borscht"]],
  ["hometown", ["Porto", "Osaka", "Lagos", "Bergen", "Quito", "Tartu", "Pune", "Graz", "Cusco", "Split"]],
  ["weekend hobby", ["climbing", "pottery", "sailing", "chess", "gardening", "cycling", "baking", "kayaking", "archery", "knitting"]],
  ["birthday month", ["March", "June", "August", "October", "January", "May", "December", "April", "July", "February"]],
  ["usual coffee", ["flat white", "espresso", "cortado", "filter", "latte", "mocha", "doppio", "macchiato", "cappuccino", "ristretto"]],
  ["commute", ["tram", "bicycle", "ferry", "metro", "walk", "bus", "scooter", "train", "carpool", "taxi"]],
  ["pet", ["terrier", "tabby", "parrot", "hamster", "gecko", "spaniel", "rabbit", "ferret", "goldfish", "tortoise"]],
  ["first job", ["barista", "lifeguard", "courier", "waiter", "tutor", "cashier", "intern", "cleaner", "gardener", "driver"]],
  ["morning routine", ["stretching", "journaling", "swimming", "reading", "meditation", "running", "yoga", "cooking", "walking", "drawing"]],
] as const;

interface Corpus {
  readonly notes: RecallNote[];
  /** A question that names a subject and an attribute, and the note that answers it. */
  readonly specific: { readonly question: string; readonly want: number }[];
  /** A question that fits every subject's note of one attribute alike. */
  readonly generic: string[];
}

function corpus(): Corpus {
  const random = seeded(20_261_023);
  const notes: RecallNote[] = [];
  const specific: Corpus["specific"] = [];
  let id = 1;
  for (const name of NAMES) {
    for (const [attribute, values] of ATTRIBUTES) {
      const value = values[Math.floor(random() * values.length)] as string;
      const at = NOW - Math.floor(random() * 120) * DAY;
      notes.push({
        id,
        at,
        by: "sylo",
        text: `${name}'s ${attribute} is ${value}`,
        version: 1,
        said: true,
        importance: 0.5,
        about: [{ name, kind: "person" }],
      });
      if (random() < 0.5) {
        specific.push({ question: `what is ${name}'s ${attribute}`, want: id });
      }
      id += 1;
    }
  }
  return { notes, specific, generic: ATTRIBUTES.map(([attribute]) => `who has a ${attribute} that I should remember`) };
}

/** Which third each subject's page is in: a lot, a little, or left alone. */
function thirds(): Map<string, "lot" | "little" | undefined> {
  const steps = ["lot", "little", undefined] as const;
  return new Map(NAMES.map((name, at) => [name, steps[at % 3]]));
}

function pagesFor(weights: Map<string, "lot" | "little" | undefined>) {
  return [...weights].flatMap(([name, weight]) =>
    weight === undefined
      ? []
      : [{ address: `person/${name.toLowerCase()}`, title: name, importance: weight === "lot" ? 85 : 20, importanceBy: "you" as const }],
  );
}

const subjectOf = (note: RecallNote): string => note.about?.[0]?.name ?? "";

function measure(withPages: boolean) {
  const { notes, specific, generic } = corpus();
  const weights = thirds();
  const index = recallIndex({ notes, now: NOW, leaveOut: [], ...(withPages ? { pages: pagesFor(weights) } : {}) });
  let first = 0;
  let inBlock = 0;
  let littleInBlock = 0;
  let littleAsked = 0;
  for (const { question, want } of specific) {
    const ids = recallNotes(index, question).map((found) => found.note.id);
    first += ids[0] === want ? 1 : 0;
    inBlock += ids.includes(want) ? 1 : 0;
    if (weights.get(subjectOf(notes[want - 1] as RecallNote)) === "little") {
      littleAsked += 1;
      littleInBlock += ids.includes(want) ? 1 : 0;
    }
  }
  const shown = { lot: 0, little: 0, none: 0 };
  for (const question of generic) {
    for (const found of recallNotes(index, question, RECALL_MAX_NOTES)) {
      shown[weights.get(subjectOf(found.note)) ?? "none"] += 1;
    }
  }
  return {
    questions: specific.length,
    first,
    inBlock,
    littleAsked,
    littleInBlock,
    shown,
    order: generic.map((question) => recallNotes(index, question).map((found) => found.note.id)),
  };
}

describe("recall with the weight a person gave their pages", () => {
  const before = measure(false);
  const after = measure(true);

  it("reports what the weight changed", () => {
    if (process.env.SYLO_RECALL_EVAL === "1") {
      process.stderr.write(
        `${JSON.stringify({
          notes: corpus().notes.length,
          specificQuestions: before.questions,
          named: {
            first: [before.first, after.first],
            inBlock: [before.inBlock, after.inBlock],
            littleAsked: after.littleAsked,
            littleInBlock: [before.littleInBlock, after.littleInBlock],
          },
          generic: { shown: { before: before.shown, after: after.shown } },
        })}\n`,
      );
    }
    expect(before.questions).toBeGreaterThan(100);
  });

  it("answers a question that names its subject and attribute as well as before: as often first, as often in the block", () => {
    expect(after.first).toBeGreaterThanOrEqual(before.first);
    expect(after.inBlock).toBeGreaterThanOrEqual(before.inBlock);
    expect(before.inBlock).toBeGreaterThan(before.questions * 0.95);
  });

  it("shows more of a page marked a lot when a question fits many notes alike, fewer of a page marked a little", () => {
    expect(after.shown.lot).toBeGreaterThan(before.shown.lot);
    expect(after.shown.little).toBeLessThan(before.shown.little);
  });

  it("never hides a fact of a page marked a little that the question is about: each is in the block as often as before", () => {
    expect(after.littleAsked).toBeGreaterThan(20);
    expect(after.littleInBlock).toBe(before.littleInBlock);
  });

  it("gives the same block with no page weighed as without pages", () => {
    const { notes, generic } = corpus();
    const plain = recallIndex({ notes, now: NOW, leaveOut: [] });
    const unweighed = recallIndex({
      notes,
      now: NOW,
      leaveOut: [],
      pages: NAMES.map((name) => ({ address: `person/${name.toLowerCase()}`, title: name, importance: 90 })),
    });
    for (const question of generic) {
      expect(recallNotes(unweighed, question).map((found) => found.note.id)).toEqual(recallNotes(plain, question).map((found) => found.note.id));
    }
  });
});

// The second eval: a question that holds another form of the note's word ("buy" for "bought", "dog" for "dogs", "move" for "moved"), asked of the corpus above
// with these facts beside it and no embedding. It reports beside the first and holds one line: every such fact is in the block, and most are first.

/** A fact, and a question that holds another form of one of its words: a past that changes the word, a plural, a doubled letter, an e an ending took. */
const OTHER_FORMS: readonly (readonly [string, string])[] = [
  ["Bought the piano from a neighbour in Leith", "who did I buy the piano from"],
  ["Ran the half marathon in under two hours", "how fast did I run the half marathon"],
  ["Went to Tartu for the song festival", "when did I go to the festival"],
  ["Has two children, Ines and Rafael", "what is my younger child called"],
  ["Ate at the harbour grill for the anniversary", "where did we eat for the anniversary"],
  ["Met Dalia at the pottery studio", "where did I meet Dalia"],
  ["Moved to Rotterdam in 2021", "when did I move"],
  ["Is running a book club on Thursdays", "what do I run on Thursdays"],
  ["Visits three cities a year for the union", "which city did I visit last"],
  ["Taught chemistry for six years", "what did I teach"],
  ["Sold the old Volvo to a dealer", "who did I sell the Volvo to"],
  ["Keeps the spare keys in the blue tin", "where is the spare key"],
  ["Has two dogs, Miso and Tofu", "what are my dog's names"],
  ["Swam across the bay last summer", "where did I swim"],
  ["Studied architecture for a term", "what did I study"],
  ["Is planning a surprise for the reunion", "what did I plan for the reunion"],
  ["Was hiking the coast path in May", "where did I hike in May"],
  ["Wrote a letter to the council about the bins", "what did I write to the council"],
  ["Spent 300 euros on the new boiler valve", "how much did I spend on the boiler"],
  ["Scheduled the chimney sweep for autumn", "when is the chimney sweep on the schedule"],
];

describe("recall by another form of a word", () => {
  const { notes: people } = corpus();
  const facts = OTHER_FORMS.map(
    ([text], at): RecallNote => ({ id: people.length + at + 1, at: NOW - at * DAY, by: "sylo", text, version: 1, said: true, importance: 0.5 }),
  );
  const index = recallIndex({ notes: [...people, ...facts], now: NOW, leaveOut: [] });
  const found = OTHER_FORMS.map(([, question], at) =>
    recallNotes(index, question)
      .map((each) => each.note.id)
      .indexOf((facts[at] as RecallNote).id),
  );
  const first = found.filter((place) => place === 0).length;
  const inBlock = found.filter((place) => place >= 0).length;

  it("finds a note by another form of its word", () => {
    if (process.env.SYLO_RECALL_EVAL === "1") {
      process.stderr.write(`${JSON.stringify({ notes: people.length + facts.length, otherForms: { questions: found.length, first, inBlock } })}\n`);
    }
    // every fact asked about is one recall may show: a miss is then the words', never the floor's or a filter's
    expect(index.docs).toHaveLength(people.length + facts.length);
    expect(inBlock).toBe(found.length);
    expect(first).toBeGreaterThanOrEqual(found.length * 0.85);
  });
});
