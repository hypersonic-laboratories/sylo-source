/**
 * The web transcript in a real browser (headless Chrome, the page of test-support/transcript-follow): a list that OPENS with its rows draws nothing of its own in their
 * place (it has no placeholder: Remote's thread bones are one layer owned by its layout, apps/code/threadWait.ts), short or long, and ends with its rows painted.
 *
 * Needs a Chrome (ui/headlessChrome.ts); a machine with none says so and stands down (SYLO_REQUIRE_CHROME=1 makes it fail instead).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { chrome, join, measureLive, node, REQUIRE, readFileSync } from "../../ui/headlessChrome.ts";

const fs = node.getBuiltinModule("node:fs") as { mkdtempSync(prefix: string): string; rmSync(path: string, o: { recursive: boolean; force: boolean }): void };
const os = node.getBuiltinModule("node:os") as { tmpdir(): string };
const childProcess = node.getBuiltinModule("node:child_process") as {
  spawnSync(
    command: string,
    args: string[],
    options: { encoding: "utf8"; timeout: number; env: Record<string, string | undefined> },
  ): { status: number | null; stderr: string };
};

const APP = filePathOf(new URL("../../../", import.meta.url));

type Frame = { t: number; rows: number; placeholder: number | null; covered: boolean | null };

let bundle = "";
beforeAll(() => {
  if (!chrome) return;
  const dir = fs.mkdtempSync(join(os.tmpdir(), "transcript-cover-"));
  try {
    const built = childProcess.spawnSync(
      join(APP, "node_modules/.bin/vite"),
      ["build", "-c", join(APP, "test-support/transcript-follow/vite.config.mjs"), "--outDir", dir],
      { encoding: "utf8", timeout: 120_000, env: { ...node.env, NODE_ENV: "production" } },
    );
    expect(built.status, built.stderr).toBe(0);
    bundle = readFileSync(join(dir, "page.js"), "utf8");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 150_000);

// one record per animation frame from before the page's script: the rows painted (opaque, on screen) and the placeholder's own opacity
const RECORDER = `window.__rec = [];
const t0 = performance.now();
const opaque = (el) => { let o = 1; for (let e = el; e && e.nodeType === 1; e = e.parentElement) o *= parseFloat(getComputedStyle(e).opacity); return Math.round(o * 100) / 100; };
(function tick() {
  let rows = 0;
  for (const e of document.querySelectorAll("div")) {
    if (e.children.length === 0 && /^m\\d+$/.test(e.textContent) && opaque(e) > 0.05) { const r = e.getBoundingClientRect(); if (r.width && r.bottom > 0 && r.top < 700) rows++; }
  }
  const ph = document.querySelector('[data-testid="placeholder"]');
  // the cover over the rows hides them: the layer holding the placeholder (up to the element that also holds the list) has a background that is not clear
  let covered = null;
  if (ph) {
    covered = false;
    for (let e = ph.parentElement; e && !e.querySelector("[data-testid=list], div[style*='overflow']") && e !== document.body; e = e.parentElement) {
      const bg = getComputedStyle(e).backgroundColor;
      if (bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") { covered = true; break; }
    }
  }
  window.__rec.push({ t: Math.round(performance.now() - t0), rows, placeholder: ph ? opaque(ph) : null, covered });
  requestAnimationFrame(tick);
})();
setTimeout(() => { document.getElementById("out").textContent = JSON.stringify(window.__rec); }, 5500);`;

function film(long = false): Frame[] | null {
  if (!chrome) {
    expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
    console.warn("transcript-cover.render: no browser; the render was skipped");
    return null;
  }
  const html = `<!doctype html><meta charset=utf-8><style>html,body,#root{margin:0;height:100%}</style><div id="root"></div><pre id="out"></pre>
<script>window.process={env:{NODE_ENV:"production"}};${long ? "window.__long = true;" : ""}</script>
<script>${RECORDER}</script>
<script>${bundle.replaceAll("</script", "<\\/script")}</script>`;
  const got = measureLive(chrome, html, 20_000, 420, 700) as Frame[] | null;
  if (got === null) {
    expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
    console.warn("transcript-cover.render: the browser did not draw the page; the render was skipped");
  }
  return got;
}

describe("the web transcript over rows it has not painted", () => {
  it("draws nothing of its own in the rows' place: Remote's wait is a layer above it, the Transcript has no placeholder", () => {
    for (const long of [false, true]) {
      const got = film(long);
      if (got === null) return;
      expect(got.every((f) => f.placeholder === null)).toBe(true);
      expect(got.at(-1)?.rows).toBeGreaterThan(0);
    }
  }, 60_000);
});
