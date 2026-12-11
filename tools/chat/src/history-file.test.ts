// biome-ignore-all lint/security/noSecrets: made-up words, which only look random.
// A history file as `--import-history` takes it, and the body made of it: what the app's own deep import sends (the person's words, dated, each with the opening
// of the other side's message before it), read back by the protocol's own parser.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sourceOrigins } from "@sylo/protocol/client/frames";
import { HISTORY_REPLY_POINTS, parseHistory } from "@sylo/protocol/client/history";
import { describe, expect, it } from "vitest";
import { type HistoryFile, historyOfFile, noonOf, readHistoryFile } from "./history-file.ts";
import { readHistory } from "./history-read.ts";
import { UsageError } from "./options.ts";

const NOON = (day: string): number => Date.parse(`${day}T12:00:00Z`);

const file: HistoryFile = {
  conversations: [
    {
      day: "2023-05-20",
      messages: [
        { role: "person", text: "I adopted a beagle last week and called her Juno." },
        { role: "other", text: `Congratulations on Juno! ${"Beagles love long walks. ".repeat(40)}` },
        { role: "person", text: "Any tips for   crate\ntraining?" },
        { role: "other", text: "Keep sessions short." },
      ],
    },
    {
      messages: [
        { role: "other", text: "Welcome back." },
        { role: "person", text: "Here is my tracker:\n```\nbooks = ['a', 'b']\n```\nCan you tidy it?", at: Date.parse("2023-05-18T09:30:00Z") },
        { role: "person", text: "And one more thing, with no time of its own." },
        { role: "person", text: "And one more thing, with no time of its own." },
        { role: "person", text: "```\nonly code\n```" },
      ],
    },
    { messages: [{ role: "person", text: "No time anywhere in this conversation." }] },
  ],
};

describe("a history file", () => {
  it("is read as the format holds it, and refused with a line that names the place and none of the words", () => {
    expect(readHistoryFile(file)).toEqual({ ok: true, file });
    expect(readHistoryFile({ from: "file", conversations: [] })).toMatchObject({ ok: true });
    const refusals: [unknown, string][] = [
      [[], "a history file is an object with conversations"],
      [{ conversations: [], notes: [] }, "a history file has a member the format doesn't: notes"],
      [{ from: "somewhere", conversations: [] }, `from is one of ${sourceOrigins.join(", ")}`],
      [{ conversations: [{}] }, "conversation 1 has no messages"],
      [{ conversations: [{ messages: [{ role: "assistant", text: "SECRET" }] }] }, "conversation 1 message 1 role is one of person, other"],
      [{ conversations: [{ messages: [{ role: "person", text: 4 }] }] }, "conversation 1 message 1 text is a string"],
      [
        { conversations: [{ messages: [{ role: "person", text: "SECRET", day: "2023-02-30" }] }] },
        "conversation 1 message 1 day is a calendar day, YYYY-MM-DD",
      ],
      [
        { conversations: [{ messages: [{ role: "person", text: "SECRET", at: 1.5 }] }] },
        "conversation 1 message 1 at is milliseconds since the epoch, a whole number",
      ],
      [{ conversations: [{ day: "2023-05-01", at: 5, messages: [] }] }, "conversation 1 gives both at and day: one of them"],
      [{ conversations: [{ messages: [{ role: "person", text: "SECRET", seq: 1 }] }] }, "conversation 1 message 1 has a member the format doesn't: seq"],
    ];
    for (const [value, problem] of refusals) {
      expect(readHistoryFile(value)).toEqual({ ok: false, problem });
    }
  });

  it("gives a day as noon UTC, which no zone within eleven hours of UTC reads as another day", () => {
    expect(noonOf("2023-05-20")).toBe(NOON("2023-05-20"));
    expect(noonOf("2023-02-29")).toBeUndefined();
    expect(noonOf("20 May")).toBeUndefined();
    for (const timeZone of ["Pacific/Pago_Pago", "America/Los_Angeles", "UTC", "Asia/Tokyo", "Pacific/Noumea"]) {
      const day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(NOON("2023-05-20"));
      expect(day).toBe("2023-05-20");
    }
  });
});

describe("the body of a history file", () => {
  const built = historyOfFile(file);

  it("is a body the protocol reads back: the person's messages alone, sorted by time, each conversation numbered from its first message", () => {
    const parsed = parseHistory(built.text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect(parsed.header).toEqual({ history: 1, from: "file", messages: 4, conversations: 2 });
    expect(parsed.lines.map((line) => [line.c, line.at, line.t])).toEqual([
      // The second conversation's messages are earlier, so it is conversation 0 of the body.
      [0, Date.parse("2023-05-18T09:30:00Z"), "Here is my tracker: Can you tidy it?"],
      [0, Date.parse("2023-05-18T09:30:00Z"), "And one more thing, with no time of its own."],
      [1, NOON("2023-05-20"), "I adopted a beagle last week and called her Juno."],
      [1, NOON("2023-05-20"), "Any tips for crate training?"],
    ]);
  });

  it("carries the other side's words only as the opening of the message each of the person's follows, cut to the protocol's 200 code points", () => {
    const parsed = parseHistory(built.text);
    const lines = parsed.ok ? parsed.lines : [];
    expect(lines.map((line) => line.r?.slice(0, 24))).toEqual(["Welcome back.", undefined, undefined, "Congratulations on Juno!"]);
    expect(Array.from(lines[3]?.r ?? "").length).toBe(HISTORY_REPLY_POINTS);
    // Nothing of the other side's is a message of its own, and none of its words past the opening is in the body at all.
    expect(built.text).not.toContain("Keep sessions short");
    expect(built.text.match(/Beagles love long walks/gu)?.length).toBeLessThan(10);
  });

  it("counts what it left out, as the app does: a repeat within a conversation, words that were only code, a message with no time anywhere", () => {
    expect(built).toMatchObject({
      from: "file",
      messages: 4,
      conversations: 2,
      held: 7,
      repeats: 1,
      empty: 1,
      undated: 1,
      others: 3,
      replies: 2,
      firstDay: "2023-05-18",
      lastDay: "2023-05-20",
    });
    expect(built.bytes).toBe(new TextEncoder().encode(built.text).length);
    expect(built.problem).toBeUndefined();
  });

  it("says a file with nothing of the person's to send holds nothing, and files it under the origin it names", () => {
    expect(historyOfFile({ conversations: [{ day: "2023-05-20", messages: [{ role: "other", text: "Hello?" }] }] })).toMatchObject({
      text: "",
      problem: "empty",
    });
    expect(historyOfFile({ from: "unknown", conversations: [{ day: "2023-05-20", messages: [{ role: "person", text: "Hello." }] }] })).toMatchObject({
      from: "unknown",
      messages: 1,
    });
  });

  it("makes of the edge test's history exactly the body that test sends, so the body the real edge replays there is this client's", () => {
    const kept = JSON.parse(readFileSync(new URL("../../../apps/edge/src/fixtures/bench-history.json", import.meta.url), "utf8")) as {
      input: unknown;
      body: string;
    };
    const read = readHistoryFile(kept.input);
    expect(read.ok).toBe(true);
    expect(read.ok ? historyOfFile(read.file).text : "").toBe(kept.body);
  });
});

describe("the body of a history file, with the other side's answers (capability history_replies)", () => {
  const talk: HistoryFile = {
    conversations: [
      {
        day: "2023-05-21",
        messages: [
          { role: "person", text: "Where should we eat in Rome?" },
          { role: "other", text: `Try Roscioli near Campo de' Fiori. ${"More detail. ".repeat(10)}` },
          { role: "other", text: "Book ahead." },
          { role: "person", text: "Thanks!" },
          { role: "other", text: "Enjoy your trip." },
        ],
      },
    ],
  };

  it("carries each answer whole after the message it follows, up to the protocol's 4000 code points, and none without being asked", () => {
    // Break: the told pass shown only the 200-point opening, or a server that never said the capability sent a member it would refuse the body for.
    const parsed = parseHistory(historyOfFile(talk, { answers: true }).text);
    const lines = parsed.ok ? parsed.lines : [];
    expect(lines.map((line) => line.a)).toEqual([`Try Roscioli near Campo de' Fiori. ${"More detail. ".repeat(10).trim()} Book ahead.`, "Enjoy your trip."]);
    const plain = parseHistory(historyOfFile(talk).text);
    expect((plain.ok ? plain.lines : []).some((line) => line.a !== undefined)).toBe(false);
  });

  it("drops the answers of the oldest messages first when the body would pass its 16 MiB, and never the person's words", () => {
    const big = "x".repeat(3900);
    const many: HistoryFile = {
      conversations: Array.from({ length: 4600 }, (_, at) => ({
        day: "2023-05-21",
        messages: [
          { role: "person" as const, text: `question ${at}` },
          { role: "other" as const, text: `${big} ${at}` },
        ],
      })),
    };
    const made = historyOfFile(many, { answers: true });
    expect(made.problem).toBeUndefined();
    expect(made.messages).toBe(4600);
    const parsed = parseHistory(made.text);
    const lines = parsed.ok ? parsed.lines : [];
    expect(lines[0]?.a).toBeUndefined();
    expect(lines.at(-1)?.a).toBe(`${big} 4599`);
  });
});

describe("the file of --import-history", () => {
  it("is read into the body from this machine, and a file that can't go is a bad argument said in a line with none of its words", () => {
    const folder = mkdtempSync(join(tmpdir(), "history-read-"));
    const path = (name: string, text: string): string => {
      writeFileSync(join(folder, name), text);
      return join(folder, name);
    };
    expect(readHistory(path("good.json", JSON.stringify(file)))).toEqual(historyOfFile(file));
    expect(() => readHistory(join(folder, "none.json"))).toThrow(UsageError);
    expect(() => readHistory(path("bad.json", "{not json"))).toThrow("--import-history takes a history file: a JSON file that can be read");
    expect(() => readHistory(path("shape.json", JSON.stringify({ conversations: [{ messages: [{ role: "user", text: "SECRET" }] }] })))).toThrow(
      "--import-history: conversation 1 message 1 role is one of person, other",
    );
    expect(() =>
      readHistory(path("empty.json", JSON.stringify({ conversations: [{ day: "2023-05-20", messages: [{ role: "other", text: "Hello?" }] }] }))),
    ).toThrow("--import-history: the history can't be sent: it holds no dated message of the person's");
  });
});
