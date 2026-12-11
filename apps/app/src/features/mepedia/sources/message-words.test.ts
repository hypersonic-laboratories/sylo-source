import type { AroundMessage, ListedSource } from "@sylo/protocol/client/frames";
import { describe, expect, test } from "vitest";

import type { AroundEvent } from "../../../core/chat/store";
import type { AroundReader } from "../../chat/open-message-reader";

import type { NotedLine } from "../noted/source";
import { askOf, MAX_MESSAGE_READS, messagesToRead, readMessage, withMessageWords, wordsMayTitle, wordsOfMessage } from "./message-words";
import { factSources, quotesBySource } from "./view";

const NOW = Date.UTC(2026, 9, 16, 12, 0, 0);

function source(over: Partial<ListedSource> & Pick<ListedSource, "source">): ListedSource {
  return { kind: "message", at: NOW - 60_000, version: 1, state: "kept", facts: 1, anchor: { seq: 7 }, ...over } as ListedSource;
}

function line(id: string, sources: { source: string; quote?: string }[], over: Partial<NotedLine> = {}): NotedLine {
  return { id, text: `fact ${id}`, at: NOW, by: "sylo", sources, ...over } as NotedLine;
}

const person = (seq: number, text: string): AroundMessage => ({ seq, at: NOW, from: "person", text, clientMessageId: `c-${seq}` }) as AroundMessage;
const sylo = (seq: number, text: string): AroundMessage => ({ seq, at: NOW, from: "sylo", text, messageId: `m-${seq}` }) as AroundMessage;

const answered = (messages: AroundMessage[]): AroundEvent =>
  ({
    kind: "messages_around",
    requestId: "r",
    outcome: "answered",
    page: { type: "messages_page", requestId: "r", messages, found: true, moreBefore: false, moreAfter: false },
  }) as AroundEvent;

describe("which message sources are read", () => {
  const noQuote = [line("1", [{ source: "a" }])];

  test("a kept message with a fact that has no quote is read, with its thread", () => {
    expect(askOf(source({ source: "a" }))).toEqual({ source: "a", seq: 7 });
    expect(askOf(source({ source: "a", anchor: { thread: "side-1", seq: 4 } }))).toEqual({ source: "a", seq: 4, thread: "side-1" });
    expect(messagesToRead([source({ source: "a" })], noQuote, new Map(), new Set())).toEqual([{ source: "a", seq: 7 }]);
  });

  test("the message that started a task is read as the person's ask, for a task with a title; a task with none (it touched what is sensitive) reads nothing", () => {
    expect(askOf(source({ source: "t", kind: "conversation", anchor: { seq: 7 }, title: "Find a dentist" }))).toEqual({ source: "t", seq: 7 });
    expect(askOf(source({ source: "t", kind: "conversation", anchor: { thread: "side-1", seq: 7 }, title: "Find a dentist" }))).toEqual({
      source: "t",
      seq: 7,
      thread: "side-1",
    });
    expect(askOf(source({ source: "t", kind: "conversation", anchor: { seq: 7 } }))).toBeUndefined();
    expect(askOf(source({ source: "t", kind: "conversation", anchor: { from: 7, to: 9 }, title: "x" }))).toBeUndefined();
  });

  test("nothing else is read: a quote already there, an import, a stretch of conversation, a deleted message, one tried", () => {
    const lines = [line("1", [{ source: "a" }]), line("2", [{ source: "b" }]), line("3", [{ source: "c" }]), line("4", [{ source: "d" }])];
    const sources = [
      source({ source: "a" }),
      source({ source: "b", kind: "import", anchor: undefined }),
      source({ source: "c", kind: "conversation", anchor: { from: 3, to: 9 } }),
      source({ source: "d", state: "deleted", deletedAt: NOW }),
    ];
    expect(messagesToRead(sources, lines, new Map([["a", "their own quote"]]), new Set())).toEqual([]);
    expect(messagesToRead(sources, lines, new Map(), new Set(["a"]))).toEqual([]);
    expect(messagesToRead(sources, lines, new Map(), new Set())).toEqual([{ source: "a", seq: 7 }]);
  });

  test("never a message with a sensitive fact, or with facts this device has not read", () => {
    const sensitive = [line("1", [{ source: "a" }]), line("2", [{ source: "a" }], { sensitive: true })];
    expect(wordsMayTitle(source({ source: "a", facts: 2 }), sensitive)).toBe(false);
    // two facts rest on it and only one is held: the other may be sensitive
    expect(wordsMayTitle(source({ source: "a", facts: 2 }), noQuote)).toBe(false);
    expect(wordsMayTitle(source({ source: "a", facts: 1 }), noQuote)).toBe(true);
    // no fact held at all
    expect(wordsMayTitle(source({ source: "a", facts: 0 }), [])).toBe(false);
    expect(messagesToRead([source({ source: "a", facts: 2 })], sensitive, new Map(), new Set())).toEqual([]);
  });

  test("a screen reads no more than its share", () => {
    const sources = Array.from({ length: MAX_MESSAGE_READS + 5 }, (_, k) => source({ source: `s${k}`, anchor: { seq: k + 1 } }));
    const lines = sources.map((each, k) => line(String(k), [{ source: each.source }]));
    expect(messagesToRead(sources, lines, new Map(), new Set())).toHaveLength(MAX_MESSAGE_READS);
    expect(messagesToRead(sources, lines, new Map(), new Set(sources.slice(0, 20).map((each) => each.source)))).toHaveLength(MAX_MESSAGE_READS - 20);
  });
});

describe("the words of a message", () => {
  test("the person's own words of the one asked for", () => {
    expect(wordsOfMessage([person(6, "earlier"), person(7, "  I moved to\nOakland last week  "), sylo(8, "Welcome!")], 7)).toBe("I moved to Oakland last week");
  });

  test("a reply is its own words and not the quote it answers", () => {
    expect(wordsOfMessage([person(7, "> Where do you live?\n\nOakland, near the lake")], 7)).toBe("Oakland, near the lake");
  });

  test("none for a message that is not there, is your Sylo's, or has no words", () => {
    expect(wordsOfMessage([person(6, "earlier")], 7)).toBeUndefined();
    expect(wordsOfMessage([sylo(7, "Noted.")], 7)).toBeUndefined();
    expect(wordsOfMessage([person(7, "")], 7)).toBeUndefined();
  });

  test("a read asks for the one message alone and gives its words, or null for any answer but one", async () => {
    const asked: unknown[] = [];
    const reader =
      (event: AroundEvent): AroundReader =>
      (target, each) => {
        asked.push([target, each]);
        return { answer: Promise.resolve(event), cancel: () => {} };
      };
    expect(await readMessage({ source: "a", seq: 7, thread: "t" }, reader(answered([person(7, "I moved to Oakland")])))).toBe("I moved to Oakland");
    expect(asked).toEqual([[{ seq: 7, thread: "t" }, 0]]);
    expect(
      await readMessage({ source: "a", seq: 7 }, reader({ kind: "messages_around", requestId: "r", outcome: "refused", code: "gone" } as AroundEvent)),
    ).toBeNull();
    expect(await readMessage({ source: "a", seq: 7 }, reader({ kind: "messages_around", requestId: "r", outcome: "offline" } as AroundEvent))).toBeNull();
  });
});

describe("the words of a message whose facts carry no quote", () => {
  const sources = [source({ source: "a" })];
  const lines = [line("1", [{ source: "a" }])];
  const words = new Map([["a", "I moved to Oakland last week"]]);

  test("are the message's own once they are read, and none before", () => {
    expect(withMessageWords(quotesBySource(lines), sources, lines, new Map()).has("a")).toBe(false);
    expect(withMessageWords(quotesBySource(lines), sources, lines, words).get("a")).toBe("I moved to Oakland last week");
  });

  test("a fact's own quote wins over the message", () => {
    const quoted = [line("1", [{ source: "a", quote: "moved to Oakland" }])];
    expect(withMessageWords(quotesBySource(quoted), sources, quoted, words).get("a")).toBe("moved to Oakland");
  });

  test("the words read before a fact turned sensitive are not shown", () => {
    const marked = [line("1", [{ source: "a" }], { sensitive: true })];
    expect(withMessageWords(quotesBySource(marked), sources, marked, words).has("a")).toBe(false);
  });

  test("words read for a source that is deleted since are not shown", () => {
    const gone = [source({ source: "a", state: "deleted", deletedAt: NOW })];
    expect(withMessageWords(new Map(), gone, lines, words).has("a")).toBe(false);
  });
});

describe("a sensitive fact's quote", () => {
  test("never titles a row", () => {
    const lines = [line("1", [{ source: "a", quote: "my sister has cancer" }], { sensitive: true })];
    expect(quotesBySource(lines).has("a")).toBe(false);
    const open = [...lines, line("2", [{ source: "a", quote: "I fly to Lisbon on Thursday" }])];
    expect(quotesBySource(open).get("a")).toBe("I fly to Lisbon on Thursday");
  });
});

describe("a fact's own Came from line", () => {
  const sources = [source({ source: "a" })];
  const lines = [line("1", [{ source: "a" }])];
  const words = withMessageWords(new Map(), sources, lines, new Map([["a", "I moved to Oakland last week"]]));

  test("says the message's words under a fact that has no quote, and its own quote when it has one", () => {
    expect(factSources(lines[0] as NotedLine, () => sources[0], NOW, words)[0]?.quote).toBe("I moved to Oakland last week");
    expect(factSources(lines[0] as NotedLine, () => sources[0], NOW)[0]?.quote).toBeUndefined();
    const quoted = line("2", [{ source: "a", quote: "moved to Oakland" }]);
    expect(factSources(quoted, () => sources[0], NOW, words)[0]?.quote).toBe("moved to Oakland");
  });

  test("cuts a long message to a quote's length", () => {
    const long = withMessageWords(new Map(), sources, lines, new Map([["a", `${"word ".repeat(80)}end`]]));
    const quote = factSources(lines[0] as NotedLine, () => sources[0], NOW, long)[0]?.quote ?? "";
    expect(quote.length).toBeLessThanOrEqual(201);
    expect(quote.endsWith("…")).toBe(true);
  });

  test("says nothing when a fact on the source is sensitive", () => {
    const marked = [line("1", [{ source: "a" }]), line("2", [{ source: "a" }], { sensitive: true })];
    const held = withMessageWords(new Map(), [source({ source: "a", facts: 2 })], marked, new Map([["a", "words"]]));
    expect(factSources(marked[0] as NotedLine, () => sources[0], NOW, held)[0]?.quote).toBeUndefined();
  });
});

describe("a changed fact's From", () => {
  const first = source({ source: "a", at: NOW - 3000 });
  const fix = source({ source: "b", at: NOW - 2000 });
  const again = source({ source: "c", at: NOW - 500 });
  const find = (id: string) => [first, fix, again].find((each) => each.source === id);
  const cites = [
    { source: "a", quote: "Owner's locker is A4" },
    { source: "b", quote: "actually it's B12" },
  ];

  test("draws the message that changed it first, and the first learned behind it", () => {
    const changed = line("1", cites, { changed: NOW - 1900 });
    expect(factSources(changed, find, NOW).map((view) => view.id)).toEqual(["b", "a"]);
  });

  test("a message that only repeats the new words, said after the change, does not take the place", () => {
    const changed = line("1", [...cites, { source: "c" }], { changed: NOW - 1900 });
    expect(factSources(changed, find, NOW).map((view) => view.id)).toEqual(["b", "a", "c"]);
  });

  test("a fact never changed keeps where it was first learned first", () => {
    expect(factSources(line("1", cites), find, NOW).map((view) => view.id)).toEqual(["a", "b"]);
  });
});
