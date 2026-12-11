import { describe, expect, it } from "vitest";

import { seenShift } from "./dialog-room";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

describe("a dialog with a browser's keyboard up", () => {
  const page = { pageHeight: 800, scale: 1 };

  it("stays where it is with no keyboard, or one that covers too little to be a keyboard", () => {
    expect(seenShift({ ...page, height: 800, offsetTop: 0 })).toBe(0);
    expect(seenShift({ ...page, height: 720, offsetTop: 0 })).toBe(0);
  });

  it("moves up to the centre of the part above the keyboard (Chrome on Android leaves the page its full height)", () => {
    // a 340 px keyboard: 460 px seen, centred at 230, the page's centre is 400
    expect(seenShift({ ...page, height: 460, offsetTop: 0 })).toBe(-170);
  });

  it("follows the browser panning to the field: the seen part starts lower on the page", () => {
    expect(seenShift({ ...page, height: 460, offsetTop: 100 })).toBe(-70);
  });

  it("ignores a pinch-zoom", () => {
    expect(seenShift({ pageHeight: 800, height: 400, offsetTop: 0, scale: 2 })).toBe(0);
  });

  it("is the shared Dialog's lift on the web, so Rename and every dialog built on it keep Cancel and Save above the keyboard", () => {
    const menu = fs.readFileSync(new URL("./ThreadMenu.tsx", import.meta.url), "utf8");
    expect(menu).toContain("const seenShift = useSeenShift();");
    expect(menu).toMatch(/styles\.raise, WEB \? \{ transform: \[\{ translateY: seenShift \}\] \} : lift\]/);
  });
});
