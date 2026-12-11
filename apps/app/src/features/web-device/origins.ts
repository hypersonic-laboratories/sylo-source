// Where the key page lives, as this build names it (crypto objects spec rule 249, backend API spec rule 147). Production's and staging's are
// fixed by the spec and mirror apps/keys/src/config.ts `FIXED` (a test compares the two files' literals); a local build names its own in
// EXPO_PUBLIC_KEYS_URL, as the key page's own local deployment is. Any other build has no key page, and the web build offers nothing.

export const KEY_PAGE_PRODUCTION = "https://keys.sylo.im";
export const KEY_PAGE_STAGING = "https://keys.staging.sylo.im";

/** What the build gives: its environment and, for a local build, the key page's origin. */
export interface KeyPageSettings {
  readonly env?: string | undefined;
  readonly keyPage?: string | undefined;
}

/** The build's settings for the key page: Expo writes each EXPO_PUBLIC_* value into the bundle where it is read. */
export function keyPageSettings(): KeyPageSettings {
  return {
    env: process.env.EXPO_PUBLIC_SYLO_ENV,
    keyPage: process.env.EXPO_PUBLIC_KEYS_URL,
  };
}

/** Whether `text` is an origin alone, as `URL` writes one: https, or for a local build `http://localhost` with a port. */
function isOrigin(text: string, local: boolean): boolean {
  try {
    const url = new URL(text);
    const allowed = url.protocol === "https:" || (local && url.protocol === "http:" && url.hostname === "localhost");
    return allowed && url.origin === text;
  } catch {
    return false;
  }
}

/** The key page's origin for a build, or undefined where there is none (the app then never frames anything). */
export function keyPageOrigin(settings: KeyPageSettings): string | undefined {
  switch (settings.env) {
    case "production":
      return KEY_PAGE_PRODUCTION;
    case "staging":
      return KEY_PAGE_STAGING;
    case "local":
    case undefined:
    case "":
      return settings.keyPage !== undefined && isOrigin(settings.keyPage, true) ? settings.keyPage : undefined;
    default:
      return undefined;
  }
}
