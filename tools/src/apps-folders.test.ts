// An app's folder (apps spec, rule 3): the core never imports from apps/app/src/apps/<id>/, and one app never imports another's. The Biome rule
// (tools/biome/apps-folders.grit) reads the `@/apps/...` form; this reads every relative path as the file system resolves it, in every file of the app.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SRC = join(ROOT, "apps/app/src");
const APPS = join(SRC, "apps");
// The routes mount an app's screen; they are thin files of expo-router and not the core. So are the modules the web's late chunk fetches for them (src/screens).
const ROUTES = join(SRC, "app");
const SCREENS = join(SRC, "screens");
// The app's test helpers (outside src): an app's own tests may reach them by relative path, as the rest of the app's tests do. App code may not.
const TEST_SUPPORT = join(ROOT, "apps/app/test-support");
const TEST_FILE = /\.test\.tsx?$/;
// The two doors into the apps from outside.
const DOORS = new Set(["registry", "record"]);

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+|\bmock\s*\(\s*)(["'])(\.{1,2}\/[^"']*|\.{1,2})\1/g;

/** The relative paths a source text imports, requires or lazily loads. */
export function relativeImports(text: string): string[] {
  return [...text.matchAll(SPECIFIER)].flatMap((match) => (match[2] === undefined ? [] : [match[2]]));
}

/** What is wrong with `file` (an absolute path) importing the relative path `specifier`, or undefined when nothing is. */
export function problemWith(file: string, specifier: string): string | undefined {
  if (file.startsWith(`${ROUTES}${sep}`) || file.startsWith(`${SCREENS}${sep}`)) {
    return undefined;
  }
  const target = resolve(dirname(file), specifier);
  const under = relative(APPS, target);
  const targetInApps = !under.startsWith("..") && under !== "";
  const here = relative(APPS, file);
  const inApps = !here.startsWith("..");
  const [mine, ...inside] = here.split(sep);
  const insideAppFolder = inApps && inside.length > 0;
  if (insideAppFolder) {
    // Inside an app's folder: its own files by relative path, the core by the alias, never the way out of the folder.
    const home = join(APPS, mine ?? "");
    const stays = target === home || target.startsWith(`${home}${sep}`) || (TEST_FILE.test(file) && target.startsWith(`${TEST_SUPPORT}${sep}`));
    return stays ? undefined : `${specifier} leaves the app's folder; reach the core by its alias, and no other app at all`;
  }
  if (inApps) {
    // apps/*.ts (the registry, the record and what they are made of) may read any of the apps.
    return undefined;
  }
  if (!targetInApps) {
    return undefined;
  }
  const [first] = under.split(sep);
  const door = first?.replace(/\.(?:tsx?|jsx?)$/, "") ?? "";
  return under.split(sep).length === 1 && DOORS.has(door) ? undefined : `${specifier} reaches into apps/${under}; import '@/apps/registry' or '@/apps/record'`;
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" ? [] : sources(path);
    }
    return /\.(?:ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

describe("the apps folders' line", () => {
  it("reads the paths a file imports, requires or loads lazily", () => {
    const text = [
      'import a from "./a";',
      'export { b } from "../b";',
      'const c = require("../../c");',
      'const d = await import("./d");',
      'import "./side";',
      'import e from "@/apps/registry";',
      'vi.mock("../mocked", () => ({}));',
    ].join("\n");
    expect(relativeImports(text)).toEqual(["./a", "../b", "../../c", "./d", "./side", "../mocked"]);
  });

  it("refuses the core's way into an app's folder or into the parts the doors are made of, and an app's way out or into another", () => {
    const nav = join(SRC, "nav/tabs.ts");
    expect(problemWith(nav, "../apps/remote/RemoteScreen")).toContain("reaches into apps/remote/RemoteScreen");
    expect(problemWith(nav, "../apps/places")).toContain("reaches into");
    expect(problemWith(nav, "../apps/registry")).toBeUndefined();
    expect(problemWith(nav, "../apps/record")).toBeUndefined();
    expect(problemWith(nav, "../ui/Text")).toBeUndefined();
    const remote = join(APPS, "remote/RemoteScreen.tsx");
    expect(problemWith(remote, "./list")).toBeUndefined();
    expect(problemWith(remote, "./parts/row")).toBeUndefined();
    expect(problemWith(remote, "../hub/Hub")).toContain("leaves the app's folder");
    expect(problemWith(remote, "../../ui/Text")).toContain("leaves the app's folder");
    expect(problemWith(join(APPS, "remote/parts/row.tsx"), "../list")).toBeUndefined();
    expect(problemWith(join(APPS, "remote/parts/row.tsx"), "../../hub/Hub")).toContain("leaves the app's folder");
    expect(problemWith(join(APPS, "music/autoplay.test.ts"), "../../../test-support/file-path")).toBeUndefined();
    expect(problemWith(join(APPS, "music/autoplay.ts"), "../../../test-support/file-path")).toContain("leaves the app's folder");
    expect(problemWith(join(APPS, "music/autoplay.test.ts"), "../../../scripts/x")).toContain("leaves the app's folder");
    expect(problemWith(join(APPS, "registry.ts"), "./remote/RemoteScreen")).toBeUndefined();
    expect(problemWith(join(SRC, "app/remote.tsx"), "../apps/remote/RemoteScreen")).toBeUndefined();
    expect(problemWith(join(SRC, "screens/remote/index.tsx"), "../../apps/remote")).toBeUndefined();
  });

  it("holds in every file of the app today", () => {
    const found: string[] = [];
    for (const file of sources(SRC)) {
      for (const specifier of relativeImports(readFileSync(file, "utf8"))) {
        const problem = problemWith(file, specifier);
        if (problem !== undefined) {
          found.push(`${relative(ROOT, file)}: ${problem}`);
        }
      }
    }
    expect(found).toEqual([]);
  });
});
