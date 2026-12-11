import { describe, expect, it } from "vitest";
import { namedPaths, pathsNamed } from "./named-paths.ts";

describe("namedPaths", () => {
  it("gives each path its line: relative ones leaving the file's folder and ones from a top-level folder, never one on a comment line", () => {
    const text = [
      'import keyrelease from "../keyrelease/src/main.ts";',
      "// reads ../../docs/x.md",
      '  include: ["src/**/*.test.ts", "../../packages/loop/src/**/*.test.ts"],',
      'const spec = read("docs/specs/commands/v1.md") + read("../../../outside.txt");',
    ].join("\n");
    expect(namedPaths("apps/edge/vitest.config.ts", text)).toEqual([
      { path: "apps/keyrelease/src/main.ts", glob: false, line: 1 },
      { path: "packages/loop/src", glob: true, line: 3 },
      { path: "docs/specs/commands/v1.md", glob: false, line: 4 },
    ]);
  });

  it("finds paths from the top-level folders it is given, and only those", () => {
    const text = 'read("notes/a.md"); read("docs/b.md");';
    expect(namedPaths("x.ts", text, { roots: ["notes"] }).map(({ path }) => path)).toEqual(["notes/a.md"]);
    expect(namedPaths("x.ts", text).map(({ path }) => path)).toEqual(["docs/b.md"]);
  });

  it("when loose, also finds a path written after an interpolation and a top-level folder named alone", () => {
    // A test's source interpolating its root, put together at run time: written whole, it reads as a template string written by mistake.
    const root = `$${"{"}ROOT}`;
    const text = [`read(\`${root}.hidden/run.yml\`);`, `read(\`${root}/notes/a.md\`);`, 'join(ROOT, ".hidden", "run.yml");'].join("\n");
    const roots = [".hidden", "notes"];
    expect(namedPaths("x.ts", text, { roots })).toEqual([]);
    expect(namedPaths("x.ts", text, { roots, loose: true })).toEqual([
      { path: ".hidden/run.yml", glob: false, line: 1 },
      { path: "notes/a.md", glob: false, line: 2 },
      { path: ".hidden", glob: false, line: 3 },
    ]);
  });

  it("is what pathsNamed gives, less the lines", () => {
    const text = 'read("tools/a.ts");\nread("../b.ts");';
    expect(pathsNamed("tools/src/x.ts", text)).toEqual([
      { path: "tools/a.ts", glob: false },
      { path: "tools/b.ts", glob: false },
    ]);
  });
});
