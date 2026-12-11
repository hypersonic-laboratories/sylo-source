// A fact about a project is kept when the person's own words in the conversation name the project, though the one quote does not, and a misspelt
// name lands on the name the call holds. Only the person's words ground a subject: never a reply of their Sylo's, an import or a Vault message.
import { describe, expect, it } from "vitest";
import { type CheckContext, checkedFact, groundingForm, type ProposedFact } from "./extract.ts";
import type { NoteSubject } from "./store.ts";
import { checkSweep, type ProposedOp, type SweepMessage } from "./sweep.ts";

const QUOLL: NoteSubject = { name: "Quoll 3", kind: "project" };

function fact(over: Partial<ProposedFact> = {}): ProposedFact {
  return {
    text: "Mira wants V1 released on September 15, 2026.",
    about: [QUOLL],
    sensitive: false,
    importance: 0.8,
    confidence: 0.95,
    quote: "For V1, I'd like it to be September 15th",
    ...over,
  };
}

const CONVERSATION: SweepMessage[] = [
  { seq: 1, from: "person", text: "Let's plan the Quoll 3 release in phases, V1 and V2." },
  { seq: 2, from: "person", text: "For V1, I'd like it to be September 15th, and V2 at the end of the month." },
];

function sweep(op: ProposedOp, messages: readonly SweepMessage[], context: Partial<CheckContext> = {}) {
  return checkSweep([op], messages, { shown: [] }, { leaveOut: [], personName: "Mira", ...context });
}

describe("a subject the person wrote in the conversation", () => {
  it("grounds a fact whose quote omits it", () => {
    const result = sweep({ op: "add", seq: 2, fact: fact() }, CONVERSATION);
    expect(result.dropped.subject).toBe(0);
    expect(result.changes.added.map((added) => added.about)).toEqual([[QUOLL]]);
  });

  it("does not ground one that only a reply of their Sylo's, or nothing, named", () => {
    // the batch holds the person's messages only: a reply is context in the request and is never in the check's scope
    const quiet: SweepMessage[] = [
      { seq: 1, from: "person", text: "What should we do about the schedule?" },
      { seq: 2, from: "person", text: "For V1, I'd like it to be September 15th, and V2 at the end of the month." },
    ];
    const result = sweep({ op: "add", seq: 2, fact: fact() }, quiet);
    expect(result.dropped.subject).toBe(1);
    expect(result.changes.added).toEqual([]);
  });

  it("does not ground one that only an import or a Vault message named", () => {
    const outside: SweepMessage[] = [
      { seq: 1, from: "person", kind: "import", text: "Quoll 3 roadmap pasted in from another assistant" },
      { seq: 2, from: "person", text: "For V1, I'd like it to be September 15th, and V2 at the end of the month." },
    ];
    expect(sweep({ op: "add", seq: 2, fact: fact() }, outside).dropped.subject).toBe(1);
  });

  it("does not ground one that is only in the quote a reply opens with", () => {
    const replying: SweepMessage[] = [
      { seq: 2, from: "person", text: "> Quoll 3 launch plan\n\nFor V1, I'd like it to be September 15th, and V2 at the end of the month." },
    ];
    expect(sweep({ op: "add", seq: 2, fact: fact() }, replying).dropped.subject).toBe(1);
  });

  it("still holds a left-out topic and an import (no scope) to the quote", () => {
    expect(sweep({ op: "add", seq: 2, fact: fact() }, CONVERSATION, { leaveOut: ["Quoll 3"] }).changes.added).toEqual([]);
    const chunk = groundingForm("For V1, I'd like it to be September 15th");
    expect(checkedFact(fact(), chunk, { leaveOut: [] })).toEqual({ dropped: "subject" });
    expect(checkedFact(fact(), chunk, { leaveOut: [], scope: "Let's plan the Quoll 3 release" })).toMatchObject({ kept: { about: [QUOLL] } });
  });
});

describe("a near-spelling of a name the call holds", () => {
  const silo = (names: readonly NoteSubject[], kind: NoteSubject["kind"] = "project") =>
    sweep(
      {
        op: "add",
        seq: 1,
        fact: fact({ text: "Mira thinks the Silo screen shows too much.", about: [{ name: "Silo", kind }], quote: "Silo shows too much at one time" }),
      },
      [{ seq: 1, from: "person", text: "I think Silo shows too much at one time." }],
      { names },
    ).changes.added.map((added) => added.about);

  it("lands on the held spelling", () => {
    expect(silo([{ name: "Sylo", kind: "project" }])).toEqual([[{ name: "Sylo", kind: "project" }]]);
  });

  it("keeps the spelling when nothing is held, when the name itself is held, or when the held name is of another kind", () => {
    expect(silo([])).toEqual([[{ name: "Silo", kind: "project" }]]);
    expect(
      silo([
        { name: "Silo", kind: "project" },
        { name: "Sylo", kind: "project" },
      ]),
    ).toEqual([[{ name: "Silo", kind: "project" }]]);
    expect(silo([{ name: "Sylo", kind: "person" }])).toEqual([[{ name: "Silo", kind: "project" }]]);
  });

  it("is left alone when two held names are as near, and for people, who are two when one letter apart", () => {
    expect(
      silo([
        { name: "Sylo", kind: "project" },
        { name: "Sila", kind: "project" },
      ]),
    ).toEqual([[{ name: "Silo", kind: "project" }]]);
    expect(silo([{ name: "Sylo", kind: "person" }], "person")).toEqual([[{ name: "Silo", kind: "person" }]]);
  });

  it("grounds a held name the person wrote in another spelling, in the quote or elsewhere in the conversation", () => {
    const held = [{ name: "Silo", kind: "project" as const }];
    const about = (messages: readonly SweepMessage[], quote: string, names: readonly NoteSubject[] = held) =>
      sweep({ op: "add", seq: 2, fact: fact({ text: "Mira keeps Sylo Vault minimal.", about: [{ name: "Silo", kind: "project" }], quote }) }, messages, {
        names,
      }).changes.added.map((added) => added.about);
    const chat: SweepMessage[] = [
      { seq: 1, from: "person", text: "Help me prototype Sylo Vault, the password manager." },
      { seq: 2, from: "person", text: "Keep it as minimal as possible please." },
    ];
    expect(about(chat, "Keep it as minimal as possible")).toEqual([[{ name: "Silo", kind: "project" }]]);
    expect(about([{ seq: 2, from: "person", text: "Keep Sylo Vault as minimal as possible please." }], "Keep Sylo Vault as minimal as possible")).toEqual([
      [{ name: "Silo", kind: "project" }],
    ]);
    // the written name is another held name, or no near-spelling of the held one: not grounded
    expect(about(chat, "Keep it as minimal as possible", [...held, { name: "Sylo", kind: "project" }])).toEqual([]);
    expect(about([{ seq: 2, from: "person", text: "Keep it as minimal as possible please, said the Solar team." }], "Keep it as minimal as possible")).toEqual(
      [],
    );
  });

  it("folds an inserted, deleted or swapped letter, and not a name of fewer than four letters", () => {
    const fold = (written: string, held: string) =>
      sweep(
        {
          op: "add",
          seq: 1,
          fact: fact({ text: `Mira works on ${written}.`, about: [{ name: written, kind: "project" }], quote: `I work on ${written} all week` }),
        },
        [{ seq: 1, from: "person", text: `I work on ${written} all week` }],
        { names: [{ name: held, kind: "project" }] },
      ).changes.added[0]?.about?.[0]?.name;
    expect(fold("Qulol 3", "Quoll 3")).toBe("Quoll 3");
    expect(fold("Quoll3", "Quoll 3")).toBe("Quoll 3");
    expect(fold("Sylo Cloudd", "Sylo Cloud")).toBe("Sylo Cloud");
    expect(fold("Ani", "Ana")).toBe("Ani");
    expect(fold("Atlas", "Atlantis")).toBe("Atlas");
  });
});

describe("two spellings in one answer", () => {
  it("open one subject: the first spelling the call files a fact under holds for the facts after it", () => {
    const messages: SweepMessage[] = [{ seq: 1, from: "person", text: "Silo needs a faster start. Sylo should also open the last chat." }];
    const ops: ProposedOp[] = [
      {
        op: "add",
        seq: 1,
        fact: fact({ text: "Mira wants Silo to start faster.", about: [{ name: "Silo", kind: "project" }], quote: "Silo needs a faster start" }),
      },
      {
        op: "add",
        seq: 1,
        fact: fact({
          text: "Mira wants Sylo to open the last chat.",
          about: [{ name: "Sylo", kind: "project" }],
          quote: "Sylo should also open the last chat",
        }),
      },
    ];
    const result = checkSweep(ops, messages, { shown: [] }, { leaveOut: [], personName: "Mira" });
    expect(result.changes.added.map((added) => added.about)).toEqual([[{ name: "Silo", kind: "project" }], [{ name: "Silo", kind: "project" }]]);
  });

  it("open one subject also when the call was told of the first spelling, which the facts filed under it repeat", () => {
    const messages: SweepMessage[] = [
      { seq: 1, from: "person", text: "Silo needs a faster start. Sylo should also open the last chat. Sylo needs a dark theme." },
    ];
    const ops: ProposedOp[] = [
      {
        op: "add",
        seq: 1,
        fact: fact({ text: "Mira wants Silo to start faster.", about: [{ name: "Silo", kind: "project" }], quote: "Silo needs a faster start" }),
      },
      {
        op: "add",
        seq: 1,
        fact: fact({
          text: "Mira wants Sylo to open the last chat.",
          about: [{ name: "Sylo", kind: "project" }],
          quote: "Sylo should also open the last chat",
        }),
      },
      {
        op: "add",
        seq: 1,
        fact: fact({ text: "Mira wants Sylo to have a dark theme.", about: [{ name: "Sylo", kind: "project" }], quote: "Sylo needs a dark theme" }),
      },
    ];
    const names = [{ name: "Silo", kind: "project" as const }];
    const result = checkSweep(ops, messages, { shown: [] }, { leaveOut: [], personName: "Mira", names });
    expect(result.changes.added.map((added) => added.about)).toEqual(Array(3).fill([{ name: "Silo", kind: "project" }]));
  });
});

describe("what a fold may never do", () => {
  const stored = (written: string, held: readonly NoteSubject[], more: Partial<CheckContext> = {}) =>
    sweep(
      {
        op: "add",
        seq: 1,
        fact: fact({ text: `Mira built ${written} in Rust.`, about: [{ name: written, kind: "project" }], quote: `${written} was built in Rust` }),
      },
      [{ seq: 1, from: "person", text: `${written} was built in Rust` }],
      { names: held, ...more },
    ).changes.added.map((added) => added.about);
  const project = (name: string): NoteSubject => ({ name, kind: "project" });

  it("never reads a difference in digits as a misspelling", () => {
    expect(stored("Sylo 3", [project("Sylo 4")])).toEqual([[project("Sylo 3")]]);
    expect(stored("Quoll 2", [project("Quoll 3")])).toEqual([[project("Quoll 2")]]);
    expect(stored("GPT-4", [project("GPT-5")])).toEqual([[project("GPT-4")]]);
    // a letter is still a misspelling beside the same number
    expect(stored("Silo 3", [project("Sylo 3")])).toEqual([[project("Sylo 3")]]);
  });

  it("keeps the spelling the person types most: a held name is not the canonical one for having been filed first", () => {
    const typed = (name: string, times: number) => Array.from({ length: times }, () => `${name} is the project I keep talking about`);
    // "Silo" was filed first (one quote), the person now writes "Sylo": a tie keeps what they wrote, so "Sylo" opens its own subject
    expect(stored("Sylo", [project("Silo")], { typed: typed("Silo", 1) })).toEqual([[project("Sylo")]]);
    // they have typed "Sylo" far more than "Silo": a dictated "Silo" lands on the held "Sylo"
    expect(stored("Silo", [project("Sylo")], { typed: typed("Sylo", 5) })).toEqual([[project("Sylo")]]);
    // and a held "Silo" typed far more often than the "Sylo" they write now still takes it
    expect(stored("Sylo", [project("Silo")], { typed: typed("Silo", 5) })).toEqual([[project("Silo")]]);
    // a held name no quote of the store writes has no history to be outvoted by
    expect(stored("Silo", [project("Sylo")], { typed: typed("Something else", 3) })).toEqual([[project("Sylo")]]);
  });

  it("sees every subject the store holds, not only the names the call was shown", () => {
    const shown = [project("Sylo 4"), ...Array.from({ length: 120 }, (_, at) => project(`Thing${at}abc`))];
    // "Sylo 3" is held past the first 60 and the first 100 shown
    expect(stored("Sylo 3", shown, { held: [project("Sylo 3")] })).toEqual([[project("Sylo 3")]]);
    // a held name nearer than the shown one vetoes the fold of a letter-only near-spelling
    expect(stored("Silo", [project("Sylo")], { held: [project("Sila")] })).toEqual([[project("Silo")]]);
  });

  it("grounds a fact on the person's words of its own thread only, and never on a reply of their Sylo's", () => {
    const op: ProposedOp = { op: "add", seq: 2, fact: fact() };
    const main: SweepMessage = { seq: 2, from: "person", text: "For V1, I'd like it to be September 15th." };
    expect(sweep(op, [{ seq: 1, from: "sylo", text: "Here is the Quoll 3 plan." }, main]).dropped.subject).toBe(1);
    expect(sweep(op, [{ seq: 1, from: "person", thread: "side-a", text: "Quoll 3 needs a new logo." }, main]).dropped.subject).toBe(1);
    expect(sweep(op, [{ seq: 1, from: "person", text: "Quoll 3 needs a new logo." }, main]).dropped.subject).toBe(0);
  });
});
