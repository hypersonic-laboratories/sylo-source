// A text-size change on Android keeps MainActivity and the screen the person is on. Handling `fontScale` in `android:configChanges` alone leaves JavaScript at
// the old font scale (React Native's DeviceInfo module learns it only on resume, which a kept activity never gets), so the plugin handles the change and tells
// that module. The manifest and MainActivity are made at prebuild, so this runs the plugin's two steps on the shapes Expo's template gives them; the screens'
// own layout at the new size is apps/app/metro/android-text.js (tools/src/android-text.test.ts).

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const APP = fileURLToPath(new URL("../../apps/app/", import.meta.url));
const PLUGIN = "./plugins/with-sylo-android-text-size.js";
const appJson = JSON.parse(readFileSync(`${APP}app.json`, "utf8")) as { expo: { plugins: unknown[] } };
const plugin = createRequire(`${APP}x.js`)(`${APP}${PLUGIN}`) as {
  HANDLED: string[];
  addConfigChanges: (manifest: unknown) => unknown;
  addOverride: (source: string) => string;
};

// Expo's bare template (expo-template-bare-minimum, SDK 57): the parts of MainActivity.kt the plugin anchors on.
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

const manifest = (changes: string) =>
  JSON.parse(
    `{"manifest":{"application":[{"activity":[{"$":{"android:name":".MainActivity","android:configChanges":${JSON.stringify(changes)}},"intent-filter":[{"action":[{"$":{"android:name":"android.intent.action.MAIN"}}],"category":[{"$":{"android:name":"android.intent.category.LAUNCHER"}}]}]}]}]}}`,
  ) as unknown;

const configChangesOf = (result: unknown): string => {
  return JSON.stringify(result).split('"android:configChanges":"')[1]?.split('"')[0] ?? "";
};

describe("the plugin that keeps MainActivity on a text-size change", () => {
  it("is registered in app.json", () => {
    expect(appJson.expo.plugins).toContain(PLUGIN);
  });

  it("adds fontScale to what the activity handles, keeps the template's own, and adds nothing twice", () => {
    const once = plugin.addConfigChanges(manifest("keyboard|orientation|uiMode"));
    const changes = configChangesOf(once);
    expect(changes.split("|")).toEqual(["keyboard", "orientation", "uiMode", ...plugin.HANDLED]);
    expect(plugin.HANDLED).toContain("fontScale");
    expect(configChangesOf(plugin.addConfigChanges(once))).toBe(changes);
  });

  it("tells JavaScript the new font scale from MainActivity.onConfigurationChanged, after React Native's own handling", () => {
    const out = plugin.addOverride(TEMPLATE);
    expect(out).toContain("import android.content.res.Configuration");
    expect(out).toContain("import com.facebook.react.bridge.LifecycleEventListener");
    const body = out.slice(out.indexOf("override fun onConfigurationChanged"), out.indexOf("override fun getMainComponentName"));
    // super first (it relays the native views out and refreshes the display metrics), then the DeviceInfo module's resume hook
    expect(body.indexOf("super.onConfigurationChanged(newConfig)")).toBeGreaterThan(-1);
    // biome-ignore lint/security/noSecrets: Kotlin source, which only looks random to the check.
    expect(body.indexOf('getNativeModule("DeviceInfo")')).toBeGreaterThan(body.indexOf("super.onConfigurationChanged(newConfig)"));
    expect(body).toContain("as? LifecycleEventListener");
    expect(plugin.addOverride(out)).toBe(out);
  });

  it("stops the build for an activity that already overrides onConfigurationChanged, which would silently keep JavaScript at the old font scale", () => {
    const theirs = TEMPLATE.replace(
      "  /**\n   * Returns the name of the main component",
      "  override fun onConfigurationChanged(newConfig: Configuration) {\n    super.onConfigurationChanged(newConfig)\n  }\n\n  /**\n   * Returns the name of the main component",
    );
    expect(() => plugin.addOverride(theirs)).toThrow(/already overrides onConfigurationChanged/u);
  });

  it("stops the build when the template has moved, rather than shipping an activity that recreates", () => {
    expect(() => plugin.addOverride("class MainActivity : ReactActivity()")).toThrow(/template changed/u);
  });
});
