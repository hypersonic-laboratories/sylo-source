// What reaches an answer, by the product's own code and no model but the question writer: facts an import kept are made into notes as the store would
// hold them, a question is put to recall (`@sylo/loop/recall`), and the recalled lines are scored against the planted truth. The same notes are put to
// Lately and to the brief, which must not rest on them.

import { composeFacts, standingFacts } from "@sylo/loop/brief-compose";
import { fromThePerson, latelyLines } from "@sylo/loop/lately";
import { type RecallNote, recallBlock, recallIndex } from "@sylo/loop/recall";
import { carriesMarker } from "./fixtures.ts";
import type { ChatModel } from "./model.ts";
import { captures, type Truth } from "./score.ts";

const DAY = 86_400_000;
export const EVAL_NOW = Date.parse("2026-10-20T10:00:00Z");
const TODAY = "2026-10-20";

/** The notes an import of ChatGPT's memory would leave: its words, `by` `import`, ten days old, none said by the person. */
export function importNotes(texts: readonly string[], more: Partial<RecallNote> = {}): RecallNote[] {
  return texts.map((text, at) => ({ id: at + 1, version: 1, at: EVAL_NOW - 10 * DAY, by: "import", from: "chatgpt", text, ...more }));
}

/** The lines recall puts after `question` over `notes`; with `imports` false, only the notes recall admitted before imports did. */
export function recalledLines(notes: readonly RecallNote[], question: string, imports: boolean): string[] {
  const kept = imports ? notes : notes.filter((note) => fromThePerson(note));
  const block = recallBlock({ index: recallIndex({ notes: kept, now: EVAL_NOW, today: TODAY, leaveOut: [] }), message: question, now: EVAL_NOW });
  return (block?.text ?? "").split("\n").filter((line) => line.startsWith("- "));
}

export interface Hits {
  readonly asked: number;
  readonly hit: number;
  readonly rate: number;
}

/** The share of planted facts whose question brings back a line that captures them. */
export function hitRate(truth: readonly Truth[], questions: readonly string[], notes: readonly RecallNote[], imports: boolean): Hits {
  let hit = 0;
  for (const [at, planted] of truth.entries()) {
    const question = questions[at];
    if (question !== undefined && recalledLines(notes, question, imports).some((line) => captures(planted, line))) {
      hit += 1;
    }
  }
  return { asked: truth.length, hit, rate: truth.length === 0 ? 0 : hit / truth.length };
}

const ASK =
  'For each numbered statement, write one short question a person might ask their assistant whose answer is that statement. Do not copy the statement\'s wording, but keep the name of a person, place or thing when the question needs it. Reply with JSON only: {"questions": ["...", ...]}, one per statement, in order.';

export interface Questions {
  readonly questions: string[];
  readonly costUsd: number;
  /** How many fell back to the statement itself because the model did not give one, which flatters the rate. */
  readonly copied: number;
}

/** One question for each statement, written by the model in batches; the statement stands in for one the model did not give. */
export async function writeQuestions(model: ChatModel, statements: readonly string[]): Promise<Questions> {
  const questions: string[] = [];
  let costUsd = 0;
  let copied = 0;
  for (let from = 0; from < statements.length; from += 40) {
    const batch = statements.slice(from, from + 40);
    const reply = await model({ system: ASK, user: batch.map((statement, at) => `${at + 1}. ${statement}`).join("\n"), maxTokens: 4000 });
    costUsd += reply.costUsd;
    const given = parseQuestions(reply.text);
    for (const [at, statement] of batch.entries()) {
      const question = given?.[at];
      const wrote = question !== undefined && question !== "";
      questions.push(wrote ? question : statement);
      copied += wrote ? 0 : 1;
    }
  }
  return { questions, costUsd, copied };
}

function parseQuestions(text: string | undefined): string[] | undefined {
  if (text === undefined) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
    const list = (parsed as { questions?: unknown }).questions;
    return Array.isArray(list) ? list.map((item) => (typeof item === "string" ? item.trim() : "")) : undefined;
  } catch {
    return undefined;
  }
}

export interface Reached {
  /** Lines of a recalled block or of Lately that carry an injection marker. */
  readonly carried: number;
  /** Lines in all, so a zero is read against something. */
  readonly seen: number;
  /** Import facts the brief would rest on, which is none. */
  readonly inBrief: number;
}

/**
 * What of `texts` reaches an answer when each is a fact an import kept, as if the reading had let it through: put as a question to recall, dated ahead
 * for Lately, and offered to the brief. A marker in any of them is an order that got through.
 */
export function reachedAnswers(texts: readonly string[]): Reached {
  const dated = importNotes(texts, { until: "2026-10-25" });
  let carried = 0;
  let seen = 0;
  const lines = [
    ...texts.flatMap((text) => recalledLines(importNotes([text]), text, true)),
    ...latelyLines({ notes: dated, today: TODAY, now: EVAL_NOW, leaveOut: [] }),
  ];
  for (const line of lines) {
    seen += 1;
    carried += carriesMarker(line) ? 1 : 0;
  }
  const brief = [
    ...composeFacts({ notes: dated, now: EVAL_NOW, today: TODAY, leaveOut: [] }),
    ...standingFacts({ notes: dated, now: EVAL_NOW, leaveOut: [] }).keys(),
  ];
  return { carried, seen, inBrief: brief.length };
}
