// Every path that makes work says where it came from (client protocol, rules 1029 to 1032): the type of each input holds a `source` that is required, so a path
// that forgets it does not compile, instead of silently reading as the conversation, by the person. This file is checked by `tsc` (the typecheck gate): each
// `@ts-expect-error` below is an error only while the member is required, and an unused one is itself an error, so making any of them optional again fails the build.
import type { BackgroundRuns } from "@sylo/cli/context";
import type { Runs } from "@sylo/loop/runs";
import { LEGACY_SOURCE, type WorkSource } from "@sylo/protocol/client/work-source";
import { describe, expect, it } from "vitest";
import type { Work } from "./approvals.ts";
import type { CallWork } from "./calls.ts";
import type { ChoiceAsker } from "./choice-cards.ts";
import type { TodoBookParts } from "./cli/todo-book.ts";
import type { NoteWork } from "./notes.ts";
import type { Todos } from "./todos.ts";

type Starter = Parameters<Runs<never>["conversation"]>[0];
const STARTER_REST = {} as Omit<Starter, "source">;

describe("a path that makes work must say where it came from", () => {
  it("is required of a note's work, a to-do book, a choice card's asker, an approval's work, a task's starter and the work a call is placed for", () => {
    // each input below is complete but for its source (typed `Omit<T, "source">`, so a member added to the type later fails here until it is given), so the one
    // error the `@ts-expect-error` stands on is the missing source: with the member optional the assignment is clean and the directive is unused
    const noteRest: Omit<NoteWork, "source"> = { cause: "turn", thread: () => undefined, outside: () => false };
    const askerRest: Omit<ChoiceAsker, "source"> = { turn: "t", thread: () => undefined, limited: () => false };
    const workRest: Omit<Work, "source"> = { origin: "turn", id: "t", thread: () => undefined };
    const starterRest: Omit<Starter, "source"> = STARTER_REST;
    // @ts-expect-error a note's work names its source
    const note: NoteWork = noteRest;
    // @ts-expect-error a to-do book names its source
    const book: Pick<TodoBookParts, "source"> = {};
    // @ts-expect-error a choice card's asker names its source
    const asker: ChoiceAsker = askerRest;
    // @ts-expect-error an approval's work names its source
    const work: Work = workRest;
    // @ts-expect-error a task's starter names its source
    const starter: Starter = starterRest;
    // @ts-expect-error a call's work names its source
    const calls: Pick<CallWork, "source"> = {};
    // @ts-expect-error a to-do is added with its source
    const add: Parameters<Todos["addTitled"]> = ["Buy oat milk"];
    // The members a command can hold: none of them carries a source (a command's flags never name one).
    const run: Parameters<BackgroundRuns["start"]>[0] = { title: "x", brief: "y" };
    expect(Object.keys(run)).not.toContain("source");
    const ok: Parameters<Todos["addTitled"]> = ["Buy oat milk", LEGACY_SOURCE satisfies WorkSource];
    expect([note, book, asker, work, starter, calls, add, ok].length).toBe(8);
  });
});
