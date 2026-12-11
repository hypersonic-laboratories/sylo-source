// The web's first download is the entry (index.ts) and the paint stage (src/boot/paint), and nothing else: the app comes in its own chunk
// (start.web.ts asks for it first thing). Every module the entry reaches by a static import is in the first download, so this walks them as Metro
// does for the web (a `.web.ts` file before the plain one) and fails when the graph reaches the app's stack. An `import()` and a `require` are not
// followed: they are the chunks that load beside it. Re-adding `import "./src/core/..."` or any app module to index.ts, start.web.ts or the paint
// stage makes this fail, by name of the path that got there.
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../test-support/file-path";

// the app's tests have no Node types: the few calls this makes, typed here (as design/font-faces.guard.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const { existsSync, readdirSync, readFileSync, statSync } = node.getBuiltinModule("node:fs") as {
  existsSync(path: string): boolean;
  readdirSync(path: string, options: { withFileTypes: true }): { name: string; isDirectory(): boolean }[];
  readFileSync(path: string, encoding: "utf8"): string;
  statSync(path: string): { isFile(): boolean };
};
const { dirname, join, relative, resolve } = node.getBuiltinModule("node:path") as {
  dirname(path: string): string;
  join(...parts: string[]): string;
  relative(from: string, to: string): string;
  resolve(...parts: string[]): string;
};

const APP = resolve(filePathOf(new URL("../..", import.meta.url)));
const REPO = resolve(APP, "../..");
const EXTENSIONS = [".web.ts", ".web.tsx", ".ts", ".tsx", ".js", ".mjs", ".json"];

/** Packages (and subpaths) that may not be in the first download. */
const FORBIDDEN = [
  /^react$/,
  /^react\//,
  /^react-dom(\/|$)/,
  /^react-native(-web)?(\/|$)/,
  /^react-native-/,
  /^expo(-|\/|$)/,
  /^@expo\//,
  /^zod(\/|$)/,
  /^@sylo\/protocol\/client(\/|$)/,
];

/** The language catalogs: a `t` macro becomes `@/i18n` (lingui.config.ts `runtimeConfigModule`), which holds all 18, and they change with nearly every deploy. */
const LANGUAGE = [/^@lingui\//, /^@\/i18n(\/|$)/];

/** The specifiers a module imports statically (`import ... from`, `import "x"`, `export ... from`), without `import()` or `require`. */
export function staticImports(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");
  const found: string[] = [];
  for (const match of code.matchAll(/(?:^|[;}\s])(?:import|export)\s+(?:type\s+)?(?:[^'"();]*?\s+from\s+)?["']([^"']+)["']/g)) {
    found.push(match[1] as string);
  }
  return found;
}

function asFile(base: string): string | undefined {
  if (existsSync(base) && statSync(base).isFile()) {
    return base;
  }
  for (const extension of EXTENSIONS) {
    if (existsSync(base + extension)) {
      return base + extension;
    }
  }
  for (const extension of EXTENSIONS) {
    if (existsSync(join(base, `index${extension}`))) {
      return join(base, `index${extension}`);
    }
  }
  return undefined;
}

/** A relative file, or a workspace package's subpath read from its `exports` (the `@sylo/source` condition, as Metro takes it). Anything else is a third-party leaf. */
function resolveSpecifier(from: string, specifier: string): string | undefined {
  if (specifier.startsWith(".") || specifier.startsWith("@/")) {
    const base = specifier.startsWith("@/") ? join(APP, "src", specifier.slice(2)) : resolve(dirname(from), specifier);
    const file = asFile(base);
    if (!file) {
      throw new Error(`${relative(REPO, from)} imports ${specifier}, which is not a file`);
    }
    return file;
  }
  const workspace = /^@sylo\/([^/]+)(\/.*)?$/.exec(specifier);
  if (workspace) {
    const dir = join(REPO, "packages", workspace[1] as string);
    const exports = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).exports as Record<string, Record<string, string> | string>;
    const entry = exports[workspace[2] ? `.${workspace[2]}` : "."];
    const target = typeof entry === "string" ? entry : entry?.["@sylo/source"];
    return target ? join(dir, target) : undefined;
  }
  return undefined;
}

/** Every module reachable from `roots` by static imports, each with the path that reached it; and the forbidden specifiers met on the way. */
export function walk(roots: string[], forbidden: RegExp[] = FORBIDDEN): { files: string[]; hits: string[] } {
  const via = new Map<string, string[]>();
  const hits: string[] = [];
  const queue = roots.map((root): [string, string[]] => [root, [relative(REPO, root)]]);
  while (queue.length > 0) {
    const [file, path] = queue.shift() as [string, string[]];
    if (via.has(file)) {
      continue;
    }
    via.set(file, path);
    for (const specifier of staticImports(readFileSync(file, "utf8"))) {
      if (forbidden.some((pattern) => pattern.test(specifier))) {
        hits.push(`${[...path, specifier].join(" -> ")}`);
        continue;
      }
      const next = resolveSpecifier(file, specifier);
      if (next && !via.has(next)) {
        queue.push([next, [...path, relative(REPO, next)]]);
      }
    }
  }
  return { files: [...via.keys()], hits };
}

function sourcesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return sourcesUnder(path);
    }
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const FIRST_DOWNLOAD = [join(APP, "index.ts"), ...sourcesUnder(join(APP, "src/boot/paint"))];

describe("the web's first download", () => {
  it("reaches none of React, react-native(-web), expo, zod, the router or the protocol client by a static import", () => {
    const { files, hits } = walk(FIRST_DOWNLOAD);
    expect(hits).toEqual([]);
    // the entry reads start.web.ts on the web, and asks for the app only by import()
    expect(files.map((file) => relative(APP, file))).toContain("src/boot/start.web.ts");
    expect(files.map((file) => relative(APP, file))).not.toContain("src/boot/app.ts");
    expect(files.map((file) => relative(APP, file))).not.toContain("src/boot/start.ts");
  });

  // breaks when the paint stage (or anything the entry reaches) imports a module that uses `t`: every catalog joins the entry, and its hash changes each deploy
  it("reaches no language catalog: no Lingui import and nothing under src/i18n", () => {
    const { files, hits } = walk(FIRST_DOWNLOAD, LANGUAGE);
    expect(hits).toEqual([]);
    expect(files.map((file) => relative(APP, file)).filter((file) => file.startsWith("src/i18n/"))).toEqual([]);
    // the check can fail: the composer's rules still say a line through `t`
    expect(walk([join(APP, "src/features/chat/composer-rules.ts")], LANGUAGE).hits).toEqual([
      "apps/app/src/features/chat/composer-rules.ts -> @lingui/core/macro",
    ]);
  });

  it("holds the entry to the one line that starts the app, and the web's start to bring the app in only once the paint stage has drawn, or its cap has run out", () => {
    expect(staticImports(readFileSync(join(APP, "index.ts"), "utf8"))).toEqual(["./src/boot/start"]);
    const start = readFileSync(join(APP, "src/boot/start.web.ts"), "utf8");
    expect(start).toMatch(/import\(["']\.\/app(\.ts)?["']\)/);
    // the release path is the else of `if (__DEV__)`: the dev server keeps one bundle (its hot-reload client needs document.currentScript). The loader gets the
    // paint stage's promise and a cap: it adds no script before one of them has settled (chunks.test.ts), so the frame is not behind the app's run
    expect(start).toMatch(
      /if \(__DEV__\) \{[^}]*require\(["']\.\/app\.ts["']\);[^}]*\} else \{[^}]*setTimeout\(resolve, HOLD_MS\)[^}]*installChunkLoader\([^;]*Promise\.race\(\[paint\(\), capped\]\)[^;]*\);\s*void import\(["']\.\/app\.ts["']\);\s*\}/,
    );
  });

  it("sees an app import added to the entry (the check can fail)", () => {
    expect(
      staticImports(`import "./a";\nimport x from "./b";\nexport * from "./c";\nimport type { T } from "./d";\nconst e = import("./e");\nrequire("./f");`),
    ).toEqual(["./a", "./b", "./c", "./d"]);
    expect(staticImports(`// import "./nope";\n/* import "./nope2" */\nimport { y } from "react";`)).toEqual(["react"]);
    // the real app module reaches the stack the first download must not carry
    expect(walk([join(APP, "src/boot/app.ts")]).hits.length).toBeGreaterThan(0);
  });
});
