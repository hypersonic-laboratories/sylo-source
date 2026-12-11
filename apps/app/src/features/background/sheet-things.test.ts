import { describe, expect, test } from "vitest";

import type { Thing } from "../things/types";

import { sheetThings } from "./sheet-things";

const NOON = new Date(2026, 9, 21, 12, 0, 0).getTime();
const MIDNIGHT = new Date(2026, 9, 21, 0, 0, 0).getTime();
const main = { thread: null, name: "Main chat", listed: true };
const side = { thread: "side-1", name: "Trip", listed: true };
const thing = (id: string, over: Partial<Thing>): Thing => ({ id, title: id, state: "on", chat: main, ...over });

describe("the tasks the Background tasks sheet lists", () => {
  test("this chat's own, the one waiting on the person first, and no other chat's", () => {
    const things = [thing("a", { state: "on" }), thing("b", { state: "needs" }), thing("c", { state: "on", chat: side }), thing("d", { state: "on" })];
    expect(sheetThings(things, "main", NOON).running.map((t) => t.id)).toEqual(["b", "a", "d"]);
    expect(sheetThings(things, "side-1", NOON).running.map((t) => t.id)).toEqual(["c"]);
  });

  test("what ended since midnight, newest first, and nothing older or a to-do", () => {
    const things = [
      thing("old", { state: "done", closedAt: MIDNIGHT - 1000 }),
      thing("a", { state: "done", closedAt: MIDNIGHT + 1000 }),
      thing("b", { state: "stopped", closedAt: MIDNIGHT + 5000 }),
      thing("todo", { state: "done", closedAt: MIDNIGHT + 9000, todo: { addedAt: 1, description: "", cta: null } }),
    ];
    expect(sheetThings(things, "main", NOON).doneToday.map((t) => t.id)).toEqual(["b", "a"]);
  });
});
