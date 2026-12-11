// Done's virtualized list (./done-list.ts): its shown tasks as month headings and rows, as the section drew them before it was a list.
import { describe, expect, test } from "vitest";

import { doneItems } from "./done-list";
import { DONE_SHOWN, moreWords } from "./tasks";
import { DAY } from "./time";
import type { Thing } from "./types";

const NOW = new Date(2026, 9, 23, 12, 0).getTime();
const done = (id: string, daysAgo: number): Thing => ({ id, title: id, state: "done", closedAt: NOW - daysAgo * DAY });
/** `n` finished tasks, the newest first, each one day older than the one before. */
const many = (n: number): Thing[] => Array.from({ length: n }, (_, i) => done(`t${i}`, i));
const kinds = (items: ReturnType<typeof doneItems>) => items.map((item) => item.kind);

describe("Done's items", () => {
  test("only today's tasks, up to a page, are rows with no heading", () => {
    const items = doneItems([done("a", 0), done("b", 0)], DONE_SHOWN, NOW);
    expect(kinds(items)).toEqual(["row", "row"]);
  });

  test("an earlier day brings a month heading, whatever few they are", () => {
    const items = doneItems([done("a", 0), done("b", 40)], DONE_SHOWN, NOW);
    expect(kinds(items)).toEqual(["row", "month", "row"]);
  });

  test("only the first `count` tasks are items, and more with each Show more", () => {
    const things = many(500);
    const rows = (count: number) => doneItems(things, count, NOW).filter((item) => item.kind === "row");
    expect(rows(DONE_SHOWN)).toHaveLength(DONE_SHOWN);
    expect(rows(DONE_SHOWN * 3)).toHaveLength(DONE_SHOWN * 3);
    expect(rows(10_000)).toHaveLength(500);
  });

  test("a later month's heading has room above it, the first group's none", () => {
    const items = doneItems(many(120), 120, NOW);
    const months = items.filter((item) => item.kind === "month");
    expect(months.length).toBeGreaterThan(2);
    expect(months.map((m) => (m.kind === "month" ? m.later : null))).toContain(true);
  });

  test("every item has its own key, and a row's key is its task's", () => {
    const items = doneItems(many(300), 300, NOW);
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
    const first = items.find((item) => item.kind === "row");
    expect(first?.key).toBe("row:t0");
  });

  test("nothing is nothing", () => {
    expect(doneItems([], DONE_SHOWN, NOW)).toEqual([]);
  });
});

describe("the Show more words", () => {
  const base = { moreDone: false, loadingDone: false, paged: true, limit: DONE_SHOWN, title: "Done" };
  test("rows read back and not shown: the next page", () => {
    const words = moreWords({ ...base, hidden: 300 });
    expect(words.text).toBe("Show more");
    expect(words.label).toBe("Show 20 more");
    expect(words.hint).toBe("Shows the next 20 in Done");
  });

  test("the last few say how many", () => {
    expect(moreWords({ ...base, hidden: 7 }).label).toBe("Show 7 more");
  });

  test("all shown: read further back, reading, or fold back", () => {
    expect(moreWords({ ...base, hidden: 0, moreDone: true }).text).toBe("Show more");
    expect(moreWords({ ...base, hidden: 0, moreDone: true, loadingDone: true }).text).toBe("Reading more…");
    const fold = moreWords({ ...base, hidden: 0 });
    expect(fold.text).toBe("Show fewer");
    expect(fold.hint).toBe("Keeps the first 20");
  });

  test("a section that is not Done shows the other rows at once", () => {
    const words = moreWords({ hidden: 30, moreDone: false, loadingDone: false, paged: false, limit: 8, title: "To Do" });
    expect(words.label).toBe("Show 30 more");
    expect(words.hint).toBe("Shows the remaining 30 in To Do");
  });
});
