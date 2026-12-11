// Words sent to a session and the transcript's line for them: the same words are one bubble, never two.
import { describe, expect, it } from "vitest";

import { parseHostBlock } from "./harness";
import { foldLines, type Sent } from "./model";
import { DELIVERED, NOT_SENT, TO } from "./row-fixtures";
import { saidIn, sameWords, settleSent } from "./sent";

const sent = (id: string, text: string): Sent => ({ id, text, after: 0, to: TO, state: DELIVERED });

describe("the words a transcript says the person said", () => {
  it("reads the person's turns among the lines, and nothing the program said", () => {
    expect(saidIn(["says: hello", "you said: one", "uses Read: a.ts\nyou said: two", "tool returned: ok"], parseHostBlock)).toEqual(["one", "two"]);
  });

  it("turns a break of the person's own back, as the thread does", () => {
    expect(saidIn(["you said: a b"], parseHostBlock)).toEqual(["a\nb"]);
  });
});

describe("the same words", () => {
  it("are the same however the host spaced them, and when the host cut a long turn short at a word", () => {
    expect(sameWords("Add a test", "Add a test")).toBe(true);
    expect(sameWords("Add\n\na   test ", "Add a test")).toBe(true);
    expect(sameWords("Add a test for the replay of rows after a crash", "Add a test for the replay…")).toBe(true);
    expect(sameWords("Add a test", "Add a test for the replay…")).toBe(false);
    expect(sameWords("Add a test", "Add a tests")).toBe(false);
    expect(sameWords("", "")).toBe(false);
  });
});

const NOTE =
  "\u2028\u2028The person attached these in Sylo. They are saved on this computer, so read them if they help:\u2028- /w/.sylo-attachments/s/a.webp (picture)";
const attached = (id: string, text: string): Sent => ({
  ...sent(id, text),
  attachments: [{ id: "a1", kind: "image", name: "a.webp", mime: "image/webp", size: 10 }],
});

describe("words waiting for their line", () => {
  it("ends the oldest of the same words with each line that says them", () => {
    const waiting = [sent("a", "Same"), sent("b", "Other"), sent("c", "Same")];
    const first = settleSent(waiting, ["you said: Same"], parseHostBlock);
    expect(first.left.map((m) => m.id)).toEqual(["b", "c"]);
    expect(first.took.map((t) => [t.sent.id, t.at, t.block])).toEqual([["a", 0, 0]]);
    const second = settleSent(first.left, ["you said: Same", "you said: Other"], parseHostBlock);
    expect(second.left).toEqual([]);
    expect(second.took.map((t) => [t.sent.id, t.at, t.block])).toEqual([
      ["c", 0, 0],
      ["b", 1, 0],
    ]);
  });

  it("never ends a row that did not leave this device, whatever line says its words: that line is the person's older turn", () => {
    const waiting = [{ ...sent("a", "continue"), state: NOT_SENT }, sent("b", "continue")];
    const got = settleSent(waiting, ["you said: continue"], parseHostBlock);
    expect(got.took.map((t) => t.sent.id)).toEqual(["b"]);
    expect(got.left.map((m) => m.id)).toEqual(["a"]);
    const alone = settleSent([waiting[0] as Sent], ["you said: continue"], parseHostBlock);
    expect(alone.took).toEqual([]);
  });

  it("ends only the rows made before the lines it read: a row made at a later place of the record is not ended by an older line with the same words", () => {
    const older = { ...sent("a", "continue"), seen: 40 };
    const newer = { ...sent("b", "continue"), seen: 10 };
    // a page whose lines are the record from 30 on: the row made at 40 cannot be ended by a line before it, the one made at 10 can
    const got = settleSent([older, newer], ["you said: continue"], parseHostBlock, 29);
    expect(got.took.map((t) => t.sent.id)).toEqual(["b"]);
    expect(got.left.map((m) => m.id)).toEqual(["a"]);
    // with no place asked from, the check is off (a thread that reads from the first line on)
    expect(settleSent([older], ["you said: continue"], parseHostBlock).took.map((t) => t.sent.id)).toEqual(["a"]);
    // a row from before rows knew their place is eligible
    expect(settleSent([sent("c", "continue")], ["you said: continue"], parseHostBlock, 0).took.map((t) => t.sent.id)).toEqual(["c"]);
  });

  it("is the list it was when no line says them, so a read that brings other lines changes nothing", () => {
    const waiting = [sent("a", "Same")];
    const other = settleSent(waiting, ["says: hello", "you said: Different"], parseHostBlock);
    expect(other.left).toBe(waiting);
    expect(other.took).toEqual([]);
    expect(settleSent(waiting, [], parseHostBlock).left).toBe(waiting);
  });

  it("settles on a line that carries the host's note about the files, and says which line took them", () => {
    const waiting = [attached("a", "what is this?")];
    const got = settleSent(waiting, ["says: hi", `uses Read: a.ts\nyou said: what is this?${NOTE}`], parseHostBlock);
    expect(got.left).toEqual([]);
    expect(got.took).toEqual([{ at: 1, block: 1, sent: waiting[0] }]);
  });

  it("settles on a line whose note the host cut short", () => {
    const waiting = [attached("a", "what is this?")];
    const cut = "you said: what is this?\u2028\u2028The person attached these in Sylo. They are…";
    expect(settleSent(waiting, [cut], parseHostBlock).left).toEqual([]);
  });

  it("does not take words for other words that only share the note", () => {
    const waiting = [attached("a", "what is this?")];
    const got = settleSent(waiting, [`you said: something else${NOTE}`], parseHostBlock);
    expect(got.left).toBe(waiting);
    expect(got.took).toEqual([]);
  });
});

describe("pictures sent with no words, waiting for their line", () => {
  const LEAD = "See what I attached.";
  const alone = (id: string): Sent => attached(id, "");

  it("reads the lead and the note as a line with no words, and how many files it named", () => {
    expect(parseHostBlock(`you said: ${LEAD}${NOTE}`)).toEqual({ kind: "you", text: "", files: 1 });
    expect(parseHostBlock(`you said: ${LEAD}${NOTE}\u2028- /w/.sylo-attachments/s/b.pdf (PDF)`)).toMatchObject({ kind: "you", text: "", files: 2 });
    // the lead is no one's words, and a line that is only the lead, or has words besides, is the person's own
    expect(parseHostBlock(`you said: ${LEAD}`)).toEqual({ kind: "you", text: LEAD });
    expect(parseHostBlock(`you said: ${LEAD} Thanks.${NOTE}`)).toEqual({ kind: "you", text: `${LEAD} Thanks.` });
  });

  it("ends the send on the line of the lead and the note, and says which line took it", () => {
    const waiting = [alone("a")];
    const got = settleSent(waiting, ["says: hi", `uses Read: a.ts\nyou said: ${LEAD}${NOTE}`], parseHostBlock);
    expect(got.left).toEqual([]);
    expect(got.took).toEqual([{ at: 1, block: 1, sent: waiting[0] }]);
  });

  it("ends it on a line whose note the host cut short, even inside the head", () => {
    expect(settleSent([alone("a")], [`you said: ${LEAD}\u2028\u2028The person attached these in Sylo. They are…`], parseHostBlock).left).toEqual([]);
    expect(settleSent([alone("a")], [`you said: ${LEAD}\u2028\u2028The person attached…`], parseHostBlock).left).toEqual([]);
  });

  it("ends one send for one line, the oldest first", () => {
    const waiting = [alone("a"), alone("b")];
    const first = settleSent(waiting, [`you said: ${LEAD}${NOTE}`], parseHostBlock);
    expect(first.took.map((t) => t.sent.id)).toEqual(["a"]);
    expect(first.left.map((m) => m.id)).toEqual(["b"]);
  });

  it("is ended by the lead with the host's note taken off, and not by words, or by the lead with words around it", () => {
    expect(settleSent([alone("a")], [`you said: ${LEAD}`], parseHostBlock).left).toEqual([]);
    const waiting = [alone("a")];
    for (const line of ["you said: Hello", `you said: ${LEAD} Thanks.`, `you said: ${LEAD} Thanks.${NOTE}`, `you said: what is this?${NOTE}`]) {
      const got = settleSent(waiting, [line], parseHostBlock);
      expect(got.left, line).toBe(waiting);
      expect(got.took, line).toEqual([]);
    }
  });

  it("never ends words with a line of the lead and the note, except words that are the lead itself", () => {
    const words = [attached("a", "what is this?")];
    expect(settleSent(words, [`you said: ${LEAD}${NOTE}`], parseHostBlock).left).toBe(words);
    expect(settleSent([attached("b", LEAD)], [`you said: ${LEAD}${NOTE}`], parseHostBlock).left).toEqual([]);
  });
});

describe("a person who types the lead itself", () => {
  const LEAD = "See what I attached.";
  const draw = (lines: string[]) => foldLines(lines, { harness: "claude", working: false }).filter((row) => row.kind === "you");

  it("keeps their words: a bare lead with nothing after it is read and drawn as typed, never as an attachment", () => {
    expect(parseHostBlock(`you said: ${LEAD}`)).toEqual({ kind: "you", text: LEAD });
    expect(saidIn([`you said: ${LEAD}`], parseHostBlock)).toEqual([LEAD]);
    expect(draw([`you said: ${LEAD}`])).toMatchObject([{ text: LEAD }]);
    expect(draw([`you said: ${LEAD}`, "says: ok"])).toMatchObject([{ text: LEAD }]);
  });

  it("reads the same line as no words only when pictures follow it", () => {
    const rows = draw([`you said: ${LEAD}`, "picture: 1 1 image/webp a.webp"]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ text: "", attachments: [{ kind: "image" }] });
  });

  it("settles their send on that line, and a send of words is not taken by it", () => {
    const typed = [sent("t", LEAD)];
    expect(settleSent(typed, [`you said: ${LEAD}`], parseHostBlock).left).toEqual([]);
    const other = [sent("o", "hello")];
    expect(settleSent(other, [`you said: ${LEAD}`], parseHostBlock).left).toBe(other);
  });
});

describe("words in doubt are settled by the thread", () => {
  it("a row being checked, or handed over for doubt, is delivered by its words showing up in the session, with no check answered", () => {
    const checking: Sent = { ...sent("c", "are you there"), state: { kind: "checking", key: "k1", at: 1 } };
    const manual: Sent = { ...sent("m", "and now"), state: { kind: "manual", key: "k2", doubt: true, at: 1 } };
    const got = settleSent([checking, manual], ["you said: are you there", "you said: and now"], parseHostBlock);
    expect(got.left).toEqual([]);
    expect(got.took.map((t) => t.sent.id)).toEqual(["c", "m"]);
  });
});
