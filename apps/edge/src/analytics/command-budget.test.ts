// The command counts' share of Analytics Engine's points: at most `COMMANDS_PER_WINDOW` command points in any window, so the 250 an invocation allows always
// leave room for every other event, and the commands past it held and written later with their number, so the sums stay exact.
import { catalogueCommands } from "@sylo/cli/catalog";
import { describe, expect, it } from "vitest";
import { COMMAND_WINDOW_MS, CommandBudget } from "./command-budget.ts";
import { type CountEvent, codeOf, commandOf, encode } from "./events.ts";
import type { PseudonymStorage } from "./pseudonym.ts";

/** The object's own sync storage, as `ctx.storage.kv` keeps it across hibernation and eviction: values go through a copy, as storage would. */
function storage(): PseudonymStorage & { readonly map: Map<string, unknown> } {
  const map = new Map<string, unknown>();
  return { map, get: (key) => structuredClone(map.get(key)), put: (key, value) => void map.set(key, structuredClone(value)) };
}

type CommandEnded = Extract<CountEvent, { name: "command_ended" }>;

const ended = (command: string, outcome: CommandEnded["outcome"] = "ran", durationMs = 5): CommandEnded => ({
  name: "command_ended",
  command: commandOf(command),
  outcome,
  code: codeOf(outcome === "refused" ? "missing_flag" : undefined),
  durationMs,
});

/** The commands the written points stand for, by name and outcome. */
function tally(points: readonly CommandEnded[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const point of points) {
    const key = `${point.command}/${point.outcome}`;
    out[key] = (out[key] ?? 0) + (point.weight ?? 1);
  }
  return out;
}

describe("the command counts' budget", () => {
  // Breaks if the budget is per work item (five long tasks in one alarm would each get their own 50) instead of one for the whole object.
  it("writes at most 50 command points in a window, whatever work item they come from", () => {
    const budget = new CommandBudget(storage());
    const written: CommandEnded[] = [];
    for (let index = 0; index < 250; index += 1) {
      written.push(...budget.take(ended(index % 2 === 0 ? "time now" : "note add"), 1_000 + index));
    }
    expect(written).toHaveLength(50);
    expect(written.every((point) => (point.weight ?? 1) === 1)).toBe(true);
  });

  // Breaks if the commands past the budget are dropped, or written with a weight that does not add up to how many there were.
  it("writes what it held in a later window, weighted so the sum is every command by name and outcome", () => {
    const budget = new CommandBudget(storage());
    const written: CommandEnded[] = [];
    for (let index = 0; index < 120; index += 1) {
      written.push(...budget.take(ended(index % 3 === 0 ? "note add" : "time now", index % 3 === 0 ? "refused" : "ran"), 1_000 + index));
    }
    written.push(...budget.due(1_000 + COMMAND_WINDOW_MS));
    expect(tally(written)).toEqual({ "time now/ran": 80, "note add/refused": 40 });
    expect(written.reduce((sum, point) => sum + (point.weight ?? 1), 0)).toBe(120);
    for (const point of written) {
      expect(encode(point), JSON.stringify(point)).toBeDefined();
    }
  });

  // Breaks if a flush of what was held ignores the budget: more held kinds than one window takes spill into the next.
  it("never writes more than 50 points in a window, held ones included, and loses none of them", () => {
    const budget = new CommandBudget(storage());
    const windows: CommandEnded[][] = [[]];
    for (let index = 0; index < 50; index += 1) {
      windows[0]?.push(...budget.take(ended("time now"), 1_000));
    }
    // 75 kinds past the budget: three commands, five outcomes, five duration buckets.
    const outcomes = ["ran", "help", "error", "refused", "card"] as const;
    let past = 0;
    for (const command of ["time now", "note add", "mail send"]) {
      for (const outcome of outcomes) {
        for (const durationMs of [5, 500, 2_000, 10_000, 40_000]) {
          windows[0]?.push(...budget.take(ended(command, outcome, durationMs), 2_000));
          past += 1;
        }
      }
    }
    windows.push(budget.due(1_000 + COMMAND_WINDOW_MS), budget.due(1_000 + 2 * COMMAND_WINDOW_MS), budget.due(1_000 + 3 * COMMAND_WINDOW_MS));
    expect(windows.map((points) => points.length)).toEqual([50, 50, 25, 0]);
    expect(windows.flat().reduce((sum, point) => sum + (point.weight ?? 1), 0)).toBe(50 + past);
  });

  it("writes a held command's weight, any whole number from one, and refuses any other", () => {
    expect(encode({ ...ended("time now"), weight: 37 })?.doubles).toEqual([37, 0]);
    for (const weight of [0, 1.5, -3, Number.NaN]) {
      expect(encode({ ...ended("time now"), weight }), String(weight)).toBeUndefined();
    }
  });

  // Breaks if what the budget holds lives only in the object's memory: the object hibernates seconds after a long task goes quiet, and every held command was lost.
  it("writes what it held before a restart in the next window, at its exact weight, once", () => {
    const kv = storage();
    const before = new CommandBudget(kv);
    const written: CommandEnded[] = [];
    for (let index = 0; index < 500; index += 1) {
      written.push(...before.take(ended(index % 5 === 0 ? "note add" : "time now", index % 5 === 0 ? "refused" : "ran"), 1_000 + index));
    }
    expect(written).toHaveLength(50);
    // The object hibernates and wakes: a new budget over the same storage.
    written.push(...new CommandBudget(kv).due(1_000 + COMMAND_WINDOW_MS));
    expect(tally(written)).toEqual({ "time now/ran": 400, "note add/refused": 100 });
    // And again: nothing it wrote is written twice.
    expect(new CommandBudget(kv).due(1_000 + 2 * COMMAND_WINDOW_MS)).toEqual([]);
  });

  // Breaks if a restart mid-window forgets how much of the window was spent, so one window could write 50 before and 50 after.
  it("keeps the window's spent budget across a restart", () => {
    const kv = storage();
    const before = new CommandBudget(kv);
    for (let index = 0; index < 40; index += 1) {
      before.take(ended("time now"), 1_000);
    }
    const after = new CommandBudget(kv);
    const written: CommandEnded[] = [];
    for (let index = 0; index < 40; index += 1) {
      written.push(...after.take(ended("time now"), 2_000));
    }
    expect(written).toHaveLength(10);
    const next = new CommandBudget(kv).due(1_000 + COMMAND_WINDOW_MS);
    expect(next.reduce((sum, point) => sum + (point.weight ?? 1), 0)).toBe(30);
  });

  // Breaks if the stored kinds grow without bound: they are keyed by closed words, and capped.
  it("stores at most 512 kinds of held command", () => {
    const kv = storage();
    const budget = new CommandBudget(kv);
    for (let index = 0; index < 50; index += 1) {
      budget.take(ended("time now"), 1_000);
    }
    const names = [...catalogueCommands()].flatMap(([namespace, actions]) => [...actions].map((action) => `${namespace} ${action}`));
    let kinds = 0;
    for (const name of names) {
      for (const outcome of ["ran", "help", "error", "refused", "card"] as const) {
        budget.take(ended(name, outcome), 2_000);
        kinds += 1;
      }
    }
    expect(kinds).toBeGreaterThan(512);
    const stored = JSON.stringify([...kv.map.values()]);
    expect((stored.match(/"count":/g) ?? []).length).toBeLessThanOrEqual(512);
  });

  // Breaks if a stored value is written back without the closed lists' check: what storage holds can only become a point the counts would make anyway.
  it("writes nothing from storage that is not a point of the closed set", () => {
    const kv = storage();
    const budget = new CommandBudget(kv);
    for (let index = 0; index < 51; index += 1) {
      budget.take(ended("time now"), 1_000);
    }
    const [key] = [...kv.map.keys()];
    const held = JSON.stringify(kv.map.get(key ?? "")).replaceAll('"time now"', '"my secret words"');
    kv.map.set(key ?? "", JSON.parse(held));
    const written = new CommandBudget(kv).due(1_000 + COMMAND_WINDOW_MS);
    expect(JSON.stringify(written)).not.toContain("my secret words");
  });
});
