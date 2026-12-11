import type { BuildSettings } from "./endpoints.ts";
import type { FirebaseBuildSettings } from "./firebase.ts";

/** The build's error-reporting settings: our GlitchTip's DSN, which is public, and the commit the build is from. */
export interface ReportingBuildSettings {
  readonly dsn: string | undefined;
  readonly release: string | undefined;
}

// Expo writes each EXPO_PUBLIC_* value into the bundle where it is read, which works only for these exact member reads. They are public:
// anything here ships in the app.

export function buildSettings(): BuildSettings {
  return {
    // biome-ignore lint/style/noProcessEnv: Expo inlines EXPO_PUBLIC_* reads at build time; there is no other way to pass build settings.
    env: process.env.EXPO_PUBLIC_SYLO_ENV,
    // biome-ignore lint/style/noProcessEnv: as above.
    edgeUrl: process.env.EXPO_PUBLIC_EDGE_URL,
    // biome-ignore lint/style/noProcessEnv: as above.
    apiUrl: process.env.EXPO_PUBLIC_API_URL,
  };
}

export function reportingBuildSettings(): ReportingBuildSettings {
  return {
    // biome-ignore lint/style/noProcessEnv: as above.
    dsn: process.env.EXPO_PUBLIC_GLITCHTIP_DSN,
    // biome-ignore lint/style/noProcessEnv: as above.
    release: process.env.EXPO_PUBLIC_SYLO_RELEASE,
  };
}

/**
 * The EAS build profile a native build's own JavaScript was bundled under (scripts/eas-ship.sh writes it for EAS's servers). An update
 * replaces that JavaScript and was bundled under none, so a launch running one doesn't know it.
 */
export function buildProfileSetting(): string | undefined {
  // biome-ignore lint/style/noProcessEnv: as above.
  return process.env.EXPO_PUBLIC_SYLO_BUILD_PROFILE;
}

/** `1` in a build made for a store (eas.json: the testflight, play and review profiles), which shows no Hub. */
export function storeMarkerSetting(): string | undefined {
  // biome-ignore lint/style/noProcessEnv: as above.
  return process.env.EXPO_PUBLIC_SYLO_STORE;
}

/** A local build's key set of its own key-release Worker, rule 4's text form (key release spec); staging's and production's are built in. */
export function keyReleaseBuildSetting(): string | undefined {
  // biome-ignore lint/style/noProcessEnv: as above.
  return process.env.EXPO_PUBLIC_KEYRELEASE_KEY_SET;
}

/**
 * The build's say over the switch that has a browser log in through a phone and hold no keys, in place of the interim web device: `1` on,
 * `0` off, unset as its environment has it (core/companion/web-login.ts).
 */
export function webCompanionSetting(): string | undefined {
  // biome-ignore lint/style/noProcessEnv: as above.
  return process.env.EXPO_PUBLIC_SYLO_WEB_COMPANION;
}

/** The phone check's settings (see `config/firebase.ts`). */
export function firebaseBuildSettings(): FirebaseBuildSettings {
  return {
    // biome-ignore lint/style/noProcessEnv: as above.
    phoneStep: process.env.EXPO_PUBLIC_PHONE_STEP,
    // biome-ignore lint/style/noProcessEnv: as above.
    apiKey: process.env.EXPO_PUBLIC_FIREBASE_API_KEY,
    // biome-ignore lint/style/noProcessEnv: as above.
    authDomain: process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN,
    // biome-ignore lint/style/noProcessEnv: as above.
    projectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID,
    // biome-ignore lint/style/noProcessEnv: as above.
    appId: process.env.EXPO_PUBLIC_FIREBASE_APP_ID,
  };
}

/** Sylo Dev's lowest native build number the current JavaScript runs on, set by the preview's Metro; unset everywhere else (core/dev-build). */
export function devMinBuildSetting(): string | undefined {
  // biome-ignore lint/style/noProcessEnv: as above.
  return process.env.EXPO_PUBLIC_SYLO_DEV_MIN_BUILD;
}

/**
 * Where Sylo Dev reads the address of its newest build (core/self-update), set by the preview's Metro script; unset everywhere else, where the
 * app looks on the host that served its JavaScript, if that is the preview's.
 */
export function devUpdateUrlSetting(): string | undefined {
  // biome-ignore lint/style/noProcessEnv: as above.
  return process.env.EXPO_PUBLIC_SYLO_DEV_UPDATE_URL;
}
