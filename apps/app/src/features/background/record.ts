/**
 * What a finished task took, in the words of its page: one quiet line, and the rows behind it. Pure, so every screen says the same of the same record. The
 * numbers are the task's record's (client protocol, rule 322, capability `task_record`): counts the server made once, when the task ended, from the same result
 * the account's own record of the task's end is made from. Nothing here is made up: a task without a record (an older one, an import, a call, one still going) has
 * no line.
 *
 *   recordLine(task)   // "12 min · 65 steps · 38M Sparks"
 *   recordRows(task)   // [{ label: "Time", value: "12 min" }, { label: "Steps", value: "65" }, ...]
 *
 * The time is the task's own, from its start to its end as the page already knows them, waiting included; the rest is the record's.
 */

import { plural, t } from "@lingui/core/macro";
import type { TaskRecord } from "@sylo/protocol/client/frames";
import { sparksText } from "../call/model";
import { sizeOf } from "../library/words";
import { span, type Task } from "./task";

/** A count as a person reads it: whole under a thousand, then "31K", "1.9M". */
export function countWords(n: number): string {
  // a count that rounds up to the next unit is said in that unit: 999,500 is "1M", never "1000K"
  if (n >= 1e9 || n >= 999_950_000) return `${trim(n / 1e9)}B`;
  if (n >= 1e6 || n >= 999_500) return `${trim(n / 1e6)}M`;
  if (n >= 1e3) return `${trim(n / 1e3)}K`;
  return String(n);
}

function trim(x: number): string {
  return x >= 10 ? String(Math.round(x)) : String(Math.round(x * 10) / 10);
}

/** The task's time from its start to its end, none while it goes. */
function timeOf(task: Pick<Task, "startedAt" | "endedAt">): string | undefined {
  return task.endedAt === undefined ? undefined : span(task.endedAt - task.startedAt);
}

/** The one line: the time, the steps and the cost. Each only when the record has it. */
export function recordLine(task: Pick<Task, "startedAt" | "endedAt" | "record">): string | undefined {
  const record = task.record;
  if (record === undefined) return undefined;
  const time = timeOf(task);
  return [
    time,
    record.steps > 0 ? plural(record.steps, { one: "# step", other: "# steps" }) : undefined,
    record.sparks > 0 ? sparksText(record.sparks) : undefined,
  ]
    .filter((part): part is string => part !== undefined)
    .join(" · ");
}

const keptWords = (files: string, size: string): string => t`Kept ${files}, ${size}`;

/** The quiet line for the files a task kept: "Kept 1 file, 2 MB", "Kept 3 files, 12 MB". None when it kept none. */
export function keptLine(task: Pick<Task, "kept">): string | undefined {
  const kept = task.kept;
  return kept === undefined || kept.files < 1 ? undefined : keptWords(plural(kept.files, { one: "# file", other: "# files" }), sizeOf(kept.bytes));
}

const tokens = (n: number): string => {
  const amount = countWords(n);
  return t`${amount} tokens`;
};
const reused = (n: number): string => {
  const amount = countWords(n);
  return t`${amount} reused`;
};

export type RecordRow = { readonly label: string; readonly value: string };

/** The rows behind the line: time, steps, model calls, what was read and written, and the cost. */
export function recordRows(task: Pick<Task, "startedAt" | "endedAt" | "record">): readonly RecordRow[] {
  const record: TaskRecord | undefined = task.record;
  if (record === undefined) return [];
  const read = record.input + record.cached;
  const time = timeOf(task);
  return [
    ...(time === undefined ? [] : [{ label: t`Time`, value: time }]),
    { label: t`Steps`, value: String(record.steps) },
    { label: t`Model calls`, value: String(record.calls) },
    { label: t`Read`, value: `${tokens(read)}${record.cached > 0 ? `, ${reused(record.cached)}` : ""}` },
    { label: t`Written`, value: tokens(record.output) },
    { label: t`Cost`, value: record.sparks > 0 ? sparksText(record.sparks) : t`None` },
  ];
}
