import { describe, expect, it } from "vitest";

import { HISTORY_SHOWN, historyDays, pageHistory } from "./history";
import type { NotedLine } from "./noted/source";

const names = { person: "Evan", sylo: "Max" };
const line = (over: Partial<NotedLine> & { id: string; text: string; at: number }): NotedLine => ({ by: "sylo", ...over }) as NotedLine;

describe("pageHistory", () => {
  it("lists a noted fact with who noted it, newest first", () => {
    const out = pageHistory({
      notes: [line({ id: "a", text: "Rachel works at Mercy Hospital", at: 10 }), line({ id: "b", text: "Rachel has a dog", at: 20, by: "you" })],
      names,
    });
    expect(out.map((e) => [e.actor, e.what])).toEqual([
      ["Evan", "Added “Rachel has a dog”"],
      ["Max", "Noted “Rachel works at Mercy Hospital”"],
    ]);
  });

  it("gives a reworded fact two lines: Max noted it, then you changed it", () => {
    const out = pageHistory({ notes: [line({ id: "a", text: "Rachel lives in Leeds", at: 10, by: "you", changed: 30 })], names });
    expect(out.map((e) => [e.at, e.actor, e.what])).toEqual([
      [30, "Evan", "Changed it to “Rachel lives in Leeds”"],
      [10, "Max", "Noted “Rachel lives in Leeds”"],
    ]);
  });

  it("never shows the words of a sensitive fact", () => {
    const out = pageHistory({ notes: [line({ id: "a", text: "secret diagnosis", at: 10, sensitive: true })], names });
    expect(JSON.stringify(out)).not.toContain("secret");
    expect(out[0]?.what).toBe("Noted a sensitive fact");
  });

  it("names an import by what it came from, and adds the article's write", () => {
    const out = pageHistory({
      notes: [line({ id: "a", text: "Likes tea", at: 5, by: "import", from: "ChatGPT" })],
      article: { by: "sylo", at: 50, version: 1 },
      names,
    });
    expect(out.map((e) => [e.actor, e.what])).toEqual([
      ["Max", "Created the article from the notes"],
      ["ChatGPT import", "Brought in “Likes tea”"],
    ]);
  });

  it("calls a later write the article written again, and your own an edit", () => {
    expect(pageHistory({ notes: [], article: { by: "sylo", at: 1, version: 3 }, names })[0]?.what).toBe("Wrote the article again from the notes");
    expect(pageHistory({ notes: [], article: { by: "you", at: 1, version: 3 }, names })[0]).toMatchObject({ actor: "Evan", what: "Edited the article" });
  });

  it("cuts a long fact and is the same on every read", () => {
    const notes = [line({ id: "a", text: "x".repeat(400), at: 1 }), line({ id: "b", text: "y", at: 1 })];
    const a = pageHistory({ notes, names });
    expect(a[1]?.what.length).toBeLessThan(200);
    expect(pageHistory({ notes: [...notes].reverse(), names })).toEqual(a);
  });
});

describe("historyDays", () => {
  const now = new Date(2026, 9, 21, 15, 0).getTime();
  const at = (day: number, hour: number) => new Date(2026, 9, day, hour, 0).getTime();
  const entry = (id: string, when: number) => ({ id, at: when, who: "sylo" as const, actor: "Max", what: id });

  it("groups newest-first entries by the day they happened", () => {
    const { days, more } = historyDays([entry("a", at(21, 14)), entry("b", at(21, 9)), entry("c", at(20, 18)), entry("d", at(3, 8))], now);
    expect(days.map((d) => [d.day, d.entries.map((e) => e.id)])).toEqual([
      ["TODAY", ["a", "b"]],
      ["YESTERDAY", ["c"]],
      ["OCT 3", ["d"]],
    ]);
    expect(more).toBe(0);
  });

  it("has no days for no entries", () => {
    expect(historyDays([], now)).toEqual({ days: [], more: 0 });
  });

  it("cuts a long list and says how many it left out", () => {
    const many = Array.from({ length: HISTORY_SHOWN + 7 }, (_, i) => entry(`n${i}`, at(21, 14) - i * 60_000));
    const { days, more } = historyDays(many, now);
    expect(days.flatMap((d) => d.entries)).toHaveLength(HISTORY_SHOWN);
    expect(more).toBe(7);
  });
});
