/** Taking a Hub app away: the save comes first and a save that does not go through removes nothing; the words never name a worker or use a dash. */
import { describe, expect, it, vi } from "vitest";

import { REMOVE_LINES, removeApp } from "./removal";
import { HUB_LINES } from "./words";

const deps = (kept: "done" | "failed" | "full" | "unsupported", removes = true) => {
  const said: [string, boolean | undefined][] = [];
  const remove = vi.fn(() => removes);
  const keep = vi.fn(async () => kept);
  return { said, remove, keep, deps: { keep, remove, say: (line: string, assertive?: boolean) => said.push([line, assertive]) } };
};

describe("remove an app", () => {
  it("a failed save removes nothing", async () => {
    for (const answer of ["failed", "full", "unsupported"] as const) {
      const run = deps(answer);
      expect(await removeApp(run.deps, "Price Watch", true)).toBe(false);
      expect(run.remove).not.toHaveBeenCalled();
      expect(run.said).toEqual([[REMOVE_LINES.saveFailed, true]]);
    }
  });

  it("a saved folder is followed by the removal, and says its files are in the Drive", async () => {
    const run = deps("done");
    expect(await removeApp(run.deps, "Price Watch", true)).toBe(true);
    expect(run.keep).toHaveBeenCalledTimes(1);
    expect(run.remove).toHaveBeenCalledTimes(1);
    expect(run.said).toEqual([["Removed Price Watch. Its files are in your Drive.", undefined]]);
  });

  it("Remove alone saves nothing and says it is removed", async () => {
    const run = deps("failed");
    expect(await removeApp(run.deps, "Price Watch", false)).toBe(true);
    expect(run.keep).not.toHaveBeenCalled();
    expect(run.said).toEqual([[HUB_LINES.removedNow("Price Watch"), undefined]]);
  });

  it("a removal the record does not take says it failed", async () => {
    const run = deps("done", false);
    expect(await removeApp(run.deps, "Price Watch", true)).toBe(false);
    expect(run.said).toEqual([[HUB_LINES.failed, true]]);
  });

  it("the sheet reads as written, with the size only when it is known", () => {
    expect(REMOVE_LINES.title("Price Watch")).toBe("Remove Price Watch?");
    expect(REMOVE_LINES.body("Price Watch", 214_000_000).replace(/\s/gu, " ")).toBe("Removes Price Watch and the 214 MB it keeps.");
    expect(REMOVE_LINES.body("Price Watch", undefined)).toBe("Removes Price Watch.");
    expect(REMOVE_LINES.save).toBe("Save its files to Drive");
  });

  it("the copy names no worker and uses no dash", () => {
    const lines = [
      REMOVE_LINES.title("Price Watch"),
      REMOVE_LINES.body("Price Watch", 5_000_000),
      REMOVE_LINES.save,
      REMOVE_LINES.remove,
      REMOVE_LINES.cancel,
      REMOVE_LINES.saved("Price Watch"),
      REMOVE_LINES.saveFailed,
    ];
    for (const line of lines) {
      expect(line).not.toMatch(/agent|assistant|bot\b|worker/iu);
      expect(line).not.toMatch(/[–—]/u);
    }
  });
});
