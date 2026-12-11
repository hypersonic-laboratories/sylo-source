// Expo Router bundles every file under src/app as a route, so a test there pulls vitest (and vite) into the web build, which then fails.
import { describe, expect, it } from "vitest";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readdirSync(path: URL, options: { recursive: true }): string[] };

describe("the routes folder", () => {
  it("holds no test files", () => {
    const tests = fs.readdirSync(new URL("./app/", import.meta.url), { recursive: true }).filter((name) => /\.test\.tsx?$/.test(name));
    expect(tests).toEqual([]);
  });
});
