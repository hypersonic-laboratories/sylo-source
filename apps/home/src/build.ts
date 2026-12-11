// Builds a home's runtime bundle: the edge's home Worker (apps/edge/src/at-home/main.ts, your Sylo's own class) bundled by wrangler as the
// edge is, with the edge's own aliases and compatibility settings, into `home-worker.js` and the crypto core's module, and beside them the
// workerd configuration that runs them. The desktop app carries the folder, signed with it.
//
//   pnpm --filter @sylo/home build --out <absolute folder> --environment staging [--edge <origin>] [--system <darwin|win32>]
//
// pnpm runs it in apps/home and hands it its arguments as they are. --system names the computer the bundle runs on, this one's by default: a release
// builds Windows' on Linux.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { rootCertificates } from "node:tls";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { unstable_readConfig } from "wrangler";
import { connectSettings, EDGE_ORIGINS, type HomeConfigInput, type HomeModule, homeConfig } from "./config.ts";

const EDGE = fileURLToPath(new URL("../../edge/", import.meta.url));
/** The edge's configuration, whose aliases and compatibility settings the home's bundle takes. */
export const EDGE_CONFIG = join(EDGE, "wrangler.jsonc");
const ENTRY = join(EDGE, "src/at-home/main.ts");
/** The desktop app's crate, whose version the bundle is built with: the app carries the bundle, signed with it. */
const DESKTOP_CRATE = fileURLToPath(new URL("../../desktop/src-tauri/Cargo.toml", import.meta.url));

/** The desktop app's version, as its crate's manifest says. */
export function desktopVersion(): string {
  const line = readFileSync(DESKTOP_CRATE, "utf8")
    .split("\n")
    .find((each) => /^version = "[0-9a-z.-]{1,32}"$/.test(each));
  const version = line?.slice('version = "'.length, -1);
  if (version === undefined) {
    throw new Error("the desktop app's crate names no version");
  }
  return version;
}
/** Where wrangler bundles the home's Worker from: a folder git ignores, inside the checkout. */
const BUILD_WORK = fileURLToPath(new URL("../node_modules/.sylo-home-build/", import.meta.url));
/** The bundle's entry, by the name the configuration gives it. */
export const HOME_WORKER = "home-worker.js";
const BUILT_ENTRY = "main.js";

/** The picture engine's files in a home's bundle: its code, and the library's module, each handed to the runtime's loader by the home's configuration. */
export const IMAGE_SANDBOX = Object.freeze({
  code: "image-sandbox.js",
  wasm: "image-sandbox.wasm",
  /** The library's licence and notice, which go wherever it does. */
  licences: Object.freeze(["image-sandbox.LICENSE.txt", "image-sandbox.NOTICE.txt"]),
});
const IMAGE_SANDBOX_ENTRY = fileURLToPath(new URL("image-sandbox/main.ts", import.meta.url));
/** The library's module, by the package's own name for it. */
const IMAGE_LIBRARY_WASM = "@imagemagick/magick-wasm/magick.wasm";
/** The name the sandbox's code imports the library's module by, which is also the name the edge's adapter gives it. */
const IMAGE_LIBRARY_IMPORT = "./magick.wasm";

interface Bundler {
  buildSync(options: Readonly<Record<string, unknown>>): unknown;
}

/** One ES module for workerd, from source: wrangler's own esbuild, as bundling the rest of a home takes no other bundler either. */
export function bundleForWorkerd(
  entry: string | URL,
  outfile: string,
  options: { readonly minify?: boolean; readonly alias?: Readonly<Record<string, string>> } = {},
): void {
  const here = createRequire(import.meta.url);
  const esbuild = createRequire(here.resolve("wrangler/package.json"))("esbuild") as Bundler;
  esbuild.buildSync({
    entryPoints: [typeof entry === "string" ? entry : fileURLToPath(entry)],
    outfile,
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "es2022",
    mainFields: ["module", "main"],
    conditions: ["@sylo/source"],
    external: ["cloudflare:*", IMAGE_LIBRARY_IMPORT],
    logLevel: "error",
    legalComments: "none",
    minify: options.minify === true,
    alias: options.alias ?? {},
  });
}

/** Writes the picture engine's files into `folder`. Nothing else of a home imports the library, so it reaches no Worker but this sandbox. */
export function buildImageSandbox(folder: string): typeof IMAGE_SANDBOX {
  bundleForWorkerd(IMAGE_SANDBOX_ENTRY, join(folder, IMAGE_SANDBOX.code), { minify: true, alias: { [IMAGE_LIBRARY_WASM]: IMAGE_LIBRARY_IMPORT } });
  const wasm = createRequire(import.meta.url).resolve(IMAGE_LIBRARY_WASM);
  copyFileSync(wasm, join(folder, IMAGE_SANDBOX.wasm));
  // The package's exports name neither, so they're found from the module, two folders down in it (`dist/x86`).
  const library = resolve(dirname(wasm), "../..");
  const [licence = "", notice = ""] = IMAGE_SANDBOX.licences;
  copyFileSync(join(library, "LICENSE"), join(folder, licence));
  copyFileSync(join(library, "NOTICE"), join(folder, notice));
  return IMAGE_SANDBOX;
}

/** The compatibility settings of the edge's Worker in one of its environments (none: the top level), as wrangler reads them. */
export function edgeCompatibility(environment?: string): { readonly date: string; readonly flags: readonly string[] } {
  const config = unstable_readConfig({ config: EDGE_CONFIG, ...(environment === undefined ? {} : { env: environment }) }, {});
  if (config.compatibility_date === undefined) {
    throw new Error("the edge's configuration has no compatibility date");
  }
  return { date: config.compatibility_date, flags: config.compatibility_flags };
}

/**
 * The edge's settings for connecting accounts in the environment a home is built for (connectors spec, rule 109): its plain vars that are
 * connect settings, read as wrangler reads them (a local build's from the top level). Secrets are never in that file, and none is taken.
 */
export function edgeConnectSettings(environment: HomeConfigInput["environment"]): Record<string, string> {
  const config = unstable_readConfig({ config: EDGE_CONFIG, ...(environment === "local" ? {} : { env: environment }) }, {});
  return connectSettings(config.vars as Readonly<Record<string, unknown>>);
}

/** The wrangler configuration the bundle is built with: the edge's aliases, made absolute so it can live anywhere, and nothing it binds. */
function bundleConfig(): Record<string, unknown> {
  const edge = unstable_readConfig({ config: EDGE_CONFIG }, {});
  const { date, flags } = edgeCompatibility();
  const alias = Object.fromEntries(Object.entries(edge.alias ?? {}).map(([name, path]) => [name, resolve(EDGE, String(path))]));
  return { name: "sylo-home", main: ENTRY, compatibility_date: date, compatibility_flags: flags, alias, send_metrics: false, workers_dev: false };
}

/** The roots a home built on `system` names beside the computer's own: on Windows, the ones this Node carries (`HomeConfigInput.roots`). */
export function rootsFor(system: NodeJS.Platform): readonly string[] | undefined {
  return system === "win32" ? rootCertificates : undefined;
}

/** Whether a home built on `system` runs on a workerd that can't read a folder (`HomeConfigInput.unlistedBlobs`). */
export function unlistedBlobsOn(system: NodeJS.Platform): boolean {
  return system === "win32";
}

export interface BuiltHome {
  readonly folder: string;
  readonly modules: readonly HomeModule[];
  readonly config: string;
}

/** The systems a bundle is built for, by Node's names. */
export const SYSTEMS: readonly NodeJS.Platform[] = ["darwin", "win32"];

/**
 * Builds the bundle and its configuration into `folder`, which is emptied first. `edge` is the origin the tunnel opens to: its environment's
 * by default for a staging or production build, and a local build's own, which it must name. `system` is the computer it runs on.
 */
export function buildHome(
  folder: string,
  environment: HomeConfigInput["environment"],
  edge: string | undefined = EDGE_ORIGINS[environment],
  system: NodeJS.Platform = process.platform,
): BuiltHome {
  // Inside the checkout: wrangler names each module in a comment by its path from here, which from a system folder would be the checkout's absolute path.
  mkdirSync(BUILD_WORK, { recursive: true });
  const work = mkdtempSync(join(BUILD_WORK, "sylo-home-build-"));
  try {
    const configPath = join(work, "wrangler.json");
    writeFileSync(configPath, JSON.stringify(bundleConfig()));
    const wrangler = join(dirname(createRequire(import.meta.url).resolve("wrangler/package.json")), "bin/wrangler.js");
    const outdir = join(work, "out");
    const run = spawnSync(process.execPath, [wrangler, "deploy", "--dry-run", "--outdir", outdir, "--config", configPath], {
      encoding: "utf8",
      // No usage metrics from the CLI, as every wrangler config here says.
      // biome-ignore lint/style/noProcessEnv: wrangler runs with this process's own environment (its PATH and HOME), metrics off.
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    });
    if (run.status !== 0) {
      throw new Error(`wrangler couldn't bundle the home's Worker:\n${run.stdout}\n${run.stderr}`);
    }
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    const modules: HomeModule[] = [{ name: HOME_WORKER, type: "esModule" }];
    for (const file of readdirSync(outdir).sort()) {
      if (file === BUILT_ENTRY) {
        renameSync(join(outdir, file), join(folder, HOME_WORKER));
      } else if (file.endsWith(".wasm")) {
        renameSync(join(outdir, file), join(folder, file));
        modules.push({ name: file, type: "wasm" });
      } else if (!file.endsWith(".map") && file !== "README.md") {
        throw new Error(`wrangler wrote ${file}, which a home's bundle has no place for`);
      }
    }
    const imageSandbox = buildImageSandbox(folder);
    const { date, flags } = edgeCompatibility();
    const roots = rootsFor(system);
    const config = homeConfig({
      modules,
      compatibilityDate: date,
      compatibilityFlags: flags,
      environment,
      version: desktopVersion(),
      connect: edgeConnectSettings(environment),
      imageSandbox,
      ...(edge === undefined ? {} : { edge }),
      ...(roots === undefined ? {} : { roots }),
      ...(unlistedBlobsOn(system) ? { unlistedBlobs: true } : {}),
    });
    writeFileSync(join(folder, "config.capnp"), config);
    return { folder, modules, config: join(folder, "config.capnp") };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { out: { type: "string" }, environment: { type: "string" }, edge: { type: "string" }, system: { type: "string" } } });
  const environment = values.environment;
  const system = values.system === undefined ? process.platform : SYSTEMS.find((each) => each === values.system);
  if (values.out === undefined || (environment !== "local" && environment !== "staging" && environment !== "production")) {
    process.stderr.write("Give the folder to build into (--out) and the account's environment (--environment: local, staging or production).\n");
    process.exitCode = 1;
  } else if (system === undefined) {
    process.stderr.write(`--system is the computer the bundle runs on: ${SYSTEMS.join(" or ")}.\n`);
    process.exitCode = 1;
  } else {
    const built = buildHome(resolve(values.out), environment, values.edge ?? EDGE_ORIGINS[environment], system);
    process.stdout.write(`${built.modules.map((module) => module.name).join(", ")} and config.capnp in ${built.folder}\n`);
  }
}
