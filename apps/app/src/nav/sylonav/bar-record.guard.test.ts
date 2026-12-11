import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

describe("the bar names an app to the record by the record's id", () => {
  const source = fs.readFileSync(new URL("./useBar.ts", import.meta.url), "utf8");

  it("every call into the record passes recordId(id), never the bar's own id (Tasks is `tasks` there and `things` here)", () => {
    const calls = [...source.matchAll(/\brecord\.(keep|pin|add|place|remove|move)\(([^)]*\)?)\)/g)];
    expect(calls.length).toBeGreaterThan(0);
    for (const [call, , arg] of calls) expect(arg, call).toMatch(/^recordId\(/);
  });
});
