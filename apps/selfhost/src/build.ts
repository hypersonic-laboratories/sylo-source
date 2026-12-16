// Builds a server's edge: the cloud's edge Worker (apps/edge/src/main.ts) bundled by wrangler as a deploy bundles it, with the edge's own aliases
// and compatibility settings, into `edge-worker.js` and its other modules; the home's picture engine beside them, as a home carries it; and
// `bundle.json`, which a start reads to write workerd's configuration: the files, the compatibility settings and production's carried settings.
//
//   node --conditions=@sylo/source apps/selfhost/src/build.ts --out <absolute folder> [--release <version or commit>]
// The crypto core's module must be built first (crypto/wasm/dist/wasm/sylo_crypto.wasm), as for any edge bundle.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { unstable_readConfig } from "wrangler";
import { carriedSettings } from "./edge-settings.ts";
import { type BundleDescription, type EdgeModule, RELEASE } from "./workerd-config.ts";

const EDGE = fileURLToPath(new URL("../../edge/", import.meta.url));
const EDGE_CONFIG = join(EDGE, "wrangler.jsonc");
const ENTRY = join(EDGE, "src/main.ts");
/** Inside the checkout, as wrangler names each module in a comment by its path from here. */
const BUILD_WORK = fileURLToPath(new URL("../node_modules/.sylo-selfhost-build/", import.meta.url));
export const EDGE_WORKER = "edge-worker.js";
export const BUNDLE_DESCRIPTION = "bundle.json";
const BUILT_ENTRY = "main.js";

/** What this build takes of the home's: its picture engine's builder, which writes the engine's files into a folder and names them. */
interface ImageSandboxBuilder {
  buildImageSandbox(folder: string): { readonly code: string; readonly wasm: string };
}
// The home is its own TypeScript project, which emits nothing a reference could read, so its builder is loaded when the build runs.
const HOME_BUILD = new URL("../../home/src/build.ts", import.meta.url).href;

/** What wrangler's default module rules make of each extension it writes beside the entry. */
const MODULE_TYPES: Readonly<Record<string, EdgeModule["type"]>> = { ".wasm": "wasm", ".txt": "text", ".html": "text", ".sql": "text", ".bin": "data" };

function moduleType(file: string): EdgeModule["type"] | undefined {
  const dot = file.lastIndexOf(".");
  return dot < 0 ? undefined : MODULE_TYPES[file.slice(dot)];
}

/** The edge's top-level settings as wrangler reads them, with its aliases made absolute so the bundle's config can live anywhere, and production's vars. */
export function edgeSettings(): {
  readonly date: string;
  readonly flags: readonly string[];
  readonly alias: Record<string, string>;
  readonly productionVars: Readonly<Record<string, unknown>>;
} {
  const edge = unstable_readConfig({ config: EDGE_CONFIG }, {});
  if (edge.compatibility_date === undefined) {
    throw new Error("the edge's configuration has no compatibility date");
  }
  const production = unstable_readConfig({ config: EDGE_CONFIG, env: "production" }, {});
  const alias = Object.fromEntries(Object.entries(edge.alias ?? {}).map(([name, path]) => [name, resolve(EDGE, String(path))]));
  return { date: edge.compatibility_date, flags: edge.compatibility_flags, alias, productionVars: production.vars };
}

/** What an image built with no release named says it is: a build of no release, which its proofs and banner say as it is. */
export const UNRELEASED = "unreleased";

/** Builds the bundle and its description into `folder`, which is emptied first; `release` is what the image says it is. */
export async function buildEdge(folder: string, release: string = UNRELEASED): Promise<BundleDescription> {
  if (!RELEASE.test(release)) {
    throw new Error("a release is 1 to 64 letters, digits and . _ + -, starting with a letter or a digit");
  }
  const { date, flags, alias, productionVars } = edgeSettings();
  // Before the slow part: a production var nobody has decided on stops the build here.
  const settings = carriedSettings(productionVars);
  mkdirSync(BUILD_WORK, { recursive: true });
  const work = mkdtempSync(join(BUILD_WORK, "build-"));
  try {
    const configPath = join(work, "wrangler.json");
    const bundleConfig = { name: "sylo-server-edge", main: ENTRY, compatibility_date: date, compatibility_flags: flags, alias, send_metrics: false };
    writeFileSync(configPath, JSON.stringify({ ...bundleConfig, workers_dev: false }));
    const wrangler = join(dirname(createRequire(import.meta.url).resolve("wrangler/package.json")), "bin/wrangler.js");
    const outdir = join(work, "out");
    const run = spawnSync(process.execPath, [wrangler, "deploy", "--dry-run", "--outdir", outdir, "--config", configPath], {
      encoding: "utf8",
      // biome-ignore lint/style/noProcessEnv: wrangler runs with this process's own environment (its PATH and HOME), metrics off.
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    });
    if (run.status !== 0) {
      throw new Error(`wrangler couldn't bundle the edge:\n${run.stdout}\n${run.stderr}`);
    }
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    const modules: EdgeModule[] = [{ name: EDGE_WORKER, type: "esModule" }];
    for (const file of readdirSync(outdir).sort()) {
      const type = moduleType(file);
      if (file === BUILT_ENTRY) {
        renameSync(join(outdir, file), join(folder, EDGE_WORKER));
      } else if (type !== undefined) {
        renameSync(join(outdir, file), join(folder, file));
        modules.push({ name: file, type });
      } else if (!file.endsWith(".map") && file !== "README.md") {
        throw new Error(`wrangler wrote ${file}, which the server's bundle has no place for`);
      }
    }
    const { buildImageSandbox } = (await import(HOME_BUILD)) as ImageSandboxBuilder;
    const { code, wasm } = buildImageSandbox(folder);
    const description: BundleDescription = { modules, compatibilityDate: date, compatibilityFlags: flags, settings, imageSandbox: { code, wasm }, release };
    writeFileSync(join(folder, BUNDLE_DESCRIPTION), `${JSON.stringify(description, null, 2)}\n`);
    return description;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { out: { type: "string" }, release: { type: "string" } } });
  if (values.out === undefined) {
    process.stderr.write("Give the folder to build into (--out).\n");
    process.exitCode = 1;
  } else {
    const built = await buildEdge(resolve(values.out), values.release === undefined || values.release === "" ? UNRELEASED : values.release);
    process.stdout.write(
      `${built.modules.map((module) => `${module.name} (${module.type})`).join(", ")} and ${BUNDLE_DESCRIPTION} in ${resolve(values.out)}\n`,
    );
  }
}
