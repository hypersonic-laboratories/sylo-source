import { describe, expect, it } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";

// The circle that takes you to the latest message jumps; it never glides. A glide over a long thread is thousands of points of rows drawn and measured on the way,
// and the end moves under it as they are (a long thread). Both twins.
describe("the jump to latest jumps", () => {
  it("the web twin's press scrolls to the end without animating", () => {
    const src = readFileSync(new URL("./Transcript.web.tsx", import.meta.url), "utf8");
    const press = src.match(/<JumpToLatest[\s\S]*?\n {10}\/>/)?.[0] ?? "";
    expect(press).not.toBe("");
    expect(press).toMatch(/scrollToEnd\(\{ animated: false \}\)/);
    expect(press).not.toMatch(/animated: true/);
  });

  it("the phone's press brings the follower to the end with a cut, and opens its window with one", () => {
    const src = readFileSync(new URL("./Transcript.tsx", import.meta.url), "utf8");
    const jump = src.match(/jumpDown\.current = \(\) => \{([\s\S]*?)\n {4}\};/)?.[1] ?? "";
    expect(jump).not.toBe("");
    expect(jump).toMatch(/follower\.bring\(\{ omega: AWAY_OMEGA, cut: true \}\)/);
    expect(jump).toMatch(/openWindow\(\{ cut: true \}\)/);
    expect(jump).not.toMatch(/animated: true/);
  });

  it("the phone's cut across undrawn rows asks the list for the destination's rows before the follower moves the view", () => {
    const src = readFileSync(new URL("./Transcript.tsx", import.meta.url), "utf8");
    const retarget = src.match(/const retargetNow = \(\) => \{([\s\S]*?)\n {2}\};/)?.[1] ?? "";
    expect(retarget).not.toBe("");
    const route = retarget.indexOf("moveRoute(");
    const window = retarget.indexOf("innerRef.current?.windowAt(t)");
    const follower = retarget.indexOf("follower.retarget(t)");
    expect(route).toBeGreaterThan(-1);
    expect(window).toBeGreaterThan(route);
    expect(follower).toBeGreaterThan(window);
    // the rows asked for are let go of when the window closes or is replaced
    expect(src).toMatch(/if \(w\.windowedTo !== undefined\) innerRef\.current\?\.windowAt\(null\);/);
    expect(src).toMatch(/if \(sendWin\.current\?\.windowedTo !== undefined\) innerRef\.current\?\.windowAt\(null\);/);
  });

  it("the list's patch carries windowAt in every build of the list (the phone's and the web's, scripts and modules) and in its types", () => {
    const patch = readFileSync(new URL("../../../../../patches/@legendapp__list@3.6.0.patch", import.meta.url), "utf8");
    for (const file of ["react-native.js", "react-native.mjs", "react-native.web.js", "react-native.web.mjs"]) {
      const section = patch.split("diff --git ").find((part) => part.startsWith(`a/${file} `)) ?? "";
      expect(section, file).toMatch(/^\+ {4}windowAt: \(offset\) => \{/m);
    }
    expect(patch).toMatch(/^\+ {4}windowAt\(offset: number \| null\): void;/m);
  });
});
