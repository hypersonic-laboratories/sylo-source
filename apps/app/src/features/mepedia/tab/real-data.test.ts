// A build with a backend has no source that marks a fact waiting or reports an update job yet, so what it draws has none of those states.
import { describe, expect, it } from "vitest";

import { DAY } from "../../things/time";
import { factsOfNotes, factsOfPages } from "../front/new-view";
import { buildIndex } from "../growth/aggregate";
import { periodAt } from "../growth/periods";
import type { NotedLine } from "../noted/source";
import { NO_PARTS, type PageEntry } from "../pages/source";
import type { TabData } from "./data";
import { jobRunning, waitingLine, withState } from "./pipeline";
import { rowsOf, waitingByPage } from "./row-list";
import { scopeOf } from "./scope";

const NOW = new Date(2026, 9, 30, 12).getTime();

function note(id: string, extra: Partial<NotedLine> = {}): NotedLine {
  return { id, text: `Fact ${id}`, at: NOW - DAY, by: "sylo", ...extra } as NotedLine;
}
const ana = {
  id: "ana",
  kind: "person",
  name: "Ana",
  ring: 2,
  lines: [{ id: "n1", text: "Fact n1", at: NOW - DAY }],
  links: [],
  at: NOW - DAY,
  second: "1 fact",
  preview: "Fact n1",
} as unknown as PageEntry;

describe("real data shows no waiting state", () => {
  it("facts read off notes with no waiting field are on a page or kept, never waiting", () => {
    const facts = factsOfNotes([note("n1"), note("n2"), note("n3", { sensitive: true })], [ana]).map(withState);
    expect(facts.map((f) => f.state)).toEqual(["onPage", "kept", "kept"]);
  });
  it("facts read off the pages' own lines are on their page", () => {
    const facts = factsOfPages([ana], NO_PARTS).map(withState);
    expect(facts.length).toBeGreaterThan(0);
    expect(facts.every((f) => f.state === "onPage")).toBe(true);
  });
  it("so no page has a badge, no fact a box, and the update line is silent", () => {
    const facts = factsOfNotes([note("n1"), note("n2")], [ana]).map(withState);
    expect(waitingByPage(facts).size).toBe(0);
    expect(waitingLine(facts.filter((f) => f.state === "waiting").length)).toBeUndefined();
    expect(jobRunning(null)).toBe(false);
    const index = buildIndex(facts, [ana], NOW);
    const p = periodAt("week", NOW, NOW);
    const scope = scopeOf(index, p.start, p.end);
    const data = { unwritten: new Set<string>(), sourceRow: () => undefined } as unknown as TabData;
    const rows = rowsOf({ list: "pages", scope, data, group: null, barred: false, waitingPages: waitingByPage(facts) });
    for (const r of rows) if (r.k === "page") expect(r.waiting).toEqual([]);
  });
  it("a note a source marks waiting does reach the tab as waiting", () => {
    const facts = factsOfNotes([note("n1", { waiting: true }), note("n2")], [ana]).map(withState);
    expect(facts.map((f) => f.state)).toEqual(["waiting", "kept"]);
  });
});
