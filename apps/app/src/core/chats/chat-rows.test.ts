// What a screen draws of a chat (./chat-rows.ts), from what stands in each message's place: the quiet lines where they belong, one row for what the chats
// spec says once for several, and rows that stay the same objects while nothing in them changed.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { ChatRows } from "./chat-rows.ts";
import type { ChatRow } from "./face.ts";
import type { Shown } from "./messages.ts";
import type { ChatView } from "./open-chat.ts";

const idOf = (seq: number): Uint8Array => new Uint8Array(16).fill(seq);
const keyOf = (seq: number): string => encodeBase64url(idOf(seq));

interface Said {
  readonly mine?: boolean;
  readonly shown: Shown;
}
type Words = Extract<Shown, { as: "words" }>;
const words = (said: string, more: Partial<Words> = {}): Shown => ({ as: "words", words: said, gap: false, differs: false, ...more });
const sam = (shown: Shown): Said => ({ shown });
const me = (shown: Shown): Said => ({ mine: true, shown });

interface Looked extends ChatView {
  /** How often a message was asked of it. */
  looked: number;
}

/** A chat whose message `low` is the first of `said`. */
function viewOf(said: readonly Said[], low = 1): Looked {
  const view: Looked = {
    ...{ stand: "whole", low, newest: low + said.length - 1, hasOlder: low > 1, isReadingOlder: false, isRead: true, isOffline: false },
    ...{ looked: 0, waiting: [], removing: new Set<string>() },
    line: (seq: number) => {
      const each = said[seq - low];
      view.looked += 1;
      return each === undefined ? undefined : { seq, id: idOf(seq), mine: each.mine === true, at: seq * 1000, shown: each.shown };
    },
  };
  return view;
}

/** Each row in short: who, what, and what goes with it. */
const short = (rows: readonly ChatRow[]): readonly string[] =>
  rows.map((row) => {
    const who = row.mine ? "me" : "sam";
    if (row.is === "words") {
      return [who, row.words, ...(row.state === undefined ? [] : [row.state])].join(" ");
    }
    return [who, `(${row.is}${"many" in row && row.many === true ? " many" : ""})`].join(" ");
  });
const drawn = (said: readonly Said[], from = 1) => new ChatRows().of(viewOf(said), from);

describe("the rows of a chat", () => {
  it("are its messages in their order, each named by its id, with when the chat took it", () => {
    const { rows } = drawn([sam(words("Hi")), me(words("Hello")), sam(words("Well?"))]);
    expect(short(rows)).toEqual(["sam Hi", "me Hello sent", "sam Well?"]);
    expect(rows[0]).toEqual({ is: "words", key: keyOf(1), mine: false, at: 1000, words: "Hi" });
  });

  it("begin at the message they are asked from", () => {
    expect(short(drawn([sam(words("One")), sam(words("Two")), sam(words("Three"))], 2).rows)).toEqual(["sam Two", "sam Three"]);
  });

  it("say what stands in a message's place, and nothing for one that came while the two weren't linked", () => {
    const places = (["later", "unknown", "removed", "hidden"] as const).map((as) => sam({ as }));
    expect(short(drawn([...places, sam({ as: "unchecked", line: false }), sam({ as: "unchecked", line: false })]).rows)).toEqual([
      "sam (later)",
      "sam (update)",
      "sam (removed)",
      "sam (unchecked)",
      "sam (unchecked)",
    ]);
  });

  it("say once that messages of a line that isn't borne out couldn't be checked, for as many as follow one another", () => {
    const unborne: Shown = { as: "unchecked", line: true };
    const { rows, places } = drawn([
      sam(unborne),
      sam(unborne),
      sam(unborne),
      me(words("What?")),
      sam(unborne),
      me(unborne),
      sam({ as: "unchecked", line: false }),
    ]);
    expect(short(rows)).toEqual(["sam (unchecked many)", "me What?", "sam (unchecked)", "me (unchecked)", "sam (unchecked)"]);
    expect([places.get("seq:1"), places.get("seq:5")]).toEqual([3, 5]);
  });

  it("don't take a message that couldn't be checked into a run of them, nor one after it", () => {
    const [unborne, failed] = [sam({ as: "unchecked", line: true }), sam({ as: "unchecked", line: false })];
    expect(short(drawn([failed, unborne]).rows)).toEqual(["sam (unchecked)", "sam (unchecked)"]);
    expect(short(drawn([unborne, failed]).rows)).toEqual(["sam (unchecked)", "sam (unchecked)"]);
  });

  it("say that a message is missing before the one that shows it, once for all of one person's in one place", () => {
    const { rows, places } = drawn([
      sam(words("One", { gap: true })),
      me({ as: "missing" }),
      me({ as: "missing" }),
      me(words("Four", { gap: true })),
      sam({ as: "missing" }),
      sam(words("Six")),
    ]);
    expect(short(rows)).toEqual(["sam (missing)", "sam One", "me (missing)", "me Four sent", "sam (missing)", "sam Six"]);
    expect(rows.map(({ key }) => key)).toEqual([`missing:${keyOf(1)}`, keyOf(1), "missing:seq:2", keyOf(4), "missing:seq:5", keyOf(6)]);
    // the line before a message says nothing of the message itself
    expect([places.get(`missing:${keyOf(1)}`), places.get("missing:seq:2")]).toEqual([0, 3]);
  });

  it("name a row that stands in a message's place by where it stands, though a server gave two the same id", () => {
    const view = viewOf((["later", "unknown", "removed", "missing"] as const).map((as) => sam({ as })).concat([sam({ as: "unchecked", line: false })]));
    const { rows } = new ChatRows().of(
      {
        ...view,
        line: (seq) => {
          const line = view.line(seq);
          return line === undefined ? undefined : { ...line, id: idOf(7) };
        },
      },
      1,
    );
    expect(rows.map(({ key }) => key)).toEqual(["seq:1", "seq:2", "seq:3", "missing:seq:4", "seq:5"]);
  });

  it("say once what a person whose account is deleted wrote and this phone doesn't have, at the last of them", () => {
    const gone = sam({ as: "gone" });
    expect(short(drawn([gone, me(words("Hi")), gone, gone, me(words("There?")), gone, sam(words("Kept"))]).rows)).toEqual([
      "me Hi",
      "me There? sent",
      "sam (missing)",
      "sam Kept",
    ]);
  });

  it("say under a message that the two may not see the same ones", () => {
    const { rows, places } = drawn([sam(words("As I said", { differs: true })), me(words("Where?"))]);
    expect(short(rows)).toEqual(["sam As I said", "sam (differs)", "me Where? sent"]);
    expect(places.get(`differs:${keyOf(1)}`)).toBe(1);
  });

  it("say Sent under the newest message of the person's own alone, and not under one with something of theirs after it", () => {
    expect(short(drawn([me(words("One")), me(words("Two")), sam(words("Three"))]).rows)).toEqual(["me One", "me Two sent", "sam Three"]);
    expect(short(drawn([me(words("One")), me({ as: "removed" })]).rows)).toEqual(["me One", "me (removed)"]);
    expect(short(drawn([me(words("One", { differs: true })), sam(words("Two"))]).rows)).toEqual(["me One sent", "me (differs)", "sam Two"]);
  });
});

describe("what a message answers", () => {
  const answering = (seq: number): Shown => words("Yes", { reply: idOf(seq) });
  const answersIn = (rows: readonly ChatRow[]) => rows.flatMap((row) => (row.is === "words" && row.answers !== undefined ? [row.answers] : []));

  it("is there with its words, on the screen or before it, and without them where they can't be shown", () => {
    const said = [me(words("Friday?")), sam({ as: "removed" }), sam(answering(1)), sam(answering(2)), me(answering(9))];
    const whole = [
      { key: keyOf(1), mine: true, words: "Friday?" },
      { key: keyOf(2), mine: false },
      { key: keyOf(9), mine: false },
    ];
    expect(answersIn(drawn(said).rows)).toEqual(whole);
    expect(answersIn(drawn(said, 4).rows)).toEqual(whole.slice(1));
    expect(answersIn(drawn(said, 3).rows)).toEqual(whole);
  });

  it("is never the message itself or a later one", () => {
    expect(answersIn(drawn([sam(answering(1)), sam(answering(3)), sam(words("Later"))]).rows)).toEqual([
      { key: keyOf(1), mine: false },
      { key: keyOf(3), mine: false },
    ]);
  });

  it("is looked for once through everything before, and again where the chat was read anew", () => {
    const said = [...Array.from({ length: 40 }, (_, at) => sam(words(`${at + 1}`))), me(answering(200)), me(answering(7))];
    const [rows, view] = [new ChatRows(), viewOf(said)];
    expect(answersIn(rows.of(view, 41).rows).at(-1)).toMatchObject({ words: "7" });
    view.looked = 0;
    rows.of(view, 41);
    expect(view.looked).toBeLessThan(5);
    // less of it is here for a while, and then all of it again
    const less = viewOf(said.slice(41), 42);
    expect(answersIn(rows.of(less, 42).rows)).toEqual([{ key: keyOf(7), mine: false }]);
    expect(answersIn(rows.of(view, 41).rows).at(-1)).toMatchObject({ words: "7" });
  });
});

describe("a row that didn't change", () => {
  it("stays the same object, through whatever comes after it", () => {
    const rows = new ChatRows();
    const said = [me(words("One", { reply: idOf(9) })), me(words("Two")), sam({ as: "later" })];
    const before = rows.of(viewOf(said), 1).rows;
    const after = rows.of(viewOf([...said.slice(0, 2), sam(words("Three")), sam(words("Four"))]), 1).rows;
    expect([after[0] === before[0], after[1] === before[1], after[2] === before[2]]).toEqual([true, true, false]);
    const last = rows.of(viewOf([...said.slice(0, 2), sam(words("Three")), sam(words("Four")), me(words("Five"))]), 1).rows;
    // it was the one marked as sent
    expect([last[0] === after[0], last[1] === after[1], last[2] === after[2]]).toEqual([true, false, true]);
  });
});
