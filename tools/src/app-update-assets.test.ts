import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// What a staging update carries, and what it leaves to the native build (apps/app/app.config.ts, `updates.assetPatternsToBeBundled`). EAS takes
// at most 1,000 assets in one update, and the creatures, stickers and empty-state art are about 1,300 files, so updates leave those folders out
// and run with the build's own copies. That holds only while the build has them: the same folders are in the native fingerprint
// (apps/app/fingerprint.config.js), so changing them makes a new runtime version, which only a new build carries. Every other asset must match
// the patterns, or an update would ask the build for a file it may not have. The patterns are matched here with the picomatch Expo's CLI uses,
// against absolute paths, as `expo export` and `eas update` match them.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const APP = join(ROOT, "apps/app");
/** Comfortably under EAS's 1,000: what this repository's files may add to an update, beside the dozen or so assets packages ship. */
const MOST_ASSETS = 900;
/** What Metro bundles as an asset: images, video, audio and fonts. */
const ASSET_FILE = /\.(png|jpe?g|gif|webp|avif|bmp|svg|mp4|mov|m4v|webm|mp3|m4a|aac|wav|ogg|ttf|otf|woff2?)$/i;

type AppConfig = {
  readonly MEDIA_IN_THE_BUILD: readonly string[];
  readonly ASSETS_IN_UPDATES: readonly string[];
  readonly default: (context: { config: Record<string, unknown> }) => { updates?: { assetPatternsToBeBundled?: readonly string[] } };
};
type Source = { readonly type: string; readonly filePath: string; readonly reasons: readonly string[] };
type Matcher = (path: string) => boolean;

const app = (await import(new URL("../../apps/app/app.config.ts", import.meta.url).href)) as AppConfig;
const requireInApp = createRequire(join(APP, "package.json"));
const fingerprint = requireInApp("./fingerprint.config.js") as { readonly ignorePaths: readonly string[]; readonly extraSources: readonly Source[] };
const requireInExpoCli = createRequire(createRequire(requireInApp.resolve("expo/package.json")).resolve("@expo/cli/package.json"));
const picomatch = requireInExpoCli("picomatch") as (patterns: readonly string[]) => Matcher;
const inAnUpdate = picomatch(app.ASSETS_IN_UPDATES.map((pattern) => join(APP, pattern)));
/** @expo/fingerprint's own matcher for `ignorePaths`, which takes paths relative to the app as it walks them. */
const { isIgnoredPath } = createRequire(requireInApp.resolve("expo/package.json"))("@expo/fingerprint/build/utils/Path") as {
  readonly isIgnoredPath: (filePath: string, ignorePaths: readonly string[]) => boolean;
};

/** Every file under the folder, as absolute paths, skipping node_modules. */
function filesIn(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !join(entry.parentPath, entry.name).includes("node_modules"))
    .map((entry) => join(entry.parentPath, entry.name));
}

const isMediaInTheBuild = (path: string): boolean => app.MEDIA_IN_THE_BUILD.some((folder) => !relative(join(APP, folder), path).startsWith(".."));

describe("the assets a staging update carries", () => {
  const profile = process.env.SYLO_APP_PROFILE;
  afterEach(() => {
    if (profile === undefined) {
      delete process.env.SYLO_APP_PROFILE;
    } else {
      process.env.SYLO_APP_PROFILE = profile;
    }
  });

  it("are the patterns the staging config gives expo-updates", () => {
    process.env.SYLO_APP_PROFILE = "staging";
    const config = app.default({ config: { name: "Sylo", slug: "sylo-cloud" } });
    expect(config.updates?.assetPatternsToBeBundled).toEqual(app.ASSETS_IN_UPDATES);
  });

  it("leave out every file of the creatures, the stickers and the empty-state art", () => {
    expect(app.MEDIA_IN_THE_BUILD).toEqual(["assets/creatures", "assets/stickers", "assets/art/empty"]);
    for (const folder of app.MEDIA_IN_THE_BUILD) {
      const files = filesIn(join(APP, folder));
      expect(files.length, folder).toBeGreaterThan(0);
      expect(files.filter(inAnUpdate), folder).toEqual([]);
    }
  });

  it("keep every other asset of the app's, and what packages and the rest of the repository ship", () => {
    const left = [...filesIn(join(APP, "assets")), ...filesIn(join(APP, "src"))].filter(
      (path) => ASSET_FILE.test(path) && !isMediaInTheBuild(path) && !inAnUpdate(path),
    );
    expect(left.map((path) => relative(APP, path))).toEqual([]);
    for (const path of [
      "node_modules/.pnpm/expo-router@57.0.24/node_modules/expo-router/assets/arrow_down.png",
      "packages/ui/assets/icon.png",
      "apps/web/assets/logo.png",
    ]) {
      expect(inAnUpdate(join(ROOT, path)), path).toBe(true);
    }
    for (const path of ["assets/icon.png", "assets/fonts/Inter.ttf", "assets/art/cover.png", "assets/art/other/cover.png", "src/a/b.png"]) {
      expect(inAnUpdate(join(APP, path)), path).toBe(true);
    }
  });

  it(`stay under ${MOST_ASSETS} of the app's own files, well inside EAS's 1,000`, () => {
    const carried = [...filesIn(join(APP, "assets")), ...filesIn(join(APP, "src"))].filter((path) => ASSET_FILE.test(path) && inAnUpdate(path));
    expect(carried.length).toBeGreaterThan(0);
    expect(carried.length).toBeLessThanOrEqual(MOST_ASSETS);
  });
});

describe("the native fingerprint", () => {
  it("hashes the media updates leave out, so changing it makes a native build due", () => {
    const media = fingerprint.extraSources.filter((source) => source.reasons.includes("nativeMedia"));
    expect(media).toEqual(app.MEDIA_IN_THE_BUILD.map((filePath) => ({ type: "dir", filePath, reasons: ["nativeMedia"] })));
  });

  it("leaves out the build info a typecheck writes into the crypto binding, and keeps its sources", () => {
    const binding = "../../crypto/mobile";
    for (const file of ["tsconfig.tsbuildinfo", "tsconfig.test.tsbuildinfo"]) {
      expect(isIgnoredPath(`${binding}/${file}`, fingerprint.ignorePaths), file).toBe(true);
    }
    for (const file of ["tsconfig.json", "package.json", "ts/index.ts", "src/lib.rs"]) {
      expect(isIgnoredPath(`${binding}/${file}`, fingerprint.ignorePaths), file).toBe(false);
    }
  });
});
