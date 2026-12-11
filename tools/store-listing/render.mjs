// Renders the store screenshots from listing.json and the assets in shots/, with a headless Chrome for Testing (never the installed Chrome).
//   node tools/store-listing/render.mjs [--out <dir>] [--only ios|play]
// Writes <out>/ios/NN.png (1290x2796, the App Store's 6.9 inch slot) and <out>/play/NN.png (1080x2160), 8-bit RGB with no alpha.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FRAMES } from "./shots/data.mjs";
import { frameHtml } from "./shots/template.mjs";

const here = path.dirname(fileURLToPath(new URL(import.meta.url)));
const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const out = path.resolve(flag("--out") || path.join(here, "out"));
const only = flag("--only");

// STORE_CHROME names the binary; otherwise the newest Chrome for Testing in the Playwright cache is used.
function findChrome() {
  if (process.env.STORE_CHROME) {
    return process.env.STORE_CHROME;
  }
  const cache = path.join(os.homedir(), "Library/Caches/ms-playwright");
  const found = fs.existsSync(cache)
    ? fs
        .readdirSync(cache)
        .filter((d) => d.startsWith("chromium-"))
        .sort()
        .reverse()
        .map((d) => path.join(cache, d, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"))
        .find((p) => fs.existsSync(p))
    : null;
  if (!found) {
    throw new Error("no Chrome for Testing found: set STORE_CHROME to its binary");
  }
  return found;
}

const chrome = findChrome();
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "store-shots-"));
const profile = path.join(scratch, "profile");
const targets = only ? [only] : ["ios", "play"];
try {
  for (const target of targets) {
    const frames = FRAMES[target];
    fs.mkdirSync(path.join(out, target), { recursive: true });
    for (const [n, frame] of frames.entries()) {
      const { W, H, html } = frameHtml({ style: 1, variant: "R3", idx: frame - 1, target });
      const page = path.join(scratch, `${target}-${n + 1}.html`);
      const file = path.join(out, target, `${String(n + 1).padStart(2, "0")}.png`);
      fs.writeFileSync(page, html);
      execFileSync(
        chrome,
        [
          "--headless=new",
          "--disable-gpu",
          "--hide-scrollbars",
          "--force-device-scale-factor=1",
          "--use-mock-keychain",
          "--password-store=basic",
          `--user-data-dir=${profile}`,
          "--allow-file-access-from-files",
          "--virtual-time-budget=6000",
          `--window-size=${W},${H}`,
          `--screenshot=${file}`,
          `file://${page}`,
        ],
        { stdio: ["ignore", "ignore", "ignore"], timeout: 120000 },
      );
      execFileSync("python3", ["-I", path.join(here, "flatten.py"), file, String(W), String(H)]);
      console.log(`${target} ${String(n + 1).padStart(2, "0")} ${W}x${H}`);
    }
  }
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
