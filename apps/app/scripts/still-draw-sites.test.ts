import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// A still of a browser task is the person's page, opened on this device (rules 867 and 871). expo-image caches a data address on disk unless told
// not to, so every picture of a still goes through features/sylo/StillImage.tsx, which sets cachePolicy "none" (STILL_IMAGE_PROPS). This reads the
// app's source: no file that shows a still may draw an image of its own, and any image tag that draws a uri, in a file or tag that names a still or a thumb, must say cachePolicy.

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return sources(path);
    }
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
  });
}

const files = sources(SRC).map((path) => ({ name: relative(SRC, path), text: readFileSync(path, "utf8") }));
/** Files that hold, fetch or hand on a still. */
const SHOWS_STILL = /\b(useStill|useTaskThumbs|StillImage|STILL_IMAGE_PROPS)\b/;
/** The screens that show browser tasks: a file here that speaks of a still and draws a uri is drawing one. */
const BROWSER_SCREENS = /^features\/(chat\/browser|chat\/cards\/browser|background|sylo|things)\//;
const OWN = new Set(["features/sylo/StillImage.tsx", "features/sylo/taskThumbs.ts"]);

describe("every picture of a still is drawn uncached", () => {
  it("sees the files it should (a scan that finds nothing proves nothing)", () => {
    const names = files.filter((f) => SHOWS_STILL.test(f.text)).map((f) => f.name);
    for (const name of [
      "features/sylo/StillImage.tsx",
      "features/chat/browser/live/LiveStage.tsx",
      "features/background/BrowserPreview.tsx",
      "features/sylo/ComputersTab.tsx",
      "features/things/TaskRow.tsx",
    ]) {
      expect(names).toContain(name);
    }
  });

  it("draws stills only through StillImage, which spreads the props that say cachePolicy none", () => {
    const still = files.find((f) => f.name === "features/sylo/StillImage.tsx");
    expect(still?.text).toContain("{...STILL_IMAGE_PROPS}");
    expect(still?.text.match(/<Image\b/g)).toHaveLength(1);
    expect(files.find((f) => f.name === "features/sylo/taskThumbs.ts")?.text).toContain('cachePolicy: "none"');
  });

  it("has no file that shows a still draw an image of its own", () => {
    const own = files.filter((f) => SHOWS_STILL.test(f.text) && !OWN.has(f.name) && /<Image\b/.test(f.text)).map((f) => f.name);
    expect(own).toEqual([]);
  });

  it("has no image tag that draws a uri and names a still or a thumb without a cache policy", () => {
    const bad = files.flatMap((f) =>
      (f.text.match(/<Image\b[\s\S]*?\/>/g) ?? [])
        .filter(
          (tag) =>
            /uri/.test(tag) &&
            (/still|thumb/i.test(tag) || (BROWSER_SCREENS.test(f.name) && /\bstill\b/i.test(f.text))) &&
            !/cachePolicy|STILL_IMAGE_PROPS/.test(tag),
        )
        .map(() => f.name),
    );
    expect(bad).toEqual([]);
  });
});

// The frame of the person's own Chrome (SealedPicture, drawn by StagePage for LiveStage and TakeoverStage) is the same kind of picture: their page, opened on this
// device from a sealed frame. It is drawn with React Native's own `Image` from a data address built in the file, never a network or file address,
// so nothing of it is fetched or kept by an image cache keyed on an address; this reads the app's source and fails if that changes (a library that
// caches, or an address that names a place, would put the person's page on the device's disk).
describe("the frame of the person's own Chrome is drawn from a data address by React Native's Image alone", () => {
  const sealed = files.find((f) => f.name === "features/chat/browser/live/SealedPicture.tsx");
  const stages = ["features/chat/browser/live/LiveStage.tsx", "features/chat/browser/takeover/TakeoverStage.tsx"];
  /** The one place that draws the frame, for both stages (StagePage.tsx). */
  const shownBy = ["features/chat/browser/live/StagePage.tsx"];

  it("is the file it should be, drawn in one place that both stages that show the frame render", () => {
    expect(sealed).toBeDefined();
    for (const name of stages) {
      expect(files.find((f) => f.name === name)?.text).toMatch(/<StagePage\b/);
    }
    // no other file draws the frame: a second draw site would need its own check
    const users = files.filter((f) => /<SealedPicture\b/.test(f.text)).map((f) => f.name);
    expect(users.sort()).toEqual([...shownBy].sort());
  });

  it("draws with the one Image of react-native, and no library that keeps pictures on disk", () => {
    const text = sealed?.text ?? "";
    expect(text).toMatch(/import \{ Image, View \} from "react-native";/);
    expect(text.match(/<Image\b/g)).toHaveLength(1);
    expect(text).not.toMatch(/expo-image|react-native-fast-image|react-native-svg|\bcachePolicy\b/);
  });

  it("gives the Image a data address built from the frame's bytes, never a network, file or named address", () => {
    const text = sealed?.text ?? "";
    expect(text).toContain("`data:image/jpeg;base64,");
    const tag = text.match(/<Image\b[\s\S]*?\/>/)?.[0] ?? "";
    expect(tag).toMatch(/source=\{\{ uri: dataUri\(picture\.jpeg\) \}\}/);
    expect(text).not.toMatch(/https?:|file:|content:|require\(|fetch\(|Image\.(prefetch|queryCache)/);
  });

  it("is not given a place to keep a frame by any file that draws it: only the frame's own bytes reach it", () => {
    for (const name of shownBy) {
      const text = files.find((f) => f.name === name)?.text ?? "";
      for (const call of text.match(/<SealedPicture\b[\s\S]*?\/>/g) ?? []) {
        expect(call).toMatch(/picture=\{sealed\.picture\}/);
        expect(call).not.toMatch(/uri|url|source|cache/i);
      }
    }
  });
});
