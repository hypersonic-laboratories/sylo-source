// biome-ignore-all format: a test rig file, laid out as written
// biome-ignore-all lint/nursery/noFloatingPromises: a test rig, not product code
// biome-ignore-all lint/style/noProcessEnv: the rig is configured by its stack's environment
// biome-ignore-all lint/suspicious/noConsole: the rig's output is its console and its files.
// biome-ignore-all lint/complexity/noExcessiveCognitiveComplexity: a test rig, not product code
// biome-ignore-all lint/style/noNestedTernary: a test rig, not product code
// biome-ignore-all lint/suspicious/noShadow: a test rig, not product code
// biome-ignore-all lint/security/noSecrets: a test rig, not product code
// The real-edge rig's entry: brings up the edge, the phone, the person's Chrome with the real extension, then runs the cases the run asks for and writes
// what it measured. Started by job.sh (which brought up the backend and the model stub); usage: main.ts --out <dir> --cases 1,2,3 --runs 5
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type BrowserOptions, buildExtension, startBrowser } from "./browser-rig.ts";
import { CASES, type Ctx, type RunResult, runCase } from "./cases.ts";
import { Phone } from "./phone.ts";
import { CutProxy } from "./proxy.ts";
import { Site } from "./site.ts";
import { Edge } from "./stack.ts";
import { log, openLog, readStack, recordPids, since, T0, writeJson } from "./util.ts";

const arg = (name: string, fallback: string): string => {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 && process.argv[at + 1] !== undefined ? (process.argv[at + 1] as string) : fallback;
};

const out = arg("out", "out");
const cases = arg("cases", "1,2,3,4,5,6")
  .split(",")
  .map((each) => (each.trim() === "6b" ? 61 : Number(each.trim())))
  .filter((each) => CASES[each] !== undefined);
const runs = Math.max(1, Number(arg("runs", "5")));
// the sign-in cases need the time to answer a hand-over cut to seconds (the edge reads it in a local deployment only)
if (cases.some((each) => each >= 20 && each < 32) && process.env.RIG_ANSWER_MS === undefined) {
  process.env.RIG_ANSWER_MS = "20000";
}

const results: RunResult[] = [];

function summary(done: boolean): string {
  const lines = [`# Real-edge rig: ${done ? "finished" : "in progress"}`, "", `Source: ${process.env.RIG_SOURCE_LABEL ?? "(unlabelled)"}`, `Elapsed: ${Math.round(since(T0) / 1000)} s`, ""];
  for (const n of cases) {
    const mine = results.filter((each) => each.case === n);
    const passed = mine.filter((each) => each.pass).length;
    lines.push(`## Case ${n}: ${CASES[n]?.name ?? ""}`, "", `${passed} of ${mine.length} run(s) PASS (asked for ${runs})`, "");
    for (const each of mine) {
      lines.push(`- run ${each.run}: ${each.pass ? "PASS" : "FAIL"}, ${each.ms} ms${each.pass ? "" : `: ${each.failures.join("; ").slice(0, 600)}`}`);
    }
    if (n === 10) {
      lines.push(...tableOf(mine));
    }
    const timed = mine.flatMap((each) => Object.entries(each.numbers).filter(([key, value]) => typeof value === "number" && /(^|[^a-z])ms$|Ms$|^t[A-Z]|time/i.test(key)).map(([key, value]) => `${key}=${value}`));
    if (timed.length > 0) {
      lines.push("", `Timings: ${timed.slice(0, 60).join(", ")}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

/** Case 10's numbers as one table per task (first after a fresh pairing, then the control on the same pairing): a row per run, a column per stage, in ms. */
function tableOf(mine: readonly RunResult[]): string[] {
  const cell = (value: unknown): string => (typeof value === "number" ? String(Math.round(value)) : value === undefined || value === null ? "-" : String(value));
  const out: string[] = [];
  const pair = ["gapSec", "workerAlive", "pairLaunchToWorkerMs", "pairWorkerToCodeMs", "pairCodeToApprovedMs", "pairApprovedToConnectedMs", "pairTotalMs", "pairApprovedToAdmittedMs", "pairApprovedToExtOpenedMs"];
  const task = ["sayToRunMs", "sayToChatModelMs", "runToStartedMs", "startedToBrowserModelMs", "startedToFirstCallMs", "firstCommandMs", "firstCallToPageMs", "pageToShotMs", "sayToPageMs", "sayToShotMs", "startWaitedMs", "extFirstCallMs"];
  out.push("", "Pairing stages (ms from the rig's clock):", "", `| run | ${pair.join(" | ")} |`, `|${" --- |".repeat(pair.length + 1)}`);
  for (const each of mine) {
    out.push(`| ${each.run} | ${pair.map((key) => cell(each.numbers[key])).join(" | ")} |`);
  }
  for (const k of [1, 2]) {
    out.push("", k === 1 ? "Task 1, the first after the pairing (ms):" : "Task 2, the same pairing, the steady-state control (ms):", "", `| run | gap s | ${task.join(" | ")} |`, `|${" --- |".repeat(task.length + 2)}`);
    for (const each of mine) {
      out.push(`| ${each.run} | ${cell(each.numbers.gapSec)} | ${task.map((key) => cell(each.numbers[`t${k}_${key}`])).join(" | ")} |`);
    }
  }
  return out;
}

function save(done: boolean): void {
  writeJson(join(out, "results.json"), { done, elapsedMs: since(T0), source: process.env.RIG_SOURCE_LABEL ?? null, results });
  writeFileSync(join(out, "summary.md"), `${summary(done)}\n`);
}

async function main(): Promise<void> {
  mkdirSync(out, { recursive: true });
  openLog(out);
  const stack = readStack();
  recordPids(stack.run);
  log(`rig: cases ${cases.join(",")} x ${runs} runs`);
  save(false);

  const site = await Site.start(stack.ports.site);
  const target = (): number => stack.ports.edge;
  const proxies = { phone: await CutProxy.start(stack.ports.proxyA, target), ext: await CutProxy.start(stack.ports.proxyB, target) };
  const edge = new Edge(stack, out);
  await edge.start();
  const phone = await Phone.create({ home: join(stack.run, "home"), api: `http://127.0.0.1:${stack.ports.api}`, edgeUrl: `ws://127.0.0.1:${stack.ports.proxyA}/connect`, user: "rigphone" });
  const extension = buildExtension(stack, out, stack.ports.proxyB);
  const browser = await startBrowser(stack, site, out, extension, phone);
  await phone.link();
  let fresh = 0;
  const ctx: Ctx = {
    phone,
    site,
    edge,
    browser,
    proxies,
    out,
    // a fresh Chrome: the earlier one is stopped and its profile removed, a new profile and a new pairing of the extension (the earlier pairing stays on the account)
    async fresh(options: BrowserOptions) {
      await ctx.browser.chrome.stop();
      rmSync(ctx.browser.chrome.profile, { recursive: true, force: true });
      fresh += 1;
      ctx.browser = await startBrowser(stack, site, out, extension, phone, { profile: join(stack.run, `chrome-profile-fresh${fresh}`), ...options });
      return ctx.browser;
    },
  };
  try {
    for (const n of cases) {
      // case 10 pairs a fresh Chrome per run and the account keeps every pairing (the rig's own first one, then one a run): the protocol's most is 8 linked Chromes, so 7 runs
      const asked = n === 10 ? Math.min(runs, 7) : runs;
      for (let r = 1; r <= asked; r += 1) {
        results.push(await runCase(ctx, n, r));
        save(false);
      }
    }
  } finally {
    save(true);
    phone.dispose();
    await ctx.browser.chrome.stop();
    await edge.stop();
    proxies.phone.close();
    proxies.ext.close();
    site.close();
  }
}

main()
  .then(() => {
    log("rig: done");
    process.exit(0);
  })
  .catch((error: unknown) => {
    log(`rig: stopped early: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    try {
      save(true);
    } catch {
      // nothing more to write
    }
    process.exit(2);
  });
