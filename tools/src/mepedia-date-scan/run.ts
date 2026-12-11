/**
 * The Mepedia date scan: one date format everywhere (month first, "Oct 20, 2026", no year in the current year), checked on every Mepedia
 * screen instead of one leftover at a time.
 *
 *   node tools/src/mepedia-date-scan/run.ts --base http://localhost:8081 [--fleet | --local] [--today 2026-10-20] [--out DIR]
 *
 * It drives the sample-data web build (`EXPO_PUBLIC_SYLO_MOCK=1 pnpm --filter @sylo/app web`, or any build served from `--base`) through
 * every Mepedia screen: Home (New), Pages, Facts, Sources and Globe, every page of a world of notes written in every style of date
 * (the info box, references, the Facts section, a person's page), every source, All notes, Memory (import and export), and the sample
 * encyclopedia's pages, a line's source and a page's history. `collect.mjs` does the walking; `detect.ts` judges what each screen shows.
 *
 * Four clocks (`?at=`): today, three days on, nine days on (the same year) and the next year; two sizes (390 and 1280 wide); both themes.
 * Any date that is day first, ISO, a long month, shows a year in the current year or lacks one in another fails the run, naming the screen
 * and the string. Exit 0: none. Exit 1: failures (printed). Exit 2: the walk itself broke.
 *
 * --fleet (the default; the fleet's hf-browser.mjs from --hf-browser or HF_BROWSER): the pages are rendered on the Hyperfleet browser fleet,
 * reaching `--base` by a port forward. --local: a headless Chromium of this machine, Playwright from PLAYWRIGHT_MODULE (the directory of a playwright package).
 * Not part of `pnpm check`: it needs a web build serving and a browser. detect.test.ts, which is, holds the rules.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { clocksFrom } from "./clocks.ts";
import { describe, type Failure, type Fixture, type Screen, scanScreens } from "./detect.ts";

const here = dirname(fileURLToPath(import.meta.url));
const COLLECT = join(here, "collect.mjs");
const SIZES = ["mobile", "desktop"] as const;
const THEMES = ["light", "dark"] as const;

function run(cmd: string, args: string[], label: string): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let tail = "";
    const keep = (chunk: Buffer) => {
      tail = (tail + chunk.toString()).slice(-2000);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.on("close", (code) => {
      if (code !== 0) {
        console.error(`[${label}] exited ${code}\n${tail}`);
      }
      resolve(code ?? 1);
    });
  });
}

const { values } = parseArgs({
  options: {
    base: { type: "string" },
    local: { type: "boolean", default: false },
    today: { type: "string", default: "2026-10-20" },
    out: { type: "string" },
    jobs: { type: "string", default: "6" },
    "hf-browser": { type: "string" },
  },
});
if (values.base === undefined) {
  console.error("usage: node run.ts --base http://localhost:<port> [--local] [--today YYYY-MM-DD] [--out DIR]");
  process.exit(2);
}
// Where the fleet's script lives is the machine's own: named by the one running it, never a default path here.
const hfBrowser = values["hf-browser"] ?? process.env.HF_BROWSER ?? "";
if (!values.local && hfBrowser === "") {
  console.error("the fleet needs its hf-browser.mjs: --hf-browser <path> or HF_BROWSER, or --local for this machine's Chromium");
  process.exit(2);
}
const out = values.out ?? mkdtempSync(join(tmpdir(), "mepedia-date-scan-"));
mkdirSync(out, { recursive: true });
const clocks = clocksFrom(values.today ?? "2026-10-20").join(",");

const clockList = clocks.split(",");
// one job a size, theme and clock, a few at a time: a job's walk of every screen takes minutes
const jobs = SIZES.flatMap((size) => THEMES.flatMap((theme) => clockList.map((clock) => ({ size, theme, clock }))));
const codes: number[] = [];
const queue = [...jobs];
const attempt = (job: (typeof jobs)[number]): Promise<number> => {
  const { size, theme, clock } = job;
  const label = `${size} ${theme} ${clock}`;
  const into = join(out, `${size}-${theme}-${clock}`);
  return values.local
    ? run(process.execPath, [COLLECT, "--local", values.base as string, size, theme, clock, into], label)
    : run(process.execPath, [hfBrowser, "--timeout", "900", "--out", into, COLLECT, values.base as string, size, theme, clock], label);
};
await Promise.all(
  Array.from({ length: Math.min(Number(values.jobs), jobs.length) }, async () => {
    for (let job = queue.shift(); job !== undefined; job = queue.shift()) {
      // a worker that could not take the job (the fleet is shared) gets it once more
      const code = await attempt(job);
      codes.push(code === 0 ? 0 : await attempt(job));
    }
  }),
);
if (codes.some((code) => code !== 0)) {
  console.error("the walk broke on at least one size and theme: no verdict");
  process.exit(2);
}

// every scan-<size>-<theme>.json under out
const files: string[] = [];
const collect = (dir: string) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      collect(join(dir, entry.name));
    } else if (/^scan-.*\.json$/.test(entry.name)) {
      files.push(join(dir, entry.name));
    }
  }
};
collect(out);
if (files.length !== jobs.length) {
  console.error(`expected ${jobs.length} scan files under ${out}, found ${files.length}: no verdict`);
  process.exit(2);
}
const screens: Screen[] = [];
let fixtures: Fixture[] = [];
for (const file of files) {
  const read = JSON.parse(readFileSync(file, "utf8")) as { screens: Screen[]; fixtures: Fixture[] };
  screens.push(...read.screens);
  fixtures = read.fixtures;
}
const failures: Failure[] = scanScreens(screens, fixtures);
writeFileSync(join(out, "failures.json"), JSON.stringify(failures, null, 2));
const looked = new Set(screens.map((each) => each.screen.replace(/ \(unfolded\)$/, ""))).size;
console.log(`scanned ${screens.length} screens (${looked} distinct) at ${clocks.split(",").length} clocks, ${SIZES.length} sizes, ${THEMES.length} themes`);
for (const failure of failures) {
  console.log(describe(failure));
}
console.log(failures.length === 0 ? "PASS: no date drawn wrong" : `FAIL: ${failures.length} dates drawn wrong (${out}/failures.json)`);
process.exit(failures.length === 0 ? 0 : 1);
