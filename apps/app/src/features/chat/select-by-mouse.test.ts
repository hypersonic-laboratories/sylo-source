// Words in a bubble select with a mouse drag on the web and in the desktop app (./select-by-mouse.ts); a finger's hold and the phones are unchanged.
import { describe, expect, it } from "vitest";

import { dropTouchSelection, holdIsSelection } from "./select-by-mouse";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const read = (path: string) => fs.readFileSync(new URL(path, import.meta.url), "utf8");

describe("a hold on a bubble", () => {
  it("is a selection when a mouse started it on the web, and a menu when a finger did", () => {
    expect(holdIsSelection(true, "mousedown")).toBe(true);
    expect(holdIsSelection(true, "touchstart")).toBe(false);
  });

  it("is never a selection on a phone's own app", () => {
    expect(holdIsSelection(false, "mousedown")).toBe(false);
    expect(holdIsSelection(false, undefined)).toBe(false);
  });
});

describe("a finger's hold on a touch-screen laptop", () => {
  it("drops the browser's own word selection as the menu opens, and a mouse's hold or a phone does nothing", () => {
    let cleared = 0;
    const clear = () => void (cleared += 1);
    dropTouchSelection(true, "touchstart", clear);
    expect(cleared).toBe(1);
    dropTouchSelection(true, "mousedown", clear);
    dropTouchSelection(false, "touchstart", clear);
    expect(cleared).toBe(1);
  });
});

describe("the bubble's words", () => {
  const messages = read("./Messages.tsx");

  it("are selectable for a mouse in your Sylo's replies (FINE_POINTER: never on a phone, where a hold is the menu)", () => {
    const parts = read("./SyloParts.tsx");
    const words = parts.slice(parts.indexOf("function Words("), parts.indexOf("/**\n * Sylo's bubble."));
    expect(words).toMatch(/selectable=\{FINE_POINTER\}/);
    expect(words).not.toMatch(/selectable=\{false\}/);
  });

  it("leave the time between messages out of a drag's selection", () => {
    expect(read("./RowStamp.tsx")).toMatch(/stamp: \{[^}]*userSelect: "none"/);
  });

  it("drop a touch hold's selection before the menu", () => {
    expect(messages).toMatch(/dropTouchSelection\(WEB, startedBy\);/);
  });

  it("start no menu from a held mouse", () => {
    expect(messages).toMatch(/if \(holdIsSelection\(WEB, startedBy\)\) return;/);
  });
});
