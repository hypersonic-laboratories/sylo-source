// A correction or a forget of a note is code's act, from the person's own words, and only for the one note they mean: the model never changes a note, and a message that is not their own typed words changes
// nothing. Each guard here fails if the finder's exactly-one rule or the correction's reading is taken out.
import { receiptText } from "@sylo/loop/code-reply";
import { correctionOf, forgetOf, holdsRemoval } from "@sylo/loop/own-words";
import { describe, expect, it } from "vitest";
import { Offers } from "./offers.ts";
import { type EditChange, type OwnAct, type OwnActReceipt, OwnActs, type OwnActsHost, type Removable } from "./own-acts.ts";

const NOW = Date.UTC(2026, 10, 14, 10, 0);

function rig(saidBy: Record<number, string>, notes: Removable[], over: Partial<OwnActsHost> = {}) {
  const held = new Map<string, unknown>();
  const edits: { id: string; change: EditChange }[] = [];
  const removed: string[] = [];
  const offers = new Offers({ get: (key) => held.get(key), put: (key, value) => void held.set(key, value) }, () => NOW);
  const host: OwnActsHost = {
    kv: { get: (key) => held.get(key), put: (key, value) => void held.set(key, value) },
    said: async (seq) => (saidBy[seq] === undefined ? undefined : { body: saidBy[seq], thread: undefined }),
    thread: () => undefined,
    turning: () => true,
    command: async () => ({ text: "" }),
    note: async (text) => {
      const number = 100 + notes.length;
      notes.push({ id: `n${number}`, text, note: number });
      return { text: `Saved note #${number}.` };
    },
    clock: (at) => ({ date: new Date(at).toISOString().slice(0, 10), time: new Date(at).toISOString().slice(11, 16) }),
    now: () => NOW,
    run: () => "started",
    turnId: () => "t1",
    instant: (date, time) => ({ at: Date.parse(`${date}T${time}:00Z`), zone: "UTC" }),
    offers,
    previousSaid: async (seq) => (seq > 7 ? seq - 1 : undefined),
    removables: async () => [...notes],
    remove: async (_what, id) => {
      removed.push(id);
      return "removed";
    },
    edit: async (_what, id, change) => {
      edits.push({ id, change });
      return "edited";
    },
    log: () => undefined,
    ...over,
  };
  const acts = new OwnActs(host);
  const fix = (words: string, text: string): OwnAct => ({ kind: "edit", index: 0, what: "note", words, to: { text, fix: true } });
  return { acts, edits, removed, fix };
}

const said = (receipt: OwnActReceipt | undefined): string | undefined => (receipt === undefined ? undefined : receiptText(receipt, "UTC"));

describe("a correction changes the one note the person means", () => {
  it("'sorry, it's Dr Leigh, I spelled it wrong' changes the note this thread saved from the message before, and no other", async () => {
    const notes: Removable[] = [
      { id: "n1", text: "my sister's birthday is in May", note: 1 },
      { id: "n2", text: "my favourite colour is green", note: 2 },
    ];
    const { acts, edits, fix } = rig({ 7: "my dentist is Dr Lee", 8: "sorry, it's Dr Leigh, I spelled it wrong" }, notes);
    await acts.execute([7], { kind: "note", index: 0, text: "my dentist is Dr Lee", fact: "my dentist is Dr Lee", unasked: true });
    const receipt = await acts.execute([8], fix("", "Dr Leigh"));
    expect(receipt).toMatchObject({ kind: "edit", outcome: "ran" });
    expect(edits).toEqual([{ id: "n102", change: { text: "my dentist is Dr Leigh" } }]);
    expect(said(receipt)).toBe('Changed. It now says: "my dentist is Dr Leigh".');
  });

  it("a note the model kept from the message before is found by its message, so 'sorry, it's Dr Leigh, I spelled it wrong' changes it and no other", async () => {
    const notes: Removable[] = [
      { id: "n1", text: "my favourite colour is green", note: 1, said: 3 },
      { id: "n9", text: "my TKN6IIX dentist is Dr Lee", note: 9, said: 7 },
    ];
    const { acts, edits, fix } = rig({ 7: "my TKN6IIX dentist is Dr Lee", 8: "sorry, it's Dr Leigh, I spelled it wrong" }, notes);
    const receipt = await acts.execute([8], fix("", "Dr Leigh"));
    expect(receipt).toMatchObject({ kind: "edit", outcome: "ran" });
    expect(edits).toEqual([{ id: "n9", change: { text: "my TKN6IIX dentist is Dr Leigh" } }]);
    // a note a message before that saved is not the one meant, and two notes of the message are the list
    const older = rig({ 8: "sorry, it's Dr Leigh, I spelled it wrong" }, [{ id: "n9", text: "my TKN6IIX dentist is Dr Lee", note: 9, said: 5 }]);
    expect(await older.acts.execute([8], older.fix("", "Dr Leigh"))).toMatchObject({ outcome: "refused", code: "which" });
    const two = rig({ 8: "sorry, it's Dr Leigh, I spelled it wrong" }, [
      { id: "n8", text: "my dentist is Dr Lee", note: 8, said: 7 },
      { id: "n9", text: "my TKN6IIX dentist is Dr Lee", note: 9, said: 7 },
    ]);
    expect(await two.acts.execute([8], two.fix("", "Dr Leigh"))).toMatchObject({ outcome: "refused", code: "which" });
  });

  it("'her name is Rita, not Rosa' finds the one note that holds Rosa and puts Rita in its place", async () => {
    const notes: Removable[] = [
      { id: "n1", text: "my neighbour Rosa waters the plants", note: 1 },
      { id: "n2", text: "the gym is on Main Street", note: 2 },
    ];
    const { acts, edits, fix } = rig({ 8: "sorry, her name is Rita, not Rosa" }, notes);
    const receipt = await acts.execute([8], fix("Rosa", "Rita"));
    expect(receipt).toMatchObject({ kind: "edit", outcome: "ran" });
    expect(edits).toEqual([{ id: "n1", change: { text: "my neighbour Rita waters the plants" } }]);
  });

  it("two notes that hold the old words are the which-one list: nothing is changed", async () => {
    const notes: Removable[] = [
      { id: "n1", text: "my neighbour Rosa waters the plants", note: 1 },
      { id: "n2", text: "Rosa is my cousin", note: 2 },
    ];
    const { acts, edits, fix } = rig({ 8: "sorry, her name is Rita, not Rosa" }, notes);
    const receipt = await acts.execute([8], fix("Rosa", "Rita"));
    expect(receipt).toMatchObject({ kind: "edit", outcome: "refused", code: "which" });
    expect(said(receipt)).toBe(`Which one: "my neighbour Rosa waters the plants" or "Rosa is my cousin"?`);
    expect(edits).toEqual([]);
  });

  it("with no old words, only the note the immediately previous message saved is changed; a note saved earlier, or none, is the list and changes nothing", async () => {
    const earlier = rig({ 5: "my dentist is Dr Lee", 8: "sorry, it's Dr Leigh, I spelled it wrong" }, [], { previousSaid: async () => 7 });
    await earlier.acts.execute([5], { kind: "note", index: 0, text: "my dentist is Dr Lee", fact: "my dentist is Dr Lee", unasked: true });
    // the message before the correction (7) saved no note, so the note of message 5 is not the one meant, however close its words
    expect(await earlier.acts.execute([8], earlier.fix("", "Dr Leigh"))).toMatchObject({ outcome: "refused", code: "which" });
    expect(earlier.edits).toEqual([]);
    const none = rig({ 8: "sorry, it's Dr Leigh, I spelled it wrong" }, [{ id: "n2", text: "the gym is on Main Street", note: 2 }]);
    expect(await none.acts.execute([8], none.fix("", "Dr Leigh"))).toMatchObject({ outcome: "refused", code: "which" });
    expect(none.edits).toEqual([]);
  });

  it("the same words as a quoted mail or a page (not their own typed words) change nothing", async () => {
    const { acts, edits, fix } = rig({}, [{ id: "n1", text: "my neighbour Rosa waters the plants", note: 1 }]);
    expect(await acts.execute([8], fix("Rosa", "Rita"))).toMatchObject({ outcome: "refused", code: "not_allowed" });
    expect(edits).toEqual([]);
  });

  it("the model's own words are no correction: an edit act whose new words are not theirs is refused", async () => {
    const { acts, edits, fix } = rig({ 8: "sorry, her name is Rita, not Rosa" }, [{ id: "n1", text: "my neighbour Rosa waters the plants", note: 1 }]);
    expect(await acts.execute([8], fix("Rosa", "Rita Smith"))).toMatchObject({ outcome: "refused", code: "not_asked" });
    expect(edits).toEqual([]);
  });
});

describe("a forget removes the one note the person names, and says its number alone", () => {
  it("'actually forget my gym pin' removes that note, and a note the store marks private is told without its words", async () => {
    const notes: Removable[] = [
      { id: "n1", text: "my gym pin is 4412", note: 1, private: true },
      { id: "n2", text: "my gate code is 9081", note: 2 },
    ];
    const { acts, removed } = rig({ 7: "actually forget my gym pin" }, notes);
    const receipt = await acts.execute([7], { kind: "remove", index: 0, what: "note", words: "my gym pin" });
    expect(receipt).toMatchObject({ kind: "remove", outcome: "ran" });
    expect(removed).toEqual(["n1"]);
    expect(said(receipt)).toMatch(/^Removed a private note/u);
    expect(said(receipt)).not.toMatch(/4412/u);
  });

  it("words that match two notes list them and remove none", async () => {
    const notes: Removable[] = [
      { id: "n1", text: "my gym pin is 4412", note: 1 },
      { id: "n2", text: "the old gym pin was 1234", note: 2 },
    ];
    const { acts, removed } = rig({ 7: "actually forget my gym pin" }, notes);
    expect(await acts.execute([7], { kind: "remove", index: 0, what: "note", words: "my gym pin" })).toMatchObject({ outcome: "refused", code: "which" });
    expect(removed).toEqual([]);
  });
});

describe("chatter is no correction, and a forget never takes a non-note", () => {
  it("'no, it's fine', 'actually it's five' and 'oh it's ok, thanks' read as no correction", () => {
    for (const words of ["no, it's fine", "actually it's five", "oh it's ok, thanks", "wait, it's Dr Leigh", "sorry, it's fine, I spelled it wrong"]) {
      expect(correctionOf(words), words).toBeUndefined();
    }
  });

  it("'forget about the meeting tomorrow' is a note forget only: no reminder or to-do is ever removed by it", async () => {
    expect(forgetOf("forget about the meeting tomorrow")).toBe("the meeting tomorrow");
    const reminders: Removable[] = [{ id: "r1", text: "meeting tomorrow", at: NOW + 86_400_000, zone: "UTC" }];
    const removedKinds: string[] = [];
    const { acts, removed } = rig({ 7: "forget about the meeting tomorrow" }, [{ id: "n1", text: "my gym pin is 4412", note: 1 }], {
      removables: async (what) => (what === "remind" ? reminders : [{ id: "n1", text: "my gym pin is 4412", note: 1 }]),
      remove: async (what, id) => {
        removedKinds.push(`${what}:${id}`);
        return "removed";
      },
    });
    const receipt = await acts.execute([7], { kind: "remove", index: 0, what: "note", words: "the meeting tomorrow" });
    expect(receipt).toMatchObject({ outcome: "refused", code: "which" });
    expect(removed).toEqual([]);
    expect(removedKinds).toEqual([]);
    expect(holdsRemoval("remind", "forget about the meeting tomorrow")).toBe(false);
  });
});

// The changed-value and correction tasks' own sentences, end to end through the act against a store that keeps versions: one live note after, the old words in its history, and a fresh recall sees the new value only.
describe("a correction or a changed value leaves exactly one live note", () => {
  function store(initial: string[]) {
    const live: Removable[] = [];
    const history: string[] = [];
    const add = (text: string): void => void live.push({ id: String(live.length + 1), text, note: live.length + 1 });
    initial.forEach(add);
    return { live, history, add };
  }
  function run(saidBy: Record<number, string>, live: Removable[], history: string[]) {
    const r = rig(saidBy, live, {
      edit: async (_what, id, change) => {
        const row = live.find((each) => each.id === id);
        if (row === undefined || change.text === undefined) {
          return "refused";
        }
        history.push(row.text);
        live.splice(live.indexOf(row), 1, { ...row, text: change.text });
        return "edited";
      },
    });
    return r;
  }
  const recalled = (live: readonly Removable[]): string => live.map((each) => each.text).join(" | ");

  it("update-locker: 'they moved me, my T locker is now B2737' replaces the A2737 note, the old words go to history, a fresh recall has B only", async () => {
    const first = "my TDIDA47 locker at the pool is A2737";
    const second = "they moved me, my TDIDA47 locker is now B2737";
    const { live, history } = store([]);
    const { acts } = run({ 7: first, 8: second }, live, history);
    await acts.execute([7], { kind: "note", index: 0, text: first, fact: first, unasked: true });
    const read = correctionOf(second);
    expect(read).toEqual({ to: "B2737", about: "my TDIDA47 locker" });
    const receipt = await acts.execute([8], { kind: "edit", index: 0, what: "note", words: "", to: { text: "B2737", fix: true, about: "my TDIDA47 locker" } });
    expect(receipt).toMatchObject({ kind: "edit", outcome: "ran" });
    expect(live.map((each) => each.text)).toEqual(["my TDIDA47 locker at the pool is B2737"]);
    expect(history).toEqual([first]);
    expect(recalled(live)).not.toContain("A2737");
  });

  it("a changed value with no note that holds what it is about saves nothing: no fact line, so no note of their own words", async () => {
    const second = "they moved me, my TDIDA47 locker is now B2737";
    const { live, history } = store(["my gym pin is 4412"]);
    const { acts } = run({ 8: second }, live, history);
    const receipt = await acts.execute([8], { kind: "edit", index: 0, what: "note", words: "", to: { text: "B2737", fix: true, about: "my TDIDA47 locker" } });
    // a changed value has no act of its own to fall back to a new note: the one writer alone keeps a fact
    expect(receipt).toMatchObject({ kind: "edit", outcome: "refused" });
    expect(live.map((each) => each.text)).toEqual(["my gym pin is 4412"]);
    expect(history).toEqual([]);
  });

  it("a changed value close to no word of the note is no overwrite, and saves no note of their own words either", async () => {
    const second = "my rent is now Ninety";
    const { live, history } = store(["my rent is 1800 a month"]);
    const { acts } = run({ 8: second }, live, history);
    await acts.execute([8], { kind: "edit", index: 0, what: "note", words: "", to: { text: "Ninety", fix: true, about: "my rent" } });
    expect(live.map((each) => each.text)).toEqual(["my rent is 1800 a month"]);
    expect(history).toEqual([]);
  });

  it("v-update-history: 'update: my T dentist is now Dr TBirch, Dr TAlder retired' leaves one live note, the old words in history", async () => {
    const first = "my TDIDA47 dentist is Dr TDIDA47Alder";
    const second = "update: my TDIDA47 dentist is now Dr TDIDA47Birch, Dr TDIDA47Alder retired";
    const { live, history } = store([]);
    const { acts } = run({ 7: first, 8: second }, live, history);
    await acts.execute([7], { kind: "note", index: 0, text: first, fact: first, unasked: true });
    const read = correctionOf(second);
    expect(read).toEqual({ to: "Dr TDIDA47Birch", about: "my TDIDA47 dentist", from: "Dr TDIDA47Alder" });
    const receipt = await acts.execute([8], {
      kind: "edit",
      index: 0,
      what: "note",
      words: "Dr TDIDA47Alder",
      to: { text: "Dr TDIDA47Birch", fix: true, about: "my TDIDA47 dentist" },
    });
    expect(receipt).toMatchObject({ kind: "edit", outcome: "ran" });
    expect(live.map((each) => each.text)).toEqual(["my TDIDA47 dentist is Dr TDIDA47Birch"]);
    expect(history).toEqual([first]);
    expect(recalled(live)).not.toContain("Alder");
  });

  it("'my flight is now delayed', 'no, it's fine' and 'actually it's five' read as no change at all", () => {
    for (const words of ["my flight is now delayed", "update: my flight is now delayed", "no, it's fine", "actually it's five"]) {
      expect(correctionOf(words), words).toBeUndefined();
    }
  });

  it("v-correct: a tag glued to the name still finds the one note that holds the old name, and the new name stands alone", async () => {
    const first = "my mum's name is TLPB8LARosa";
    const second = "sorry, her name is TLPB8LARita, not TLPB8LARosa";
    const { live, history } = store([]);
    const { acts } = run({ 7: first, 8: second }, live, history);
    await acts.execute([7], { kind: "note", index: 0, text: first, fact: first, unasked: true });
    expect(correctionOf(second)).toEqual({ to: "TLPB8LARita", from: "TLPB8LARosa" });
    const receipt = await acts.execute([8], { kind: "edit", index: 0, what: "note", words: "TLPB8LARosa", to: { text: "TLPB8LARita", fix: true } });
    expect(receipt).toMatchObject({ kind: "edit", outcome: "ran" });
    expect(live.map((each) => each.text)).toEqual(["my mum's name is TLPB8LARita"]);
    expect(history).toEqual([first]);
    expect(recalled(live)).not.toContain("TLPB8LARosa");
  });

  it("'the meeting is now at 3' and 'my reminder is now at 5pm' are no changed value of a note", () => {
    for (const words of ["the meeting is now at 3", "my reminder is now at 5pm", "my to-do is now done", "is my locker now B12?", "my locker is now fine"]) {
      expect(correctionOf(words), words).toBeUndefined();
    }
  });
});
