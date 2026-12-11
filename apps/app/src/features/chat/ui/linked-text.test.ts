import { describe, expect, it } from "vitest";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, enc: "utf8"): string };
// the code, not the comments that explain it
const read = (name: string) =>
  fs
    .readFileSync(new URL(name, import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

describe("one way to open a link, on every surface that shows words", () => {
  it("a link in a block's words opens as one in a reply does: no ask of its own, the shared open path", () => {
    const words = read("./LinkedText.tsx");
    expect(words).not.toMatch(/createContext|useContext|AskLink|\bask\b/);
    expect(words).not.toMatch(/open:/);
    expect(words).toMatch(/renderSpans\(spans, \{ variant: [^}]*colors \}\)/);
  });

  it("the block keeps its ask for the Link component and a button, whose words are a label written apart from the address", () => {
    const block = read("./UiBlock.tsx");
    expect(block).not.toMatch(/AskLinkProvider/);
    expect(block).toMatch(/<ConfirmLink url=\{asking\}/);
    expect(block).toMatch(/ask=\{ask\}/);
  });
});
