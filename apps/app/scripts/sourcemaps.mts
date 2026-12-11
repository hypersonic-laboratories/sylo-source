// Uploads the phone bundles' source maps to our GlitchTip, and nowhere else, so an error from a phone names the file, line and function it
// happened in. Each exported bundle carries the debug id Expo gives it (metro.config.js); the app's events name it, and GlitchTip finds the map
// uploaded under that id. Run as `node scripts/sourcemaps.mts <command>` from apps/app:
//   update <android|ios>  CI, after `eas update` exported the platform's bundles to dist/ (scripts/eas-ship.sh)
//   build                 EAS Build's eas-build-on-success hook: the bundle the native build embeds, which a fresh install runs first
//   probe <options>       sends one content-free event whose frame only an uploaded map resolves; `update` prints the command, run from
//                         anywhere in a checkout
// The address comes from the app's own DSN, held to our GlitchTip's hosts as the app holds its events. The token, GLITCHTIP_UPLOAD_TOKEN,
// needs project:releases. Without either nothing is uploaded, and a failed upload never fails the ship or the build. A production build's token
// is PRODUCTION_GLITCHTIP_UPLOAD_TOKEN, and it reads no other: staging's builds keep theirs in the same EAS environment.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

/** The organization our GlitchTip's projects belong to. GlitchTip keeps uploads per organization and finds them by debug id alone. */
export const ORGANIZATION = "hypersonic";
/** Production's GlitchTip; other environments may also send to the address Railway generates, as the app may (src/core/errors/options.ts). */
const PRODUCTION_HOST = "errors.sylo.im";
const GENERATED_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.up\.railway\.app$/;
const DEBUG_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const PLATFORMS = ["android", "ios"] as const;
export type Platform = (typeof PLATFORMS)[number];
/** The bundle as the app's sender names it in every event from a phone, whether the build's own or an update. */
export const BUNDLE_FILE: Readonly<Record<Platform, string>> = { android: "index.android.bundle", ios: "main.jsbundle" };
/** Where an iOS build's composed map lands unless eas.json's SOURCEMAP_FILE says otherwise, and where an Android build's is gathered. */
const EMBEDDED_MAP = "dist/embedded/main.jsbundle.map";
/** What React Native's Gradle plugin writes for the release variant: the Hermes bundle, the map composed for it, and the bundler's map. */
const ANDROID_BUILD = {
  bundle: "android/app/build/generated/assets/react/release/index.android.bundle",
  map: "android/app/build/generated/sourcemaps/react/release/index.android.bundle.map",
  packagerMap: "android/app/build/intermediates/sourcemaps/react/release/index.android.bundle.packager.map",
} as const;
// biome-ignore lint/security/noSecrets: base64's alphabet, in which source maps write their mappings.
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const REQUEST_MS = 20_000;

export interface GlitchTip {
  /** `https://<host>` */
  readonly origin: string;
  readonly projectId: string;
  /** The DSN's public key, which the app ships for anyone to read. */
  readonly key: string;
}

/** A bundle with its source map, and the debug id that map names. */
export interface Bundle {
  readonly file: string;
  readonly map: string;
  readonly debugId: string;
}

export interface UploadTarget {
  readonly url: string;
  readonly organization: string;
  readonly project: string;
  readonly token: string;
}

interface SourceMap {
  readonly sources: readonly (string | null)[];
  readonly mappings: string;
  readonly debugId?: unknown;
  readonly debug_id?: unknown;
}

export type Environ = Readonly<Record<string, string | undefined>>;

export interface Output {
  write(text: string): unknown;
}

/** Our GlitchTip from the app's DSN, on the hosts the app may send to; undefined for any other address. */
export function glitchtipFrom(dsn: string | undefined, env: string | undefined): GlitchTip | undefined {
  const url = dsn === undefined ? null : URL.parse(dsn);
  if (url === null) {
    return undefined;
  }
  const isOurHost = url.hostname === PRODUCTION_HOST || (env !== "production" && GENERATED_HOST.test(url.hostname));
  const isDsn = url.protocol === "https:" && url.port === "" && url.username !== "" && url.password === "" && url.search === "" && url.hash === "";
  const projectId = url.pathname.slice(1);
  return isOurHost && isDsn && /^\d+$/.test(projectId) ? { origin: url.origin, projectId, key: url.username } : undefined;
}

/** The build settings scripts/eas-ship.sh wrote to .env for EAS's servers: one NAME=value a line. */
export function dotenv(text: string): Record<string, string> {
  const settings: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const at = line.indexOf("=");
    const name = line.slice(0, Math.max(at, 0));
    if (/^[A-Z][A-Z0-9_]*$/.test(name)) {
      settings[name] = line.slice(at + 1);
    }
  }
  return settings;
}

/** The debug id a source map names, as Expo writes it (`debugId`) or Sentry's tools do (`debug_id`). */
export function debugIdOf(map: unknown): string | undefined {
  const isObject = typeof map === "object" && map !== null;
  const id = isObject ? ((map as SourceMap).debugId ?? (map as SourceMap).debug_id) : undefined;
  return typeof id === "string" && DEBUG_ID.test(id) ? id.toLowerCase() : undefined;
}

/** The Hermes bundles `expo export` wrote to `dist` for a platform, each with its map, leaving out any whose map names no debug id. */
export function updateBundles(dist: string, platform: Platform): { readonly bundles: Bundle[]; readonly withoutId: number } {
  const dir = join(dist, "_expo", "static", "js", platform);
  const files = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".hbc")) : [];
  const bundles = files.flatMap((name) => {
    const file = join(dir, name);
    const map = `${file}.map`;
    const debugId = existsSync(map) ? debugIdOf(readJson(map)) : undefined;
    return debugId === undefined ? [] : [{ file, map, debugId }];
  });
  return { bundles, withoutId: files.length - bundles.length };
}

/**
 * The bundle a native build embeds, with the map composed for it. React Native's composing drops the debug id the bundler's map names, so
 * it's put back: here for Android, from the Gradle plugin's own files, into a copy beside the iOS map; for iOS as Xcode builds, by
 * scripts/compose-source-maps.mjs. Undefined when the build left no bundle, map or debug id.
 */
export function embeddedBundle(projectDir: string, platform: Platform, sourcemapFile: string | undefined): Bundle | undefined {
  const iosMap = resolve(projectDir, sourcemapFile ?? EMBEDDED_MAP);
  if (platform === "ios") {
    const debugId = existsSync(iosMap) ? debugIdOf(readJson(iosMap)) : undefined;
    const file = join(dirname(iosMap), BUNDLE_FILE.ios);
    return debugId !== undefined && existsSync(file) ? { file, map: iosMap, debugId } : undefined;
  }
  const bundle = join(projectDir, ANDROID_BUILD.bundle);
  const map = join(projectDir, ANDROID_BUILD.map);
  const packagerMap = join(projectDir, ANDROID_BUILD.packagerMap);
  const debugId = [bundle, map, packagerMap].every((path) => existsSync(path)) ? debugIdOf(readJson(packagerMap)) : undefined;
  if (debugId === undefined) {
    return undefined;
  }
  const dir = dirname(iosMap);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, BUNDLE_FILE.android);
  copyFileSync(bundle, file);
  writeFileSync(`${file}.map`, JSON.stringify({ ...(readJson(map) as object), debugId }));
  return { file, map: `${file}.map`, debugId };
}

/**
 * What goes up in place of the Hermes bundle, as its minified source. sentry-cli sends Hermes bytecode as an empty file, and GlitchTip stores one
 * file per content for every upload alike, so once that file was lost, as a redeploy without a volume loses it, every later bundle failed at
 * ingest. GlitchTip resolves a Hermes bundle's frames from its map alone; naming the bundle's debug id makes each upload's file its own.
 */
export function standIn(name: string, debugId: string): string {
  return `//# debugId=${debugId}\n//# sourceMappingURL=${name}.map\n`;
}

/**
 * Uploads a bundle's map as one artifact bundle, which GlitchTip keeps under the map's debug id, with the stand-in for the bundle beside it in
 * a folder of its own. Resolves to whether sentry-cli says it went.
 */
export async function upload(target: UploadTarget, bundle: Bundle, out: Output): Promise<boolean> {
  const dir = mkdtempSync(join(tmpdir(), "glitchtip-upload-"));
  try {
    const name = basename(bundle.file);
    const file = join(dir, name);
    writeFileSync(file, standIn(name, bundle.debugId));
    copyFileSync(bundle.map, `${file}.map`);
    const args = ["--url", target.url, "sourcemaps", "upload", "--org", target.organization, "--project", target.project, file, `${file}.map`];
    return (await run(sentryCli(), args, sentryEnv(target.token), out)) === 0;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The first place in the bundle the map traces to the app's own code: the column a probe frame names, and where it should resolve to. Hermes
 * writes its bytecode as one line, so only the first line's mappings are read.
 */
export function probeTarget(map: SourceMap): { readonly column: number; readonly source: string; readonly line: number } | undefined {
  // Each of a segment's fields is relative to the same field of the segment before it.
  let column = 0;
  let source = 0;
  let line = 0;
  for (const [columnDelta = 0, sourceDelta, lineDelta] of firstLineSegments(map.mappings)) {
    column += columnDelta;
    if (sourceDelta === undefined || lineDelta === undefined) {
      continue;
    }
    source += sourceDelta;
    line += lineDelta;
    const path = map.sources[source];
    if (typeof path === "string" && path.includes("/apps/app/src/")) {
      return { column, source: path, line: line + 1 };
    }
  }
  return undefined;
}

/** The first generated line's segments, each field decoded from base64 VLQ: five bits a digit, the sixth set while more follow. */
function* firstLineSegments(mappings: string): Generator<number[]> {
  let segment: number[] = [];
  let value = 0;
  let shift = 0;
  for (const char of mappings) {
    if (char === "," || char === ";") {
      yield segment;
      if (char === ";") {
        return;
      }
      segment = [];
      continue;
    }
    const digit = BASE64.indexOf(char);
    value += (digit & 31) * 2 ** shift;
    if ((digit & 32) !== 0) {
      shift += 5;
      continue;
    }
    // The lowest bit is the sign.
    segment.push(value % 2 === 1 ? -(value - 1) / 2 : value / 2);
    value = 0;
    shift = 0;
  }
  yield segment;
}

export interface ProbeOptions {
  readonly platform: Platform;
  readonly debugId: string;
  readonly column: number;
  readonly env: string;
  readonly release?: string | undefined;
}

/** A content-free event with one frame in the bundle that the uploaded map alone can resolve, as the app's own events name their bundle. */
export function probeEvent(options: ProbeOptions) {
  const codeFile = `app:///${BUNDLE_FILE[options.platform]}`;
  return {
    event_id: randomUUID().replaceAll("-", ""),
    timestamp: Date.now() / 1000,
    platform: "javascript",
    level: "error",
    ...(options.release === undefined ? {} : { release: options.release }),
    environment: options.env,
    tags: { component: "app", site: "sourcemaps.probe", platform: options.platform },
    exception: {
      values: [
        { type: "SourceMapProbe", stacktrace: { frames: [{ function: "probe", filename: codeFile, lineno: 1, colno: options.column + 1, in_app: true }] } },
      ],
    },
    debug_meta: { images: [{ type: "sourcemap", code_file: codeFile, debug_id: options.debugId }] },
  };
}

/** Sends an event to the DSN's project, as an SDK does; resolves to the id GlitchTip gives it. */
export async function sendEvent(glitchtip: GlitchTip, event: object, send: typeof fetch = fetch): Promise<string> {
  const response = await send(`${glitchtip.origin}/api/${glitchtip.projectId}/store/`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-sentry-auth": `Sentry sentry_version=7, sentry_client=sylo-sourcemaps/1, sentry_key=${glitchtip.key}` },
    body: JSON.stringify(event),
    signal: AbortSignal.timeout(REQUEST_MS),
  });
  if (!response.ok) {
    throw new Error(`GlitchTip answered ${response.status}`);
  }
  const { id } = (await response.json()) as { id?: unknown };
  return typeof id === "string" ? id : "";
}

export interface Context {
  readonly environ: Environ;
  readonly cwd: string;
  readonly out: Output;
  readonly err: Output;
  readonly send?: typeof fetch;
}

/** Runs a command; `update` and `build` resolve to 0 whatever happens to the upload, so a ship or a build never fails on it. */
export async function main(argv: readonly string[], context: Context): Promise<number> {
  const [command, ...rest] = argv;
  try {
    if (command === "update" && isPlatform(rest[0]) && rest.length === 1) {
      await uploadUpdate(rest[0], context);
      return 0;
    }
    if (command === "build" && rest.length === 0) {
      await uploadBuild(context);
      return 0;
    }
    if (command === "probe") {
      return await probe(rest, context);
    }
  } catch (error) {
    warn(context, `sourcemaps ${command ?? ""} stopped: ${error instanceof Error ? error.message : "unknown error"}`);
    return command === "probe" ? 1 : 0;
  }
  context.err.write("usage: node scripts/sourcemaps.mts update <android|ios> | build | probe <options>\n");
  return 2;
}

async function uploadUpdate(platform: Platform, context: Context): Promise<void> {
  const { environ } = context;
  const target = targetFor(environ.EXPO_PUBLIC_GLITCHTIP_DSN, environ.EXPO_PUBLIC_SYLO_ENV, environ.GLITCHTIP_UPLOAD_TOKEN, `the ${platform} update`, context);
  if (target === undefined) {
    return;
  }
  const { bundles, withoutId } = updateBundles(join(context.cwd, "dist"), platform);
  if (withoutId > 0) {
    warn(context, `${withoutId} of the ${platform} update's bundles have a map that names no debug id, so it can't be matched (metro.config.js)`);
  } else if (bundles.length === 0) {
    warn(context, `found no ${platform} bundle in dist/_expo/static/js/${platform}: was the update exported there?`);
  }
  for (const bundle of bundles) {
    if (!(await upload(target.upload, bundle, context.err))) {
      warn(context, `the ${platform} update's source map (debug id ${bundle.debugId}) wasn't uploaded`);
      continue;
    }
    context.err.write(`Uploaded the ${platform} update's source map, debug id ${bundle.debugId}.\n`);
    const found = probeTarget(readJson(bundle.map) as SourceMap);
    if (found !== undefined) {
      const options = `--dsn ${environ.EXPO_PUBLIC_GLITCHTIP_DSN} --platform ${platform} --debug-id ${bundle.debugId} --column ${found.column}`;
      const release = environ.EXPO_PUBLIC_SYLO_RELEASE ? ` --release ${environ.EXPO_PUBLIC_SYLO_RELEASE}` : "";
      context.err.write(`To check GlitchTip applies it, from your checkout: node apps/app/scripts/sourcemaps.mts probe ${options}${release}\n`);
      context.err.write(`  The probe's frame should then read ${found.source}, line ${found.line}.\n`);
    }
  }
}

/** The variable a native build's upload token is in: production's own for a production build, so staging's token never goes to production's GlitchTip. */
export function buildTokenVariable(env: string | undefined): "GLITCHTIP_UPLOAD_TOKEN" | "PRODUCTION_GLITCHTIP_UPLOAD_TOKEN" {
  return env === "production" ? "PRODUCTION_GLITCHTIP_UPLOAD_TOKEN" : "GLITCHTIP_UPLOAD_TOKEN";
}

async function uploadBuild(context: Context): Promise<void> {
  const { environ } = context;
  const platform = environ.EAS_BUILD_PLATFORM;
  if (!isPlatform(platform)) {
    warn(context, "EAS_BUILD_PLATFORM isn't android or ios: run this as EAS Build's eas-build-on-success hook");
    return;
  }
  // The build's settings, which EAS's servers get only through the .env the ship script wrote.
  const file = join(context.cwd, ".env");
  const settings = { ...(existsSync(file) ? dotenv(readFileSync(file, "utf8")) : {}), ...defined(environ) };
  const token = environ[buildTokenVariable(settings.EXPO_PUBLIC_SYLO_ENV)];
  const target = targetFor(settings.EXPO_PUBLIC_GLITCHTIP_DSN, settings.EXPO_PUBLIC_SYLO_ENV, token, `the ${platform} build`, context);
  if (target === undefined) {
    return;
  }
  const bundle = embeddedBundle(context.cwd, platform, environ.SOURCEMAP_FILE);
  if (bundle === undefined) {
    warn(context, `the ${platform} build left no bundle with a map that names its debug id`);
    return;
  }
  if (await upload(target.upload, bundle, context.err)) {
    context.err.write(`Uploaded the ${platform} build's source map, debug id ${bundle.debugId}.\n`);
  } else {
    warn(context, `the ${platform} build's source map (debug id ${bundle.debugId}) wasn't uploaded`);
  }
}

function targetFor(
  dsn: string | undefined,
  env: string | undefined,
  token: string | undefined,
  what: string,
  context: Context,
): { readonly upload: UploadTarget } | undefined {
  if (token === undefined || token === "") {
    notice(context, `There's no GlitchTip upload token (GLITCHTIP_UPLOAD_TOKEN), so ${what}'s source maps weren't uploaded.`);
    return undefined;
  }
  const glitchtip = glitchtipFrom(dsn, env);
  if (glitchtip === undefined || env === undefined || !SLUG.test(env)) {
    warn(context, `${what}'s source maps weren't uploaded: its DSN isn't our GlitchTip's, or it names no environment`);
    return undefined;
  }
  return { upload: { url: glitchtip.origin, organization: ORGANIZATION, project: env, token } };
}

async function probe(argv: readonly string[], context: Context): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      dsn: { type: "string" },
      platform: { type: "string" },
      "debug-id": { type: "string" },
      column: { type: "string" },
      release: { type: "string" },
      env: { type: "string", default: "staging" },
    },
    strict: true,
  });
  const glitchtip = glitchtipFrom(values.dsn, values.env);
  const column = Number(values.column);
  const debugId = values["debug-id"];
  const isColumn = Number.isSafeInteger(column) && column >= 0;
  const isRelease = values.release === undefined || SLUG.test(values.release);
  if (glitchtip === undefined || !isPlatform(values.platform) || debugId === undefined || !DEBUG_ID.test(debugId) || !isColumn || !isRelease) {
    context.err.write("usage: probe --dsn <the app's DSN> --platform <android|ios> --debug-id <uuid> --column <n> [--release <commit>] [--env staging]\n");
    return 2;
  }
  const event = probeEvent({ platform: values.platform, debugId, column, release: values.release, env: values.env });
  const id = await sendEvent(glitchtip, event, context.send);
  context.out.write(`Sent the probe, event ${id || event.event_id}. In GlitchTip, the issue SourceMapProbe's frame should name a file in apps/app/src.\n`);
  return 0;
}

function sentryCli(): string {
  // sentry-cli comes with @sentry/react-native, its binary from the package for this platform; its install script never runs.
  const sdk = createRequire(createRequire(import.meta.url).resolve("@sentry/react-native/package.json"));
  // biome-ignore lint/style/useNamingConvention: @sentry/cli's own export.
  const { SentryCli } = sdk("@sentry/cli") as { SentryCli: { getPath(): string } };
  return SentryCli.getPath();
}

function run(command: string, args: readonly string[], env: NodeJS.ProcessEnv, out: Output): Promise<number> {
  return new Promise((done) => {
    const child = spawn(command, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (chunk: Buffer) => out.write(chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => out.write(chunk.toString()));
    child.on("error", () => done(1));
    child.on("close", (code) => done(code ?? 1));
  });
}

/**
 * sentry-cli's environment: this process's (the system's PATH, home and temporary folder) without another tool's Sentry settings or any
 * token, then the upload's token, no update check (a request to Sentry's servers) and no .env read.
 */
function sentryEnv(token: string): NodeJS.ProcessEnv {
  // biome-ignore lint/style/noProcessEnv: sentry-cli needs the system's PATH, home and temporary folder.
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^SENTRY_|^GLITCHTIP_|TOKEN/.test(name)) {
      env[name] = undefined;
    }
  }
  return { ...env, SENTRY_AUTH_TOKEN: token, SENTRY_DISABLE_UPDATE_CHECK: "true", SENTRY_LOAD_DOTENV: "0" };
}

function defined(environ: Environ): Record<string, string> {
  return Object.fromEntries(Object.entries(environ).filter((entry): entry is [string, string] => entry[1] !== undefined && entry[1] !== ""));
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

function isPlatform(value: unknown): value is Platform {
  return PLATFORMS.some((platform) => platform === value);
}

function notice(context: Context, message: string): void {
  context.err.write(context.environ.GITHUB_ACTIONS === "true" ? `::notice::${message}\n` : `${message}\n`);
}

function warn(context: Context, message: string): void {
  context.err.write(context.environ.GITHUB_ACTIONS === "true" ? `::warning::${message}\n` : `warning: ${message}\n`);
}

if (import.meta.main) {
  // biome-ignore lint/style/noProcessEnv: the job or the build hands the script its settings and the token in its environment.
  const environ = process.env;
  process.exitCode = await main(process.argv.slice(2), { environ, cwd: process.cwd(), out: process.stdout, err: process.stderr });
}
