import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// react-native-worklets 0.10.1's Android WorkletsModule pauses the UI runtime's animation frame queue in onHostPause, but never registered itself as a lifecycle
// listener, so with Sylo behind Home the queue kept posting a Choreographer callback every vsync (60 frames a second, 13% of a core, about 4300 wakeups a minute).
// The patch registers it in initialize() and removes it in invalidate(); this holds it in place in the source the Android build compiles.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");
const MODULE = "apps/app/node_modules/react-native-worklets/android/src";

describe("the react-native-worklets lifecycle patch", () => {
  it("is listed with the other patches, for the version the lockfile holds", () => {
    expect(read("pnpm-workspace.yaml")).toContain("react-native-worklets@0.10.1: patches/react-native-worklets@0.10.1.patch");
    expect(read("pnpm-lock.yaml")).toMatch(/react-native-worklets@0\.10\.1: [0-9a-f]{64}/);
  });

  for (const flavor of ["networking", "no-networking"]) {
    it(`registers the ${flavor} WorkletsModule for the host's pause and resume, and lets go on invalidate`, () => {
      const source = read(`${MODULE}/${flavor}/com/swmansion/worklets/WorkletsModule.kt`);
      expect(source).toMatch(/override fun initialize\(\) \{\s*reactApplicationContext\.addLifecycleEventListener\(this\)\s*\}/);
      expect(source).toMatch(/override fun invalidate\(\) \{[\s\S]*?reactApplicationContext\.removeLifecycleEventListener\(this\)/);
      expect(source).toMatch(/override fun onHostPause\(\) \{\s*mAnimationFrameQueue\.pause\(\)\s*\}/);
      expect(source).toMatch(/override fun onHostResume\(\) \{\s*mAnimationFrameQueue\.resume\(\)\s*\}/);
    });
  }
});
