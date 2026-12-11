/**
 * Today's finished tasks kept for the next launch, beside the chat they show in (core/chat/kept-chat.ts): the chat's running-task cards and
 * Things' Done come from the run book (./run-link.ts), which a launch otherwise fills only once the sync has read them back from the journal,
 * so a kept chat would show without them and then grow under the person's eyes. Kept, they are drawn with it; the read-back adds only what is
 * newer (`restored` skips a run the book holds).
 *
 * Pure: the cache itself is reached through the `RunKeeper` the caller passes (session/SessionBridge.tsx), so this and run-link.ts need no
 * native module in their tests.
 */
import { isWorkSource } from "@sylo/protocol/client/work-source";

import type { PastRun, RunBook } from "./runs";

export const RUNS_SLOT = "runs";
/** The newest ended runs kept: today's, as the read-back brings, and more than a screen of them. */
export const KEEP_RUNS = 60;
// 2: a kept run keeps the whole words of the message it wrote (rule 849); a copy kept before has only its cut label, and the read-back skips a run the book holds
export const KEPT_RUNS_VERSION = 2;

export interface KeptRuns {
  readonly v: typeof KEPT_RUNS_VERSION;
  readonly runs: readonly PastRun[];
}

/** Reads and writes the kept runs; the caller binds it to the cache. */
export interface RunKeeper {
  read(): readonly PastRun[] | undefined;
  write(kept: KeptRuns): void;
}

const OUTCOMES = new Set(["done", "failed", "stopped"]);

const isPastRun = (value: unknown): value is PastRun => {
  if (typeof value !== "object" || value === null) return false;
  const run = value as Record<string, unknown>;
  return (
    typeof run.runId === "string" &&
    typeof run.title === "string" &&
    typeof run.startedAt === "number" &&
    typeof run.endedAt === "number" &&
    typeof run.outcome === "string" &&
    OUTCOMES.has(run.outcome) &&
    (run.thread === undefined || typeof run.thread === "string") &&
    (run.site === undefined || typeof run.site === "string") &&
    (run.turn === undefined || typeof run.turn === "string") &&
    (run.opener === undefined || typeof run.opener === "string") &&
    (run.source === undefined || isWorkSource(run.source))
  );
};

export function isKeptRuns(value: unknown): value is KeptRuns {
  if (typeof value !== "object" || value === null || Reflect.get(value, "v") !== KEPT_RUNS_VERSION) return false;
  const runs: unknown = Reflect.get(value, "runs");
  return Array.isArray(runs) && runs.length <= KEEP_RUNS && runs.every(isPastRun);
}

/** What of `book` is kept: its newest ended runs that ended as the journal would say (an `unseen` one is the sync's to settle), without beats. */
export function keptRuns(book: RunBook): KeptRuns {
  const runs: PastRun[] = [];
  for (const run of book.ended) {
    if (runs.length === KEEP_RUNS) break;
    if (run.ending === "unseen") continue;
    runs.push({
      runId: run.runId,
      title: run.title,
      startedAt: run.startedAt,
      outcome: run.ending,
      endedAt: run.endedAt,
      ...(run.thread === null ? null : { thread: run.thread }),
      ...(run.brief === undefined ? null : { brief: run.brief }),
      ...(run.steps === undefined ? null : { steps: run.steps }),
      ...(run.summary === undefined ? null : { summary: run.summary }),
      ...(run.debrief === undefined ? null : { debrief: run.debrief }),
      ...(run.sparks === undefined ? null : { sparks: run.sparks }),
      ...(run.parent === undefined ? null : { parent: run.parent }),
      ...(run.turn === undefined ? null : { turn: run.turn }),
      ...(run.opener === undefined ? null : { opener: run.opener }),
      ...(run.kind === undefined ? null : { kind: run.kind }),
      ...(run.emoji === undefined ? null : { emoji: run.emoji }),
      ...(run.source === undefined ? null : { source: run.source }),
      ...(run.site === undefined ? null : { site: run.site }),
    });
  }
  return { v: KEPT_RUNS_VERSION, runs };
}
