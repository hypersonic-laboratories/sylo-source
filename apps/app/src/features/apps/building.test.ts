import { describe, expect, it } from "vitest";

import type { RunBook } from "@/features/things/runs";
import { buildingApps, buildingHref, buildingOf, madeBy, sameRows } from "./building";

const going = (runId: string, title: string, app?: { id?: string; state: "building" | "installed" | "failed" }) =>
  ({ runId, title, stop: { state: "none" }, ...(app === undefined ? null : { app }) }) as unknown as RunBook["going"][number];
const ended = (runId: string, title: string, app?: { id?: string; state: "building" | "installed" | "failed"; why?: string }) =>
  ({ runId, title, startedAt: 0, endedAt: 1, ...(app === undefined ? null : { app }) }) as unknown as RunBook["ended"][number];

describe("the apps your Sylo is making", () => {
  it("hands the sidebar the rows it has while a run book that moved says the same of them, and new rows when one changed", () => {
    const book = (title: string): RunBook => ({ going: [going("r1", title, { state: "building" }), going("r3", "Book a table")], ended: [] });
    const first = sameRows(buildingApps(book("Make a habit tracker"), new Set()));
    // the book is a new object after every step of every task: the rows are the same ones
    for (let step = 0; step < 20; step += 1) expect(sameRows(buildingApps(book("Make a habit tracker"), new Set()))).toBe(first);
    const renamed = sameRows(buildingApps(book("Make a mood tracker"), new Set()));
    expect(renamed).not.toBe(first);
    expect(renamed.map((row) => row.name)).not.toEqual(first.map((row) => row.name));
    expect(sameRows([])).toEqual([]);
  });

  it("names the app a task made once it is installed, so a page opened before it had an id can move to it", () => {
    const book: RunBook = {
      going: [going("r1", "x", { id: "a-habits", state: "installed" })],
      ended: [ended("r2", "y", { id: "a-quiz", state: "installed" })],
    };
    expect(madeBy(book, "r1", new Set(["a-habits"]))).toBe("a-habits");
    expect(madeBy(book, "r2", new Set(["a-quiz"]))).toBe("a-quiz");
    // not yet among the person's apps, an unknown task, no task
    expect(madeBy(book, "r1", new Set())).toBeUndefined();
    expect(madeBy(book, "r9", new Set(["a-habits"]))).toBeUndefined();
    expect(madeBy(book, undefined, new Set(["a-habits"]))).toBeUndefined();
  });

  it("lists each task still making an app, named by its id once its draft has one, else by the task", () => {
    const book: RunBook = {
      going: [
        going("r1", "Make a habit tracker", { state: "building" }),
        going("r2", "Make a budget app", { id: "a-budget-board", state: "building" }),
        going("r3", "Book a table"),
      ],
      ended: [],
    };
    expect(buildingApps(book, new Set())).toEqual([
      { runId: "r1", name: "Make a habit tracker" },
      { runId: "r2", id: "a-budget-board", name: "Budget board" },
    ]);
  });

  it("drops an app once it is among the person's apps, and keeps it through the moment its task says installed before the list has it", () => {
    const book: RunBook = {
      going: [going("r2", "x", { id: "a-budget", state: "building" }), going("r4", "y", { id: "a-notes", state: "installed" })],
      ended: [],
    };
    expect(buildingApps(book, new Set(["a-budget", "a-notes"]))).toEqual([]);
    expect(buildingApps(book, new Set(["a-budget"]))).toEqual([{ runId: "r4", id: "a-notes", name: "Notes" }]);
    // a task whose app failed is no row (the chat's card says why)
    expect(buildingApps({ going: [going("r5", "z", { id: "a-x", state: "failed" })], ended: [] }, new Set())).toEqual([]);
  });

  it("opens the app's own address once it has an id, and the task in the query either way", () => {
    expect(buildingHref({ runId: "r 1", name: "x" })).toBe("/apps/_making?run=r%201");
    expect(buildingHref({ runId: "r2", id: "a-budget", name: "x" })).toBe("/apps/a-budget?run=r2");
  });

  it("tells the page building by the address's task, or by the app's id, and the task that ended without it", () => {
    const book: RunBook = {
      going: [going("r2", "Make a budget app", { id: "a-budget", state: "building" })],
      ended: [ended("r9", "Make a quiz", { id: "a-quiz", state: "failed", why: "The self-test failed." })],
    };
    expect(buildingOf(book, { run: "r2", id: "a-_making" }, new Set())).toEqual({ state: "building", app: { runId: "r2", id: "a-budget", name: "Budget" } });
    expect(buildingOf(book, { id: "a-budget" }, new Set())).toMatchObject({ state: "building" });
    expect(buildingOf(book, { id: "a-quiz" }, new Set())).toEqual({ state: "ended", runId: "r9", name: "Quiz", why: "The self-test failed." });
    // a task that ended having installed it, a moment before the list has it: still on its way
    const arriving: RunBook = { going: [], ended: [ended("r7", "Make notes", { id: "a-notes", state: "installed" })] };
    expect(buildingOf(arriving, { id: "a-notes" }, new Set())).toEqual({ state: "building", app: { runId: "r7", id: "a-notes", name: "Notes" } });
    // installed: the page is the app's own; and an address no task speaks for is not building
    expect(buildingOf(book, { id: "a-budget" }, new Set(["a-budget"]))).toBeUndefined();
    expect(buildingOf(book, { id: "a-other" }, new Set())).toBeUndefined();
  });

  it("a model's emoji and marks in a task's title or reason are not drawn", () => {
    expect(buildingApps({ going: [going("r1", "**Make** a quiz 🎉", { state: "building" })], ended: [] }, new Set())[0]?.name).toBe("Make a quiz");
    const book: RunBook = { going: [], ended: [ended("r2", "x", { state: "failed", why: "**It** broke ❌" })] };
    expect(buildingOf(book, { id: "a-q", run: "r2" }, new Set())).toMatchObject({ state: "ended", why: "It broke" });
  });
});
