// A tile words a held task by the row's holder (`row.elsewhere`, from the run's `heldBy`): the tile is a React Native component the node tests do not render, so this reads
// its source. The words themselves are tested in computers.test.ts and browserRows.test.ts.
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

// the app's tests have no Node types: the few calls this one makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const tile = fs.readFileSync(filePathOf(new URL("./TaskTile.tsx", import.meta.url)), "utf8");

describe("a task tile's word for a held task", () => {
  it("passes the row's holder to toneWord, and reads no hold this device saw", () => {
    expect(tile).toMatch(/toneWord\(tone, row\.elsewhere === true\)/u);
    expect(tile).not.toMatch(/useHeldElsewhere|heldElsewhere/u);
  });

  it("redraws the tile when the holder changes (sameTile compares it)", () => {
    const computers = fs.readFileSync(filePathOf(new URL("./computers.ts", import.meta.url)), "utf8");
    expect(computers).toMatch(/x\.elsewhere === y\.elsewhere/u);
  });
});
