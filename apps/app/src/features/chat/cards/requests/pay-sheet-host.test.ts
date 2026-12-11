import { describe, expect, it } from "vitest";
import { useViewerHosts, viewerHostUp } from "./pay-sheet";

// The pay sheet is a native Modal: it surfaces over whatever is on screen once it is rendered, the live view of the task included. That holds only if
// it is rendered at all, so it is mounted once at the root of the app and never gated by one screen being in front (viewer-build-10 P1: with the live
// view open the confirm never appeared for three minutes, and showed only after the view closed, because the host sat on the chat screen and drew
// nothing while the chat was not the screen in front).
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, enc: "utf8"): string };
const read = (path: string): string => fs.readFileSync(new URL(path, import.meta.url), "utf8");

describe("the pay sheet host", () => {
  it("is mounted once, at the root, and not by the chat screen", () => {
    expect(read("../../../../app/_layout.tsx")).toMatch(/<PaySheetHost\b/);
    expect(read("../../../../app/(app)/chat/index.tsx")).not.toMatch(/<PaySheetHost\b/);
  });

  it("is drawn inside the live view of a task too, where a sheet can stand over it, and the root's stands aside meanwhile", () => {
    expect(read("../../browser/LiveBrowserScreen.tsx")).toMatch(/<PaySheetHost\b[^>]*\binViewer\b/);
    expect(useViewerHosts.getState().up).toBe(0);
    const release = viewerHostUp();
    const second = viewerHostUp();
    expect(useViewerHosts.getState().up).toBe(2);
    release();
    second();
    release();
    expect(useViewerHosts.getState().up).toBe(0);
  });

  it("does not wait for any one screen to be in front", () => {
    const source = read("./PaySheet.tsx");
    expect(source).not.toMatch(/useScreenFocused/);
    expect(source).not.toMatch(/useIsFocused/);
  });
});
