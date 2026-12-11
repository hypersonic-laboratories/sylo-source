// The entry starts the kept device's open before anything slow: the open's one long step runs while the diagnostics and the first render load.
import { describe, expect, it } from "vitest";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

describe("the entry's order", () => {
  it("starts the early open before the diagnostics", () => {
    const source = fs.readFileSync(new URL("./boot.ts", import.meta.url), "utf8");
    const early = source.indexOf("startEarlyOpen(");
    const diagnostics = source.indexOf("startDiagnostics(");
    expect(early).toBeGreaterThan(-1);
    expect(early).toBeLessThan(diagnostics);
  });
});
