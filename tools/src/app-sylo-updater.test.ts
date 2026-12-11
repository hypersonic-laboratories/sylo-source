import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The in-app updater (apps/app/modules/sylo-updater) is Sylo Dev's alone: REQUEST_INSTALL_PACKAGES is a Google Play restricted permission,
// and a store build updates through its store. The module carries the permission in its own manifest, so a build that leaves the module
// out leaves the permission out; app.config.ts turns the module on for the self-updating variants and the plugin writes the exclusion.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const APP = join(ROOT, "apps/app");
const MODULES = join(APP, "modules");
const EXPO_CLI = join(APP, "node_modules/expo/bin/cli");
const PERMISSION = "android.permission.REQUEST_INSTALL_PACKAGES";

const plugin = createRequire(import.meta.url)(join(MODULES, "sylo-updater/app.plugin.js")) as {
  settingsGradle: (contents: string, enabled: boolean) => string;
  MODULE: string;
};

/** The plugin entry app.config.ts gives sylo-updater for a kind of build, as `expo config` resolves it. */
function updaterPlugin(env: Readonly<Record<string, string>>): unknown {
  const result = spawnSync(process.execPath, [EXPO_CLI, "config", "--type", "public", "--json"], {
    cwd: APP,
    encoding: "utf8",
    env: { ...process.env, SYLO_APP_PROFILE: "", SYLO_APP_VARIANT: "", EXPO_NO_DOTENV: "1", EXPO_NO_TELEMETRY: "1", ...env },
  });
  if (result.status !== 0) {
    throw new Error(`expo config failed: ${result.stderr}`);
  }
  const { plugins } = JSON.parse(result.stdout) as { plugins: readonly (string | readonly [string, unknown])[] };
  return plugins.find((entry) => Array.isArray(entry) && String(entry[0]).includes("sylo-updater"));
}

const SETTINGS = ["plugins {", '  id("expo-autolinking-settings")', "}", "expoAutolinking.useExpoModules()", "", "rootProject.name = 'Sylo'", ""].join("\n");

describe("which builds carry the updater", () => {
  it("links it into Sylo Dev alone", () => {
    expect(updaterPlugin({ SYLO_APP_VARIANT: "dev" })).toEqual(["./modules/sylo-updater/app.plugin.js", { enabled: true }]);
  });

  it.each([
    ["a production build", { SYLO_APP_PROFILE: "production" }],
    ["a staging build", { SYLO_APP_PROFILE: "staging" }],
    ["a local build", {}],
  ])("leaves it out of %s", (_, env) => {
    expect(updaterPlugin(env)).toEqual(["./modules/sylo-updater/app.plugin.js", { enabled: false }]);
  });

  it("is the only module that asks for the install permission, and nothing in the app's own config does", () => {
    const asking = readdirSync(MODULES, { recursive: true, encoding: "utf8" })
      .filter((path) => /\/android\/src\/.*AndroidManifest\.xml$/.test(path))
      .filter((path) => readFileSync(join(MODULES, path), "utf8").includes(PERMISSION));
    expect(asking).toEqual(["sylo-updater/android/src/main/AndroidManifest.xml"]);
    expect(readFileSync(join(APP, "app.json"), "utf8")).not.toContain("REQUEST_INSTALL_PACKAGES");
    expect(readFileSync(join(APP, "app.config.ts"), "utf8")).not.toContain("REQUEST_INSTALL_PACKAGES");
  });
});

describe("the plugin's change to settings.gradle", () => {
  it("leaves the module out of the autolinking, ahead of the call that links the modules", () => {
    const out = plugin.settingsGradle(SETTINGS, false);
    expect(out).toContain(`expoAutolinking.exclude = ["${plugin.MODULE}"]`);
    expect(out.indexOf("expoAutolinking.exclude")).toBeLessThan(out.indexOf("expoAutolinking.useExpoModules()"));
  });

  it("changes nothing more than once, and nothing at all when the module is wanted", () => {
    const once = plugin.settingsGradle(SETTINGS, false);
    expect(plugin.settingsGradle(once, false)).toBe(once);
    expect(plugin.settingsGradle(SETTINGS, true)).toBe(SETTINGS);
    expect(plugin.settingsGradle(once, true)).toBe(SETTINGS);
  });

  it("refuses a settings.gradle it cannot put the exclusion into, rather than link the module by accident", () => {
    expect(() => plugin.settingsGradle("rootProject.name = 'Sylo'\n", false)).toThrow(/useExpoModules/);
  });
});

// The build downloads in the system's DownloadManager, so it carries on with the app switched away from or closed. The native half and its
// JavaScript twin (modules/sylo-updater/index.ts, src/core/self-update/updater.ts) must name the same functions, and the pieces that make the
// download safe live in the module alone, with the permission.
describe("the background download", () => {
  const dir = join(MODULES, "sylo-updater");
  const moduleKt = readFileSync(join(dir, "android/src/main/java/expo/modules/sylo/updater/SyloUpdaterModule.kt"), "utf8");
  const manifest = readFileSync(join(dir, "android/src/main/AndroidManifest.xml"), "utf8");
  const types = readFileSync(join(dir, "index.ts"), "utf8");
  const downloads = readFileSync(join(dir, "android/src/main/java/expo/modules/sylo/updater/Downloads.kt"), "utf8");
  const receiver = readFileSync(join(dir, "android/src/main/java/expo/modules/sylo/updater/UpdateDownloadReceiver.kt"), "utf8");

  it("declares in Kotlin every function the JavaScript calls", () => {
    for (const name of [
      "startDownload",
      "downloadStatus",
      "currentDownload",
      "cancelDownload",
      "cleanDownloads",
      "dismissNotice",
      "sha256",
      "installApk",
      "installVerified",
    ]) {
      expect(moduleKt, name).toMatch(new RegExp(`(?:Async)?Function\\("${name}"\\)`));
      expect(types, name).toContain(`${name}`);
    }
  });

  it("hears the system's download complete broadcast from the module's own manifest, from the system's download service alone", () => {
    expect(manifest).toContain("android.intent.action.DOWNLOAD_COMPLETE");
    expect(manifest).toContain("expo.modules.sylo.updater.UpdateDownloadReceiver");
    expect(manifest).toContain('android:permission="android.permission.SEND_DOWNLOAD_COMPLETED_INTENTS"');
    expect(readFileSync(join(APP, "app.config.ts"), "utf8")).not.toContain("DOWNLOAD_COMPLETE");
  });

  it("downloads to the app's own folder (no storage permission) and checks the file's size and digest before anything offers it", () => {
    expect(downloads).toContain("setDestinationInExternalFilesDir");
    expect(downloads).toContain("VISIBILITY_VISIBLE");
    expect(receiver).toContain("Transfers.matches");
    expect(receiver).toContain("downloads.discard");
    expect(`${moduleKt}${downloads}${receiver}`).not.toMatch(/WRITE_EXTERNAL_STORAGE|MANAGE_EXTERNAL_STORAGE/);
  });

  it("gives the installer a private copy it hashed as it made it, never a file on shared storage, and serves nothing from shared storage", () => {
    expect(moduleKt).toMatch(/AsyncFunction\("installVerified"\)/);
    expect(moduleKt).toContain("Transfers.copyVerified");
    expect(moduleKt).toContain("privateCopyOf");
    expect(downloads).toContain("context.cacheDir");
    expect(manifest).not.toContain("<provider");
    expect(`${moduleKt}${downloads}`).not.toContain("SyloUpdaterProvider");
    expect(existsSync(join(dir, "android/src/main/res/xml/sylo_updater_paths.xml"))).toBe(false);
  });

  it("makes a notification channel only where channels exist, and clears only the record of the transfer it discarded", () => {
    expect(readFileSync(join(dir, "android/src/main/java/expo/modules/sylo/updater/UpdateNotice.kt"), "utf8")).toMatch(
      /SDK_INT >= Build\.VERSION_CODES\.O[\s\S]*NotificationChannel\(/,
    );
    expect(downloads).toMatch(/getLong\("id", -1L\) == pending\.id/);
  });

  it("never opens the installer from the receiver: the person taps Install in the app", () => {
    expect(receiver).not.toMatch(/ACTION_VIEW|installApk|ACTION_INSTALL_PACKAGE/);
  });
});
