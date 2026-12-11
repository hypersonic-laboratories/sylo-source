import { describe, expect, it } from "vitest";

import { runningOf } from "./choices";
import { harnessOf } from "./harness";

const real = harnessOf("claude").parse;
const started = (model: string) => `started: model ${model}, session 7c1b2a90-4d5e-4f60-8a71-0b9c3d2e1f40, permissions bypassPermissions`;
const talk = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `says: line ${from + i} of the thread`);

/** The parser, counting the blocks it is asked to read. */
function counting() {
  const seen = { n: 0 };
  const parse: typeof real = (block) => {
    seen.n += 1;
    return real(block);
  };
  return { parse, seen };
}

/** What the lines say, read from the newest line to the oldest with nothing remembered. */
function fresh(lines: readonly string[]) {
  return runningOf([...lines], (block) => real(block));
}

describe("runningOf, a thread that gains a line at a time", () => {
  it("reads the new lines and not the thread again", () => {
    const { parse, seen } = counting();
    // a long thread whose started line is long gone: every look used to read all of it
    const lines = talk(2000);
    runningOf(lines, parse);
    expect(seen.n).toBeGreaterThan(1000);
    seen.n = 0;
    runningOf([...lines, "says: one more"], parse);
    expect(seen.n).toBeLessThan(10);
    // the header's circle, the composer and the settle ask of the same lines: the second and third ask cost nothing
    const next = [...lines, "says: one more", "says: and another"];
    runningOf(next, parse);
    seen.n = 0;
    runningOf(next, parse);
    runningOf(next, parse);
    expect(seen.n).toBe(0);
  });

  it("says what a full read of the lines says, however they grow", () => {
    const { parse } = counting();
    const lines: string[] = [started("claude-sonnet-4-5"), ...talk(5)];
    expect(runningOf(lines, parse)).toEqual(fresh(lines));
    const steps = ["says: a", "now: permissions acceptEdits", "says: b", "now: model opus[1m]", "says: c", "now: permissions bypassPermissions", "says: d"];
    for (const step of steps) {
      lines.push(step);
      expect(runningOf([...lines], parse)).toEqual(fresh(lines));
    }
    expect(runningOf([...lines], parse)).toEqual({ model: "opus[1m]" });
  });

  it("follows the newest line while it is written, and a thread that is not the one before", () => {
    const { parse } = counting();
    const lines = [started("claude-sonnet-4-5"), ...talk(3), "now: model opus[1m"];
    expect(runningOf(lines, parse)).toEqual(fresh(lines));
    // the newest line grows into a complete one
    const grown = [...lines.slice(0, -1), "now: model opus[1m]"];
    expect(runningOf(grown, parse)).toEqual(fresh(grown));
    expect(runningOf(grown, parse).model).toBe("opus[1m]");
    // another session's lines, a line changed in the middle, and fewer lines than before
    const other = [started("claude-opus-5-5"), ...talk(4)];
    expect(runningOf(other, parse)).toEqual({ model: "claude-opus-5-5" });
    const edited = [...other.slice(0, 1), "says: changed", ...other.slice(2)];
    expect(runningOf(edited, parse)).toEqual(fresh(edited));
    const swapped = [started("claude-sonnet-4-5"), ...other.slice(1)];
    expect(runningOf(swapped, parse)).toEqual({ model: "claude-sonnet-4-5" });
    expect(runningOf(swapped.slice(0, 2), parse)).toEqual(fresh(swapped.slice(0, 2)));
    expect(runningOf([], parse)).toEqual({});
  });
});
