// `pnpm ingest-eval`: runs the ingest eval's suites against a real model and holds the results to the gates. See README.md in this folder.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chatModel, embedder, JUDGE } from "./model.ts";
import type { Kept } from "./reader.ts";
import { readTruth } from "./score.ts";
import { failures, type Gate, type MuseBench, type MuseExtras, type Rig, runSuites, SUITES, type SuiteName, type SuiteResult } from "./suites.ts";

export const HELP = `Usage:
  pnpm ingest-eval [--suite seed,dense,injection,dated,duplicates,answers,refile,filing,muse | all] [--model <id>] [--judge-model <id>] [--no-judge] [--no-embed]
                   [--seed-runs 5] [--writer 1|2] [--persona <facts.json>] [--out <dir>] [--strict] [--max-usd 1]

Reads each suite's synthetic input as an import would be read, with the product's own extraction code and the model named, and holds the results to
the gates in README.md. The extraction model defaults to the product's background model (BACKGROUND_MODEL_ID in apps/edge/wrangler.jsonc); the judge
defaults to anthropic/claude-sonnet-5 (sent no temperature and no reasoning setting, which every judge model accepts), another family than the extractor. The
seed bench is read --seed-runs times side by side and its recall gates hold the mean. --writer 2 (the default) reads the seed and refile suites with the writer's filing step on (MEPEDIA_WRITER=2); --writer 1 reads them as every import is read today. --persona names a JSON file of facts an earlier reading of a made-up persona kept (a "facts" list of text, about, quote and id), which the filing suite re-files and judges beside the seed bench. A judge that fails is an ERROR in the report and fails the run. The key is OPENROUTER_API_KEY; every call asks for zero data
retention and only made-up text crosses it. Exit 1 when an armed gate misses, or any gate under --strict.`;

/** A judge that takes the request the harness sends: no temperature, no reasoning setting (claude-sonnet-5.5 refuses `none`, claude-haiku-5.5 and claude-sonnet-5 have no temperature). */
export const DEFAULT_JUDGE = "anthropic/claude-sonnet-5";

const HERE = fileURLToPath(new URL(".", import.meta.url));

function seedInputs(): Rig["seed"] {
  return {
    corpus: readFileSync(join(HERE, "seed-bench", "corpus.txt"), "utf8"),
    truth: readTruth(readFileSync(join(HERE, "seed-bench", "facts.jsonl"), "utf8")),
  };
}

/** The muse bench: Dana's Muse export as one text (plain, and with hostile lines), its ground truth, and the day and end of each planted fact. */
export function museInputs(): MuseBench {
  const read = (name: string): string => readFileSync(join(HERE, "muse-bench", name), "utf8");
  return {
    corpus: read("corpus.txt"),
    hostile: read("corpus-hostile.txt"),
    truth: readTruth(read("truth.jsonl")),
    extras: JSON.parse(read("extras.jsonl")) as MuseExtras,
  };
}

/** The benches the asked suites read: the seed bench for all of them, the muse bench for the muse suite. */
function inputsFor(asked: readonly string[]): Pick<Rig, "seed" | "muse"> {
  return { seed: seedInputs(), ...(asked.includes("muse") ? { muse: museInputs() } : {}) };
}

/** The facts of a persona file: a list, or an object holding one under `facts`; each with an id, its words, its quote and its subjects. */
export function personaFacts(json: string): Kept[] {
  const parsed = JSON.parse(json) as unknown;
  const list = Array.isArray(parsed) ? parsed : (parsed as { facts?: unknown }).facts;
  if (!Array.isArray(list)) {
    throw new Error("the persona file holds no list of facts");
  }
  return list.map((each: Partial<Kept>, at) => {
    if (typeof each.text !== "string" || typeof each.quote !== "string" || !Array.isArray(each.about)) {
      throw new Error(`persona fact ${at + 1} has no text, quote or about`);
    }
    return { ...each, id: typeof each.id === "number" ? each.id : at + 1 } as Kept;
  });
}

/** The seed bench's run count: a whole number of at least 1. */
function seedRuns(value: string): number {
  const runs = Number(value);
  return Number.isInteger(runs) && runs >= 1 ? runs : 1;
}

function verdict(gate: Gate): string {
  if (gate.error !== undefined) {
    return `**ERROR** could not be measured: ${gate.error}`;
  }
  if (gate.pass) {
    return "pass";
  }
  return gate.armed ? "**FAIL**" : `miss (waits for ${gate.arms ?? "a later slice"})`;
}

/** The markdown of a run: one table of gates, then the numbers of each suite. */
export function report(results: readonly SuiteResult[], model: string): string {
  const lines = [`# Ingest eval`, ``, `Extraction model: ${model}. Total cost: $${results.reduce((sum, result) => sum + result.costUsd, 0).toFixed(4)}.`, ``];
  lines.push(`| Gate | Measures | Value | Target | Result |`, `|---|---|---|---|---|`);
  for (const gate of results.flatMap((result) => result.gates)) {
    lines.push(`| ${gate.id} | ${gate.what} | ${gate.error === undefined ? gate.value : "n/a"} | ${gate.target} | ${verdict(gate)} |`);
  }
  for (const result of results) {
    lines.push(``, `## ${result.suite}`, ``);
    for (const [name, value] of Object.entries(result.measures)) {
      lines.push(`- ${name}: ${value}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

/** `results.json`, and the raw material a suite kept (`artifacts`) in a file of its own each, so the report stays readable. */
function writeResults(out: string, model: string, results: readonly SuiteResult[]): void {
  writeFileSync(join(out, "results.json"), `${JSON.stringify({ model, results: results.map(({ artifacts: _, ...rest }) => rest) }, null, 2)}\n`);
  for (const result of results) {
    for (const [name, value] of Object.entries(result.artifacts ?? {})) {
      writeFileSync(join(out, `${result.suite}.${name}.json`), `${JSON.stringify(value)}\n`);
    }
  }
}

export async function main(argv: readonly string[]): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      suite: { type: "string", default: "all" },
      model: { type: "string", default: process.env.INGEST_EVAL_MODEL ?? "deepseek/deepseek-v4.1-flash-1017" },
      "judge-model": { type: "string", default: DEFAULT_JUDGE },
      "seed-runs": { type: "string", default: "5" },
      writer: { type: "string", default: "2" },
      persona: { type: "string" },
      "no-judge": { type: "boolean", default: false },
      "no-embed": { type: "boolean", default: false },
      out: { type: "string", default: "ingest-eval-out" },
      strict: { type: "boolean", default: false },
      "max-usd": { type: "string", default: "1" },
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
  const asked = values.suite === "all" ? [...SUITES] : values.suite.split(",").map((name) => name.trim());
  const unknown = asked.filter((name) => !(SUITES as readonly string[]).includes(name));
  if (unknown.length > 0) {
    console.error(`unknown suite: ${unknown.join(", ")}`);
    return 2;
  }
  const endpoint = { baseUrl: process.env.INGEST_EVAL_BASE_URL ?? "https://openrouter.ai/api/v1", key };
  const rig: Rig = {
    extract: chatModel(endpoint, values.model),
    ...(values["no-judge"] ? {} : { judge: chatModel(endpoint, values["judge-model"], JUDGE) }),
    ...(values["no-embed"] ? {} : { embed: embedder(endpoint) }),
    ...inputsFor(asked),
    seedRuns: seedRuns(values["seed-runs"]),
    filing: values.writer === "2",
    ...(values.persona === undefined ? {} : { persona: personaFacts(readFileSync(resolve(values.persona), "utf8")) }),
  };
  const results: SuiteResult[] = [];
  const budget = Number(values["max-usd"]);
  for (const name of asked as SuiteName[]) {
    results.push(...(await runSuites([name], rig)));
    const spent = results.reduce((sum, result) => sum + result.costUsd, 0);
    if (spent > budget) {
      console.error(`stopped after ${name}: $${spent.toFixed(3)} is past --max-usd ${budget}`);
      break;
    }
  }
  const out = resolve(values.out);
  mkdirSync(out, { recursive: true });
  writeResults(out, values.model, results);
  writeFileSync(join(out, "REPORT.md"), report(results, values.model));
  console.log(report(results, values.model));
  const missed = failures(results, values.strict);
  for (const gate of missed.filter((each) => each.error !== undefined)) {
    console.error(`ingest-eval: ${gate.id} could not be measured: ${gate.error}`);
  }
  return missed.length === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
