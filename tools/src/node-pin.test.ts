import { describe, expect, it } from "vitest";
import { nodePinProblems, readNodePin } from "./node-pin.ts";

const repoRoot = new URL("../../", import.meta.url);

describe("node pin", () => {
  it("holds for this repository", () => {
    expect(nodePinProblems(readNodePin(repoRoot))).toEqual([]);
  });

  it("needs an exact version in .nvmrc", () => {
    expect(nodePinProblems({ nvmrc: "26", engines: ">=26 <27" })).toHaveLength(1);
  });

  it("needs engines.node to match .nvmrc", () => {
    expect(nodePinProblems({ nvmrc: "26.10.0", engines: ">=26.9.0 <27" })).toHaveLength(1);
    expect(nodePinProblems({ nvmrc: "26.10.0", engines: undefined })).toHaveLength(1);
  });
});
