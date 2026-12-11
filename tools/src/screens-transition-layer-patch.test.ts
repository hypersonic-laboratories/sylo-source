import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// A native-stack screen on Android slides in and out by a view animation on its ScreensCoordinatorLayout. Drawn straight, each frame put the
// screen's boxShadows at a new subpixel offset, and Skia cached a blurred mask per shadow per offset that it never let go in the foreground
// (Graphics 104 to 610 MiB over three opens of Your Sylo and Settings on a phone, about 146 to 185 with the patch, n=3). The patch draws the screen into a layer while it moves; this holds it.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");
const LAYOUT = "android/src/main/java/com/swmansion/rnscreens/stack/views/ScreensCoordinatorLayout.kt";

describe("the react-native-screens transition layer patch", () => {
  it("is listed with the other patches, for the version the lockfile holds", () => {
    expect(read("pnpm-workspace.yaml")).toContain("react-native-screens@4.26.2: patches/react-native-screens@4.26.2.patch");
    expect(read("pnpm-lock.yaml")).toMatch(/react-native-screens: 4\.26\.2\(patch_hash=/);
  });

  it("turns the layer on when the animation starts and off when it ends or is cut short, in the source the build compiles", () => {
    const source = read(`apps/app/node_modules/react-native-screens/${LAYOUT}`);
    const start = source.slice(source.indexOf("override fun onAnimationStart"), source.indexOf("override fun onAnimationEnd"));
    const end = source.slice(source.indexOf("override fun onAnimationEnd"), source.indexOf("override fun onAnimationRepeat"));
    const cleared = source.slice(source.indexOf("override fun clearAnimation"), source.indexOf("override fun clearFocus"));
    expect(start).toContain("fragment.screen.setTransitioning(true)");
    expect(end).toContain("fragment.screen.setTransitioning(false)");
    expect(cleared).toContain("fragment.screen.setTransitioning(false)");
  });

  it("drops the layer when the screen is detached", () => {
    const source = read(`apps/app/node_modules/react-native-screens/${LAYOUT}`);
    const detached = source.slice(source.indexOf("override fun onDetachedFromWindow"), source.indexOf("override fun clearFocus"));
    expect(detached).toContain("fragment.screen.setTransitioning(false)");
  });

  // Skipping screens that hold a SurfaceView left the chat screen (its header face is one) sliding drawn straight under every sheet,
  // so the ratchet came back: Graphics about 94-113 to 432-449 MiB over eight opens of Your Sylo on a phone, 150-165 without the skip (n=3, n=2).
  it("gives screens with a SurfaceView the layer, skipping only WebViews as upstream does", () => {
    expect(read("patches/react-native-screens@4.26.2.patch")).not.toContain("SurfaceView");
    const screen = read("apps/app/node_modules/react-native-screens/android/src/main/java/com/swmansion/rnscreens/Screen.kt");
    const check = screen.slice(screen.indexOf("private fun hasWebView"), screen.indexOf("override fun setLayerType"));
    expect(check).toContain("child is WebView");
    expect(check).not.toContain("SurfaceView");
  });
});
