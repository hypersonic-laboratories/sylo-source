// Recall puts a fact whose day has passed a little below a current one, and nothing is ranked or left out for its age. Pure.
import { describe, expect, it } from "vitest";
import { RECALL_ENDED_FACTOR, type RecallNote, recallBlock, recallIndex, recallNotes } from "./recall.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2026-10-24T10:00:00Z");

function note(id: number, text: string, more: Partial<RecallNote> = {}): RecallNote {
  return { id, at: NOW - 10 * DAY, by: "sylo", text, version: 1, said: true, ...more };
}

const ids = (notes: RecallNote[], message: string, meaning?: ReadonlyMap<number, number>) =>
  recallNotes(recallIndex({ notes, now: NOW, leaveOut: [] }), message, 8, meaning).map((found) => found.note.id);

describe("a fact whose day has passed", () => {
  it("goes below a current fact that matches alike, and stays in the eight", () => {
    const notes = [
      note(1, "Mira is in Lisbon for a conference", { until: "2026-10-10" }),
      note(2, "Mira is at home in Porto for a conference", { until: "2026-11-30" }),
    ];
    expect(ids(notes, "what conference is Mira at")).toEqual([2, 1]);
  });

  it("goes below a current fact nearly as near by meaning, and above one that is clearly farther", () => {
    const notes = [note(1, "Mira stayed at the Hotel Alma", { until: "2026-10-10" }), note(2, "Mira lives in Porto"), note(3, "Mira likes tea")];
    const meaning = new Map([
      [1, 0.62],
      [2, 0.6],
      [3, 0.5],
    ]);
    expect(ids(notes, "completely unrelated words here", meaning).slice(0, 2)).toEqual([2, 1]);
    expect(RECALL_ENDED_FACTOR).toBeLessThan(1);
  });

  it("is kept for as long as it matters: an old fact is ranked for its match alone, and never left out for its age", () => {
    const notes = [note(1, "Mira's grandmother is called Odile", { at: NOW - 3000 * DAY }), note(2, "Mira's grandmother knitted a scarf", { at: NOW - DAY })];
    expect(ids(notes, "what is Mira's grandmother called")[0]).toBe(1);
    const made = recallBlock({
      index: recallIndex({ notes: [notes[0] as RecallNote], now: NOW, leaveOut: [] }),
      message: "what is Mira's grandmother called",
      now: NOW,
    });
    expect(made?.count).toBe(1);
  });

  it("says nothing of an older fact being fresher or staler: two facts that match alike keep their order by weight", () => {
    const notes = [
      note(1, "Mira takes an evening class in welding", { at: NOW - 500 * DAY, importance: 0.6 }),
      note(2, "Mira takes an evening class in salsa", { at: NOW - 12 * DAY, importance: 0.5 }),
    ];
    expect(ids(notes, "what evening class does Mira take")).toEqual([1, 2]);
  });

  it("goes just below the fact that replaced it, though its words match the question better", () => {
    const notes = [
      note(1, "Mira lives in Lisbon, the city she lives in", { faded: true, replacedBy: 2, until: "2026-09-01" }),
      note(2, "Mira lives in Porto"),
      note(3, "Mira lives alone and works from home"),
    ];
    const found = ids(notes, "Mira lives in which city");
    expect(found.indexOf(2)).toBeGreaterThanOrEqual(0);
    expect(found.indexOf(1)).toBe(found.indexOf(2) + 1);
  });

  it("has ended even with no day on it: it ranks at the ended factor, below a current fact that matches alike", () => {
    const notes = [
      note(1, "Mira has a conference in Lisbon", { faded: true, replacedBy: 3 }),
      note(2, "Mira has a conference in Madrid"),
      note(3, "Mira sold her flat"),
    ];
    const found = ids(notes, "which conference does Mira have");
    expect(found.indexOf(2)).toBeGreaterThanOrEqual(0);
    expect(found.indexOf(2)).toBeLessThan(found.indexOf(1));
  });

  it("stays where it is when the fact that replaced it is not found, so the history is answered", () => {
    const notes = [note(1, "Mira lives in Lisbon", { faded: true, replacedBy: 2, until: "2026-09-01" }), note(2, "Mira got a bike")];
    expect(ids(notes, "Mira lives in Lisbon")[0]).toBe(1);
  });
});

describe("a fact a newer one replaced, when the mode leaves it out (lab, supersedesInCode)", () => {
  const notes = [
    note(1, "Mira's locker at the pool is A1234", { faded: true, replacedBy: 2, until: "2026-10-23" }),
    note(2, "Mira's locker at the pool is B5678"),
  ];

  it("is recalled below its replacer as it always was, and by neither a turn's block nor a task's when left out", () => {
    const ask = { message: "which locker is Mira in", now: NOW };
    const kept = recallBlock({ ...ask, index: recallIndex({ notes, now: NOW, leaveOut: [] }) });
    expect(kept?.ids).toEqual([2, 1]);
    const left = recallBlock({ ...ask, index: recallIndex({ notes, now: NOW, leaveOut: [], withoutReplaced: true }) });
    expect(left?.ids).toEqual([2]);
    expect(left?.text).not.toContain("A1234");
    expect(left?.text).not.toContain("no longer current");
  });
});
