// Your Sylo never acts on people (the people spec, rule 31): linking lives in the app alone, behind the person's own taps. Nothing outside
// apps/app reaches core/people — not the edge, where the person's Sylo runs, nor the home runtime, a package, a tool or the backend — so
// no command, tool or prompt of the Sylo's can make, join, complete, undo or remove a link, or read a contact's card or label.
import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the calls this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const { readdirSync, readFileSync, statSync } = node.getBuiltinModule("node:fs") as {
  readdirSync(path: string): string[];
  readFileSync(path: string, encoding: "utf8"): string;
  statSync(path: string): { isDirectory(): boolean };
};
const { join, relative } = node.getBuiltinModule("node:path") as { join(...parts: string[]): string; relative(from: string, to: string): string };

// read by name, since the naming rule refuses the property in a type of our own
const pathOfUrl = Reflect.get(node.getBuiltinModule("node:url") as object, "fileURLToPath") as (url: URL) => string;
const ROOT = pathOfUrl(new URL("../../../../../", import.meta.url));
const SKIPPED: ReadonlySet<string> = new Set(["node_modules", "dist", "target", ".wrangler", ".expo", ".git", "build", "coverage"]);
const SOURCE = /\.(?:[cm]?[jt]sx?)$/;
/** An import or a require of anything under core/people, by any path that names it. */
const REACHES_PEOPLE = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["'][^"']*core\/people(?:\/|["'])/;

function sources(folder: string, found: string[] = []): string[] {
  for (const name of readdirSync(folder)) {
    if (SKIPPED.has(name)) {
      continue;
    }
    const path = join(folder, name);
    if (statSync(path).isDirectory()) {
      sources(path, found);
    } else if (SOURCE.test(name)) {
      found.push(path);
    }
  }
  return found;
}

describe("the people core's boundary", () => {
  it("is reached from nothing outside apps/app: not the edge, the home runtime, a package or a tool", () => {
    const folders = ["apps", "packages", "tools", "crypto/wasm/ts"].map((each) => join(ROOT, each));
    const outside = folders.flatMap((folder) => sources(folder)).filter((path) => !relative(ROOT, path).startsWith(`${join("apps", "app")}/`));
    expect(outside.length).toBeGreaterThan(100);
    expect(outside.some((path) => relative(ROOT, path).startsWith(join("apps", "edge")))).toBe(true);
    const reaching = outside.filter((path) => REACHES_PEOPLE.test(readFileSync(path, "utf8"))).map((path) => relative(ROOT, path));
    expect(reaching).toEqual([]);
  });

  it("would catch an import of it", () => {
    expect(REACHES_PEOPLE.test('import { createPeople } from "../../app/src/core/people/people.ts";')).toBe(true);
    expect(REACHES_PEOPLE.test('const p = await import("@/core/people");')).toBe(true);
    expect(REACHES_PEOPLE.test('import { x } from "./people-core.ts";')).toBe(false);
  });
});
