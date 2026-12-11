// A panel that is drawn before the stack has put it in front is `display: none`, which takes no focus. Focus goes in once the panel is on show, so a viewer
// beside the page (the photos, a file) takes its arrow keys from the first press and not after a click.
import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

describe("the side panel takes focus as it comes on show", () => {
  it("moves the keyboard in when it is shown, not on mount alone", () => {
    const panel = fs.readFileSync(new URL("./SidePanel.web.tsx", import.meta.url), "utf8");
    expect(panel).toMatch(/if \(takeFocus && shown\) frame\.current\?\.focus\(/);
    expect(panel).toMatch(/\[takeFocus, shown\]/);
  });
});
