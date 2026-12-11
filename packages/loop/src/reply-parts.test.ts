import { MAX_TEXT } from "@sylo/protocol/client/frames";
import { findUiBlocks, UI_FENCE } from "@sylo/protocol/client/ui";
import { describe, expect, test } from "vitest";
import { REPLY_TOO_LONG_TEXT } from "./notice-end.ts";
import { noticeWordsFor } from "./notice-words.ts";
import { MAX_REPLY_PARTS, REPLY_PART_CHARS, replyParts, TOO_LONG_ROOM } from "./reply-parts.ts";

/** A 30 day plan of the kind a person asks to have in full: about 16,000 characters, one paragraph a day. */
const plan = (days = 30): string =>
  Array.from(
    { length: days },
    (_, index) =>
      `**Day ${index + 1}**\n- Warm up: 5 minutes of brisk walking in place and arm circles.\n- Squats: 3 sets of 10, slow on the way down.\n- Push-ups against a wall: 3 sets of 8.\n- Glute bridges: 3 sets of 12, holding the top for a second.\n- Plank: 3 holds of 20 seconds, resting 40 seconds between.\n- Lunges: 2 sets of 8 on each leg, holding a chair for balance if you need to, and keeping your front knee over your ankle the whole way down and up again.\n- Cool down: stretch your hamstrings, quads and chest for 5 minutes. Drink water and note how it felt.`,
  ).join("\n\n");

const block = (title: string) => `\`\`\`${UI_FENCE}\nStack\n  Title "${title}"\n\`\`\``;

describe("a task's reply is said whole, in as many messages as it takes", () => {
  test("a reply that fits is one message, as it was written", () => {
    expect(replyParts("  Found it.\n\nThree flights fit.  ", REPLY_TOO_LONG_TEXT)).toEqual(["Found it.\n\nThree flights fit."]);
    expect(replyParts("   ", REPLY_TOO_LONG_TEXT)).toEqual([]);
  });

  test("a 30 day plan comes whole, cut between days, with no line saying anything was left out", () => {
    const text = plan();
    expect(text.length).toBeGreaterThan(MAX_TEXT);
    const parts = replyParts(text, REPLY_TOO_LONG_TEXT);
    expect(parts).toHaveLength(2);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(REPLY_PART_CHARS);
      expect(part).not.toMatch(/left out|\[The rest/u);
      expect(part).not.toContain(REPLY_TOO_LONG_TEXT);
    }
    // nothing lost and nothing reordered: the parts are the reply, joined where it was cut
    expect(parts.join("\n\n")).toBe(text);
    expect(parts[0]).toMatch(/note how it felt\.$/u);
    expect(parts[1]).toMatch(/^\*\*Day \d+\*\*/u);
    expect(parts[1]).toContain("**Day 30**");
  });

  test("is the same cut every time, so a restart commits the same words under the same ids", () => {
    expect(replyParts(plan(), REPLY_TOO_LONG_TEXT)).toEqual(replyParts(plan(), REPLY_TOO_LONG_TEXT));
  });

  test("never cuts inside a code fence, even at its blank lines", () => {
    const code = `\`\`\`python\n${Array.from({ length: 40 }, (_, index) => `def step_${index}():\n    return ${index}\n`).join("\n")}\`\`\``;
    const text = `${"Intro words that fill the message. ".repeat(420)}\n\n${code}\n\nThat's all.`;
    const parts = replyParts(text, REPLY_TOO_LONG_TEXT);
    expect(parts.length).toBeGreaterThan(1);
    const holding = parts.filter((part) => part.includes("```python"));
    expect(holding).toHaveLength(1);
    expect(holding[0]).toContain(code);
  });

  test("a message holds at most one block: a second begins the next message", () => {
    const text = `Here are both.\n\n${block("First")}\n\n${block("Second")}\n\nThat's it.`;
    const parts = replyParts(text, REPLY_TOO_LONG_TEXT);
    expect(parts).toHaveLength(2);
    expect(parts.map((part) => findUiBlocks(part, true).length)).toEqual([1, 1]);
    expect(parts.join("\n\n")).toBe(text);
  });

  test("one paragraph longer than a message is cut at a space, never mid-word", () => {
    const text = "word ".repeat(5000).trim();
    const parts = replyParts(text, REPLY_TOO_LONG_TEXT);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(REPLY_PART_CHARS);
      expect(part.split(" ").every((each) => each === "word")).toBe(true);
    }
    expect(parts.join(" ")).toBe(text);
  });

  test("past the most messages one reply takes, it ends at a boundary with a plain line, in the person's language", () => {
    const text = plan(400);
    const parts = replyParts(text, REPLY_TOO_LONG_TEXT);
    expect(parts).toHaveLength(MAX_REPLY_PARTS);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(REPLY_PART_CHARS);
    }
    expect(parts.at(-1)).toMatch(/note how it felt\.\n\nThis was too long to send in full, so it stops here\./u);
    expect(parts.slice(0, -1).some((part) => part.includes(REPLY_TOO_LONG_TEXT))).toBe(false);
    const spanish = noticeWordsFor("es")?.tooLong ?? "";
    expect(replyParts(text, spanish).at(-1)).toContain(spanish);
    for (const line of [REPLY_TOO_LONG_TEXT, spanish, noticeWordsFor("ko")?.tooLong ?? ""]) {
      expect(line.length).toBeGreaterThan(10);
      expect(line.length + 2).toBeLessThan(TOO_LONG_ROOM);
      expect(line).not.toMatch(/[[\]]/u);
      // It promises nothing it cannot do: the words past the last part are not kept to be sent later.
      expect(line).not.toMatch(/I'll send it|which part|te la envío|보내 드릴게요/u);
    }
  });

  test.each([
    ["```python", "```", true],
    ["```python", "```", false],
    ["~~~js", "~~~", true],
  ])("a %s fence longer than a part is closed at each cut and opened again in the next (its own end %s, closed %s)", (opening, marker, closed) => {
    const lines = Array.from({ length: 1200 }, (_, index) => `    total_${index} = compute(${index}) + offset  # step ${index}`);
    const text = `Here is the script.\n\n${opening}\n${lines.join("\n")}${closed ? `\n${marker}` : ""}\n\nRun it with python.`;
    expect(text.length).toBeGreaterThan(3 * REPLY_PART_CHARS - 4000);
    const parts = replyParts(text, REPLY_TOO_LONG_TEXT);
    const fenced = parts.filter((part) => part.includes(opening));
    expect(fenced.length).toBeGreaterThanOrEqual(3);
    for (const [index, part] of parts.entries()) {
      expect(part.length).toBeLessThanOrEqual(REPLY_PART_CHARS);
      // every fence a part opens, it closes (an even count of fence lines), but for the end of one the reply itself never closed
      const fences = part.split("\n").filter((line) => line.startsWith(marker));
      expect(fences.length % 2, part.slice(0, 80)).toBe(closed || index < parts.length - 2 ? 0 : fences.length % 2);
    }
    for (const part of fenced.slice(1)) {
      expect(part.startsWith(`${opening}\n    total_`)).toBe(true);
    }
    // every line of the code is said once, in order, with its indentation
    const said = parts.flatMap((part) => part.split("\n")).filter((line) => line.startsWith("    total_"));
    expect(said).toEqual(lines);
  });

  test("two blocks a single line apart are two messages", () => {
    const text = `${block("First")}\n${block("Second")}`;
    const parts = replyParts(text, REPLY_TOO_LONG_TEXT);
    expect(parts.map((part) => findUiBlocks(part, true).length)).toEqual([1, 1]);
    expect(parts.join("\n")).toBe(text);
  });

  test("a part that opens on an indented line keeps its indentation", () => {
    const head = "Intro. ".repeat(2200).trim();
    const tail = `    indented code line\n${"  - a nested item\n".repeat(30).trimEnd()}`;
    const parts = replyParts(`${head}\n\n${tail}`, REPLY_TOO_LONG_TEXT);
    expect(parts).toEqual([head, tail]);
  });

  test.each([
    ["a family emoji, joined by zero width joiners", "👨‍👩‍👧‍👦"],
    ["a letter and its combining mark", "é"],
    ["a flag", "🇰🇷"],
  ])("a forced cut with no space never splits %s", (_, letter) => {
    const text = letter.repeat(Math.ceil((2 * REPLY_PART_CHARS) / letter.length));
    const parts = replyParts(text, REPLY_TOO_LONG_TEXT);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(part.length % letter.length).toBe(0);
      expect(part.split(letter).every((rest) => rest === "")).toBe(true);
    }
    expect(parts.join("")).toBe(text);
  });

  test.each([15_000, 15_193, 15_200, 16_000, 40_000])("a fence whose opening line is %i characters long ends, and is cut as plain text", (length) => {
    const text = `\`\`\`${"x".repeat(length)}\n${"q\n".repeat(9000)}\`\`\``;
    const parts = replyParts(text, REPLY_TOO_LONG_TEXT);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.length).toBeLessThanOrEqual(MAX_REPLY_PARTS);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(REPLY_PART_CHARS);
      expect(part.trim()).not.toBe("");
    }
    // never opened again with its long line
    expect(parts.filter((part) => part.includes("xxxxxxxxxx")).length).toBeLessThanOrEqual(
      Math.ceil((length + 4) / (REPLY_PART_CHARS - TOO_LONG_ROOM - 30)) + 1,
    );
  });

  test("a fence opened again keeps its line only while it is short", () => {
    const line = `\`\`\`${"y".repeat(250)}`;
    const text = `${line}\n${Array.from({ length: 2000 }, (_, index) => `row ${index} of the table`).join("\n")}\n\`\`\``;
    const parts = replyParts(text, REPLY_TOO_LONG_TEXT);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.slice(1).some((part) => part.startsWith(line))).toBe(false);
  });

  test("ends on any input, with every part within a message and none empty", () => {
    // A small seeded generator, so a failure reproduces.
    let seed = 20_261_124;
    const next = (most: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % most;
    };
    const pieces = [
      () => "```",
      () => "~~~",
      () => `\`\`\`${"z".repeat(next(30_000))}`,
      () => `\`\`\`${UI_FENCE}\nStack\n  Title "T${next(9)}"\n\`\`\``,
      () => "word ".repeat(next(4000)),
      () => "w".repeat(next(20_000)),
      () => "👨‍👩‍👧".repeat(next(3000)),
      () => "é".repeat(next(6000)),
      () => "\n".repeat(next(4)),
      () => `    indented ${next(100)}`,
      () => " ".repeat(next(17_000)),
    ];
    for (let round = 0; round < 60; round++) {
      const text = Array.from({ length: 1 + next(14) }, () => (pieces[next(pieces.length)] as () => string)()).join(next(2) === 0 ? "\n" : "\n\n");
      const parts = replyParts(text, REPLY_TOO_LONG_TEXT);
      expect(parts.length, `round ${round}`).toBeLessThanOrEqual(MAX_REPLY_PARTS);
      expect(parts.length === 0, `round ${round}`).toBe(text.trim() === "");
      for (const part of parts) {
        expect(part.length, `round ${round}`).toBeLessThanOrEqual(REPLY_PART_CHARS);
        expect(part.trim(), `round ${round}`).not.toBe("");
        expect(part.isWellFormed(), `round ${round}`).toBe(true);
      }
    }
  });
});
