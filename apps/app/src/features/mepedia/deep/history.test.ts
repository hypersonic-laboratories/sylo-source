// What is sent of an export: every message with the day it was said, oldest first, in the protocol's body, read back by the protocol's own parser.
// G1 of the deep-import spec lives here: a long history is never cut to its newest slice.
import { parseHistory } from "@sylo/protocol/client/history";
import { describe, expect, it } from "vitest";

import type { Said, Taken } from "./formats";
import { historyOf } from "./history";

const taken = (talks: Taken["talks"], memory: string[] = [], service: Taken["service"] = "chatgpt"): Taken => ({
  service,
  talks,
  memory,
  messages: talks.reduce((n, talk) => n + talk.said.length, 0),
});
const at = (day: string, time = "12:00:00") => Date.parse(`${day}T${time}Z`);
const body = (history: { text: string }) => {
  const parsed = parseHistory(history.text);
  if (!parsed.ok) throw new Error(`refused: ${parsed.code}`);
  return parsed;
};

describe("a three-year history of 15,000 messages over 1.5 MB (G1)", () => {
  // 600 talks of 25 messages, each a day or two apart across 2023-01-02 to 2025-12-30; every message says something of its own
  const START = at("2023-01-02");
  const END = at("2025-12-30");
  const talks: Taken["talks"][number][] = [];
  let n = 0;
  for (let t = 0; t < 600; t += 1) {
    const base = START + Math.floor(((END - START) * t) / 599);
    const said: Said[] = [];
    for (let m = 0; m < 25; m += 1) {
      n += 1;
      // about 100 bytes of the person's words each, a reply with them: the history is 1.5 MB of words, and more with their replies
      said.push({
        at: base + m * 60_000,
        text: `Message number ${n}: I am planning ${"the details of project ".repeat(3)}${n} in my own words, number ${n}.`,
        reply: `Reply to ${n}. ${"Here is a long answer. ".repeat(40)}`,
      });
    }
    talks.push({ at: base, said });
  }
  const all = taken(talks);
  const built = historyOf([all], "chatgpt");

  it("holds every message, the first day and the last day intact, and nothing cut by size or age", () => {
    expect(all.messages).toBe(15_000);
    expect(built.messages).toBe(15_000);
    const parsed = body(built);
    // what the person wrote is more than a megabyte and a half, and all of it is in the body
    expect(parsed.lines.reduce((bytes, line) => bytes + new TextEncoder().encode(line.t).length, 0)).toBeGreaterThan(1_500_000);
    expect(parsed.lines).toHaveLength(15_000);
    expect(parsed.header).toMatchObject({ history: 1, from: "chatgpt", messages: 15_000, conversations: 600 });
    // all of it, from the first day to the last: a cut to the newest slice (the old 450,000 characters) would start years in
    expect(parsed.lines[0]?.t).toMatch(/^Message number 1: /u);
    expect(parsed.lines[0]?.at).toBe(START);
    expect(parsed.lines.at(-1)?.t).toMatch(/^Message number 15000: /u);
    expect(built.from).toBe("2023-01-02");
    expect(built.to).toBe("2025-12-30");
    expect(new Set(parsed.lines.map((line) => line.t)).size).toBe(15_000);
    // oldest first, whatever the conversations' order
    for (let i = 1; i < parsed.lines.length; i += 1) expect(parsed.lines[i]?.at ?? 0).toBeGreaterThanOrEqual(parsed.lines[i - 1]?.at ?? 0);
  });

  it("fits what Sylo takes of a history, and a person's whole history is a body of megabytes in its parts", () => {
    expect(built.bytes).toBeGreaterThan(1_500_000);
    expect(built.bytes).toBeLessThan(16 * 1024 * 1024);
  });
});

describe("the body", () => {
  it("sends each message with the reply it answers, cut to 200 code points, and a message with no reply with none", () => {
    const reply = "😀".repeat(300);
    const out = historyOf(
      [
        taken([
          {
            at: at("2026-01-01"),
            said: [
              { at: at("2026-01-01"), text: "I live in Lisbon.", reply },
              { at: at("2026-01-02"), text: "And I work there." },
            ],
          },
        ]),
      ],
      "claude",
    );
    const lines = body(out).lines;
    expect(Array.from(lines[0]?.r ?? "")).toHaveLength(200);
    expect(lines[0]?.r).toBe("😀".repeat(200));
    expect(lines[1]).not.toHaveProperty("r");
  });

  it("takes the code out of a message and of a reply, folds white space, and drops a message that was only code", () => {
    const out = historyOf(
      [
        taken([
          {
            at: at("2026-01-01"),
            said: [
              {
                at: at("2026-01-01"),
                text: "```js\nconst secret = 1;\n```\nwhy is this undefined\n\nin my   app",
                reply: "Try this:\n```\nfoo()\n``` then restart",
              },
              { at: at("2026-01-02"), text: "```py\nonly code\n```" },
              { at: at("2026-01-03"), text: "```never closed\nstill code" },
            ],
          },
        ]),
      ],
      "chatgpt",
    );
    const lines = body(out).lines;
    expect(lines.map((line) => line.t)).toEqual(["why is this undefined in my app"]);
    expect(lines[0]?.r).toBe("Try this: then restart");
    expect(out.text).not.toMatch(/secret|foo\(\)|only code|still code/u);
  });

  it("dates a message with no time by its conversation, else by the message before it, and leaves out and counts one with neither", () => {
    const out = historyOf(
      [
        taken([
          { at: at("2026-02-01"), said: [{ text: "first, no time" }, { at: at("2026-02-03"), text: "second" }, { text: "third, no time" }] },
          { said: [{ text: "no time anywhere" }, { at: at("2026-02-05"), text: "fourth" }, { text: "fifth, no time" }] },
        ]),
      ],
      "chatgpt",
    );
    const lines = body(out).lines;
    expect(lines.map((line) => [line.t, line.at])).toEqual(
      [
        ["first, no time", at("2026-02-01")],
        ["second", at("2026-02-03")],
        ["third, no time", at("2026-02-01")],
        ["fourth", at("2026-02-05")],
        ["fifth, no time", at("2026-02-05")],
      ].sort((a, b) => (a[1] as number) - (b[1] as number)),
    );
    expect(out.undated).toBe(1);
  });

  it("drops an exact repeat within a conversation, counts it, and keeps the same words said in another conversation", () => {
    const out = historyOf(
      [
        taken([
          {
            at: at("2026-03-01"),
            said: [
              { at: at("2026-03-01"), text: "I like tea." },
              { at: at("2026-03-02"), text: "I like tea." },
              { at: at("2026-03-03"), text: "i like tea." },
            ],
          },
          { at: at("2026-03-04"), said: [{ at: at("2026-03-04"), text: "I like tea." }] },
        ]),
      ],
      "chatgpt",
    );
    expect(body(out).lines.map((line) => [line.c, line.t])).toEqual([
      [0, "I like tea."],
      [0, "i like tea."],
      [1, "I like tea."],
    ]);
    expect(out.repeats).toBe(1);
  });

  it("sorts oldest first and keeps the export's order for messages of one time", () => {
    const same = at("2026-04-01");
    const out = historyOf(
      [
        taken([
          { at: at("2026-04-02"), said: [{ at: at("2026-04-02"), text: "later" }] },
          {
            at: same,
            said: [
              { at: same, text: "a" },
              { at: same, text: "b" },
            ],
          },
          { at: same, said: [{ at: same, text: "c" }] },
        ]),
      ],
      "chatgpt",
    );
    expect(body(out).lines.map((line) => line.t)).toEqual(["a", "b", "c", "later"]);
  });

  it("sends the service's own notes as one more conversation, a line each, dated at the last message, each line saying which note it is from", () => {
    const out = historyOf(
      [
        taken(
          [
            {
              at: at("2026-05-01"),
              said: [
                { at: at("2026-05-01"), text: "I cook for four." },
                { at: at("2026-05-09"), text: "We moved house." },
              ],
            },
          ],
          ["The person lives in Lisbon.\n- Has two cats.", "=== /people/sam.md ===\n# Sam\nSam is a friend from university."],
          "claude",
        ),
      ],
      "claude",
    );
    const parsed = body(out);
    expect(parsed.header.conversations).toBe(2);
    const notes = parsed.lines.filter((line) => line.c === 1);
    expect(notes.map((line) => line.t)).toEqual(["The person lives in Lisbon.", "Has two cats.", "/people/sam.md: Sam is a friend from university."]);
    expect(notes.every((line) => line.at === at("2026-05-09"))).toBe(true);
    expect(out.memoryLines).toBe(3);
    expect(out.messages).toBe(5);
  });

  it("dates the notes of an export with no messages at the day it is brought in", () => {
    const now = at("2026-06-01");
    const out = historyOf([taken([], ["Lives in Lisbon."], "claude")], "claude", now);
    expect(body(out).lines).toEqual([{ c: 0, at: now, t: "Lives in Lisbon." }]);
    expect(out.from).toBe("2026-06-01");
  });

  it("is empty when the person wrote nothing", () => {
    expect(historyOf([taken([{ at: 1, said: [{ at: 1, text: "```x```" }] }])], "chatgpt")).toMatchObject({ text: "", messages: 0, bytes: 0 });
  });
});

describe("the body with the other side's answers (capability history_replies)", () => {
  const talks: Taken["talks"] = [
    {
      at: at("2026-07-01"),
      said: [
        { at: at("2026-07-01"), text: "Where should we eat in Rome?", answer: "Try Roscioli near Campo de' Fiori.\n\nBook ahead." },
        { at: at("2026-07-02"), text: "Where should we eat in Rome?", answer: "Same again: Roscioli." },
        { at: at("2026-07-03"), text: "Thanks!", reply: "Book ahead.", answer: `Enjoy. ${"😀".repeat(5000)}` },
      ],
    },
  ];

  it("carries each kept message's answer, folded and cut to 4000 code points, and none for a message left out as a repeat", () => {
    // Break: answers never put on the lines, sent past the protocol's cut (the server refuses the body whole), or a repeat's answer moved onto another line.
    const out = historyOf([taken(talks)], "chatgpt", at("2026-08-01"), { answers: true });
    const lines = body(out).lines;
    expect(lines.map((line) => line.t)).toEqual(["Where should we eat in Rome?", "Thanks!"]);
    expect(lines[0]?.a).toBe("Try Roscioli near Campo de' Fiori. Book ahead.");
    expect(Array.from(lines[1]?.a ?? "")).toHaveLength(4000);
    expect(lines[1]?.a?.startsWith("Enjoy. 😀😀")).toBe(true);
    expect(lines[1]?.r).toBe("Book ahead.");
    expect(out.answers).toBe(2);
  });

  it("is, without asking for answers, the body it was before answers were read: byte for byte", () => {
    // Break: an answer sent to a Sylo that never said history_replies, whose parse refuses a line with a member it does not know.
    const out = historyOf([taken(talks)], "chatgpt", at("2026-08-01"));
    expect(out.text).toBe(
      [
        '{"history":1,"from":"chatgpt","messages":2,"conversations":1}',
        `{"c":0,"at":${at("2026-07-01")},"t":"Where should we eat in Rome?"}`,
        `{"c":0,"at":${at("2026-07-03")},"t":"Thanks!","r":"Book ahead."}`,
        "",
      ].join("\n"),
    );
    expect(out).not.toHaveProperty("answers");
  });

  it("leaves out the answers of the oldest messages first when the body would pass 16 MiB, and never a message of the person's", () => {
    // Break: a long export with answers refused as too long, or the person's words cut to make room for what the other side said.
    const big = "x".repeat(3900);
    const many: Taken["talks"] = Array.from({ length: 4600 }, (_, n) => ({
      at: at("2023-05-21") + n * 60_000,
      said: [{ at: at("2023-05-21") + n * 60_000, text: `question ${n}`, answer: `${big} ${n}` }],
    }));
    const out = historyOf([taken(many)], "chatgpt", at("2026-08-01"), { answers: true });
    expect(out.messages).toBe(4600);
    expect(out.bytes).toBeLessThanOrEqual(16 * 1024 * 1024);
    const lines = body(out).lines;
    expect(lines[0]?.t).toBe("question 0");
    expect(lines[0]?.a).toBeUndefined();
    expect(lines.at(-1)?.a).toBe(`${big} 4599`);
    expect(out.answers).toBeGreaterThan(4000);
    expect(out.answers).toBeLessThan(4600);
  });
});
