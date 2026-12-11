// Builds the two extensions fullres-e2e.mjs compares, into `dist/ext-new/` (this tree) and `dist/ext-old/` (the commit this branch was cut from)
// (the control arm of a before/after run). Each is the worker in fullres-worker.ts, bundled, and a manifest with the permissions of the real one; neither
// is shipped. Usage: node test/build-fullres.mjs [--base <git rev>], then run the e2e as an hf-browser job with --include dist/ext-new --include dist/ext-old --include test/xwd.mjs   (esbuild is the workspace's: SYLO_ESBUILD names it elsewhere)
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const extension = resolve(here, "..");
const base = process.argv.includes("--base") ? process.argv[process.argv.indexOf("--base") + 1] : "origin/main";
// biome-ignore lint/style/noProcessEnv: a build tool run by hand names where its bundler is.
const { build } = await import(process.env.SYLO_ESBUILD ?? "esbuild");
const real = JSON.parse(readFileSync(join(extension, "manifest.json"), "utf8"));
const manifest = {
  manifest_version: 3,
  name: "Sylo fullres test",
  version: "0.0.1",
  minimum_chrome_version: real.minimum_chrome_version,
  background: { service_worker: "background.js", type: "module" },
  permissions: real.permissions,
  // Only so the test can read the address of a tab to tell its own from the person's; the extension itself reads none.
  host_permissions: ["<all_urls>"],
};

async function bundle(entry, out) {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  await build({
    entryPoints: { background: entry },
    absWorkingDir: extension,
    bundle: true,
    format: "esm",
    platform: "browser",
    target: `chrome${real.minimum_chrome_version}`,
    conditions: ["@sylo/source"],
    alias: { "node:timers/promises": join(extension, "src/shims/timers.ts"), "@sylo/crypto/node": join(extension, "src/shims/crypto-node.ts") },
    outdir: out,
    logLevel: "warning",
  });
  writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest));
}

await bundle(join(here, "fullres-worker.ts"), join(extension, "dist/ext-new"));

// The control arm: this tree's src, with the files the branch changed as they were at `base`, next to a copy of the worker pointing at it.
const mergeBase = execFileSync("git", ["merge-base", "HEAD", base], { cwd: extension }).toString().trim();
const old = join(extension, ".fullres-old-src"); // beside src/, so the relative imports out of it still land
const oldWorker = join(extension, ".fullres-old-worker.ts");
rmSync(old, { recursive: true, force: true });
cpSync(join(extension, "src"), old, { recursive: true });
const changed = execFileSync("git", ["diff", "--name-only", mergeBase, "--", "src"], { cwd: extension }).toString().trim().split("\n").filter(Boolean);
for (const path of changed) {
  const relative = path.replace(/^apps\/extension\//, "");
  const target = join(old, relative.replace(/^src\//, ""));
  try {
    writeFileSync(target, execFileSync("git", ["show", `${mergeBase}:apps/extension/${relative}`], { cwd: extension, maxBuffer: 1 << 26 }));
  } catch {
    rmSync(target, { force: true });
  }
}
writeFileSync(oldWorker, readFileSync(join(here, "fullres-worker.ts"), "utf8").replaceAll("../src/", "./.fullres-old-src/"));
try {
  await bundle(oldWorker, join(extension, "dist/ext-old"));
} finally {
  rmSync(old, { recursive: true, force: true });
  rmSync(oldWorker, { force: true });
}
