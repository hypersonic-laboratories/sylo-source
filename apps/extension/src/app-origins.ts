// The Sylo web app's origins a build lets ask which computer this Chrome is on. `externally_connectable` in the manifest names them, and the worker checks the
// sender against the same list. It is a manifest key rather than a content script because a content script's match patterns are host access, which Chrome
// answers on an update by turning the extension off until the person accepts; `externally_connectable` asks for nothing.
// Beside the deployment tables, it imports nothing at run time: the build script loads it with Node's own TypeScript.
import { PRODUCTION_APP_ORIGIN, STAGING_APP_ORIGIN } from "@sylo/protocol/deployments";
import { DEV_APP_ORIGIN } from "@sylo/protocol/deployments-dev";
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
