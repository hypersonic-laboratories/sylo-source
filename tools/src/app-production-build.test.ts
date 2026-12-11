import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PRODUCTION_LINK_HOST,
  STAGING_DOWNLOAD_PAGE,
  STAGING_EDGE_CONNECT,
  STAGING_KEY_PAGE,
  STAGING_LINK_HOST,
  STAGING_PASSKEY_DOMAIN,
} from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";

// Production's store build of the phone app: its EAS profile (apps/app/eas.production.json) and the app config a build under it resolves to.
// Beside it, staging's builds as they were: eas.json is one of the files every build's native fingerprint is made from, so it is held to its
// bytes, and a staging build's config still reads staging's own settings.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const APP = join(ROOT, "apps/app");
const EXPO_CLI = join(APP, "node_modules/expo/bin/cli");
const APP_ID = "im.sylo.app";

type Json = { readonly [key: string]: unknown };
type Named = { readonly [name: string]: Json | undefined };
type EasConfig = { readonly cli: Json; readonly build: Named; readonly submit: Named };

const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");
const stagingText = read("apps/app/eas.json");
const productionText = read("apps/app/eas.production.json");
const staging = JSON.parse(stagingText) as EasConfig;
const production = JSON.parse(productionText) as EasConfig;

/**
 * eas.json's bytes (with LF line ends, as the repository keeps it). A change to the file changes the native fingerprint of every staging,
 * TestFlight, Play and review build, so updates reach no installed build until new ones are made: change it only when that is meant, and then
 * this digest with it.
 */
// biome-ignore lint/security/noSecrets: a SHA-256 digest of a file in this repository.
const EAS_JSON_SHA256 = "e9803d3aa21ec71dfe70a3de12df39ff9cbdb0352215202f3314bf41fcec9aad";

/** The settings a production profile may hand its build, and no other: none names an address, a variant or a switch to test with. */
const PRODUCTION_ENV = {
  EXPO_NO_TELEMETRY: "1",
  DISABLE_EAS_ANALYTICS: "1",
  SYLO_APP_PROFILE: "production",
  EXPO_PUBLIC_SYLO_ENV: "production",
  EXPO_PUBLIC_SYLO_STORE: "1",
  SOURCEMAP_FILE: "dist/embedded/main.jsbundle.map",
  COMPOSE_SOURCEMAP_PATH: "scripts/compose-source-maps.mjs",
} as const;

/** What a profile of production's would have to hold to reach staging, a dev build or a test switch: each refused by `foreignIn`. */
const STAGING_NAMES: readonly string[] = [
  "staging",
  STAGING_LINK_HOST,
  STAGING_KEY_PAGE,
  STAGING_PASSKEY_DOMAIN,
  new URL(STAGING_EDGE_CONNECT).host,
  new URL(STAGING_DOWNLOAD_PAGE).host,
];
const FOREIGN_SETTINGS =
  /^(EXPO_PUBLIC_(API_URL|EDGE_URL|SYLO_WEB_COMPANION|KEYRELEASE_KEY_SET|PHONE_STEP|SYLO_CALLS|POD_BUNDLES|SYLO_MOCK|SYLO_DEV_.*)|SYLO_APP_(VARIANT|OWNER|UPDATE_CHANNEL)|SYLO_DEV_.*)$/;

/** What in an EAS config's text or a profile's env a production build may not carry, each named; none when it is clean. */
function foreignIn(text: string, env: Readonly<Record<string, string>>): string[] {
  const lower = text.toLowerCase();
  return [
    ...STAGING_NAMES.filter((name) => lower.includes(name.toLowerCase())).map((name) => `names ${name}`),
    ...Object.keys(env)
      .filter((name) => FOREIGN_SETTINGS.test(name))
      .map((name) => `sets ${name}`),
    ...Object.entries(env)
      .filter(([, value]) => /:\/\/|sylo\.im/.test(value))
      .map(([name]) => `${name} holds an address`),
    ...(/"(channel|extends)"\s*:/.test(text) ? ["follows an update channel or extends another profile"] : []),
  ];
}

interface Resolved {
  readonly name: string;
  readonly scheme: string;
  readonly owner?: string;
  readonly icon?: string;
  readonly runtimeVersion?: unknown;
  readonly updates?: Json;
  readonly ios: {
    readonly bundleIdentifier: string;
    readonly icon?: unknown;
    readonly supportsTablet?: boolean;
    readonly associatedDomains?: string[];
    readonly entitlements?: Json;
    readonly config?: Json;
    readonly infoPlist?: Json;
  };
  readonly android: {
    readonly package: string;
    readonly adaptiveIcon?: Json;
    readonly googleServicesFile?: string;
    readonly intentFilters?: { readonly data: { readonly host: string }[] }[];
  };
  readonly plugins: readonly unknown[];
}

type AppJson = { readonly expo: { readonly icon: string; readonly ios: { readonly icon: unknown }; readonly android: { readonly adaptiveIcon: Json } } };
const appJson = (JSON.parse(read("apps/app/app.json")) as AppJson).expo;

/** The icons a resolved config gives a build: the one Expo falls back to, the iPhone's appearances, and Android's adaptive layers. */
const iconsIn = (resolved: Pick<Resolved, "icon" | "ios" | "android"> | AppJson["expo"]): unknown[] => [
  resolved.icon,
  resolved.ios.icon,
  resolved.android.adaptiveIcon,
];

/** A channel's icons (tools/make-logo.py draws them) over production's adaptive background and monochrome layers. */
const channelIcons = (channel: string): unknown[] => [
  `./assets/images/channels/${channel}/icon.png`,
  { light: `./assets/images/channels/${channel}/ios-icon-light.png`, dark: `./assets/images/channels/${channel}/ios-icon-dark.png` },
  { ...appJson.android.adaptiveIcon, foregroundImage: `./assets/images/channels/${channel}/android-icon-foreground.png` },
];

/** The app's config as Expo resolves it for a build with these settings: `public` as the build reads it, `introspect` with every plugin applied. */
function config(type: "public" | "introspect", env: Readonly<Record<string, string>>): { readonly config: Resolved; readonly text: string } {
  const result = spawnSync(process.execPath, [EXPO_CLI, "config", "--type", type, "--json"], {
    cwd: APP,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: {
      ...process.env,
      SYLO_APP_PROFILE: "",
      SYLO_APP_VARIANT: "",
      SYLO_APP_OWNER: "",
      SYLO_APP_UPDATE_CHANNEL: "",
      SYLO_DEV_UPDATES_URL: "",
      SYLO_DEV_BUILD: "",
      EXPO_PUBLIC_SYLO_STORE: "",
      GOOGLE_SERVICES_JSON: "",
      PRODUCTION_GOOGLE_SERVICES_JSON: "",
      EXPO_PUBLIC_SYLO_API_URL: "",
      EXPO_PUBLIC_SYLO_PROBE: "",
      EXPO_PUBLIC_SYLO_PERF_BUSY: "",
      EXPO_NO_DOTENV: "1",
      EXPO_NO_TELEMETRY: "1",
      ...env,
    },
  });
  if (result.status !== 0) {
    throw new Error(`expo config failed: ${result.stderr}`);
  }
  return { config: JSON.parse(result.stdout) as Resolved, text: result.stdout };
}

const pluginOptions = (resolved: Resolved, name: string): unknown =>
  resolved.plugins.filter((plugin): plugin is [string, unknown] => Array.isArray(plugin) && plugin[0] === name).map((plugin) => plugin[1]);

describe("staging's build profiles, beside production's", () => {
  it("are byte for byte what they were: eas.json is part of every build's native fingerprint", () => {
    expect(createHash("sha256").update(stagingText.replaceAll("\r\n", "\n")).digest("hex")).toBe(EAS_JSON_SHA256);
  });

  it("hold no production profile, and none of them builds for production", () => {
    expect(Object.keys(staging.build)).toEqual(["base", "staging", "testflight", "play", "review", "sylo-dev"]);
    expect(Object.keys(staging.submit)).toEqual(["testflight", "play", "review"]);
    for (const [name, profile] of Object.entries(staging.build)) {
      const env = (profile?.env ?? {}) as Record<string, string | undefined>;
      expect(env.SYLO_APP_PROFILE ?? "staging", name).toBe("staging");
      expect(env.EXPO_PUBLIC_SYLO_ENV ?? "staging", name).toBe("staging");
    }
  });

  it("still resolve to staging's config: its update channel's server, a fingerprint runtime version, and its own Firebase file", () => {
    const { config: resolved } = config("public", {
      SYLO_APP_PROFILE: "staging",
      GOOGLE_SERVICES_JSON: "staging.json",
      PRODUCTION_GOOGLE_SERVICES_JSON: "production.json",
    });
    expect(resolved.updates?.url).toMatch(/^https:\/\/u\.expo\.dev\//);
    expect(resolved.runtimeVersion).toEqual({ policy: "fingerprint" });
    expect(resolved.android.googleServicesFile).toBe("staging.json");
    expect(resolved.ios.associatedDomains).toEqual([`applinks:${STAGING_LINK_HOST}`]);
    expect(pluginOptions(resolved, "expo-notifications")).toEqual([{ mode: "production", defaultChannel: "default" }]);
    expect(pluginOptions(resolved, "./modules/sylo-keys/app.plugin.js")).toEqual([{ softwareFallback: true }]);
  }, 60_000);
});

describe("production's build profile", () => {
  const profile = production.build.production ?? {};

  it("is the one profile of its file, a store build of both platforms that takes the next build number and follows no update channel", () => {
    expect(Object.keys(production.build)).toEqual(["production"]);
    expect(production.cli).toEqual(staging.cli);
    expect(profile).toEqual({
      node: staging.build.base?.node,
      pnpm: staging.build.base?.pnpm,
      distribution: "store",
      environment: "production",
      autoIncrement: true,
      env: PRODUCTION_ENV,
      android: { buildType: "app-bundle" },
    });
    expect(profile.channel).toBeUndefined();
    expect(profile.extends).toBeUndefined();
  });

  it("goes to the App Store Connect app and the Play app of production's id, and is offered to no Play tester by the upload", () => {
    // Production's own App Store Connect app, which staging's builds are no longer submitted to (they have an app of their own, below).
    expect(production.submit).toEqual({
      production: { ios: { ascAppId: "6820082193" }, android: { track: "internal", releaseStatus: "draft" } },
    });
    expect(production.submit.production?.ios).not.toEqual(staging.submit.testflight?.ios);
  });

  it("names no staging host, no dev variant and no switch to test with", () => {
    expect(foreignIn(productionText, profile.env as Record<string, string>)).toEqual([]);
  });

  it("would be refused for each thing a production profile may not carry", () => {
    const withEnv = (extra: Record<string, string>) => foreignIn(JSON.stringify({ env: extra }), { ...PRODUCTION_ENV, ...extra });
    expect(withEnv({ EXPO_PUBLIC_SYLO_ENV: "staging" })).toEqual(["names staging"]);
    expect(withEnv({ EXPO_PUBLIC_EDGE_URL: STAGING_EDGE_CONNECT })).not.toEqual([]);
    expect(withEnv({ EXPO_PUBLIC_API_URL: "https://api.example.com" })).toEqual(["sets EXPO_PUBLIC_API_URL", "EXPO_PUBLIC_API_URL holds an address"]);
    expect(withEnv({ EXPO_PUBLIC_SYLO_WEB_COMPANION: "1" })).toEqual(["sets EXPO_PUBLIC_SYLO_WEB_COMPANION"]);
    expect(withEnv({ SYLO_APP_VARIANT: "dev" })).toEqual(["sets SYLO_APP_VARIANT"]);
    expect(withEnv({ SYLO_DEV_UPDATES_URL: "x" })).toEqual(["sets SYLO_DEV_UPDATES_URL"]);
    expect(withEnv({ EXPO_PUBLIC_SYLO_CALLS: "on" })).toEqual(["sets EXPO_PUBLIC_SYLO_CALLS"]);
    expect(foreignIn(`{"host":"${STAGING_LINK_HOST}"}`, {})).not.toEqual([]);
    expect(foreignIn('{"channel": "production"}', {})).toEqual(["follows an update channel or extends another profile"]);
    expect(foreignIn('{"extends":"base"}', {})).toEqual(["follows an update channel or extends another profile"]);
  });
});

describe("the app a production build is", () => {
  const settings = { SYLO_APP_PROFILE: "production", EXPO_PUBLIC_SYLO_ENV: "production", EXPO_PUBLIC_SYLO_STORE: "1" };

  it("has updates off, with no update server, channel or runtime version to match one against", () => {
    const { config: resolved, text } = config("public", settings);
    expect(resolved.updates).toEqual({ enabled: false });
    expect(resolved.runtimeVersion).toBeUndefined();
    expect(text).not.toContain("u.expo.dev");
    expect(text).not.toContain("expo-channel-name");
  }, 60_000);

  it("is production's own app: its id, name, scheme and link host, an iPhone-only store build, and nothing of staging's", () => {
    const { config: resolved, text } = config("public", settings);
    expect([resolved.name, resolved.scheme, resolved.ios.bundleIdentifier, resolved.android.package]).toEqual(["Sylo", "sylo", APP_ID, APP_ID]);
    expect(resolved.ios.associatedDomains).toEqual([`applinks:${PRODUCTION_LINK_HOST}`]);
    expect(resolved.android.intentFilters?.flatMap((filter) => filter.data.map((data) => data.host))).toEqual(Array(3).fill(PRODUCTION_LINK_HOST));
    expect(resolved.ios.supportsTablet).toBe(false);
    expect(pluginOptions(resolved, "./modules/sylo-keys/app.plugin.js")).toEqual([{ softwareFallback: false }]);
    expect(pluginOptions(resolved, "./modules/sylo-updater/app.plugin.js")).toEqual([{ enabled: false }]);
    expect(text.toLowerCase()).not.toContain("staging");
  }, 60_000);

  it("wears app.json's own icons, which no other build's config sets over", () => {
    const { config: resolved, text } = config("public", settings);
    expect(iconsIn(resolved)).toEqual(iconsIn(appJson));
    expect(iconsIn(appJson)).toEqual([
      "./assets/images/icon.png",
      { light: "./assets/images/ios-icon-light.png", dark: "./assets/images/ios-icon-dark.png" },
      {
        foregroundImage: "./assets/images/android-icon-foreground.png",
        monochromeImage: "./assets/images/android-icon-monochrome.png",
        backgroundImage: "./assets/images/android-icon-background.png",
      },
    ]);
    expect(text).not.toContain("/channels/");
  }, 60_000);

  it("reads its Firebase file under production's own name alone, never the one staging's builds read", () => {
    expect(config("public", { ...settings, GOOGLE_SERVICES_JSON: "staging.json" }).config.android.googleServicesFile).toBeUndefined();
    const both = { ...settings, GOOGLE_SERVICES_JSON: "staging.json", PRODUCTION_GOOGLE_SERVICES_JSON: "production.json" };
    expect(config("public", both).config.android.googleServicesFile).toBe("production.json");
  }, 60_000);

  it("is signed for APNs's production environment and built with updates switched off, once every plugin has run", () => {
    const { config: resolved, text } = config("introspect", settings);
    expect(resolved.ios.entitlements?.["aps-environment"]).toBe("production");
    expect(resolved.ios.entitlements?.["com.apple.developer.associated-domains"]).toEqual([`applinks:${PRODUCTION_LINK_HOST}`]);
    expect(text).toContain('{"android:name":"expo.modules.updates.ENABLED","android:value":"false"}');
    expect(text).not.toContain("expo.modules.updates.EXPO_UPDATE_URL");
    expect(text).not.toContain("u.expo.dev");
    expect(text.toLowerCase()).not.toContain("staging");
  }, 120_000);

  it("does not resolve with a second backend address or a test probe in its environment, as EAS's own environment could hold one", () => {
    for (const name of ["EXPO_PUBLIC_SYLO_API_URL", "EXPO_PUBLIC_SYLO_PROBE", "EXPO_PUBLIC_SYLO_PERF_BUSY"]) {
      expect(() => config("public", { ...settings, [name]: "1" }), name).toThrow(`A production build takes no ${name}`);
      expect(config("public", { SYLO_APP_PROFILE: "staging", [name]: "1" }).config.name, name).toBe("Sylo Staging");
    }
  }, 120_000);
});

describe("where each environment's iPhone builds are submitted", () => {
  const appOf = (profile: Json | undefined): unknown => (profile?.ios as Json | undefined)?.ascAppId;

  it("is staging's own App Store Connect app for its TestFlight and review builds, and never production's", () => {
    expect([appOf(staging.submit.testflight), appOf(staging.submit.review)]).toEqual(["6839401012", "6839401012"]);
    expect(appOf(production.submit.production)).toBe("6820082193");
    expect(stagingText).not.toContain(String(appOf(production.submit.production)));
  });
});

describe("the app a staging build is", () => {
  const StagingId = "im.sylo.app.staging";
  const identity = (resolved: Resolved): string[] => [resolved.name, resolved.scheme, resolved.ios.bundleIdentifier, resolved.android.package];

  it("is its own app beside production's, under every staging profile's settings: its id, name and scheme, on staging's link host", () => {
    for (const store of [{}, { EXPO_PUBLIC_SYLO_STORE: "1" }]) {
      const { config: resolved } = config("public", { SYLO_APP_PROFILE: "staging", EXPO_PUBLIC_SYLO_ENV: "staging", ...store });
      expect(identity(resolved)).toEqual(["Sylo Staging", "sylo-staging", StagingId, StagingId]);
      expect(resolved.ios.associatedDomains).toEqual([`applinks:${STAGING_LINK_HOST}`]);
      expect(pluginOptions(resolved, "./modules/sylo-notify/app.plugin.js")).toEqual([{ scheme: "sylo-staging" }]);
    }
  }, 120_000);

  it("gives way to Sylo Dev and to a person's own build, which keep their own identities under staging's profile", () => {
    const under = { SYLO_APP_PROFILE: "staging", EXPO_PUBLIC_SYLO_ENV: "staging" };
    expect(identity(config("public", { ...under, SYLO_APP_VARIANT: "dev" }).config)).toEqual(["Sylo Dev", "sylo-dev", `${APP_ID}.dev`, `${APP_ID}.dev`]);
    const own = config("public", { ...under, SYLO_APP_VARIANT: "owner", SYLO_APP_OWNER: "ada" }).config;
    expect(identity(own)).toEqual(["Sylo Ada", "sylo-ada", `${APP_ID}.ada`, `${APP_ID}.ada`]);
  }, 120_000);

  it("leaves a build with no profile as app.json has it, which is production's identity", () => {
    expect(identity(config("public", {}).config)).toEqual(["Sylo", "sylo", APP_ID, APP_ID]);
  }, 60_000);

  it("wears staging's icons under every staging profile's settings, and Sylo Dev and a person's own build wear dev's", () => {
    const under = { SYLO_APP_PROFILE: "staging", EXPO_PUBLIC_SYLO_ENV: "staging" };
    for (const store of [{}, { EXPO_PUBLIC_SYLO_STORE: "1" }]) {
      expect(iconsIn(config("public", { ...under, ...store }).config)).toEqual(channelIcons("staging"));
    }
    expect(iconsIn(config("public", { ...under, SYLO_APP_VARIANT: "dev" }).config)).toEqual(channelIcons("dev"));
    expect(iconsIn(config("public", { ...under, SYLO_APP_VARIANT: "owner", SYLO_APP_OWNER: "ada" }).config)).toEqual(channelIcons("dev"));
  }, 120_000);

  it("leaves a build with no profile with app.json's icons", () => {
    expect(iconsIn(config("public", {}).config)).toEqual(iconsIn(appJson));
  }, 60_000);

  it("names its notice extension, keychain group and tap scheme after its own id, once every plugin has run", () => {
    const { config: resolved, text } = config("introspect", { SYLO_APP_PROFILE: "staging", EXPO_PUBLIC_SYLO_ENV: "staging" });
    expect(resolved.ios.entitlements?.["keychain-access-groups"]).toEqual([`$(AppIdentifierPrefix)${StagingId}`, `$(AppIdentifierPrefix)${StagingId}.notice`]);
    expect(resolved.ios.entitlements?.["com.apple.developer.associated-domains"]).toEqual([`applinks:${STAGING_LINK_HOST}`]);
    expect(text).toContain('{"android:name":"im.sylo.notify.SCHEME","android:value":"sylo-staging"}');
    expect(text).toContain(`${StagingId}.NoticeService`);
    expect(text).not.toContain(`"${APP_ID}.NoticeService"`);
  }, 120_000);

  it("answers Apple's export compliance question in its Info.plist, as false, for staging's app and production's store build alone", () => {
    const under = { SYLO_APP_PROFILE: "staging", EXPO_PUBLIC_SYLO_ENV: "staging" };
    for (const store of [{}, { EXPO_PUBLIC_SYLO_STORE: "1" }]) {
      const { config: resolved } = config("introspect", { ...under, ...store });
      expect(resolved.ios.config).toEqual({ usesNonExemptEncryption: false });
      expect(resolved.ios.infoPlist?.ITSAppUsesNonExemptEncryption).toBe(false);
    }
    const shipped = config("introspect", { SYLO_APP_PROFILE: "production", EXPO_PUBLIC_SYLO_ENV: "production", EXPO_PUBLIC_SYLO_STORE: "1" });
    expect(shipped.config.ios.config).toEqual({ usesNonExemptEncryption: false });
    expect(shipped.config.ios.infoPlist?.ITSAppUsesNonExemptEncryption).toBe(false);
    // Production's profile without the store setting, or under a variant, is not the store build.
    const underProduction = { SYLO_APP_PROFILE: "production", EXPO_PUBLIC_SYLO_ENV: "production" };
    const notStore = [
      underProduction,
      { ...underProduction, EXPO_PUBLIC_SYLO_STORE: "1", SYLO_APP_VARIANT: "dev" },
      { ...underProduction, EXPO_PUBLIC_SYLO_STORE: "1", SYLO_APP_VARIANT: "owner", SYLO_APP_OWNER: "ada" },
    ];
    // A person's own build named `staging` has staging's id, and is still not staging's app.
    const named = { ...under, SYLO_APP_VARIANT: "owner", SYLO_APP_OWNER: "staging" };
    expect(config("public", named).config.ios.bundleIdentifier).toBe(StagingId);
    const others = [{ ...under, SYLO_APP_VARIANT: "dev" }, { ...under, SYLO_APP_VARIANT: "owner", SYLO_APP_OWNER: "ada" }, named, {}];
    for (const text of [...others, ...notStore].map((settings) => config("introspect", settings).text)) {
      expect(text).not.toContain("NonExemptEncryption");
    }
  }, 240_000);
});
