/** The sidebar's order holds still: sessions that work together write every few seconds and used to trade places between the look and the click. */
import { describe, expect, it } from "vitest";

import type { Session } from "./model";
import { STEADY_MS, steady } from "./steady";

const s = (key: string, at: number, state: Session["state"] = "working"): Session => ({
  key,
  hostId: "h",
  run: undefined,
  session: key,
  folder: "~/a",
  title: key,
  state,
  at,
  harness: "claude",
});
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const keys = (list: readonly Session[]) => list.map((x) => x.key).join("");

describe("the order of the rows", () => {
  it("is not traded between working sessions inside a minute", () => {
    let r = steady(undefined, [s("a", 3), s("b", 2), s("c", 1)], 1_000, false);
    expect(keys(r.list)).toBe("abc");
    for (let t = 1; t < 10; t++) {
      // c, then b, then a write last: a fresh sort would reorder each time
      const fresh = [s("a", 3), s("b", 2), s("c", 1)].map((x, i) => (i === t % 3 ? { ...x, at: 100 + t } : x)).sort((x, y) => y.at - x.at);
      r = steady(r.held, fresh, 1_000 + t * 5_000, false);
      expect(keys(r.list)).toBe("abc");
    }
  });

  it("takes the fresh sort after a minute, but not while a pointer is on the list", () => {
    const first = steady(undefined, [s("a", 3), s("b", 2)], 0, false);
    const fresh = [s("b", 9), s("a", 3)];
    expect(keys(steady(first.held, fresh, STEADY_MS + 1, true).list)).toBe("ab");
    expect(keys(steady(first.held, fresh, STEADY_MS - 1, false).list)).toBe("ab");
    expect(keys(steady(first.held, fresh, STEADY_MS + 1, false).list)).toBe("ba");
  });

  it("shows a new session at once, drops a gone one, and shows what a row now says", () => {
    const first = steady(undefined, [s("a", 3), s("b", 2), s("c", 1)], 0, false);
    const r = steady(first.held, [s("n", 9), s("a", 3), s("b", 5)], 1_000, true);
    expect(keys(r.list)).toBe("nab");
    expect(r.list.find((x) => x.key === "b")?.at).toBe(5);
  });
});

describe("a session that starts waiting on the person", () => {
  it("rises at once, but not under a finger, and not again while it keeps waiting", () => {
    const first = steady(undefined, [s("a", 3), s("b", 2), s("c", 1)], 0, false);
    const fresh = [s("c", 9, "asking"), s("a", 3), s("b", 2)];
    expect(keys(steady(first.held, fresh, 1_000, true).list)).toBe("abc");
    const r = steady(first.held, fresh, 1_000, false);
    expect(keys(r.list)).toBe("cab");
    const next = steady(r.held, [s("c", 9, "asking"), s("b", 20), s("a", 3)], 2_000, false);
    expect(keys(next.list)).toBe("cab");
  });

  it("rises when the finger lifts if it started to wait while the list was held", () => {
    const first = steady(undefined, [s("a", 3), s("c", 1)], 0, false);
    const fresh = [s("c", 9, "asking"), s("a", 3)];
    const held = steady(first.held, fresh, 1_000, true);
    expect(keys(held.list)).toBe("ac");
    expect(keys(steady(held.held, fresh, 2_000, false).list)).toBe("ca");
  });
});

describe("the sidebar's wiring", () => {
  const src = fs.readFileSync(new URL("./CodeSidebarColumn.tsx", import.meta.url), "utf8");
  it("draws the held order with the touch props", () => {
    expect(src).toContain("useSteady(sorted.listed)");
    expect(src).toContain("<View {...touch}>");
  });
});
