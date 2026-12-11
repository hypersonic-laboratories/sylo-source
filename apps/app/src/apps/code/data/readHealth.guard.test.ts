import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (f: string) => fs.readFileSync(`${filePathOf(new URL("./", import.meta.url))}${f}`, "utf8");
const imports = (src: string) => [...src.matchAll(/^\s*(?:import|export)\s[^;]*?from\s+"([^"]+)"/gm)].map((m) => m[1] ?? "");

describe("a thread's read health is apart from its sends", () => {
  it("the outbox and its store import nothing from readHealth and read no thread's refusal", () => {
    for (const f of ["outbox.ts", "outboxes.ts"]) {
      const src = read(f);
      expect(imports(src).filter((p) => /readHealth|useThread/.test(p))).toEqual([]);
      expect(src).not.toMatch(/\.refusal\b/);
    }
  });

  it("the computer's return reopens a thread that holds rows, not only one in error", () => {
    const view = read("../thread/ThreadView.tsx");
    expect(view).toMatch(/const refusedWith = thread\.refusal\?\.code;/);
  });
});
