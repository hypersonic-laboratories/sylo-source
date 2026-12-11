// The Firebase project the phone check after email sign-in uses, per environment. A Firebase web app's settings are public: every page that
// uses Firebase ships them, and what guards the project is its authorized domains and Google's reCAPTCHA, not these values.
import { ConfigError, type Environment, type Platform } from "./endpoints.ts";

export interface FirebaseProject {
  readonly authDomain: string;
  readonly projectId: string;
  readonly appId: string;
}

export interface FirebaseSettings extends FirebaseProject {
  /** Identity Toolkit's key for the project, the only setting the app's REST calls use. */
  readonly apiKey: string;
}

const SYLO_550A4: FirebaseProject = {
  authDomain: "sylo-550a4.firebaseapp.com",
  projectId: "sylo-550a4",
  appId: "1:347276630570:web:a4ccd048f4ffdcc027c153",
};

/**
 * Staging has the project. Local builds have no phone step: Google's phone check doesn't run on localhost, except with the project's test
 * numbers, which `EXPO_PUBLIC_PHONE_STEP=on` turns it on for. Production's project is its own and is never written here: its build names it.
 */
const BY_ENVIRONMENT: Readonly<Record<Exclude<Environment, "production">, FirebaseProject | undefined>> = {
  local: undefined,
  staging: SYLO_550A4,
};

/** What a build was given: `EXPO_PUBLIC_PHONE_STEP` (`on` or `off` over the default), `EXPO_PUBLIC_FIREBASE_API_KEY` and, for production, its project. */
export interface FirebaseBuildSettings {
  readonly phoneStep: string | undefined;
  /**
   * The project's web API key. It's public too, but the secret scan refuses Google API keys in the repository, so the build takes it from
   * its environment, as it does GlitchTip's DSN. Without it a staging or local build has no phone step.
   */
  readonly apiKey: string | undefined;
  /** A production build's own project (`EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN`, `_PROJECT_ID` and `_APP_ID`), which no other build reads. */
  readonly authDomain?: string | undefined;
  readonly projectId?: string | undefined;
  readonly appId?: string | undefined;
}

/**
 * The project for a build, or undefined where it has no phone step. A production build on the web, where the step runs, names its whole
 * project or says `EXPO_PUBLIC_PHONE_STEP=off`: anything less stops it, as it never falls back to staging's project.
 */
export function firebaseFor(env: Environment, settings: FirebaseBuildSettings, platform: Platform = "web"): FirebaseSettings | undefined {
  if (env === "production") {
    return productionProject(settings, platform);
  }
  const project = projectFor(env, settings.phoneStep);
  const { apiKey } = settings;
  return project === undefined || apiKey === undefined || apiKey === "" ? undefined : { ...project, apiKey };
}

const PROJECT_ID = /^[a-z][a-z0-9-]{4,29}$/;
const AUTH_DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const WEB_APP_ID = /^\d+:\d+:web:[0-9a-f]+$/;

function productionProject(settings: FirebaseBuildSettings, platform: Platform): FirebaseSettings | undefined {
  if (settings.phoneStep === "off" || platform !== "web") {
    return undefined;
  }
  if (settings.phoneStep !== undefined && settings.phoneStep !== "" && settings.phoneStep !== "on") {
    throw new ConfigError("EXPO_PUBLIC_PHONE_STEP is on or off");
  }
  const given = {
    EXPO_PUBLIC_FIREBASE_API_KEY: settings.apiKey,
    EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: settings.authDomain,
    EXPO_PUBLIC_FIREBASE_PROJECT_ID: settings.projectId,
    EXPO_PUBLIC_FIREBASE_APP_ID: settings.appId,
  };
  const missing = Object.entries(given)
    .filter(([, value]) => value === undefined || value === "")
    .map(([name]) => name);
  const { apiKey = "", authDomain = "", projectId = "", appId = "" } = settings;
  if (missing.length > 0) {
    throw new ConfigError(`A production build names its own Firebase project: ${missing.join(", ")} missing (or EXPO_PUBLIC_PHONE_STEP=off)`);
  }
  if (!(PROJECT_ID.test(projectId) && AUTH_DOMAIN.test(authDomain) && WEB_APP_ID.test(appId))) {
    throw new ConfigError("EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN, EXPO_PUBLIC_FIREBASE_PROJECT_ID or EXPO_PUBLIC_FIREBASE_APP_ID is not a Firebase web app's");
  }
  if (projectId === SYLO_550A4.projectId || authDomain === SYLO_550A4.authDomain || appId === SYLO_550A4.appId) {
    throw new ConfigError("A production build never uses staging's Firebase project");
  }
  return { authDomain, projectId, appId, apiKey };
}

function projectFor(env: Exclude<Environment, "production">, phoneStep: string | undefined): FirebaseProject | undefined {
  switch (phoneStep) {
    case undefined:
    case "":
      return BY_ENVIRONMENT[env];
    case "on":
      return BY_ENVIRONMENT[env] ?? SYLO_550A4;
    case "off":
      return undefined;
    default:
      throw new ConfigError("EXPO_PUBLIC_PHONE_STEP is on or off");
  }
}
