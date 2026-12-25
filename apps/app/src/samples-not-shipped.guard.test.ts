/**
 * The sample-data build's made-up people, trips and pages never travel in what ships: every phone downloads the whole bundle on each update. An import at the
 * top of a file always lands in the bundle, whatever guards its uses, and `MOCK` is another file's constant, which Metro doesn't fold. So a file that ships
 * takes its samples as `__DEV__ ? require("./mock") : undefined`, which Metro drops, module and all.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../test-support/file-path";

// the app's tests have no Node types: the few calls this makes, typed here (as boot/entry-graph.guard.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const { existsSync, readdirSync, readFileSync } = node.getBuiltinModule("node:fs") as {
  existsSync(path: string): boolean;
  readdirSync(path: string, options: { recursive: true }): string[];
  readFileSync(path: string, encoding: "utf8"): string;
};
const { dirname, join, relative } = node.getBuiltinModule("node:path") as {
  dirname(path: string): string;
  join(...parts: string[]): string;
  relative(from: string, to: string): string;
};

const SRC = filePathOf(new URL(".", import.meta.url));
const ENDINGS = [
  "",
  ".ts",
  ".tsx",
  ".native.ts",
  ".native.tsx",
  ".ios.ts",
  ".ios.tsx",
  ".android.ts",
  ".android.tsx",
  ".web.ts",
  ".web.tsx",
  "/index.ts",
  "/index.tsx",
];

/** The files of samples: their words, documents and pictures. The types and small builders beside them hold none. */
const SAMPLES = [
  /^mock\/(?!events\.ts$|build\.ts$|prompts\.ts$|cards\/types\.ts$)/,
  /^features\/(library|mepedia|things)\/mock\.ts$/,
  /^features\/library\/sample-(source|folders)\.ts$/,
  /^features\/chat\/cards\/artifacts\/sample\.ts$/,
  /^features\/sylo\/devStills\.ts$/,
  /^features\/mepedia\/(noted|keeping|pages|imports)\/dev-[a-z-]+\.ts$/,
  /^features\/mepedia\/tab\/fixture\.ts$/,
  /^features\/settings\/model-sample\.ts$/,
  /^features\/(routines|sylo\/journal|onboarding\/keys)\/sample\.ts$/,
  /^features\/ideas\/sample-data\.ts$/,
  /^features\/feed\/sample-(store|pictures)\.ts$/,
  /^features\/unlock-log\/sample-log\.ts$/,
  /^features\/onboarding\/connect\/fake-core\.ts$/,
  /^features\/pairing\/device-samples\.ts$/,
  /^features\/today\/agenda\.ts$/,
];

/** What a statement names, or undefined when it is of types alone, which are erased. */
function named(clause: string, from: string): string | undefined {
  const names = /^\{([^}]*)\}$/
    .exec(clause.trim())?.[1]
    ?.split(",")
    .map((name) => name.trim());
  const typesAlone = /^type\s/.test(clause) || (names?.every((name) => name === "" || name.startsWith("type ")) ?? false);
  return typesAlone ? undefined : from;
}

/**
 * The files `file` brings into a phone's bundle: its imports and re-exports, and what it asks for later with `import()` or `require`, which a phone's one
 * bundle holds too. A `require` on a line that names `__DEV__` is the one that is dropped.
 */
function brings(file: string): string[] {
  const code = readFileSync(join(SRC, file), "utf8");
  const asked: (string | undefined)[] = [
    ...[...code.matchAll(/^(?:import|export)\s+((?:type\s+)?[^;"']*?)(?:\s*from\s*)?["']([^"']+)["'];?[ \t]*(?:\/\/.*)?$/gm)].map(
      ([, clause = "", from = ""]) => named(clause, from),
    ),
    ...[...code.matchAll(/(?<!typeof )\bimport\(["']([^"']+)["']\)(?!\.[A-Z])/g)].map((match) => match[1]),
    ...code
      .split("\n")
      .filter((line) => !/(?<!!)__DEV__/.test(line))
      .flatMap((line) => [...line.matchAll(/\brequire\(["']([^"']+)["']\)/g)].map((match) => match[1])),
  ];
  const found: string[] = [];
  for (const from of asked) {
    if (from === undefined || !/^(@\/|\.)/.test(from)) continue;
    const base = from.startsWith("@/") ? join(SRC, from.slice(2)) : join(SRC, dirname(file), from);
    for (const ending of ENDINGS) {
      if (/\.tsx?$/.test(base + ending) && existsSync(base + ending)) found.push(relative(SRC, base + ending));
    }
  }
  return found;
}

/** Every file the routes bring in, each with the file that brought it. */
function shipped(): Map<string, string> {
  const by = new Map<string, string>();
  const next: string[] = [];
  for (const name of readdirSync(join(SRC, "app"), { recursive: true })) {
    if (/\.tsx?$/.test(name)) next.push(join("app", name));
  }
  for (const route of next) by.set(route, "");
  for (let file = next.pop(); file !== undefined; file = next.pop()) {
    for (const brought of brings(file)) {
      if (by.has(brought)) continue;
      by.set(brought, file);
      next.push(brought);
    }
  }
  return by;
}

describe("the samples stay out of what ships", () => {
  const by = shipped();

  it("follows the app's own imports", () => {
    expect(by.size).toBeGreaterThan(1000);
    expect(by.has("features/chat/store.ts")).toBe(true);
    expect(by.has("features/things/store.ts")).toBe(true);
  });

  it("no file that ships imports the samples", () => {
    const reached = [...by].filter(([file]) => SAMPLES.some((sample) => sample.test(file))).map(([file, from]) => `${from} imports ${file}`);
    expect(reached).toEqual([]);
  });
});
