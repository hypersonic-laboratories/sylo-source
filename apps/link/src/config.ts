// What the link Worker serves is configuration, set per environment and passed by its deploy as vars (README.md): the Apple team whose app
// claims the links, the certificates Android builds are signed with, and where a phone without the app goes. None of it is in the repository.
// The desktop downloads come from a bucket binding instead, which the environment has once its bucket exists.

import type { ViewsEnv } from "./views.ts";

/**
 * The app on both platforms, the iOS bundle id and the Android package (`apps/app/app.json`): production's build, and the staging builds made
 * before staging had an id of its own, which are still installed and still open staging's links.
 */
export const APP_ID = "im.sylo.app";
/** A staging build's own id on both platforms (`STAGING_IDENTITY`, apps/app/app.config.ts), which only staging's link host names. */
export const STAGING_APP_ID = `${APP_ID}.staging`;

/**
 * The side-by-side development build's id, on both platforms (`SYLO_APP_VARIANT=dev`, apps/app/app.config.ts): Sylo Dev talks to staging, so staging's
 * link host names it beside the app (files.ts); production's never does.
 */
export const DEV_APP_ID = `${APP_ID}.dev`;
/** The host staging's links are served on (pairing code spec, rule 8): the one environment whose files name more than the app. */
export const STAGING_LINK_HOST = "link.staging.sylo.im";

/**
 * The app ids a link host's files name, in the files' order: the app everywhere, and on staging's host alone the staging app and Sylo Dev
 * beside it. Where two of them are installed, iOS opens the first listed. The deploy's probe expects exactly these.
 */
export function appIdsOn(hostname: string): readonly string[] {
  return hostname === STAGING_LINK_HOST ? [APP_ID, STAGING_APP_ID, DEV_APP_ID] : [APP_ID];
}

export interface LinkEnv extends ViewsEnv {
  /** The App ID prefix of the iOS app, the Apple team's ID: ten capitals and digits. */
  readonly APPLE_TEAM_ID?: string;
  /** The SHA-256 fingerprints of the certificates the installed Android app can be signed with, separated by commas or spaces. */
  readonly ANDROID_CERT_SHA256?: string;
  /** Where an iPhone or iPad without the app goes: TestFlight's route until the app is listed, then its App Store page. */
  readonly IOS_STORE_URL?: string;
  /** Where an Android phone without the app goes: Play's internal testing route until the app is listed, then its Play page. */
  readonly ANDROID_STORE_URL?: string;
  /** The desktop app's download page, which the link page lists: set only once its downloads are signed. */
  readonly DESKTOP_DOWNLOAD_URL?: string;
  /** The environment's desktop releases (download.ts), bound once its bucket exists; read only. */
  readonly DESKTOP_DOWNLOADS?: R2Bucket;
}

/** The configuration as the Worker uses it. A value unset, or set but unreadable, is undefined, and what it feeds isn't served. */
export interface LinkConfig {
  /** The Apple team's ID, the prefix Apple's file names each iOS app by: `<team>.<bundle id>`. */
  readonly appleTeam: string | undefined;
  /** Upper-case hex pairs joined by colons, as Google's file takes them. */
  readonly androidFingerprints: readonly string[] | undefined;
  readonly iosStore: URL | undefined;
  readonly androidStore: URL | undefined;
  readonly desktopDownload: URL | undefined;
}

const TEAM_ID = /^[A-Z0-9]{10}$/;
const SHA256_FINGERPRINT = /^[0-9A-F]{2}(?::[0-9A-F]{2}){31}$/;

function appleTeam(teamId: string | undefined): string | undefined {
  return teamId !== undefined && TEAM_ID.test(teamId) ? teamId : undefined;
}

/** Every fingerprint the text lists, or none when any one isn't 32 bytes of hex: a list half read would verify the wrong builds. */
function fingerprints(text: string | undefined): readonly string[] | undefined {
  const listed = (text ?? "")
    .split(/[\s,]+/)
    .filter((item) => item !== "")
    .map((item) => item.toUpperCase());
  if (listed.length === 0 || !listed.every((item) => SHA256_FINGERPRINT.test(item))) {
    return undefined;
  }
  return [...new Set(listed)];
}

/** An https address with no credentials and no fragment of its own, since a redirect to it ends in an empty one. */
function storeUrl(text: string | undefined): URL | undefined {
  const url = text === undefined || text.includes("#") ? null : URL.parse(text);
  if (url === null || url.protocol !== "https:" || url.username !== "" || url.password !== "") {
    return undefined;
  }
  return url;
}

export function readConfig(env: LinkEnv): LinkConfig {
  return {
    appleTeam: appleTeam(env.APPLE_TEAM_ID),
    androidFingerprints: fingerprints(env.ANDROID_CERT_SHA256),
    iosStore: storeUrl(env.IOS_STORE_URL),
    androidStore: storeUrl(env.ANDROID_STORE_URL),
    desktopDownload: storeUrl(env.DESKTOP_DOWNLOAD_URL),
  };
}
