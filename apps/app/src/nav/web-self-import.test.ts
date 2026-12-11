import { describe, expect, it } from "vitest";

// On the web, Metro resolves "./x" from x.web.ts to x.web.ts itself, so a platform file with a value import of its own base name loops forever (the
// staging crash of #2259: chrome-ready.web.ts re-exported `settled` from "./chrome-ready", "Maximum call stack size exceeded" at launch). Type-only
// imports are erased before bundling, so only a value import is flagged. Shared code goes in a file of another name (chrome-cap.ts).

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readFileSync(path: URL | string, encoding: "utf8"): string;
  readdirSync(path: URL, opts: { recursive: true }): string[];
};

const SRC = new URL("../", import.meta.url);
const PLATFORM = /\.(web|native|ios|android)\.tsx?$/;

/** The specifiers of every value import or re-export in `code` (statements that are `import type` / `export type` are left out). */
export function valueSpecifiers(code: string): string[] {
  const out: string[] = [];
  for (const m of code.matchAll(/^\s*(import|export)\s+(type\s+)?[^;]*?\bfrom\s+["']([^"']+)["']/gms)) if (!m[2]) out.push(m[3] ?? "");
  return out;
}

/** Whether `specifier`, written in `file` (a path under src/), names the file's own base: "./x" beside it, or "@/dir/x". */
export function namesItself(file: string, specifier: string): boolean {
  const base = file.replace(PLATFORM, "");
  const dir = base.slice(0, base.lastIndexOf("/") + 1);
  const own = base.slice(dir.length);
  return specifier === `./${own}` || specifier === `@/${base}`;
}

describe("platform files", () => {
  it("never import their own base name", () => {
    const offenders = fs
      .readdirSync(SRC, { recursive: true })
      .filter((f) => PLATFORM.test(f) && !f.includes("node_modules"))
      .filter((f) => valueSpecifiers(fs.readFileSync(new URL(f, SRC), "utf8")).some((s) => namesItself(f, s)));
    expect(offenders).toEqual([]);
  });

  it("tell a value import from a type-only one, on one line or many, by ./ or @/", () => {
    expect(valueSpecifiers('import { a } from "./x";\nimport type { B } from "./x";\nexport type {\n  C,\n} from "./x";')).toEqual(["./x"]);
    expect(valueSpecifiers('import type {\n  A,\n  B,\n} from "./x";')).toEqual([]);
    expect(namesItself("nav/chrome-ready.web.ts", "./chrome-ready")).toBe(true);
    expect(namesItself("nav/chrome-ready.web.ts", "@/nav/chrome-ready")).toBe(true);
    expect(namesItself("nav/chrome-ready.web.ts", "./chrome-cap")).toBe(false);
  });
});
