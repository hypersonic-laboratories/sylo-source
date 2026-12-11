/**
 * The update manifest a self-updating build reads, and the rules for reading it. Pure: no fetch, no storage, so it is tested alone.
 * The preview's publish script writes it next to the newest numbered APK:
 *
 *   { "versionCode": 14, "versionName": "1.0.0", "url": "/dl-abc/sylo-dev-14.apk", "sha256": "…64 hex…", "size": 94371840,
 *     "commit": "e1e158e1", "publishedAt": "2026-10-19T08:00:00Z" }
 */

import { t } from "@lingui/core/macro";

export interface UpdateManifest {
  /** The Android versionCode of the build the file installs. */
  readonly versionCode: number;
  readonly versionName: string;
  /** Where the file is, absolute (resolved against the manifest's address). */
  readonly url: string;
  /** The file's SHA-256, lower-case hex. */
  readonly sha256: string;
  readonly size: number;
  readonly commit?: string;
  readonly publishedAt?: string;
}

/** A launch always asks; coming to the front asks at most this often, ten minutes so a build published after the last check shows soon (a person asking in About asks at once). */
export const CHECK_EVERY_MS = 10 * 60 * 1000;

/**
 * The manifest's path on the preview's host, which the app uses when Metro names no address: the same path as the download page, which
 * answers a request that accepts JSON with the manifest (the tunnel routes that path to the file server, and no other new one).
 */
export const MANIFEST_PATH = "/update";

const ORIGIN = /^(https?:\/\/[^/?#\s]+)/;
const APK_PATH = /^\/[0-9A-Za-z._-]+(?:\/[0-9A-Za-z._-]+)*\.apk$/;
const SAFE_SEGMENT = /(?:^|\/)\.\.?(?:\/|$)/;

/** The scheme and host of an http(s) address, or null for anything else. */
export function originOf(address: string | null | undefined): string | null {
  const match = address === null || address === undefined ? null : ORIGIN.exec(address.trim());
  return match === null ? null : (match[1] ?? null);
}

const isCode = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1;
const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const isApkPath = (v: unknown): v is string => typeof v === "string" && APK_PATH.test(v) && !SAFE_SEGMENT.test(v);
const isDigest = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const isSize = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/**
 * The manifest, or null when the answer is not one: a missing field, a digest that is not 64 lower-case hex digits, a file path that is
 * not a plain .apk path (the file must be on the manifest's own host, so a path is all it may name).
 */
export function parseManifest(raw: unknown, address: string): UpdateManifest | null {
  const origin = originOf(address);
  if (origin === null || raw === null || typeof raw !== "object") {
    return null;
  }
  const { versionCode, versionName, url, sha256, size, commit, publishedAt } = raw as Record<string, unknown>;
  if (!(isCode(versionCode) && isText(versionName) && isApkPath(url) && isDigest(sha256) && isSize(size))) {
    return null;
  }
  return {
    versionCode,
    versionName: versionName.trim(),
    url: `${origin}${url}`,
    sha256,
    size,
    ...(isText(commit) ? { commit } : {}),
    ...(isText(publishedAt) ? { publishedAt } : {}),
  };
}

/**
 * The manifest's address: the one the build's environment gives (Metro's, set by the preview's script), else the preview's own path on the
 * host that served the bundle when that is an https tunnel. A local or LAN Metro has no preview behind it, so no manifest.
 */
export function manifestAddress(setting: string | undefined, bundle: string | null): string | null {
  if (setting !== undefined && originOf(setting) !== null) {
    return setting.trim();
  }
  const origin = bundle?.startsWith("https://") ? originOf(bundle) : null;
  return origin === null ? null : `${origin}${MANIFEST_PATH}`;
}

/** True when the manifest names a build this app should move to. */
export function isNewer(manifest: UpdateManifest | null, currentCode: number | null): boolean {
  return manifest !== null && currentCode !== null && manifest.versionCode > currentCode;
}

/** True when a background check is due: never checked, or the last one is old enough, or the clock went back. */
export function checkDue(lastCheckedAt: number | undefined, now: number): boolean {
  if (lastCheckedAt === undefined) {
    return true;
  }
  const since = now - lastCheckedAt;
  return since < 0 || since >= CHECK_EVERY_MS;
}

/** The running build's versionCode (Android reports it as a string), or null when it can't be read. */
export function versionCodeOf(build: string | null | undefined): number | null {
  return build !== null && build !== undefined && /^\d+$/.test(build.trim()) ? Number(build.trim()) : null;
}

/** 94371840 → "90 MB". */
export function formatSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${Math.round(bytes / (1024 * 1024))} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Why a check failed, as the tail of "Couldn't check: …" (no leading capital), or null when nothing is published (404 is an answer). */
export function checkFailure(error: unknown): string | null {
  const status = (error as { status?: number } | null)?.status;
  if (status === 404) {
    return null;
  }
  const message = error instanceof Error ? error.message.trim() : "";
  return message === "" ? t`something went wrong.` : `${message.charAt(0).toLowerCase()}${message.slice(1)}`;
}
