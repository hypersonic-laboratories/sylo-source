// What this app is, as the developer screen says it: the platform, the native build, the JavaScript it runs and where that came from, and
// what it talks to. Read from the platform by build-source.ts; this file only puts the readings together, so the tests can give any.
import { DEV_APPLICATION_ID } from "../dev-build/native-build-gate.ts";
import type { ReportingState } from "../errors/options.ts";

/** The EAS build profiles a phone build is made with (eas.json, and eas.production.json for production's). */
export const BUILD_PROFILES = ["staging", "testflight", "play", "review", "sylo-dev", "production"] as const;
export type BuildProfile = (typeof BUILD_PROFILES)[number];

/** How iOS says the binary was signed: ad hoc for a staging build, App Store for TestFlight's. */
export type Distribution = "simulator" | "development" | "ad-hoc" | "app-store" | "enterprise";

/** The update that runs: the build's own JavaScript, or one EAS Update brought. */
export interface RunningUpdate {
  readonly id: string | undefined;
  readonly publishedAt: number | undefined;
  readonly isEmbedded: boolean;
  /** expo-updates fell back to the build's own JavaScript after a newer one failed to launch. */
  readonly isEmergency: boolean;
  readonly runtimeVersion: string | undefined;
  readonly channel: string | undefined;
}

export interface BuildReadings {
  readonly platform: string;
  readonly osVersion: string | undefined;
  /** Android's API level; iOS and the web have none. */
  readonly apiLevel: number | undefined;
  /** The native app's application id (package name, bundle id), or undefined on the web. */
  readonly applicationId: string | undefined;
  /** The native app's version and build number, or undefined on the web. */
  readonly appVersion: string | undefined;
  readonly nativeBuild: string | undefined;
  /** The version in the app's config, which the web build and `hello` carry. */
  readonly configVersion: string;
  readonly distribution: Distribution | undefined;
  /** The profile the running JavaScript was bundled under: only a native build's own bundle knows it. */
  readonly bundleProfile: string | undefined;
  /** What an earlier launch of this same native build said its profile was, from its own bundle. */
  readonly rememberedProfile: { readonly build: string; readonly profile: string } | undefined;
  readonly commit: string | undefined;
  readonly env: string;
  readonly update: RunningUpdate | undefined;
  readonly protocolMinor: number;
  /** The edge's WebSocket address. */
  readonly connectUrl: string | undefined;
  readonly reporting: ReportingState;
}

export interface BuildFacts {
  readonly platform: string;
  readonly osVersion: string | undefined;
  readonly apiLevel: number | undefined;
  readonly appVersion: string;
  readonly nativeBuild: string | undefined;
  readonly distribution: Distribution | undefined;
  readonly profile: BuildProfile | undefined;
  /** Sylo Dev, the side-by-side build that updates itself from its own server: its EAS profile (sylo-dev) is ad hoc, to install it outside TestFlight. */
  readonly isSyloDev: boolean;
  /** Where the profile was read: the running bundle, or what this build's own bundle said on an earlier launch. */
  readonly profileFrom: "bundle" | "remembered" | undefined;
  readonly commit: string | undefined;
  readonly env: string;
  readonly update: RunningUpdate | undefined;
  readonly protocolMinor: number;
  readonly server: string | undefined;
  readonly reporting: ReportingState;
}

const COMMIT = /^[0-9a-f]{7,40}$/;

export function buildFacts(readings: BuildReadings): BuildFacts {
  const fromBundle = profileOf(readings.bundleProfile);
  const remembered = readings.rememberedProfile;
  const fromMemory = remembered !== undefined && remembered.build === readings.nativeBuild ? profileOf(remembered.profile) : undefined;
  return {
    platform: readings.platform,
    osVersion: readings.osVersion,
    apiLevel: readings.apiLevel,
    appVersion: readings.appVersion ?? readings.configVersion,
    nativeBuild: readings.nativeBuild,
    distribution: readings.distribution,
    isSyloDev: readings.applicationId === DEV_APPLICATION_ID,
    profile: fromBundle ?? fromMemory,
    profileFrom: profileFrom(fromBundle, fromMemory),
    commit: readings.commit !== undefined && COMMIT.test(readings.commit) ? readings.commit : undefined,
    env: readings.env,
    update: readings.update,
    protocolMinor: readings.protocolMinor,
    server: hostOf(readings.connectUrl),
    reporting: readings.reporting,
  };
}

/**
 * What to remember of this launch for the next ones, which may run an update that can't say: the profile the build's own bundle names, under
 * its build number. Undefined when this launch has nothing new to say.
 */
export function profileToRemember(readings: BuildReadings): { readonly build: string; readonly profile: string } | undefined {
  const profile = profileOf(readings.bundleProfile);
  if (profile === undefined || readings.nativeBuild === undefined) {
    return undefined;
  }
  const remembered = readings.rememberedProfile;
  return remembered?.build === readings.nativeBuild && remembered.profile === profile ? undefined : { build: readings.nativeBuild, profile };
}

function profileFrom(fromBundle: BuildProfile | undefined, fromMemory: BuildProfile | undefined): BuildFacts["profileFrom"] {
  if (fromBundle !== undefined) {
    return "bundle";
  }
  return fromMemory === undefined ? undefined : "remembered";
}

function profileOf(value: string | undefined): BuildProfile | undefined {
  return BUILD_PROFILES.find((profile) => profile === value);
}

/** The host alone: the address's path and anything else stay out. */
function hostOf(url: string | undefined): string | undefined {
  if (url === undefined) {
    return undefined;
  }
  return URL.parse(url)?.host || undefined;
}
