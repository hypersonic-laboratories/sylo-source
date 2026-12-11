// A live browser picture is never covered by a layer of JavaScript's making when the app comes back (live resume). A cover drawn from the app's state needs the
// JavaScript thread, which is busy for the first moments of a return, so the page showed white or a grey layer until it ran. What covers the picture is native:
// the video view's own last frame (the patched react-native-webrtc view, patches/react-native-webrtc@124.0.8.patch) and, on iOS, sylo-keep's cover of the key window.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const BROWSER = fileURLToPath(new URL("../../apps/app/src/features/chat/browser/", import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return sources(path);
    }
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("the live browser picture on resume", () => {
  it("has no cover drawn from the app's state: nothing under features/chat/browser reads AppState or the app-covered flag to draw a layer over a stage", () => {
    const offenders = sources(BROWSER).filter((path) => {
      const text = readFileSync(path, "utf8");
      return /\bAppSwitcherCover\b|\buseAppCovered\b|\bAppState\b/.test(text);
    });
    expect(offenders.map((path) => path.slice(BROWSER.length))).toEqual([]);
  });

  it("has no AppSwitcherCover file to put back", () => {
    expect(existsSync(join(BROWSER, "live/AppSwitcherCover.tsx"))).toBe(false);
  });
});
