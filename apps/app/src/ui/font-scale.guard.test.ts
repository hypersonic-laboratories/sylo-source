/**
 * The text size is read in one place and read live (owner-clipboard-2, D1: a layout the system's text size decides must follow it while the app is open).
 *
 * - the size comes from `useFontScale()` (ui/useFontScale.ts), called in render: nothing else reads `fontScale` off `useWindowDimensions`, `Dimensions` or
 *   `PixelRatio` (apps/app/metro/ holds the Android Text stand-in's own, and is not in src);
 * - nothing reads it at module scope: a constant made of it is the size of the launch, and is never read again.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../test-support/file-path";

// the app's tests have no Node types: the few calls this makes, typed here (as list-place.guard.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readdirSync(path: string): string[];
  readFileSync(path: string, encoding: "utf8"): string;
  statSync(path: string): { isDirectory(): boolean };
};
const SRC = filePathOf(new URL("../", import.meta.url)).replace(/\/$/, "");
/** Code only: comments that explain what is absent may name it. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

function walk(dir: string): string[] {
  return fs.readdirSync(dir).flatMap((name: string) => {
    const path = `${dir}/${name}`;
    if (fs.statSync(path).isDirectory()) return name === "node_modules" ? [] : walk(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const sources = walk(SRC)
  .map((file) => ({ rel: file.slice(SRC.length + 1), text: code(fs.readFileSync(file, "utf8")) }))
  .filter((file) => file.rel !== "ui/useFontScale.ts");

describe("the text size is read in one place, in render", () => {
  it("reads it only through useFontScale()", () => {
    const direct = sources.filter((file) =>
      /useWindowDimensions\(\)\s*\.fontScale|\bPixelRatio\.getFontScale\b|\bDimensions\.get\([^)]*\)\.fontScale|\bscreen\.fontScale\b/.test(file.text),
    );
    expect(direct.map((file) => file.rel)).toEqual([]);
    const destructured = sources.filter((file) => /const\s*\{[^}]*\bfontScale\b[^}]*\}\s*=\s*useWindowDimensions\(\)/.test(file.text));
    expect(destructured.map((file) => file.rel)).toEqual([]);
  });

  it("never reads it at module scope: a top-level line that calls the hook or the platform for it is the launch's size, kept for good", () => {
    const toplevel = sources.filter((file) =>
      file.text.split("\n").some((line) => /^(?:export\s+)?(?:const|let|var)\s.*(?:useFontScale\(|getFontScale\(|\.fontScale\b)/.test(line)),
    );
    expect(toplevel.map((file) => file.rel)).toEqual([]);
  });

  it("is used: the app's screens do read the size", () => {
    expect(sources.filter((file) => /\buseFontScale\(\)/.test(file.text)).length).toBeGreaterThan(60);
  });
});
