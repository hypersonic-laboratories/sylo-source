// The keeper of a short trip to the background (apps/app/modules/sylo-keep) is a plain started service: declared by the module's own manifest, never exported, with no
// notification and so no foreground-service permission. A foreground service (the shortService fallback) is for a device that proves the plain one does not keep the
// network, and is a decision that comes with its own copy and permission, not an accident of this module.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const MODULE = fileURLToPath(new URL("../../apps/app/modules/sylo-keep/", import.meta.url));
const manifest = readFileSync(`${MODULE}android/src/main/AndroidManifest.xml`, "utf8");
const service = readFileSync(`${MODULE}android/src/main/java/expo/modules/sylo/keep/SyloKeepService.kt`, "utf8");
const module = readFileSync(`${MODULE}android/src/main/java/expo/modules/sylo/keep/SyloKeepModule.kt`, "utf8");
const config = readFileSync(fileURLToPath(new URL("../../apps/app/app.config.ts", import.meta.url)), "utf8");
const bare = manifest.replace(/<!--[\s\S]*?-->/g, "");

describe("the keeper's Android manifest", () => {
  it("declares the service, and does not export it", () => {
    expect(bare).toMatch(/<service[^>]*android:name="\.SyloKeepService"/);
    expect(bare).toMatch(/<service[^>]*android:exported="false"/);
    expect(bare).not.toMatch(/<intent-filter/);
  });

  it("is not a foreground service: no permission, no type, no notification", () => {
    expect(bare).not.toMatch(/FOREGROUND_SERVICE/);
    expect(bare).not.toMatch(/foregroundServiceType/);
    expect(service).not.toMatch(/startForeground|NotificationCompat|Notification\./);
    expect(config).not.toMatch(/FOREGROUND_SERVICE/);
  });

  it("stops itself after the grace and the moment JavaScript needs to say its goodbyes", () => {
    // the grace is the module's number (the deadline it arms when the activity leaves); the service ends at that deadline and two seconds after it said so
    expect(module).toMatch(/GRACE_MS = 30_000L/);
    expect(service).toMatch(/CLOSE_MS = 2_000L/);
    expect(service).toMatch(/stopSelf\(\)/);
    expect(service).toMatch(/START_NOT_STICKY/);
  });
});
