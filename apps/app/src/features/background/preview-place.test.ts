// What a screen reader hears of a task's preview names the place the task runs in: the person's own Chrome by its computer ("Chrome on Mac"), the cloud's
// browser only for Sylo's own (a task in the person's Chrome once was announced as "Dex’s Browser").
import { describe, expect, it } from "vitest";

import { openLastLabel, previewLabel, previewPlace, watchHint } from "./preview-place";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

describe("the place a task's preview names", () => {
  it("is the person's Chrome by its computer, or 'your Chrome' while the computer is not named, and Sylo's own browser only for the cloud's", () => {
    expect(previewPlace("Dex", "host-1", "Mac")).toBe("Chrome on Mac");
    expect(previewPlace("Dex", "host-1", undefined)).toBe("your Chrome");
    expect(previewPlace("Dex", undefined, undefined, "cloud")).toBe("Dex’s Browser");
    // a name the grant carries for a host that is not the cloud's never turns into the cloud's name
    expect(previewPlace("Dex", undefined, "Mac", "cloud")).toBe("Dex’s Browser");
    // a task its run says is in their Chrome is that Chrome while no host is known; one whose place is not known is "the browser", never Sylo's own
    expect(previewPlace("Dex", undefined, undefined, "chrome")).toBe("your Chrome");
    expect(previewPlace("Dex", undefined, undefined)).toBe("the browser");
    expect(previewPlace("Dex", undefined, "Mac")).toBe("the browser");
  });

  it("labels the preview, its last page and its Watch with that place", () => {
    const place = previewPlace("Dex", "host-1", "Mac");
    expect(previewLabel(place, "the-internet.herokuapp.com")).toBe("Chrome on Mac on the-internet.herokuapp.com");
    expect(previewLabel(place, "")).toBe("Chrome on Mac");
    expect(openLastLabel(place, "the-internet.herokuapp.com")).toBe("Open the last page of Chrome on Mac on the-internet.herokuapp.com");
    expect(watchHint(place)).toBe("Opens Chrome on Mac full screen");
    expect(watchHint(previewPlace("Dex", undefined, undefined, "cloud"))).toBe("Opens Dex’s Browser full screen");
  });

  it("is what BrowserPreview draws: no label or hint of it names Sylo's own browser by itself", () => {
    const source = fs.readFileSync(new URL("./BrowserPreview.tsx", import.meta.url), "utf8");
    expect(source).not.toMatch(/\$\{browserName\(name\)\}/);
    expect(source).toContain("previewLabel(");
    expect(source).toContain("openLastLabel(");
    expect(source).toContain("watchHint(");
  });
});
