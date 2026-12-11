// One reply to one ask is one stored message, one row and one bubble, whatever its markdown (the invariant of "one reply, one message, one bubble"). The
// server cuts messages in packages/loop/src/reply.ts; the client draws what is stored: thread-map makes one row of each message, and ./words-kind `drawn` decides
// the bubbles of a row's words (what SyloParts draws). Nothing in a message's text, however many paragraphs, rules, headings, lists, code blocks or
// tables it has, may make a second bubble. A `sylo-ui` block lays a message out, and then the block sits inside the one bubble between its words, in the order written: a
// message with a table is one bubble holding its lead, the table and its closing words, never a bubble, a card and a bubble (`bubblesOf` here, drawn once by SyloParts and
// held to the real drawing in ./one-bubble.render.test).

import { LITERAL_LINE } from "@sylo/protocol/client/frames";
import { describe, expect, test } from "vitest";
import { readFileSync } from "../../ui/headlessChrome";

import { MARKDOWN_DUMP, ONE_BLOCK } from "./one-bubble.fixtures";
import { messageParts } from "./ui/blocks";
import { bubblesOf, type Drawn, drawn, wideBubble, wordsKind } from "./words-kind";

const bubbles = (what: Drawn): number => bubblesOf(what);

/** What a row's words draw as, from the stored text, the way AssistantTurn asks (./Messages): wordsKind, then `drawn`. */
function draw(body: string, { textDone, trusted = true }: { textDone: boolean; trusted?: boolean }): Drawn {
  const { literal, held, laidOut } = wordsKind(body, textDone, trusted);
  return drawn({ body, literal, held, laidOut, streaming: !textDone });
}

describe("a markdown reply is one bubble", () => {
  test("finished: one part, the words as written, one bubble", () => {
    const what = draw(MARKDOWN_DUMP, { textDone: true });
    expect(what).toEqual({ kind: "parts", parts: [{ kind: "text", text: MARKDOWN_DUMP }] });
    expect(bubbles(what)).toBe(1);
  });

  test("streaming, at every length of what has been written so far: one bubble, never one per paragraph", () => {
    for (let at = 1; at <= MARKDOWN_DUMP.length; at += 7) {
      const what = draw(MARKDOWN_DUMP.slice(0, at), { textDone: false });
      expect(what.kind, `after ${at} characters`).toBe("parts");
      expect(bubbles(what), `after ${at} characters`).toBe(1);
    }
  });

  test("in a thread that is not trusted: one bubble of words, a block there stays words", () => {
    expect(bubbles(draw(MARKDOWN_DUMP, { textDone: true, trusted: false }))).toBe(1);
    expect(bubbles(draw(`${MARKDOWN_DUMP}\n\n${ONE_BLOCK}`, { textDone: true, trusted: false }))).toBe(1);
  });

  test("a literal line is one bubble of its characters, with no Markdown read out of it", () => {
    const literal = `${LITERAL_LINE}${MARKDOWN_DUMP}`;
    expect(wordsKind(literal, true, true).literal).toBe(MARKDOWN_DUMP);
    expect(draw(literal, { textDone: true })).toEqual({ kind: "literal", text: MARKDOWN_DUMP });
    expect(bubbles(draw(literal, { textDone: true }))).toBe(1);
  });

  test("a message with one block is one bubble of words with the block as a card outside it: the parts stay in the order written, never one bubble per part", () => {
    const body = `${MARKDOWN_DUMP}\n\n${ONE_BLOCK}\n\nWant me to hold it?`;
    for (const textDone of [true, false]) {
      const what = draw(body, { textDone });
      expect(what.kind).toBe("parts");
      if (what.kind !== "parts") continue;
      expect(what.parts.map((part) => part.kind)).toEqual(["text", "ui", "text"]);
      expect(bubbles(what), `textDone ${textDone}`).toBe(1);
    }
    // the words before the block are the whole dump, as one part
    const parts = messageParts(body);
    expect(parts[0]).toMatchObject({ kind: "text" });
    expect(parts[0]?.kind === "text" ? parts[0].text : "").toContain("| step | done |");
    expect(parts[0]?.kind === "text" ? parts[0].text : "").toContain("### Last");
  });

  test("a row of quick replies, blocks with no words, wears no bubble", () => {
    const chips = '```sylo-ui\nroot = Stack([b])\nb = Buttons([Button("The dentist is Dr Ruiz"), Button("Pick a primary care dentist")])\n```';
    const what = draw(chips, { textDone: true });
    expect(what.kind === "parts" ? what.parts.map((part) => part.kind) : []).toEqual(["ui"]);
    expect(bubbles(what)).toBe(0);
    expect(bubbles(draw(`Two options:\n\n${chips}`, { textDone: true }))).toBe(1);
  });

  test("a message with a block spans the column; one with neither a block nor a table keeps the bubble's cap", () => {
    expect(wideBubble(ONE_BLOCK, wordsKind(ONE_BLOCK, true, true).laidOut)).toBe(true);
    expect(wideBubble("A table:\n\n| a | b |\n| - | - |\n| 1 | 2 |", false)).toBe(true);
    expect(wideBubble("Just words.", false)).toBe(false);
  });

  test("a message with only a block and words before it is one bubble and one block", () => {
    const what = draw(`Here is the dump.\n\n${MARKDOWN_DUMP}\n\n${ONE_BLOCK}`, { textDone: true });
    expect(what.kind === "parts" ? what.parts.map((part) => part.kind) : []).toEqual(["text", "ui"]);
  });
});

describe("the drawing is one place", () => {
  const source = readFileSync(new URL("./SyloParts.tsx", import.meta.url), "utf8");
  const rows = readFileSync(new URL("./Messages.tsx", import.meta.url), "utf8");

  test("SyloParts reads the parts from `drawn` and draws one GrowingBubble for the parts and one for a literal line, nowhere else", () => {
    expect(source).toContain("drawn({ body, literal, held, laidOut, streaming })");
    expect(source.match(/<GrowingBubble /g)).toHaveLength(2);
    // a block is drawn after the bubble, never inside it
    expect(source.indexOf("<UiBlock")).toBeGreaterThan(
      source.indexOf("</GrowingBubble>", source.indexOf("<GrowingBubble", source.indexOf("const parts = drawing.parts"))),
    );
    // the parts are inside it: no part has a bubble of its own, and the rows hold no bubble of their own for words
    expect(source).not.toContain("partWords");
    expect(rows).not.toContain("<GrowingBubble ");
    // no place splits a reply's words itself
    expect(source).not.toMatch(/\.split\(\s*["'`/]\\?n\\?n/);
    expect(source).not.toMatch(/split\(\/\\n\{?2/);
  });

  test("the selecting bubble is one face, as the one the words draw", () => {
    const selecting = rows.slice(rows.indexOf("bubble={\n            selecting ? ("), rows.indexOf("words(!turn.textDone)"));
    expect(selecting).not.toBe("");
    expect(selecting.match(/<View style=\{face\}>/g)).toHaveLength(1);
    expect(selecting.match(/<StreamingText |<FrozenWords /g)).toHaveLength(2);
  });
});
