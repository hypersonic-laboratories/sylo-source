// Runs some of the app's source files as a phone's release bundle runs them, to count the modules a step of the app evaluates. Each file goes through Expo's
// Babel preset and then Metro's own import, inline-require and platform plugins (metro.config.js turns inline requires on), so an import runs where it is
// first used, as on a phone. The files `follow` names run that way; every other module is answered by `stub` and counted when first required.
//
//   const run = runAsBundled("lazy/screen.ts", { platform: "ios", follow: (file) => file.startsWith("lazy/"), stub: () => ({}) });
//   run.exports.lateScreen("(app)/feed/index");   run.evaluated   // ["lazy/screen.ts", ...] in the order they ran
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";

const app = join(import.meta.dirname, "..");
const src = join(app, "src");
const appRequire = createRequire(join(app, "package.json"));
const expoRequire = createRequire(appRequire.resolve("expo/package.json"));
const workerRequire = createRequire(createRequire(expoRequire.resolve("@expo/metro-config/package.json")).resolve("metro-transform-worker"));

type Plugin = unknown;
interface Ast {
  readonly program: unknown;
}
interface Babel {
  transformSync(code: string, options: object): { ast?: Ast | null } | null;
  transformFromAstSync(ast: Ast, code: string, options: object): { code?: string | null; ast?: Ast | null } | null;
}
const babel = appRequire("@babel/core") as Babel;
const metroPlugins = workerRequire("metro-transform-plugins") as Record<string, Plugin>;
const generateImportNames = (workerRequire("metro/private/ModuleGraph/worker/generateImportNames") as { default: (ast: Ast) => ImportNames }).default;
const expoPreset = expoRequire.resolve("babel-preset-expo");

interface ImportNames {
  importDefault: string;
  importAll: string;
}

export type Platform = "ios" | "android" | "web";

/** The file's code as Metro emits it for a release build on `platform`, and the names it gives the import helpers. */
export function bundledCode(file: string, platform: Platform): { code: string; names: ImportNames } {
  const { ast, names } = bundledAst(file, platform);
  return { code: babel.transformFromAstSync(ast, "", { filename: file, babelrc: false, configFile: false, code: true })?.code ?? "", names };
}

interface Collected {
  dependencies: readonly { name: string; data: { asyncType: string | null } }[];
}
const collectDependencies = (workerRequire("metro/private/ModuleGraph/worker/collectDependencies") as { default: (ast: Ast, options: object) => Collected })
  .default;
/** Where Expo's bundle sends an `import()` (metro-config's asyncRequireModulePath); a file that asks for a chunk depends on it. */
const ASYNC_REQUIRE = "expo/internal/async-require-module";

/** The modules a file depends on, as Metro collects them for the bundle: `async` for one asked for with `import()` (a chunk of its own on the web). */
export function bundledDependencies(file: string, platform: Platform): { name: string; async: boolean }[] {
  const { ast, names } = bundledAst(file, platform);
  const { dependencies } = collectDependencies(ast, {
    asyncRequireModulePath: ASYNC_REQUIRE,
    dependencyMapName: null,
    dynamicRequires: "reject",
    inlineableCalls: [names.importDefault, names.importAll],
    keepRequireNames: false,
    allowOptionalDependencies: true,
    // biome-ignore lint/style/useNamingConvention: Metro's option.
    unstable_allowRequireContext: true,
  });
  return dependencies.filter((dep) => dep.name !== ASYNC_REQUIRE).map((dep) => ({ name: dep.name, async: dep.data.asyncType !== null }));
}

/** A file of src by Metro's resolution, for a dependency `bundledDependencies` names. */
export function resolveDependency(specifier: string, from: string, platform: Platform): string | undefined {
  return resolveInSrc(specifier, from, platform);
}

function bundledAst(file: string, platform: Platform): { ast: Ast; names: ImportNames } {
  const first = babel.transformSync(readFileSync(file, "utf8"), {
    filename: file,
    babelrc: false,
    configFile: false,
    cwd: app,
    root: app,
    ast: true,
    code: false,
    sourceType: "unambiguous",
    presets: [expoPreset],
    // biome-ignore lint/style/useNamingConvention: Babel's caller option, as Metro passes it.
    caller: { name: "metro", bundler: "metro", platform, isDev: false, engine: platform === "web" ? undefined : "hermes", supportsStaticESM: true },
  });
  if (!first?.ast) {
    throw new Error(`metro-modules: Babel gave no tree for ${file}`);
  }
  const names = generateImportNames(first.ast);
  const out = babel.transformFromAstSync(first.ast, "", {
    filename: file,
    babelrc: false,
    configFile: false,
    ast: true,
    code: false,
    plugins: [
      [metroPlugins.importExportPlugin, { importAll: names.importAll, importDefault: names.importDefault, resolve: false }],
      [metroPlugins.inlineRequiresPlugin, { inlineableCalls: [names.importDefault, names.importAll] }],
      [metroPlugins.inlinePlugin, { dev: false, inlinePlatform: true, isWrapped: false, platform }],
    ],
  });
  if (!out?.ast) {
    throw new Error(`metro-modules: Metro's plugins gave no tree for ${file}`);
  }
  return { ast: out.ast, names };
}

const EXTENSIONS = (platform: Platform) => [
  `.${platform}.ts`,
  `.${platform}.tsx`,
  ...(platform === "web" ? [] : [".native.ts", ".native.tsx"]),
  ".ts",
  ".tsx",
  ".js",
  "/index.ts",
  "/index.tsx",
];

/** A specifier as a file of src, by Metro's resolution of the app's own paths ("@/" is src); undefined for a package. */
function resolveInSrc(specifier: string, from: string, platform: Platform): string | undefined {
  let base: string;
  if (specifier.startsWith("@/")) {
    base = join(src, specifier.slice(2));
  } else if (specifier.startsWith(".")) {
    base = resolve(dirname(from), specifier);
  } else {
    return undefined;
  }
  for (const candidate of [base, ...EXTENSIONS(platform).map((ext) => base + ext)]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return undefined;
}

/** `exports` marked as an ES module's, as Babel marks a module it compiles: a default import reads its `default`. */
export function esm<T extends object>(exports: T): T {
  return Object.defineProperty(exports, "__esModule", { value: true });
}

export interface Run {
  readonly exports: Record<string, unknown>;
  /** Every module evaluated so far, in order: a file of src as its path under src (with its extension for a followed file, without for a stub), a package by name. */
  readonly evaluated: string[];
}

export interface RunOptions {
  platform: Platform;
  /** Whether a file of src (its path under src) is run through the transform; everything else is a stub. */
  follow: (file: string) => boolean;
  /** The exports of a module that is not followed, by its name in `evaluated`. */
  stub: (name: string) => unknown;
}

/** Runs `entry` (a path under src) as the bundle would and returns its exports and the record of what ran. */
export function runAsBundled(entry: string, options: RunOptions): Run {
  const evaluated: string[] = [];
  const cache = new Map<string, { exports: Record<string, unknown> }>();
  const load = (key: string, run: (module: { exports: Record<string, unknown> }) => void) => {
    const kept = cache.get(key);
    if (kept) {
      return kept.exports;
    }
    const module = { exports: {} as Record<string, unknown> };
    cache.set(key, module);
    evaluated.push(key);
    run(module);
    return module.exports;
  };
  const runFile = (file: string): Record<string, unknown> =>
    load(relative(src, file), (module) => {
      const { code, names } = bundledCode(file, options.platform);
      const requireFrom = (specifier: string): unknown => {
        const found = resolveInSrc(specifier, file, options.platform);
        if (found !== undefined && options.follow(relative(src, found))) {
          return runFile(found);
        }
        const name =
          found === undefined
            ? specifier
            : relative(src, found)
                .replace(/\.(web|native|ios|android)?\.?[jt]sx?$/, "")
                .replace(/\.$/, "");
        return load(name, (stubbed) => {
          stubbed.exports = options.stub(name) as Record<string, unknown>;
        });
      };
      const importDefault = (specifier: string) => {
        // biome-ignore lint/style/useNamingConvention: Babel's mark of a compiled ES module.
        const exports = requireFrom(specifier) as { __esModule?: boolean; default?: unknown } | undefined;
        return exports?.__esModule ? exports.default : exports;
      };
      const importAll = (specifier: string) => {
        const exports = requireFrom(specifier) as Record<string, unknown> | undefined;
        return exports?.__esModule ? exports : { ...exports, default: exports };
      };
      const body = new Function("require", names.importDefault, names.importAll, "module", "exports", code);
      body(requireFrom, importDefault, importAll, module, module.exports);
    });
  const exports = runFile(join(src, entry));
  return { exports, evaluated };
}
