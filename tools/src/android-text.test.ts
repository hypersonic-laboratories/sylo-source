// A text-size change on Android keeps the screen, and React Native lays its native views out again for it, but React's next commit puts back its own
// copies of the unchanged nodes, still measured at the old size: text drawn at the new size inside boxes laid out for the old one (measured on an
// emulator at 200%: Tasks, Library, a chat's selected words, onboarding, a button's label). This is React Native 0.86's bug (stale font scale on reused
// Fabric nodes), fixed upstream in react/react-native#57246, shipped in 0.87. iOS has the same bug on 0.86 (react/react-native#57512) and this does not
// cover it. Until the move to 0.87 one place gives every Android text new props when the size changes, so React Native measures it again:
// apps/app/metro/android-text.js, which Metro uses in place of React Native's Text (android-text-alias.js); no screen or component carries a copy of it.
// The alias is removed on the move to 0.87 or later. A TextInput's box is not covered (react/react-native#59492): it follows on the next keystroke.

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const APP = fileURLToPath(new URL("../../apps/app/", import.meta.url));
const read = (file: string): string => readFileSync(`${APP}${file}`, "utf8");
const alias = createRequire(`${APP}x.js`)(`${APP}metro/android-text-alias.js`) as {
  androidText: (
    context: { originModulePath?: string },
    resolution: { type: string; filePath?: string },
    platform: string | null,
  ) => { type: string; filePath?: string };
  ANDROID_TEXT: string;
};

const RN_TEXT = { type: "sourceFile", filePath: "/repo/node_modules/.pnpm/react-native@0.86.3/node_modules/react-native/Libraries/Text/Text.js" };

// React Native as the app resolves it, not a path written by hand: an upgrade that moves a file the alias depends on fails here, not silently in the app.
const appRequire = createRequire(`${APP}x.js`);
const rn = (request: string): string => appRequire.resolve(request, { paths: [APP] });

describe("React Native as installed", () => {
  it("has the Text the alias stands in for, at the path the alias matches", () => {
    const text = rn("react-native/Libraries/Text/Text");
    expect(existsSync(text)).toBe(true);
    expect(alias.androidText({ originModulePath: "/x.js" }, { type: "sourceFile", filePath: realpathSync(text) }, "android").filePath).toBe(alias.ANDROID_TEXT);
  });

  it("is older than 0.87, the release that fixes the stale font scale upstream", () => {
    const { version } = JSON.parse(readFileSync(rn("react-native/package.json"), "utf8")) as { version: string };
    const [major = 0, minor = 0] = version.split(".").map(Number);
    expect(
      major === 0 && minor < 87,
      `react-native is ${version}: 0.87 fixes the stale font scale in Fabric (react/react-native#57246), so the Android text redraw is only cost now. ` +
        "Delete apps/app/metro/android-text.js, android-font-scale.js and android-text-alias.js, the androidText line in apps/app/metro.config.js, and this file's alias tests, " +
        "then run the font-scale rig (100% to 200% to 100%) with no alias on an Android emulator and an iOS simulator (iOS has the same bug on 0.86, #57512); a TextInput box still waits for react/react-native#59492.",
    ).toBe(true);
  });
});

describe("Metro's answer for React Native's Text", () => {
  it("is Android's own text, for whoever asks for React Native's Text", () => {
    expect(
      alias.androidText({ originModulePath: "/repo/node_modules/react-native/Libraries/Animated/components/AnimatedText.js" }, RN_TEXT, "android"),
    ).toEqual({
      type: "sourceFile",
      filePath: alias.ANDROID_TEXT,
    });
    expect(
      alias.androidText(
        { originModulePath: "/repo/node_modules/react-native/index.js" },
        { ...RN_TEXT, filePath: RN_TEXT.filePath.replace("Text.js", "Text.android.js") },
        "android",
      ).filePath,
    ).toBe(alias.ANDROID_TEXT);
    expect(alias.androidText({}, { ...RN_TEXT, filePath: "C:\\repo\\node_modules\\react-native\\Libraries\\Text\\Text.js" }, "android").filePath).toBe(
      alias.ANDROID_TEXT,
    );
  });

  it("lets Android's own text reach React Native's, and leaves iOS, the web and every other module as they are", () => {
    expect(alias.androidText({ originModulePath: alias.ANDROID_TEXT }, RN_TEXT, "android")).toBe(RN_TEXT);
    for (const platform of ["ios", "web", null]) {
      expect(alias.androidText({}, RN_TEXT, platform)).toBe(RN_TEXT);
    }
    const other = { type: "sourceFile", filePath: "/repo/node_modules/react-native/Libraries/Text/TextNativeComponent.js" };
    expect(alias.androidText({}, other, "android")).toBe(other);
    const empty = { type: "empty" };
    expect(alias.androidText({}, empty, "android")).toBe(empty);
  });

  it("is what metro.config.js answers with, after its own aliases", () => {
    const config = read("metro.config.js");
    expect(config).toContain('require("./metro/android-text-alias.js")');
    expect(config).toContain("return androidText(context, resolve(context, moduleName, platform), platform);");
  });
});

describe("Android's text", () => {
  // Run as Metro would run it: React Native's own module, its Dimensions and its PixelRatio are what each asks for. The font scale helper and the layout
  // epoch it follows (layout-epoch-source.js, layout-epoch-core.js) are the real files, loaded once each as Metro loads one module once.
  function load(file: string, fontScale: { current: number }) {
    const listeners: Array<(event: { window: { width: number; fontScale: number } }) => void> = [];
    const removed: number[] = [];
    const rnComponent = () => null;
    const dimensions = {
      get: () => ({ width: 412, fontScale: fontScale.current }),
      addEventListener: (event: string, listener: (event: { window: { width: number; fontScale: number } }) => void) => {
        expect(event).toBe("change");
        listeners.push(listener);
        return { remove: () => removed.push(listeners.length) };
      },
    };
    const modules: Record<string, unknown> = {
      react: {
        createElement: (type: unknown, props: object) => ({ type, props }),
        useSyncExternalStore: (subscribe: (onChange: () => void) => () => void, snapshot: () => number) => {
          const stop = subscribe(() => undefined);
          const value = snapshot();
          stop();
          return value;
        },
      },
      // biome-ignore lint/style/useNamingConvention: React Native's own export names.
      "react-native": { Dimensions: dimensions, Platform: { OS: "android" } },
      "react-native/Libraries/Text/Text": { default: rnComponent },
      "react-native/Libraries/Utilities/Dimensions": { default: dimensions },
      "react-native/Libraries/Utilities/PixelRatio": { default: { getFontScale: () => fontScale.current } },
    };
    type Loaded = { exports: Record<string, unknown> & { default?: (props: object) => { type: unknown; props: Record<string, unknown> } } };
    const cache = new Map<string, Loaded>();
    const run = (name: string): Loaded => {
      const hit = cache.get(name);
      if (hit) {
        return hit;
      }
      const module: Loaded = { exports: {} };
      cache.set(name, module);
      const resolve = (request: string): unknown => (request.startsWith("./") ? run(`metro/${request.slice(2)}`).exports : modules[request]);
      vm.runInNewContext(read(name), { module, require: resolve, setTimeout, clearTimeout });
      return module;
    };
    return { draw: run(file).exports.default as (props: object) => { type: unknown; props: Record<string, unknown> }, rnComponent, listeners, removed };
  }

  for (const file of ["metro/android-text.js"]) {
    describe(file, () => {
      it("draws React Native's own, with no key: the same native view when the size changes, not a new one", () => {
        const { draw, rnComponent } = load(file, { current: 1 });
        const out = draw({ numberOfLines: 2 });
        expect(out.type).toBe(rnComponent);
        expect(out.props).toMatchObject({ numberOfLines: 2 });
        expect(out.props).not.toHaveProperty("key");
      });

      it("gives the native view new props for every change of the layout (a cap that moves by a step too small to see), and the same ones while nothing changed", () => {
        const scale = { current: 1 };
        const { draw, listeners } = load(file, scale);
        const at = (cap?: number) => draw(cap === undefined ? {} : { maxFontSizeMultiplier: cap }).props.maxFontSizeMultiplier as number;
        const change = (to: number) => {
          scale.current = to;
          for (const listener of [...listeners]) {
            listener({ window: { width: 412, fontScale: to } });
          }
        };
        for (const cap of [undefined, 1.5, 2]) {
          const one = at(cap);
          expect(at(cap)).toBe(one);
          change(2);
          const two = at(cap);
          change(1);
          const back = at(cap);
          expect(new Set([one, two, back]).size).toBe(3);
          // far from visible: within 0.1 % of the caller's own cap, and 8 (above any font scale, so no cap that bites) when there is none
          for (const value of [one, two, back]) {
            expect(Math.abs(value / (cap ?? 8) - 1)).toBeLessThan(1e-3);
          }
        }
      });

      it("keeps a cap of 0 or a missing one as no cap, and everything else the caller passed", () => {
        const { draw } = load(file, { current: 1 });
        for (const cap of [0, null, undefined]) {
          expect(draw({ maxFontSizeMultiplier: cap, accessibilityLabel: "x" }).props).toMatchObject({ accessibilityLabel: "x" });
          expect(draw({ maxFontSizeMultiplier: cap }).props.maxFontSizeMultiplier as number).toBeGreaterThan(7);
        }
      });

      it("follows Dimensions' change, which MainActivity makes JavaScript send when the size changes: once for the app, however many texts draw", () => {
        const { draw, listeners } = load(file, { current: 1 });
        draw({});
        draw({});
        draw({ maxFontSizeMultiplier: 2 });
        expect(listeners).toHaveLength(1);
      });
    });
  }

  it("is the only place: no screen or component keeps its own copy of the redraw", () => {
    expect(existsSync(`${APP}src/core/ui/rn-text.tsx`)).toBe(false);
    expect(read("src/ui/Text.tsx")).not.toContain("rn-text");
    expect(read("src/ui/ClampedText.tsx")).not.toContain("rn-text");
    expect(read("src/core/ui/text.tsx")).not.toContain("rn-text");
  });
});
