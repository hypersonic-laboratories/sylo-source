import { describe, expect, test } from "vitest";

import type { NotedLine } from "../noted/source";
import { inGroup, inSubject, pickLines, savedView, savedWords } from "./saved";

function fact(id: string, over: Partial<NotedLine> = {}): NotedLine {
  return { id, text: `fact ${id}`, at: 1, by: "import", ...over };
}

const LINES: NotedLine[] = [
  fact("1", { about: [{ name: "Mara", kind: "person" }] }),
  fact("2", {
    about: [
      { name: "mara", kind: "person" },
      { name: "Lisbon", kind: "place" },
    ],
  }),
  fact("3", { about: [{ name: "Biscuit", kind: "pet" }] }),
  fact("4", { about: [{ name: "Fernhill", kind: "org" }] }),
  fact("5"),
  fact("6"),
  fact("7", { about: [{ name: "Dr Okafor", kind: "person" }], sensitive: true }),
];

describe("what an import saved", () => {
  test("counts facts by the kind of their main subject, in the lists' order, with the ones about you last", () => {
    const view = savedView(LINES);
    expect(view.total).toBe(7);
    expect(view.groups).toEqual([
      { id: "people", label: "People", count: 3 },
      { id: "work", label: "Work", count: 1 },
      { id: "you", label: "About you", count: 2 },
    ]);
  });

  test("names the subjects most named, one spelling each, and never one only a sensitive fact names", () => {
    const view = savedView(LINES);
    expect(view.subjects.map((subject) => [subject.name, subject.count])).toEqual([
      ["Mara", 2],
      ["Biscuit", 1],
      ["Fernhill", 1],
      ["Lisbon", 1],
    ]);
    expect(JSON.stringify(view)).not.toContain("Okafor");
    expect(view.hidden).toBe(1);
  });

  test("shows the facts a tap on a group or a subject stands for, and all of them with no tap", () => {
    expect(inGroup(LINES, "you").map((line) => line.id)).toEqual(["5", "6"]);
    expect(inSubject(LINES, savedView(LINES).subjects[0]?.key ?? "").map((line) => line.id)).toEqual(["1", "2"]);
    expect(pickLines(LINES, undefined)).toHaveLength(7);
    expect(pickLines(LINES, { kind: "group", id: "people" }).map((line) => line.id)).toEqual(["1", "2", "3"]);
  });

  test("says how many were saved and how many are out of sight", () => {
    expect(savedWords(savedView(LINES))).toBe("Saved 7 facts, 1 hidden because it is sensitive.");
    expect(savedWords(savedView([fact("1")]))).toBe("Saved 1 fact.");
  });
});
