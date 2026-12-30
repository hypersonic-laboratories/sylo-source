// The Sylo web app's origins a build lets ask which computer this Chrome is on, and the app and key page origins Sylo's own tabs refuse (`refusedOrigins`).
// `externally_connectable` in the manifest names the first, and the worker checks the sender against the same list. It is a manifest key rather than a
// content script because a content script's match patterns are host access, which Chrome answers on an update by turning the extension off until the person
// accepts; `externally_connectable` asks for nothing.
// Beside the deployment tables, it imports nothing at run time: the build script loads it with Node's own TypeScript.
import { PRODUCTION_APP_ORIGIN, PRODUCTION_KEY_PAGE, STAGING_APP_ORIGIN, STAGING_KEY_PAGE } from "@sylo/protocol/deployments";
import { DEV_APP_ORIGIN, DEV_KEY_PAGE } from "@sylo/protocol/deployments-dev";
import type { BuildChoice } from "./pair-build.ts";

const PERSONAL = "https://app.jack.sylo.im";
/** A local stack serves the app from this machine, on any port. */
const LOCAL = ["http://localhost", "http://127.0.0.1"];

/**
 * The app origins (scheme and host, no port) a build answers: a production build production's alone; staging's build for the Web Store staging's
 * alone, as each store item pairs with one environment; a staging build adds the dev ones; a local build answers this machine.
 */
export function appOrigins(choice: BuildChoice, store = false): readonly string[] {
  if (choice.env === "production") {
    return [PRODUCTION_APP_ORIGIN];
  }
  if (store) {
    return [STAGING_APP_ORIGIN];
  }
  return choice.env === "local" ? LOCAL : [STAGING_APP_ORIGIN, DEV_APP_ORIGIN, PERSONAL];
}

/** The manifest's `externally_connectable.matches` for `origins`: a pattern for each, with every path (a port is not part of a pattern). */
export function connectableMatches(origins: readonly string[]): string[] {
  return origins.map((origin) => `${origin}/*`);
}

/** Whether `origin` (a sender's, exactly as Chrome gives it) is one of `origins`: the host exactly, and on this machine any port. */
export function isAppOrigin(origin: string | undefined, origins: readonly string[]): boolean {
  const url = origin === undefined ? null : URL.parse(origin);
  if (url === null || url.origin !== origin) {
    return false;
  }
  return origins.some((allowed) => (LOCAL.includes(allowed) ? url.protocol === "http:" && `${url.protocol}//${url.hostname}` === allowed : allowed === origin));
}

/**
 * The app and key page origins whose pages Sylo's own tabs refuse (the browser-box spec, change `no-sylo-origins`): production's, staging's and dev's,
 * in every build, and the app origins this build answers (`appOrigins`) with each one's key page. A deployment's key page is its app's sibling, `keys.` where
 * the app has `app.` (the dev tooling names an owner's hosts by that rule). A local build's are on this machine, which the guard refuses as a private name.
 * The build writes these in; the guard refuses production's and staging's whatever it is given (policy.ts `SYLO_ORIGINS`).
 */
export function refusedOrigins(choice: BuildChoice, store = false): readonly string[] {
  const own = appOrigins(choice, store).filter((origin) => origin.startsWith("https://"));
  const keys = own.flatMap((origin) => (origin.startsWith("https://app.") ? [`https://keys.${origin.slice("https://app.".length)}`] : []));
  return [...new Set([PRODUCTION_APP_ORIGIN, PRODUCTION_KEY_PAGE, STAGING_APP_ORIGIN, STAGING_KEY_PAGE, DEV_APP_ORIGIN, DEV_KEY_PAGE, ...own, ...keys])];
}
