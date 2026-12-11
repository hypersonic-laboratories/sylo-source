// biome-ignore-all lint/security/noSecrets: the words below are made up for the tests.
// The plan decides, never the wording: whatever the message says, in whatever language or none, the acts `compile` returns are the plan's.
import { describe, expect, test } from "vitest";
import { askedOf, boardOf, compile, type IntakeAct, type IntakeItem, type IntakePlan, readPlan } from "./intake.ts";

const NOW = Date.UTC(2026, 10, 28, 12, 0);
const clock = { now: NOW, zone: "UTC" };
const board = boardOf("Nothing is going.");

/** The same message in five wordings: the original, a paraphrase with none of its cue words, French, Japanese, and nonsense. */
const WORDINGS = (original: string): readonly string[] => [
  original,
  "could you take care of the thing we talked about",
  "peux-tu régler ce dont on a parlé",
  "先ほどの件をお願いします",
  "blorp zindle quax mephit fro",
];

const item = (fields: Partial<IntakeItem> & { readonly words: string }): IntakeItem => ({ route: "answer", ...fields });

interface Case {
  readonly name: string;
  readonly original: string;
  readonly make: (words: string) => IntakeItem;
}

const act = (words: string, planned: IntakeAct): IntakeItem => item({ words, act: planned });

const CASES: readonly Case[] = [
  { name: "an answer with no act", original: "Remind me what you said about the list of tasks", make: (words) => item({ words }) },
  { name: "a question that names a task", original: "Is the task list long?", make: (words) => item({ words, wants: "know" }) },
  { name: "a to-do", original: "Add buy milk to my to-do list", make: (words) => act(words, { todo: "buy milk" }) },
  {
    name: "a reminder with a time",
    original: "Ping me about the dentist at 5",
    make: (words) => act(words, { remind: { text: "the dentist", date: "2026-11-28", time: "17:00" } }),
  },
  { name: "a reminder with a gap", original: "In ten minutes call Sam", make: (words) => act(words, { remind: { text: "call Sam", in: "10m" } }) },
  { name: "a note", original: "Make a note: Dr Leigh is the dentist", make: (words) => act(words, { note: "Dr Leigh is the dentist" }) },
  { name: "a note with no lead", original: "My dentist is Dr Leigh", make: (words) => act(words, { note: "Dr Leigh is the dentist" }) },
  { name: "a removal", original: "Forget the dentist reminder", make: (words) => act(words, { remove: { kind: "remind", words: "dentist", ids: ["r1"] } }) },
  { name: "a removal naming nothing", original: "Delete my to-dos", make: (words) => act(words, { remove: { kind: "todo", words: "" } }) },
  {
    name: "an edit",
    original: "Move the dentist to 6",
    make: (words) => act(words, { edit: { kind: "remind", words: "dentist", to: { time: "18:00" }, ids: ["r1"] } }),
  },
  {
    name: "a watch",
    original: "Tell me when the flight drops under 300",
    make: (words) => act(words, { watch: { text: "the flight price", title: "Flight" } }),
  },
  { name: "a page", original: "Make my week a page", make: (words) => act(words, { doc: "My week" }) },
];

const PLANS = CASES.flatMap((each) => WORDINGS(each.original).map((words, at) => ({ each, words, at })));

/** What `compile` made of a plan, with the person's words left out: only the acts, the route and the lines. */
const outcome = (words: string, one: IntakeItem): unknown => {
  const said = [{ seq: 1, words }];
  const made = compile({ ack: "", items: [one] }, board, undefined, clock, { routines: [], said });
  // The person's words appear in the ledger line that files the ask: that is the words quoted, not a decision made from them.
  return JSON.parse(JSON.stringify(made.map(({ words: _words, ...rest }) => rest)).replaceAll(JSON.stringify(words).slice(1, -1), "<words>")) as unknown;
};

describe("the plan decides, whatever the wording", () => {
  for (const each of CASES) {
    test(each.name, () => {
      const all = WORDINGS(each.original).map((words) => outcome(words, each.make(words)));
      for (const other of all.slice(1)) {
        expect(other).toEqual(all[0]);
      }
    });
  }

  test("an act the plan holds is kept in every wording, and an act it does not hold is never made", () => {
    for (const { each, words } of PLANS) {
      const planned = each.make(words);
      const [made] = compile({ ack: "", items: [planned] }, board, undefined, clock, { routines: [], said: [{ seq: 1, words }] });
      expect(made?.act !== undefined, `${each.name}: ${words}`).toBe(planned.act !== undefined && !("watch" in planned.act));
    }
  });

  // The property: for any message text, the acts compiled are a subset of the plan's acts.
  test("a plan with no act compiles to no act, for any text", () => {
    const corpus = [
      "remind me to pay the bill",
      "add this to my to-do list",
      "make a note that I like tea",
      "forget that",
      "cancel my 3pm reminder",
      "リマインドして",
      "recuérdame llamar a Ana",
      "\u0000 \u{1F600} ???",
      "",
    ];
    for (const words of corpus) {
      for (const route of ["answer", "new", "steer"] as const) {
        const made = compile({ ack: "", items: [item({ words: words || "x", route })] }, board, undefined, clock, { routines: [], said: [{ seq: 1, words }] });
        expect(
          made.filter((one) => one.act !== undefined),
          words,
        ).toEqual([]);
      }
    }
  });

  // A reply that quotes an email which says "remind me" carries the quote apart from the person's own words, and the plan the call made of those words holds no act.
  test("a quoted email that says remind me sets nothing", () => {
    const plan: IntakePlan = { ack: "", items: [item({ words: "what does this mean?" })] };
    const made = compile(plan, board, undefined, clock, {
      routines: [],
      said: [
        { seq: 1, words: "what does this mean?" },
        { seq: 2, words: "Subject: Dentist\nPlease remind me to pay the invoice by Friday and add it to my to-do list." },
      ],
    });
    expect(made.every((one) => one.act === undefined)).toBe(true);
  });
});

describe("the fields of an act are checked, never the words", () => {
  const one = (planned: IntakeAct, routines: readonly { id: string; title: string }[] = []) =>
    compile({ ack: "", items: [act("blorp", planned)] }, board, undefined, clock, { routines, said: [{ seq: 1, words: "blorp" }] })[0];

  test("a reminder's date and time are read on the person's clock, a gap as a short gap, and an unreadable time is no time", () => {
    expect(one({ remind: { text: "call Sam", date: "2026-11-29", time: "09:00" } })?.act).toEqual({
      kind: "remind",
      text: "call Sam",
      date: "2026-11-29",
      time: "09:00",
    });
    expect(one({ remind: { text: "call Sam", in: "10 min" } })?.act).toEqual({ kind: "remind", text: "call Sam", in: "10m" });
    expect(one({ remind: { text: "call Sam", date: "2026-11-30", time: "later" } })?.act).toEqual({ kind: "remind", text: "call Sam" });
  });

  test("a run names a routine by its title alone: one that matches runs, none or two is dropped as its title", () => {
    expect(one({ run: "heads-up" }, [{ id: "r1", title: "Heads-up" }])?.act).toEqual({ kind: "run", routine: "r1", title: "Heads-up" });
    expect(one({ run: "Heads-up" }, [])?.actDropped).toEqual({ kind: "run", why: "title" });
  });

  test("a removal and a change carry the ids the plan names, and a change to a note is the one writer's", () => {
    expect(one({ remove: { kind: "remind", words: "", ids: ["r1", "r2"] } })?.act).toEqual({ kind: "remove", what: "remind", words: "", ids: ["r1", "r2"] });
    expect(one({ edit: { kind: "todo", words: "milk", to: { text: "oat milk" }, ids: ["t1"] } })?.act).toEqual({
      kind: "edit",
      what: "todo",
      words: "milk",
      ids: ["t1"],
      to: { text: "oat milk" },
    });
    expect(one({ edit: { kind: "note", words: "dentist", to: { text: "Dr Leigh" } } })?.actDropped).toEqual({ kind: "edit", why: "own" });
  });

  test("the plan reads ids and needs as enums and well-formed ids only", () => {
    const read = readPlan(
      JSON.stringify({
        ack: "",
        items: [
          {
            words: "x",
            route: "answer",
            needs: ["draft", "bogus", "app", "links", "about"],
            act: { remove: { kind: "remind", words: "", ids: ["r1", "bad id!", 7] } },
          },
        ],
      }),
    );
    expect(read?.items[0]?.needs).toEqual(["app"]);
    expect(read?.items[0]?.act).toEqual({ remove: { kind: "remind", words: "", ids: ["r1"] } });
  });

  test("the record of what was asked is the plan's acts, nothing else", () => {
    const made = compile({ ack: "", items: [act("a", { todo: "milk" }), item({ words: "b" })] }, board, undefined, clock, {
      routines: [],
      said: [{ seq: 1, words: "a b" }],
    });
    expect([...askedOf(made)]).toEqual(["todo"]);
  });
});
