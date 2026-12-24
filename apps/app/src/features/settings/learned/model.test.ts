// What your Sylo learned: lines gathered by kind newest first, the day each was learned, Forget's name, and a refusal a state.
import { knowToldSchema } from "@sylo/protocol/client/know-how";
import { describe, expect, it } from "vitest";

import { DAY } from "../../things/time";

import { type KnowHowLine, learnedGroups, learnedLabel, learnedWords, problemOf, problemWords, reflectedLabel, timeOf, toldRows } from "./model";
import { sampleLines, sampleReflected, sampleTold } from "./sample";

/** Times and dates use no-break spaces between their parts. */
const plain = (text: string): string => text.replace(/\s/g, " ");
const NOW = new Date(2026, 9, 22, 9, 41).getTime();
const line = (id: number, kind: KnowHowLine["kind"], daysAgo: number, text = `Note ${id}.`): KnowHowLine => ({
  id,
  kind,
  text,
  at: new Date(NOW - daysAgo * DAY).toISOString(),
});

describe("the day a note was learned", () => {
  it("says today, yesterday, days ago within the week, and the date after", () => {
    expect(learnedLabel(NOW - 60_000, NOW)).toBe("Learned today");
    expect(learnedLabel(NOW - DAY, NOW)).toBe("Learned yesterday");
    expect(learnedLabel(NOW - 3 * DAY, NOW)).toBe("Learned 3 days ago");
    expect(learnedLabel(NOW - 6 * DAY, NOW)).toBe("Learned 6 days ago");
    expect(plain(learnedLabel(NOW - 12 * DAY, NOW))).toBe("Learned Oct 10");
  });

  it("reads a time after now (a clock apart) as today", () => {
    expect(learnedLabel(NOW + 5 * 60_000, NOW)).toBe("Learned today");
  });

  it("says when it last looked back", () => {
    expect(plain(reflectedLabel(NOW - 3_600_000, NOW))).toBe("Last looked back today at 8:41 AM");
    expect(plain(reflectedLabel(NOW - DAY, NOW))).toBe("Last looked back yesterday at 9:41 AM");
    expect(plain(reflectedLabel(NOW - 9 * DAY, NOW))).toBe("Last looked back Oct 13");
  });

  it("takes an ISO time, and nothing else", () => {
    expect(timeOf("2026-10-22T09:41:00.000Z")).toBe(Date.parse("2026-10-22T09:41:00.000Z"));
    expect(timeOf(undefined)).toBeUndefined();
    expect(timeOf("not a time")).toBeUndefined();
  });
});

describe("the standing instructions", () => {
  it("are drawn in the order given, each with its words and the day it was said", () => {
    const told = (id: number, daysAgo: number) => ({ id, text: `Rule ${id}.`, at: new Date(NOW - daysAgo * DAY).toISOString() });
    const rows = toldRows([told(9, 0), told(7, 1), told(4, 3), told(2, 12)], NOW).map((row) => ({ ...row, said: plain(row.said) }));
    expect(rows).toEqual([
      { id: 9, text: "Rule 9.", said: "You said this today" },
      { id: 7, text: "Rule 7.", said: "You said this yesterday" },
      { id: 4, text: "Rule 4.", said: "You said this 3 days ago" },
      { id: 2, text: "Rule 2.", said: "You said this Oct 10" },
    ]);
    expect(toldRows([], NOW)).toEqual([]);
  });

  it("have a sample the wire would take, newest first", () => {
    const told = sampleTold(NOW);
    expect(told.every((each) => knowToldSchema.safeParse(each).success)).toBe(true);
    expect(told.map((each) => each.at)).toEqual(
      told
        .map((each) => each.at)
        .sort()
        .reverse(),
    );
  });
});

describe("the notes in groups", () => {
  it("gathers by kind, newest first, with a name for each Forget", () => {
    const groups = learnedGroups([line(1, "way", 9), line(2, "tool", 5), line(3, "way", 2), line(4, "way", 2, "Same day, later id."), line(5, "tool", 1)], NOW);
    expect(groups.map((g) => g.title)).toEqual(["How to work with you", "Your apps and commands"]);
    expect(groups[0]?.rows.map((r) => r.id)).toEqual([4, 3, 1]);
    expect(groups[1]?.rows.map((r) => r.id)).toEqual([5, 2]);
    expect(groups[0]?.rows[0]).toMatchObject({ text: "Same day, later id.", forgetName: "Forget: Same day, later id.", learned: "Learned 2 days ago" });
  });

  it("leaves out an empty group and shows a kind it doesn't know as how to work with you", () => {
    expect(learnedGroups([line(1, "tool", 1)], NOW).map((g) => g.key)).toEqual(["tool"]);
    const later = { ...line(1, "way", 1), kind: "habit" } as unknown as KnowHowLine;
    expect(learnedGroups([later], NOW).map((g) => g.key)).toEqual(["way"]);
    expect(learnedGroups([], NOW)).toEqual([]);
  });

  it("makes every Forget name different when the notes are", () => {
    const names = learnedGroups(sampleLines(NOW), NOW).flatMap((g) => g.rows.map((r) => r.forgetName));
    expect(names).toHaveLength(7);
    expect(new Set(names).size).toBe(7);
    for (const name of names) expect(name.startsWith("Forget: ")).toBe(true);
  });
});

describe("a refusal", () => {
  it("is the state the screen draws", () => {
    expect(problemOf({ code: "no_keys" })).toBe("sealed");
    expect(problemOf({ code: "busy" })).toBe("busy");
    expect(problemOf({ code: "unavailable" })).toBe("unavailable");
    expect(problemOf({ code: "not_found" })).toBe("unavailable");
    expect(problemOf({ code: "a-later-code" })).toBe("unavailable");
    expect(problemOf({ outcome: "refused", code: "no_keys" })).toBe("sealed");
    expect(problemOf({ outcome: "offline" })).toBe("offline");
    expect(problemOf({ outcome: "unsupported" })).toBe("unsupported");
  });

  it("has words, and Try again only where it can help", () => {
    const words = problemWords("Sylo");
    for (const why of ["sealed", "offline", "busy", "unavailable", "unsupported"] as const) {
      expect(words[why].title).not.toBe("");
      expect(words[why].line).not.toBe("");
    }
    expect(words.unsupported.again).toBe(false);
    expect(words.sealed.again).toBe(true);
  });
});

describe("the words", () => {
  it("carry the Sylo's name, never a label for the being", () => {
    const words = learnedWords("Pip");
    expect(words.title).toBe("What Pip learned");
    expect(words.note).toBe(
      "Pip looks back over your chats twice a day and keeps a few short notes on how to work with you. These notes shape how Pip acts. It leaves out anything about your health, money or private life.",
    );
    expect(words.empty).toBe("Pip hasn’t learned anything yet. It looks back about twice a day, once you’ve been chatting.");
    expect(words.askTitle(7)).toBe("Forget all 7 notes?");
    const all = JSON.stringify([words, problemWords("Pip")]);
    expect(all).not.toMatch(/\b(agent|assistant|bot|machine)\b/i);
  });
});

describe("the sample", () => {
  it("holds seven notes, none after now, and a look back before now", () => {
    const lines = sampleLines(NOW);
    expect(lines).toHaveLength(7);
    expect(new Set(lines.map((l) => l.id)).size).toBe(7);
    for (const each of lines) {
      expect(Date.parse(each.at)).toBeLessThan(NOW);
      expect([...each.text].length).toBeLessThanOrEqual(140);
    }
    expect(Date.parse(sampleReflected(NOW))).toBeLessThan(NOW);
  });
});
