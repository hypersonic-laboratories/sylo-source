import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The app's phone builds as apps/app's Expo and EAS configs make them: one app id on both platforms for production (app.json) and another for
// staging's builds (app.config.ts), the icons each wears, and the kind of build and the store each profile is for.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const APP_ID = "im.sylo.app";
const STAGING_APP_ID = "im.sylo.app.staging";

type Json = { readonly [key: string]: unknown };
type Profile = Json & {
  readonly extends?: string;
  readonly distribution?: string;
  readonly channel?: string;
  readonly environment?: string;
  readonly autoIncrement?: boolean | string;
  readonly env?: Readonly<Record<string, string>>;
  readonly android?: { readonly buildType?: string };
};
type EasConfig = {
  readonly cli: { readonly appVersionSource?: string };
  readonly build: Readonly<Record<string, Profile>>;
  readonly submit: Readonly<Record<string, { readonly android?: Json; readonly ios?: Json }>>;
};
type AppConfig = {
  readonly expo: {
    readonly icon: string;
    readonly ios: { readonly bundleIdentifier: string; readonly icon: { readonly light: string; readonly dark: string } };
    readonly android: { readonly package: string; readonly adaptiveIcon: { readonly foregroundImage: string } };
  };
};

type Identity = { readonly name?: string; readonly scheme?: string; readonly id?: string };
type Icons = { readonly icon: string; readonly iosLight: string; readonly iosDark: string; readonly androidForeground: string };
/** What apps/app/app.config.ts exports of a build's identity and icons; imported by path, as it is outside this project. */
type IdentityModule = {
  readonly STAGING_IDENTITY: Identity;
  readonly ownerOf: (variant: string | undefined, name: string | undefined) => Identity | undefined;
  readonly identityOf: (profile: "staging" | undefined, isDevVariant: boolean, owner: Identity | undefined) => Identity;
  readonly iconsOf: (profile: "staging" | undefined, isDevVariant: boolean, owner: Identity | undefined) => Icons | undefined;
};

const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");
const eas = JSON.parse(read("apps/app/eas.json")) as EasConfig;
const app = JSON.parse(read("apps/app/app.json")) as AppConfig;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

/** Objects merged member by member, as EAS merges a profile's env and platform settings over what it extends; anything else replaced. */
function merge(base: Json, over: Json): Json {
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(over)) {
    const inherited = merged[key];
    merged[key] = isObject(inherited) && isObject(value) ? merge(inherited, value) : value;
  }
  return merged;
}

/** A build profile with the profiles it extends merged in. */
function profile(name: string): Profile {
  const own = eas.build[name];
  if (own === undefined) {
    throw new Error(`eas.json has no build profile ${name}`);
  }
  const { extends: parent, ...rest } = own;
  return (parent === undefined ? rest : merge(profile(parent), rest)) as Profile;
}

describe("the app's phone builds", () => {
  it("build both platforms as one app id, the one Play and App Store Connect know", () => {
    expect(app.expo.ios.bundleIdentifier).toBe(APP_ID);
    expect(app.expo.android.package).toBe(APP_ID);
  });

  it("build staging's profiles as an app of their own, which Sylo Dev and a person's own build come before", async () => {
    const { identityOf, ownerOf, STAGING_IDENTITY } = (await import(new URL("../../apps/app/app.config.ts", import.meta.url).href)) as IdentityModule;
    expect(STAGING_IDENTITY).toEqual({ name: "Sylo Staging", scheme: "sylo-staging", id: STAGING_APP_ID });
    expect(identityOf("staging", false, undefined)).toEqual(STAGING_IDENTITY);
    expect(identityOf(undefined, false, undefined)).toEqual({});
    expect(identityOf("staging", true, undefined).id).toBe(`${APP_ID}.dev`);
    expect(identityOf("staging", true, ownerOf("owner", "ada")).id).toBe(`${APP_ID}.ada`);
    for (const name of ["staging", "testflight", "play", "review"]) {
      expect(profile(name).env?.SYLO_APP_PROFILE, name).toBe("staging");
      expect(profile(name).env?.SYLO_APP_VARIANT, name).toBeUndefined();
    }
  });

  it("wear their channel's icons: staging's builds staging's, Sylo Dev and a person's own build dev's, whatever profile they are under", async () => {
    const { iconsOf, ownerOf } = (await import(new URL("../../apps/app/app.config.ts", import.meta.url).href)) as IdentityModule;
    const channel = (name: string): Icons => ({
      icon: `./assets/images/channels/${name}/icon.png`,
      iosLight: `./assets/images/channels/${name}/ios-icon-light.png`,
      iosDark: `./assets/images/channels/${name}/ios-icon-dark.png`,
      androidForeground: `./assets/images/channels/${name}/android-icon-foreground.png`,
    });
    expect(iconsOf("staging", false, undefined)).toEqual(channel("staging"));
    expect(iconsOf("staging", true, undefined)).toEqual(channel("dev"));
    expect(iconsOf(undefined, true, undefined)).toEqual(channel("dev"));
    expect(iconsOf("staging", false, ownerOf("owner", "ada"))).toEqual(channel("dev"));
    expect(iconsOf(undefined, false, ownerOf("owner", "ada"))).toEqual(channel("dev"));
  });

  it("leave production's build and a local one with app.json's icons, as the config sets none over them", async () => {
    const { iconsOf, ownerOf } = (await import(new URL("../../apps/app/app.config.ts", import.meta.url).href)) as IdentityModule;
    expect(iconsOf(undefined, false, undefined)).toBeUndefined();
    expect(iconsOf(undefined, false, ownerOf("owner", "Not A Label"))).toBeUndefined();
  });

  it("name only icons in the repository, each a 1024 px PNG of its own beside production's", async () => {
    const { iconsOf, ownerOf } = (await import(new URL("../../apps/app/app.config.ts", import.meta.url).href)) as IdentityModule;
    const production: Icons = {
      icon: app.expo.icon,
      iosLight: app.expo.ios.icon.light,
      iosDark: app.expo.ios.icon.dark,
      androidForeground: app.expo.android.adaptiveIcon.foregroundImage,
    };
    const builds = [iconsOf("staging", false, undefined), iconsOf(undefined, true, undefined), iconsOf("staging", false, ownerOf("owner", "ada"))];
    for (const icons of builds) {
      expect(icons).toBeDefined();
      for (const key of Object.keys(production) as (keyof Icons)[]) {
        const path = icons?.[key] ?? "";
        expect(existsSync(join(ROOT, "apps/app", path)), path).toBe(true);
        const bytes = readFileSync(join(ROOT, "apps/app", path));
        expect(bytes.subarray(0, 8).toString("hex"), path).toBe("89504e470d0a1a0a");
        expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], path).toEqual([1024, 1024]);
        expect(bytes.equals(readFileSync(join(ROOT, "apps/app", production[key]))), path).toBe(false);
      }
    }
  });

  it("take their build numbers from EAS, which keeps them per app id", () => {
    expect(eas.cli.appVersionSource).toBe("remote");
  });

  it("build staging as an APK installed from a link, and Play's as an App Bundle for the store, each taking the next version code", () => {
    const staging = profile("staging");
    expect(staging.distribution).toBe("internal");
    expect(staging.android?.buildType).toBe("apk");
    expect(staging.autoIncrement ?? false).toBe(false);
    const play = profile("play");
    expect(play.distribution).toBe("store");
    expect(play.android?.buildType).toBe("app-bundle");
    expect(play.autoIncrement).toBe(true);
    expect(profile("testflight")).toMatchObject({ distribution: "store", autoIncrement: true });
  });

  it("give store builds staging's backend and update channel, as every phone build talks to staging for now", () => {
    const staging = profile("staging");
    for (const name of ["testflight", "play"]) {
      const store = profile(name);
      expect(store.channel, name).toBe(staging.channel);
      expect(store.environment, name).toBe(staging.environment);
      expect(store.env, name).toEqual({ ...staging.env, EXPO_PUBLIC_SYLO_STORE: "1" });
    }
  });

  it("mark every store build, and no other, so the app shows them no Hub (staging's seed is signed by a key kept on a maintainer's Mac)", () => {
    for (const name of ["testflight", "play", "review"]) {
      expect(profile(name).env?.EXPO_PUBLIC_SYLO_STORE, name).toBe("1");
    }
    for (const name of ["base", "staging"]) {
      expect(profile(name).env?.EXPO_PUBLIC_SYLO_STORE, name).toBeUndefined();
    }
  });

  it("submit Play builds to internal testing alone, with the key EAS holds rather than a file", () => {
    expect(eas.submit.play).toEqual({ android: { track: "internal", releaseStatus: "completed" } });
    for (const [name, submit] of Object.entries(eas.submit)) {
      expect(submit.android?.track ?? "internal", name).toBe("internal");
      expect(submit.android?.serviceAccountKeyPath, name).toBeUndefined();
    }
  });
});

describe("review builds", () => {
  const review = profile("review");
  const staging = profile("staging");

  it("are store builds of both platforms, taking the next number from the counter TestFlight's and Play's builds take", () => {
    expect(review).toMatchObject({ distribution: "store", autoIncrement: true });
    expect(review.android?.buildType).toBe("app-bundle");
    expect(eas.cli.appVersionSource).toBe("remote");
  });

  it("talk to staging like every build, but follow the review channel, which no other build follows", () => {
    expect(review.channel).toBe("review");
    expect(review.environment).toBe(staging.environment);
    expect(review.env).toEqual({ ...staging.env, EXPO_PUBLIC_SYLO_STORE: "1" });
    expect(review.env?.SYLO_APP_PROFILE).toBe("staging");
    const others = Object.keys(eas.build).filter((name) => name !== "base" && name !== "review");
    expect(others.map((name) => profile(name).channel)).toEqual(others.map(() => "staging"));
  });

  it("get their update's fingerprint under the review profile's own env, as the store flag changes the native fingerprint", () => {
    const script = join(ROOT, "apps/app/scripts/eas-ship.sh");
    const printed = execFileSync("bash", ["-c", `source "${script}"; export_profile_env review; env | grep -E '^(EXPO_PUBLIC_SYLO_STORE|SYLO_APP_PROFILE)='`], {
      cwd: join(ROOT, "apps/app"),
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
      encoding: "utf8",
    });
    expect(printed.split("\n").filter(Boolean).sort()).toEqual(["EXPO_PUBLIC_SYLO_STORE=1", "SYLO_APP_PROFILE=staging"]);
    const body = (read("apps/app/scripts/eas-ship.sh").split("\nupdate_review() {")[1] ?? "").split("\n}")[0] ?? "";
    expect(body.indexOf("export_profile_env review")).toBeGreaterThan(0);
    expect(body.indexOf("export_profile_env review")).toBeLessThan(body.indexOf("fingerprint_of"));
  });

  it("go to TestFlight, and to Play's internal testing, as TestFlight's and Play's builds do", () => {
    const { testflight = {}, play = {}, review: submitted } = eas.submit;
    expect(submitted).toEqual({ ios: testflight.ios, android: play.android });
  });

  it("are a profile the developer screen knows, as is every other phone build's", () => {
    const source = read("apps/app/src/core/diagnostics/build-facts.ts");
    const listed = source.split("\n").find((line) => line.startsWith("export const BUILD_PROFILES = ")) ?? "";
    // Production's profile is in a file of its own, so that eas.json, which every build's native fingerprint is made from, stays as it is.
    const production = JSON.parse(read("apps/app/eas.production.json")) as EasConfig;
    expect([...listed.matchAll(/"([a-z0-9-]+)"/g)].map((match) => match[1]).sort()).toEqual(
      [...Object.keys(eas.build), ...Object.keys(production.build)].filter((name) => name !== "base").sort(),
    );
  });
});

describe("the Sylo Dev ad-hoc build", () => {
  it("is internal distribution (installed from a link tied to a registered device), the Sylo Dev variant beside the app, on staging's channel", () => {
    const dev = profile("sylo-dev");
    expect(dev.distribution).toBe("internal");
    expect(dev.channel).toBe("staging");
    expect(dev.autoIncrement ?? false).toBe(false);
    expect(dev.env?.SYLO_APP_VARIANT).toBe("dev");
    expect(dev.env?.SYLO_APP_PROFILE).toBe("staging");
  });
});
