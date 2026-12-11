import { describe, expect, it } from "vitest";

// A worklet that CALLS a plain (non-worklet) module function it captured throws on the UI thread: the Worklets runtime hands the UI runtime a remote
// function for it, and calling a remote function synchronously throws "[Worklets] Tried to synchronously call a Remote Function". The web runs worklets as
// plain JS, and node tests call the maths directly, so neither shows it; only a phone does (fx/typing-math.ts's wrap01 in #2141 would have thrown on every
// reply's typing dots). Passing a plain function to scheduleOnRN / runOnJS is fine (it is not called there), so this flags only a direct call.
// It runs the installed plugin, as Metro does, over every source file with a worklet, the way worklet-capture.guard.test.ts does.

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readFileSync(path: URL | string, encoding: "utf8"): string;
  readdirSync(path: URL, opts: { recursive: true }): string[];
};
const { createRequire } = node.getBuiltinModule("node:module") as { createRequire(from: URL): { resolve(id: string): string; (id: string): unknown } };

type Ast = { type: string; [key: string]: unknown };
type Babel = { transformSync(code: string, opts: object): { ast: { program: { body: Ast[] } } } | null };

const SRC = new URL("./", import.meta.url);
const pluginPath = createRequire(new URL("../package.json", import.meta.url)).resolve("react-native-worklets/plugin");
const babel = createRequire(new URL(`file://${pluginPath}`))("@babel/core") as Babel;

const isNode = (v: unknown): v is Ast => typeof v === "object" && v !== null && typeof (v as Ast).type === "string";
const children = (n: Ast): Ast[] => Object.values(n).flatMap((v) => (Array.isArray(v) ? v.filter(isNode) : isNode(v) ? [v] : []));
const name = (v: unknown): string | undefined => (isNode(v) && v.type === "Identifier" ? (v.name as string) : undefined);
const isFn = (n: unknown) => isNode(n) && (n.type === "ArrowFunctionExpression" || n.type === "FunctionExpression");

/** Module-level functions the plugin left plain (a worklet one became a factory call, so it is not a function here). */
function plainFunctions(body: Ast[]): Set<string> {
  const out = new Set<string>();
  for (const statement of body) {
    const inner = statement.type.startsWith("Export") && isNode(statement.declaration) ? statement.declaration : statement;
    if (inner.type === "FunctionDeclaration") out.add(name(inner.id) ?? "");
    if (inner.type === "VariableDeclaration") for (const d of inner.declarations as Ast[]) if (isFn(d.init)) out.add(name(d.id) ?? "");
  }
  return out;
}

/** Every worklet factory call in the module, at any depth (inline worklets in a component body are factories too). */
function factories(n: Ast, found: Ast[] = []): Ast[] {
  if (n.type === "CallExpression" && isNode(n.callee) && n.callee.type === "FunctionExpression" && /Factory$/.test(name(n.callee.id) ?? "")) found.push(n);
  for (const c of children(n)) factories(c, found);
  return found;
}

/** The names called directly (`f(...)`) anywhere in `n`. */
function callees(n: Ast, out = new Set<string>()): Set<string> {
  if (n.type === "CallExpression") {
    const c = name(n.callee);
    if (c) out.add(c);
  }
  for (const c of children(n)) callees(c, out);
  return out;
}

function plainCalls(code: string, filename: string): { worklet: string; calls: string }[] {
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
  const plain = plainFunctions(out.ast.program.body);
  const found: { worklet: string; calls: string }[] = [];
  for (const f of factories({ type: "Program", body: out.ast.program.body })) {
    const captured = (f.arguments as Ast[])[0];
    if (!captured || captured.type !== "ObjectExpression") continue;
    const called = callees(f.callee as Ast);
    for (const p of captured.properties as Ast[]) {
      const n = name(p.key);
      if (n && plain.has(n) && called.has(n)) found.push({ worklet: name((f.callee as Ast).id) ?? "?", calls: n });
    }
  }
  return found;
}

function workletFiles(): string[] {
  return fs
    .readdirSync(SRC, { recursive: true })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.endsWith(".d.ts") && /["']worklet["']/.test(fs.readFileSync(new URL(f, SRC), "utf8")));
}

describe("a worklet never calls a plain module function (it is a remote function on the UI thread, and calling one throws)", () => {
  it("holds for every worklet in the app", () => {
    const failures: string[] = [];
    for (const f of workletFiles()) {
      for (const c of plainCalls(fs.readFileSync(new URL(f, SRC), "utf8"), new URL(f, SRC).pathname)) {
        failures.push(`${f}: ${c.worklet} calls ${c.calls}, which is not a worklet: add "worklet" to ${c.calls}`);
      }
    }
    expect(failures).toEqual([]);
  }, 120_000);

  it("sees the case (#2141's wrap01) and lets a plain function handed to scheduleOnRN pass", () => {
    const check = (code: string) => plainCalls(code, new URL("fixture.ts", SRC).pathname);
    expect(
      check(`
        const wrap01 = (x: number) => x % 1;
        export function typingDot(t: number) { "worklet"; return wrap01(t); }`),
    ).toEqual([{ worklet: "typingDot_fixtureTs1Factory", calls: "wrap01" }]);
    expect(
      check(`
        function wrap01(x: number) { "worklet"; return x % 1; }
        function onDone() {}
        export function typingDot(t: number) { "worklet"; scheduleOnRN(onDone); return wrap01(t); }`),
    ).toEqual([]);
  });
});
