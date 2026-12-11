// Run by `build:web` after `expo export` (from web-preload.mjs): writes the exported `_headers` for the deployment the build is for.
//
// public/_headers is staging's, and every build but production's serves it byte for byte. A production build's page talks to production's
// edge, backend, key page and error tracker, so its policy names those and nothing of staging's: no staging edge or key page, and no
// Railway-generated address, since production's backend and tracker have addresses of ours. It only ever narrows or swaps a source, and it
// stops the build when the file no longer has what it swaps, because a policy left as staging's would block production's own page.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCTION_BACKEND, PRODUCTION_EDGE_CONNECT, PRODUCTION_EDGE_ORIGIN, STAGING_EDGE_ORIGIN, STAGING_KEY_PAGE } from "@sylo/protocol/deployments";

const GENERATED_BACKEND = "https://*.up.railway.app";
const ERROR_OPTIONS = fileURLToPath(new URL("../src/core/errors/options.ts", import.meta.url));

/** Production's error tracker, as the app's own sender names it: the one host a production build's events may go to. */
export function productionErrorOrigin(source = readFileSync(ERROR_OPTIONS, "utf8")) {
  const host = source.match(/^export const PRODUCTION_GLITCHTIP_HOST = "([a-z0-9.-]+)";$/m)?.[1];
  if (host === undefined) {
    throw new Error("web-headers: src/core/errors/options.ts no longer names production's error tracker");
  }
  return `https://${host}`;
}

/** One swap in a rule line: `from` must be there, or the file changed shape and the result would not be production's policy. */
function swap(line, from, to) {
  if (!line.includes(from)) {
    throw new Error(`web-headers: the app's policy no longer names ${from}, so production's can't be written from it`);
  }
  return line.replaceAll(from, to);
}

/** The headers file for a build of `environment`: staging's own text for anything but production. Comment lines are never served and stay. */
export function headersFor(text, environment, errorOrigin) {
  if (environment !== "production") {
    return text;
  }
  const tracker = errorOrigin ?? productionErrorOrigin();
  const edge = { https: PRODUCTION_EDGE_ORIGIN, wss: PRODUCTION_EDGE_ORIGIN.replace("https://", "wss://") };
  const staging = { https: STAGING_EDGE_ORIGIN, wss: STAGING_EDGE_ORIGIN.replace("https://", "wss://") };
  let found = 0;
  const lines = text.split("\n").map((line) => {
    if (/^\s+Content-Security-Policy: default-src 'none'; script-src 'self' /.test(line)) {
      found += 1;
      const tracked = swap(line, ` ${GENERATED_BACKEND} `, ` ${tracker} `);
      return swap(swap(swap(tracked, staging.https, edge.https), staging.wss, edge.wss), ` ${STAGING_KEY_PAGE}`, "");
    }
    if (/^\s+Permissions-Policy: .*publickey-credentials-get=\(self /.test(line)) {
      found += 1;
      return swap(line, ` "${STAGING_KEY_PAGE}"`, "");
    }
    return line;
  });
  if (found !== 2) {
    throw new Error("web-headers: expected the app's one policy line and its one permissions line that names the key page");
  }
  const written = lines.join("\n");
  const left = written.split("\n").filter((line) => !line.startsWith("#") && /\.staging\.|up\.railway\.app/.test(line));
  if (left.length > 0) {
    throw new Error("web-headers: a rule still names a staging or generated address after the rewrite");
  }
  return written;
}

/** The origin a build setting names, or the setting itself where it is no address: either way, not production's unless it says so. */
function originOf(value) {
  return URL.canParse(value) ? new URL(value).origin : value;
}

/**
 * Why a production build's own settings would be blocked by production's policy, or undefined. The policy names production's backend and edge
 * alone, so a build told another backend or edge would be served a page that can reach neither: stop it here, not in a person's browser.
 * `settings` are the build's `EXPO_PUBLIC_*` values; one left unset takes the app's own default.
 */
export function productionSettingsProblem(settings) {
  const edge = PRODUCTION_EDGE_ORIGIN.replace("https://", "wss://");
  const held = [
    ["EXPO_PUBLIC_API_URL", PRODUCTION_BACKEND],
    ["EXPO_PUBLIC_SYLO_API_URL", PRODUCTION_BACKEND],
    ["EXPO_PUBLIC_EDGE_URL", edge],
  ];
  for (const [name, origin] of held) {
    const value = settings[name];
    if (value !== undefined && value !== "" && originOf(value) !== origin) {
      const whole = name === "EXPO_PUBLIC_EDGE_URL" ? PRODUCTION_EDGE_CONNECT : origin;
      return `web-headers: a production build takes ${name}=${whole} or none, since its page's policy lets it reach no other; this build has another`;
    }
  }
  return undefined;
}

/** Rewrites `dist`'s `_headers` in place for `environment`; says whether it changed. Stops a production build whose settings its policy would block. */
export function writeHeaders(dist, environment, settings = {}) {
  if (environment !== "production") {
    return false;
  }
  const problem = productionSettingsProblem(settings);
  if (problem !== undefined) {
    throw new Error(problem);
  }
  const file = join(dist, "_headers");
  const text = readFileSync(file, "utf8");
  const written = headersFor(text, environment);
  if (written !== text) {
    writeFileSync(file, written);
  }
  return written !== text;
}
