// A task's lines as the chat's rows: the brief in your bubble, the worker's words in theirs, each run of calls one folded row between them, every row keyed so that
// lines read in above never change the key of a row on screen.
import { describe, expect, it } from "vitest";

import type { AssistantItem, ChatItem } from "@/features/chat/store";

import { BRIEF_KEY, partsOf, shapeRows, stampsFor, taskItems } from "./task-items";
import { SAID, type TaskShown } from "./task-lines";
import { aheadStep } from "./useEarlier";

const BRIEF = `${SAID}Walk the queue and list every race.`;
const stamps = stampsFor(1_000_000);

/** A round of a task as the host writes it: the words and a call in one line, what it returned, a second call and what that returned. */
const round = (n: number): string[] => [
  `says: Round ${n}: reading on.\nuses Read: part${n}.ts`,
  `tool returned: part${n}.ts 212 lines`,
  `uses Grep: lock in part${n}.ts`,
  `tool returned: part${n}.ts:40`,
];

/** Lines 1 to n of a task: the brief, then rounds. */
const lines = (rounds: number): string[] => [BRIEF, ...Array.from({ length: rounds }, (_, i) => round(i + 1)).flat()];
const items = (win: TaskShown, brief?: string, going = false): ChatItem[] => taskItems({ window: win, brief, harness: "claude", going, stamps });
const turns = (all: readonly ChatItem[]): AssistantItem[] => all.filter((it): it is AssistantItem => it.kind === "assistant");

describe("a host line's parts", () => {
  it("splits a line into its says, uses and returned parts, in the order they were written", () => {
    expect(partsOf("says: Now wait on CI\nuses Bash: sleep 5")).toEqual([
      { kind: "says", text: "Now wait on CI" },
      { kind: "tool", name: "Bash", detail: "sleep 5" },
    ]);
    expect(partsOf("tool returned: ok")).toEqual([{ kind: "result", failed: false, text: "ok" }]);
    expect(partsOf("tool failed: no such file")).toEqual([{ kind: "result", failed: true, text: "no such file" }]);
    expect(partsOf("uses Read: a.ts\nuses Read: b.ts").map((p) => p.kind)).toEqual(["tool", "tool"]);
  });

  it("reads the brief as what was said to the task, and turns the host's line breaks in words back", () => {
    expect(partsOf(`${SAID}first second`)).toEqual([{ kind: "you", text: "first\nsecond" }]);
    expect(partsOf("says: a b")).toEqual([{ kind: "says", text: "a\nb" }]);
  });

  it("skips what is none of the host's words", () => {
    expect(partsOf("nothing of the host's\n\n")).toEqual([]);
  });
});

describe("a task's rows", () => {
  it("opens with the brief as your bubble, delivered, then the worker's words and one folded row for each run of calls, in the order written", () => {
    const all = items({ top: 1, lines: lines(3), hasEarlier: false });
    const first = all[0];
    expect(first?.kind).toBe("user");
    expect(first?.id).toBe(BRIEF_KEY);
    expect(first?.kind === "user" ? first.receipt : undefined).toBe("delivered");
    // words, then the run of calls made after them (Read and Grep, one row), then the next words
    const shape = turns(all).map((t) => [t.text === "" ? "run" : "says", t.steps.length]);
    expect(shape).toEqual([
      ["says", 0],
      ["run", 2],
      ["says", 0],
      ["run", 2],
      ["says", 0],
      ["run", 2],
    ]);
    expect(
      turns(all)
        .filter((t) => t.text !== "")
        .map((t) => t.text),
    ).toEqual(["Round 1: reading on.", "Round 2: reading on.", "Round 3: reading on."]);
  });

  it("makes each run of consecutive calls ONE row, however long, with each call a step named by what it did", () => {
    const calls = Array.from({ length: 40 }, (_, i) => [`uses Bash: step ${i}`, `tool returned: ok ${i}`]).flat();
    const all = items({ top: 1, lines: [BRIEF, "says: Running them.", ...calls, "says: Done."], hasEarlier: false });
    const runs = turns(all).filter((t) => t.steps.length > 0);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.steps).toHaveLength(40);
    expect(runs[0]?.steps[0]?.label).toBe("Bash step 0");
    // folded as a finished row is: the chat's pill, not 40 lines
    expect(runs[0]?.phase).toBe("done");
  });

  it("keeps a call that has not returned running while the task goes, and finished when it does not", () => {
    const open: TaskShown = { top: 1, lines: [BRIEF, "says: Waiting.", "uses Bash: sleep 60"], hasEarlier: false };
    const going = turns(items(open, undefined, true)).at(-1);
    expect(going?.steps[0]?.state).toBe("running");
    expect(going?.phase).toBe("working");
    const ended = turns(items(open, undefined, false)).at(-1);
    expect(ended?.steps[0]?.state).toBe("done");
  });

  it("gives every row an id that is its own, none twice, and the same ids on every draw", () => {
    const win: TaskShown = { top: 1, lines: lines(40), hasEarlier: false };
    const ids = items(win).map((it) => it.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(items(win).map((it) => it.id)).toEqual(ids);
  });

  it("puts the brief first before the lines below it have come, and when the window is far down", () => {
    const only = items({ top: 2, lines: [], hasEarlier: false }, BRIEF);
    expect(only.map((it) => it.id)).toEqual([BRIEF_KEY]);
    const far = items({ top: 301, lines: lines(40).slice(1, 40), hasEarlier: true }, BRIEF);
    expect(far[0]?.id).toBe(BRIEF_KEY);
    expect(far[0]?.kind).toBe("user");
  });

  it("holds the brief once when the window reaches line 1 as well as the brief read from the start", () => {
    const all = items({ top: 1, lines: lines(2), hasEarlier: false }, BRIEF);
    expect(all.filter((it) => it.kind === "user")).toHaveLength(1);
  });
});

describe("lines read in above", () => {
  /** A window that begins at line `top` of a task of `rounds` rounds, as the host's pages of 60 lines cut it. */
  const from = (top: number, rounds: number): TaskShown => {
    const all = lines(rounds);
    return { top, lines: all.slice(top - 1), hasEarlier: top > 1 };
  };

  it("never change the id of a row already shown, wherever the page boundary falls in a run of calls", () => {
    // each position of the boundary: before the words, between the words and the call, in the middle of a run, after it
    for (let top = 3; top <= 9; top += 1) {
      const below = items(from(top, 30), BRIEF);
      const shown = below.filter((it) => it.id !== BRIEF_KEY);
      const above = items(from(Math.max(2, top - 4), 30), BRIEF);
      const ids = above.map((it) => it.id);
      // every row that was there is still there, with its id, in the same order, and the first of them is now under the rows that came
      const kept = shown.map((it) => it.id);
      const at = ids.indexOf(kept[0] as string);
      expect(at, `boundary ${top}`).toBeGreaterThan(0);
      expect(ids.slice(at), `boundary ${top}`).toEqual(kept);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it("leave out a run the window begins in the middle of while anything follows it: it is drawn whole once its first lines are in", () => {
    const rows = [
      { kind: "you" as const, key: "e0-0", text: "brief", delivery: "sent" as const },
      { kind: "steps" as const, key: "12-0", steps: [] },
      { kind: "says" as const, key: "14-0", text: "ok", streaming: false },
    ];
    expect(shapeRows(rows, true, 1).map((r) => r.key)).toEqual(["e0-0", "14-0"]);
    // not when nothing lies above, and not when the run is all there is
    expect(shapeRows(rows, false, 1).map((r) => r.key)).toEqual(["e0-0", "12-0", "12-0-end", "14-0"]);
    expect(shapeRows(rows.slice(0, 2), true, 1).map((r) => r.key)).toEqual(["e0-0", "12-0"]);
  });
});

describe("a task of calls only", () => {
  // the newest page of a worker that made call after call and said nothing: 60 lines, lines above them, the brief read apart
  const calls = Array.from({ length: 30 }, (_, i) => [`uses Grep: acquire(queue) in part${i + 1}`, `tool returned: part${i + 1}.ts:${10 + i}`]).flat();
  const win: TaskShown = { top: 92, lines: calls, hasEarlier: true };

  it("folds to its brief and one Worked row, which fit any screen", () => {
    const all = items(win, BRIEF);
    expect(all.map((it) => it.kind)).toEqual(["user", "assistant"]);
    expect(all[0]?.id).toBe(BRIEF_KEY);
    expect(turns(all)).toHaveLength(1);
  });

  it("asks for the page above because everything held is in view, and waits while the page read is being measured", () => {
    const all = items(win, BRIEF);
    const facts = {
      rows: all,
      visibleIds: all.map((it) => it.id),
      hasEarlier: true,
      busy: false,
      reached: false,
      placed: false,
      now: 1_000_000,
      landedAt: 0,
      failedAt: 0,
    };
    expect(aheadStep(facts).ask).toBe(true);
    // `held > 0` is `busy` in TaskTranscript: the page read is not yet in, so the next is not asked for
    expect(aheadStep({ ...facts, busy: true }).ask).toBe(false);
  });

  it("is wired the way the chat's thread is: the held count goes to useEarlier", () => {
    const fs = (
      Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): { readFileSync(path: URL, encoding: "utf8"): string } }
    ).getBuiltinModule("node:fs");
    expect(fs.readFileSync(new URL("./TaskTranscript.tsx", import.meta.url), "utf8")).toMatch(/useEarlier\(items, \{[^}]*held: held > 0 \}\)/);
  });
});

describe("when a task's last turn ended", () => {
  // the Work Ledger's receipt rises in only for a turn that has just finished (features/chat/WorkLedger.tsx FRESH: 700 ms); a page that opens a task that is over holds its
  // rows out of sight until that rise has played (web, measured: 100 to 230 ms with the page blank)
  const FRESH_MS = 700;
  const open: TaskShown = { top: 1, lines: [BRIEF, "uses Grep: a", "tool returned: a.ts:1", "uses Grep: b", "tool returned: b.ts:2"], hasEarlier: false };
  // (the typing dots of a running task are a turn of their own, last)
  const lastTurn = (all: readonly ChatItem[]) => turns(all).findLast((t) => t.id !== "typing");

  it("is long ago for a task that was over when its page was opened", () => {
    const seen = stampsFor(1_000_000);
    const turn = lastTurn(taskItems({ window: open, brief: undefined, harness: "claude", going: false, stamps: seen }));
    expect(turn?.phase).toBe("done");
    expect(Date.now() - (turn?.completedAt ?? Date.now())).toBeGreaterThan(FRESH_MS);
    // and it stays so however often the page draws again
    const again = lastTurn(taskItems({ window: open, brief: undefined, harness: "claude", going: false, stamps: seen }));
    expect(again?.completedAt).toBe(turn?.completedAt);
  });

  it("is now for a task whose turn this page watched run", () => {
    const seen = stampsFor(1_000_000);
    const running = lastTurn(taskItems({ window: open, brief: undefined, harness: "claude", going: true, stamps: seen }));
    expect(running?.completedAt ?? null).toBeNull();
    const turn = lastTurn(taskItems({ window: open, brief: undefined, harness: "claude", going: false, stamps: seen }));
    expect(Date.now() - (turn?.completedAt ?? 0)).toBeLessThan(FRESH_MS);
  });
});
