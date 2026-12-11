/** No hook of ./useReducedMotion.ts reads the whole accessibility state: each hands `useSyncExternalStore` one value of ./a11y-store.ts. */
import { expect, it } from "vitest";

// the app's tests have no Node types: the one call this makes, typed here (as ./idle-loops.guard.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

const source = fs.readFileSync(new URL("./useReducedMotion.ts", import.meta.url), "utf8");

it("the accessibility hooks subscribe through one-value reads only", () => {
  const calls = [...source.matchAll(/useSyncExternalStore\(\s*subscribe\s*,\s*(\w+)/g)].map((m) => m[1]);
  expect(calls).toEqual(["read"]);
  const reads = [...source.matchAll(/useA11y\(([\w.]+)\)/g)].map((m) => m[1]);
  expect(reads.length).toBeGreaterThan(5);
  for (const read of reads) expect(read).toMatch(/^reads\.\w+$/);
});
