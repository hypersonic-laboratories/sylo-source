import { describe, expect, it } from "vitest";

import { escapeClosesPanel } from "./escape-closes";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

describe("Escape and the chats panel", () => {
  const panel = { name: "the chats panel" };
  const menu = { name: "a side chat's menu" };

  it("closes the panel when it is the only modal up (it is a modal itself)", () => {
    expect(escapeClosesPanel([panel], panel)).toBe(true);
    expect(escapeClosesPanel([], panel)).toBe(true);
  });

  it("leaves Escape to a modal over the panel, which closes itself first", () => {
    expect(escapeClosesPanel([panel, menu], panel)).toBe(false);
    expect(escapeClosesPanel([menu], panel)).toBe(false);
  });

  it("is what the panel asks, with its own dialog excluded (the check that never closed it counted the panel too)", () => {
    const drawer = fs.readFileSync(new URL("./SideDrawer.web.tsx", import.meta.url), "utf8");
    expect(drawer).toMatch(/escapeClosesPanel\(document\.querySelectorAll\(MODAL\), document\.querySelector\(panelDialog\(\)\)\)/);
    expect(drawer).not.toMatch(/if \(document\.querySelector\(MODAL\)\) return;\n\s*close\(\);/);
  });
});
