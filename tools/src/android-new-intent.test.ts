// A notification tap that brings the killed app's task back to the front reaches MainActivity as a new intent while the app is still loading, and Expo's
// activity wrapper drops a new intent then. The plugin makes MainActivity keep the tap's link in expo-linking's record before the wrapper sees it; JavaScript
// reads that record at its first route (apps/app/src/core/links/held-link.ts). MainActivity is made at prebuild, so this runs the plugin on the shape Expo's
// template gives it.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const APP = fileURLToPath(new URL("../../apps/app/", import.meta.url));
const PLUGIN = "./plugins/with-sylo-android-new-intent.js";
const appJson = JSON.parse(readFileSync(`${APP}app.json`, "utf8")) as { expo: { plugins: unknown[] } };
const plugin = createRequire(`${APP}x.js`)(`${APP}${PLUGIN}`) as { addOverride: (source: string) => string };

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

describe("the plugin that keeps a tap's link when it comes while the app is loading", () => {
  it("is registered in app.json", () => {
    expect(appJson.expo.plugins).toContain(PLUGIN);
  });

  it("records the intent's link in expo-linking's record before Expo's wrapper sees the intent, and adds nothing twice", () => {
    const out = plugin.addOverride(TEMPLATE);
    expect(out).toContain("import android.content.Intent");
    expect(out).toContain("import expo.modules.linking.ExpoLinkingModule");
    const body = out.slice(out.indexOf("override fun onNewIntent(intent: Intent)"), out.indexOf("override fun getMainComponentName"));
    const recorded = body.indexOf("ExpoLinkingModule.initialURL = it");
    expect(recorded).toBeGreaterThan(-1);
    expect(body.indexOf("super.onNewIntent(intent)")).toBeGreaterThan(recorded);
    expect(plugin.addOverride(out)).toBe(out);
  });

  it("stops the build for an activity that already overrides onNewIntent, which would drop a tap during loading again", () => {
    const theirs = TEMPLATE.replace(
      "  /**\n   * Returns the name of the main component",
      "  override fun onNewIntent(intent: Intent) {\n    super.onNewIntent(intent)\n  }\n\n  /**\n   * Returns the name of the main component",
    );
    expect(() => plugin.addOverride(theirs)).toThrow(/already overrides onNewIntent/u);
  });

  it("stops the build when the template has moved", () => {
    expect(() => plugin.addOverride("class MainActivity : ReactActivity()")).toThrow(/template changed/u);
  });
});
