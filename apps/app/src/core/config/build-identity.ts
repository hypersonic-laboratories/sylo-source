// Which app this build is, read from the native build itself (its application id), never from the app's config, which an update replaces. The app
// is `im.sylo.app` with the scheme `sylo`; a build with an id of its own (`im.sylo.app.<label>`: a staging build, Sylo Dev, a person's own) has the
// scheme `sylo-<label>` (app.config.ts). Servers hold `im.sylo.app` and `sylo` as what a request means when it names neither, so the app names none.
import type * as ApplicationModule from "expo-application";

/** The app's own id on both platforms, and its scheme: what a request that names neither is taken as (`DEFAULT_APNS_APP`, `DEFAULT_APP_SCHEME`). */
export const APP_ID = "im.sylo.app";
export const APP_SCHEME = "sylo";

const OWN_LABEL = /^[a-z][a-z0-9]{0,23}$/;

/** The URL scheme of the build whose application id is `applicationId`: `sylo`, or `sylo-<label>` for `im.sylo.app.<label>`. */
export function schemeOfApp(applicationId: string | null | undefined): string {
  const label = applicationId?.startsWith(`${APP_ID}.`) === true ? applicationId.slice(APP_ID.length + 1) : "";
  return OWN_LABEL.test(label) ? `${APP_SCHEME}-${label}` : APP_SCHEME;
}

/** The scheme a request names for this build: none for the app's own, which every server takes a request without one as. */
export function namedScheme(applicationId: string | null | undefined): string | undefined {
  const scheme = schemeOfApp(applicationId);
  return scheme === APP_SCHEME ? undefined : scheme;
}

/** The app a push registration names for this build: none for the app's own id, and none where the platform gives no id (the web). */
export function namedApp(applicationId: string | null | undefined): string | undefined {
  return applicationId === null || applicationId === undefined || applicationId === APP_ID ? undefined : applicationId;
}

/**
 * This build's application id, from the native build; undefined on the web and where there is no native module (a test in Node). Required where
 * it is read, not imported, as modules that Node tests reach read it.
 */
export function ownApplicationId(): string | undefined {
  if (typeof require !== "function") {
    return undefined;
  }
  try {
    // biome-ignore lint/style/noCommonJs: required where it is read, so a module reached from Node tests loads without the native module
    return (require("expo-application") as typeof ApplicationModule).applicationId ?? undefined;
  } catch {
    return undefined;
  }
}
