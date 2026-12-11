import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the calls this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readFileSync(path: URL | string, encoding: "utf8"): string;
  readdirSync(path: URL, opts: { recursive: true }): string[];
};
const SRC = new URL("../", import.meta.url);
const read = (rel: string) => fs.readFileSync(new URL(rel, SRC), "utf8");

describe("what the bar's blur is wired to (nav/under-bar.ts)", () => {
  it("the Android frost's blur method comes from what the pages say is under the bar, not a constant", () => {
    const glass = read("nav/sylonav/NavGlass.android.tsx");
    expect(glass).toMatch(/blurMethod=\{frostBlur\(behind\)\}/);
    expect(glass).toMatch(/const behind = useUnderBar\(useShell\(\(s\) => s\.tab\)\)/);
    expect(glass).not.toMatch(/^\s*blurMethod="/m);
  });

  it("a report counts only while its screen is in front", () => {
    expect(read("nav/under-bar.ts")).toMatch(/useScreenFocused\(\)/);
  });

  it("every page that gives its scroller to the bar's edge gives it its size and layout too (more rows at the end, a rotation: no scroll event)", () => {
    const files = fs.readdirSync(SRC, { recursive: true }).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f) && f !== "nav/useScrollEdge.ts");
    const users = files.filter((f) => /^\s*const edge = useScrollEdge/m.test(read(f)));
    expect(users.length).toBeGreaterThanOrEqual(10);
    for (const f of users) {
      const src = read(f);
      // by hand, or through withEdgeSizes when the scroller also takes the dev scroll's onLayout and onContentSizeChange (a spread would overwrite them)
      expect(src, `${f} wires edge.onContentSizeChange`).toMatch(/edge\.onContentSizeChange|withEdgeSizes\(/);
      expect(src, `${f} wires edge.onLayout`).toMatch(/edge\.onLayout|withEdgeSizes\(/);
    }
  });

  it("Chat says its column ends above the bar, and its open-message sheet reports its own scroll", () => {
    expect(read("app/(app)/chat/index.tsx")).toMatch(/useBarClaim\(false\)/);
    const sheet = read("features/chat/OpenMessagePage.tsx");
    expect(sheet).toMatch(/useBarScroll\(\)/);
    expect(sheet).toMatch(/\{\.\.\.barScroll\}/);
  });

  it("Mepedia's two list layouts each say they have mounted, so a swap between them starts the new list's bar and fade at the top, not at the old list's position", () => {
    const view = read("features/mepedia/tab/TabView.tsx");
    expect(view.match(/onEdgeStart\?\.\(\)/g)?.length, "Column and Wide each call onEdgeStart on mount").toBe(2);
    expect(read("features/mepedia/tab/MepediaTab.tsx")).toMatch(/onEdgeStart=\{edge\.rewind\}/);
  });
});
