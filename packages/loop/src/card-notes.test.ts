import { describe, expect, test } from "vitest";
import { type CardNote, CardNotes, type CardState, cardNote, cardNotesAfter, cardNotesKey, waitingLine } from "./card-notes.ts";
import { memoryStore } from "./testing.ts";

const card = (state: CardState["state"], extra: Partial<CardState> = {}): CardState => ({
  question: "Which day suits you?",
  options: ["Friday", "Saturday"],
  multiple: false,
  state,
  chosen: state === "answered" ? ["Saturday"] : [],
  ...extra,
});

describe("the note of a card that settled", () => {
  test("says what the app showed and what became of it, in the words of each end", () => {
    expect(cardNote(card("answered"))).toBe(
      '(The app showed them buttons to tap with your reply: "Which day suits you?", with "Friday", "Saturday". They tapped "Saturday". They did see them.)',
    );
    expect(cardNote(card("typed"))).toContain("answered in their own words instead of tapping, so the buttons are closed now");
    expect(cardNote(card("ended"))).toContain("Nobody tapped one, and the buttons are closed now");
    expect(cardNote(card("typed", { multiple: true }))).toContain("buttons to pick several from");
  });

  test("never says where the buttons sit, and quotes the words it was given as data", () => {
    for (const state of ["answered", "typed", "ended"] as const) {
      expect(cardNote(card(state))).not.toMatch(/\b(above|below|under|beneath)\b/iu);
    }
    const note = cardNote(card("typed", { question: 'Say "hi" to “them”?', options: ['A "b"', "C".repeat(500)] }));
    expect(note).toContain(`"Say 'hi' to 'them'?"`);
    expect(note).not.toContain("C".repeat(200));
  });
});

describe("what a turn is told of a card still waiting", () => {
  test("is a line for the cards waiting and none otherwise", () => {
    expect(waitingLine([card("typed"), card("answered")])).toBeUndefined();
    expect(waitingLine([card("open")])).toContain('"Which day suits you?", with "Friday", "Saturday"');
    expect(waitingLine([card("open")])).toContain("none is tapped yet");
  });
});

describe("the notes of a thread", () => {
  const note = (id: string, after: number, text: string): CardNote => ({ card: id, turn: `turn-${id}`, after, text });

  test("keeps a card's note once: the first write stands", async () => {
    const store = memoryStore();
    const notes = new CardNotes(store.checkpoints);
    await notes.keep(undefined, note("a", 1, "first"));
    await notes.keep(undefined, note("a", 1, "second"));
    await notes.keep(undefined, note("b", 3, "other"));
    expect((await notes.read(undefined)).map((each) => each.text)).toEqual(["first", "other"]);
    expect(await notes.read("side")).toEqual([]);
    // a new reader over the same store reads the same, as after a restart
    expect((await new CardNotes(store.checkpoints).read(undefined)).map((each) => each.text)).toEqual(["first", "other"]);
  });

  test("a read waits for the writes asked before it, and forgetting a thread leaves another", async () => {
    const store = memoryStore();
    const notes = new CardNotes(store.checkpoints);
    void notes.keep(undefined, note("a", 1, "kept"));
    void notes.keep("side", note("b", 1, "side"));
    expect((await notes.read(undefined)).map((each) => each.text)).toEqual(["kept"]);
    await notes.forget(undefined);
    expect(await store.checkpoints.get(cardNotesKey(undefined))).toBeUndefined();
    expect((await notes.read("side")).map((each) => each.text)).toEqual(["side"]);
  });

  test("reads nothing from bytes that are not notes", async () => {
    const store = memoryStore();
    await store.checkpoints.put(cardNotesKey(undefined), new TextEncoder().encode('[{"card":1},"x",null]'));
    expect(await new CardNotes(store.checkpoints).read(undefined)).toEqual([]);
    await store.checkpoints.put(cardNotesKey(undefined), new TextEncoder().encode("not json"));
    expect(await new CardNotes(store.checkpoints).read(undefined)).toEqual([]);
  });

  test("puts each note after its message, several in the order they settled, and none for a message out of view", () => {
    const kept = [
      { from: "person" as const, text: "one", clientMessageId: "c1", seq: 1, at: 100 },
      { from: "sylo" as const, text: "words", messageId: "m2", seq: 2, at: 200 },
    ];
    const after = cardNotesAfter([note("a", 1, "A"), note("b", 1, "B"), note("c", 9, "gone")], kept);
    expect([...after.keys()]).toEqual([1]);
    expect(after.get(1)).toMatchObject({ role: "user", content: "A\nB", timestamp: 100 });
  });
});
