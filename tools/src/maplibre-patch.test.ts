// MapLibre's own package starts the engine (and loads libmaplibre.so) in every app start: its map module is eager and its offline module migrates at start. The patch moves that to the
// first map drawn, and a rebase that drops it would bring back the memory and launch time with no map on screen, which nothing in JavaScript would notice.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const patch = readFileSync(`${ROOT}patches/@maplibre__maplibre-react-native@11.5.1.patch`, "utf8");
const lock = readFileSync(`${ROOT}pnpm-lock.yaml`, "utf8");

/** The part of the patch that is for one file. */
function hunk(file: string): string {
  const start = patch.indexOf(`diff --git a/android/src/main/java/org/maplibre/reactnative/${file}`);
  if (start < 0) {
    return "";
  }
  const next = patch.indexOf("\ndiff --git ", start + 1);
  return patch.slice(start, next < 0 ? undefined : next);
}

describe("the MapLibre patch", () => {
  it("does not start the map module at launch", () => {
    expect(hunk("MLRNPackage.kt")).toMatch(/-\s+needsEagerInit = true,\n\+\s+needsEagerInit = false,/);
    expect(hunk("components/mapview/MLRNMapViewModule.kt")).toMatch(/-\s+override fun initialize\(\)/);
  });

  it("starts MapLibre when the first map view is made, in both view managers", () => {
    expect(hunk("components/mapview/MLRNMapViewManager.kt")).toMatch(/\+\s+MapLibre\.getInstance\(themedReactContext\.applicationContext\)/);
    expect(hunk("components/mapview/MLRNAndroidTextureMapViewManager.kt")).toMatch(/\+\s+MapLibre\.getInstance\(themedReactContext\.applicationContext\)/);
  });

  it("starts it before an offline, snapshot or network call, and migrates offline packs on the first of those, not at launch", () => {
    const offline = hunk("modules/MLRNOfflineModule.kt");
    expect(offline).toMatch(/-\s+override fun initialize\(\)/);
    expect(offline).toMatch(/\+\s+private fun migrateOnce\(\)/);
    expect(offline).toMatch(/\+\s+MapLibreStart\.ensure\(context\)/);
    expect(hunk("modules/MLRNStaticMapModule.kt")).toMatch(/\+\s+org\.maplibre\.reactnative\.utils\.MapLibreStart\.ensure\(reactContext\)/);
    expect(hunk("modules/MLRNNetworkModule.kt")).toMatch(/\+\s+MapLibre\.getInstance\(context\)/);
  });

  it("starts MapLibre on the main thread and waits, and the first offline call waits for the migration", () => {
    const start = hunk("utils/MapLibreStart.kt");
    expect(start).toMatch(/Looper\.myLooper\(\) == Looper\.getMainLooper\(\)/);
    expect(start).toMatch(/Handler\(Looper\.getMainLooper\(\)\)\.post/);
    expect(start).toMatch(/done\.await\(/);
    expect(start).not.toMatch(/MapLibre\.getInstance\(context\)/);
    const offline = hunk("modules/MLRNOfflineModule.kt");
    expect(offline).toMatch(/\+\s+migrationDone\.await\(/);
    expect(offline).toMatch(/\+\s+migrationDone\.countDown\(\)/);
    expect(offline).not.toMatch(/\+\s+MapLibre\.getInstance\(/);
  });

  it("is the one the lockfile names: the hash is the patch file's own", async () => {
    const { createHash } = await import("node:crypto");
    const hash = createHash("sha256").update(patch).digest("hex");
    expect(lock).toContain(`'@maplibre/maplibre-react-native@11.5.1': ${hash}`);
    expect(lock).toContain(`@maplibre/maplibre-react-native@11.5.1(patch_hash=${hash})`);
  });
});
