// A task's record (./derive.ts): newest first, and always beginning with "Added <title>".
import { describe, expect, test } from "vitest";

import { record } from "./derive";
import type { Thing } from "./types";

const NOW = 1_000_000_000;

describe("a task's record", () => {
  test("ends with where the task began, with what you asked as its words", () => {
    const t: Thing = {
      id: "a",
      title: "Dinner for 4",
      state: "on",
      steps: [{ id: "s1", label: "Read reviews", at: NOW - 1000, state: "done" }],
      origin: { text: "Book a table for four.", at: NOW - 5000 },
    };
    const entries = record(t, NOW);
    expect(entries.at(-1)).toMatchObject({ kind: "step", label: "Added “Dinner for 4”", at: NOW - 5000, detail: "Book a table for four." });
    expect(entries[0]).toMatchObject({ label: "Read reviews" });
  });

  test("a task nobody asked for still begins with Added, just before its first step", () => {
    const t: Thing = { id: "b", title: "Lenses", state: "done", steps: [{ id: "s1", label: "Ordered", at: NOW - 1000, state: "done" }] };
    expect(record(t, NOW).map((e) => (e.kind === "step" ? [e.label, e.at] : null))).toEqual([
      ["Ordered", NOW - 1000],
      ["Added “Lenses”", NOW - 1001],
    ]);
  });

  test("a task with no record at all has just its beginning", () => {
    expect(record({ id: "c", title: "Empty", state: "watching" }, NOW).map((e) => e.id)).toEqual(["added"]);
  });

  test("a run lists its own start, so it isn't added twice", () => {
    const t: Thing = { id: "r", title: "Run", state: "on", steps: [{ id: "r-start", label: "Added “Run”", at: NOW - 9, state: "done" }] };
    expect(record(t, NOW).filter((e) => e.kind === "step" && e.label.startsWith("Added"))).toHaveLength(1);
  });
});
