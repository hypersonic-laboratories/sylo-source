// The window behind the first frame (shown while React Native paints after the activity is recreated, by a language change or the system closing the app
// behind it) is the page's colour in light and in dark, not one white for both. The manifest and the colours are made at prebuild, so this reads the plugin
// and what it writes. A text-size change no longer recreates the activity: tools/src/android-text-size.test.ts.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const APP = fileURLToPath(new URL("../../apps/app/", import.meta.url));
const PLUGIN = "./plugins/with-sylo-android-window-background.js";
const appJson = JSON.parse(readFileSync(`${APP}app.json`, "utf8")) as { expo: { plugins: unknown[]; android: { backgroundColor?: string } } };
const plugin = createRequire(`${APP}x.js`)(`${APP}${PLUGIN}`) as { NIGHT_BACKGROUND: string };

describe("the plugin that writes the dark window colour", () => {
  it("is registered in app.json", () => {
    expect(appJson.expo.plugins).toContain(PLUGIN);
  });
});

describe("the window behind the first frame is the page's colour", () => {
  it("is the canvas in light (Expo's android.backgroundColor) and in dark (the plugin's night colour)", () => {
    // the first two `canvas:` of the tokens are the light and the dark scheme's (read as text: the app's sources are not part of this project's build)
    const canvases = [...readFileSync(`${APP}src/design/tokens.ts`, "utf8").matchAll(/^\s+canvas: "(#[0-9A-Fa-f]{6})",/gmu)].map((m) =>
      (m[1] ?? "").toUpperCase(),
    );
    expect(canvases.length).toBeGreaterThanOrEqual(2);
    expect(appJson.expo.android.backgroundColor?.toUpperCase()).toBe(canvases[0]);
    expect(plugin.NIGHT_BACKGROUND.toUpperCase()).toBe(canvases[1]);
  });
});
