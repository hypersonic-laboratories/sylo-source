/**
 * The React Compiler, run for a unit test: what it did with each component of a source file.
 *
 * The compiler leaves a component as written (every closure and style made again on each draw) when it cannot compile it: a disabled React hooks
 * lint rule, a ref read in render, an operator it cannot lower. Nothing in the app says so, so a test runs the plugin the build runs
 * (`babel-plugin-react-compiler`, reached through expo's `babel-preset-expo`, which is where the app gets it) and reads its logger.
 */
// the app's tests have no Node types: the few calls this makes, typed here
type Req = { (id: string): unknown; resolve(id: string): string };
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const { createRequire } = node.getBuiltinModule("node:module") as { createRequire(from: string | URL): Req };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };

/** One thing the compiler said about a function: compiled it (`CompileSuccess`, with its name), or could not (`CompileError`, with why). */
export type CompilerEvent = { kind: string; fn?: string; reason?: string; line?: number };

type LogEvent = {
  kind: string;
  fnName?: string | null;
  fnLoc?: { start: { line: number } };
  detail?: { reason?: string; loc?: { start: { line: number } } };
  reason?: string;
};

function load() {
  const fromApp = createRequire(import.meta.url);
  const fromExpo = createRequire(fromApp.resolve("expo/package.json"));
  const fromPreset = createRequire(fromExpo.resolve("babel-preset-expo/package.json"));
  return {
    babel: fromPreset("@babel/core") as { transformSync(code: string, options: object): { code?: string | null } | null },
    typescript: fromPreset.resolve("@babel/preset-typescript"),
    compiler: fromPreset("babel-plugin-react-compiler"),
    // the build turns the translation macros into plain calls before the compiler reads a file, which cannot lower a tagged template with a value in it
    macro: fromApp("@lingui/babel-plugin-lingui-macro"),
  };
}

function run(file: URL | string): { events: CompilerEvent[]; code: string } {
  const path = typeof file === "string" ? file : decodeURIComponent(file.pathname);
  const { babel, typescript, compiler, macro } = load();
  const events: CompilerEvent[] = [];
  const out = babel.transformSync(fs.readFileSync(path, "utf8"), {
    filename: path,
    babelrc: false,
    configFile: false,
    presets: [[typescript, { isTSX: true, allExtensions: true }]],
    plugins: [
      [
        macro,
        {
          linguiConfig: {
            macro: { corePackage: ["@lingui/macro", "@lingui/core/macro"], jsxPackage: ["@lingui/macro", "@lingui/react/macro"] },
            runtimeConfigModule: { i18n: ["@/i18n", "i18n"], useLingui: ["@lingui/react", "useLingui"], Trans: ["@lingui/react", "Trans"] },
          },
        },
      ],
      [
        compiler,
        {
          logger: {
            logEvent: (_file: unknown, e: LogEvent) => {
              if (e.kind !== "CompileSuccess" && e.kind !== "CompileError" && e.kind !== "CompileSkip") {
                return;
              }
              events.push({
                kind: e.kind,
                fn: e.fnName ?? undefined,
                reason: e.detail?.reason ?? e.reason,
                line: e.detail?.loc?.start.line ?? e.fnLoc?.start.line,
              });
            },
          },
        },
      ],
    ],
  });
  return { events, code: out?.code ?? "" };
}

/** Runs the compiler over the source file at `file` (a URL, or a path) and returns what it logged for each function. */
export function compilerEvents(file: URL | string): CompilerEvent[] {
  return run(file).events;
}

/** The file as the build writes it after the compiler: what a component does with its inputs, in the code that runs. */
export function compiledCode(file: URL | string): string {
  return run(file).code;
}

/** The names of the functions the compiler compiled in `file`. */
export function compiledIn(file: URL | string): string[] {
  return compilerEvents(file).flatMap((e) => (e.kind === "CompileSuccess" && e.fn ? [e.fn] : []));
}
