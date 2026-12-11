// What a chart names and what it folds into Other.
import { describe, expect, it } from "vitest";

import { busiestApps, countApps, countIn, countItems, GROUP_BY, GROUPS, namedApps, slicesOf, stackOrder, sumApps, sumCounts, totalOf } from "./groups";

describe("the groups", () => {
  it("counts an item once and by where it came from", () => {
    const counts = countItems([
      {},
      { source: { app: "remote", by: "app" } },
      { source: { app: "a-expenses", by: "app" } },
      { source: { app: "a-trips", by: "app" } },
      { source: { app: "routine", by: "sylo" } },
    ]);
    expect(counts).toEqual({ chat: 1, remote: 1, app: 2, routine: 1 });
    expect(totalOf(counts)).toBe(5);
    expect(totalOf(sumCounts([counts, { chat: 2 }]))).toBe(7);
  });

  it("names the groups that hold 6% or more, at most six, and folds the rest into Other", () => {
    const slices = slicesOf({ chat: 50, tasks: 30, remote: 10, routine: 6, app: 3, import: 1 });
    expect(slices.map((s) => s.id)).toEqual(["chat", "tasks", "remote", "routine", "other"]);
    const other = slices.at(-1);
    expect(other?.members).toEqual(["app", "import"]);
    expect(other?.n).toBe(4);
    expect(totalOf({ chat: 50, tasks: 30, remote: 10, routine: 6 }) + (other?.n ?? 0)).toBe(100);
  });

  it("keeps a lone small group by its own name: there is nothing to fold it with", () => {
    expect(slicesOf({ chat: 100, call: 1 }).map((s) => s.id)).toEqual(["chat", "call"]);
    expect(slicesOf({})).toEqual([]);
  });

  it("stacks in the registry's order with Other on top, and reads what a bar holds of a slice", () => {
    const slices = slicesOf({ call: 8, routine: 5, chat: 40, app: 20, import: 1, tasks: 1 }, 3, 0);
    const order = stackOrder(slices).map((s) => s.id);
    expect(order.at(-1)).toBe("other");
    expect(order.indexOf("chat")).toBeLessThan(order.indexOf("app"));
    const other = slices.find((s) => s.id === "other");
    expect(other && countIn({ import: 2, tasks: 1, chat: 9 }, other)).toBe(3);
  });

  it("gives every group its own hue and keeps grey for Other", () => {
    const hues = GROUPS.map((g) => g.light);
    expect(new Set(hues).size).toBe(hues.length);
    expect(new Set(GROUPS.map((g) => g.dark)).size).toBe(GROUPS.length);
    expect(GROUP_BY.other.light).toMatch(/^#A9A69F$/i);
    for (const g of GROUPS) if (g.id !== "other") expect(g.light).not.toBe(GROUP_BY.other.light);
  });
});

describe("the apps inside Apps", () => {
  it("counts a hub app's work by app, and nothing else", () => {
    const apps = countApps([
      {},
      { source: { app: "remote", by: "app" } },
      { source: { app: "a-expenses", by: "app" } },
      { source: { app: "a-expenses", by: "app" } },
      { source: { app: "a-trips", by: "app" } },
    ]);
    expect(apps).toEqual({ "a-expenses": 2, "a-trips": 1 });
  });

  it("keeps the busiest few, as the wire does, and adds days together", () => {
    const five = { "a-a": 5, "a-b": 4, "a-c": 3, "a-d": 2, "a-e": 1 };
    expect(Object.keys(busiestApps(five))).toEqual(["a-a", "a-b", "a-c", "a-d"]);
    expect(sumApps([{ "a-a": 1 }, undefined, { "a-a": 2, "a-b": 1 }])).toEqual({ "a-a": 3, "a-b": 1 });
  });

  it("names the apps busiest first and says what the days left unnamed", () => {
    // two days of three apps each name only their busiest: 7 items in Apps, 5 named
    const named = namedApps({ "a-b": 2, "a-a": 3 }, 7);
    expect(named.list).toEqual([
      { id: "a-a", n: 3 },
      { id: "a-b", n: 2 },
    ]);
    expect(named.rest).toBe(2);
    expect(namedApps({}, 0)).toEqual({ list: [], rest: 0 });
  });
});
