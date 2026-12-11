import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the calls this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readdirSync(path: URL, options: { withFileTypes: true }): { name: string; isDirectory(): boolean }[];
  readFileSync(path: URL, enc: "utf8"): string;
};

const root = new URL("../", import.meta.url);

function sources(dir: URL, found: URL[] = []): URL[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const at = new URL(entry.isDirectory() ? `${entry.name}/` : entry.name, dir);
    if (entry.isDirectory()) sources(at, found);
    else if (/\.tsx?$/.test(entry.name) && !entry.name.includes(".test.")) found.push(at);
  }
  return found;
}

describe("what a hidden fact says", () => {
  it("is written in one place: every screen draws it from there", () => {
    const holders = sources(root)
      .filter((file) => fs.readFileSync(file, "utf8").includes("A sensitive fact`"))
      .map((file) => file.pathname.slice(root.pathname.length));
    expect(holders).toEqual(["noted/hidden-words.ts"]);
  });
});
