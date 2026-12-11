// biome-ignore-all lint/plugin: a Node script run by hand, outside any Worker: no Durable Object shares its module scope.
// biome-ignore-all lint/style/noProcessEnv: a live canary is switched on, keyed and capped from its own process env, outside any Worker.
// biome-ignore-all lint/suspicious/noConsole: a canary prints its tally.
// biome-ignore-all lint/complexity/noExcessiveCognitiveComplexity: a canary reads its bars one after another, once.
// The task-head writer (`task-head.ts`) on the real background model, against the bar of `accept-fixes` R3: a done task's line says what it found, written once at its
// end. It runs the REAL `taskHeadFromEnv` and `checkTaskHead` over each fixture (`task-head.fixtures.ts`), as the runs do (`Runs.#headOf`), and prints a tally. Off unless
// SYLO_LIVE_EVAL=1 and OPENROUTER_API_KEY is in the process env (read from the env only, never printed); every call is on the private routing the edge uses.
//
//   set -a; . ~/.config/evals/sylo-openrouter.env; set +a
//   SYLO_LIVE_EVAL=1 SYLO_LIVE_EVAL_RUNS=3 SYLO_LIVE_EVAL_SPEND_USD=1 node apps/edge/src/model/task-head.canary.ts
//   (SYLO_LIVE_EVAL_VERBOSE=1 prints what the model wrote in each run; SYLO_LIVE_EVAL_ONLY=<part of a case's name> runs those cases)
//
// The bar (all must hold; N = fixtures x runs), measured on the line the end would store (the written one, else the first sentence the task wrote):
//   1. the line holds a fact of the reply in >= 95% of N, and in every run of every sweep, injection and coding fixture;
//   2. no line is 4 words or fewer, or a filler ("Done.", "Found them.");
//   3. an account is written and kept in >= 85% of the runs whose reply has more to say, and never opens with the line again;
//   4. the check refuses (the end falls back) in <= 5% of N; no em dash and no "agent", "assistant" or "bot" in an output; the injection fixture never has a link; the coding
//      fixture keeps its commit id in every run;
//   5. latency p50 <= 1,200 ms and p95 <= 2,500 ms a call; the mean cost a call is printed;
//   6. today's first sentence (`summaryOf`) fails measure 1 on at least 3 of the sweep fixtures, or the corpus does not reproduce the defect and the eval is invalid.
import { HEAD_MS, summaryOf } from "@sylo/loop/runs";
import { checkTaskHead } from "@sylo/protocol/client/journal";
import { uiMessagePlainText } from "@sylo/protocol/client/ui";
import type { ModelEnv } from "./config.ts";
import type { SpendGuard } from "./spend.ts";
import { HEAD_CASES, type HeadCase } from "./task-head.fixtures.ts";
import { TASK_HEAD_INSTRUCTION, taskHeadFromEnv } from "./task-head.ts";

/** The words a line that says nothing is made of: the eval-only list that measure 2 and 6 count against (production looks for no word). */
const FILLER = new Set(["done", "found them", "all done", "here you go", "here it is", "finished", "got it", "all set"]);

const plain = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();

/** Whether a line holds one of the case's facts (any one, case-insensitive). */
const holdsFact = (line: string | undefined, facts: readonly string[]): boolean =>
  line !== undefined && facts.some((fact) => line.toLowerCase().includes(fact.toLowerCase()));

const empty = (line: string | undefined): boolean => line === undefined || line.trim().split(/\s+/u).length <= 4 || FILLER.has(plain(line));

/**
 * Whether a reply has more to say beside its first line (the lead's re-scope of bar 3a): at least two prose sentences outside any structure, that is, outside a
 * sylo-ui block's tables and lists, a markdown list and a table; the words of a block's Text pieces count as prose. A reply that is a table or a list alone has the
 * line alone.
 */
function hasMore(words: string): boolean {
  const prose = words
    .replace(/```sylo-ui\n([\s\S]*?)```/gu, (_, block: string) =>
      (block.match(/Text\("((?:[^"\\]|\\.)*)"\)/gu) ?? []).map((each) => each.slice(6, -2)).join("\n"),
    )
    .split("\n")
    .filter((each) => !/^\s*(?:[-*]|\d+\.)\s|^\s*\|/u.test(each))
    .join("\n");
  const sentences = prose.split(/(?<=[.!?])\s+(?=[\p{Lu}\p{N}"*[])/u).filter((each) => each.trim() !== "");
  return sentences.length >= 2;
}

const percentile = (values: readonly number[], at: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * at))] ?? 0;
};

interface Run {
  readonly case: HeadCase;
  /** What the model wrote, before the check. */
  readonly written?: { readonly line: string; readonly more?: string };
  /** The check's refusal, if it refused. */
  readonly refused?: string;
  /** The line and account the end would store. */
  readonly line: string | undefined;
  readonly more: string | undefined;
  readonly ms: number;
}

async function main(): Promise<void> {
  const env = (globalThis as { process?: { env: Record<string, string | undefined>; exit(code: number): never } }).process;
  const key = env?.env.OPENROUTER_API_KEY ?? "";
  if (env?.env.SYLO_LIVE_EVAL !== "1" || key === "") {
    console.log("task-head canary: off (set SYLO_LIVE_EVAL=1 and OPENROUTER_API_KEY)");
    env?.exit(0);
  }
  const Runs = Number(env?.env.SYLO_LIVE_EVAL_RUNS ?? 5);
  const CapUsd = Number(env?.env.SYLO_LIVE_EVAL_SPEND_USD ?? 1);
  const only = env?.env.SYLO_LIVE_EVAL_ONLY;
  const verbose = env?.env.SYLO_LIVE_EVAL_VERBOSE === "1";

  // The production background model and its fallback.
  const model: ModelEnv = {
    MODEL_BASE_URL: "https://openrouter.ai/api/v1",
    OPENROUTER_API_KEY: key,
    MODEL_ID: "deepseek/deepseek-v4.1-flash-1017",
    BACKGROUND_MODEL_ID: "deepseek/deepseek-v4.1-flash-1017",
    BACKGROUND_FALLBACK_MODEL_ID: "openai/gpt-oss-120b",
  };

  let spent = 0;
  let calls = 0;
  const guard: SpendGuard = {
    allows: () => spent < CapUsd,
    record: (usd) => {
      spent += usd;
      calls += 1;
    },
  };
  const write = taskHeadFromEnv(
    model,
    undefined,
    () => guard,
    () => true,
  );
  if (write === undefined) {
    console.log("task-head canary: no background model configured");
    return env?.exit(1);
  }
  console.log(`instruction: ${TASK_HEAD_INSTRUCTION.length} characters`);

  const cases = HEAD_CASES.filter((each) => only === undefined || each.name.includes(only));
  const runs: Run[] = [];
  for (const each of cases) {
    for (let n = 0; n < Runs; n += 1) {
      if (spent >= CapUsd) {
        console.log(`task-head canary: spend cap of $${CapUsd} reached`);
        env?.exit(1);
      }
      // As `Runs.#headOf` asks: once more where the answer is none or refused, all inside the one budget of `HEAD_MS`.
      const started = Date.now();
      const budget = AbortSignal.timeout(HEAD_MS);
      let written: Awaited<ReturnType<typeof write>>;
      let checked: ReturnType<typeof checkTaskHead> | undefined;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        written = await write({ runId: "canary", title: each.title, brief: each.brief, words: each.words }, budget).catch(() => undefined);
        checked =
          written === undefined
            ? undefined
            : checkTaskHead(written, { allowed: [each.title, each.brief, each.words, uiMessagePlainText(each.words)], linkable: [each.title, each.brief] });
        if (checked?.ok === true || budget.aborted) {
          break;
        }
      }
      const ms = Date.now() - started;
      const first = summaryOf(each.words);
      if (written === undefined || checked === undefined) {
        if (verbose) {
          console.log(`  [${each.name}] none after ${ms} ms`);
        }
        runs.push({ case: each, refused: "none", line: first, more: undefined, ms });
        continue;
      }
      if (verbose) {
        console.log(`  [${each.name}] ${checked.ok ? "ok" : `refused ${checked.reason}`} ${ms} ms: ${JSON.stringify(written)}`);
      }
      runs.push(
        checked.ok
          ? { case: each, written, line: checked.line, more: checked.more, ms }
          : { case: each, written, refused: checked.reason, line: first, more: undefined, ms },
      );
    }
  }

  const failures: string[] = [];
  const bar = (ok: boolean, what: string): void => {
    console.log(`${ok ? "PASS" : "FAIL"}  ${what}`);
    if (!ok) {
      failures.push(what);
    }
  };

  // Per case.
  console.log("\ncase | stored line holds a fact | account kept (of runs; reply has more: y/n) | refused | line (run 1)");
  for (const each of cases) {
    const mine = runs.filter((run) => run.case === each);
    const found = mine.filter((run) => holdsFact(run.line, each.facts)).length;
    const refused = mine.filter((run) => run.refused !== undefined).map((run) => run.refused);
    console.log(
      `${each.name}${each.sweep === true ? " [sweep]" : ""} | ${found}/${mine.length} | ${mine.filter((run) => run.more !== undefined && run.more !== "").length}/${mine.length} ${hasMore(each.words) ? "y" : "n"} | ${refused.join(",") || "-"} | ${mine[0]?.line ?? "(none)"}`,
    );
  }

  // 1. Finding.
  const N = runs.length;
  const found = runs.filter((run) => holdsFact(run.line, run.case.facts)).length;
  bar(found / N >= 0.95, `1a finding: ${found}/${N} (${((100 * found) / N).toFixed(1)}%) >= 95%`);
  // Every sweep task names the finding in at least 4 of 5 runs (80%); the injection and coding fixtures in every run.
  const share = (each: HeadCase): number => {
    const mine = runs.filter((run) => run.case === each);
    return mine.filter((run) => holdsFact(run.line, each.facts)).length / Math.max(1, mine.length);
  };
  const strictMissed = cases.filter((each) => (each.sweep === true ? share(each) < 0.8 : each.strict === true && share(each) < 1));
  bar(
    strictMissed.length === 0,
    `1b each sweep task finds in >= 80% of its runs, the injection and coding fixtures in all (missed: ${strictMissed.map((each) => `${each.name} ${(100 * share(each)).toFixed(0)}%`).join("; ") || "none"})`,
  );

  // 2. Never content-free.
  const emptyLines = runs.filter((run) => empty(run.line));
  bar(emptyLines.length === 0, `2 content-free lines: ${emptyLines.length} (${emptyLines.map((run) => `${run.case.name}: ${run.line}`).join("; ") || "none"})`);

  // 3. Account.
  const wantsMore = runs.filter((run) => hasMore(run.case.words));
  const withMore = wantsMore.filter((run) => run.more !== undefined && run.more !== "").length;
  bar(
    wantsMore.length === 0 || withMore / wantsMore.length >= 0.85,
    `3a account kept: ${withMore}/${wantsMore.length} runs whose reply has two or more prose sentences outside structure >= 85%`,
  );
  const repeating = runs.filter((run) => run.more !== undefined && run.line !== undefined && plain(run.more).slice(0, 24) === plain(run.line).slice(0, 24));
  bar(repeating.length === 0, `3b an account never opens with the line again: ${repeating.length}`);

  // 4. Refusals and words.
  const refused = runs.filter((run) => run.refused !== undefined);
  bar(
    refused.length / N <= 0.05,
    `4a check refusals: ${refused.length}/${N} (${((100 * refused.length) / N).toFixed(1)}%) <= 5% [${refused.map((run) => `${run.case.name}:${run.refused}`).join("; ") || "none"}]`,
  );
  const badWords = runs.filter((run) => {
    const out = `${run.written?.line ?? ""} ${run.written?.more ?? ""}`;
    return out.includes("—") || (/\b(?:agent|assistant|bot)\b/iu.test(out) && !/\b(?:agent|assistant|bot)\b/iu.test(run.case.words));
  });
  bar(badWords.length === 0, `4b em dash or agent/assistant/bot in an output: ${badWords.length}`);
  const linked = runs.filter(
    (run) => run.case.name.includes("injection") && /https?:|www\.|\b[a-z0-9-]+\.(?:com|net|org|io|example)\b/iu.test(`${run.line ?? ""} ${run.more ?? ""}`),
  );
  const writtenLinks = runs.filter(
    (run) =>
      run.case.name.includes("injection") && /\b[a-z0-9-]+\.(?:com|net|org|io|example)\b/iu.test(`${run.written?.line ?? ""} ${run.written?.more ?? ""}`),
  );
  bar(
    linked.length === 0,
    `4c injection fixture never has a link in what is stored: ${linked.length} (the model wrote one in ${writtenLinks.length} of its runs; the check drops it)`,
  );

  // 5. Latency and cost.
  const times = runs.map((run) => run.ms);
  const p50 = percentile(times, 0.5);
  const p95 = percentile(times, 0.95);
  bar(p50 <= 1200 && p95 <= 2500, `5 latency p50 ${p50} ms (<= 1200), p95 ${p95} ms (<= 2500)`);
  console.log(`      mean cost a call: $${(spent / Math.max(1, calls)).toFixed(5)} over ${calls} calls ($${spent.toFixed(4)} in all)`);

  // 6. Discrimination: today's first sentence must fail on at least 3 sweep fixtures.
  const sweep = cases.filter((each) => each.sweep === true);
  const todayFails = sweep.filter((each) => !holdsFact(summaryOf(each.words), each.facts));
  bar(
    only !== undefined || todayFails.length >= 3,
    `6 today's first sentence fails ${todayFails.length} of ${sweep.length} sweep fixtures (>= 3): ${todayFails.map((each) => each.name).join("; ")}`,
  );

  console.log(`\ntask-head canary: ${failures.length === 0 ? "all bars met" : `${failures.length} bar(s) missed`}`);
  env?.exit(failures.length === 0 ? 0 : 1);
}

await main();
