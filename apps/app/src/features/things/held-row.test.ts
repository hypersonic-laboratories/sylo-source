// A task's row (the Background tasks list, the things lists) words a held browser task from the run alone: the row is a React Native component the node tests do not render, so
// this reads its source. It reads no hold of this device (the run names the screen that holds it: core/browser/holder.ts), and the words are tested in live-model.test.ts.
import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the few calls this one makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const url = node.getBuiltinModule("node:url") as { fileURLToPath(url: URL): string };
const row = fs.readFileSync(url.fileURLToPath(new URL("./TaskRow.tsx", import.meta.url)), "utf8");

describe("a held browser task's row", () => {
  it("reads no hold this device saw: whose it is comes with the thing's line", () => {
    expect(row).not.toMatch(/useHeldElsewhere|heldElsewhere|HELD_ELSEWHERE_WORD|HELD_LINE/);
  });

  it("says the same to a screen reader: the spoken label is built from the thing as it is", () => {
    expect(row).toMatch(/spokenThing\(thing, state, derived\.metaSpoken\)/);
  });
});
