// The backend's commercial edition is one folder that nothing outside it loads, so the open edition builds, runs and tests without it and the public
// copy can leave it out. A load names its path from the loading file's folder: an import of any kind, a mock, a file URL, or a path kept for run time.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const API_SRC = "apps/api/src";
// Joined from its parent, not written whole: the copy-out's guard fails a copied test naming a path the copy leaves out, and this one holds in the
// copy too, where the folder is absent.
const COMMERCIAL = `${API_SRC}/commercial`;
const SOURCE = /\.[cm]?[jt]sx?$/;

/** The files outside the folder that load from it, each with why it must. */
const ALLOWED: Readonly<Record<string, string>> = {
  "apps/api/src/test/backend.ts": "the test backends' edition switch, loading the edition's test module at run time only where API_TEST_EDITION names it",
};

const inside = (path: string): boolean => path === COMMERCIAL || path.startsWith(`${COMMERCIAL}/`);

/**
 * The strings in `text` that, read as a path from `file`'s folder, land in the folder: every string literal and every template's fixed start, as a
 * path a run-time load takes is a string first. A string without a slash is no path (the edition's name, `commercial`, is one); comments hold none.
 */
function pathsInto(file: string, text: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isStringLiteralLike(node) || ts.isTemplateHead(node)) && node.text.includes("/")) {
      if (inside(posix.normalize(posix.join(posix.dirname(file), node.text)))) {
        found.push(node.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false));
  return found;
}

/** The repository's sources outside the folder, tracked or new: git's list, which leaves out what is built or installed. */
function sources(): string[] {
  return execFileSync("git", ["-C", ROOT, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })
    .split("\0")
    .filter((path) => SOURCE.test(path) && !inside(path) && statSync(join(ROOT, path), { throwIfNoEntry: false })?.isFile() === true);
}

describe("the backend's commercial edition", () => {
  const scanned = sources();
  // Only a file naming the folder can name a path into it, so only those are parsed.
  const loads = new Map(
    scanned
      .map((path) => [path, readFileSync(join(ROOT, path), "utf8")] as const)
      .filter(([, text]) => text.includes("commercial"))
      .map(([path, text]) => [path, pathsInto(path, text)] as const)
      .filter(([, found]) => found.length > 0),
  );

  it("is loaded by no file outside its folder but those allowed, each with its reason", () => {
    const offences = [...loads].filter(([path]) => !Object.hasOwn(ALLOWED, path)).flatMap(([path, found]) => found.map((named) => `${path} names ${named}`));
    expect(offences).toEqual([]);
  });

  it("is still loaded by each file allowed to, so a stale exception can't stay on the list", () => {
    expect(Object.keys(ALLOWED).filter((path) => !loads.has(path))).toEqual([]);
  });

  it("is looked for in the backend's sources and in every other folder's, tests and scripts included", () => {
    expect(scanned.length).toBeGreaterThan(1_000);
    expect(scanned).toEqual(expect.arrayContaining([`${API_SRC}/main.ts`, `${API_SRC}/main.test.ts`]));
    for (const top of ["apps/edge/", "packages/", "tools/", "scripts/"]) {
      expect(
        scanned.some((path) => path.startsWith(top)),
        top,
      ).toBe(true);
    }
  });
});

describe("a path into the folder", () => {
  const file = `${API_SRC}/v1/x.ts`;

  it("is found in an import or export of any kind, a mock, a file URL, a require, or a string kept for a load at run time", () => {
    const text = [
      'import { a } from "../commercial/billing/sync.ts";',
      'import type { B } from "../commercial/index.ts";',
      'export { c } from "../commercial/counts/job.ts";',
      'import "../commercial/limits/send-limits.ts";',
      'const d = await import("../commercial/main.ts");',
      'const e = require("../commercial/test/backend.ts");',
      'vi.mock("../commercial/billing/stripe.ts");',
      'const f = new URL("../commercial/", import.meta.url);',
      `const g = \`../commercial/$\{name}.ts\`;`,
      'const h = "../commercial";',
    ].join("\n");
    expect(pathsInto(file, text)).toEqual([
      "../commercial/billing/sync.ts",
      "../commercial/index.ts",
      "../commercial/counts/job.ts",
      "../commercial/limits/send-limits.ts",
      "../commercial/main.ts",
      "../commercial/test/backend.ts",
      "../commercial/billing/stripe.ts",
      "../commercial/",
      "../commercial/",
      "../commercial",
    ]);
  });

  it("is not the edition's name, a sibling that starts the same, a folder of the same name elsewhere, a comment, or a path from the root", () => {
    const text = [
      'const edition = "commercial";',
      'import { a } from "../commercial-notes/a.ts";',
      'import { b } from "./commercial/b.ts";',
      '// import { c } from "../commercial/c.ts";',
      `const d = "${API_SRC}/commercial/main.ts";`,
    ].join("\n");
    expect(pathsInto(file, text)).toEqual([]);
  });

  it("is read from the loading file's own folder", () => {
    expect(pathsInto(`${API_SRC}/main.ts`, 'import "./commercial/main.ts";')).toEqual(["./commercial/main.ts"]);
    expect(pathsInto("apps/api/vitest.config.ts", 'setupFiles: ["src/commercial/test/setup.ts"]')).toEqual(["src/commercial/test/setup.ts"]);
  });
});
