// PageUp, PageDown and the D-pad's up and down from a hardware keyboard scroll the transcript on Android. A key reaches only the view that has the focus, which a message list
// never has, so MainActivity offers the keys that no view took to the sylo-scroll-keys module (plugins/with-sylo-scroll-keys.js). MainActivity is made at prebuild, so this runs
// the plugin on the shape Expo's template gives it, and holds the rules the native side keeps (its JVM test, ScrollKeyPolicyTest, holds the same ones in Kotlin).

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const APP = `${ROOT}apps/app/`;
const MODULE = `${APP}modules/sylo-scroll-keys/`;
const NATIVE = `${MODULE}android/src/main/java/expo/modules/sylo/scrollkeys/`;
const PLUGIN = "./plugins/with-sylo-scroll-keys.js";
const appJson = JSON.parse(readFileSync(`${APP}app.json`, "utf8")) as { expo: { plugins: unknown[] } };
const plugin = createRequire(`${APP}x.js`)(`${APP}${PLUGIN}`) as { addOverride: (source: string) => string };

const TEMPLATE = `package com.helloworld

import android.os.Build
import android.os.Bundle

import com.facebook.react.ReactActivity

class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
  }

  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "main"
}
`;

describe("the plugin that gives the scroll keys to the transcript", () => {
  it("is registered in app.json, and the module's native sources reach an EAS build", () => {
    expect(appJson.expo.plugins).toContain(PLUGIN);
    expect(readFileSync(`${ROOT}.easignore`, "utf8")).toContain("!/apps/app/modules/sylo-scroll-keys/android/");
    expect(JSON.parse(readFileSync(`${MODULE}expo-module.config.json`, "utf8"))).toEqual({
      platforms: ["android"],
      android: { modules: ["expo.modules.sylo.scrollkeys.SyloScrollKeysModule"] },
    });
  });

  it("offers a key to the scroll keys, before the views only for a focus inside the thread and after them for everything else, and leaves every other key to the activity as before", () => {
    const out = plugin.addOverride(TEMPLATE);
    expect(out).toContain("import android.view.KeyEvent");
    expect(out).toContain("import expo.modules.sylo.scrollkeys.ScrollKeys");
    const before = out.slice(out.indexOf("override fun dispatchKeyEvent(event: KeyEvent)"), out.indexOf("override fun onKeyDown"));
    const offeredFirst = before.indexOf("if (ScrollKeys.onKey(window, event, true)) return true");
    expect(offeredFirst).toBeGreaterThan(-1);
    expect(before.indexOf("return super.dispatchKeyEvent(event)")).toBeGreaterThan(offeredFirst);
    const after = out.slice(out.indexOf("override fun onKeyDown(keyCode: Int, event: KeyEvent?)"), out.indexOf("override fun getMainComponentName"));
    const offered = after.indexOf("if (ScrollKeys.onKey(window, event, false)) return true");
    expect(offered).toBeGreaterThan(-1);
    expect(after.indexOf("return super.onKeyDown(keyCode, event)")).toBeGreaterThan(offered);
    expect(plugin.addOverride(out)).toBe(out);
  });

  it("refuses a MainActivity that already overrides onKeyDown, or whose template moved, rather than write a second one", () => {
    expect(() =>
      plugin.addOverride(
        TEMPLATE.replace("  override fun onCreate", "  override fun onKeyDown(k: Int, e: KeyEvent?): Boolean = false\n  override fun onCreate"),
      ),
    ).toThrow(/already overrides onKeyDown or dispatchKeyEvent/);
    expect(() => plugin.addOverride("class MainActivity : ReactActivity()")).toThrow(/template changed/);
    // the imports go after the template's Bundle import: without it the file would not compile, so prebuild must say so
    expect(() => plugin.addOverride(TEMPLATE.replace("import android.os.Bundle\n", ""))).toThrow(/import android\.os\.Bundle/);
  });
});

describe("where the keys are wired", () => {
  it("the transcript's scroll view names itself for the scroll keys, for as long as its screen is in front", () => {
    const transcript = readFileSync(`${APP}src/features/chat/Transcript.tsx`, "utf8");
    expect(transcript).toContain('import { useScrollKeys } from "@/ui/scroll-keys/useScrollKeys"');
    expect(transcript).toContain("useScrollKeys(useScreenFocused())");
    expect(transcript).toMatch(/scrollKeys\(node\);/);
  });
});

describe("what the native side keeps", () => {
  const policy = readFileSync(`${NATIVE}ScrollKeyPolicy.kt`, "utf8");
  const keys = readFileSync(`${NATIVE}ScrollKeys.kt`, "utf8");

  it("takes the four keys of a keyboard unless a text field has the focus, a shortcut is held or the list is off screen; a remote's d-pad keeps the arrows", () => {
    expect(policy).toMatch(/!isScrollKey\(keyCode\) \|\| ctrl \|\| alt \|\| meta \|\| editorFocused \|\| !onScreen/);
    expect(policy).toMatch(/return fromKeyboard \|\| !isArrow\(keyCode\)/);
    for (const key of ["KEYCODE_PAGE_UP", "KEYCODE_PAGE_DOWN", "KEYCODE_DPAD_UP", "KEYCODE_DPAD_DOWN"]) {
      expect(policy).toContain(key);
    }
    // no other key is claimed: Home, End, Space, Tab and the horizontal arrows stay the system's
    for (const key of ["KEYCODE_MOVE_HOME", "KEYCODE_MOVE_END", "KEYCODE_SPACE", "KEYCODE_TAB", "KEYCODE_DPAD_LEFT", "KEYCODE_DPAD_RIGHT"]) {
      expect(policy).not.toContain(key);
    }
  });

  it("reads a text field anywhere in the window as a field (the composer, a card's), and scrolls without moving the focus", () => {
    expect(keys).toMatch(/focused\?\.onCheckIsTextEditor\(\) == true/);
    expect(keys).toMatch(/event\.isFromSource\(InputDevice\.SOURCE_KEYBOARD\)/);
    expect(keys).not.toMatch(/requestFocus|setFocus|clearFocus/);
    expect(keys).toMatch(/list\.scrollTo\(list\.scrollX, to\)/);
    // before the views only while the focus is inside the thread, so Android's own scroll view does not walk the focus over the messages
    expect(keys).toMatch(/if \(beforeViews && !focusInside\) return false/);
  });

  it("keeps the lists in order and takes the first one the window holds, so a detail's list wins over the thread under it and a window without any is left alone", () => {
    expect(keys).toMatch(/var targets: List<Int>/);
    expect(keys).toMatch(/for \(tag in targets\)/);
    expect(keys).toMatch(/val list = listIn\(window\) \?: return false/);
  });

  it("lets an arrow that cannot move the list go on to focus navigation when the focus is on a control outside it", () => {
    expect(policy).toMatch(
      /fun fallsThrough\(keyCode: Int, canMove: Boolean, focusOutsideList: Boolean\): Boolean = isArrow\(keyCode\) && !canMove && focusOutsideList/,
    );
    expect(keys).toMatch(/return !ScrollKeyPolicy\.fallsThrough\(keyCode, canMove, focused != null && !focusInside\)/);
  });

  it("offers the keys in a Modal's window too (a task detail on a phone), around the dialog's own dispatch", () => {
    const dialog = readFileSync(`${NATIVE}DialogKeys.kt`, "utf8");
    const module = readFileSync(`${NATIVE}SyloScrollKeysModule.kt`, "utf8");
    // before the views for a focus inside the list, the dialog's own dispatch, then after it for every key nothing took
    const order = [
      dialog.indexOf("if (ScrollKeys.onKey(window, event, true)) return true"),
      dialog.indexOf("if (inner.dispatchKeyEvent(event)) return true"),
      dialog.indexOf("return ScrollKeys.onKey(window, event, false)"),
    ];
    expect(order.every((at) => at > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(dialog).toMatch(/window\.callback = DialogKeys\(window, callback\)/);
    expect(module).toMatch(/onExtraWindowCreate\(window: Window\) \{\s*DialogKeys\.install\(window\)/);
    expect(module).toMatch(/addExtraWindowEventListener\(windows\)/);
    expect(readFileSync(`${MODULE}android/build.gradle`, "utf8")).toContain('implementation "com.facebook.react:react-android"');
  });

  it("is tested on the JVM", () => {
    expect(existsSync(`${MODULE}android/src/test/java/expo/modules/sylo/scrollkeys/ScrollKeyPolicyTest.kt`)).toBe(true);
  });
});
