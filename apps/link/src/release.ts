// The desktop releases' layout in their bucket, which the release workflow writes and the link Worker only reads (README.md, "Downloads"):
// every release under `desktop/releases/<version>/`, the version the page offers in `desktop/current.json` and the updater's feed in
// `desktop/latest.json`; and your Sylo's runtime component, which the desktop app downloads on a Mac or a PC that hosts your Sylo, under
// `home/<version>/`. A request reaches a bucket key only through `releaseFileKey` and `homeFileKey`, whose names are this file's alone.

/** The manifest of the release the page offers: the release's own `release.json`, copied when it's promoted. */
export const CURRENT_KEY = "desktop/current.json";
/** The updater's feed: Tauri's static JSON, one per channel (each channel has its own bucket), listing a file per system. */
export const FEED_KEY = "desktop/latest.json";
const RELEASES = "desktop/releases/";

/** Above this, a manifest or the feed isn't read: both are a few hundred bytes, and the Worker holds what it reads in memory. */
export const JSON_MAX_BYTES = 64 * 1024;
// Installers are about 100 MB; a declared size past this is a manifest error, not a file.
const SIZE_MAX = 4 * 1024 ** 3;

// Semver as the channels use it: `X.Y.Z` in production, `X.Y.Z-staging.N` on staging. Bounded, so a key built from it stays short.
const VERSION = /^(?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d{0,3})(?:-staging\.(?:0|[1-9]\d{0,8}))?$/;
const SHA256 = /^[0-9a-f]{64}$/;

/** What a person downloads: one installer for each system, two for Linux. */
export const DOWNLOADS = ["mac", "windows", "linux-appimage", "linux-deb"] as const;
export type Download = (typeof DOWNLOADS)[number];

/** Each download's file name after `Sylo_<version>_`, whatever the bundler called it: the release workflow uploads under these names. */
const INSTALLERS: Readonly<Record<Download, string>> = {
  mac: "universal.dmg",
  windows: "x64-setup.exe",
  "linux-appimage": "amd64.AppImage",
  "linux-deb": "amd64.deb",
};

/** Every other file a release folder holds after `Sylo_<version>_`: the updater's files and their minisign signatures, and GPG's. */
const UPDATER_AND_SIGNATURES = [
  "universal.app.tar.gz",
  "universal.app.tar.gz.sig",
  "x64-setup.exe.sig",
  "amd64.AppImage.sig",
  "amd64.AppImage.asc",
  "amd64.deb.asc",
] as const;

/** The release-wide files, under their own names: the sums of every file, GPG's signature over them, and the manifest. */
export const SUMS = "SHA256SUMS";
export const SIGNED_SUMS = "SHA256SUMS.asc";
const RELEASE_WIDE: readonly string[] = [SUMS, SIGNED_SUMS, "release.json"];

const PREFIXED: ReadonlySet<string> = new Set([...Object.values(INSTALLERS), ...UPDATER_AND_SIGNATURES]);

export function isVersion(text: string): boolean {
  return VERSION.test(text);
}

/** The file name a download has in its release. */
export function installerName(download: Download, version: string): string {
  return `Sylo_${version}_${INSTALLERS[download]}`;
}

/** The address of a file in a release, as the link Worker serves it. */
export function releaseFilePath(version: string, file: string): string {
  return `/download/${RELEASES}${version}/${file}`;
}

/** The bucket key of a release's file: only for a version and a name the layout has, so nothing else in the bucket can be asked for. */
export function releaseFileKey(version: string, file: string): string | undefined {
  if (!VERSION.test(version)) {
    return undefined;
  }
  const prefix = `Sylo_${version}_`;
  const known = RELEASE_WIDE.includes(file) || (file.startsWith(prefix) && PREFIXED.has(file.slice(prefix.length)));
  return known ? `${RELEASES}${version}/${file}` : undefined;
}

/**
 * The runtime component's files (apps/desktop/src-tauri/src/home/component fetches them): two groups, the Mac's (each Mac's workerd,
 * gzipped, and the channel's minisign signature over it, then SHA256SUMS) and Windows' (its x64 workerd the same way, then
 * SHA256SUMS-windows). Its version is workerd's (`1.20260926.1`), which the app pins; each group is published once and never changes.
 */
const HOME = "home/";
const HOME_VERSION = /^(?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d{0,9})\.(?:0|[1-9]\d{0,4})$/;
const HOME_FILES: ReadonlySet<string> = new Set([
  "workerd-darwin-arm64.gz",
  "workerd-darwin-arm64.gz.sig",
  "workerd-darwin-x64.gz",
  "workerd-darwin-x64.gz.sig",
  SUMS,
  "workerd-windows-x64.gz",
  "workerd-windows-x64.gz.sig",
  `${SUMS}-windows`,
]);

/** The bucket key of a runtime component's file: only for a component's version and a name its folder has. */
export function homeFileKey(version: string, file: string): string | undefined {
  return HOME_VERSION.test(version) && HOME_FILES.has(file) ? `${HOME}${version}/${file}` : undefined;
}

export interface ReleaseFile {
  readonly download: Download;
  readonly name: string;
  readonly size: number;
  readonly sha256: string;
}

/** A release as the page offers it: its version, and the downloads it has, in `DOWNLOADS` order. */
export interface Release {
  readonly version: string;
  readonly files: readonly ReleaseFile[];
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * A release manifest, `{ "version": "1.4.0", "downloads": { "mac": { "size": 123, "sha256": "…" }, … } }`, or undefined when any part
 * of it can't be read: a page with a wrong checksum is worse than none. Members it doesn't know are left alone, so the manifest can grow.
 */
export function parseRelease(text: string): Release | undefined {
  const manifest = parseJson(text);
  if (!isRecord(manifest) || typeof manifest.version !== "string" || !VERSION.test(manifest.version) || !isRecord(manifest.downloads)) {
    return undefined;
  }
  const { version, downloads } = manifest;
  const files: ReleaseFile[] = [];
  for (const download of DOWNLOADS) {
    const entry = downloads[download];
    if (entry === undefined) {
      continue;
    }
    if (!isRecord(entry) || !Number.isSafeInteger(entry.size) || typeof entry.sha256 !== "string" || !SHA256.test(entry.sha256)) {
      return undefined;
    }
    const size = entry.size as number;
    if (size <= 0 || size > SIZE_MAX) {
      return undefined;
    }
    files.push({ download, name: installerName(download, version), size, sha256: entry.sha256 });
  }
  return files.length === 0 ? undefined : { version, files };
}

/** Whether a feed is one the updater can read: Tauri's static JSON, a version this layout has and at least one system's entry. */
export function isFeed(text: string): boolean {
  const feed = parseJson(text);
  return isRecord(feed) && typeof feed.version === "string" && VERSION.test(feed.version) && isRecord(feed.platforms) && Object.keys(feed.platforms).length > 0;
}
