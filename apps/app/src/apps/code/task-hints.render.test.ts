/**
 * The heights a task's shelf gives the list for its first frame (./useRowHints.ts) are a hint and no more, in a real browser (headless Chrome): the real Legend List, ten rows
 * hinted at 100 pt (test-support/task-hints, bundled for the browser by vite). Legend List trusts a fixed size: it does not measure that row and drops its layout, so a height
 * kept as one would be the row's for good. Held:
 *
 * - a list opened on its hints lays the rows out at them in its first layout;
 * - once the list is shown the hints are let go and the list measures the rows: a row that is taller than its hint (a ledger opened, a call added to the last run, another text
 *   size) pushes the rows below it down by the difference, and the end of the list moves with it. Without that the rows overlap.
 *
 * Needs a Chrome (ui/headlessChrome.ts); a machine with none says so and stands down (SYLO_REQUIRE_CHROME=1 makes it fail instead).
 */
import { beforeAll, describe, expect, it } from "vitest";

import { chrome, join, measureLive, node, REQUIRE, readFileSync } from "@/ui/headlessChrome";
import { filePathOf } from "../../../test-support/file-path";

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

type Probe = { tops: number[]; total: number };

let bundle = "";
beforeAll(() => {
  if (!chrome) return;
  const dir = fs.mkdtempSync(join(os.tmpdir(), "task-hints-"));
  try {
    const built = childProcess.spawnSync(
      join(APP, "node_modules/.bin/vite"),
      ["build", "-c", join(APP, "test-support/task-hints/vite.config.mjs"), "--outDir", dir],
      {
        encoding: "utf8",
        timeout: 120_000,
        env: { ...node.env, NODE_ENV: "production" },
      },
    );
    expect(built.status, built.stderr).toBe(0);
    bundle = readFileSync(join(dir, "page.js"), "utf8");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 150_000);

const HELPERS = `
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const H = () => globalThis.__hints;
const probe = () => {
  const tops = [...Array(10).keys()].map((i) => { const e = document.querySelector('[id="r' + i + '"]') || document.querySelector('[data-testid="r' + i + '"]'); return e ? Math.round(e.getBoundingClientRect().top) : -1; });
  return { tops, total: Math.round(document.documentElement.scrollHeight) };
};
const out = (v) => { document.getElementById("out").textContent = JSON.stringify(v); };
`;

function run(script: string): Probe[] | null {
  if (!chrome) {
    expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
    console.warn("task-hints.render: no browser; the render was skipped");
    return null;
  }
  const html = `<!doctype html><meta charset=utf-8><style>html,body,#root{margin:0;height:100%}</style><div id="root"></div><pre id="out"></pre>
<script>window.process={env:{NODE_ENV:"production"}};window.onerror=(m)=>{document.getElementById("out").textContent="ERR "+m}</script>
<script>${bundle.replaceAll("</script", "<\\/script")}</script>
<script>${HELPERS}(async () => { await sleep(1200); ${script} })();</script>`;
  if (node.env.DUMP) (node.getBuiltinModule("node:fs") as { writeFileSync(p: string, d: string): void }).writeFileSync(node.env.DUMP, html);
  const got = measureLive(chrome, html, 20_000, 400, 600) as Probe[] | null;
  if (got === null) {
    expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
    console.warn("task-hints.render: the browser did not draw the page; the render was skipped");
  }
  return got;
}

describe("a task page's hinted heights, in a real browser", () => {
  it("measures a row taller than its hint once the list is shown, and the rows below move down by the difference", () => {
    const got = run(`
      const seen = [probe()];
      H().shown(); await sleep(600); seen.push(probe());
      H().setTall("r2", 260); await sleep(800); seen.push(probe());
      out(seen);
    `);
    if (got === null) return;
    const [opened, shown, grown] = got as [Probe, Probe, Probe];
    expect(opened.tops.slice(0, 4)).toEqual([0, 100, 200, 300]);
    expect(shown.tops.slice(0, 4)).toEqual([0, 100, 200, 300]);
    // r2 is 160 pt taller than its hint: r3 and the rows after it are 160 pt lower, the list's end too
    expect(grown.tops.slice(0, 4)).toEqual([0, 100, 200, 460]);
    expect(grown.tops[9]).toBe((shown.tops[9] as number) + 160);
  }, 60_000);

  it("measures a row that was never as tall as its hint (another text size) as soon as the list is shown", () => {
    const got = run(`
      H().setTall("r1", 40);
      await sleep(500);
      const hinted = probe();
      H().shown(); await sleep(800);
      out([hinted, probe()]);
    `);
    if (got === null) return;
    const [hinted, shown] = got as [Probe, Probe];
    // while the hints are given the row keeps its hint (Legend List does not measure it)
    expect(hinted.tops.slice(0, 3)).toEqual([0, 100, 200]);
    // when they are let go the rows are measured again: the rows below the short one come up
    expect(shown.tops.slice(0, 3)).toEqual([0, 100, 140]);
  }, 60_000);
});
