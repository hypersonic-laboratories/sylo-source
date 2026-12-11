import { describe, expect, it } from "vitest";

// What the Worklets plugin does to a module-level worklet, and the one way that goes wrong.
//
// It rewrites `export const barReading = (m) => { "worklet"; return runsPastBar(...) }` (or a `function` declaration, which it also turns into a const) into
//
//   export const barReading = barReadingFactory({ ..., runsPastBar });
//
// and that call runs where the worklet is DECLARED. Every module binding the worklet references (another worklet, a plain constant, whatever) is captured by value at
// that point, so one declared further down the file is still undefined there: a worklet that calls it throws "undefined is not a function" on the UI thread (the crash that
// 08e2bf391a took to the emulator), and one that reads a constant gets undefined for it, silently (`x > undefined` is false, so a threshold that is gone reads as "never").
//
// A regex over the source cannot see this class (arrow worklets, constants, parameters with types of their own), so this runs the installed plugin, as Metro does, over every
// source file with a worklet, and reads what it made.

// the app's tests have no Node types: the calls this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readFileSync(path: URL | string, encoding: "utf8"): string;
  readdirSync(path: URL, opts: { recursive: true }): string[];
};
const { createRequire } = node.getBuiltinModule("node:module") as { createRequire(from: URL): { resolve(id: string): string; (id: string): unknown } };

/** The part of Babel's AST this reads. */
type Ast = { type: string; [key: string]: unknown };
type Babel = { transformSync(code: string, opts: object): { ast: { program: { body: Ast[] } } } | null };

const SRC = new URL("./", import.meta.url);
// the plugin and the Babel it runs in, found the way the app's own build finds them: the worklets package is the app's dependency, and Babel is its peer
const pluginPath = createRequire(new URL("../package.json", import.meta.url)).resolve("react-native-worklets/plugin");
const babel = createRequire(new URL(`file://${pluginPath}`))("@babel/core") as Babel;

const isNode = (v: unknown): v is Ast => typeof v === "object" && v !== null && typeof (v as Ast).type === "string";
const children = (n: Ast): Ast[] => Object.values(n).flatMap((v) => (Array.isArray(v) ? v.filter(isNode) : isNode(v) ? [v] : []));
const name = (v: unknown): string | undefined => (isNode(v) && v.type === "Identifier" ? (v.name as string) : undefined);

/** The names a pattern (`a`, `{ a, b: c }`, `[a, ...rest]`) declares. */
function declared(pattern: unknown): string[] {
  if (!isNode(pattern)) return [];
  const id = name(pattern);
  if (id !== undefined) return [id];
  return children(pattern).flatMap((c) =>
    c.type === "TSTypeAnnotation" ? [] : declared(c.type === "ObjectProperty" ? c.value : c.type === "RestElement" ? c.argument : c),
  );
}

/** The statement's own declarations: what it makes exist, and from which statement on. A function declaration is hoisted, so it exists from the start. */
function declarations(statement: Ast): { name: string; hoisted: boolean }[] {
  const inner = statement.type.startsWith("Export") && isNode(statement.declaration) ? statement.declaration : statement;
  if (inner.type === "VariableDeclaration") return (inner.declarations as Ast[]).flatMap((d) => declared(d.id).map((n) => ({ name: n, hoisted: false })));
  if (inner.type === "FunctionDeclaration") return [{ name: name(inner.id) ?? "", hoisted: true }];
  if (inner.type === "ClassDeclaration" || inner.type === "TSEnumDeclaration") return [{ name: name(inner.id) ?? "", hoisted: false }];
  return [];
}

const FUNCTION_TYPES = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression", "ObjectMethod", "ClassMethod", "ClassPrivateMethod"]);

/** The worklet factories a statement runs when the module loads (not those inside a function body, which run when that function is called, long after the module has loaded). */
function factoriesRunBy(statement: Ast): Ast[] {
  const found: Ast[] = [];
  const visit = (n: Ast) => {
    if (n.type === "CallExpression" && isNode(n.callee) && n.callee.type === "FunctionExpression" && /Factory$/.test(name(n.callee.id) ?? "")) {
      found.push(n);
      return; // what is inside is the worklet's own body
    }
    if (FUNCTION_TYPES.has(n.type)) return;
    for (const c of children(n)) visit(c);
  };
  visit(statement);
  return found;
}

/** Every module-level worklet in `code` that captures a module binding declared at or below its own statement. */
function lateCaptures(code: string, filename: string): { worklet: string; captures: string }[] {
  const out = babel.transformSync(code, {
    filename,
    babelrc: false,
    configFile: false,
    ast: true,
    code: false,
    parserOpts: { plugins: filename.endsWith("x") ? ["typescript", "jsx"] : ["typescript"] },
    plugins: [[pluginPath, { disableSourceMaps: true }]],
  });
  if (!out) throw new Error(`${filename}: Babel returned nothing`);
  const body = out.ast.program.body;
  const at = new Map<string, number>();
  body.forEach((statement, i) => {
    for (const d of declarations(statement)) at.set(d.name, d.hoisted ? -1 : i);
  });
  const late: { worklet: string; captures: string }[] = [];
  body.forEach((statement, i) => {
    for (const factory of factoriesRunBy(statement)) {
      const captured = (factory.arguments as Ast[])[0];
      if (!captured || captured.type !== "ObjectExpression") continue;
      const worklet = declarations(statement)[0]?.name ?? "(module level)";
      for (const p of captured.properties as Ast[]) {
        const n = name(p.key);
        if (n === undefined || n.startsWith("_worklet")) continue; // the worklet's own init data
        if ((at.get(n) ?? -1) >= i) late.push({ worklet, captures: n });
      }
    }
  });
  return late;
}

/** Every source file of the app that has a worklet in it. */
function workletFiles(): string[] {
  return fs
    .readdirSync(SRC, { recursive: true })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.endsWith(".d.ts") && /["']worklet["']/.test(fs.readFileSync(new URL(f, SRC), "utf8")));
}

describe("a module-level worklet is declared below everything it captures (the Worklets plugin captures at the declaration)", () => {
  it("holds for every worklet in the app (functions, arrows, object members; the worklets and the constants they use)", () => {
    const files = workletFiles();
    expect(files.length, "files with worklets found").toBeGreaterThan(50);
    const failures: string[] = [];
    for (const f of files) {
      try {
        for (const l of lateCaptures(fs.readFileSync(new URL(f, SRC), "utf8"), new URL(f, SRC).pathname))
          failures.push(
            `${f}: worklet ${l.worklet} captures ${l.captures}, which is declared below it (undefined on the UI thread): declare ${l.captures} above ${l.worklet}`,
          );
      } catch (e) {
        failures.push(`${f}: the Worklets plugin could not read it: ${(e as Error).message.slice(0, 160)}`);
      }
    }
    expect(failures).toEqual([]);
  }, 120_000);

  describe("and it sees the ways it goes wrong", () => {
    const check = (code: string) => lateCaptures(code, new URL("fixture.ts", SRC).pathname);

    it("a function worklet that calls one declared below it (08e2bf391a's barReading and runsPastBar)", () => {
      const code = `
        export function barReading(m: { viewport: number; offset: number }): boolean | null {
          "worklet";
          return m.viewport > 0 ? runsPastBar(m.offset, m.viewport) : null;
        }
        export function runsPastBar(offset: number, viewport: number): boolean {
          "worklet";
          return viewport - offset > 1;
        }`;
      expect(check(code)).toEqual([{ worklet: "barReading", captures: "runsPastBar" }]);
    });

    it("an arrow worklet that calls an arrow declared below it", () => {
      const code = `
        export const g = (x: number) => { "worklet"; return h(x); };
        export const h = (x: number) => { "worklet"; return x + 1; };`;
      expect(check(code)).toEqual([{ worklet: "g", captures: "h" }]);
    });

    it("a worklet that reads a plain constant declared below it, which no call would show", () => {
      const code = `
        export function runsPastBar(offset: number, viewport: number, content: number): boolean {
          "worklet";
          return content - offset - viewport > END_SLOP;
        }
        const END_SLOP = 1;`;
      expect(check(code)).toEqual([{ worklet: "runsPastBar", captures: "END_SLOP" }]);
    });

    it("a worklet in an object, and one whose parameter has a function type of its own", () => {
      const code = `
        export const handlers = { onX: (cb: () => void) => { "worklet"; cb(); return later(1); } };
        const later = (x: number) => { "worklet"; return x; };`;
      expect(check(code)).toEqual([{ worklet: "handlers", captures: "later" }]);
    });

    it("and passes the same code in the right order, with an import and a hoisted function", () => {
      const code = `
        import { clamp } from "./clamp";
        const END_SLOP = 1;
        export const h = (x: number) => { "worklet"; return clamp(x) + END_SLOP; };
        export const g = (x: number) => { "worklet"; return h(x) + END_SLOP; };
        function other() { return 1; }
        export function f(x: number) { "worklet"; return g(x); }`;
      expect(check(code)).toEqual([]);
    });
  });
});
