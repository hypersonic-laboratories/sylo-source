/**
 * A mounted view's `flexBasis` never changes (owner-clipboard-2, D1). Android's Yoga keeps the flex basis it computed first and ignores a changed one
 * (react/react-native#59741, open: measured on an emulator, a view that gained `flexBasis: "100%"` or `flexBasis: 300` stayed where it was, one that gained
 * `width: "100%"` moved). A layout the text size flips (stacked or beside) therefore swaps `width`, `flexDirection` or `display`, never a basis; a changed basis
 * is for a view that is mounted anew (a `key`). The line the text size decides is the one this holds: a style named for an arrangement a size brings
 * (Stacked, Compact, Tall, Wraps, Narrow) sets no `flexBasis`, and no `flex` number either (a `flex` is a basis of zero).
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../test-support/file-path";

// the app's tests have no Node types: the few calls this makes, typed here (as list-place.guard.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readdirSync(path: string): string[];
  readFileSync(path: string, encoding: "utf8"): string;
  statSync(path: string): { isDirectory(): boolean };
};
const SRC = filePathOf(new URL("../", import.meta.url)).replace(/\/$/, "");
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

function walk(dir: string): string[] {
  return fs.readdirSync(dir).flatMap((name: string) => {
    const path = `${dir}/${name}`;
    if (fs.statSync(path).isDirectory()) return name === "node_modules" ? [] : walk(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const sources = walk(SRC).map((file) => ({ rel: file.slice(SRC.length + 1), text: code(fs.readFileSync(file, "utf8")) }));

/** `name: { ... }` entries of a style sheet, one line each (how the app writes them). */
const entries = (text: string) => [...text.matchAll(/^\s*(\w+):\s*\{([^\n]*)\},?\s*$/gm)].map((match) => ({ name: match[1] ?? "", body: match[2] ?? "" }));
const ARRANGEMENT = /(?:Stacked|Stack|Compact|Tall|Wraps?|Narrow)$/;

describe("a layout the text size flips does not change a flex basis", () => {
  it("has no style named for an arrangement that sets a flexBasis or a flex number", () => {
    const found = sources.flatMap((file) =>
      entries(file.text)
        .filter((entry) => ARRANGEMENT.test(entry.name) && /\bflexBasis\b|\bflex:\s*[1-9]/.test(entry.body))
        .map((entry) => `${file.rel}: ${entry.name}`),
    );
    expect(found).toEqual([]);
  });

  it("has no conditional style that sets a flexBasis", () => {
    // `cond && { flexBasis }`, `cond ? { flexBasis } : …`; the table and the browser takeover size their cells by measured widths (not a size the text brings)
    const allowed = new Set(["fx/StreamingText.tsx", "features/chat/ui/UiTable.tsx", "features/chat/browser/takeover/TakeoverStage.tsx"]);
    const found = sources
      .filter((file) => !allowed.has(file.rel))
      .filter((file) => /(?:&&|\?)\s*\{[^{}]*\bflexBasis\b|\}\s*:\s*\{[^{}]*\bflexBasis\b/.test(file.text))
      .map((file) => file.rel);
    expect(found).toEqual([]);
  });
});
