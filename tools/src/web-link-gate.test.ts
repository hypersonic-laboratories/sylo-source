// The phone app's way out to the web billing (apps/app/src/core/billing/web-link) is reached only through its gate, every file that takes the gate asks
// `RELEASE.store.webLink` as well, and production's store build drops the whole folder: Metro, compiling the gate as Expo's preset does for the environment
// production's build profile names, folds its condition and leaves no dependency on the folder's entry. `apps/app/src/release.test.ts` pins that the gate
// and RELEASE agree in every environment.
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

const APP = join(import.meta.dirname, "..", "..", "apps", "app");
const SRC = join(APP, "src");
const FOLDER = "core/billing/web-link/";
const GATE = join(SRC, "core", "billing", "web-link", "gate.ts");

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" || entry.name === "locales" ? [] : sources(path);
    }
    return /\.(ts|tsx)$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name) ? [path] : [];
  });
const named = (path: string): string => relative(SRC, path).replaceAll("\\", "/");
const outside = sources(SRC).filter((path) => !named(path).startsWith(FOLDER));

/** The module a node imports, re-exports, imports dynamically, names in an import type or requires, if it is one of those. */
function specifier(node: ts.Node): string | undefined {
  if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
    return node.moduleSpecifier.text;
  }
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && ts.isStringLiteral(node.moduleReference.expression)) {
    return node.moduleReference.expression.text;
  }
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
    return node.argument.literal.text;
  }
  if (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))
  ) {
    const [first] = node.arguments;
    return first !== undefined && ts.isStringLiteralLike(first) ? first.text : undefined;
  }
  return undefined;
}

/** The file a specifier names, resolved against the importing file as the bundler does: the app's `@/` and relative ones; undefined for a package. */
function target(path: string, module: string): string | undefined {
  if (module.startsWith("@/")) {
    return join(SRC, module.slice(2));
  }
  return /^\.\.?(?:\/|$)/u.test(module) ? resolve(dirname(path), module) : undefined;
}

/** The folder's modules a file imports or requires, by name without extension ("gate", "entry"; "" for the folder itself), however the path is written. */
const takes = (path: string, text: string = readFileSync(path, "utf8")): string[] => {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    const module = specifier(node);
    const file = module === undefined ? undefined : target(path, module);
    if (file !== undefined && `${named(file)}/`.startsWith(FOLDER)) {
      found.push(
        named(file)
          .slice(FOLDER.length)
          .replace(/\.[cm]?[jt]sx?$/u, ""),
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS));
  return found;
};

describe("the web link's files in the app", () => {
  it("are found however an import or require names them, resolved against the file that has it", () => {
    const at = (path: string): string => join(SRC, ...path.split("/"));
    // a relative path from a sibling and from a child folder, the app's alias, a require, a dynamic import, a re-export and an import type
    expect(takes(at("core/billing/plan-lines.ts"), 'import { openWebBilling } from "./web-link/open.ts";')).toEqual(["open"]);
    expect(takes(at("core/billing/apple/inbox.ts"), 'import { webPlanRows } from "../web-link/words";')).toEqual(["words"]);
    expect(takes(at("features/settings/PlanScreen.tsx"), 'import { webLinkFeature } from "@/core/billing/web-link/gate";')).toEqual(["gate"]);
    expect(takes(at("features/settings/PlanScreen.tsx"), 'import type { WebBilling } from "@/core/billing/web-link/use-web-billing.ts";')).toEqual([
      "use-web-billing",
    ]);
    expect(takes(at("core/billing/use-billing.ts"), 'const way = require("./web-link/entry.ts");')).toEqual(["entry"]);
    expect(takes(at("core/links/open-url.ts"), 'const open = await import("../billing/web-link/open");')).toEqual(["open"]);
    expect(takes(at("core/billing/index.ts"), 'export * from "./web-link/entry.ts";')).toEqual(["entry"]);
    expect(takes(at("core/billing/use-billing.ts"), 'type Way = typeof import("./web-link/entry.ts");')).toEqual(["entry"]);
    expect(takes(at("features/settings/PlanScreen.tsx"), 'import { webPlanRows } from "../../core/billing/web-link/words";')).toEqual(["words"]);
    expect(takes(at("core/billing/plan-lines.ts"), 'import "./web-link";')).toEqual([""]);
    // another folder that starts with its name, a package of that name, and a comment are not the folder
    expect(takes(at("core/billing/plan-lines.ts"), 'import { a } from "./web-link-rows/a.ts";')).toEqual([]);
    expect(takes(at("core/billing/plan-lines.ts"), 'import { a } from "web-link/open";')).toEqual([]);
    expect(takes(at("core/billing/plan-lines.ts"), '// import { a } from "./web-link/open.ts";')).toEqual([]);
  });

  it("are imported from nowhere but the gate", () => {
    const reaching = outside.filter((path) => takes(path).some((module) => module !== "gate")).map(named);
    expect(reaching).toEqual([]);
  });

  it("are taken behind RELEASE.store.webLink by every file that takes the gate", () => {
    const takers = outside.filter((path) => takes(path).includes("gate"));
    expect(takers.map(named)).toEqual(["features/settings/PlanScreen.tsx"]);
    for (const path of takers) {
      expect(readFileSync(path, "utf8"), named(path)).toMatch(/RELEASE\.store\.webLink \? webLinkFeature\(\) : undefined/u);
    }
  });

  it("open a page only in the system's browser: nothing in the folder reaches a sheet or an authentication session inside the app", () => {
    const folder = sources(join(SRC, "core", "billing", "web-link"));
    expect(folder.length).toBeGreaterThan(3);
    for (const path of folder) {
      expect(readFileSync(path, "utf8"), named(path)).not.toMatch(/expo-web-browser|openAuthSessionAsync|openBrowserAsync|\bopenStripe\b|\bopenPage\b/u);
    }
  });
});

/** A build profile's environment, its `extends` followed, as EAS resolves it. */
function profileEnv(file: string, name: string): Partial<Record<string, string>> {
  const build = (JSON.parse(readFileSync(join(APP, file), "utf8")) as { build: Record<string, { extends?: string; env?: Record<string, string> }> }).build;
  const profile = build[name];
  if (profile === undefined) {
    throw new Error(`${file} has no profile ${name}`);
  }
  return { ...(profile.extends === undefined ? {} : profileEnv(file, profile.extends)), ...profile.env };
}

type Babel = {
  transformSync(code: string, options: object): { ast: unknown } | null;
  transformFromAstSync(ast: unknown, code: string, options: object): { ast: unknown } | null;
};
type Collect = (ast: unknown, options: object) => { dependencies: readonly { name: string }[] };

/** The modules the bundle takes from the gate, as Metro's transform worker finds them in a release build: Expo's preset, Metro's folding, its dependency scan. */
function gateDependencies(env: string, platform: "ios" | "android"): string[] {
  const app = createRequire(join(APP, "package.json"));
  const expo = createRequire(app.resolve("expo/package.json"));
  const preset = expo.resolve("babel-preset-expo");
  const metro = createRequire(createRequire(expo.resolve("@expo/metro-config/package.json")).resolve("metro/package.json"));
  const transformPlugins = createRequire(metro.resolve("metro-transform-worker/package.json"))("metro-transform-plugins") as { constantFoldingPlugin: unknown };
  const collect = metro("metro/private/ModuleGraph/worker/collectDependencies") as { default: Collect };
  const babel = createRequire(preset)("@babel/core") as Babel;
  // the preset inlines EXPO_PUBLIC_* from the environment it compiles in, as the build machine's is
  vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
  try {
    const options = { filename: GATE, ast: true, code: false, babelrc: false, configFile: false };
    const compiled = babel.transformSync(readFileSync(GATE, "utf8"), {
      ...options,
      presets: [preset],
      caller: { name: "metro", bundler: "metro", platform, isDev: false, isServer: false, engine: "hermes" },
    });
    const folded = babel.transformFromAstSync(compiled?.ast, "", { ...options, plugins: [transformPlugins.constantFoldingPlugin] });
    const found = collect.default(folded?.ast, {
      asyncRequireModulePath: "asyncRequire",
      dependencyMapName: null,
      dynamicRequires: "reject",
      inlineableCalls: [],
      keepRequireNames: false,
      allowOptionalDependencies: false,
      // biome-ignore lint/style/useNamingConvention: Metro's own option name
      unstable_allowRequireContext: false,
      // biome-ignore lint/style/useNamingConvention: Metro's own option name
      unstable_isESMImportAtSource: null,
    });
    return found.dependencies.map((dependency) => dependency.name);
  } finally {
    vi.unstubAllEnvs();
  }
}

describe("the web link in a release bundle", () => {
  it("is dropped from production's store build, on both phones", () => {
    const env = profileEnv("eas.production.json", "production");
    expect(env).toMatchObject({ EXPO_PUBLIC_SYLO_ENV: "production", EXPO_PUBLIC_SYLO_STORE: "1" });
    for (const platform of ["ios", "android"] as const) {
      expect(gateDependencies(env.EXPO_PUBLIC_SYLO_ENV ?? "", platform), platform).toEqual([]);
    }
  }, 20_000);

  it("is carried by staging's store builds, which is what the fold above drops", () => {
    for (const profile of ["testflight", "play", "review"]) {
      const env = profileEnv("eas.json", profile);
      expect(env, profile).toMatchObject({ EXPO_PUBLIC_SYLO_ENV: "staging", EXPO_PUBLIC_SYLO_STORE: "1" });
    }
    expect(gateDependencies("staging", "ios")).toEqual(["./entry.ts"]);
    expect(gateDependencies("staging", "android")).toEqual(["./entry.ts"]);
  }, 20_000);
});
