import { describe, expect, test } from "vitest";

import { onlyWordsGrew } from "./stable-turn";
import type { AssistantItem } from "./store";

const turn = (over: Partial<AssistantItem> = {}): AssistantItem => ({
  kind: "assistant",
  id: "t1",
  trigger: "message",
  startedAt: 1,
  firstEventAt: 1,
  steps: [],
  text: "Hey there, I looked",
  textAt: 100,
  textDone: false,
  phase: "writing",
  completedAt: null,
  ...over,
});

describe("onlyWordsGrew", () => {
  test("is true when a reply that is being written has more words and nothing else changed", () => {
    expect(onlyWordsGrew(turn(), turn({ text: "Hey there, I looked at your week and", textAt: 180, steps: [] }))).toBe(true);
  });

  test("is false for the same object (nothing changed at all)", () => {
    const t = turn();
    expect(onlyWordsGrew(t, t)).toBe(false);
  });

  test("is false once the words are done, or when another turn is compared", () => {
    expect(onlyWordsGrew(turn(), turn({ text: "Hey there, I looked at it.", textDone: true, phase: "done" }))).toBe(false);
    expect(onlyWordsGrew(turn(), turn({ id: "t2", text: "Hey there, I looked at it" }))).toBe(false);
  });

  test("is false when anything but the words changed: a step, a card, the phase", () => {
    const grown = { text: "Hey there, I looked at your week", textAt: 200 };
    expect(onlyWordsGrew(turn(), turn({ ...grown, phase: "working" }))).toBe(false);
    expect(onlyWordsGrew(turn(), turn({ ...grown, afterSylo: true }))).toBe(false);
    expect(onlyWordsGrew(turn({ steps: [] }), turn({ ...grown, steps: [{ id: "s", label: "Looked", state: "done" } as never] }))).toBe(false);
  });

  test("is false when the words appear, or begin a quote, a block or a notice, which change how the row is laid out", () => {
    expect(onlyWordsGrew(turn({ text: "" }), turn({ text: "Hey" }))).toBe(false);
    expect(onlyWordsGrew(turn({ text: "> asked\n" }), turn({ text: "> asked\n\nSure thing" }))).toBe(false);
    expect(onlyWordsGrew(turn({ text: "Here it is\n\n`" }), turn({ text: "Here it is\n\n```sylo-ui\n{" }))).toBe(false);
    // a fence line that may still become a block's, and a block under an alias of its fence that begins
    expect(onlyWordsGrew(turn({ text: "Here it is\n\n" }), turn({ text: "Here it is\n\n```syl" }))).toBe(false);
    expect(onlyWordsGrew(turn({ text: "Here:\n\n```sylo\nroo" }), turn({ text: "Here:\n\n```sylo\nroot = Stack([a])" }))).toBe(false);
    expect(
      onlyWordsGrew(turn({ text: "Having trouble reaching the model" }), turn({ text: "Having trouble reaching the model. Check the key in Settings." })),
    ).toBe(false);
  });

  // breaks when any fence renders the row: a code block is drawn inside the one bubble, by the words, since one reply became one bubble
  test("is true when the words of a code block grow: only a block or a table changes how the row is laid out", () => {
    expect(onlyWordsGrew(turn({ text: "Here:\n\n```js\nlet a" }), turn({ text: "Here:\n\n```js\nlet a = 1" }))).toBe(true);
    expect(onlyWordsGrew(turn({ text: "Here:\n\n```js\nlet a = 1\n```" }), turn({ text: "Here:\n\n```js\nlet a = 1\n```\n\nThat is" }))).toBe(true);
  });

  test("holds the row still for every chunk of a reply with a code block but the first and the last", () => {
    const chunks = [
      "Here is the code: ",
      "Here is the code:\n\n```js\nconst a = 1;\n",
      "Here is the code:\n\n```js\nconst a = 1;\nconst b = 2;\n",
      "Here is the code:\n\n```js\nconst a = 1;\nconst b = 2;\n```\n\nThat is ",
    ];
    let held = turn({ text: "" });
    let renders = 0;
    chunks.forEach((text, n) => {
      const next = turn({ text, textAt: 100 + n, steps: [] });
      if (!onlyWordsGrew(held, next)) {
        renders += 1;
        held = next;
      }
    });
    const done = turn({ text: `${chunks.at(-1)}all.`, textDone: true, phase: "done", completedAt: 999 });
    if (!onlyWordsGrew(held, done)) renders += 1;
    // the words appearing, and the reply being done
    expect(renders).toBe(2);
  });

  test("is false when a table begins, which widens the bubble", () => {
    expect(onlyWordsGrew(turn({ text: "Here are the times\n\n" }), turn({ text: "Here are the times\n\n| Day | Time |" }))).toBe(false);
  });

  test("treats equal nested data as equal (a rebuilt empty step list is no change)", () => {
    expect(onlyWordsGrew(turn({ steps: [], cards: [] }), turn({ text: "Hey there, I looked at it", steps: [], cards: [] }))).toBe(true);
  });

  test("holds the row still for every chunk of a reply but the first and the last", () => {
    // a reply of 120 words streamed 3 words at a time, as the thread's draws bring them (each draw builds a new row object, as thread-map does)
    const words = Array.from({ length: 120 }, (_, i) => `word${i}`);
    let held = turn({ text: "" });
    let renders = 0;
    for (let n = 3; n <= words.length; n += 3) {
      const next = turn({ text: `${words.slice(0, n).join(" ")} `, textAt: 100 + n, steps: [] });
      if (!onlyWordsGrew(held, next)) {
        renders += 1;
        held = next;
      }
    }
    const done = turn({ text: words.join(" "), textDone: true, phase: "done", completedAt: 999 });
    if (!onlyWordsGrew(held, done)) renders += 1;
    // the words appearing, and the reply being done: two renders of the row for 40 chunks
    expect(renders).toBe(2);
  });
});

describe("onlyWordsGrew: what must not be held", () => {
  const step = (state: string) => ({ id: "s1", label: "Looked", state }) as never;

  test("textDone flipping alone (the store's turn.text.done writes only this) renders the row", () => {
    expect(onlyWordsGrew(turn(), turn({ textDone: true }))).toBe(false);
    expect(onlyWordsGrew(turn({ text: "Hi there" }), turn({ text: "Hi there", textDone: true }))).toBe(false);
  });

  test("a change of the same shape inside a field renders the row (a step running to done, a card's title)", () => {
    expect(onlyWordsGrew(turn({ steps: [step("running")] }), turn({ steps: [step("done")], text: "Hey there, I looked at" }))).toBe(false);
    const card = (title: string) => [{ id: "a", title }] as never;
    expect(onlyWordsGrew(turn({ cards: card("One") }), turn({ cards: card("Two"), text: "Hey there, I looked at" }))).toBe(false);
  });

  test("a field gained while another is undefined (as many keys on each side) renders the row", () => {
    const prev = turn({ failure: undefined } as never);
    const gained = { ...turn({ text: "Hey there, I looked at" }), approval: { id: "ap" } };
    const next = Object.fromEntries(Object.entries(gained).filter(([key]) => key !== "failure")) as unknown as AssistantItem;
    expect(Object.keys(prev).length).toBe(Object.keys(next).length);
    expect(onlyWordsGrew(prev, next)).toBe(false);
    expect(onlyWordsGrew(next, prev)).toBe(false);
  });

  test("a key that is undefined on both sides does not stop a held row", () => {
    expect(onlyWordsGrew(turn({ failure: undefined } as never), turn({ failure: undefined, text: "Hey there, I looked at" } as never))).toBe(true);
  });

  test("a reaction, an attachment, a failure, a replaced counter or a sequence number each render the row", () => {
    const grown = { text: "Hey there, I looked at your week" };
    for (const extra of [
      { reaction: "heart" },
      { artifacts: [{ at: 1 }] },
      { failure: { code: "x" } },
      { replaced: 1 },
      { serverId: "s" },
      { seq: 4 },
      { moved: true },
      { started: { runId: "r" } },
    ]) {
      expect(onlyWordsGrew(turn(), turn({ ...grown, ...(extra as object) }))).toBe(false);
    }
  });
});
