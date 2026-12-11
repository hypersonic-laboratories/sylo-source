// biome-ignore-all lint/complexity/noExcessiveCognitiveComplexity: a generation script, read top to bottom.
// Makes the fixture of the Journal (`fixtures/journal.json`) the way the product makes it: for each day of the made-up fortnight, the day pass over the day's record
// (`dayRequest` and `readDay` of `packages/loop/src/journal-items.ts`, the same instruction and reader the edge uses), a summary for each day of more than two items,
// and for each week and the month that were over by the day the questions are asked, the period summary of its parts. The model is a parameter (the product's
// background model by default); the call, its limits and its answer's reading are the product's own.
//
//   OPENROUTER_API_KEY=... pnpm journal-eval --journal-gen [--model <id>] [--max-usd 1]
import { writeFileSync } from "node:fs";
import {
  DAY_MAX_TOKENS,
  dayPieces,
  dayRequest,
  daySummaryRequest,
  fallbackSummary,
  holdsOnlyWhatSaid,
  type ItemsRequest,
  itemsAsSummary,
  MAX_CALL_TOKENS,
  PERIOD_MAX_TOKENS,
  partAsSummary,
  periodRequest,
  RETRY_TOKEN_FACTOR,
  type ReadSummary,
  readDay,
  readSummary,
  SMALL_DAY_ITEMS,
} from "@sylo/loop/journal-items";
import type { Endpoint } from "../ingest-eval/model.ts";
import { type ChatOptions, chatModel } from "../ingest-eval/model.ts";
import { type DayTurn, FIXTURE_FILE, type Fixture, type FixtureItem, type FixturePeriod, handItems, recordTurns, worldHash } from "./journal.ts";
import { NOW } from "./world.ts";

/** How the edge asks its background model for the Journal: temperature 0, a little thinking (the day pass's instruction is long and its answer is JSON). */
const BACKGROUND: ChatOptions = { effort: "low", temperature: 0 };

export interface GenOptions {
  readonly endpoint: Endpoint;
  readonly model: string;
  readonly maxUsd: number;
  readonly log: (line: string) => void;
}

const mondayOf = (day: string): string => {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
};

const addDays = (day: string, count: number): string => {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
};

const nextDay = (day: string): string => addDays(day, 1);

/** One call as the edge makes it: the budget, then once more with three times the room when the answer was cut off or did not read. */
async function asked<T>(
  options: GenOptions,
  spent: { usd: number },
  request: ItemsRequest,
  budget: number,
  read: (text: string) => T | undefined,
  tag: string,
): Promise<T> {
  const call = chatModel(options.endpoint, options.model, BACKGROUND);
  for (const maxTokens of [budget, Math.min(budget * RETRY_TOKEN_FACTOR, MAX_CALL_TOKENS)]) {
    if (spent.usd >= options.maxUsd) {
      throw new Error("spend cap reached");
    }
    const reply = await call({ system: request.system, user: request.user, maxTokens });
    spent.usd += reply.costUsd;
    const value = reply.text === undefined ? undefined : read(reply.text);
    options.log(`${tag}: ${value === undefined ? `no reading (${reply.ended ?? "unreadable"})` : "ok"}, $${reply.costUsd.toFixed(4)}`);
    if (value === undefined && reply.text !== undefined && process.env.JOURNAL_GEN_DEBUG !== undefined) {
      options.log(`  ${reply.text.slice(0, 600).replaceAll("\n", " ")}`);
    }
    if (value !== undefined) {
      return value;
    }
  }
  throw new Error(`${tag}: the model gave no reading twice`);
}

export async function generate(options: GenOptions): Promise<Fixture> {
  const spent = { usd: 0 };
  const turns = recordTurns();
  const hand = handItems();
  const days = [...new Set(turns.map((turn) => turn.day))].sort();
  if (hand.some((item) => !days.includes(item.day))) {
    throw new Error("a to-do was ticked by hand on a day with no other record; the world's days are meant to hold it");
  }
  const items: FixtureItem[] = [];
  const periods: FixturePeriod[] = [];
  const summaries = new Map<string, ReadSummary>();
  for (const day of days) {
    const of = turns.filter((turn) => turn.day === day);
    const pieces = dayPieces(of);
    if (pieces.length !== 1) {
      throw new Error(`${day} reads in ${pieces.length} pieces; the world's days are meant to fit one`);
    }
    // The to-dos ticked by hand that day were written as they landed, kept; the day pass is shown their words (`earlier`) and does not write them again.
    const kept = hand.filter((item) => item.day === day);
    const earlier = kept.map((item, at) => ({
      id: `h${at + 1}`,
      ask: item.ask,
      ...(item.done === undefined ? {} : { done: item.done }),
      state: item.state,
      n: item.n,
    }));
    const made = await asked(options, spent, dayRequest({ day, turns: of, earlier }), DAY_MAX_TOKENS, readDay, `day ${day}`);
    // Every item the day pass writes rests on a turn of that day: one that names none is the pass writing a to-do it was shown as kept again, or a piece of the
    // day no turn holds, and it is dropped rather than given a time and a unit the record never had.
    const written: FixtureItem[] = made.items.flatMap((item) => {
      const covered = item.turns.map((n) => of.find((turn) => turn.n === n)).filter((turn): turn is DayTurn => turn !== undefined);
      const first = covered[0];
      if (first === undefined) {
        options.log(`day ${day}: dropped an item with no turn: ${JSON.stringify(item.ask)}`);
        return [];
      }
      return [
        {
          day,
          at: Math.min(...covered.map((turn) => turn.at)),
          updatedAt: Math.max(...covered.map((turn) => turn.at)),
          unit: first.unit,
          source: first.source ?? { app: "chat", by: "person" },
          ...(item.app === undefined || item.app === "" ? {} : { label: item.app }),
          ask: item.ask,
          ...(item.done === undefined || item.done === "" ? {} : { done: item.done }),
          state: item.state,
          n: item.n,
        },
      ];
    });
    written.push(...kept);
    items.push(...written.toSorted((a, b) => a.at - b.at));
    // The day's summary, as the edge makes it: the items themselves for a day of one or two, else its own call over the items, checked as the edge checks it.
    let summary: ReadSummary;
    if (written.length <= SMALL_DAY_ITEMS) {
      summary = itemsAsSummary(written);
    } else {
      const request = daySummaryRequest(written.map((item, at) => ({ id: `i${at + 1}`, ...item })));
      const asked1 = await asked(options, spent, request, PERIOD_MAX_TOKENS, readSummary, `day summary ${day}`);
      summary = holdsOnlyWhatSaid(asked1, request.user) ? asked1 : fallbackSummary(written);
    }
    summaries.set(`day:${day}`, summary);
    periods.push({ kind: "day", key: day, ...asRecord(summary), at: Date.parse(`${nextDay(day)}T08:00:00Z`) });
  }
  // The weeks and the month that were over at the time of the questions: a span is summarized from its parts' summaries, once it has ended.
  const today = new Date(NOW).toISOString().slice(0, 10);
  const closedWeeks = [...new Set(days.map(mondayOf))].filter((monday) => addDays(monday, 6) < today);
  for (const monday of closedWeeks) {
    const parts = periods.filter((period) => period.kind === "day" && mondayOf(period.key) === monday);
    const summary =
      parts.length === 1 && parts[0] !== undefined
        ? partAsSummary({ key: parts[0].key, kind: "day", headline: parts[0].headline, bullets: parts[0].bullets, stillOpen: parts[0].stillOpen })
        : await asked(options, spent, periodRequest("week", monday, parts), PERIOD_MAX_TOKENS, readSummary, `week ${monday}`);
    periods.push({ kind: "week", key: monday, ...asRecord(summary), at: Date.parse(`${addDays(monday, 7)}T08:00:00Z`) });
  }
  const month = "2026-10";
  const monthWeeks = periods.filter((period) => period.kind === "week" && period.key.startsWith("2026-10"));
  if (monthWeeks.length > 0 && today > "2026-10-31") {
    const summary = await asked(options, spent, periodRequest("month", month, monthWeeks), PERIOD_MAX_TOKENS, readSummary, `month ${month}`);
    periods.push({ kind: "month", key: month, ...asRecord(summary), at: Date.parse("2026-11-01T08:00:00Z") });
  }
  options.log(`spent $${spent.usd.toFixed(4)}`);
  return { madeFrom: worldHash(turns, hand), model: options.model, items, periods };
}

function asRecord(summary: ReadSummary): { readonly headline: string; readonly bullets: readonly string[]; readonly stillOpen: readonly string[] } {
  return { headline: summary.headline, bullets: summary.bullets, stillOpen: summary.stillOpen };
}

export function writeFixture(fixture: Fixture): void {
  writeFileSync(FIXTURE_FILE, `${JSON.stringify(fixture, null, 1)}\n`);
}
