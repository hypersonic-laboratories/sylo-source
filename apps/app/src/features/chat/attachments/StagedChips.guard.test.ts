/** A staged attachment that is Ready carries no badge: a green check on every picture and file after an upload or a paste was only noise. */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const chips = fs.readFileSync(filePathOf(new URL("./StagedChips.tsx", import.meta.url)), "utf8");

describe("a staged attachment that is Ready", () => {
  it("draws no success badge on its picture or its file", () => {
    expect(chips).not.toMatch(/successSolid/);
    expect(chips).not.toMatch(/checkmark/);
    expect(chips).not.toMatch(/styles\.check\b/);
  });

  it("is still said to be ready to a screen reader, and says nothing on its face", () => {
    expect(chips).toMatch(/case "ready":\s+return `\$\{what\}, \$\{chip\.name\}, ready`/);
    expect(chips).toMatch(/const overlay = chip\.phase === "ready" \? null/);
  });
});
