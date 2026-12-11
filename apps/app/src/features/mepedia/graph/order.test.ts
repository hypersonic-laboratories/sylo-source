import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the two calls this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readdirSync(path: URL): string[]; readFileSync(path: URL, enc: "utf8"): string };

// Reanimated's babel plugin turns a worklet into `const f = ...; f.__closure = { what it uses }` right where it is declared.
// Anything it uses that is declared further down is still in its temporal dead zone then, and the whole bundle throws
// ("Cannot access 'x' before initialization") on the web. Vitest does not run the plugin, so this reads the source.
const dir = new URL("./", import.meta.url);
const DECL = /^(?:export )?(?:function|const|let) (\w+)/gm;

function misordered(src: string): string[] {
  const decls: { at: number; name: string }[] = [];
  for (const m of src.matchAll(DECL)) decls.push({ at: m.index ?? 0, name: m[1] });
  const bad: string[] = [];
  decls.forEach((d, i) => {
    const end = i + 1 < decls.length ? decls[i + 1].at : src.length;
    // drop the doc comment that belongs to the next declaration
    const body = src.slice(d.at, end).replace(/\n\/\*\*[\s\S]*$|\n\/\/.*$/g, "");
    if (!body.includes('"worklet"')) return;
    for (const later of decls.slice(i + 1)) {
      if (new RegExp(`(?<![\\w.])${later.name}\\b`).test(body.slice(d.name.length + 10))) bad.push(`${d.name} uses ${later.name} before it is declared`);
    }
  });
  return bad;
}

describe("worklet declaration order", () => {
  const files = fs.readdirSync(dir).filter((f: string) => /\.tsx?$/.test(f) && !f.includes(".test.") && !f.endsWith(".d.ts"));
  for (const f of files) {
    it(`${f} declares what its worklets use above them`, () => {
      expect(misordered(fs.readFileSync(new URL(f, dir), "utf8"))).toEqual([]);
    });
  }
  it("catches a worklet that uses something declared below it", () => {
    const src = 'function a() {\n  "worklet";\n  return b();\n}\n\nfunction b() {\n  return 1;\n}\n';
    expect(misordered(src)).toEqual(["a uses b before it is declared"]);
  });
});
