// React Native's compose-source-maps.js as react-native-xcode.sh runs it in an iOS build (eas.json names this file as COMPOSE_SOURCEMAP_PATH,
// and where the map goes as SOURCEMAP_FILE), then what it leaves out that scripts/sourcemaps.mts needs to upload the build's map: the debug id
// the bundler's map names, and the Hermes bundle itself, kept beside the map. Xcode runs it from apps/app, as
//   node scripts/compose-source-maps.mjs <bundler map> <Hermes map> -o <SOURCEMAP_FILE>
// Composing failing fails the build, as it would without this file; what follows only warns.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";

const args = process.argv.slice(2);
const at = args.indexOf("-o");
const output = at === -1 ? undefined : args[at + 1];
const [bundlerMap, hermesMap] = at === -1 ? args : args.filter((_arg, index) => index !== at && index !== at + 1);
const compose = join(dirname(createRequire(import.meta.url).resolve("react-native/package.json")), "scripts", "compose-source-maps.js");

if (output !== undefined) {
  mkdirSync(dirname(output), { recursive: true });
}
const composed = spawnSync(process.execPath, [compose, ...args], { stdio: "inherit" });
if (composed.status !== 0) {
  process.exitCode = composed.status ?? 1;
} else if (output !== undefined && bundlerMap !== undefined && hermesMap !== undefined) {
  try {
    const { debugId } = JSON.parse(readFileSync(bundlerMap, "utf8"));
    if (typeof debugId !== "string") {
      throw new Error("the bundler's map names no debug id (metro.config.js)");
    }
    writeFileSync(output, JSON.stringify({ ...JSON.parse(readFileSync(output, "utf8")), debugId }));
    copyFileSync(hermesMap.replace(/\.map$/, ""), join(dirname(output), basename(hermesMap, ".map")));
  } catch (error) {
    process.stderr.write(`warning: the build's source map can't be matched to its bundle, so it won't be uploaded: ${error.message}\n`);
  }
}
