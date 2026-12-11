import { describe, expect, it } from "vitest";

import { IMPORTANCE_STEPS } from "../features/mepedia/sources/weight";
import { ONE_LINE } from "./oneLine";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

// "A lot" came back as "A" in the fact sheet (M8) because the Segmented control, which draws those three words there, laid its labels out
// without ONE_LINE: Android drew the word a hair wider than it measured, and the last word wrapped out of sight. Only the source can say this
// without a screen, so it is read.
describe("Segmented", () => {
  const source = fs.readFileSync(new URL("./Segmented.tsx", import.meta.url), "utf8");

  it("lays every option's label out on one line that clips", () => {
    expect(ONE_LINE).toEqual({ numberOfLines: 1, ellipsizeMode: "clip" });
    expect(source).toMatch(/\{\.\.\.ONE_LINE\}/);
  });

  it("keeps the words of the importance steps short enough for one segment", () => {
    for (const step of IMPORTANCE_STEPS) expect(step.label.length).toBeLessThanOrEqual(10);
  });
});
