/** Which rows of a thread stand for a run of messages other sessions sent (`peers`): the first of a run holds them all, the rest hold none, and no other row has any. */
import { describe, expect, it } from "vitest";

import type { Row } from "../data/rows";
import { type ListItem, listItemsOf } from "./items";

const peer = (id: string, from: string, s: number): Row => ({
  kind: "peer",
  id,
  from,
  text: `words of ${id}`,
  ts: `2026-11-11T10:00:${String(s).padStart(2, "0")}Z`,
});
const reply = (id: string, s: number): Row => ({ kind: "assistant", id, text: "ok", ts: `2026-11-11T10:00:${String(s).padStart(2, "0")}Z` });
const NOW = Date.parse("2026-11-11T10:05:00Z");
const itemsOf = (rows: readonly Row[], held: ReadonlyMap<string, ListItem> = new Map()) => listItemsOf(rows, held, NOW, () => 1);
const runs = (items: readonly ListItem[]) => Object.fromEntries(items.map((l) => [l.id, l.peers?.map((m) => m.id)]));

describe("the runs of other sessions' messages", () => {
  const rows: Row[] = [
    { kind: "user", id: "u1", text: "go", ts: "2026-11-11T10:00:00Z" } as Row,
    peer("p1", "Build", 1),
    peer("p2", "Build", 2),
    peer("p3", "Docs", 3),
    reply("a1", 4),
    peer("p4", "Docs", 5),
    reply("a2", 6),
  ];

  it("are held by their first row, and a row between two ends one", () => {
    expect(runs(itemsOf(rows))).toEqual({ u1: undefined, p1: ["p1", "p2", "p3"], p2: [], p3: [], a1: undefined, p4: ["p4"], a2: undefined });
  });

  it("keep every row a list item of its own, in the thread's order", () => {
    expect(
      itemsOf(rows)
        .map((l) => l.id)
        .reverse(),
    ).toEqual(rows.map((r) => r.id));
  });

  it("end where a time stands over a row, which opens a run of its own, so no time is folded away", () => {
    // p2 comes three hours after p1: the thread says the time over it
    const late: Row = { kind: "peer", id: "p2", from: "Build", text: "later", ts: "2026-11-11T13:00:02Z" };
    const after: Row = { kind: "peer", id: "p3", from: "Docs", text: "then", ts: "2026-11-11T13:00:03Z" };
    const items = listItemsOf([peer("p1", "Build", 1), late, after], new Map(), Date.parse("2026-11-11T14:00:00Z"), () => 1);
    expect(runs(items)).toEqual({ p1: ["p1"], p2: ["p2", "p3"], p3: [] });
    expect(items.find((l) => l.id === "p2")?.stamp).not.toBeNull();
    expect(items.find((l) => l.id === "p3")?.stamp).toBeNull();
  });

  it("move to the row above once history brings one: the old first row holds none, the new one holds them all", () => {
    const first = itemsOf(rows.slice(1, 4));
    expect(runs(first)).toEqual({ p1: ["p1", "p2", "p3"], p2: [], p3: [] });
    const held = new Map(first.map((l) => [l.id, l]));
    const paged = itemsOf([peer("p0", "Docs", 0), ...rows.slice(1, 4)], held);
    expect(runs(paged)).toEqual({ p0: ["p0", "p1", "p2", "p3"], p1: [], p2: [], p3: [] });
    expect(paged.find((l) => l.id === "p1")).not.toBe(held.get("p1"));
    expect(paged.find((l) => l.id === "p3")).toBe(held.get("p3"));
  });

  it("are the same objects while the run says the same, and another for the first row once the run grows", () => {
    const first = itemsOf(rows.slice(0, 3));
    const held = new Map(first.map((l) => [l.id, l]));
    const same = itemsOf(rows.slice(0, 3), held);
    expect(same.map((l) => held.get(l.id) === l)).toEqual([true, true, true]);
    const grown = itemsOf(rows.slice(0, 4), held);
    const of = (id: string) => grown.find((l) => l.id === id);
    expect(of("p1")).not.toBe(held.get("p1"));
    expect(of("p1")?.peers?.map((m) => m.id)).toEqual(["p1", "p2", "p3"]);
    expect(of("u1")).toBe(held.get("u1"));
  });
});
