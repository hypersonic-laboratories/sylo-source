import { describe, expect, it } from "vitest";

import { tabPress } from "./tab-press";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

describe("tabPress", () => {
  it("leaves a route laid over the tabs whichever app is pressed, the one in front included (the bar was dead under a task's panel)", () => {
    expect(tabPress(null, "feed", "things")).toBe("leave");
    expect(tabPress(null, "things", "things")).toBe("leave");
    expect(tabPress(null, "chat", null)).toBe("leave");
  });

  it("switches to another tab and retaps the one in front, as before", () => {
    expect(tabPress("things", "feed", "things")).toBe("switch");
    expect(tabPress("chat", "chat", "chat")).toBe("retap");
  });
});

describe("the bar's press", () => {
  it("asks tabPress, so a route over the tabs is left instead of switching the tabs under it", () => {
    const src = fs.readFileSync(new URL("./sylonav/useBar.ts", import.meta.url), "utf8");
    expect(src).toContain("tabPress(currentUrlTab(), id, front)");
    expect(src).toMatch(/press === "leave"[\s\S]*router\.dismissTo/);
  });
});
