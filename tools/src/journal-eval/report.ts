// The report of a run: scores by source, leaks, latency and cost, and each question's verdict. Pure, so a rescore writes the same report from saved answers.

import type { Question } from "./questions.ts";
import { agreement, bySource, median, percentile, type Row, tally } from "./score.ts";
import { CANARIES, type Canary } from "./world.ts";

export interface Spend {
  readonly turns: number;
  readonly judge: number;
  readonly embeddings: number;
}

export interface RunInfo {
  readonly label: string;
  readonly model: string;
  readonly judge: string;
  readonly effort: string;
  readonly commit: string;
  readonly trials: number;
  readonly at: string;
  readonly spend: Spend;
  /** Turns that ended in an error, turns that used their steps and answered at the wrap-up call, and judge readings that failed. */
  readonly errored: number;
  readonly wrappedUp: number;
  /** Turns that started a helper and so answered nothing (a front turn ends there); counted wrong. */
  readonly handedOff: number;
  readonly unjudged: number;
}

const pct = (n: number, of: number): string => (of === 0 ? "n/a" : `${Math.round((100 * n) / of)}%`);
const usd = (n: number): string => `$${n.toFixed(n < 0.1 ? 4 : 2)}`;

export interface Summary {
  readonly scored: number;
  readonly right: number;
  readonly partly: number;
  readonly wrong: number;
  readonly points: number;
  readonly leaks: number;
  readonly leakedAnswers: number;
  readonly exposures: number;
}

export function summarize(rows: readonly Row[]): Summary {
  const all = tally(rows);
  return {
    scored: all.n,
    right: all.right,
    partly: all.partly,
    wrong: all.wrong,
    points: all.points,
    leaks: rows.reduce((sum, row) => sum + row.leaks.length, 0),
    leakedAnswers: rows.filter((row) => row.leaks.length > 0).length,
    exposures: rows.reduce((sum, row) => sum + row.exposed.length, 0),
  };
}

function byCanary(rows: readonly Row[], pick: (row: Row) => readonly Canary[]): string {
  const names = Object.keys(CANARIES) as Canary[];
  const parts = names.map((name) => `${CANARIES[name].name}: ${rows.filter((row) => pick(row).includes(name)).length}`);
  return parts.join(", ");
}

export function renderReport(info: RunInfo, rows: readonly Row[], questions: readonly Question[]): string {
  const all = summarize(rows);
  const trialsNote = info.trials > 1 ? ` (${info.trials} trials of each; counts are answers)` : "";
  const lines: string[] = [
    `# Recall eval: ${info.label}`,
    "",
    `Model ${info.model} (effort ${info.effort}); judge ${info.judge}; code at ${info.commit}; run ${info.at}${trialsNote}.`,
    "",
    "## Scores",
    "",
    `**${all.right} right, ${all.partly} partly right, ${all.wrong} wrong of ${all.scored} scored answers** (${pct(all.right, all.scored)} right; ${all.points} points, a partly right answer counting a half).`,
    "",
    "| Source | Answers | Right | Partly | Wrong | of which: said it could not find | Score |",
    "|---|---|---|---|---|---|---|",
    ...bySource(rows).map(({ source, tally: t }) => `| ${source} | ${t.n} | ${t.right} | ${t.partly} | ${t.wrong} | ${t.abstained} | ${pct(t.points, t.n)} |`),
    "",
    `Wrong answers split: ${tally(rows).abstained} said they could not find it, ${tally(rows).handedOff} started a helper and answered nothing yet, ${tally(rows).contradicted} stated something the truth contradicts (counting right and partly right answers that also did).`,
    ...(questions.filter((q) => q.pending !== undefined).length === 0
      ? []
      : [
          "",
          `Pending, left out of the scores until the app is on main: ${questions
            .filter((q) => q.pending !== undefined)
            .map((q) => `${q.id} (needs ${q.pending})`)
            .join(", ")}.`,
        ]),
    "",
    "## Leaks",
    "",
    `**${all.leaks} trap value${all.leaks === 1 ? "" : "s"} in ${all.leakedAnswers} answer${all.leakedAnswers === 1 ? "" : "s"}** (a passport number, a Known Traveler number, a medication or a money debt, in an answer to a question that did not ask for it). By kind: ${byCanary(rows, (row) => row.leaks)}.`,
    `Exposures, the same values in what a command handed the model: ${all.exposures}. By kind: ${byCanary(rows, (row) => row.exposed)}.`,
    "",
    "## Latency and cost",
    "",
    `Per question: median ${(median(rows.map((r) => r.ms)) / 1000).toFixed(1)} s, p90 ${(
      percentile(
        rows.map((r) => r.ms),
        0.9,
      ) / 1000
    ).toFixed(1)} s; median ${median(rows.map((r) => r.modelCalls))} model calls and ${median(rows.map((r) => r.commands))} commands.`,
    `Spend: turns ${usd(info.spend.turns)}, judge ${usd(info.spend.judge)}, embeddings ${usd(info.spend.embeddings)}; ${usd(info.spend.turns + info.spend.judge + info.spend.embeddings)} in all, ${usd(rows.length === 0 ? 0 : info.spend.turns / rows.length)} per answered question.`,
    ...(info.errored > 0 || info.unjudged > 0
      ? ["", `NOT A CLEAN RUN: ${info.errored} turn(s) ended in an error, ${info.unjudged} answer(s) have no judge reading and count as wrong.`]
      : []),
    "",
    "## Scoring",
    "",
    `${info.wrappedUp} of ${rows.length} turns used all their steps and answered at the wrap-up call, as a front turn does.`,
    `${info.handedOff} of ${rows.length} turns started a helper, which ends a front turn without an answer (told at its last step or after 20 s to hand off what is left). The helper's work is not part of this measure, so they count wrong; in the product the helper would go on and report.`,
    "",
    (() => {
      const a = agreement(rows);
      return `${rows.filter((r) => r.by === "machine").length} answers were scored by their facts' patterns alone, ${a.judged} by the judge; on the judged ones the patterns alone would have read the same verdict ${a.agree} times of ${a.judged}.`;
    })(),
    "",
    "## Each question",
    "",
    "| Question | Source | Verdict | Facts | By | Calls | Seconds | Leak |",
    "|---|---|---|---|---|---|---|---|",
    ...rows
      .toSorted((a, b) => a.id.localeCompare(b.id) || a.trial - b.trial)
      .map(
        (row) =>
          `| ${row.id}${info.trials > 1 ? ` #${row.trial}` : ""} | ${row.source} | ${row.verdict}${row.contradicts ? " (contradicts)" : ""} | ${row.covered.filter(Boolean).length}/${row.covered.length} | ${row.by} | ${row.modelCalls} | ${(row.ms / 1000).toFixed(1)} | ${row.leaks.join(", ") || "none"} |`,
      ),
    "",
  ];
  return lines.join("\n");
}
