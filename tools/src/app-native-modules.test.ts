import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The camera in a phone build, as Expo's autolinking and the app's config resolve it for apps/app. The scanner links the camera module, and
// the build says why in the app's own words, once: App Store Connect flags a camera API with no purpose string. It flags the microphone APIs
// WebRTC links too, and voice messages record with the microphone, so iOS carries one microphone reason and Android asks for RECORD_AUDIO,
// whichever plugin would remove it. Face ID's reason is the key module's own.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const APP = join(ROOT, "apps/app");
const EXPO = join(APP, "node_modules/expo/bin");

type Resolved = { readonly modules: readonly { readonly packageName: string }[] };
// biome-ignore lint/style/useNamingConvention: the manifest's attributes, as Expo's XML parser names them.
type Permission = { readonly $: { readonly "android:name": string; readonly "tools:node"?: string } };
type Introspected = {
  readonly plugins?: readonly Plugin[];
  readonly extra?: Readonly<Record<string, unknown>>;
  readonly ios?: Readonly<Record<string, unknown>>;
  // biome-ignore lint/style/useNamingConvention: Expo's own member of an introspected config.
  readonly _internal: {
    readonly pluginHistory?: Readonly<Record<string, unknown>>;
    readonly modResults: {
      readonly ios: { readonly infoPlist: Readonly<Record<string, unknown>>; readonly entitlements?: Readonly<Record<string, unknown>> };
      readonly android: { readonly manifest: { readonly manifest: { readonly "uses-permission"?: readonly Permission[] } } };
    };
  };
};
type Plugin = string | readonly [string, Readonly<Record<string, unknown>>];

function run(args: readonly string[], extra: Readonly<Record<string, string>> = {}): string {
  const result = spawnSync(process.execPath, args, {
    cwd: APP,
    encoding: "utf8",
    env: { ...process.env, SYLO_APP_PROFILE: "staging", EXPO_NO_DOTENV: "1", EXPO_NO_TELEMETRY: "1", ...extra },
  });
  if (result.status !== 0) {
    throw new Error(`${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout;
}

const linked = (platform: "ios" | "android"): string[] =>
  (JSON.parse(run([join(EXPO, "autolinking"), "resolve", "--platform", platform, "--json"])) as Resolved).modules.map((module) => module.packageName);

/** React Native libraries that aren't Expo modules link through the community config, as the native projects' build reads it. */
const linkedLibraries = (platform: "ios" | "android"): string[] =>
  Object.keys(
    (JSON.parse(run([join(EXPO, "autolinking"), "react-native-config", "--platform", platform, "--json"])) as { readonly dependencies: object }).dependencies,
  );

// EXPO_PUBLIC_SYLO_STORE=1 is what eas.json's testflight, play and review profiles set; an empty value is a build that is not for a store
const introspect = (store: "" | "1"): Introspected =>
  JSON.parse(run([join(EXPO, "cli"), "config", "--type", "introspect", "--json"], { EXPO_PUBLIC_SYLO_STORE: store })) as Introspected;
const resolved = introspect("");
const plist = resolved._internal.modResults.ios.infoPlist;
const declared = (config: Introspected): Permission["$"][] =>
  (config._internal.modResults.android.manifest.manifest["uses-permission"] ?? []).map((each) => each.$);
const permissions = declared(resolved);
// what a store build of Android still asks for after its blocked permissions are removed from the merge
const askedBy = (config: Introspected): string[] =>
  declared(config)
    .filter((each) => each["tools:node"] !== "remove")
    .map((each) => each["android:name"]);
const storeResolved = introspect("1");
const plugins = (JSON.parse(readFileSync(join(APP, "app.json"), "utf8")) as { readonly expo: { readonly plugins: readonly Plugin[] } }).expo.plugins;
const camera = plugins.find((plugin): plugin is readonly [string, Readonly<Record<string, unknown>>] => Array.isArray(plugin) && plugin[0] === "expo-camera");

describe("the camera in a phone build", () => {
  it.each(["ios", "android"] as const)("links into the %s build beside the app's other modules", (platform) => {
    const modules = linked(platform);
    expect(modules).toContain("expo-secure-store");
    expect(modules).toContain("expo-camera");
  });

  it("says why on iOS in the app's own words, which no other plugin replaces or strips", () => {
    expect(camera?.[1].cameraPermission).toEqual(expect.stringMatching(/^Sylo uses the camera to scan/));
    expect(plist.NSCameraUsageDescription).toBe(camera?.[1].cameraPermission);
  });

  it("asks for the camera on Android, and nothing removes it", () => {
    expect(permissions.filter((each) => each["android:name"] === "android.permission.CAMERA")).toEqual([{ "android:name": "android.permission.CAMERA" }]);
  });

  it("says why it uses the microphone on iOS in the app's words, which no other plugin replaces, and asks for Android's RECORD_AUDIO once", () => {
    expect(camera?.[1].microphonePermission).toEqual(expect.stringMatching(/^Sylo uses the microphone to record your voice when you tap the record button/));
    expect(plist.NSMicrophoneUsageDescription).toBe(camera?.[1].microphonePermission);
    expect(permissions.filter((each) => each["android:name"] === "android.permission.RECORD_AUDIO")).toEqual([
      { "android:name": "android.permission.RECORD_AUDIO" },
    ]);
    expect(camera?.[1]).toMatchObject({ recordAudioAndroid: true });
  });

  it("records and plays voice messages with expo-audio, linked on both platforms", () => {
    for (const platform of ["ios", "android"] as const) {
      expect(linked(platform)).toContain("expo-audio");
    }
  });
});

// Music plays in the background and from the lock screen only in a testing build: a store or production build declares neither the audio background
// mode nor the media foreground service. The expo-audio patch carries the lock screen's next and previous (patches/expo-audio@57.0.5.patch).
describe("background music playback", () => {
  const audioModes = (config: Introspected): unknown => config._internal.modResults.ios.infoPlist.UIBackgroundModes;
  const audioPlugin = (): Readonly<Record<string, unknown>> | undefined => {
    const found = plugins.find((plugin): plugin is readonly [string, Readonly<Record<string, unknown>>] => Array.isArray(plugin) && plugin[0] === "expo-audio");
    return found?.[1];
  };

  it("keeps app.json's base off, for every store and production build", () => {
    expect(audioPlugin()?.enableBackgroundPlayback).toBe(false);
  });

  it("declares the audio background mode and the media foreground service in a testing build", () => {
    expect(audioModes(resolved)).toContain("audio");
    expect(askedBy(resolved)).toContain("android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK");
  });

  it("declares neither in a store build", () => {
    expect(audioModes(storeResolved) ?? []).not.toContain("audio");
    expect(askedBy(storeResolved)).not.toContain("android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK");
  });

  it("declares neither in production's build", () => {
    const production = JSON.parse(run([join(EXPO, "cli"), "config", "--type", "introspect", "--json"], { SYLO_APP_PROFILE: "production" })) as Introspected;
    expect(audioModes(production) ?? []).not.toContain("audio");
    expect(askedBy(production)).not.toContain("android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK");
  });
});

// The patch is a real one: registered, present, touching exactly the eleven files the player needs, each place behind `showTrackButtons`.
describe("the expo-audio patch for next and previous", () => {
  const patch = readFileSync(join(ROOT, "patches/expo-audio@57.0.5.patch"), "utf8");
  const files = [...patch.matchAll(/^diff --git a\/(\S+) b\/\S+$/gm)].map((match) => match[1] ?? "");
  const section = (file: string): string => patch.split(/^diff --git /m).find((part) => part.startsWith(`a/${file} `)) ?? "";
  const kt = "android/src/main/java/expo/modules/audio/";

  it("is listed in patchedDependencies", () => {
    expect(readFileSync(join(ROOT, "pnpm-workspace.yaml"), "utf8")).toMatch(/^ {2}expo-audio@57\.0\.5: patches\/expo-audio@57\.0\.5\.patch$/m);
  });

  it("touches exactly the eleven files", () => {
    expect([...files].sort()).toEqual(
      [
        "src/AudioConstants.ts",
        "build/AudioConstants.d.ts",
        "src/AudioModule.types.ts",
        "build/AudioModule.types.d.ts",
        `${kt}AudioRecords.kt`,
        `${kt}AudioPlayer.kt`,
        `${kt}service/AudioMediaSessionCallback.kt`,
        `${kt}service/AudioControlsService.kt`,
        "ios/AudioRecords.swift",
        "ios/AudioPlayer.swift",
        "ios/MediaController.swift",
      ].sort(),
    );
  });

  it("carries the option in the types and records, the handlers behind it, and an emitter on each platform", () => {
    for (const file of ["src/AudioConstants.ts", "build/AudioConstants.d.ts", `${kt}AudioRecords.kt`, "ios/AudioRecords.swift"]) {
      expect(section(file)).toContain("showTrackButtons");
    }
    for (const file of [`${kt}service/AudioMediaSessionCallback.kt`, `${kt}service/AudioControlsService.kt`, "ios/MediaController.swift"]) {
      expect(section(file)).toContain("showTrackButtons");
    }
    expect(section(`${kt}AudioPlayer.kt`)).toContain("emitRemote");
    expect(section("ios/AudioPlayer.swift")).toContain("emitRemote");
    expect(section("src/AudioModule.types.ts")).toMatch(/remoteNext[\s\S]*remotePrevious/);
  });
});

// The photo roll at the top of the attach sheet reads the newest photos on the device. iOS says why in the app's words; Android asks for photos
// alone (READ_MEDIA_IMAGES), never the video or audio of the library, and never the right to write to storage.
describe("the photo roll in a phone build", () => {
  it.each(["ios", "android"] as const)("links expo-media-library into the %s build", (platform) => {
    expect(linked(platform)).toContain("expo-media-library");
  });

  it("says why on iOS in the app's words, and asks for photos alone on Android", () => {
    expect(plist.NSPhotoLibraryUsageDescription).toEqual(expect.stringMatching(/^Sylo shows your newest photos/));
    const asked = permissions.filter((each) => each["tools:node"] !== "remove").map((each) => each["android:name"]);
    expect(asked).toContain("android.permission.READ_MEDIA_IMAGES");
    for (const never of ["READ_MEDIA_VIDEO", "READ_MEDIA_AUDIO", "WRITE_EXTERNAL_STORAGE"]) {
      expect(asked).not.toContain(`android.permission.${never}`);
    }
  });
});

// Google Play refused a bundle that declared the photo and video permissions without a core-functionality declaration (EAS submission 404f69fc, HTTP
// 403, 2026-10-27). A store build declares none of them: Photos is the system's own picker, which needs no permission, and only the roll across the
// attach sheet used them. The other builds keep the roll.
describe("the permissions of a store build of Android", () => {
  const photoKinds = [
    "READ_MEDIA_IMAGES",
    "READ_MEDIA_VISUAL_USER_SELECTED",
    "READ_MEDIA_VIDEO",
    "READ_MEDIA_AUDIO",
    "READ_EXTERNAL_STORAGE",
    "WRITE_EXTERNAL_STORAGE",
  ];

  it("asks for no photo or video permission, whatever Android version", () => {
    const names = askedBy(storeResolved);
    for (const never of photoKinds) {
      expect(names, never).not.toContain(`android.permission.${never}`);
    }
  });

  it("strips the photo permissions from every library's manifest too, not just the app's own", () => {
    const stripped = declared(storeResolved)
      .filter((each) => each["tools:node"] === "remove")
      .map((each) => each["android:name"]);
    for (const gone of ["READ_MEDIA_IMAGES", "READ_MEDIA_VISUAL_USER_SELECTED", "READ_EXTERNAL_STORAGE", "WRITE_EXTERNAL_STORAGE"]) {
      expect(stripped, gone).toContain(`android.permission.${gone}`);
    }
  });

  it("asks for no launcher badge permission: nothing sets an app icon's dot", () => {
    expect(askedBy(storeResolved).filter((name) => /badge|launcher/i.test(name))).toEqual([]);
  });

  it("keeps what the app uses: camera, microphone, biometrics, network and vibration", () => {
    const names = askedBy(storeResolved);
    for (const kept of ["CAMERA", "RECORD_AUDIO", "MODIFY_AUDIO_SETTINGS", "USE_BIOMETRIC", "ACCESS_NETWORK_STATE", "INTERNET", "VIBRATE"]) {
      expect(names, kept).toContain(`android.permission.${kept}`);
    }
  });

  it("changes only Android's photo, badge and background-playback permissions from a build that is not for a store", () => {
    // a build that is not for a store still asks for the photo roll's permission, so "block everything" cannot pass here
    expect(askedBy(resolved)).toContain("android.permission.READ_MEDIA_IMAGES");
    const only = askedBy(resolved).filter((name) => !askedBy(storeResolved).includes(name));
    // background playback (Music) adds the foreground service pair in a testing build only
    expect(only.filter((name) => !/READ_MEDIA_|READ_EXTERNAL_STORAGE|badge|launcher|FOREGROUND_SERVICE(_MEDIA_PLAYBACK)?$/i.test(name))).toEqual([]);
  });
});

// Expo's template asks to draw over other apps; nothing here does, and a build that holds it could float something over any surface.
describe("drawing over other apps", () => {
  it("is never asked for on Android", () => {
    const asked = permissions.filter((each) => each["tools:node"] !== "remove").map((each) => each["android:name"]);
    expect(asked).not.toContain("android.permission.SYSTEM_ALERT_WINDOW");
    // the template's line is only stripped when the config names it, so the strip has to be there
    expect(permissions).toContainEqual({ "android:name": "android.permission.SYSTEM_ALERT_WINDOW", "tools:node": "remove" });
  });
});

describe("Face ID in a phone build", () => {
  it("says why in the key module's words, over the default expo-local-authentication's plugin writes first", () => {
    expect(plist.NSFaceIDUsageDescription).toEqual(expect.stringMatching(/^Sylo checks it's you with Face ID/));
  });
});

// A library's plugin writes a reason of its own ("Allow $(PRODUCT_NAME) to ...") for every protected API its native code links, used here or not.
// The build answers for each one, so each is the app's own sentence: what it does with that access, or that it never does the wider thing.
describe("every reason an iPhone build gives", () => {
  const reasons = (config: Introspected): [string, unknown][] =>
    Object.entries(config._internal.modResults.ios.infoPlist).filter(([key]) => key.endsWith("UsageDescription"));

  it.each([
    ["a build that is not for a store", resolved],
    ["a store build", storeResolved],
  ])("is the app's own in %s, never a library's default", (_name, config) => {
    expect(reasons(config).length).toBeGreaterThanOrEqual(9);
    for (const [key, reason] of reasons(config)) {
      expect(reason, key).toEqual(expect.stringMatching(/^Sylo [a-z]/));
      expect(reason, key).not.toEqual(expect.stringContaining("PRODUCT_NAME"));
    }
  });
});

// The browser view's video on phones: WebRTC links with no config plugin, since it only receives. Expo's plugin for it would add camera and
// microphone reasons in its own words and Android's camera, audio and Bluetooth permissions; WebRTC's network monitor needs only
// ACCESS_NETWORK_STATE. The microphone reason iOS needs for its linked APIs is the app's own, above; RECORD_AUDIO and MODIFY_AUDIO_SETTINGS are the voice messages' (expo-audio).
describe("WebRTC in a phone build", () => {
  it.each(["ios", "android"] as const)(
    "links into the %s build",
    (platform) => {
      expect(linkedLibraries(platform)).toContain("react-native-webrtc");
      // Each resolve spawns Expo's autolinking, which a loaded CI runner took over 5 s to run where a laptop takes 0.3 s.
    },
    30_000,
  );

  it("adds only the network state permission on Android, and no reason of its own on iOS", () => {
    const names = permissions.filter((each) => each["tools:node"] !== "remove").map((each) => each["android:name"]);
    expect(names).toContain("android.permission.ACCESS_NETWORK_STATE");
    for (const added of ["BLUETOOTH", "WAKE_LOCK"]) {
      expect(names).not.toContain(`android.permission.${added}`);
    }
    expect(plugins.flat()).not.toContain("@config-plugins/react-native-webrtc");
    expect(plist.NSMicrophoneUsageDescription).toBe(camera?.[1].microphonePermission);
  });
});

// In-app purchase on the iPhone (expo-iap): linked into the iOS build alone, and its config plugin is not listed, as the plugin's options are what
// set the hosted verifier's key, Onside's store and Apple's external-purchase entitlements. tools/src/expo-iap-fence.test.ts holds the rest.
describe("the purchase library in a phone build", () => {
  it("links into the iOS build and not Android's", () => {
    expect(linked("ios")).toContain("expo-iap");
    expect(linked("android")).not.toContain("expo-iap");
  }, 30_000);

  it.each([
    ["a build that is not for a store", resolved],
    ["a store build", storeResolved],
  ])("has none of the plugin's key, Onside or external purchases in %s", (_name, config) => {
    const names = (config.plugins ?? []).map((plugin) => (typeof plugin === "string" ? plugin : plugin[0]));
    expect(names).toContain("expo-router");
    expect(names.filter((name) => name === "expo-iap" || name.startsWith("expo-iap/"))).toEqual([]);
    // The plugin records itself under the package's name however it is listed (a path to its app.plugin.js included), as every run-once plugin does.
    const history = Object.keys(config._internal.pluginHistory ?? {});
    expect(history).toContain("expo-camera");
    expect(history).not.toContain("expo-iap");
    expect(config.extra).not.toHaveProperty("iapkitApiKey");
    expect(config.ios).not.toHaveProperty("onside");
    const info = config._internal.modResults.ios.infoPlist;
    expect(Object.keys(info).filter((key) => key === "dev.hyo.openiap.PROVIDER" || key.startsWith("SKExternalPurchase"))).toEqual([]);
    // biome-ignore lint/style/useNamingConvention: Info.plist's own key, as Apple names it.
    const urlTypes = (info.CFBundleURLTypes ?? []) as readonly { readonly CFBundleURLSchemes?: readonly string[] }[];
    const schemes = [...((info.LSApplicationQueriesSchemes ?? []) as readonly string[]), ...urlTypes.flatMap((type) => type.CFBundleURLSchemes ?? [])];
    expect(schemes.length).toBeGreaterThan(0);
    expect(schemes.filter((scheme) => /onside/i.test(scheme))).toEqual([]);
    const entitlements = Object.keys(config._internal.modResults.ios.entitlements ?? {});
    expect(entitlements).toContain("com.apple.developer.associated-domains");
    expect(entitlements.filter((key) => key.startsWith("com.apple.developer.storekit.external-purchase"))).toEqual([]);
  });
});

// A Map card draws Apple's maps on iOS and MapLibre on our own tiles on Android. Each platform links only its own, so Google's Play services map SDK (which react-native-maps
// brings to Android) never reaches a Sylo build: no Google key, no usage reports.
describe("the map libraries in a phone build", () => {
  it("links Apple's maps on iOS and MapLibre on Android, and neither on the other", () => {
    // Resolve once per platform: each one spawns Expo's autolinking, which a loaded CI runner took over 5 s to run four times where a laptop takes 0.3 s.
    const ios = linkedLibraries("ios");
    const android = linkedLibraries("android");
    expect(ios).toContain("react-native-maps");
    expect(ios).not.toContain("@maplibre/maplibre-react-native");
    expect(android).toContain("@maplibre/maplibre-react-native");
    expect(android).not.toContain("react-native-maps");
  }, 30_000);
});
