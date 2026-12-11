import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// A development build of the app (Sylo Dev) loads its JavaScript from Metro, which serves each `import()` as a bundle of its own, fetched the
// first time it runs. Fetching one while the app has lost Metro's live-reload socket (it was in the background: the person was reading their
// sign-in code in their mail app) makes Expo reload the whole app (expo/src/async-require/hmr.ts, registerBundleEntryPoints). The crypto
// core's binding loaded that way on the first sign-in code of a new install, so the reload dropped the code mid-check and the person was
// back on the code step (Oct 19, Metro's log: the binding's bundle at 14:14:51.8, the app's own bundle again at 14:14:53.1). The code a phone
// runs therefore writes no `import()`: a `require` at first use keeps a module lazy without a bundle of its own.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** The workspace's packages by name, from the folders pnpm-workspace.yaml lists. */
function workspacePackages(): Map<string, string> {
  const globs = [...readFileSync(join(ROOT, "pnpm-workspace.yaml"), "utf8").matchAll(/^ {2}- (\S+)$/gm)].map((m) => m[1] ?? "");
  const dirs = globs.flatMap((glob) =>
    glob.endsWith("/*")
      ? readdirSync(join(ROOT, glob.slice(0, -2)), { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => `${glob.slice(0, -2)}/${entry.name}`)
      : [glob],
  );
  const named = new Map<string, string>();
  for (const dir of dirs) {
    const manifest = join(ROOT, dir, "package.json");
    if (existsSync(manifest)) {
      named.set((JSON.parse(readFileSync(manifest, "utf8")) as { name: string }).name, dir);
    }
  }
  return named;
}

type Manifest = { dependencies?: Record<string, string>; exports?: unknown; "react-native"?: string };

const manifestOf = (dir: string): Manifest => JSON.parse(readFileSync(join(ROOT, dir, "package.json"), "utf8")) as Manifest;

/** A package's TypeScript source folders: the first folder of each path its `@sylo/source` exports and `react-native` entry name. */
function sourceFolders(dir: string): string[] {
  const manifest = manifestOf(dir);
  const entries: string[] = manifest["react-native"] === undefined ? [] : [manifest["react-native"]];
  const walk = (value: unknown, condition: string | undefined): void => {
    if (typeof value === "string" && (condition === "@sylo/source" || condition === ".")) {
      entries.push(value);
    } else if (typeof value === "object" && value !== null) {
      for (const [key, inner] of Object.entries(value)) {
        walk(inner, key);
      }
    }
  };
  walk(manifest.exports, undefined);
  const folders = entries.map((entry) => entry.replace(/^\.\//, "").split("/")[0] ?? "").filter((first) => first !== "" && !first.includes("."));
  return [...new Set(folders)].map((folder) => `${dir}/${folder}`);
}

/** The workspace packages `source` imports or requires by name: `@sylo/x`, `@sylo/x/y`. */
export function packagesNamedIn(source: string): string[] {
  return [...new Set([...source.matchAll(/(?:from\s+|import\(\s*|require\(\s*)["'](@sylo\/[\w-]+)/g)].map((m) => m[1] ?? ""))];
}

/**
 * The source a phone build runs: the app's, and that of every workspace package it reaches, through its dependencies or by naming one in
 * the code a phone runs (a package used without being listed, @sylo/vectors say, is still bundled).
 */
function phoneSources(): string[] {
  const packages = workspacePackages();
  const reached = new Set<string>();
  const folders = new Set<string>(["apps/app/src"]);
  const reach = (name: string): void => {
    const dir = packages.get(name);
    if (dir === undefined || reached.has(name)) {
      return;
    }
    reached.add(name);
    for (const folder of sourceFolders(dir)) {
      folders.add(folder);
    }
    for (const [dependency, version] of Object.entries(manifestOf(dir).dependencies ?? {})) {
      if (version.startsWith("workspace:")) {
        reach(dependency);
      }
    }
  };
  for (const [dependency, version] of Object.entries(manifestOf("apps/app").dependencies ?? {})) {
    if (version.startsWith("workspace:")) {
      reach(dependency);
    }
  }
  // what the code names, to a fixed point: each package newly reached may name others
  for (let size = -1; size !== folders.size; ) {
    size = folders.size;
    for (const file of listed([...folders])) {
      for (const name of packagesNamedIn(readFileSync(join(ROOT, file), "utf8"))) {
        reach(name);
      }
    }
  }
  return [...folders];
}

/** Files under those folders a phone never runs: tests, test helpers, and the web's own files. */
const NOT_SHIPPED = /(\.test\.tsx?$|\/test-[\w-]+\.ts$|\/__tests__\/|\.web\.tsx?$)/;

/** A file Metro passes over on a phone, as it takes the phone's own beside it (`x.native.ts`, `x.android.ts`, `x.ios.ts` over `x.ts`). */
function hasPhoneFile(file: string): boolean {
  const base = file.replace(/\.tsx?$/, "");
  if (base === file || /\.(native|android|ios)$/.test(base)) {
    return false;
  }
  return ["native", "android", "ios"].some((platform) => ["ts", "tsx"].some((ext) => existsSync(join(ROOT, `${base}.${platform}.${ext}`))));
}

/** The TypeScript files under `folders` a phone runs. */
function listed(folders: readonly string[]): string[] {
  const files = spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "--", ...folders], { cwd: ROOT, encoding: "utf8" });
  return files.stdout.split("\n").filter((file) => /\.tsx?$/.test(file) && !NOT_SHIPPED.test(file) && !hasPhoneFile(file));
}

const phoneFiles = (): string[] => listed(phoneSources());

/** The `import()` calls in `source`, by line: read by TypeScript's parser, so a type's `typeof import("x")` or a comment is never one. */
export function dynamicImports(file: string, source: string): number[] {
  if (!source.includes("import(")) {
    return [];
  }
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const lines: number[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      lines.push(parsed.getLineAndCharacterOfPosition(node.getStart(parsed)).line + 1);
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return lines;
}

describe("what a phone's development build loads", () => {
  it("tells an import() from a type's import and a comment", () => {
    const source = ['type A = typeof import("x");', '// import("y")', 'const b = () => import("z");', ""].join("\n");
    expect(dynamicImports("a.ts", source)).toEqual([3]);
  });

  it("takes a phone's own file over the shared one", () => {
    expect(hasPhoneFile("apps/app/src/core/device/crypto.ts")).toBe(true);
    expect(hasPhoneFile("apps/app/src/core/device/crypto.native.ts")).toBe(false);
  });

  it("finds the phone's source: the app's and each workspace package's it reaches", () => {
    expect(phoneFiles().length).toBeGreaterThan(100);
    expect(phoneSources()).toEqual(
      expect.arrayContaining([
        "apps/app/src",
        "packages/protocol/src",
        "packages/mepedia/src",
        "packages/connectors/src",
        "packages/diagnostics/src",
        "crypto/mobile/ts",
        "crypto/wasm/ts",
      ]),
    );
  });

  it("reaches a package the code names without listing it, as @sylo/vectors would be", () => {
    const source = ['import { parse } from "@sylo/vectors/vectors";', 'const a = require("@sylo/protocol");', 'type T = import("@sylo/x");'].join("\n");
    expect(packagesNamedIn(source)).toEqual(["@sylo/vectors", "@sylo/protocol", "@sylo/x"]);
    expect(sourceFolders(workspacePackages().get("@sylo/vectors") ?? "")).toEqual(["packages/vectors/src"]);
  });

  it("writes no import(), which Metro would serve as a bundle of its own", () => {
    const found = phoneFiles().flatMap((file) => dynamicImports(file, readFileSync(join(ROOT, file), "utf8")).map((line) => `${file}:${line}`));
    expect(found).toEqual([]);
  });
});
