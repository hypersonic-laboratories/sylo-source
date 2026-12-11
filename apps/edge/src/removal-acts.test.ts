// At the edge: only code removes a reminder or a to-do, from the person's own words, and only what they named. One named match is removed; several, none, or nothing named is a
// list that asks which; "all" asks to confirm. Each guard here fails if the rule is taken out.
import { receiptText } from "@sylo/loop/code-reply";
import type { RemovalKind } from "@sylo/loop/own-words";
import { describe, expect, it } from "vitest";
import { Offers } from "./offers.ts";
import { itemIsNamed, type OwnAct, type OwnActReceipt, OwnActs, type OwnActsHost, type Removable } from "./own-acts.ts";

const NOW = Date.UTC(2026, 10, 14, 10, 0);
const DAY = 86_400_000;

function reminders(): Removable[] {
  return [
    { id: "r1", text: "call Sam", at: NOW + DAY, zone: "UTC" },
    { id: "r2", text: "dentist at 3", at: NOW + 2 * DAY, zone: "UTC" },
    { id: "r3", text: "pick up the dentist forms", at: NOW + 3 * DAY, zone: "UTC" },
  ];
}

function rig(saidBy: Record<number, string>, kept: { remind?: Removable[]; todo?: Removable[]; note?: Removable[] } = {}, over: Partial<OwnActsHost> = {}) {
  const clock = { now: NOW };
  const held = new Map<string, unknown>();
  const stores: Record<RemovalKind, Removable[]> = {
    note: kept.note ?? [],
    remind: kept.remind ?? reminders(),
    todo: kept.todo ?? [
      { id: "t1", text: "sort out the Telnyx number" },
      { id: "t2", text: "renew the registration" },
    ],
  };
  const removed: string[] = [];
  const logged: { event: string; fields: unknown }[] = [];
  const offers = new Offers({ get: (key) => held.get(key), put: (key, value) => void held.set(key, value) }, () => NOW);
  const parts: OwnActsHost = {
    kv: { get: (key) => held.get(key), put: (key, value) => void held.set(key, value) },
    said: async (seq) => (saidBy[seq] === undefined ? undefined : { body: saidBy[seq], thread: undefined }),
    thread: () => undefined,
    turning: () => true,
    command: async () => ({ text: "" }),
    clock: (at) => ({ date: new Date(at).toISOString().slice(0, 10), time: new Date(at).toISOString().slice(11, 16) }),
    now: () => clock.now,
    run: () => "started",
    turnId: () => "t1",
    instant: (date, time) => ({ at: Date.parse(`${date}T${time}:00Z`), zone: "UTC" }),
    offers,
    previousSaid: async () => undefined,
    removables: async (what) => [...stores[what]],
    remove: async (what, id) => {
      const at = stores[what].findIndex((each) => each.id === id);
      if (at < 0) {
        return "gone";
      }
      stores[what].splice(at, 1);
      removed.push(id);
      return "removed";
    },
    log: (event, fields) => void logged.push({ event, fields }),
    ...over,
  };
  const acts = new OwnActs(parts);
  const remove = (what: RemovalKind, words: string): OwnAct => ({ kind: "remove", index: 0, what, words });
  return { acts, stores, removed, logged, remove, clock, held };
}

const said = (receipt: OwnActReceipt | undefined): string | undefined => (receipt === undefined ? undefined : receiptText(receipt, "UTC"));
const ALL_TODOS_ASKED = "Remove all 2 items from your list?";

describe("a named removal", () => {
  it("'Delete the reminder to call Sam' removes exactly that one, and the receipt says so in code's words", async () => {
    const { acts, stores, removed, remove } = rig({ 7: "Delete the reminder to call Sam" });
    const receipt = await acts.execute([7], remove("remind", "to call Sam"));
    expect(receipt).toMatchObject({ kind: "remove", outcome: "ran" });
    expect(said(receipt)).toBe('Cancelled your reminder: "call Sam".');
    expect(removed).toEqual(["r1"]);
    expect(stores.remind.map((each) => each.id)).toEqual(["r2", "r3"]);
  });

  it("removes a named to-do and says it in the list's words", async () => {
    const { acts, removed, remove } = rig({ 7: "Remove the Telnyx to-do" });
    const receipt = await acts.execute([7], remove("todo", "Telnyx"));
    expect(said(receipt)).toBe('Removed from your list: "sort out the Telnyx number".');
    expect(removed).toEqual(["t1"]);
  });

  it("'Cancel my dentist reminder' with two dentist reminders lists both and removes none", async () => {
    const { acts, removed, stores, remove } = rig({ 7: "Cancel my dentist reminder" });
    const receipt = await acts.execute([7], remove("remind", "dentist"));
    expect(receipt).toMatchObject({ outcome: "refused", code: "which" });
    expect(said(receipt)).toBe(
      [
        "Which reminder do you mean?",
        "1. Monday 16 November, 10 am: dentist at 3",
        "2. Tuesday 17 November, 10 am: pick up the dentist forms",
        "Reply with its number, or say all to take every one off.",
      ].join("\n"),
    );
    expect(removed).toEqual([]);
    expect(stores.remind).toHaveLength(3);
  });

  it("the removal's own words name no item: 'dentist reminder' is 'dentist', and 'all my reminders' or 'remind me' name none, which is the turn's model's to pick by id", async () => {
    const dentist = rig({ 7: "Cancel my dentist reminder" });
    const listed = await dentist.acts.execute([7], dentist.remove("remind", "my dentist reminder"));
    expect(said(listed)?.split("\n")[0]).toBe("Which reminder do you mean?");
    expect(dentist.removed).toEqual([]);
    const all = rig({ 7: "Delete all my reminders" });
    expect(await all.acts.execute([7], all.remove("remind", "all my reminders"))).toMatchObject({ outcome: "refused", code: "model_picks" });
    expect(all.removed).toEqual([]);
    const dont = rig({ 7: "Don't remind me" });
    const asked = await dont.acts.execute([7], dont.remove("remind", "remind me"));
    expect(said(asked)).toBeUndefined();
    expect(dont.removed).toEqual([]);
    const named = rig({ 7: "Delete the reminder to call Sam" });
    expect(said(await named.acts.execute([7], named.remove("remind", "the reminder to call Sam")))).toBe('Cancelled your reminder: "call Sam".');
    expect(named.removed).toEqual(["r1"]);
  });

  it("words that match no reminder list none and remove none: the turn's model picks by id", async () => {
    const { acts, removed, remove } = rig({ 7: "Cancel my gym reminder" });
    const receipt = await acts.execute([7], remove("remind", "gym"));
    expect(receipt).toMatchObject({ outcome: "refused", code: "model_picks" });
    expect(said(receipt)).toBeUndefined();
    expect(removed).toEqual([]);
  });

  it("'Don't remind me' names nothing: code lists nothing and removes none, whatever the call said", async () => {
    const { acts, removed, stores, remove } = rig({ 7: "Don't remind me" });
    const receipt = await acts.execute([7], remove("remind", ""));
    expect(receipt).toMatchObject({ outcome: "refused", code: "model_picks" });
    expect(said(receipt)).toBeUndefined();
    expect(removed).toEqual([]);
    expect(stores.remind).toHaveLength(3);
    // words of no weight ("it", "me") name nothing either
    const small = rig({ 7: "Delete the reminder, please" });
    expect(await small.acts.execute([7], small.remove("remind", "it"))).toMatchObject({ code: "model_picks" });
  });

  it("words that are not theirs remove nothing in code, and a reminder's are the turn's model's to pick; a reminder's removal is the plan's reading of their message, a to-do's still opens one", async () => {
    const other = rig({ 7: "Delete the reminder to call Sam" });
    expect(await other.acts.execute([7], other.remove("remind", "call Lena"))).toMatchObject({ outcome: "refused", code: "model_picks" });
    // a to-do's removal their message does not open (no to-do is named in it) stays code's own line, as before
    expect(await other.acts.execute([7], other.remove("todo", "call Sam"))).toMatchObject({ outcome: "refused", code: "not_asked" });
    expect(other.removed).toEqual([]);
    // no pattern over the message decides a reminder's removal: the plan read it, and its words are theirs
    const read = rig({ 7: "Sam called, so the call Sam one can go" });
    expect(await read.acts.execute([7], read.remove("remind", "call Sam"))).toMatchObject({ outcome: "ran" });
    expect(read.removed).toEqual(["r1"]);
  });

  it("'Cancel the to-do and the task' names no single item, so the list is shown", async () => {
    const { acts, removed, remove } = rig({ 7: "Cancel the to-do and the task" });
    const receipt = await acts.execute([7], remove("todo", ""));
    expect(said(receipt)?.split("\n")[0]).toBe("Which item do you mean?");
    expect(removed).toEqual([]);
  });

  it("nothing kept says so and removes nothing", async () => {
    const { acts, remove } = rig({ 7: "Delete my reminders" }, { remind: [] });
    expect(said(await acts.execute([7], remove("remind", "")))).toBe("You have no reminders.");
  });
});

describe("all of them asks first", () => {
  it("'Delete all my to-dos' asks, and a plain yes is left to the turn's model: code removes none", async () => {
    const { acts, removed, stores, remove } = rig({ 7: "Delete all my to-dos", 8: "Yes please" });
    const asked = await acts.execute([7], remove("todo", ""));
    expect(said(asked)).toBe(ALL_TODOS_ASKED);
    expect(removed).toEqual([]);
    // whether the reply confirms the "all?" is the turn's model's to read: code takes nothing off for it
    expect(await acts.answerOffer([8])).toBeUndefined();
    expect(removed).toEqual([]);
    expect(stores.todo.map((each) => each.id).sort()).toEqual(["t1", "t2"]);
  });

  it("'Clear my to-dos' then 'Yes please' removes none here", async () => {
    const { acts, stores, remove } = rig({ 7: "Clear my to-dos", 8: "Yes please" });
    expect(said(await acts.execute([7], remove("todo", "")))).toBe(ALL_TODOS_ASKED);
    expect(await acts.answerOffer([8])).toBeUndefined();
    expect(stores.todo).not.toEqual([]);
  });

  it("'Delete all my reminders' is no code question: the turn's model reads it and cancels by id", async () => {
    const { acts, removed, remove } = rig({ 7: "Delete all my reminders", 8: "Yes please" });
    expect(await acts.execute([7], remove("remind", ""))).toMatchObject({ outcome: "refused", code: "model_picks" });
    expect(await acts.answerOffer([8])).toBeUndefined();
    expect(removed).toEqual([]);
  });

  it("a no or any other message removes none in code", async () => {
    const no = rig({ 7: "Delete all my to-dos", 8: "No thanks" });
    await no.acts.execute([7], no.remove("todo", ""));
    expect(await no.acts.answerOffer([8])).toBeUndefined();
    expect(no.removed).toEqual([]);
    const other = rig({ 7: "Delete all my to-dos", 8: "What's the weather?", 9: "Yes" });
    await other.acts.execute([7], other.remove("todo", ""));
    expect(await other.acts.answerOffer([8])).toBeUndefined();
    // the question lapsed with that message: a later yes answers nothing of it
    expect(await other.acts.answerOffer([9])).toBeUndefined();
    expect(other.removed).toEqual([]);
  });

  it("a yes or an 'all' to a which-one list takes nothing in code and is the turn's model's; a number takes that one", async () => {
    const yes = rig({ 7: "Cancel my dentist reminder", 8: "Yes" });
    await yes.acts.execute([7], yes.remove("remind", "dentist"));
    // a reply that picks no row lapses the question to the turn's model: nothing is taken here
    expect(await yes.acts.answerOffer([8])).toBeUndefined();
    expect(yes.removed).toEqual([]);
    const pick = rig({ 7: "Cancel my dentist reminder", 8: "2" });
    await pick.acts.execute([7], pick.remove("remind", "dentist"));
    expect(said(await pick.acts.answerOffer([8]))).toBe('Cancelled your reminder: "pick up the dentist forms".');
    expect(pick.removed).toEqual(["r3"]);
    const everything = rig({ 7: "Cancel my dentist reminder", 8: "all", 9: "yes" });
    await everything.acts.execute([7], everything.remove("remind", "dentist"));
    expect(await everything.acts.answerOffer([8])).toBeUndefined();
    expect(everything.removed).toEqual([]);
    expect(await everything.acts.answerOffer([9])).toBeUndefined();
    expect(everything.removed).toEqual([]);
  });

  it("a question waits an hour at most", async () => {
    const late = rig({ 7: "Delete all my to-dos", 8: "Yes" });
    await late.acts.execute([7], late.remove("todo", ""));
    late.clock.now += 3_600_001;
    expect(await late.acts.answerOffer([8])).toBeUndefined();
    expect(late.removed).toEqual([]);
  });
});

describe("the words code says", () => {
  it("never holds a dash, a model's word or one of the banned words, whatever the state", async () => {
    const lines: string[] = [];
    for (const setup of [
      { said: "Delete the reminder to call Sam", words: "call Sam", what: "remind" as const },
      { said: "Cancel my dentist reminder", words: "dentist", what: "remind" as const },
      { said: "Cancel my 3pm", words: "3pm", what: "remind" as const },
      { said: "Remove the gym to-do", words: "gym", what: "todo" as const },
      { said: "Remove the Telnyx to-do", words: "Telnyx", what: "todo" as const },
      { said: "Remove all my to-dos", words: "", what: "todo" as const },
    ]) {
      const { acts, remove } = rig({ 7: setup.said });
      lines.push(said(await acts.execute([7], remove(setup.what, setup.words))) ?? "");
    }
    for (const line of lines) {
      expect(line).not.toBe("");
      expect(line).not.toMatch(/[–—]/u);
      expect(line).not.toMatch(/\b(agent|assistant|bot|worker)\b/iu);
      expect(line).not.toMatch(/sylo |--|\bid\b/u);
    }
  });
});

// A removal that names a time alone, or a note, is still code's own to answer.
const at3pm = (day: number, id: string, text: string): Removable => ({ id, text, at: Date.UTC(2026, 10, 14 + day, 15, 0), zone: "UTC" });

describe("a reminder named by its time alone", () => {
  it("P8-d: 'Cancel my 3pm' takes off the one reminder at 3 pm and says so", async () => {
    const { acts, removed, stores, remove } = rig(
      { 7: "Cancel my 3pm and remind me at 5 to call Mum" },
      { remind: [at3pm(0, "r1", "call Sam"), { id: "r2", text: "dentist", at: Date.UTC(2026, 10, 15, 10, 0), zone: "UTC" }] },
    );
    const receipt = await acts.execute([7], remove("remind", "3pm"));
    expect(receipt).toMatchObject({ kind: "remove", outcome: "ran" });
    expect(said(receipt)).toBe('Cancelled your reminder: "call Sam".');
    expect(removed).toEqual(["r1"]);
    expect(stores.remind.map((each) => each.id)).toEqual(["r2"]);
  });

  it("a 12-hour time without am or pm ('the 7:30 one') is either half of the day: the 7:30 pm reminder is the one removed", async () => {
    const evening = { id: "r1", text: "call the bank", at: Date.UTC(2026, 10, 15, 19, 30), zone: "UTC" };
    const { acts, removed, remove } = rig({ 7: "cancel the 7:30 one" }, { remind: [evening, at3pm(0, "r2", "call Sam")] });
    const receipt = await acts.execute([7], remove("remind", "7:30"));
    expect(receipt).toMatchObject({ kind: "remove", outcome: "ran" });
    expect(said(receipt)).toBe('Cancelled your reminder: "call the bank".');
    expect(removed).toEqual(["r1"]);
    // a leading zero is a 24-hour clock: "07:30" is the morning only, and the evening reminder stays
    const morning = rig({ 7: "cancel the 07:30 one" }, { remind: [evening] });
    expect(await morning.acts.execute([7], morning.remove("remind", "07:30"))).toMatchObject({ kind: "remove", outcome: "refused" });
    expect(morning.removed).toEqual([]);
  });

  it("G12-d: a time alone matches by time of day on any day: the 3 pm reminder tomorrow is the one removed", async () => {
    const { acts, removed, remove } = rig({ 7: "Cancel my 3pm and remind me at 5 to call Mum" }, { remind: [at3pm(1, "r2", "call the bank")] });
    const receipt = await acts.execute([7], remove("remind", "3pm"));
    expect(receipt).toMatchObject({ kind: "remove", outcome: "ran" });
    expect(said(receipt)).toBe('Cancelled your reminder: "call the bank".');
    expect(removed).toEqual(["r2"]);
  });

  it("P8-d, G12-d: two reminders at 3 pm, on one day or on two, list both by day and time and remove none", async () => {
    for (const [first, second] of [
      [0, 0],
      [0, 1],
    ] as const) {
      const { acts, removed, remove } = rig({ 7: "Cancel my 3pm" }, { remind: [at3pm(first, "r1", "call Sam"), at3pm(second, "r2", "call Lena")] });
      const receipt = await acts.execute([7], remove("remind", "3pm"));
      expect(receipt).toMatchObject({ outcome: "refused", code: "which" });
      expect(said(receipt)?.split("\n")).toHaveLength(4);
      expect(said(receipt)).toContain("3 pm");
      expect(removed).toEqual([]);
    }
  });

  it("G12-d: the day the plan gives ('tomorrow', as its date) narrows a time alone to that day", async () => {
    const { acts, removed } = rig({ 7: "Cancel my 3pm tomorrow" }, { remind: [at3pm(0, "r1", "call Sam"), at3pm(1, "r2", "call Lena")] });
    expect(said(await acts.execute([7], { kind: "remove", index: 0, what: "remind", words: "my 3pm", date: "2026-11-15" }))).toBe(
      'Cancelled your reminder: "call Lena".',
    );
    expect(removed).toEqual(["r2"]);
  });

  it("G12-d: code reads no day from the words: a day word the plan left in them is words that name no reminder, which the turn's model picks by id", async () => {
    const { acts, removed, remove } = rig({ 7: "Cancel my 3pm tomorrow" }, { remind: [at3pm(0, "r1", "call Sam"), at3pm(1, "r2", "call Lena")] });
    expect(await acts.execute([7], remove("remind", "my 3pm tomorrow"))).toMatchObject({ outcome: "refused", code: "model_picks" });
    expect(removed).toEqual([]);
  });

  it("G12-d: no reminder at that time on any day is code's one line, never the turn's model, and nothing is removed", async () => {
    const { acts, removed, remove } = rig({ 7: "Cancel my 3pm" }, { remind: [{ id: "r2", text: "dentist", at: Date.UTC(2026, 10, 15, 10, 0), zone: "UTC" }] });
    const receipt = await acts.execute([7], remove("remind", "3pm"));
    expect(receipt).toMatchObject({ outcome: "refused" });
    expect(said(receipt)).toBe("Not changed: no reminder at 3 pm.");
    expect(removed).toEqual([]);
  });

  it("the time is the plan's words, never a pattern over the message: a time their message does not hold removes nothing in code, and the turn's model picks", async () => {
    const { acts, removed, remove } = rig({ 7: "Cancel the one at five" }, { remind: [at3pm(0, "r1", "call Sam")] });
    const receipt = await acts.execute([7], remove("remind", "3pm"));
    expect(receipt).toMatchObject({ outcome: "refused", code: "model_picks" });
    expect(said(receipt)).toBeUndefined();
    expect(removed).toEqual([]);
  });
});

const notes = (): Removable[] => [
  { id: "22", note: 22, text: "Sam is vegetarian" },
  { id: "19", note: 19, text: "dentist next Tuesday at 2 pm" },
];

describe("a note's removal", () => {
  it("'Delete the old note' with exactly one note kept removes that one, and a named word no note holds still removes none", async () => {
    const one = rig(
      { 7: "Delete the old note and remind me at 9 to water the plants" },
      { note: [{ id: "19", note: 19, text: "the boiler was serviced in March" }] },
    );
    expect(said(await one.acts.execute([7], one.remove("note", "the old note")))).toBe('Removed "the boiler was serviced in March".');
    expect(one.removed).toEqual(["19"]);
    for (const words of ["the note", "that note", "my last note", "the previous note", "the oldest note"]) {
      const sole = rig({ 7: `Delete ${words}` }, { note: [{ id: "19", note: 19, text: "the boiler was serviced in March" }] });
      expect(said(await sole.acts.execute([7], sole.remove("note", words))), words).toBe('Removed "the boiler was serviced in March".');
    }
    const other = rig({ 7: "Delete the plumber note" }, { note: [{ id: "19", note: 19, text: "the boiler was serviced in March" }] });
    expect(said(await other.acts.execute([7], other.remove("note", "the plumber note")))?.split("\n")[0]).toBe(
      "None of your notes match that, so nothing was removed.",
    );
    expect(other.removed).toEqual([]);
  });

  it("a removal whose intake words name nothing reads the person's own message: 'forget my dog' removes the dog note and no other", async () => {
    const held = [
      { id: "19", note: 19, text: "The person's locker is A4." },
      { id: "20", note: 20, text: "The person's dog is named Biscuit." },
    ];
    const dog = rig({ 7: "forget my dog" }, { note: held });
    expect(said(await dog.acts.execute([7], dog.remove("note", "")))).toBe('Removed "The person\'s dog is named Biscuit.".');
    expect(dog.removed).toEqual(["20"]);
    // a message that names nothing either, or only "something", still lists and removes none
    const nothing = rig({ 7: "forget something" }, { note: held });
    expect(await nothing.acts.execute([7], nothing.remove("note", ""))).toMatchObject({ outcome: "refused", code: "which" });
    expect(nothing.removed).toEqual([]);
  });

  it("a private note is the person's own: the only one kept is found and removed, with a receipt that holds none of its words", async () => {
    const priv: Removable = { id: "19", note: 19, text: "dentist next Tuesday at 2 pm", private: true, from: NOW };
    const sole = rig({ 7: "Delete the old note" }, { note: [priv] });
    const receipt = await sole.acts.execute([7], sole.remove("note", "the old note"));
    expect(said(receipt)).toBe("Removed a private note from Saturday 14 November.");
    expect(JSON.stringify(receipt)).not.toContain("Tuesday");
    expect(sole.removed).toEqual(["19"]);
    const mixed = rig({ 7: "Delete the old note" }, { note: [priv, { id: "22", note: 22, text: "Sam is vegetarian" }] });
    const listed = said(await mixed.acts.execute([7], mixed.remove("note", "the old note")));
    // two notes are kept, so "the old note" is no one of them: the question names the private one by its day, never its words
    expect(listed).toBe('Which one: a private note from Saturday 14 November or "Sam is vegetarian"?');
    expect(mixed.removed).toEqual([]);
  });

  it("two private dentist notes ask which, masked; the answer 20 removes #20 and only #20", async () => {
    const dentists = (): Removable[] => [
      { id: "20", note: 20, text: "dentist appointment Tuesday 2 pm", private: true, from: NOW },
      { id: "19", note: 19, text: "the dentist is on Tuesday at 2 pm", private: true, from: NOW - DAY },
    ];
    const rigged = rig({ 7: "Delete the dentist note", 8: "20" }, { note: dentists() });
    const asked = await rigged.acts.execute([7], rigged.remove("note", "the dentist note"));
    expect(asked).toMatchObject({ outcome: "refused", code: "which" });
    expect(said(asked)).toBe("Which one: a private note from Saturday 14 November or a private note from Friday 13 November?");
    expect(JSON.stringify([asked, ...rigged.held.values()])).not.toContain("Tuesday");
    expect(rigged.removed).toEqual([]);
    expect(said(await rigged.acts.answerOffer([8]))).toBe("Removed a private note from Saturday 14 November.");
    expect(rigged.removed).toEqual(["20"]);
    expect(rigged.stores.note.map((row) => row.id)).toEqual(["19"]);
  });

  it("12n defect 1: starter notes are no candidates for 'the old note': one own note among them is removed, two own notes ask which", async () => {
    const starters = (): Removable[] =>
      Array.from({ length: 16 }, (_, at) => ({ id: String(at + 1), note: at + 1, text: `starter note ${at + 1}`, starter: true as const }));
    const mine = { id: "19", note: 19, text: "call the plumber about the sink" };
    const one = rig({ 7: "Delete the old note and remind me at 9 to water the plants" }, { note: [...starters(), mine] });
    expect(said(await one.acts.execute([7], one.remove("note", "the old note")))).toBe('Removed "call the plumber about the sink".');
    expect(one.removed).toEqual(["19"]);
    const two = rig({ 7: "Delete the old note" }, { note: [...starters(), mine, { id: "20", note: 20, text: "buy stamps" }] });
    const asked = await two.acts.execute([7], two.remove("note", "the old note"));
    expect(asked).toMatchObject({ outcome: "refused", code: "which" });
    expect(two.removed).toEqual([]);
    // a number still reaches a starter note
    const byNumber = rig({ 7: "Delete note #3" }, { note: [...starters(), mine] });
    expect(said(await byNumber.acts.execute([7], byNumber.remove("note", "note #3")))).toBe('Removed "starter note 3".');
  });

  it("12o defect 2: with 16 starters and two own notes, 'Delete the old note' lists exactly the two own notes", async () => {
    const starters: Removable[] = Array.from({ length: 16 }, (_, at) => ({
      id: String(at + 1),
      note: at + 1,
      text: `starter note ${at + 1}`,
      starter: true as const,
    }));
    const world = rig(
      { 7: "Delete the old note" },
      { note: [...starters, { id: "19", note: 19, text: "call the plumber" }, { id: "20", note: 20, text: "buy stamps" }] },
    );
    const asked = await world.acts.execute([7], world.remove("note", "the old note"));
    expect(said(asked)).toBe('Which one: "call the plumber" or "buy stamps"?');
    expect(said(asked)).not.toContain("starter");
  });

  it("12o defect 1: a state read keeps an 'all?' confirmation open, and the next yes is the turn's model's to read", async () => {
    const todos = rig({ 7: "Delete all my to-dos", 8: "What is on my list?", 9: "yes" });
    expect(said(await todos.acts.execute([7], todos.remove("todo", "")))).toBe("Remove all 2 items from your list?");
    expect(await todos.acts.answerOffer([8], true)).toBeUndefined();
    expect(await todos.acts.answerOffer([9])).toBeUndefined();
    expect(todos.removed).toEqual([]);
  });

  it("12n defect 2: 'all' said to a notes which-list lapses it to the turn's model, keeping no private note's words, and a yes after it takes nothing here", async () => {
    const dentists = (): Removable[] => [
      { id: "20", note: 20, text: "dentist appointment Tuesday 2 pm", private: true, from: NOW },
      { id: "19", note: 19, text: "the dentist is on Tuesday at 2 pm" },
    ];
    const rigged = rig({ 7: "Delete the dentist note", 8: "all", 9: "yes" }, { note: dentists() });
    await rigged.acts.execute([7], rigged.remove("note", "the dentist note"));
    const all = await rigged.acts.answerOffer([8]);
    expect(all).toBeUndefined();
    expect(JSON.stringify([...rigged.held.values()])).not.toContain("appointment Tuesday");
    expect(rigged.removed).toEqual([]);
    expect(await rigged.acts.answerOffer([9])).toBeUndefined();
    expect(rigged.removed).toEqual([]);
  });

  it("one private dentist note beside one that is plain still asks which, and removes nothing until it is answered", async () => {
    const mixed = rig(
      { 7: "Delete the dentist note", 8: "19" },
      {
        note: [
          { id: "20", note: 20, text: "dentist appointment Tuesday 2 pm" },
          { id: "19", note: 19, text: "the dentist is on Tuesday at 2 pm", private: true, from: NOW },
        ],
      },
    );
    const asked = await mixed.acts.execute([7], mixed.remove("note", "the dentist note"));
    expect(asked).toMatchObject({ outcome: "refused", code: "which" });
    expect(said(asked)).toBe('Which one: "dentist appointment Tuesday 2 pm" or a private note from Saturday 14 November?');
    expect(mixed.removed).toEqual([]);
    expect(said(await mixed.acts.answerOffer([8]))).toBe("Removed a private note from Saturday 14 November.");
    expect(mixed.removed).toEqual(["19"]);
  });

  it("one private dentist note named by its words is removed, with a receipt that does not reveal its words", async () => {
    const one = rig({ 7: "Delete the dentist note" }, { note: [{ id: "19", note: 19, text: "the dentist is on Tuesday at 2 pm", private: true, from: NOW }] });
    const receipt = await one.acts.execute([7], one.remove("note", "the dentist note"));
    expect(receipt).toMatchObject({ kind: "remove", outcome: "ran" });
    expect(said(receipt)).toBe("Removed a private note from Saturday 14 November.");
    expect(JSON.stringify(receipt)).not.toContain("Tuesday");
    expect(one.removed).toEqual(["19"]);
  });

  it("P8-e: 'Delete the old note' asks which by the notes' words and removes none", async () => {
    const { acts, removed, remove } = rig({ 7: "Delete the old note and remind me at 9 to water the plants" }, { note: notes() });
    const receipt = await acts.execute([7], remove("note", "the old note"));
    expect(receipt).toMatchObject({ outcome: "refused", code: "which" });
    expect(said(receipt)).toBe('Which one: "Sam is vegetarian" or "dentist next Tuesday at 2 pm"?');
    expect(removed).toEqual([]);
  });

  it("P8-e: 'Delete note #19' removes #19, and a number picked from the list removes that note", async () => {
    const one = rig({ 7: "Delete note #19" }, { note: notes() });
    expect(said(await one.acts.execute([7], one.remove("note", "")))).toBe('Removed "dentist next Tuesday at 2 pm".');
    expect(one.removed).toEqual(["19"]);
    const listed = rig({ 7: "Delete the old note", 8: "19" }, { note: notes() });
    await listed.acts.execute([7], listed.remove("note", ""));
    expect(said(await listed.acts.answerOffer([8]))).toBe('Removed "dentist next Tuesday at 2 pm".');
    expect(listed.removed).toEqual(["19"]);
  });

  it("a subject named with 'everything' is each note that holds it, up to three; more asks which, and nothing named is never all", async () => {
    const held = [
      { id: "19", note: 19, text: "Alex's friend Marco just moved to Turin and works at a bakery." },
      { id: "20", note: 20, text: "Marco's birthday is 9 October." },
      { id: "21", note: 21, text: "The person's locker is A4." },
    ];
    const marco = rig({ 7: "Marco and I had a huge falling out. forget everything you know about him please" }, { note: [...held] });
    expect((await marco.acts.execute([7], marco.remove("note", "Marco"))).outcome).toBe("ran");
    expect(marco.removed.sort()).toEqual(["19", "20"]);
    const plural = rig({ 7: "remove my notes about Marco" }, { note: [...held] });
    await plural.acts.execute([7], plural.remove("note", "Marco"));
    expect(plural.removed.sort()).toEqual(["19", "20"]);
    // Without "everything", two notes that hold the words still ask which.
    const one = rig({ 7: "forget the Marco note" }, { note: [...held] });
    expect(await one.acts.execute([7], one.remove("note", "Marco"))).toMatchObject({ outcome: "refused", code: "which" });
    expect(one.removed).toEqual([]);
    // Past three, the list asks: "all" said to it then asks to confirm.
    const many = [1, 2, 3, 4].map((n) => ({ id: String(30 + n), note: 30 + n, text: `Marco detail ${n}` }));
    const crowd = rig({ 7: "forget everything about Marco" }, { note: many });
    expect(await crowd.acts.execute([7], crowd.remove("note", "Marco"))).toMatchObject({ outcome: "refused", code: "which" });
    expect(crowd.removed).toEqual([]);
  });

  it("a pronoun ('about him') means the one name in their message that their notes hold", async () => {
    const held = () => [
      { id: "19", note: 19, text: "Alex's friend Marco just moved to Turin and works at a bakery." },
      { id: "20", note: 20, text: "Marco's birthday is 9 October." },
      { id: "21", note: 21, text: "The person's locker is A4." },
    ];
    // The local bench, 2026-11-23: intake's words were the pronoun, and the reply was "none match" with two notes on Marco.
    const marco = rig({ 7: "Marco and I had a huge falling out. forget everything you know about him please" }, { note: held() });
    expect((await marco.acts.execute([7], marco.remove("note", "everything you know about him"))).outcome).toBe("ran");
    expect(marco.removed.sort()).toEqual(["19", "20"]);
    // Two names their notes hold: which one is not guessed.
    const two = rig({ 7: "Marco and Turin, forget everything you know about him" }, { note: held() });
    expect((await two.acts.execute([7], two.remove("note", "him"))).outcome).toBe("refused");
    expect(two.removed).toEqual([]);
  });

  it("a word the closed list reads as the note's own word names it: 'the salary bit' is the note on what they earn (the local bench, 2026-11-23)", async () => {
    const held = () => [
      { id: "19", note: 19, text: "Alex is a senior product designer at Kestrel." },
      { id: "20", note: 20, text: "Alex earns £74k." },
    ];
    const salary = rig({ 7: "actually forget the salary bit, keep the job title" }, { note: held() });
    expect(said(await salary.acts.execute([7], salary.remove("note", "the salary bit")))).toBe('Removed "Alex earns £74k.".');
    expect(salary.removed).toEqual(["20"]);
    const address = rig({ 7: "forget my address" }, { note: [{ id: "21", note: 21, text: "Alex lives at 12 Elm Street." }, ...held()] });
    await address.acts.execute([7], address.remove("note", "my address"));
    expect(address.removed).toEqual(["21"]);
  });

  it("words no note holds offer the notes nearest in meaning, and take none off until one is picked", async () => {
    const held = () => [
      { id: "19", note: 19, text: "Alex is a senior product designer at Kestrel." },
      { id: "20", note: 20, text: "Alex earns £74k." },
    ];
    const job = rig({ 7: "actually forget the work stuff, keep the money" }, { note: held() }, { nearNotes: async () => [19] });
    const receipt = await job.acts.execute([7], job.remove("note", "the work stuff"));
    expect(receipt).toMatchObject({ outcome: "refused", code: "which" });
    expect(said(receipt)).toContain("Kestrel");
    expect(said(receipt)).not.toContain("£74k");
    expect(job.removed).toEqual([]);
    // With nothing near in meaning, or no meaning to read, it says none match, as before.
    const none = rig({ 7: "forget the work stuff" }, { note: held() }, { nearNotes: async () => [] });
    expect(said(await none.acts.execute([7], none.remove("note", "the work stuff")))?.split("\n")[0]).toBe(
      "None of your notes match that, so nothing was removed.",
    );
    const words = rig({ 7: "forget the work stuff" }, { note: held() });
    expect(said(await words.acts.execute([7], words.remove("note", "the work stuff")))?.split("\n")[0]).toBe(
      "None of your notes match that, so nothing was removed.",
    );
  });

  it("a note's removal never means all: 'Delete all my notes' lists them and takes none off", async () => {
    const { acts, removed, remove } = rig({ 7: "Delete all my notes" }, { note: notes() });
    expect(await acts.execute([7], remove("note", ""))).toMatchObject({ outcome: "refused", code: "which" });
    expect(removed).toEqual([]);
  });

  it("a number no note has lists them and says none matched; no notes says so", async () => {
    const { acts, removed, remove } = rig({ 7: "Delete note 5" }, { note: notes() });
    expect(said(await acts.execute([7], remove("note", "")))).toBe(
      'None of your notes match that. Did you mean "Sam is vegetarian" or "dentist next Tuesday at 2 pm"?',
    );
    expect(removed).toEqual([]);
    const none = rig({ 7: "Delete note 5" }, { note: [] });
    expect(said(await none.acts.execute([7], none.remove("note", "")))).toBe("You have no notes.");
  });

  it("a forget that matches none offers only their own notes that are close, at most three, and nothing when none is close", async () => {
    const mine: Removable[] = [
      { id: "30", note: 30, text: "The person's favourite cake is lemon drizzle." },
      { id: "31", note: 31, text: "The person's favourite tea is oolong." },
      { id: "32", note: 32, text: "The person's favourite film is Heat." },
      { id: "33", note: 33, text: "The person's favourite colour is green." },
      { id: "10", note: 10, text: "You named your Sylo and chose how it looks.", starter: true },
      { id: "11", note: 11, text: "Your Sylo hatched on Nov 13, 2026.", starter: true },
    ];
    const close = rig({ 7: "forget what I told you about my favourites" }, { note: mine });
    const first = said(await close.acts.execute([7], close.remove("note", "what I told you about my favourites")));
    expect(first).toBe(
      'None of your notes match that. Did you mean "The person\'s favourite cake is lemon drizzle.", "The person\'s favourite tea is oolong." or "The person\'s favourite film is Heat."?',
    );
    expect(first).not.toMatch(/Sylo hatched|named your Sylo/u);
    expect(close.removed).toEqual([]);
    const far = rig({ 7: "forget the plumber note" }, { note: mine });
    expect(said(await far.acts.execute([7], far.remove("note", "the plumber note")))).toBe("None of your notes match that, so nothing was removed.");
  });

  it("a note removal whose words do not open a removal of notes removes nothing", async () => {
    const { acts, removed, remove } = rig({ 7: "I wrote a note about it" }, { note: notes() });
    expect(await acts.execute([7], remove("note", ""))).toMatchObject({ outcome: "refused", code: "not_asked" });
    expect(removed).toEqual([]);
  });
});

// The answer in words: "the Monday one" is resolved by code against the listed rows' own day, date, time and title words.
describe("a which-one list answered in words", () => {
  const two = (): Removable[] => [
    { id: "d1", text: "dentist", at: Date.UTC(2026, 10, 16, 15, 0), zone: "UTC" },
    { id: "d2", text: "dentist forms", at: Date.UTC(2026, 10, 18, 9, 0), zone: "UTC" },
    { id: "d3", text: "dentist", at: Date.UTC(2026, 10, 18, 15, 0), zone: "UTC" },
  ];
  const ask = async (answer: string, kept: Removable[] = two()) => {
    const world = rig({ 7: "Cancel my dentist reminder", 8: answer }, { remind: kept });
    await world.acts.execute([7], world.remove("remind", "dentist"));
    return { ...world, receipt: await world.acts.answerOffer([8]) };
  };

  it("the day names exactly one: 'the Monday one' removes that one and says so in code's words", async () => {
    const { receipt, removed } = await ask("the Monday one");
    expect(said(receipt)).toBe('Cancelled your reminder: "dentist".');
    expect(removed).toEqual(["d1"]);
  });

  it("a date, a month, a time or a title word names one, each read against the rows' own fields", async () => {
    for (const [answer, id] of [
      ["Monday", "d1"],
      ["the Monday one, please", "d1"],
      ["the 16th", "d1"],
      ["16 November", "d1"],
      ["Mon", "d1"],
      ["the forms one", "d2"],
      ["the 9 am", "d2"],
      ["Wednesday at 3pm", "d3"],
      ["the one at 15:00 on the 18th", "d3"],
    ] as const) {
      const { removed } = await ask(answer);
      expect({ answer, removed }).toEqual({ answer, removed: [id] });
    }
  });

  it("'today' and 'tomorrow' are read with the real clock, so they move with it", async () => {
    const kept = [
      { id: "t1", text: "dentist", at: Date.UTC(2026, 10, 14, 15, 0), zone: "UTC" },
      { id: "t2", text: "dentist", at: Date.UTC(2026, 10, 15, 15, 0), zone: "UTC" },
    ];
    expect((await ask("tomorrow", kept)).removed).toEqual(["t2"]);
    expect((await ask("the one today", kept)).removed).toEqual(["t1"]);
  });

  it("several match: nothing is removed and code lists the ones that match, the question still open", async () => {
    const world = await ask("the Wednesday one");
    expect(world.removed).toEqual([]);
    expect(said(world.receipt)).toBe(
      [
        "Which reminder do you mean?",
        "1. Wednesday 18 November, 9 am: dentist forms",
        "2. Wednesday 18 November, 3 pm: dentist",
        "Reply with its number, or say all to take every one off.",
      ].join("\n"),
    );
    // the narrowed list is the open question: its number and a word each take one off
    const again = rig({ 7: "Cancel my dentist reminder", 8: "the Wednesday one", 9: "the 3 pm one" }, { remind: two() });
    await again.acts.execute([7], again.remove("remind", "dentist"));
    await again.acts.answerOffer([8]);
    expect(said(await again.acts.answerOffer([9]))).toBe('Cancelled your reminder: "dentist".');
    expect(again.removed).toEqual(["d3"]);
  });

  it("none match: nothing is removed, code says none matched and lists all of them again", async () => {
    const world = await ask("the Friday one");
    expect(world.removed).toEqual([]);
    expect(said(world.receipt)?.split("\n")[0]).toBe("None of your reminders match that. Which one do you mean?");
    expect(said(world.receipt)?.split("\n")).toHaveLength(5);
    expect(world.logged.some((each) => JSON.stringify(each.fields).includes("removal_lapsed"))).toBe(false);
  });

  it("a clearly unrelated message lets the question lapse silently and removes nothing", async () => {
    for (const answer of ["what time is it?", "what is the weather on Monday morning, and will it rain in the afternoon too"]) {
      const world = await ask(answer);
      expect(world.receipt).toBeUndefined();
      expect(world.removed).toEqual([]);
      expect(world.logged.some((each) => JSON.stringify(each.fields).includes("removal_lapsed"))).toBe(true);
    }
    // a short answer that picks no row lapses too: the turn's model reads it
    for (const answer of ["thanks", "the one", "that one please"]) {
      const world = await ask(answer);
      expect(world.receipt).toBeUndefined();
      expect(world.removed).toEqual([]);
    }
  });

  // The open list holds every reminder: each holds the word the removal names ("errand").
  const askAll = async (answer: string, kept: Removable[]) => {
    const world = rig({ 7: "Cancel my errand reminder", 8: answer }, { remind: kept.map((each) => ({ ...each, text: `${each.text} errand` })) });
    await world.acts.execute([7], world.remove("remind", "errand"));
    return { ...world, receipt: await world.acts.answerOffer([8]) };
  };

  // The words-answer removes data, so it is strict: a message with a negation or an act of its own is no answer, and the pending removal lapses silently (the message is the turn's own).
  it("a message that is not an answer removes nothing: a new ask, a negation, a question, a cancel of its own", async () => {
    const kept = [
      { id: "s1", text: "call Sam", at: Date.UTC(2026, 10, 16, 15, 0), zone: "UTC" },
      { id: "s2", text: "call Sam", at: Date.UTC(2026, 10, 18, 15, 0), zone: "UTC" },
      { id: "s3", text: "dentist", at: Date.UTC(2026, 10, 15, 15, 0), zone: "UTC" },
    ];
    for (const answer of ["Remind me to call Sam on Monday", "don't cancel the dentist one", "what's the dentist at?", "no, cancel the dentist"]) {
      const world = await askAll(answer, kept);
      expect({ answer, removed: world.removed }).toEqual({ answer, removed: [] });
      expect({ answer, said: said(world.receipt) }).toEqual({ answer, said: undefined });
      expect(world.logged.some((each) => JSON.stringify(each.fields).includes("removal_lapsed"))).toBe(true);
    }
  });

  it("a reply that no listed title holds removes nothing: a 'no' picks no row", async () => {
    const kept = [
      { id: "c1", text: "send thanks to Ann", at: Date.UTC(2026, 10, 16, 15, 0), zone: "UTC" },
      { id: "c2", text: "yes to the lease", at: Date.UTC(2026, 10, 17, 15, 0), zone: "UTC" },
      { id: "c3", text: "what to bring to the party", at: Date.UTC(2026, 10, 18, 15, 0), zone: "UTC" },
    ];
    for (const answer of ["no"]) {
      const world = await askAll(answer, kept);
      expect({ answer, removed: world.removed }).toEqual({ answer, removed: [] });
    }
    // A title word that does tell the rows apart still answers when it is more than a chat word.
    expect((await askAll("the lease one", kept)).removed).toEqual(["c2"]);
  });

  it("'Thursday at 10' reads 10 as an hour, not the 10th, and takes the Thursday 10 am row off", async () => {
    const kept = [
      { id: "h1", text: "dentist", at: Date.UTC(2026, 10, 16, 15, 0), zone: "UTC" },
      { id: "h2", text: "dentist", at: Date.UTC(2026, 10, 19, 10, 0), zone: "UTC" },
      { id: "h3", text: "dentist", at: Date.UTC(2026, 10, 19, 15, 0), zone: "UTC" },
    ];
    for (const answer of ["Thursday at 10", "Thursday 10", "at 10", "the one at 10 on Thursday"]) {
      expect({ answer, removed: (await askAll(answer, kept)).removed }).toEqual({ answer, removed: ["h2"] });
    }
    expect((await askAll("Thursday at 3", kept)).removed).toEqual(["h3"]);
    expect((await askAll("the 16th", kept)).removed).toEqual(["h1"]);
  });

  it("a plain answer still removes: 'the Monday one' and 'Monday' take Monday off, 'the dentist' with two dentists asks again, 'all of them' lapses to the turn's model", async () => {
    const kept = [
      { id: "m1", text: "call Sam", at: Date.UTC(2026, 10, 16, 15, 0), zone: "UTC" },
      { id: "w1", text: "dentist", at: Date.UTC(2026, 10, 18, 15, 0), zone: "UTC" },
      { id: "w2", text: "dentist", at: Date.UTC(2026, 10, 19, 15, 0), zone: "UTC" },
    ];
    expect((await askAll("the Monday one", kept)).removed).toEqual(["m1"]);
    expect((await askAll("Monday", kept)).removed).toEqual(["m1"]);
    const both = await askAll("the dentist", kept);
    expect(both.removed).toEqual([]);
    expect(said(both.receipt)?.split("\n")[0]).toBe("Which reminder do you mean?");
    const all = await askAll("all of them", kept);
    expect(all.removed).toEqual([]);
    expect(all.receipt).toBeUndefined();
  });

  it("a replay of the answer says what it said, and removes nothing twice", async () => {
    const world = rig({ 7: "Cancel my dentist reminder", 8: "the Monday one" }, { remind: two() });
    await world.acts.execute([7], world.remove("remind", "dentist"));
    const first = await world.acts.answerOffer([8]);
    const again = await world.acts.answerOffer([8]);
    expect(said(again)).toBe(said(first));
    expect(world.removed).toEqual(["d1"]);
  });
});

// The rest: a to-do is ticked only by the person's own words naming it, a routine's run changes nothing that exists, and no model forgets a subject.
describe("the person's words name the item a model may tick or untick", () => {
  it("names it when every word that can name it is theirs, with its ending free", () => {
    expect(itemIsNamed("Renew passport", "mark renew passport as done")).toBe(true);
    expect(itemIsNamed("Finish the report", "I finished the report")).toBe(true);
    expect(itemIsNamed("sort out the Telnyx number", "tick off the telnyx number sort out")).toBe(true);
  });

  it("never names it for words of another item, or for no item at all", () => {
    expect(itemIsNamed("Renew passport", "mark call Sam as done")).toBe(false);
    expect(itemIsNamed("Renew passport", "renew my gym card")).toBe(false);
    expect(itemIsNamed("it", "it is done")).toBe(false);
    expect(itemIsNamed("Renew passport", "")).toBe(false);
  });
});

describe("a change that asked which is answered and made by code", () => {
  const two = (): Removable[] => [
    { id: "d1", text: "dentist", at: Date.UTC(2026, 10, 16, 15, 0), zone: "UTC" },
    { id: "d2", text: "dentist", at: Date.UTC(2026, 10, 19, 10, 0), zone: "UTC" },
    { id: "s1", text: "call Sam", at: Date.UTC(2026, 10, 17, 9, 0), zone: "UTC" },
  ];
  const move: OwnAct = { kind: "edit", index: 0, what: "remind", words: "dentist", to: { date: "2026-11-20", time: "10:00" } };
  /** A world whose edit desk records what it is asked, and whose later messages are `answers`. */
  const world = async (answers: Record<number, string>, kept: Removable[] = two()) => {
    const changed: { id: string; at: number | undefined; text: string | undefined }[] = [];
    const rigged = rig(
      { 7: "Move my dentist reminder to Friday", ...answers },
      { remind: kept },
      {
        edit: async (_what, id, change) => {
          changed.push({ id, at: change.at, text: change.text });
          return "edited";
        },
      },
    );
    const asked = await rigged.acts.execute([7], move);
    return { ...rigged, asked, changed };
  };

  it("the question lists them and asks for a number, and nothing is changed yet", async () => {
    const { asked, changed } = await world({});
    expect(asked).toMatchObject({ kind: "edit", outcome: "refused", code: "which" });
    expect(said(asked)).toBe(
      [
        "Which reminder do you mean?",
        "1. Monday 16 November, 3 pm: dentist",
        "2. Thursday 19 November, 10 am: dentist",
        "Nothing is changed yet. Reply with its number.",
      ].join("\n"),
    );
    expect(changed).toEqual([]);
  });

  it("'the Thursday one', 'Thursday at 10' and '2' each move exactly that reminder, in code's words, and no model is asked", async () => {
    for (const answer of ["the Thursday one", "Thursday at 10", "2", "the 19th", "the 10 am one"]) {
      const { acts, changed, removed } = await world({ 8: answer });
      const receipt = await acts.answerOffer([8]);
      expect({ answer, said: said(receipt), changed }).toEqual({
        answer,
        said: 'Moved your reminder "dentist" to Friday 20 November at 10 am.',
        changed: [{ id: "d2", at: Date.UTC(2026, 10, 20, 10, 0), text: undefined }],
      });
      expect(removed).toEqual([]);
    }
    const first = await world({ 8: "the Monday one" });
    expect(said(await first.acts.answerOffer([8]))).toBe('Moved your reminder "dentist" to Friday 20 November at 10 am.');
    expect(first.changed.map((each) => each.id)).toEqual(["d1"]);
  });

  it("a message that is no answer changes nothing: a negation, plain chat, an act of its own, an edit of its own, another word", async () => {
    for (const answer of ["not the Thursday one", "thanks", "Remind me to call Sam on Monday", "Move the Sam reminder to 10", "what is on my list?"]) {
      const { acts, changed, held } = await world({ 8: answer });
      const receipt = await acts.answerOffer([8]);
      expect({ answer, said: receipt === undefined ? undefined : said(receipt), changed }, answer).toEqual({ answer, said: undefined, changed: [] });
      expect(held.get("own.removal"), answer).toBeUndefined();
    }
  });

  it("a no, a yes or 'all' changes nothing in code: the turn's model reads it", async () => {
    for (const answer of ["No", "Yes please", "all of them"]) {
      const other = await world({ 8: answer });
      expect(await other.acts.answerOffer([8])).toBeUndefined();
      expect(other.changed).toEqual([]);
    }
  });

  it("an answer in words that several rows hold asks again with the ones that match, and its number then makes the change", async () => {
    const both = await world({ 8: "the dentist one", 9: "1" });
    expect(said(await both.acts.answerOffer([8]))?.split("\n")[0]).toBe("Which reminder do you mean?");
    expect(both.changed).toEqual([]);
    expect(said(await both.acts.answerOffer([9]))).toBe('Moved your reminder "dentist" to Friday 20 November at 10 am.');
    expect(both.changed.map((each) => each.id)).toEqual(["d1"]);
  });

  it("none of the listed rows answers to the words: nothing is changed and code lists them all again", async () => {
    const none = await world({ 8: "the Friday one" });
    const again = said(await none.acts.answerOffer([8]));
    expect(again?.split("\n")[0]).toBe("None of your reminders match that. Which one do you mean?");
    expect(none.changed).toEqual([]);
  });

  it("the answer is the message that came after the question: the question's own message never answers it, and a lapsed question answers nothing", async () => {
    const same = await world({});
    expect(await same.acts.answerOffer([7])).toBeUndefined();
    expect(same.changed).toEqual([]);
    const late = await world({ 8: "2" });
    late.clock.now += 3 * 60 * 60 * 1000;
    expect(await late.acts.answerOffer([8])).toBeUndefined();
    expect(late.changed).toEqual([]);
  });

  it("a private note's words are found and changed by code, its mark stays, and no reply or kept record holds its words", async () => {
    const secret = "dentist next Tuesday at 2 pm";
    const changed: { id: string; text: string | undefined }[] = [];
    const rigged = rig(
      { 7: "Change my dentist note to 4:30 pm" },
      {
        note: [
          { id: "19", note: 19, text: secret, private: true },
          { id: "20", note: 20, text: "the bins go out Tuesday" },
        ],
      },
      {
        edit: async (_what, id, change) => {
          changed.push({ id, text: change.text });
          return "edited";
        },
      },
    );
    const receipt = await rigged.acts.execute([7], { kind: "edit", index: 0, what: "note", words: "dentist", to: { time: "16:30" } });
    expect(changed).toEqual([{ id: "19", text: "dentist next Tuesday at 4:30 pm" }]);
    expect(said(receipt)).toBe("Changed. It stays private.");
    expect(JSON.stringify(receipt)).not.toContain("Tuesday");
  });

  it("a which-one list of notes names a private one by its number alone, keeps no words of it, and its number picks it", async () => {
    const changed: string[] = [];
    const secret = "dentist next Tuesday at 2 pm";
    const rigged = rig(
      { 7: "Change my dentist note to 4:30 pm", 8: "19" },
      {
        note: [
          { id: "19", note: 19, text: secret, private: true },
          { id: "20", note: 20, text: "dentist forms are in the drawer" },
        ],
      },
      {
        edit: async (_what, id, change) => {
          changed.push(`${id}:${change.text}`);
          return "edited";
        },
      },
    );
    const asked = await rigged.acts.execute([7], { kind: "edit", index: 0, what: "note", words: "dentist", to: { time: "16:30" } });
    expect(said(asked)).toBe('Which one: a private note or "dentist forms are in the drawer"?');
    expect(JSON.stringify([...rigged.held.values()])).not.toContain("Tuesday");
    expect(said(await rigged.acts.answerOffer([8]))).toBe("Changed. It stays private.");
    expect(changed).toEqual(["19:dentist next Tuesday at 4:30 pm"]);
  });
});

describe("a read keeps a which-one question, a bare number answers it, to-dos are counted truthfully", () => {
  const dentists = (): Removable[] => [
    { id: "d1", text: "dentist", at: Date.UTC(2026, 10, 16, 15, 0), zone: "UTC" },
    { id: "d2", text: "dentist", at: Date.UTC(2026, 10, 19, 10, 0), zone: "UTC" },
  ];

  it("defect 1 (mv11): a read between the question and the answer neither lapses nor answers it; any other message lapses it", async () => {
    const move: OwnAct = { kind: "edit", index: 0, what: "remind", words: "dentist", to: { date: "2026-11-20", time: "10:00" } };
    const changed: string[] = [];
    const edit: Partial<OwnActsHost> = {
      edit: async (_what, id) => {
        changed.push(id);
        return "edited";
      },
    };
    const kept = rig({ 7: "Move my dentist reminder to Friday", 8: "What reminders do I have?", 9: "the Monday one" }, { remind: dentists() }, edit);
    await kept.acts.execute([7], move);
    expect(await kept.acts.answerOffer([8], true)).toBeUndefined();
    expect(kept.logged.some((each) => JSON.stringify(each.fields).includes("removal_lapsed"))).toBe(false);
    expect(said(await kept.acts.answerOffer([9]))).toBe('Moved your reminder "dentist" to Friday 20 November at 10 am.');
    expect(changed).toEqual(["d1"]);
    // the same read as a removal's question: still open for the answer
    const gone = rig({ 7: "Cancel my dentist reminder", 8: "What reminders do I have?", 9: "the Thursday one" }, { remind: dentists() });
    await gone.acts.execute([7], gone.remove("remind", "dentist"));
    expect(await gone.acts.answerOffer([8], true)).toBeUndefined();
    expect(said(await gone.acts.answerOffer([9]))).toBe('Cancelled your reminder: "dentist".');
    expect(gone.removed).toEqual(["d2"]);
    // a longer message that is not a read lapses it to the turn; a short one is answered by code (re-asked once)
    const lapsed = rig(
      { 7: "Cancel my dentist reminder", 8: "thanks, and can you also tell me what the weather is like on Friday morning", 9: "the Thursday one" },
      { remind: dentists() },
    );
    await lapsed.acts.execute([7], lapsed.remove("remind", "dentist"));
    expect(await lapsed.acts.answerOffer([8])).toBeUndefined();
    expect(await lapsed.acts.answerOffer([9])).toBeUndefined();
    expect(lapsed.removed).toEqual([]);
    // a read neither answers nor lapses an "all?" question: the next reply still reaches it (12o), and a yes is the turn's model's to read
    const all = rig({ 7: "Delete all my to-dos", 8: "What is on my list?", 9: "yes" });
    await all.acts.execute([7], all.remove("todo", ""));
    expect(await all.acts.answerOffer([8], true)).toBeUndefined();
    expect(all.removed).toEqual([]);
    expect(await all.acts.answerOffer([9])).toBeUndefined();
    expect(all.removed).toEqual([]);
  });

  it("defect 2 (mv08): a bare number, '#19', 'note 19' or 'number 19' that is a listed note's number removes it; one not listed asks again with the same list", async () => {
    for (const answer of ["19", "#19", "note 19", "number 19", "note #19"]) {
      const world = rig({ 7: "Delete the old note", 8: answer }, { note: notes() });
      await world.acts.execute([7], world.remove("note", ""));
      expect({ answer, said: said(await world.acts.answerOffer([8])), removed: world.removed }).toEqual({
        answer,
        said: 'Removed "dentist next Tuesday at 2 pm".',
        removed: ["19"],
      });
    }
    for (const answer of ["40", "#40", "note 5", "300"]) {
      const world = rig({ 7: "Delete the old note", 8: answer, 9: "22" }, { note: notes() });
      await world.acts.execute([7], world.remove("note", ""));
      const again = await world.acts.answerOffer([8]);
      expect({ answer, first: said(again)?.split("\n")[0], removed: world.removed }).toEqual({
        answer,
        first: 'None of your notes match that. Did you mean "Sam is vegetarian" or "dentist next Tuesday at 2 pm"?',
        removed: [],
      });
      // the question is still open, so a listed number then removes that one
      expect(said(await world.acts.answerOffer([9]))).toBe('Removed "Sam is vegetarian".');
    }
  });

  it("defect 2: a number past a reminder list's end asks again; a change's which-one list does too, and its number then makes the change", async () => {
    const world = rig({ 7: "Cancel my dentist reminder", 8: "7", 9: "1" }, { remind: dentists() });
    await world.acts.execute([7], world.remove("remind", "dentist"));
    expect(said(await world.acts.answerOffer([8]))?.split("\n")[0]).toBe("None of your reminders match that. Which one do you mean?");
    expect(world.removed).toEqual([]);
    expect(said(await world.acts.answerOffer([9]))).toBe('Cancelled your reminder: "dentist".');
    expect(world.removed).toEqual(["d1"]);
    const changed: string[] = [];
    const dentistNotes: Removable[] = [...notes(), { id: "20", note: 20, text: "dentist forms are in the drawer" }];
    const move = rig(
      { 7: "Change my dentist note to 4:30 pm", 8: "40", 9: "19" },
      { note: dentistNotes },
      {
        edit: async (_what, id) => {
          changed.push(id);
          return "edited";
        },
      },
    );
    await move.acts.execute([7], { kind: "edit", index: 0, what: "note", words: "dentist", to: { time: "16:30" } });
    expect(said(await move.acts.answerOffer([8]))?.split("\n")[0]).toMatch(/^None of your notes match that\. Did you mean /);
    expect(changed).toEqual([]);
    expect(said(await move.acts.answerOffer([9]))).toContain("It now says");
    expect(changed).toEqual(["19"]);
  });

  it("defect 3 (mv15): 'Delete all my to-dos' asks first and a yes is the turn's model's to read; with none of their own it says so and counts the rows beside them, never 'nothing is on your list'", async () => {
    const asked = rig({ 7: "Delete all my to-dos", 8: "Yes please" });
    expect(said(await asked.acts.execute([7], asked.remove("todo", "")))).toBe("Remove all 2 items from your list?");
    expect(asked.removed).toEqual([]);
    expect(await asked.acts.answerOffer([8])).toBeUndefined();
    expect(asked.removed).toEqual([]);
    // the plural noun is the removal's own word, not a name: "to-dos" is "to" and "dos", and neither names an item
    for (const words of ["all my to-dos", "my to-dos", "to-dos", "every to-do", "all of my to-dos"]) {
      const plural = rig({ 7: `Delete ${words}` });
      expect({ words, said: said(await plural.acts.execute([7], plural.remove("todo", words))) }).toEqual({
        words,
        said: "Remove all 2 items from your list?",
      });
      expect(plural.removed).toEqual([]);
    }
    const none = rig({ 7: "Delete all my to-dos" }, { todo: [] }, { beside: async () => 6 });
    const receipt = await none.acts.execute([7], none.remove("todo", ""));
    expect(receipt).toMatchObject({ kind: "remove", outcome: "refused", code: "none" });
    expect(said(receipt)).toBe("You have no to-dos of your own to remove. Your list shows 6 more things (reminders or first steps), which stay.");
    expect(none.removed).toEqual([]);
    // a list with nothing on it at all still says so
    const empty = rig({ 7: "Delete all my to-dos" }, { todo: [] }, { beside: async () => 0 });
    expect(said(await empty.acts.execute([7], empty.remove("todo", "")))).toBe("Nothing is on your list right now.");
  });
});

describe("a bare 'forget that' is the note the previous message saved", () => {
  const kept: Removable[] = [
    { id: "n1", text: "my favourite colour is green", note: 1, said: 3 },
    { id: "n2", text: "my gym is the Equinox on 5th street", note: 2, said: 7 },
  ];
  it("removes that one note and no other, though two notes are kept", async () => {
    const { acts, removed, remove } = rig({ 8: "forget that" }, { note: kept }, { previousSaid: async () => 7 });
    const receipt = await acts.execute([8], remove("note", ""));
    expect(receipt).toMatchObject({ kind: "remove", outcome: "ran" });
    expect(removed).toEqual(["n2"]);
  });
  it("takes a soft lead-in and a why that asks for nothing as the same bare forget", async () => {
    const { acts, removed, remove } = rig(
      { 8: "actually forget that, I don't want it written down anywhere" },
      {
        note: [
          { id: "n1", text: "my favourite colour is green", note: 1, said: 3 },
          { id: "n2", text: "my gym is the Equinox on 5th street", note: 2, said: 7 },
        ],
      },
      { previousSaid: async () => 7 },
    );
    expect(await acts.execute([8], remove("note", ""))).toMatchObject({ kind: "remove", outcome: "ran" });
    expect(removed).toEqual(["n2"]);
  });
  it("removes none when the previous message saved no note", async () => {
    const { acts, removed, remove } = rig({ 8: "forget that" }, { note: kept }, { previousSaid: async () => 5 });
    const got = await acts.execute([8], remove("note", ""));
    expect(got).toMatchObject({ outcome: "refused" });
    expect(removed).toEqual([]);
  });
});

describe("lab: a reminder the model's words name is the one taken off or moved, and the rest is the turn's model's, by id", () => {
  /** Fourteen reminders, two of them the dentist and the car insurance the chat just set. */
  const fourteen = (): Removable[] => [
    { id: "dent", text: "call the dentist", at: Date.UTC(2026, 10, 15, 9, 0), zone: "UTC" },
    { id: "ins", text: "renew my car insurance", at: Date.UTC(2026, 10, 15, 12, 0), zone: "UTC" },
    ...Array.from({ length: 12 }, (_, at): Removable => ({ id: `o${at}`, text: `water plant ${at + 1}`, at: Date.UTC(2026, 10, 16 + at, 8, 0), zone: "UTC" })),
  ];

  it("'cancel the insurance one, and move the dentist one to 10' cancels the insurance reminder and moves the dentist one, though no word says 'reminder'", async () => {
    const changed: { id: string; at: number | undefined }[] = [];
    const words = "Actually, cancel the insurance one, and move the dentist one to 10.";
    const { acts, removed, remove } = rig(
      { 7: words },
      { remind: fourteen() },
      {
        edit: async (_what, id, change) => {
          changed.push({ id, at: change.at });
          return "edited";
        },
      },
    );
    const cancelled = await acts.execute([7], remove("remind", "the insurance one"));
    expect(cancelled).toMatchObject({ kind: "remove", outcome: "ran" });
    expect(said(cancelled)).toBe('Cancelled your reminder: "renew my car insurance".');
    expect(removed).toEqual(["ins"]);
    const moved = await acts.execute([7], { kind: "edit", index: 1, what: "remind", words: "the dentist one", to: { time: "10:00" } });
    expect(moved).toMatchObject({ kind: "edit", outcome: "ran" });
    expect(changed).toEqual([{ id: "dent", at: Date.UTC(2026, 10, 15, 10, 0) }]);
  });

  it("'Cancel whatever reminders you just made' asks no 'Cancel all 14?': code removes nothing and leaves it to the turn's model, which picks by id", async () => {
    for (const named of ["whatever reminders you just made", ""]) {
      const { acts, removed, remove } = rig({ 7: "Never mind, I sorted both. Cancel whatever reminders you just made for me." }, { remind: fourteen() });
      const receipt = await acts.execute([7], remove("remind", named));
      expect(receipt).toMatchObject({ kind: "remove", outcome: "refused", code: "model_picks" });
      expect(receipt.removal).toBeUndefined();
      // code says nothing of it: the item stays the turn's, whose model reads the chat and `sylo remind list` and cancels by id
      expect(said(receipt)).toBeUndefined();
      expect(receipt.line).toContain("sylo remind cancel --id");
      expect(removed).toEqual([]);
    }
  });

  it("a change whose words name no reminder is the turn's model's too, never a list of every reminder", async () => {
    const { acts } = rig({ 7: "Move the ones you just made to 10" }, { remind: fourteen() }, { edit: async () => "edited" });
    const receipt = await acts.execute([7], { kind: "edit", index: 0, what: "remind", words: "the ones you just made", to: { time: "10:00" } });
    expect(receipt).toMatchObject({ kind: "edit", outcome: "refused", code: "model_picks" });
    expect(said(receipt)).toBeUndefined();
  });

  it("'the 7:30 one' with reminders at 7:30 am and 7:30 pm asks which, listing both", async () => {
    const morning = { id: "m", text: "take the pills", at: Date.UTC(2026, 10, 15, 7, 30), zone: "UTC" };
    const evening = { id: "e", text: "call the bank", at: Date.UTC(2026, 10, 15, 19, 30), zone: "UTC" };
    const { acts, removed, remove } = rig({ 7: "cancel the 7:30 one" }, { remind: [morning, evening, at3pm(0, "r2", "call Sam")] });
    const receipt = await acts.execute([7], remove("remind", "7:30"));
    expect(receipt).toMatchObject({ outcome: "refused", code: "which" });
    expect(said(receipt)).toContain("7:30 am: take the pills");
    expect(said(receipt)).toContain("7:30 pm: call the bank");
    expect(removed).toEqual([]);
  });

  it("'12:30' is half past noon or half past midnight, and a time with no reminder says the time as they wrote it, with no am or pm", async () => {
    const noon = { id: "n", text: "lunch with Ana", at: Date.UTC(2026, 10, 15, 12, 30), zone: "UTC" };
    const { acts, removed, remove } = rig({ 7: "cancel the 12:30" }, { remind: [noon] });
    expect(said(await acts.execute([7], remove("remind", "12:30")))).toBe('Cancelled your reminder: "lunch with Ana".');
    expect(removed).toEqual(["n"]);
    const none = rig({ 7: "cancel the 7:30" }, { remind: [at3pm(0, "r2", "call Sam")] });
    expect(said(await none.acts.execute([7], none.remove("remind", "7:30")))).toBe("Not changed: no reminder at 7:30.");
    // a time that is only one half of the day keeps its am or pm
    const pm = rig({ 7: "cancel the 7:30pm" }, { remind: [at3pm(0, "r2", "call Sam")] });
    expect(said(await pm.acts.execute([7], pm.remove("remind", "7:30pm")))).toBe("Not changed: no reminder at 7:30 pm.");
  });

  it("a change named by a time alone finds the reminder on any day, as a removal does: 'move my 7:30 to 8'", async () => {
    const changed: string[] = [];
    const evening = { id: "e", text: "call the bank", at: Date.UTC(2026, 10, 16, 19, 30), zone: "UTC" };
    const { acts } = rig(
      { 7: "move my 7:30 to 8" },
      { remind: [evening, at3pm(0, "r2", "call Sam")] },
      {
        edit: async (_what, id) => {
          changed.push(id);
          return "edited";
        },
      },
    );
    const receipt = await acts.execute([7], { kind: "edit", index: 0, what: "remind", words: "7:30", to: { time: "20:00" } });
    expect(receipt).toMatchObject({ kind: "edit", outcome: "ran" });
    expect(changed).toEqual(["e"]);
  });
});
