// The person's own words around the facts a page is written from: only their own messages, bounded, and nothing for a source that cannot be opened.
import type { Source } from "@sylo/loop/sources";
import type { Committed, Note } from "@sylo/loop/store";
import { describe, expect, it } from "vitest";
import { PASSAGE_POINTS, type PassageReader, passagesOf, standingPassage } from "./page-passages.ts";

const note = (id: number, source: string, quote: string, extra: Partial<Note> = {}): Note =>
  ({ id, version: 1, at: 1, by: "sylo", text: `Fact ${id}.`, sources: [{ source, quote }], ...extra }) as Note;
const sourceOf = (id: string, anchor: NonNullable<Source["anchor"]>, extra: Partial<Source> = {}): Source => ({
  source: id,
  kind: "message",
  at: 1,
  version: 1,
  state: "kept",
  anchor,
  ...extra,
});
const person = (seq: number, text: string): Committed => ({ from: "person", clientMessageId: `m${seq}`, text, seq, at: seq }) as never;
const sylo = (seq: number, text: string): Committed => ({ from: "sylo", messageId: `s${seq}`, text, seq, at: seq }) as never;

function reader(sources: Record<string, Source>, messages: Committed[], asked: number[][] = []): PassageReader {
  return {
    source: async (id) => sources[id],
    messages: async (seqs) => {
      asked.push([...seqs]);
      return messages.filter((message) => seqs.includes(message.seq));
    },
  };
}

describe("the person's words around a fact", () => {
  it("hands over the person's message for a fact that quotes it, and nothing for a reply of their Sylo's, a deleted source or a conversation", async () => {
    const sources = {
      a: sourceOf("a", { seq: 1 }),
      b: sourceOf("b", { seq: 2 }),
      c: sourceOf("c", { seq: 1 }, { state: "deleted" }),
      d: sourceOf("d", { thread: "t", from: 1, to: 3 }),
    };
    const notes = [note(1, "a", "I moved"), note(2, "b", "Porto"), note(3, "c", "I moved"), note(4, "d", "I moved"), note(5, "zz", "x")];
    const passages = await passagesOf(notes, reader(sources, [person(1, "I moved to Porto last year and I love it."), sylo(2, "Porto is lovely.")]));
    expect([...passages]).toEqual([[1, "I moved to Porto last year and I love it."]]);
  });

  it("opens no note that is archived, sensitive or quotes nothing", async () => {
    const sources = { a: sourceOf("a", { seq: 1 }) };
    const notes = [
      note(1, "z", "x", { faded: true }),
      note(2, "z", "x", { sensitive: true }),
      { ...note(3, "a", "x"), sources: [{ source: "a" }] } as Note,
      note(4, "a", "I moved", { importance: 0.9 }),
    ];
    expect([...(await passagesOf(notes, reader(sources, [person(1, "I moved to Porto.")])))].map(([id]) => id)).toEqual([4]);
  });

  it("gives no passage from a message a sensitive or faded fact was learned from", async () => {
    const sources = { a: sourceOf("a", { seq: 1 }), b: sourceOf("b", { seq: 2 }) };
    const notes = [
      note(1, "a", "I moved", { importance: 0.9 }),
      note(2, "a", "I am depressed", { sensitive: true }),
      note(3, "b", "Porto", { importance: 0.9 }),
    ];
    const messages = [person(1, "I moved to Porto. I am depressed."), person(2, "Porto is home.")];
    expect([...(await passagesOf(notes, reader(sources, messages)))].map(([id]) => id)).toEqual([3]);
  });

  it("reads the messages a hundred at a time, once each", async () => {
    const sources: Record<string, Source> = {};
    const messages: Committed[] = [];
    const notes: Note[] = [];
    for (let at = 1; at <= 230; at++) {
      sources[`s${at}`] = sourceOf(`s${at}`, { seq: at });
      messages.push(person(at, `Message ${at} about Porto.`));
      notes.push(note(at, `s${at}`, "Porto"), note(1000 + at, `s${at}`, "Porto"));
    }
    const asked: number[][] = [];
    const found = await passagesOf(notes, reader(sources, messages, asked));
    expect(asked.map((seqs) => seqs.length)).toEqual([100, 100, 30]);
    expect(found.size).toBe(460);
  });

  it("reads the passages of the notes it is asked for, and no others", async () => {
    const sources = { a: sourceOf("a", { seq: 1 }), b: sourceOf("b", { seq: 2 }) };
    const all = [note(1, "a", "I moved"), note(2, "b", "Porto")];
    const asked: number[][] = [];
    const found = await passagesOf([all[0] as Note], reader(sources, [person(1, "I moved to Porto."), person(2, "Porto is home.")], asked), all);
    expect([...found.keys()]).toEqual([1]);
    expect(asked).toEqual([[1]]);
  });

  it("never hands over a sentence of a message that no fact kept now rests on: what the person deleted does not come back through a sibling's passage", async () => {
    const sources = { a: sourceOf("a", { seq: 1 }) };
    const message = person(1, "I moved to Porto last year. I quit my job at Acme in March. My sister Ana lives there too.");
    // the fact about Acme was deleted: no note holds it, and nothing says it ever was
    const notes = [note(1, "a", "I moved to Porto last year"), note(2, "a", "My sister Ana lives there")];
    const found = await passagesOf(notes, reader(sources, [message]));
    expect(found.get(1)).toBe("I moved to Porto last year. My sister Ana lives there too.");
    expect(found.get(1)).not.toContain("Acme");
    expect(found.get(2)).toBe(found.get(1));
  });

  it("gives no passage from a message a fact the person corrected was learned from", async () => {
    const sources = { a: sourceOf("a", { seq: 1 }), b: sourceOf("b", { seq: 2 }) };
    const messages = [person(1, "I live in Lisbon. I like the sea."), person(2, "I work at Acme.")];
    const notes = [
      note(1, "a", "I like the sea"),
      // the person rewrote this one's words: what the message says of it is no longer so
      note(2, "a", "I live in Lisbon", { by: "you", changed: 5 } as Partial<Note>),
      note(3, "b", "I work at Acme"),
    ];
    expect([...(await passagesOf(notes, reader(sources, messages)))].map(([id]) => id)).toEqual([3]);
    // a rewrite in chat (`sylo note edit --text`) adds no source: the one message it rests on may say what is no longer so, for the fact and its sibling
    const edited = [note(1, "a", "I like the sea"), note(2, "a", "I live in Lisbon", { by: "sylo", changed: 5 } as Partial<Note>)];
    expect([...(await passagesOf(edited, reader(sources, messages)))]).toEqual([]);
  });

  it.each(["sylo", "import"] as const)("gives nothing of any message a fact whose words changed was learned from, repeat or correction (%s)", async (by) => {
    const sources = { old: sourceOf("old", { seq: 1 }), again: sourceOf("again", { seq: 2 }), fix: sourceOf("fix", { seq: 3 }) };
    const messages = [person(1, "I live in Porto. I like the sea."), person(2, "Still in Porto. I love the river."), person(3, "I live in Lisbon now.")];
    // said twice (a repeat appends a source and leaves the words), then changed; the store does not say which source came with the change
    const corrected = {
      ...note(1, "old", "I live in Porto"),
      by,
      changed: 5,
      text: "You live in Lisbon.",
      sources: [
        { source: "old", quote: "I live in Porto" },
        { source: "fix", quote: "I live in Lisbon now" },
        { source: "again", quote: "Still in Porto" },
      ],
    } as Note;
    const sea = note(2, "old", "I like the sea");
    const river = note(3, "again", "I love the river");
    const found = await passagesOf([corrected, sea, river], reader(sources, messages), [corrected, sea, river]);
    // the changed fact is read from no message, and the messages it was learned from give nothing to their other facts
    expect([...found.keys()]).toEqual([]);
    // a fact a merge combined and a correction then changed is no different: combined marks a merge, not that its words stand
    const merged = { ...corrected, combined: true } as Note;
    expect([...(await passagesOf([merged, sea, river], reader(sources, messages), [merged, sea, river]))].map(([id]) => id)).toEqual([]);
  });

  it("decides what stands from every fact kept, not from those whose passages are asked for", async () => {
    const sources = { a: sourceOf("a", { seq: 1 }) };
    const messages = [person(1, "I moved to Porto. I like the sea.")];
    const asked = [note(1, "a", "I moved to Porto")];
    // a fact on another page, learned from the same message, was archived since: the message gives nothing to the fact asked for
    const others = [note(2, "a", "I like the sea", { faded: true })];
    expect([...(await passagesOf(asked, reader(sources, messages), [...asked, ...others]))]).toEqual([]);
    expect([...(await passagesOf(asked, reader(sources, messages), asked))].map(([id]) => id)).toEqual([1]);
  });

  it("cuts a message to the sentences about its quotes, within a bound", () => {
    expect(standingPassage("I moved. It rained. I stayed.", "I moved", ["I stayed"])).toBe("I moved. I stayed.");
    expect(standingPassage("I moved. It rained.", "never said", [])).toBeUndefined();
    const text = `${"a ".repeat(2000)}I moved to Porto last year.${" b".repeat(2000)}`;
    expect([...(standingPassage(text, "I moved to Porto last year.", []) ?? "")].length).toBeLessThanOrEqual(PASSAGE_POINTS);
    expect(standingPassage("short", "short", [])).toBe("short");
    // a quote is found whole before its start is: a start said twice does not reach the next sentence, and a quote's case does not matter
    const twice = "I really love going to the beach a lot. I had an abortion. I really love going to the beach a lot with Ana.";
    expect(standingPassage(twice, "i really love going to the beach a lot with ana", [])).toBe("I really love going to the beach a lot with Ana.");
  });
});
