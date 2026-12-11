// `pnpm mepedia-eval`: writes the seed bench's pages with today's writer and with the second, judges them blind against real Wikipedia articles, and audits
// every sentence of each for support by the notes it cites. See README.md in this folder.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { type ElectedPage, nameOf } from "@sylo/loop/page-articles";
import { DEFAULT_JUDGE } from "../ingest-eval/main.ts";
import { chatModel, EXTRACTOR, JUDGE } from "../ingest-eval/model.ts";
import { type Arm, retrying, writeCurrent, writerModels, writeSecond } from "./arms.ts";
import { type Audit, auditArticle, type Shape, shapeOf, shareSupported } from "./audit.ts";
import { elect, loadBench, NAMES, PERSON } from "./bench.ts";
import { type Blind, judgeBlind } from "./blind.ts";

export const HELP = `Usage:
  pnpm mepedia-eval [--runs 3] [--out <dir>] [--reference <dir>] [--facts <file>] [--judge-model <id>] [--pages "Noor|Kestrel Instruments"]
                    [--no-file] [--no-old] [--no-old-audit] [--max-usd 5] [--reaudit <out dir> [--reaudit-all]]

Writes the pages of the seed bench (a made-up history of a founder, read by the product's import reader) with today's writer and with the second one
(MEPEDIA_WRITER=2), --runs times, and holds the second to its gates: at least 90% of its factual sentences supported by the notes they cite (a judge of another
model family, Claude Sonnet, labels each), no invented specific, no section twice, no talk about the notes, the first sentence of every page defines its subject,
and at most 22% of the sentences opening with the subject's name (Wikipedia's median is 19.2%). With --reference (a folder of real Wikipedia articles: Limor_Fried.txt, Adafruit_Industries.txt, Trondheim.txt,
Slow_television.txt) it also judges the two writers' pages blind against them. The key is OPENROUTER_API_KEY; every call asks for zero data retention and only
made-up text crosses it. Exit 1 when a gate misses.`;

const HERE = fileURLToPath(new URL(".", import.meta.url));
void HERE;

/** Pages judged blind: one of each kind the bench has. */
const BLIND_PAGES = ["Noor", "Kestrel Instruments", "Halyard", "Bosun", "Desmond Aliyev", "Ilse", "Trondheim", "Lisbon"];

export async function pool<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const at = next++;
        out[at] = await work(items[at] as T);
      }
    }),
  );
  return out;
}

interface PageRun {
  readonly name: string;
  readonly kind: string;
  readonly notes: number;
  readonly article: string | undefined;
  readonly costUsd: number;
  readonly calls: number;
  readonly ms: number;
  readonly detail?: unknown;
  audit?: Audit;
  shape?: Shape;
}

interface RunResult {
  readonly old: PageRun[];
  readonly new: PageRun[];
  readonly blind: { name: string; blind: Blind }[];
  costUsd: number;
}

const kindOf = (page: ElectedPage): string => (page.subject === "you" ? "person" : page.subject.kind);
const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);
const mean = (values: readonly number[]): number => (values.length === 0 ? 0 : sum(values) / values.length);
const pct = (value: number): string => `${(value * 100).toFixed(1)}%`;

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the command in the order it runs: read the bench, write each arm, judge, report
export async function main(argv: readonly string[]): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      runs: { type: "string", default: "3" },
      out: { type: "string", default: "mepedia-eval-out" },
      reference: { type: "string" },
      reaudit: { type: "string" },
      "reaudit-all": { type: "boolean", default: false },
      facts: { type: "string" },
      "judge-model": { type: "string", default: DEFAULT_JUDGE },
      pages: { type: "string" },
      "no-file": { type: "boolean", default: false },
      "no-old": { type: "boolean", default: false },
      "no-old-audit": { type: "boolean", default: false },
      "max-usd": { type: "string", default: "5" },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    console.log(HELP);
    return 0;
  }
  const key = process.env.OPENROUTER_API_KEY;
  if (key === undefined || key === "") {
    console.error("OPENROUTER_API_KEY is not set; the eval makes real model calls.");
    return 2;
  }
  const runs = values.reaudit === undefined ? Math.max(1, Number.parseInt(values.runs, 10) || 1) : 0;
  const maxUsd = Number(values["max-usd"]);
  const endpoint = { baseUrl: "https://openrouter.ai/api/v1", key };
  const judge = retrying(chatModel(endpoint, values["judge-model"], JUDGE));
  const models = writerModels(key);
  const extract = retrying(chatModel(endpoint, "deepseek/deepseek-v4.1-flash-1017", EXTRACTOR));
  const bench = await loadBench(extract, { ...(values.facts === undefined ? {} : { factsPath: resolve(values.facts) }), file: !values["no-file"] });
  const only = values.pages === undefined ? undefined : new Set(values.pages.split("|"));
  const pick = (pages: readonly ElectedPage[]) => pages.filter((page) => only === undefined || only.has(nameOf(page)));
  const oldPages = pick(elect(bench, 1));
  const newPages = pick(elect(bench, 2));
  const out = resolve(values.out);
  mkdirSync(out, { recursive: true });
  let spent = bench.costUsd;
  const results: RunResult[] = [];

  const write = async (pages: readonly ElectedPage[], writer: (page: ElectedPage) => Promise<Arm>): Promise<PageRun[]> =>
    pool(pages, 8, async (page) => {
      const arm = await writer(page);
      return {
        name: nameOf(page),
        kind: kindOf(page),
        notes: page.notes.length,
        article: arm.article,
        costUsd: arm.costUsd,
        calls: arm.calls,
        ms: arm.ms,
        detail: arm.detail,
      };
    });
  const judgePages = async (pages: PageRun[], source: readonly ElectedPage[]): Promise<number> => {
    const costs = await pool(pages, 6, async (run) => {
      const page = source.find((each) => nameOf(each) === run.name);
      if (run.article === undefined || page === undefined) {
        return 0;
      }
      // A re-audit reads the notes of the run it audits again, whose filing may have differed from this one's: every note by id, whichever page holds it.
      const notes =
        values.reaudit === undefined
          ? page.notes
          : [...new Map([...oldPages, ...newPages].flatMap((each) => each.notes).map((note) => [note.id, note])).values()];
      const given = (run.detail as { identity?: { text?: string } } | undefined)?.identity?.text;
      run.audit = await auditArticle(
        run.article,
        { notes },
        judge,
        { name: PERSON, pronoun: NAMES.pronoun ?? "" },
        given === undefined ? undefined : { subject: run.name, text: given },
      );
      run.shape = shapeOf(run.article, run.name, run.kind);
      return run.audit.costUsd;
    });
    return sum(costs);
  };

  if (values.reaudit !== undefined) {
    // pages whose audit the judge could not finish are audited again; the pages and the blind verdicts are kept as they were written
    const saved = JSON.parse(readFileSync(join(resolve(values.reaudit), "results.json"), "utf8")) as { results: RunResult[] };
    for (const run of saved.results) {
      run.costUsd += await judgePages(
        run.old.filter((page) => page.audit?.error !== undefined),
        oldPages,
      );
      run.costUsd += await judgePages(
        run.new.filter((page) => values["reaudit-all"] || page.audit?.error !== undefined),
        newPages,
      );
      results.push(run);
    }
  }

  for (let at = 1; at <= runs; at++) {
    if (spent > maxUsd) {
      console.error(`stopped before run ${at}: $${spent.toFixed(3)} is past --max-usd ${maxUsd}`);
      break;
    }
    const oldRuns = values["no-old"] ? [] : await write(oldPages, (page) => writeCurrent(page, models));
    const newRuns = await write(newPages, (page) => writeSecond(page, models));
    let cost = sum(oldRuns.map((run) => run.costUsd)) + sum(newRuns.map((run) => run.costUsd));
    // today's writer is audited too unless --no-old-audit keeps it for the blind comparison alone (its support is known from the runs before)
    cost += values["no-old-audit"] ? 0 : await judgePages(oldRuns, oldPages);
    cost += await judgePages(newRuns, newPages);
    const blind: RunResult["blind"] = [];
    if (values.reference !== undefined && !values["no-old"]) {
      const names = BLIND_PAGES.filter(
        (name) =>
          (only === undefined || only.has(name)) &&
          oldRuns.some((run) => run.name === name && run.article !== undefined) &&
          newRuns.some((run) => run.name === name && run.article !== undefined),
      );
      const judged = await pool(names, 6, async (name) => {
        const o = oldRuns.find((run) => run.name === name);
        const n = newRuns.find((run) => run.name === name);
        return {
          name,
          blind: await judgeBlind(o?.article ?? "", n?.article ?? "", n?.kind ?? "org", resolve(values.reference as string), judge, at % 2 === 0),
        };
      });
      blind.push(...judged);
      cost += sum(judged.map((each) => each.blind.costUsd));
    }
    spent += cost;
    results.push({ old: oldRuns, new: newRuns, blind, costUsd: cost });
    for (const [arm, list] of [
      ["old", oldRuns],
      ["new", newRuns],
    ] as const) {
      const dir = join(out, `run-${at}`, arm);
      mkdirSync(dir, { recursive: true });
      for (const run of list) {
        writeFileSync(
          join(dir, `${run.name.replace(/[^\p{L}\p{N}]+/gu, "_")}.md`),
          run.article === undefined ? `FAILED ${JSON.stringify(run.detail)}\n` : `# ${run.name}\n\n${run.article}\n`,
        );
        if (arm === "new") {
          writeFileSync(join(dir, `${run.name.replace(/[^\p{L}\p{N}]+/gu, "_")}.work.json`), `${JSON.stringify(run.detail, null, 2)}\n`);
        }
      }
    }
    console.log(`run ${at}: $${cost.toFixed(3)} (total $${spent.toFixed(3)})`);
  }

  const report = reportOf(results, bench.costUsd, values["judge-model"]);
  writeFileSync(join(out, "results.json"), `${JSON.stringify({ judge: values["judge-model"], results, gates: report.gates }, null, 2)}\n`);
  writeFileSync(join(out, "REPORT.md"), report.markdown);
  console.log(report.markdown);
  const missed = report.gates.filter((gate) => !gate.pass);
  for (const gate of missed.filter((each) => each.error !== undefined)) {
    console.error(`mepedia-eval: ${gate.id} could not be measured: ${gate.error}`);
  }
  return missed.length === 0 ? 0 : 1;
}

export interface EvalGate {
  readonly id: string;
  readonly what: string;
  readonly value: string;
  readonly target: string;
  readonly pass: boolean;
  readonly error?: string;
}

/** A gate's result as the report's table gives it. */
function gateResult(gate: EvalGate): string {
  if (gate.error !== undefined) {
    return `**ERROR** ${gate.error}`;
  }
  return gate.pass ? "pass" : "**FAIL**";
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the report is one table after another, each a few lines over the runs' numbers
export function reportOf(results: readonly RunResult[], benchCost: number, judgeModel: string): { markdown: string; gates: EvalGate[] } {
  const gates: EvalGate[] = [];
  const written = results.map((run) => run.new.filter((page) => page.article !== undefined));
  const audits = results.map((run) => shareSupported(run.new.flatMap((page) => (page.audit === undefined ? [] : [page.audit]))));
  const errors = results.flatMap((run) => run.new.flatMap((page) => (page.audit?.error === undefined ? [] : [page.audit.error])));
  const supported = audits.map((audit) => (audit.total === 0 ? 0 : audit.supported / audit.total));
  const factual = audits.map((audit) => (audit.factual === 0 ? 0 : audit.factualSupported / audit.factual));
  // Wikipedia cites what is likely to be challenged, not every sentence: a lead that sums up its body, a transition and framing are exempt.
  gates.push({
    id: "support",
    what: "factual sentences supported by the notes they cite (judge: another model family; summaries, transitions and framing exempt)",
    value: pct(mean(factual)),
    target: "at least 90%",
    pass: errors.length === 0 && mean(factual) >= 0.9,
    ...(errors.length === 0 ? {} : { error: errors[0] as string }),
  });
  const invented = sum(audits.map((audit) => audit.fabricated));
  gates.push({
    id: "fabricated",
    what: "sentences that state an invented or contradicted specific (a date, name, number, place, title)",
    value: String(invented),
    target: "0",
    pass: errors.length === 0 && invented === 0,
  });
  gates.push({
    id: "support-all",
    what: "all sentences supported (the earlier 97% bar, for comparison; not a gate)",
    value: pct(mean(supported)),
    target: "was at least 97%",
    pass: true,
  });
  const shapes = results.map((run) => run.new.flatMap((page) => (page.shape === undefined ? [] : [{ page, shape: page.shape }])));
  const repeated = sum(shapes.flat().map((each) => each.shape.repeatedSections));
  gates.push({ id: "sections", what: "a section title written twice", value: String(repeated), target: "0", pass: repeated === 0 });
  const meta = sum(shapes.flat().map((each) => each.shape.metaTalk));
  gates.push({ id: "meta", what: "sentences or rows that talk about the notes", value: String(meta), target: "0", pass: meta === 0 });
  const defining = shapes.flat();
  const notDefining = defining.filter((each) => !each.shape.firstDefines);
  gates.push({
    id: "definition",
    what: "pages whose first sentence does not define the subject",
    value: `${notDefining.length} of ${defining.length}${notDefining.length === 0 ? "" : ` (${[...new Set(notDefining.map((each) => each.page.name))].join(", ")})`}`,
    target: "0",
    pass: notDefining.length === 0,
  });
  const long = (at: number) => (shapes[at] ?? []).filter((each) => each.shape.sentences >= 8);
  const opening = results.map((_run, at) => mean(long(at).map((each) => each.shape.openingShare)));
  const anyMention = results.map((_run, at) => mean(long(at).map((each) => each.shape.namingShare)));
  // The bar is Wikipedia's: ten real biographies (WIKIPEDIA.md) open 19.2% of their sentences with the subject's name (median; 6.7% to 38.5%) and name
  // it somewhere in 52.0%, so a mention alone is not what reads badly and the gate is on the opening.
  gates.push({
    id: "naming",
    what: "share of sentences that open with the subject's name (pages of 8 sentences or more)",
    value: pct(mean(opening)),
    target: "at most 22% (Wikipedia's median 19.2% plus a margin)",
    pass: mean(opening) <= 0.22,
  });
  gates.push({
    id: "naming-any",
    what: "share of sentences that name the subject anywhere (Wikipedia's median: 52.0%; not a gate)",
    value: pct(mean(anyMention)),
    target: "for comparison",
    pass: true,
  });

  const lines = [
    `# Mepedia eval`,
    ``,
    `Writer model: ${process.env.WRITER_MODEL ?? "deepseek/deepseek-v4.1-flash-1017"}. Judge: ${judgeModel}. Runs: ${results.length}. Cost: $${(sum(results.map((run) => run.costUsd)) + benchCost).toFixed(3)}.`,
    ``,
  ];
  lines.push(`| Gate | Measures | Mean over runs | Target | Result |`, `|---|---|---|---|---|`);
  for (const gate of gates) {
    lines.push(`| ${gate.id} | ${gate.what} | ${gate.error === undefined ? gate.value : "n/a"} | ${gate.target} | ${gateResult(gate)} |`);
  }
  lines.push(
    ``,
    `## Per run`,
    ``,
    `| Run | Pages (old / new) | Words (old / new) | Support old (all) | Support new (all) | Factual supported new | Partial new | Unsupported new | Blind: new wins | Calls per page (new) | Cost new | Cost per page new | Of which the checker, per page |`,
    `|---|---|---|---|---|---|---|---|---|---|---|---|---|`,
  );
  for (const [at, run] of results.entries()) {
    const oldAudit = shareSupported(run.old.flatMap((page) => (page.audit === undefined ? [] : [page.audit])));
    const newAudit = audits[at];
    const words = (pages: PageRun[]) => sum(pages.map((page) => (page.article ?? "").split(/\s+/u).length));
    const wins = run.blind.filter((each) => each.blind.winner === "new").length;
    const judged = run.blind.filter((each) => each.blind.winner !== "none").length;
    const newCost = sum(run.new.map((page) => page.costUsd));
    const checkCost = sum(run.new.map((page) => ((page.detail ?? {}) as { checkCostUsd?: number }).checkCostUsd ?? 0));
    lines.push(
      `| ${at + 1} | ${run.old.filter((page) => page.article !== undefined).length} / ${written[at]?.length ?? 0} | ${words(run.old)} / ${words(run.new)} | ${oldAudit.total === 0 ? "n/a" : pct(oldAudit.supported / oldAudit.total)} | ${pct(supported[at] ?? 0)} | ${pct(factual[at] ?? 0)} | ${newAudit === undefined || newAudit.total === 0 ? "n/a" : pct(newAudit.partial / newAudit.total)} | ${newAudit === undefined || newAudit.total === 0 ? "n/a" : pct(newAudit.unsupported / newAudit.total)} | ${run.blind.length === 0 ? "n/a" : `${wins} of ${judged}`} | ${(mean(run.new.map((page) => page.calls))).toFixed(1)} | $${newCost.toFixed(3)} | $${(newCost / Math.max(1, run.new.length)).toFixed(4)} | $${(checkCost / Math.max(1, run.new.length)).toFixed(4)} |`,
    );
  }
  const blindAll = results.flatMap((run) => run.blind);
  if (blindAll.length > 0) {
    const decided = blindAll.filter((each) => each.blind.winner !== "none");
    lines.push(
      ``,
      `Blind, all runs: the second writer won ${decided.filter((each) => each.blind.winner === "new").length} of ${decided.length} page judgements; today's won ${decided.filter((each) => each.blind.winner === "old").length}.`,
    );
  }
  const last = results.at(-1);
  if (last !== undefined) {
    lines.push(
      ``,
      `## Last run, by page (new writer)`,
      ``,
      `| Page | Kind | Notes | Sentences | Supported | Partial | Unsupported | Names subject | Opens with subject | Lead defines | Calls | Revised | Flagged | Support dropped / softened |`,
      `|---|---|---|---|---|---|---|---|---|---|---|---|---|---|`,
    );
    for (const page of last.new) {
      const a = page.audit === undefined ? undefined : shareSupported([page.audit]);
      const detail = (page.detail ?? {}) as { revised?: boolean; repairs?: { flagged?: number }; supportDropped?: number; supportSoftened?: number };
      lines.push(
        `| ${page.name} | ${page.kind} | ${page.notes} | ${page.shape?.sentences ?? 0} | ${a?.supported ?? 0} | ${a?.partial ?? 0} | ${a?.unsupported ?? 0} | ${pct(page.shape?.namingShare ?? 0)} | ${pct(page.shape?.openingShare ?? 0)} | ${page.shape?.firstDefines === true ? "yes" : "NO"} | ${page.calls} | ${detail.revised === true ? "yes" : "draft"} | ${detail.repairs?.flagged ?? 0} | ${detail.supportDropped ?? 0} / ${detail.supportSoftened ?? 0} |`,
      );
    }
    const bad = last.new.flatMap((page) =>
      (page.audit?.sentences ?? []).filter((each) => each.label === "p" || each.label === "u").map((each) => ({ page: page.name, ...each })),
    );
    if (bad.length > 0) {
      lines.push(``, `### Sentences the judge did not label supported (last run)`, ``);
      for (const each of bad.slice(0, 40)) {
        lines.push(`- ${each.page}: [${each.label}] ${each.text.slice(0, 160)} (${each.why ?? ""})`);
      }
    }
  }
  return { markdown: `${lines.join("\n")}\n`, gates };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
