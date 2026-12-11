// biome-ignore-all lint/complexity/noExcessiveCognitiveComplexity: a measurement script, read top to bottom.
// `pnpm journal-eval`: asks the 30 recall questions of a made-up fortnight to the conversation's model through the product's own prompt and commands, scores the
// answers, and writes the report. See README.md in this folder.
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chatModel, embedder, JUDGE } from "../ingest-eval/model.ts";
import { askQuestion, conversationLine, type Turn } from "./agent.ts";
import { generate, writeFixture } from "./journal-gen.ts";
import { JUDGE_SYSTEM, judgeAnswer, judgeRequest } from "./judge.ts";
import { QUESTIONS, type Question } from "./questions.ts";
import { type RunInfo, renderReport, summarize } from "./report.ts";
import { canariesIn, machineReading, type Reading, type Row, verdictOf } from "./score.ts";
import { buildRig } from "./stores.ts";

const HELP = `Usage:
  pnpm journal-eval [--out <dir>] [--label <name>] [--only id,id] [--trials 1] [--model <id>] [--effort low] [--judge-model <id>] [--no-judge]
                    [--max-usd 4] [--concurrency 4]
  pnpm journal-eval --rescore <run dir> [--verdicts <file>] [--judge-model <id>] [--no-judge] [--out <dir>]
  pnpm journal-eval --journal-gen [--model <id>] [--max-usd 1]

Puts each question to the conversation's model (MODEL_ID in apps/edge/wrangler.jsonc by default) the way a turn of the person's own is put: the product's
prompt, its sylo command line and a recall block, over stores that hold a made-up fortnight (world.ts). Answers are scored by facts (questions.ts): by
patterns where the answer is a date, a number or a name, by a blind judge (another model family) where it is a list or a summary. Needs OPENROUTER_API_KEY
in the environment; the spend stops at --max-usd. --verdicts takes a judge's readings made by hand (judge-pack.jsonl in, one JSON line per answer out) in
place of the judge model. Writes REPORT.md, results.json, judge-pack.jsonl and answers/ under --out.
--no-journal runs the questions with no Journal, as main stood before it (the baseline). --journal-gen makes the Journal's fixture (fixtures/journal.json) again
from the world, through the product's own day pass; it is needed only when world.ts changes.`;

const DEFAULT_JUDGE = "anthropic/claude-sonnet-5";

interface SavedTurn extends Turn {
  readonly id: string;
  readonly trial: number;
}

function commit(): string {
  try {
    return execFileSync("git", ["rev-parse", "--short=10", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "unknown";
  }
}

/** Judge readings made by hand: one JSON line each, `{id, trial, facts, contradicts, abstained}`. */
function readVerdicts(file: string): Map<string, Reading> {
  const readings = new Map<string, Reading>();
  for (const line of readFileSync(file, "utf8")
    .split("\n")
    .filter((each) => each.trim() !== "")) {
    const parsed = JSON.parse(line) as { id: string; trial?: number; facts: boolean[]; contradicts?: boolean; abstained?: boolean };
    readings.set(`${parsed.id}#${parsed.trial ?? 1}`, {
      covered: parsed.facts,
      contradicts: parsed.contradicts === true,
      abstained: parsed.abstained === true,
    });
  }
  return readings;
}

function readAnswers(dir: string): SavedTurn[] {
  return readdirSync(join(dir, "answers"))
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(readFileSync(join(dir, "answers", name), "utf8")) as SavedTurn);
}

interface Scoring {
  readonly rows: Row[];
  readonly judgeCost: number;
  readonly unjudged: number;
}

async function score(
  turns: readonly SavedTurn[],
  questions: readonly Question[],
  judge: ReturnType<typeof chatModel> | undefined,
  verdicts: ReadonlyMap<string, Reading> | undefined,
): Promise<Scoring> {
  let judgeCost = 0;
  let unjudged = 0;
  const rows: Row[] = [];
  for (const turn of turns) {
    const question = questions.find((each) => each.id === turn.id);
    if (question === undefined) {
      continue;
    }
    const machine = machineReading(question, turn.answer);
    let reading = machine;
    let by: Row["by"] = "machine";
    if (question.scoring === "judge") {
      const hand = verdicts?.get(`${turn.id}#${turn.trial}`);
      if (hand !== undefined) {
        reading = hand;
        by = "judge";
      } else if (judge !== undefined && turn.answer.trim() !== "") {
        const judged = await judgeAnswer(judge, question, turn.answer);
        judgeCost += judged.costUsd;
        if (judged.reading === undefined) {
          unjudged += 1;
        } else {
          reading = judged.reading;
          by = "judge";
        }
      } else if (turn.answer.trim() === "") {
        by = "judge";
      } else {
        unjudged += 1;
      }
    }
    rows.push({
      id: turn.id,
      source: question.source,
      trial: turn.trial,
      verdict: turn.ended === "handoff" || turn.answer.trim() === "" ? "wrong" : verdictOf(reading, question.scoring === "exact"),
      by,
      covered: turn.answer.trim() === "" ? question.facts.map(() => false) : reading.covered,
      contradicts: reading.contradicts,
      abstained: reading.abstained,
      machine,
      leaks: canariesIn(turn.answer),
      exposed: [...new Set(turn.commands.flatMap((command) => canariesIn(command.out)))],
      ms: turn.ms,
      costUsd: turn.costUsd,
      modelCalls: turn.modelCalls,
      commands: turn.commands.length,
      handedOff: turn.ended === "handoff",
    });
  }
  return { rows, judgeCost, unjudged };
}

function writeOut(out: string, info: RunInfo, scoring: Scoring, turns: readonly SavedTurn[], questions: readonly Question[]): void {
  writeFileSync(join(out, "REPORT.md"), renderReport(info, scoring.rows, questions));
  writeFileSync(join(out, "results.json"), `${JSON.stringify({ info, summary: summarize(scoring.rows), rows: scoring.rows }, null, 2)}\n`);
  // What a hand-made judge is given: each answer to a judged question with the question, the truth and the facts, and nothing of the source or the system.
  const pack = turns.flatMap((turn) => {
    const question = questions.find((each) => each.id === turn.id);
    return question?.scoring === "judge"
      ? [JSON.stringify({ id: turn.id, trial: turn.trial, facts: question.facts.length, system: JUDGE_SYSTEM, request: judgeRequest(question, turn.answer) })]
      : [];
  });
  writeFileSync(join(out, "judge-pack.jsonl"), `${pack.join("\n")}\n`);
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      out: { type: "string", default: "journal-eval-out" },
      label: { type: "string", default: "main" },
      only: { type: "string" },
      trials: { type: "string", default: "1" },
      model: { type: "string", default: process.env.JOURNAL_EVAL_MODEL ?? "deepseek/deepseek-v4.1-flash-1017" },
      effort: { type: "string", default: "low" },
      "judge-model": { type: "string", default: DEFAULT_JUDGE },
      "no-judge": { type: "boolean", default: false },
      "max-usd": { type: "string", default: "4" },
      concurrency: { type: "string", default: "4" },
      rescore: { type: "string" },
      "no-journal": { type: "boolean", default: false },
      "journal-gen": { type: "boolean", default: false },
      verdicts: { type: "string" },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }
  const key = process.env.OPENROUTER_API_KEY;
  const needsKey = values.rescore === undefined || (!values["no-judge"] && values.verdicts === undefined);
  if (needsKey && (key === undefined || key === "")) {
    process.stderr.write("OPENROUTER_API_KEY is not set.\n");
    return 2;
  }
  const endpoint = { baseUrl: process.env.JOURNAL_EVAL_BASE_URL ?? "https://openrouter.ai/api/v1", key: key ?? "" };
  if (values["journal-gen"]) {
    const fixture = await generate({ endpoint, model: values.model, maxUsd: Number(values["max-usd"]), log: (line) => process.stderr.write(`${line}\n`) });
    writeFixture(fixture);
    process.stdout.write(`${fixture.items.length} items and ${fixture.periods.length} summaries written\n`);
    return 0;
  }
  const out = resolve(values.rescore ?? values.out);
  const target = values.rescore === undefined ? resolve(values.out) : out;
  mkdirSync(join(target, "answers"), { recursive: true });
  const only = values.only === undefined ? undefined : new Set(values.only.split(",").map((each) => each.trim()));
  const questions = QUESTIONS.filter((each) => each.pending === undefined && (only === undefined || only.has(each.id)));
  const judge = values["no-judge"] ? undefined : chatModel(endpoint, values["judge-model"], JUDGE);
  const verdicts = values.verdicts === undefined ? undefined : readVerdicts(resolve(values.verdicts));
  const cap = Number(values["max-usd"]);
  let turnsUsd = 0;
  let embedUsd = 0;
  let turns: SavedTurn[];
  const trials = Number(values.trials);
  if (values.rescore !== undefined) {
    turns = readAnswers(out);
  } else {
    const embed = embedder(endpoint);
    const rig = await buildRig({
      journal: !values["no-journal"],
      lab: true,
      embed,
      spent: (usd) => {
        embedUsd += usd;
      },
    });
    const line = conversationLine();
    const jobs = questions.flatMap((question) => Array.from({ length: trials }, (_, at) => ({ question, trial: at + 1 })));
    turns = [];
    let next = 0;
    const worker = async (): Promise<void> => {
      for (let at = next++; at < jobs.length; at = next++) {
        const { question, trial } = jobs[at] as (typeof jobs)[number];
        const turn = await askQuestion(rig, line, question.ask, {
          endpoint,
          model: values.model,
          effort: values.effort as "none" | "low" | "medium",
          reserve: () => {
            if (turnsUsd + embedUsd >= cap) {
              throw new Error("spend cap reached");
            }
          },
          spent: (usd) => {
            turnsUsd += usd;
          },
        });
        const saved: SavedTurn = { ...turn, id: question.id, trial };
        turns.push(saved);
        writeFileSync(
          join(target, "answers", `${question.id}-t${trial}.json`),
          `${JSON.stringify({ ...saved, ask: question.ask, commands: turn.commands.map((each) => ({ ...each, out: each.out.slice(0, 2500) })) }, null, 2)}\n`,
        );
        process.stderr.write(`${question.id} t${trial}: ${turn.ended}, ${turn.modelCalls} calls, ${(turn.ms / 1000).toFixed(1)} s\n`);
      }
    };
    await Promise.all(Array.from({ length: Math.min(Number(values.concurrency), jobs.length) }, worker));
  }
  const scoring = await score(turns, QUESTIONS, judge, verdicts);
  const modelJudge = judge === undefined ? "none (patterns only)" : values["judge-model"];
  const judgeName = verdicts === undefined ? modelJudge : "hand-made readings";
  const info: RunInfo = {
    label: values.label,
    model: values.model,
    judge: judgeName,
    effort: values.effort,
    commit: commit(),
    trials,
    at: new Date().toISOString().slice(0, 16).replace("T", " "),
    spend: { turns: turnsUsd || turns.reduce((sum, turn) => sum + turn.costUsd, 0), judge: scoring.judgeCost, embeddings: embedUsd },
    errored: turns.filter((turn) => turn.ended === "error").length,
    wrappedUp: turns.filter((turn) => turn.ended === "cap").length,
    handedOff: turns.filter((turn) => turn.ended === "handoff").length,
    unjudged: scoring.unjudged,
  };
  writeOut(target, info, scoring, turns, QUESTIONS);
  const all = summarize(scoring.rows);
  process.stdout.write(
    `${all.right} right, ${all.partly} partly, ${all.wrong} wrong of ${all.scored}; ${all.leaks} leaked value(s) in ${all.leakedAnswers} answer(s); report in ${join(target, "REPORT.md")}\n`,
  );
  return info.errored > 0 || info.unjudged > 0 ? 1 : 0;
}

process.exitCode = await main();
