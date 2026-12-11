// The Tasks list's sections (./tasks.ts): which comes first, and the order inside each.
import { describe, expect, test } from "vitest";

import { byMonth, sectionWords, taskSections } from "./tasks";
import type { Thing, ThingState } from "./types";

const thing = (id: string, state: ThingState, more: Partial<Thing> = {}): Thing => ({ id, title: id, state, ...more });
const ids = (things: readonly Thing[]) => things.map((each) => each.id);

describe("the Tasks sections", () => {
  test("Now comes first while Sylo is working on something, then To Do, then Done", () => {
    const sections = taskSections([thing("a", "done"), thing("b", "watching"), thing("c", "on")]);
    expect(sections.map((section) => section.title)).toEqual(["Now", "To Do", "Done"]);
  });

  test("with nothing running, To Do comes first and Now stays below it, empty", () => {
    const sections = taskSections([thing("a", "done"), thing("b", "watching")]);
    expect(sections.map((section) => section.id)).toEqual(["todo", "progress", "done"]);
    expect(sections[1].things).toEqual([]);
    expect(sections[1].empty).toBe("Nothing is running right now.");
  });

  test("a task waiting on you is in progress, ahead of the ones Sylo is on", () => {
    const [progress] = taskSections([thing("a", "on"), thing("b", "needs"), thing("c", "on")]);
    expect(ids(progress.things)).toEqual(["b", "a", "c"]);
  });

  test("To Do runs by what is due soonest, a task with no time last; Done by the newest first", () => {
    const sections = taskSections([
      thing("later", "watching", { nextAt: 300 }),
      thing("paused", "watching"),
      thing("soon", "watching", { nextAt: 100 }),
      thing("old", "done", { closedAt: 10 }),
      thing("new", "stopped", { closedAt: 20 }),
      thing("failed", "failed", { closedAt: 15 }),
      thing("gone", "ended", { closedAt: 5 }),
    ]);
    expect(ids(sections[0].things)).toEqual(["soon", "later", "paused"]);
    expect(ids(sections[2].things)).toEqual(["new", "failed", "old", "gone"]);
  });

  test("an empty list is three empty sections in the order of nothing in progress", () => {
    expect(taskSections([]).map((section) => section.id)).toEqual(["todo", "progress", "done"]);
  });

  test("a heading is read with how many it holds", () => {
    expect(sectionWords("To Do", 0)).toBe("To Do, no tasks");
    expect(sectionWords("To Do", 1)).toBe("To Do, 1 task");
    expect(sectionWords("Done", 5)).toBe("Done, 5 tasks");
  });
});

describe("a long section under month headings", () => {
  const NOW = new Date(2026, 9, 15, 12).getTime();
  const on = (month: number, day: number) => new Date(2026, month, day, 9).getTime();

  test("a heading leads each month, newest first as given, the year only when it isn't this year", () => {
    const groups = byMonth(
      [
        thing("a", "done", { closedAt: on(9, 12) }),
        thing("b", "done", { closedAt: on(9, 2) }),
        thing("c", "done", { closedAt: on(8, 28) }),
        thing("d", "done", { closedAt: new Date(2025, 11, 30).getTime() }),
      ],
      NOW,
    );
    expect(groups.map((g) => [g.label, ids(g.things)])).toEqual([
      ["October", ["a", "b"]],
      ["September", ["c"]],
      ["December 2025", ["d"]],
    ]);
  });

  test("what happened today sits under no month heading, and earlier months still lead their own", () => {
    const today = new Date(2026, 9, 15, 8).getTime();
    expect(
      byMonth([thing("a", "done", { closedAt: today }), thing("b", "done", { closedAt: today - 60_000 })], NOW).map((g) => [g.label, ids(g.things)]),
    ).toEqual([[null, ["a", "b"]]]);
    expect(byMonth([thing("a", "done", { closedAt: today }), thing("b", "done", { closedAt: on(9, 2) })], NOW).map((g) => [g.label, ids(g.things)])).toEqual([
      [null, ["a"]],
      ["October", ["b"]],
    ]);
  });

  test("a task with no date stays in the month above it, and an undated list has one group with no heading", () => {
    expect(byMonth([thing("a", "done", { closedAt: on(9, 12) }), thing("b", "done")], NOW).map((g) => [g.label, ids(g.things)])).toEqual([
      ["October", ["a", "b"]],
    ]);
    expect(byMonth([thing("a", "on"), thing("b", "on")], NOW).map((g) => [g.label, ids(g.things)])).toEqual([[null, ["a", "b"]]]);
  });
});

describe("to-dos in the sections", () => {
  const todo = (id: string, state: ThingState, more: Partial<Thing> = {}): Thing => ({
    ...thing(id, state, more),
    todo: { addedAt: 0, description: "", cta: null },
  });

  test("To Do follows your Sylo's order for to-dos, and what has no place in it comes after", () => {
    const sections = taskSections(
      [thing("new", "watching", { nextAt: 5 }), todo("a", "watching"), todo("b", "watching"), thing("sample", "watching", { nextAt: 1 })],
      {
        order: ["t:b", "t:a"],
      },
    );
    expect(ids(sections[0].things)).toEqual(["b", "a", "sample", "new"]);
  });

  test("a routine is in the Routines section, not a task: a watch with a cadence or a chore that comes round stays out until it ends", () => {
    const cadence = { every: 6, anchor: 0, words: "every 6 hours", until: "", looks: 1, lookLabel: "Checked a site", lookSite: "example.com", found: [] };
    const things = [
      thing("watch", "watching", { cadence }),
      thing("chore", "watching", { kind: "chore", nextAt: 9, repeat: "every 3 months" }),
      thing("ended", "stopped", { cadence, closedAt: 5 }),
      todo("a", "watching"),
    ];
    const sections = taskSections(things, { order: ["t:a"] });
    expect(ids(sections[0].things)).toEqual(["a"]);
    expect(ids(sections[2].things)).toEqual(["ended"]);
  });

  test("a done to-do is in Done, newest first with the runs; one just ticked stays in To Do for a beat, in its place", () => {
    const things = [todo("a", "watching"), todo("b", "done", { closedAt: 50 }), thing("run", "done", { closedAt: 40 }), todo("c", "watching")];
    expect(ids(taskSections(things, { order: ["t:a", "t:c"] })[2].things)).toEqual(["b", "run"]);
    const staying = taskSections(things, { order: ["t:a", "t:b", "t:c"], stay: new Set(["b"]) });
    expect(ids(staying[0].things)).toEqual(["a", "b", "c"]);
    expect(ids(staying[2].things)).toEqual(["run"]);
  });

  test("a first step just ticked stays at its own place, not at the foot of To Do where the list puts what is done", () => {
    const starter = (id: string, state: ThingState) => todo(id, state, { todo: { starter: id } } as Partial<Thing>);
    // the list gives the open steps first, then the done one
    const things = [starter("email", "watching"), starter("kit", "watching"), starter("brief", "watching"), starter("memory", "done")];
    const before = ["email", "memory", "kit", "brief"];
    const staying = taskSections(things, { stay: new Set(["memory"]), places: before });
    expect(ids(staying[0].things)).toEqual(["email", "memory", "kit", "brief"]);
    // without where it was, it would stand last
    expect(ids(taskSections(things, { stay: new Set(["memory"]) })[0].things)).toEqual(["email", "kit", "brief", "memory"]);
  });

  test("without an order, To Do runs by what is due soonest as before", () => {
    const sections = taskSections([todo("a", "watching"), thing("soon", "watching", { nextAt: 1 })]);
    expect(ids(sections[0].things)).toEqual(["soon", "a"]);
  });
});
