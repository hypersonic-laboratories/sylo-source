// The Emergency Kit as a seeded starter: one of the four flat tasks, worded as the Kit, its row and box opening the designed Kit, and done
// only by the words being saved on a device (the catalog's `claimed`), never by a hand-free default.
import { describe, expect, test } from "vitest";

import { starterFor } from "./starter-catalog";
import { hrefOf, notByHand, opensDirect, STARTER_TARGETS } from "./starter-targets";
import { wordsOf } from "./starter-words";
import { todoThings } from "./todo-model";
import type { TodoList } from "./todos";

describe("the Emergency Kit starter", () => {
  test("it is done only by the recovery words being saved on a device", () => {
    expect(starterFor("kept-words")?.completedBy).toEqual({ fact: "claimed" });
  });

  test("it is worded as the Kit and its button opens it", () => {
    const words = wordsOf("kept-words");
    expect(words?.title).toBe("Save your Emergency Kit");
    expect(words?.button).toBe("Save");
    const target = STARTER_TARGETS["kept-words"];
    expect(target && hrefOf(target)).toBe("/settings/emergency-kit");
  });

  test("tapping its row does its button's work at once, while it is to do; any other row, or a done one, opens the task", () => {
    const row = (starter: string, state: string, cta: { label: string } | null) => ({ state, todo: { starter, cta } });
    expect(opensDirect(row("kept-words", "watching", { label: "Save" }))).toBe(true);
    expect(opensDirect(row("kept-words", "done", null))).toBe(false);
    expect(opensDirect(row("kept-words", "watching", null))).toBe(false);
    expect(opensDirect(row("autonomy", "watching", { label: "Choose" }))).toBe(false);
    expect(opensDirect({ state: "watching" })).toBe(false);
  });

  test("its box is never ticked by hand; other starters keep theirs", () => {
    expect(notByHand({ state: "watching", todo: { starter: "kept-words" } })).toBe(true);
    expect(notByHand({ state: "done", todo: { starter: "kept-words" } })).toBe(true);
    expect(notByHand({ state: "watching", todo: { starter: "import" } })).toBe(false);
    expect(notByHand({ state: "watching", todo: { starter: "brief" } })).toBe(false);
    expect(notByHand({ state: "watching" })).toBe(false);
  });

  test("it says this device, like the Kit, in its own words and its parent's", () => {
    expect(wordsOf("kept-words")?.description).toContain("this device");
    expect(wordsOf("kept-words")?.description).not.toContain("phone");
  });

  test("a saved Kit says so in its activity, above where it began; undone, there is only where it began", () => {
    const list = (done: boolean, by?: "fact" | "already"): TodoList => ({
      items: [{ id: "k", starter: "kept-words", addedAt: 100, state: done ? "done" : "todo", ...(done ? { doneAt: 200, by } : null) }],
      order: [],
      offered: ["kept-words"],
    });
    const labels = (todos: TodoList) => todoThings(todos, { wallet: false })[0]?.steps?.map((step) => step.label);
    const began = "Added “Save your Emergency Kit”";
    expect(labels(list(true, "fact"))).toEqual(["You saved your Emergency Kit", began]);
    expect(labels(list(true))).toEqual(["You saved your Emergency Kit", began]);
    expect(labels(list(true, "already"))).toEqual(["Done", began]);
    expect(labels(list(false))).toEqual([began]);
  });

  test("it is a task of its own in the list, whether the list is new or from before the flat list, and keeps its state", () => {
    const todos: TodoList = {
      items: [
        { id: "s", starter: "setup", addedAt: 100, state: "todo" },
        { id: "k", starter: "kept-words", parent: "s", addedAt: 100, state: "done", doneAt: 300, by: "fact" },
        { id: "a", starter: "autonomy", parent: "s", addedAt: 100, state: "todo" },
      ],
      order: [],
      offered: ["setup", "kept-words", "autonomy"],
    };
    const shown = todoThings(todos, { wallet: false });
    expect(shown.map((thing) => [thing.todo?.starter, thing.state])).toEqual([["kept-words", "done"]]);
    expect(shown[0]?.steps?.map((step) => [step.label, step.at])).toEqual([
      ["You saved your Emergency Kit", 300],
      ["Added “Save your Emergency Kit”", 100],
    ]);
  });
});
