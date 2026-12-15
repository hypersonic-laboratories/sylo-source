// A link the system opened the app with, read before the router sees it (src/app/+native-intent.ts), and a QR the app's own scanner read. The
// router keeps a link's fragment in the route's params (`#`), and a pairing link's code is its fragment (the pairing code spec, rule 7), so it
// is read here and handed over in memory (handoff.ts); what reaches the router has no fragment.
import { PRODUCTION_APP_HOST, STAGING_APP_HOST } from "@sylo/protocol/deployments";
import { readLink } from "@sylo/protocol/pairing-code";
import { buildSettings } from "../config/build-settings.ts";
import { isPinned } from "../server/pinned.ts";
import { linkHostFor } from "./backend.ts";
import { handOffCode } from "./handoff.ts";

/** The route a pairing link opens: `/p` on the link host, as the phones claim it. */
export const PAIRING_LINK_ROUTE = "/p";

/** The web app host of each environment's web login links (rule 9), which only a computer's browser opens: a phone reads one to refuse it. */
const WEB_HOSTS: Readonly<Record<string, string>> = { staging: STAGING_APP_HOST, production: PRODUCTION_APP_HOST };

/** The web app's host for an environment, where a link to a page of the app opens in a browser; undefined where the environment has none (a local build). */
export function webHostFor(environment: string): string | undefined {
  // an install pinned to a person's server has no web app: its server is not ours, and ours is not its
  return isPinned() ? undefined : WEB_HOSTS[environment];
}

/**
 * The code of `text` when it is this build's own pairing link (rule 10), read as the link handler and the scanner both read one; undefined for
 * anything else: another environment's link, a web login link, a link whose code doesn't read, a build with no link host, any other text.
 */
export function pairingCodeIn(text: string, environment: string): string | undefined {
  const link = linkHostFor(environment);
  const web = webHostFor(environment);
  if (link === undefined || web === undefined) {
    return undefined;
  }
  const read = readLink(text, { link, web });
  return read.ok && read.form === "pairing" ? read.code : undefined;
}

/**
 * Where the router takes a link this build was opened with. This build's own pairing link hands its code over and opens `/p`; any other link
 * loses its fragment, which no route reads, so another environment's pairing link, or one whose code doesn't read, opens `/p` with no code.
 */
export function routeOpened(url: string, environment: string, hand: (code: string) => void = handOffCode): string {
  const fragment = url.indexOf("#");
  if (fragment === -1) {
    return url;
  }
  const code = pairingCodeIn(url, environment);
  if (code !== undefined) {
    hand(code);
    return PAIRING_LINK_ROUTE;
  }
  return url.slice(0, fragment);
}

/**
 * What the app's own scanner does with the text of a QR it read: this build's pairing link hands its code over, as a link the app was opened
 * with does, and says so; anything else is refused, and the scanner goes on looking.
 */
export function scanned(text: string, environment: string, hand: (code: string) => void = handOffCode): boolean {
  const code = pairingCodeIn(text, environment);
  if (code === undefined) {
    return false;
  }
  hand(code);
  return true;
}

/** Expo Router's hook for the links the system opens the app with, on iOS and Android, each read for this build's environment. */
export function redirectSystemPath({ path }: { readonly path: string; readonly initial: boolean }): string {
  return routeOpened(path, buildSettings().env ?? "");
}
