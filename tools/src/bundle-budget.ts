// The size of the JavaScript an update ships, held to a budget. A phone downloads the whole Hermes bundle for every update (there is no diff),
// so what the bundle weighs is what each update costs a person who fetches on every launch: it grew from 14 MB to 22 MB in three weeks with
// nothing watching it. Run from the repository's root:
//   node tools/src/bundle-budget.ts check <dist> [--platform <p>]... [--budget <file>]
//                                                                    the Hermes bundles `expo export` (or `eas update`) left in <dist>, each
//                                                                    against tools/bundle-budget.json; exits 1 when one is over, when one of
//                                                                    the expected platforms (android and ios unless --platform names them) is
//                                                                    missing, or when one is too small to be a bundle. Export with the update
//                                                                    job's environment (SHIPPED_ENV below) and --source-maps, as the job does, or
//                                                                    the bundle isn't the shipped one: without the maps Hermes keeps its debug
//                                                                    information in the .hbc, about 5 MB.
//   node tools/src/bundle-budget.ts top <dist> [<count>]             what the bundle is made of, from an export made with
//                                                                    `expo export --platform android --no-bytecode --source-maps`
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** tools/bundle-budget.json: what a platform's Hermes bundle may weigh, and the measurement it was set from. */
export interface Budget {
  readonly hbcBytes: number;
  readonly measuredBytes: number;
  readonly measuredOn: string;
  readonly note: string;
}

export const BUDGET_FILE = fileURLToPath(new URL("../bundle-budget.json", import.meta.url));

/** The platforms an update ships, which `check` expects a bundle for unless told otherwise. */
export const PLATFORMS: readonly string[] = ["android", "ios"];

/**
 * What the update job exports with (apps/app/scripts/eas-ship.sh `update`, with EXPO_PUBLIC_API_URL and EXPO_PUBLIC_SYLO_RELEASE besides): the
 * app's release gates (src/release.ts) read EXPO_PUBLIC_SYLO_ENV and Metro folds it in, so an export without it leaves out Hub, computer use,
 * homes and more, and is about 6 MB lighter than what ships. A budget measured without it is refused.
 */
export const SHIPPED_ENV = "SYLO_APP_PROFILE=staging EXPO_PUBLIC_SYLO_ENV=staging";

/** The shortest a real Hermes bundle can be; a file under it is an empty or truncated write, not a bundle that is within its budget. */
export const MIN_BUNDLE_BYTES = 1_000_000;

export function readBudget(file: string = BUDGET_FILE): Budget {
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (typeof parsed !== "object" || parsed === null || typeof Reflect.get(parsed, "hbcBytes") !== "number") {
    throw new Error(`${file} must hold {"hbcBytes": <bytes>, ...}`);
  }
  const measuredOn = String(Reflect.get(parsed, "measuredOn") ?? "");
  const unset = SHIPPED_ENV.split(" ").filter((setting) => !measuredOn.includes(setting));
  if (unset.length > 0) {
    throw new Error(
      `${file}: measuredOn must say the bundle was exported with ${SHIPPED_ENV}, the update job's environment; it doesn't name ${unset.join(", ")}`,
    );
  }
  return parsed as Budget;
}

/** A platform's Hermes bundle in an export. */
export interface Measured {
  readonly platform: string;
  readonly file: string;
  readonly bytes: number;
}

/** The Hermes bundles in an export's `_expo/static/js/<platform>/`, one per platform. */
export function measure(dist: string): Measured[] {
  const root = join(dist, "_expo/static/js");
  if (!existsSync(root)) {
    return [];
  }
  const found: Measured[] = [];
  for (const platform of readdirSync(root).sort()) {
    for (const name of readdirSync(join(root, platform)).sort()) {
      if (name.endsWith(".hbc")) {
        found.push({ platform, file: join(root, platform, name), bytes: statSync(join(root, platform, name)).size });
      }
    }
  }
  return found;
}

const mb = (bytes: number): string => `${(bytes / 1e6).toFixed(2)} MB`;
/** An overage as megabytes, or as bytes when it would print as 0.00 MB. */
const overBy = (bytes: number): string => (bytes < 10_000 ? `${bytes} ${bytes === 1 ? "byte" : "bytes"}` : mb(bytes));

/**
 * The verdict on an export: lines to print, and whether the bundles are within the budget. A missing bundle (any of the `expected` platforms),
 * or one under MIN_BUNDLE_BYTES, is a failure, not a pass. `file` is the budget's name, as the messages give it.
 */
export function verdict(
  measured: readonly Measured[],
  budget: Budget,
  expected: readonly string[] = PLATFORMS,
  file = "tools/bundle-budget.json",
): { ok: boolean; lines: { text: string; over: boolean }[] } {
  const lines: { text: string; over: boolean }[] = [];
  let ok = true;
  for (const platform of expected) {
    if (!measured.some((bundle) => bundle.platform === platform)) {
      ok = false;
      lines.push({
        over: true,
        text:
          `No Hermes bundle (.hbc) for ${platform}: ` +
          `run \`expo export --platform ${platform} --source-maps\` (or \`eas update\`) first, and pass the folder it wrote.`,
      });
    }
  }
  for (const bundle of measured) {
    const over = bundle.bytes - budget.hbcBytes;
    if (bundle.bytes < MIN_BUNDLE_BYTES) {
      ok = false;
      lines.push({
        over: true,
        text: `The ${bundle.platform} bundle (${bundle.file}) is only ${bundle.bytes} bytes: an empty or cut-off export, not a bundle.`,
      });
    } else if (over > 0) {
      ok = false;
      lines.push({
        over: true,
        text:
          `The ${bundle.platform} bundle is ${mb(bundle.bytes)}, ${overBy(over)} over its budget of ${mb(budget.hbcBytes)} (${file}). ` +
          `Every update downloads the whole bundle, so this change makes each one heavier for every phone. ` +
          `Find what grew with \`node tools/src/bundle-budget.ts top <dist>\` (an export made with --no-bytecode --source-maps, and ${SHIPPED_ENV}) and lazy-load or drop it; ` +
          `if the weight is worth it, raise hbcBytes in the same change and say why in its description.`,
      });
    } else {
      lines.push({
        over: false,
        text: `The ${bundle.platform} bundle is ${mb(bundle.bytes)}, within its budget of ${mb(budget.hbcBytes)} (${mb(-over)} to spare).`,
      });
    }
  }
  return { ok, lines };
}

// ---------------------------------------------------------------- what the bundle is made of

// biome-ignore lint/security/noSecrets: base64's alphabet, in which source maps write their mappings.
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const DIGIT = new Map([...BASE64].map((char, index) => [char, index]));

/** One mapping segment's numbers, from its base-64 VLQ. */
function vlq(segment: string): number[] {
  const out: number[] = [];
  let shift = 0;
  let value = 0;
  for (const char of segment) {
    const digit = DIGIT.get(char) ?? 0;
    value += (digit & 31) << shift;
    if (digit & 32) {
      shift += 5;
    } else {
      out.push(value & 1 ? -(value >> 1) : value >> 1);
      value = 0;
      shift = 0;
    }
  }
  return out;
}

/** A source map's sources and mappings. */
export interface SourceMap {
  readonly sources: readonly (string | null)[];
  readonly mappings: string;
}

/**
 * The bytes of `code` each of the map's sources produced: a mapping segment owns the generated text up to the next segment on its line. Text
 * no source owns (the bundler's own wrappers and runtime) is left out, so the sum is a little under the bundle's size.
 */
export function bytesBySource(code: string, map: SourceMap): Map<string, number> {
  const lines = code.split("\n");
  const bytes = new Map<string, number>();
  let source = 0;
  map.mappings.split(";").forEach((mapped, index) => {
    const line = lines[index] ?? "";
    let column = 0;
    const segments = mapped === "" ? [] : mapped.split(",").map(vlq);
    const owned: [number, number][] = segments.map((segment) => {
      column += segment[0] ?? 0;
      if (segment.length >= 4) {
        source += segment[1] ?? 0;
        return [column, source];
      }
      return [column, -1];
    });
    owned.forEach(([start, which], at) => {
      const name = which >= 0 ? map.sources[which] : null;
      if (name !== null && name !== undefined) {
        const end = owned[at + 1]?.[0] ?? line.length;
        bytes.set(name, (bytes.get(name) ?? 0) + Math.max(0, end - start));
      }
    });
  });
  return bytes;
}

/** The package a source belongs to (the innermost `node_modules/<package>`), or the first folders of the app's own path. */
export function ownerOf(source: string): string {
  const path = source.replace(/^\/+/, "");
  const packages = [...path.matchAll(/node_modules\/((?:@[^/]+\/)?[^/]+)/g)];
  const last = packages.at(-1)?.[1];
  if (last !== undefined) {
    return last;
  }
  const parts = path.split("/");
  return parts.slice(0, path.startsWith("apps/app/src/") ? 5 : 3).join("/");
}

/** The owners by bytes, largest first. */
export function topOwners(bytes: ReadonlyMap<string, number>, count: number): { owner: string; bytes: number }[] {
  const owners = new Map<string, number>();
  for (const [source, size] of bytes) {
    if (!source.startsWith("__")) {
      owners.set(ownerOf(source), (owners.get(ownerOf(source)) ?? 0) + size);
    }
  }
  return [...owners]
    .map(([owner, size]) => ({ owner, bytes: size }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, count);
}

/** The JavaScript bundle and its map in a `--no-bytecode --source-maps` export. */
function readUnminified(dist: string): { code: string; map: SourceMap } {
  const root = join(dist, "_expo/static/js");
  for (const platform of existsSync(root) ? readdirSync(root).sort() : []) {
    const js = readdirSync(join(root, platform)).find((name) => name.endsWith(".js"));
    if (js !== undefined && existsSync(join(root, platform, `${js}.map`))) {
      return {
        code: readFileSync(join(root, platform, js), "utf8"),
        map: JSON.parse(readFileSync(join(root, platform, `${js}.map`), "utf8")) as SourceMap,
      };
    }
  }
  throw new Error("no .js bundle with its .js.map in the export: make it with `expo export --platform android --no-bytecode --source-maps`");
}

function main(argv: readonly string[]): number {
  const [command, dist, ...rest] = argv;
  if ((command !== "check" && command !== "top") || dist === undefined) {
    process.stderr.write("usage: bundle-budget.ts check <dist> [--platform <android|ios>]... [--budget <file>] | top <dist> [<count>]\n");
    return 2;
  }
  if (command === "top") {
    const { code, map } = readUnminified(resolve(dist));
    for (const { owner, bytes } of topOwners(bytesBySource(code, map), Number(rest[0] ?? 40))) {
      process.stdout.write(`${mb(bytes).padStart(10)}  ${owner}\n`);
    }
    return 0;
  }
  const budgetAt = rest.indexOf("--budget");
  const budgetFile = budgetAt === -1 ? BUDGET_FILE : (rest[budgetAt + 1] ?? "");
  const named = rest.flatMap((arg, at) => (arg === "--platform" ? [rest[at + 1] ?? ""] : []));
  const { ok, lines } = verdict(
    measure(resolve(dist)),
    readBudget(budgetFile),
    named.length > 0 ? named : PLATFORMS,
    budgetAt === -1 ? "tools/bundle-budget.json" : budgetFile,
  );
  for (const line of lines) {
    process.stdout.write(`${line.over ? "::error::" : ""}${line.text}\n`);
  }
  return ok ? 0 : 1;
}

// Compared by real path: a checkout under a symlink (macOS's /var is /private/var) gives the entry point a different spelling, and the check would run nothing and exit 0.
if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
