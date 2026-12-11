// The phone's scroll view applies the content offset it was created with once its content is laid out (modules/sylo-scroll, plugins/with-sylo-android-scroll.js). The Kotlin is
// compiled by the Android build and the package is placed in MainApplication at prebuild, so this holds the shape of both: the plugin's one step on the template Expo gives
// MainApplication, and the source of the view. That the first frame is drawn at the end is shown by the emulator runs the change landed with.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const APP = fileURLToPath(new URL("../../apps/app/", import.meta.url));
const PLUGIN = "./plugins/with-sylo-android-scroll.js";
const appJson = JSON.parse(readFileSync(`${APP}app.json`, "utf8")) as { expo: { plugins: unknown[] } };
const plugin = createRequire(`${APP}x.js`)(`${APP}${PLUGIN}`) as { addScroll: (source: string) => string };
const kotlin = (name: string) => readFileSync(`${APP}modules/sylo-scroll/android/src/main/java/expo/modules/sylo/scroll/${name}.kt`, "utf8");

// Expo's bare template (expo-template-bare-minimum, SDK 57): the parts of MainApplication.kt the plugin anchors on.
const TEMPLATE = `package com.helloworld

import android.app.Application
import com.facebook.react.PackageList

class MainApplication : Application(), ReactApplication {

  override val reactHost: ReactHost by lazy {
    ExpoReactHostFactory.getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          // Packages that cannot be autolinked yet can be added manually here, for example:
          // add(MyReactNativePackage())
        }
    )
  }
}
`;

describe("the plugin that puts the phone's own scroll view ahead of React Native's", () => {
  it("is registered in app.json", () => {
    expect(appJson.expo.plugins).toContain(PLUGIN);
  });

  it("puts SyloScrollPackage first in the package list, with its import", () => {
    const out = plugin.addScroll(TEMPLATE);
    // the bridgeless resolver takes the FIRST on-demand package that answers RCTScrollView, and React Native's MainReactPackage is the first of PackageList
    expect(out).toMatch(/PackageList\(this\)\.packages\.apply \{\n\s+add\(0, SyloScrollPackage\(\)\)/);
    expect(out).toContain("import expo.modules.sylo.scroll.SyloScrollPackage\n");
    expect(out.startsWith("package com.helloworld\n")).toBe(true);
  });

  it("changes nothing the second time", () => {
    const once = plugin.addScroll(TEMPLATE);
    expect(plugin.addScroll(once)).toBe(once);
  });

  it("stops the build for a template it does not know, which would leave the offset unapplied without a word", () => {
    expect(() => plugin.addScroll("package x\nclass MainApplication {}\n")).toThrow(/template changed/);
  });
});

describe("the scroll view that applies its opening offset at content layout", () => {
  it("remembers an offset asked for while the content has no size, and keeps it until the content is long enough to hold it", () => {
    const view = kotlin("SyloScrollView");
    expect(view).toContain("class SyloScrollView(context: Context, fpsListener: FpsListener?) : ReactScrollView(context, fpsListener)");
    // asked for before the content has a size: the opening offset; React Native lets go of its own copy at the first layout, which has only the padding in it
    expect(view).toMatch(/override fun scrollTo\(x: Int, y: Int\) \{\s+super\.scrollTo\(x, y\)/);
    expect(view).toMatch(/\} else if \(!contentHasSize\(\) && !isReached\(x, y\)\) \{/);
    // applied in the layout of the content (it grew) and of the view (its room is in the range), through scrollTo, which clamps and tells Fabric; React Native's own re-scrolls in
    // those callbacks (it puts the view back where it is) are not requests for a place
    expect(view).toMatch(/byReactNative \{ super\.onLayoutChange\([^)]*\) \}\s+(\/\/.*\n\s+)?applyWanted\(\)/);
    expect(view).toMatch(/byReactNative \{ super\.onLayout\(changed, l, t, r, b\) \}\s+(\/\/.*\n\s+)?applyWanted\(\)/);
    expect(view).toMatch(/private inline fun byReactNative[\s\S]*isApplying = true/);
    expect(view).toMatch(/if \(!isWanted \|\| !contentHasSize\(\) \|\| height == 0\) return/);
    expect(view).toMatch(/isApplying = true\s+try \{\s+(\/\/.*\n\s+)?scrollTo\(wantedX, wantedY\)/);
    // reached, a finger, or a recycled view ends the wait
    expect(view).toMatch(/if \(isReached\(wantedX, wantedY\)\) isWanted = false/);
    expect(view).toMatch(/ACTION_DOWN\) isWanted = false[\s\S]*ACTION_DOWN\) isWanted = false/);
    expect(view).toMatch(/override fun onChildViewRemoved[\s\S]*isWanted = false/);
    // a frame drawn with content longer than the view ends the wait too: an offset left out of reach (a pixel of rounding, a stale hint) must not carry a later growth to a stale place
    expect(view).toMatch(
      /override fun dispatchDraw\(canvas: Canvas\) \{\s+super\.dispatchDraw\(canvas\)[\s\S]*if \(isWanted && height != 0 && content != null && content\.height > height\) isWanted = false/,
    );
  });

  it("is the view of the manager that answers RCTScrollView, from a package that answers nothing else", () => {
    expect(kotlin("SyloScrollViewManager")).toMatch(/class SyloScrollViewManager : ReactScrollViewManager\(\)/);
    expect(kotlin("SyloScrollViewManager")).toContain("SyloScrollView(context, null)");
    const pkg = kotlin("SyloScrollPackage");
    expect(pkg).toContain("ViewManagerOnDemandReactPackage");
    expect(pkg).toContain('const val NAME = "RCTScrollView"');
    expect(pkg).toContain("if (viewManagerName == NAME) SyloScrollViewManager() else null");
  });

  it("tells JavaScript it is there, and JavaScript reads that, never a literal", () => {
    expect(kotlin("SyloScrollModule")).toContain('Constants("offsetAtContentLayout" to true)');
    const index = readFileSync(`${APP}modules/sylo-scroll/index.ts`, "utf8");
    expect(index).toMatch(/requireOptionalNativeModule<[^>]*>\("SyloScroll"\)\?\.offsetAtContentLayout === true/);
  });
});
