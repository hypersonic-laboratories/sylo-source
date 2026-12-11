// A desktop release's files for the link Worker's bucket (apps/link/README.md, "Downloads"; docs/ops/desktop-release.md): from the installers
// the release workflow built and signed, it writes the release folder as the Worker reads it, and the two files that promote it; it checks a
// release folder before it is promoted, and the updater's minisign signatures against the key the channel's app trusts.
// tools/ci/desktop-release.sh signs the files and uploads what this writes; nothing here touches the network or holds a private key.
//
//   node tools/src/desktop-release.ts assemble --version <semver> --base <https origin> --dmg <file> --archive <file> --out <folder>
//                                    [--exe <file>] [--appimage <file>] [--deb <file>] [--home <folder>] [--windows-unsigned]
//        each file the updater installs (the archive, the setup, the AppImage) is read with its minisign signature beside it, <file>.sig,
//        and the AppImage and the .deb with their GPG signature, <file>.asc, when it is there
//        with --home <folder>, the runtime component too, from whichever packs the folder holds: the Mac's two (workerd-darwin-<arm64|x64>.gz),
//        Windows' (workerd-windows-x64.gz), or all three, each with its minisign signature beside it, under home/<version>/ for the version
//        src/home/pin.rs pins, and HOME_ORDER, its upload order
//   node tools/src/desktop-release.ts home-version       the runtime component's version (tools/src/home-component.ts, the pin)
//   node tools/src/desktop-release.ts verify-home --from <folder> --pubkey <minisign public key>
//        checks the runtime component's folder (home/<version>/ under <folder>) as a home will: every name the layout's, each group whole or
//        absent, each group's sums true, each pack's signature by that key, and each pack's program the code the app pins
//   node tools/src/desktop-release.ts sign-sums --out <folder> --version <semver>
//        adds SHA256SUMS.asc, which the caller wrote beside SHA256SUMS, to the release's upload order
//   node tools/src/desktop-release.ts verify --version <semver> --from <folder> --pubkey <minisign public key> [--signed-sums]
//        checks a release folder (desktop/releases/<version>/ under <folder>) as promote does: every name the layout's, the sums and the
//        manifest true to the files, every updater signature by that key and bound to that version, and SHA256SUMS.asc there if asked and
//        the release has a Linux file
//   node tools/src/desktop-release.ts promote --version <semver> --base <https origin> --from <folder> --out <folder> --pubkey <key> [--signed-sums]
//        checks the release folder under --from as verify does, then writes desktop/current.json and desktop/latest.json under --out
//   node tools/src/desktop-release.ts pubkey <channel>   the minisign public key the channel's app trusts (apps/desktop/src-tauri/src/updates/channel.rs)
//   node tools/src/desktop-release.ts release-key        the Linux release key committed in apps/link/src/release-key.ts, or nothing
//   node tools/src/desktop-release.ts newer <version> <the feed now live, a file>      exits 0 when <version> is newer, 1 when it isn't
//
// `assemble` makes, under <folder>, the layout the Worker serves: desktop/releases/<version>/ with each installer and signature under the
// names the Worker knows, SHA256SUMS and release.json, then desktop/current.json (a copy of release.json) and desktop/latest.json (Tauri's
// static feed), and two lists: UPLOAD_ORDER, the release folder's keys in the order to upload them, and PROMOTE_ORDER, the two that promote
// it. The feed's `url`s are the files' addresses on <base>, which the updater checks are the feed's own host. Windows' setup and Linux's
// AppImage are in the feed (the updater installs those files themselves); the .deb is offered for download only: a package manager owns it,
// and the feed names no file for it, so a .deb install is never offered an update.
import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { archiveName, archiveProblems, checkedPin, type Pin, PROGRAMS, type Program, programsOf, SYSTEMS, type System } from "./home-component.ts";

// The versions the channels use, as apps/link/src/release.ts reads them: `X.Y.Z`, or `X.Y.Z-staging.N`.
const VERSION = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})(?:-staging\.(0|[1-9]\d{0,8}))?$/;
const SHA256 = /^[0-9a-f]{64}$/;
/** Both Macs' keys in the feed take the one universal archive. */
const MAC_TARGETS = ["darwin-aarch64", "darwin-x86_64"] as const;
/**
 * The updater looks up `<os>-<arch>-<bundle type>` first, the type being the one the bundler wrote into the running program, then `<os>-<arch>`.
 * The AppImage is named by its type alone, so a program installed any other way (a .deb) finds no entry and asks for nothing. Windows has one
 * kind of setup, so its plain key is there too, for a program whose bundler didn't write its type.
 */
const WINDOWS_TARGETS = ["windows-x86_64-nsis", "windows-x86_64"] as const;
const APPIMAGE_TARGETS = ["linux-x86_64-appimage"] as const;

/** Each download's name after `Sylo_<version>_`, as apps/link/src/release.ts names them; the manifest's key for it. */
const DOWNLOAD_NAMES = {
  mac: "universal.dmg",
  windows: "x64-setup.exe",
  "linux-appimage": "amd64.AppImage",
  "linux-deb": "amd64.deb",
} as const;
type Download = keyof typeof DOWNLOAD_NAMES;
/** Linux's downloads, the ones GPG signs. */
const LINUX_DOWNLOADS: readonly Download[] = ["linux-appimage", "linux-deb"];
const ARCHIVE_NAME = "universal.app.tar.gz";
/** The files the updater installs, by the feed keys that offer each: the Mac's archive, Windows' setup, the AppImage. */
const INSTALLED: readonly { readonly name: string; readonly targets: readonly string[] }[] = [
  { name: ARCHIVE_NAME, targets: MAC_TARGETS },
  { name: DOWNLOAD_NAMES.windows, targets: WINDOWS_TARGETS },
  { name: DOWNLOAD_NAMES["linux-appimage"], targets: APPIMAGE_TARGETS },
];
/** Every name a release folder may hold after `Sylo_<version>_`, as apps/link/src/release.ts serves them (its test holds the two together). */
const PREFIXED = new Set<string>([
  ...Object.values(DOWNLOAD_NAMES),
  ARCHIVE_NAME,
  `${ARCHIVE_NAME}.sig`,
  `${DOWNLOAD_NAMES.windows}.sig`,
  `${DOWNLOAD_NAMES["linux-appimage"]}.sig`,
  `${DOWNLOAD_NAMES["linux-appimage"]}.asc`,
  `${DOWNLOAD_NAMES["linux-deb"]}.asc`,
]);
export const SUMS = "SHA256SUMS";
export const SIGNED_SUMS = "SHA256SUMS.asc";
export const MANIFEST = "release.json";
export const CURRENT_KEY = "desktop/current.json";
export const FEED_KEY = "desktop/latest.json";
const RELEASES = "desktop/releases/";

export interface Parts {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  /** The staging build's number; undefined for a release. */
  readonly staging: number | undefined;
}

/** A version's parts, or undefined when it isn't one a channel makes. */
export function parseVersion(text: string): Parts | undefined {
  const [, major, minor, patch, staging] = text.match(VERSION) ?? [];
  if (major === undefined || minor === undefined || patch === undefined) {
    return undefined;
  }
  return { major: Number(major), minor: Number(minor), patch: Number(patch), staging: staging === undefined ? undefined : Number(staging) };
}

/**
 * Semver's order for these versions: X.Y.Z first, and a staging build is before the release it leads to, so 1.2.3-staging.9 < 1.2.3, and the
 * builds of one version go by their number.
 */
export function compareVersions(a: Parts, b: Parts): number {
  for (const [x, y] of [
    [a.major, b.major],
    [a.minor, b.minor],
    [a.patch, b.patch],
  ] as const) {
    if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  if (a.staging === b.staging) {
    return 0;
  }
  if (a.staging === undefined) {
    return 1;
  }
  if (b.staging === undefined) {
    return -1;
  }
  return a.staging < b.staging ? -1 : 1;
}

/** Whether `version` may replace the feed `live` (its text, or undefined where there is none): only a newer one, so a stale run can't take the feed back. */
export function isNewer(version: string, live: string | undefined): boolean {
  const next = parseVersion(version);
  if (next === undefined) {
    return false;
  }
  if (live === undefined) {
    return true;
  }
  let current: unknown;
  try {
    current = JSON.parse(live);
  } catch {
    return true;
  }
  const liveVersion = typeof current === "object" && current !== null ? (current as { version?: unknown }).version : undefined;
  const parts = typeof liveVersion === "string" ? parseVersion(liveVersion) : undefined;
  return parts === undefined || compareVersions(next, parts) > 0;
}

/** A file the updater installs, with its minisign signature as `tauri signer sign` writes it (and, for the AppImage, GPG's when there is one). */
export interface Signed {
  readonly file: Uint8Array;
  readonly signature: string;
  /** GPG's armored detached signature over the file, for a person to check: the AppImage's, when the release is GPG-signed. */
  readonly asc?: string;
}

export interface Built {
  readonly version: string;
  /** The link Worker's origin for this channel, `https://…`, no path. */
  readonly base: string;
  readonly dmg: Uint8Array;
  readonly archive: Uint8Array;
  /** The archive's minisign signature, as `tauri signer sign` writes it. */
  readonly signature: string;
  /** Windows' per-user setup, when this release has one. */
  readonly windows?: Signed;
  /** Windows' setup carries no Authenticode signature: the manifest then says `windowsSigned: false`. */
  readonly windowsUnsigned?: boolean;
  /** Linux's AppImage, when this release has one. */
  readonly appimage?: Signed;
  /** Linux's .deb, when this release has one: a download, never in the feed. */
  readonly deb?: Uint8Array;
  /** GPG's armored detached signature over the .deb, when the release is GPG-signed. */
  readonly debAsc?: string;
  readonly now: Date;
}

export interface File {
  readonly key: string;
  readonly body: Uint8Array | string;
}

export interface Files {
  /** The path under the bucket, and what it holds, in the order to upload them: the release's files, then the two that promote it. */
  readonly files: readonly File[];
}

function sha256(body: Uint8Array | string): string {
  return createHash("sha256").update(body).digest("hex");
}

const bytesOf = (body: Uint8Array | string): Uint8Array => (typeof body === "string" ? new TextEncoder().encode(body) : body);
const textOf = (body: Uint8Array | string): string => (typeof body === "string" ? body : new TextDecoder().decode(body));

function checkBase(base: string): URL {
  const origin = new URL(base);
  if (
    origin.protocol !== "https:" ||
    origin.pathname !== "/" ||
    origin.search !== "" ||
    origin.hash !== "" ||
    origin.username !== "" ||
    origin.password !== ""
  ) {
    throw new Error("the base is an https origin with no path, query, fragment or credentials");
  }
  return origin;
}

/** A minisign signature as `tauri signer sign` writes it: one line of base64, trimmed. */
function oneLine(written: string): string {
  const line = written.trim();
  if (line === "" || /\s/.test(line)) {
    throw new Error("the signature is one line of base64, as `tauri signer sign` writes it");
  }
  return line;
}

const ARMOR_BEGIN = "-----BEGIN PGP SIGNATURE-----";
const ARMOR_END = "-----END PGP SIGNATURE-----";

/** GPG's armored detached signature (`gpg --armor --detach-sign`), as one block, with a newline at its end. */
export function armoredSignature(written: string): string {
  const text = written.replace(/\r\n/g, "\n").trim();
  if (!text.startsWith(ARMOR_BEGIN) || !text.endsWith(ARMOR_END) || text.indexOf(ARMOR_BEGIN, 1) !== -1) {
    throw new Error("a GPG signature is one armored block, as `gpg --armor --detach-sign` writes it");
  }
  return `${text}\n`;
}

function checkVersion(version: string): void {
  if (parseVersion(version) === undefined) {
    throw new Error(`'${version}' isn't a version a channel makes (X.Y.Z or X.Y.Z-staging.N)`);
  }
}

/** The release folder of a built release: its files in upload order, then SHA256SUMS and release.json. Throws on anything the Worker or the updater wouldn't take. */
export function releaseFolder(built: Built): File[] {
  checkVersion(built.version);
  checkBase(built.base);
  if (built.dmg.length === 0 || built.archive.length === 0) {
    throw new Error("the DMG and the archive aren't empty");
  }
  const prefix = `Sylo_${built.version}_`;
  const text = (body: string): Uint8Array => new TextEncoder().encode(body);
  // Each file of the release in the order it is uploaded, the sums and the manifest then listing exactly these.
  const parts: { name: string; body: Uint8Array }[] = [
    { name: `${prefix}${DOWNLOAD_NAMES.mac}`, body: built.dmg },
    { name: `${prefix}${ARCHIVE_NAME}`, body: built.archive },
    { name: `${prefix}${ARCHIVE_NAME}.sig`, body: text(`${oneLine(built.signature)}\n`) },
  ];
  const downloads: Partial<Record<Download, { size: number; sha256: string }>> = { mac: { size: built.dmg.length, sha256: sha256(built.dmg) } };
  const add = (download: Download, signed: Signed, withSignature: boolean): void => {
    if (signed.file.length === 0) {
      throw new Error(`the ${download} file isn't empty`);
    }
    const name = `${prefix}${DOWNLOAD_NAMES[download]}`;
    parts.push({ name, body: signed.file });
    if (withSignature) {
      parts.push({ name: `${name}.sig`, body: text(`${oneLine(signed.signature)}\n`) });
    }
    if (signed.asc !== undefined) {
      parts.push({ name: `${name}.asc`, body: text(armoredSignature(signed.asc)) });
    }
    downloads[download] = { size: signed.file.length, sha256: sha256(signed.file) };
  };
  if (built.windows !== undefined) {
    if (built.windows.asc !== undefined) {
      throw new Error("Windows' setup is signed by Authenticode, not GPG");
    }
    add("windows", built.windows, true);
  } else if (built.windowsUnsigned === true) {
    throw new Error("a release without Windows' setup can't say the setup is unsigned");
  }
  if (built.appimage !== undefined) {
    add("linux-appimage", built.appimage, true);
  }
  if (built.deb !== undefined) {
    add("linux-deb", { file: built.deb, signature: "", ...(built.debAsc === undefined ? {} : { asc: built.debAsc }) }, false);
  } else if (built.debAsc !== undefined) {
    throw new Error("a .deb's GPG signature came without the .deb");
  }
  const sums = parts.map(({ name, body }) => `${sha256(body)}  ${name}\n`).join("");
  // A member the page leaves alone, there only when the setup is unsigned, so every other release's manifest is as it always was.
  const unsigned = built.windowsUnsigned === true ? { windowsSigned: false } : {};
  const manifest = `${JSON.stringify({ version: built.version, downloads, ...unsigned })}\n`;
  const release = `${RELEASES}${built.version}/`;
  return [
    ...parts.map(({ name, body }) => ({ key: `${release}${name}`, body })),
    { key: `${release}${SUMS}`, body: sums },
    { key: `${release}${MANIFEST}`, body: manifest },
  ];
}

/** A release folder's files by name (no folder), as `releaseFolder` writes them or the bucket holds them. */
export type Folder = ReadonlyMap<string, Uint8Array | string>;

/**
 * The two files that promote a release folder: current.json, a copy of its release.json, and the feed, with an entry for each file the
 * updater installs that the folder holds, its signature read from the folder. The release folder must have passed `checkRelease` first.
 */
export function promoteFiles(version: string, base: string, folder: Folder, now: Date): File[] {
  checkVersion(version);
  const origin = checkBase(base);
  const manifest = folder.get(MANIFEST);
  if (manifest === undefined) {
    throw new Error(`the release has no ${MANIFEST}`);
  }
  const prefix = `Sylo_${version}_`;
  const platforms: Record<string, { signature: string; url: string }> = {};
  for (const { name, targets } of INSTALLED) {
    const signature = folder.get(`${prefix}${name}.sig`);
    if (!folder.has(`${prefix}${name}`) || signature === undefined) {
      continue;
    }
    const url = `${origin.origin}/download/${RELEASES}${version}/${prefix}${name}`;
    for (const target of targets) {
      platforms[target] = { signature: oneLine(textOf(signature)), url };
    }
  }
  if (platforms[MAC_TARGETS[0]] === undefined) {
    throw new Error("the release has no signed Mac archive for the feed");
  }
  const feed = `${JSON.stringify({ version, notes: "", pub_date: now.toISOString().replace(/\.\d{3}Z$/, "Z"), platforms })}\n`;
  return [
    { key: CURRENT_KEY, body: textOf(manifest) },
    { key: FEED_KEY, body: feed },
  ];
}

/** The release folder, `current.json` and the feed for a built release. Throws on anything the Worker or the updater wouldn't take. */
export function assemble(built: Built): Files {
  const folder = releaseFolder(built);
  const byName = new Map(folder.map(({ key, body }) => [key.slice(key.lastIndexOf("/") + 1), body]));
  return { files: [...folder, ...promoteFiles(built.version, built.base, byName, built.now)] };
}

/** The upload order with SHA256SUMS.asc right after SHA256SUMS, so a person never finds the sums without their signature once both are up. */
export function withSignedSums(order: readonly string[], version: string): string[] {
  const sums = `${RELEASES}${version}/${SUMS}`;
  const signed = `${RELEASES}${version}/${SIGNED_SUMS}`;
  const at = order.indexOf(sums);
  if (at === -1) {
    throw new Error(`the upload order has no ${sums}`);
  }
  if (order.includes(signed)) {
    throw new Error(`the upload order has ${signed} already`);
  }
  return [...order.slice(0, at + 1), signed, ...order.slice(at + 1)];
}

/** The parts of a minisign public key, as `tauri signer generate` writes it (base64 of minisign's two lines) or as its second line alone. */
interface PublicKey {
  readonly keyId: string;
  readonly key: Uint8Array;
}

function base64(text: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) {
    throw new Error("not base64");
  }
  return Uint8Array.from(Buffer.from(text, "base64"));
}

/** Minisign's own text out of Tauri's base64 wrapping, or the text as it is when it is minisign's already. */
function minisignLines(written: string): string[] {
  const trimmed = written.trim();
  const text = trimmed.startsWith("untrusted comment:") ? trimmed : Buffer.from(base64(trimmed)).toString("utf8");
  return text.replace(/\r\n/g, "\n").split("\n");
}

export function parsePublicKey(written: string): PublicKey {
  const lines = minisignLines(written);
  const line = lines.length === 1 ? lines[0] : lines[1];
  const bytes = base64(line ?? "");
  if (bytes.length !== 42 || bytes[0] !== 0x45 || bytes[1] !== 0x64) {
    throw new Error("not a minisign Ed25519 public key");
  }
  return { keyId: Buffer.from(bytes.subarray(2, 10)).toString("hex"), key: bytes.subarray(10) };
}

function ed25519(key: Uint8Array) {
  return createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(key).toString("base64url") }, format: "jwk" });
}

/** What a minisign signature says when it holds: the version Tauri bound into its trusted comment (`--app-version`). */
export interface Verified {
  readonly version: string | undefined;
}

/**
 * Checks a minisign signature over `file` (the `.sig`'s text, as `tauri signer sign` writes it) against `publicKey`: the key id, the signature
 * over the file (or its BLAKE2b-512, which Tauri signs), and the global signature over the trusted comment. Throws when any part fails.
 */
export function verifyMinisign(publicKey: string, file: Uint8Array, signature: string): Verified {
  const key = parsePublicKey(publicKey);
  const lines = minisignLines(signature);
  const [, sigLine, trusted, globalLine] = lines;
  if (sigLine === undefined || trusted === undefined || globalLine === undefined || !trusted.startsWith("trusted comment: ")) {
    throw new Error("not a minisign signature: four lines, the third a trusted comment");
  }
  const sig = base64(sigLine);
  const algorithm = Buffer.from(sig.subarray(0, 2)).toString("latin1");
  if (sig.length !== 74 || (algorithm !== "Ed" && algorithm !== "ED")) {
    throw new Error("not a minisign Ed25519 signature");
  }
  const keyId = Buffer.from(sig.subarray(2, 10)).toString("hex");
  if (keyId !== key.keyId) {
    throw new Error(`signed by key ${keyId.toUpperCase()}, not ${key.keyId.toUpperCase()}, the key the app trusts`);
  }
  const signed = algorithm === "ED" ? createHash("blake2b512").update(file).digest() : file;
  const publicKeyObject = ed25519(key.key);
  if (!verifySignature(null, signed, publicKeyObject, sig.subarray(10))) {
    throw new Error("the signature doesn't hold for the file");
  }
  const comment = trusted.slice("trusted comment: ".length);
  const global = base64(globalLine);
  if (global.length !== 64 || !verifySignature(null, Buffer.concat([sig.subarray(10), Buffer.from(comment, "utf8")]), publicKeyObject, global)) {
    throw new Error("the trusted comment's signature doesn't hold");
  }
  const [, version] = comment.match(/(?:^|\t)version:([^\t]+)/) ?? [];
  return { version };
}

export interface Check {
  readonly version: string;
  readonly folder: Folder;
  /** The minisign public key the channel's app trusts. */
  readonly publicKey: string;
  /** Whether SHA256SUMS must come with GPG's signature when the release has a Linux file (a production release; one without Linux has none). */
  readonly signedSums: boolean;
}

/**
 * What is wrong with a release folder, or nothing: every name one the layout has; SHA256SUMS listing every file but itself, its signature
 * and the manifest, each sum true; release.json naming this version and each download it lists with that file's size and sum, the Mac's
 * among them; every updater file signed by the app's key and bound to this version; GPG's signatures in their armor (checked by gpg itself).
 */
export function checkRelease(check: Check): string[] {
  const { version, folder } = check;
  if (parseVersion(version) === undefined) {
    return [`'${version}' isn't a version a channel makes`];
  }
  const prefix = `Sylo_${version}_`;
  return [
    ...unknownNames(folder, prefix),
    ...sumsProblems(folder),
    ...gpgProblems(folder, prefix, check.signedSums),
    ...manifestProblems(folder, version, prefix),
    ...signatureProblems(folder, version, prefix, check.publicKey),
  ];
}

/** Each name in the folder the layout doesn't have. */
function unknownNames(folder: Folder, prefix: string): string[] {
  return [...folder.keys()]
    .filter((name) => !(name === SUMS || name === SIGNED_SUMS || name === MANIFEST || (name.startsWith(prefix) && PREFIXED.has(name.slice(prefix.length)))))
    .map((name) => `${name} isn't a name the release layout has`);
}

/** A sums file (SHA256SUMS, or a component's group's) as `<sum>  <name>` lines, or the line that isn't one. */
function parseSums(text: string, file = SUMS): { listed: Map<string, string>; problems: string[] } {
  const listed = new Map<string, string>();
  const problems: string[] = [];
  for (const line of text.split("\n").filter((entry) => entry !== "")) {
    const [, sum, name] = line.match(/^([0-9a-f]{64}) {2}(\S+)$/) ?? [];
    if (sum === undefined || name === undefined || listed.has(name)) {
      problems.push(`${file} has a line that isn't one file's sum: ${JSON.stringify(line)}`);
    } else {
      listed.set(name, sum);
    }
  }
  return { listed, problems };
}

/** SHA256SUMS lists every file but itself, its signature and the manifest, each sum true. */
function sumsProblems(folder: Folder): string[] {
  const sums = folder.get(SUMS);
  if (sums === undefined) {
    return [`no ${SUMS}`];
  }
  const { listed, problems } = parseSums(textOf(sums));
  for (const [name, body] of folder) {
    if (name === SUMS || name === SIGNED_SUMS || name === MANIFEST) {
      continue;
    }
    const sum = listed.get(name);
    if (sum === undefined) {
      problems.push(`${name} isn't in ${SUMS}`);
    } else if (sum !== sha256(body)) {
      problems.push(`${name}'s SHA-256 isn't the one ${SUMS} lists`);
    }
  }
  for (const name of listed.keys()) {
    if (!folder.has(name)) {
      problems.push(`${SUMS} lists ${name}, which the release doesn't hold`);
    }
  }
  return problems;
}

/**
 * Production's sums come with GPG's signature once the release has a Linux file, which a person checks by it; a release of the Mac's and
 * Windows' alone (production's while Linux is left out of it) has none. Every .asc is one armored block.
 */
function gpgProblems(folder: Folder, prefix: string, signedSums: boolean): string[] {
  const linux = LINUX_DOWNLOADS.some((download) => folder.has(`${prefix}${DOWNLOAD_NAMES[download]}`));
  const problems = signedSums && linux && !folder.has(SIGNED_SUMS) ? [`no ${SIGNED_SUMS}: a production release with a Linux file has its sums GPG-signed`] : [];
  for (const [name, body] of folder) {
    if (name.endsWith(".asc") && !isArmored(textOf(body))) {
      problems.push(`${name} isn't an armored GPG signature`);
    }
  }
  return problems;
}

function isArmored(text: string): boolean {
  try {
    armoredSignature(text);
    return true;
  } catch {
    return false;
  }
}

/** The manifest's downloads, when release.json is this version's; undefined otherwise. */
function manifestDownloads(folder: Folder, version: string): Record<string, unknown> | undefined {
  const text = folder.get(MANIFEST);
  let manifest: unknown;
  try {
    manifest = text === undefined ? undefined : JSON.parse(textOf(text));
  } catch {
    return undefined;
  }
  if (typeof manifest !== "object" || manifest === null) {
    return undefined;
  }
  const { version: named, downloads } = manifest as { version?: unknown; downloads?: unknown };
  return named === version && typeof downloads === "object" && downloads !== null ? (downloads as Record<string, unknown>) : undefined;
}

/** One download the manifest lists: one the page knows, held by the release, with its size and sum. */
function downloadProblems(folder: Folder, prefix: string, download: string, entry: unknown): string[] {
  if (!(download in DOWNLOAD_NAMES)) {
    return [`${MANIFEST} lists a download the page doesn't know: ${download}`];
  }
  const name = `${prefix}${DOWNLOAD_NAMES[download as Download]}`;
  const body = folder.get(name);
  const { size, sha256: sum } = (typeof entry === "object" && entry !== null ? entry : {}) as { size?: unknown; sha256?: unknown };
  if (body === undefined) {
    return [`${MANIFEST} lists ${name}, which the release doesn't hold`];
  }
  const same = size === bytesOf(body).length && typeof sum === "string" && SHA256.test(sum) && sum === sha256(body);
  return same ? [] : [`${MANIFEST}'s size or SHA-256 of ${name} isn't the file's`];
}

/** release.json names this version and each download it lists with that file's size and sum, every installer the folder holds, the Mac's among them. */
function manifestProblems(folder: Folder, version: string, prefix: string): string[] {
  const downloads = manifestDownloads(folder, version);
  if (downloads === undefined) {
    return [`${MANIFEST} isn't this version's manifest`];
  }
  const problems = Object.entries(downloads).flatMap(([download, entry]) => downloadProblems(folder, prefix, download, entry));
  for (const download of Object.keys(DOWNLOAD_NAMES) as Download[]) {
    if (folder.has(`${prefix}${DOWNLOAD_NAMES[download]}`) && !(download in downloads)) {
      problems.push(`the release holds ${prefix}${DOWNLOAD_NAMES[download]}, which ${MANIFEST} doesn't list`);
    }
  }
  if (!("mac" in downloads)) {
    problems.push(`${MANIFEST} lists no Mac download`);
  }
  return problems;
}

/** Every file the updater installs comes with its .sig, made by the app's key and bound to this version; the Mac's archive is always there. */
function signatureProblems(folder: Folder, version: string, prefix: string, publicKey: string): string[] {
  return INSTALLED.flatMap(({ name }) =>
    installedProblems(folder.get(`${prefix}${name}`), folder.get(`${prefix}${name}.sig`), `${prefix}${name}`, version, publicKey),
  );
}

function installedProblems(
  file: Uint8Array | string | undefined,
  signature: Uint8Array | string | undefined,
  name: string,
  version: string,
  publicKey: string,
): string[] {
  if (file === undefined && signature === undefined) {
    return name.endsWith(ARCHIVE_NAME) ? [`no ${name}: the Mac's updater archive is in every release`] : [];
  }
  if (file === undefined || signature === undefined) {
    return [`${name} and its .sig come together`];
  }
  try {
    const signed = verifyMinisign(publicKey, bytesOf(file), textOf(signature));
    return signed.version === version ? [] : [`${name}.sig is bound to version ${signed.version ?? "none"}, not ${version}`];
  } catch (error) {
    return [`${name}.sig: ${error instanceof Error ? error.message : String(error)}`];
  }
}

// --- the runtime component -----------------------------------------------------------------------------------------------------------------

/**
 * Your Sylo's runtime component, which a home downloads once, when it is first chosen (src/home/component): under `home/<version>/`, the
 * version the app pins, a group of files for each system, each its packs and their minisign signatures, then its sums file. A group is the
 * same for every app release that pins this version, so each is published once and never changed (`tools/ci/desktop-release.sh publish`
 * leaves one that is there), and Windows' can go up beside the Mac's in a folder published before it.
 */
export const HOME = "home/";
export const HOME_ORDER = "HOME_ORDER";
const HOME_VERSION = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,9})\.(0|[1-9]\d{0,4})$/;
/** Each group's sums file: the Mac's has the name it had before Windows had a group of its own. */
export const HOME_SUMS: Readonly<Record<System, string>> = { darwin: SUMS, windows: `${SUMS}-windows` };
const groupNames = (system: System): readonly string[] => [
  ...programsOf(system).flatMap((id) => [archiveName(id), `${archiveName(id)}.sig`]),
  HOME_SUMS[system],
];
/** Each group's names, in the order they are uploaded: each pack then its signature, the sums file last, so its presence says the group is whole. */
export const HOME_NAMES: Readonly<Record<System, readonly string[]>> = { darwin: groupNames("darwin"), windows: groupNames("windows") };
const ALL_HOME_NAMES: readonly string[] = SYSTEMS.flatMap((system) => HOME_NAMES[system]);
const SYSTEM_NAMES: Readonly<Record<System, string>> = { darwin: "the Mac's", windows: "Windows'" };

/**
 * The component's folder: each group whose packs are all here (the Mac's first), its packs and their signatures (`tauri signer sign`'s,
 * bound to the component's version), then its sums file. Throws on a group half here, or on no pack at all.
 */
export function homeFolder(version: string, packs: Readonly<Partial<Record<Program, Signed>>>): File[] {
  if (!HOME_VERSION.test(version)) {
    throw new Error(`'${version}' isn't a runtime component's version`);
  }
  const files: { name: string; body: Uint8Array }[] = [];
  for (const system of SYSTEMS) {
    const programs = programsOf(system);
    const here = programs.flatMap((id) => {
      const pack = packs[id];
      return pack === undefined ? [] : [{ id, ...pack }];
    });
    if (here.length === 0) {
      continue;
    }
    if (here.length !== programs.length) {
      const together = programs.map(archiveName).join(" and ");
      throw new Error(`${SYSTEM_NAMES[system]} group is ${together} together, not ${here.map(({ id }) => archiveName(id)).join(", ")} alone`);
    }
    const parts = here.flatMap(({ id, file, signature }) => {
      if (file.length === 0) {
        throw new Error(`the ${id} pack isn't empty`);
      }
      return [
        { name: archiveName(id), body: file },
        { name: `${archiveName(id)}.sig`, body: new TextEncoder().encode(`${oneLine(signature)}\n`) },
      ];
    });
    const sums = parts.map(({ name, body }) => `${sha256(body)}  ${name}\n`).join("");
    files.push(...parts, { name: HOME_SUMS[system], body: new TextEncoder().encode(sums) });
  }
  if (files.length === 0) {
    throw new Error(`the component has no pack: ${PROGRAMS.map(({ id }) => archiveName(id)).join(", ")}`);
  }
  return files.map(({ name, body }) => ({ key: `${HOME}${version}/${name}`, body }));
}

/**
 * What is wrong with the component's folder (its files by name), or nothing: every name the layout's, each group wholly there or wholly
 * absent and at least one there, each group's sums file listing exactly its files with true sums, each pack signed by the key the channel's
 * app trusts and bound to this version, and each pack's program the code `pin` names.
 */
export function checkHome(folder: Folder, pin: Pin, publicKey: string): string[] {
  const problems = [...folder.keys()].filter((name) => !ALL_HOME_NAMES.includes(name)).map((name) => `${name} isn't a name the component's folder has`);
  const groups = SYSTEMS.filter((system) => HOME_NAMES[system].some((name) => folder.has(name)));
  if (groups.length === 0) {
    problems.push(`the component's folder holds no group: ${SYSTEMS.map((system) => HOME_SUMS[system]).join(" or ")} and the packs it lists`);
  }
  for (const system of groups) {
    problems.push(...HOME_NAMES[system].filter((name) => !folder.has(name)).map((name) => `the component's folder has no ${name}`));
    problems.push(...homeSumsProblems(folder, system));
    for (const id of programsOf(system)) {
      problems.push(...packProblems(folder, id, pin, publicKey));
    }
  }
  return problems;
}

/** A group's sums file lists exactly its other files, each sum true. */
function homeSumsProblems(folder: Folder, system: System): string[] {
  const file = HOME_SUMS[system];
  const sums = folder.get(file);
  if (sums === undefined) {
    return [];
  }
  const { listed, problems } = parseSums(textOf(sums), file);
  const files = HOME_NAMES[system].filter((name) => name !== file);
  for (const name of files) {
    const body = folder.get(name);
    if (body !== undefined && listed.get(name) !== sha256(body)) {
      problems.push(`${name}'s SHA-256 isn't the one ${file} lists`);
    }
  }
  problems.push(...[...listed.keys()].filter((name) => !files.includes(name)).map((name) => `${file} lists ${name}, which isn't one of its group's files`));
  if (listed.size !== files.length) {
    problems.push(`${file} lists ${listed.size} files, not its group's ${files.length}`);
  }
  return problems;
}

/** One pack: signed by the channel's key for the component's version, and unpacking to the pinned code. */
function packProblems(folder: Folder, id: Program, pin: Pin, publicKey: string): string[] {
  const [pack, signature] = [folder.get(archiveName(id)), folder.get(`${archiveName(id)}.sig`)];
  if (pack === undefined || signature === undefined) {
    return [];
  }
  const problems = archiveProblems(bytesOf(pack), id, pin);
  try {
    const signed = verifyMinisign(publicKey, bytesOf(pack), textOf(signature));
    if (signed.version !== pin.version) {
      problems.unshift(`${archiveName(id)}.sig is bound to version ${signed.version ?? "none"}, not ${pin.version}`);
    }
  } catch (error) {
    problems.unshift(`${archiveName(id)}.sig: ${error instanceof Error ? error.message : String(error)}`);
  }
  return problems;
}

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const TAURI = join(ROOT, "apps/desktop/src-tauri");

/** Where the app's channels and their updater keys are compiled from. */
export const CHANNEL_TABLE = "src/updates/channel.rs";

/**
 * The minisign public key the channel's app is built to trust: its entry's `key` in the app's channel table (apps/desktop/src-tauri/
 * src/updates/channel.rs), a string literal or a `const` holding one. A channel whose key is `None` trusts none, so nothing is published for it.
 */
export function channelPublicKey(channel: string, read: (path: string) => string = (path) => readFileSync(path, "utf8")): string {
  if (channel !== "staging" && channel !== "production") {
    throw new Error(`no channel named '${channel}': staging or production`);
  }
  const table = read(join(TAURI, CHANNEL_TABLE));
  // Each entry is `Channel { name: "…", …, key: … }`, with no brace inside.
  const entry = [...table.matchAll(/Channel\s*\{([^{}]*)\}/g)].map((found) => found[1] ?? "").find((body) => body.includes(`name: "${channel}"`));
  if (entry === undefined) {
    throw new Error(`${CHANNEL_TABLE} has no ${channel} channel`);
  }
  const named = entry.match(/\bkey:\s*(None|Some\(\s*(?:"([^"]*)"|([A-Z][A-Z0-9_]*))\s*\))/);
  if (named === null) {
    throw new Error(`${CHANNEL_TABLE}'s ${channel} channel names no key`);
  }
  const [, which, literal, constant] = named;
  if (which === "None") {
    throw new Error(`the ${channel} app trusts no updater key yet (${CHANNEL_TABLE})`);
  }
  const key = literal ?? (constant === undefined ? undefined : table.match(new RegExp(`const ${constant}: &str =\\s*"([^"]*)";`))?.[1]);
  if (key === undefined || key === "") {
    throw new Error(`${CHANNEL_TABLE}'s ${channel} key can't be read`);
  }
  parsePublicKey(key);
  return key;
}

function newerCommand(args: readonly string[]): number {
  const [version, file] = args;
  if (version === undefined || file === undefined) {
    process.stderr.write("usage: desktop-release.ts newer <version> <the live feed's file>\n");
    return 2;
  }
  let live: string | undefined;
  try {
    live = readFileSync(file, "utf8");
  } catch {
    live = undefined;
  }
  return isNewer(version, live) ? 0 : 1;
}

/** A file the updater installs, with the signature `tauri signer sign` wrote beside it as `<file>.sig`, and GPG's as `<file>.asc` if there. */
function signedFile(file: string | undefined, gpg: boolean): Signed | undefined {
  if (file === undefined) {
    return undefined;
  }
  const asc = gpg && existsSync(`${file}.asc`) ? readFileSync(`${file}.asc`, "utf8") : undefined;
  return { file: readFileSync(file), signature: readFileSync(`${file}.sig`, "utf8"), ...(asc === undefined ? {} : { asc }) };
}

function writeFiles(out: string, files: readonly File[]): void {
  for (const { key, body } of files) {
    const path = join(out, key);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
  }
}

const writeOrder = (path: string, keys: readonly string[]): void => writeFileSync(path, `${keys.join("\n")}\n`);

/** The component's packs in the folder `home`, each with its signature beside it: whichever of them are there. */
function homePacks(home: string): Partial<Record<Program, Signed>> {
  const packs: Partial<Record<Program, Signed>> = {};
  for (const { id } of PROGRAMS) {
    const pack = join(home, archiveName(id));
    const signed = existsSync(pack) ? signedFile(pack, false) : undefined;
    if (signed !== undefined) {
      packs[id] = signed;
    }
  }
  return packs;
}

function assembleCommand(args: readonly string[]): number {
  const { values } = parseArgs({
    args,
    options: {
      version: { type: "string" },
      base: { type: "string" },
      dmg: { type: "string" },
      archive: { type: "string" },
      exe: { type: "string" },
      appimage: { type: "string" },
      deb: { type: "string" },
      home: { type: "string" },
      out: { type: "string" },
      "windows-unsigned": { type: "boolean" },
    },
    strict: true,
  });
  const { version, base, dmg, archive, out, exe, appimage, deb, home } = values;
  if (!version || !base || !dmg || !archive || !out) {
    process.stderr.write(
      "usage: desktop-release.ts assemble --version V --base ORIGIN --dmg FILE --archive FILE --out FOLDER [--exe FILE] [--appimage FILE] [--deb FILE]\n" +
        "         [--home FOLDER] [--windows-unsigned]\n" +
        "  (the archive, --exe and --appimage are read with their signature beside them, as FILE.sig; --appimage and --deb with FILE.asc when there;\n" +
        "  --home holds workerd-darwin-arm64.gz and workerd-darwin-x64.gz, workerd-windows-x64.gz, or all three, each with its .sig;\n" +
        "  --windows-unsigned says --exe carries no Authenticode signature, which release.json then says as windowsSigned: false)\n",
    );
    return 2;
  }
  const windows = signedFile(exe, false);
  const image = signedFile(appimage, true);
  const debAsc = deb !== undefined && existsSync(`${deb}.asc`) ? readFileSync(`${deb}.asc`, "utf8") : undefined;
  const folder = releaseFolder({
    version,
    base,
    dmg: readFileSync(dmg),
    archive: readFileSync(archive),
    signature: readFileSync(`${archive}.sig`, "utf8"),
    ...(windows === undefined ? {} : { windows }),
    ...(values["windows-unsigned"] === true ? { windowsUnsigned: true } : {}),
    ...(image === undefined ? {} : { appimage: image }),
    ...(deb === undefined ? {} : { deb: readFileSync(deb) }),
    ...(debAsc === undefined ? {} : { debAsc }),
    now: new Date(),
  });
  const byName = new Map(folder.map(({ key, body }) => [key.slice(key.lastIndexOf("/") + 1), body]));
  const promoted = promoteFiles(version, base, byName, new Date());
  writeFiles(out, [...folder, ...promoted]);
  writeOrder(
    join(out, "UPLOAD_ORDER"),
    folder.map((file) => file.key),
  );
  writeOrder(
    join(out, "PROMOTE_ORDER"),
    promoted.map((file) => file.key),
  );
  if (home !== undefined) {
    const component = homeFolder(checkedPin().version, homePacks(home));
    writeFiles(out, component);
    writeOrder(
      join(out, HOME_ORDER),
      component.map((file) => file.key),
    );
  }
  return 0;
}

/** The component's folder, `home/<version>/` under `from`, for the version the app pins, its files by name. */
function readHome(from: string, version: string): Map<string, Uint8Array> {
  const dir = join(from, HOME, version);
  if (!existsSync(dir)) {
    throw new Error(`no runtime component's folder at ${dir}`);
  }
  return new Map(readdirSync(dir).map((name) => [name, Uint8Array.from(readFileSync(join(dir, name)))]));
}

function verifyHomeCommand(args: readonly string[]): number {
  const { values } = parseArgs({ args, options: { from: { type: "string" }, pubkey: { type: "string" } }, strict: true });
  if (!values.from || !values.pubkey) {
    process.stderr.write("usage: desktop-release.ts verify-home --from FOLDER --pubkey KEY\n");
    return 2;
  }
  const pin = checkedPin();
  const problems = checkHome(readHome(values.from, pin.version), pin, values.pubkey);
  if (problems.length > 0) {
    process.stderr.write(`desktop-release: the runtime component ${pin.version} doesn't hold:\n${problems.map((problem) => `  - ${problem}\n`).join("")}`);
    return 1;
  }
  return 0;
}

function signSumsCommand(args: readonly string[]): number {
  const { values } = parseArgs({ args, options: { out: { type: "string" }, version: { type: "string" } }, strict: true });
  const { out, version } = values;
  if (!out || !version) {
    process.stderr.write("usage: desktop-release.ts sign-sums --out FOLDER --version V\n");
    return 2;
  }
  checkVersion(version);
  const asc = join(out, RELEASES, version, SIGNED_SUMS);
  writeFileSync(asc, armoredSignature(readFileSync(asc, "utf8")));
  const order = readFileSync(join(out, "UPLOAD_ORDER"), "utf8")
    .split("\n")
    .filter((key) => key !== "");
  writeOrder(join(out, "UPLOAD_ORDER"), withSignedSums(order, version));
  return 0;
}

/** The release folder `desktop/releases/<version>/` under `from`, its files by name. */
function readFolder(from: string, version: string): Map<string, Uint8Array> {
  checkVersion(version);
  const dir = join(from, RELEASES, version);
  if (!existsSync(dir)) {
    throw new Error(`no release folder at ${dir}`);
  }
  return new Map(readdirSync(dir).map((name) => [name, Uint8Array.from(readFileSync(join(dir, name)))]));
}

function checkCommand(args: readonly string[], promote: boolean): number {
  const { values } = parseArgs({
    args,
    options: {
      version: { type: "string" },
      base: { type: "string" },
      from: { type: "string" },
      out: { type: "string" },
      pubkey: { type: "string" },
      "signed-sums": { type: "boolean", default: false },
    },
    strict: true,
  });
  const { version, base, from, out, pubkey } = values;
  if (!version || !from || !pubkey || (promote && (!base || !out))) {
    process.stderr.write(
      promote
        ? "usage: desktop-release.ts promote --version V --base ORIGIN --from FOLDER --out FOLDER --pubkey KEY [--signed-sums]\n"
        : "usage: desktop-release.ts verify --version V --from FOLDER --pubkey KEY [--signed-sums]\n",
    );
    return 2;
  }
  const folder = readFolder(from, version);
  const problems = checkRelease({ version, folder, publicKey: pubkey, signedSums: values["signed-sums"] });
  if (problems.length > 0) {
    process.stderr.write(`desktop-release: release ${version} doesn't hold:\n${problems.map((problem) => `  - ${problem}\n`).join("")}`);
    return 1;
  }
  if (promote && base && out) {
    const promoted = promoteFiles(version, base, folder, new Date());
    writeFiles(out, promoted);
    writeOrder(
      join(out, "PROMOTE_ORDER"),
      promoted.map((file) => file.key),
    );
  }
  return 0;
}

async function releaseKeyCommand(): Promise<number> {
  const module = (await import(new URL("../../apps/link/src/release-key.ts", import.meta.url).href)) as { RELEASE_KEY_ARMORED: string };
  if (module.RELEASE_KEY_ARMORED.trim() !== "") {
    process.stdout.write(`${module.RELEASE_KEY_ARMORED.trim()}\n`);
  }
  return 0;
}

async function main(argv: readonly string[]): Promise<number> {
  const [mode, ...rest] = argv;
  switch (mode) {
    case "newer":
      return newerCommand(rest);
    case "assemble":
      return assembleCommand(rest);
    case "sign-sums":
      return signSumsCommand(rest);
    case "home-version":
      process.stdout.write(`${checkedPin().version}\n`);
      return 0;
    case "verify-home":
      return verifyHomeCommand(rest);
    case "verify":
      return checkCommand(rest, false);
    case "promote":
      return checkCommand(rest, true);
    case "pubkey":
      process.stdout.write(`${channelPublicKey(rest[0] ?? "")}\n`);
      return 0;
    case "release-key":
      return await releaseKeyCommand();
    default:
      process.stderr.write(
        "usage: desktop-release.ts assemble | sign-sums | verify | verify-home | promote | home-version | pubkey <channel> | release-key | newer <version> <file>\n",
      );
      return 2;
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`desktop-release: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
