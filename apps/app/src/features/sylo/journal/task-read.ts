/**
 * A task from before this device connected, read whole: its own detail, then the task it works for (for its title) and the tasks it started,
 * one read after another, since the server answers only so many reads a minute and a refused one would drop a helper unseen. Only the task's
 * own read may fail the whole; a helper or a parent that cannot be read is left out, since the task is still worth showing without it.
 */
import { type Task, taskFromDetail } from "../../background/task";

import type { RunDetail } from "./types";

/** How many of a task's helpers are read: the protocol's own cap on `helpers`. */
const MAX_HELPERS = 8;

export async function readTask(id: string, read: (runId: string) => Promise<RunDetail>): Promise<Task> {
  const detail = await read(id);
  const parent = detail.parent === undefined ? undefined : await read(detail.parent).catch(() => undefined);
  const groups: Task[] = [];
  for (const helper of (detail.helpers ?? []).slice(0, MAX_HELPERS)) {
    const each = await read(helper).catch(() => undefined);
    if (each !== undefined) {
      groups.push(taskFromDetail(each));
    }
  }
  return taskFromDetail(detail, { groups, ...(parent === undefined ? null : { parentTitle: taskFromDetail(parent).title }) });
}

/** The sheet's read of a task: loading, ready with the task, or failed (`why`). */
export type Read<W> = { kind: "loading" } | { kind: "ready"; task: Task } | { kind: "failed"; why: W };

/**
 * What the sheet shows, and the one place a loading answer is decided: a task this device holds is never read as loading. A task heard live is shown as
 * heard, with the earlier steps the server kept once the journal has read them (it tells a connection only its latest twenty, so a task opened after a while
 * would otherwise start part way); one that ended is shown with the steps the journal reads for it, since what it kept is the server's to say and it
 * forgets the words of a message deleted since (rule 790), of which this device was not told. Until the journal answers, or when it cannot, the task is
 * shown as heard: a task going live to over (a Stop, a finish), or a read asked again, only adds to what is on the screen. Only a task this device never
 * heard of waits on the read.
 */
export function readOf<W>(heard: Task | undefined, journal: Read<W>): Read<W> {
  if (heard === undefined) return journal;
  if (journal.kind !== "ready") return { kind: "ready", task: heard };
  // a read taken while the task was going is a snapshot from before the steps heard since: it is added to, never swapped in, even once the task is over
  if (heard.live || journal.task.live) return { kind: "ready", task: withEarlier(heard, journal.task) };
  // what the record says of how it ended is the server's to say as its steps are: its closing words, line and account stand over what this device heard, but a
  // record that holds none never erases one this device has
  const { closing, result, summary, debrief, record, kept } = journal.task;
  return {
    kind: "ready",
    task: {
      ...heard,
      steps: journal.task.steps,
      ...(journal.task.more === true ? { more: true as const } : null),
      ...(closing === undefined || result === undefined ? null : { closing, result }),
      ...(summary === undefined ? null : { summary }),
      ...(debrief === undefined ? null : { debrief }),
      ...(record === undefined ? null : { record }),
      // the files it kept are only ever the server's to count, so a device that heard the task go has none until the read says
      ...(kept === undefined ? null : { kept }),
    },
  };
}

/** The journal's read for one task: which task it answers for, and the read. */
export type JournalRead<W> = { readonly id: string | undefined; readonly read: Read<W> };

export type JournalAction<W> =
  | { readonly type: "ask"; readonly id: string | undefined }
  | { readonly type: "answer"; readonly id: string; readonly read: Read<W> };

export const NO_JOURNAL_READ: JournalRead<never> = { id: undefined, read: { kind: "loading" } };

/**
 * How the journal's read moves. Asking again for the same task (it went from live to over, a retry) keeps what was read, so a refresh never blanks a task
 * on the screen; only a different task starts from loading, and a failed read that is asked again shows loading while it waits. An answer for a task that is
 * no longer the one asked about is dropped.
 */
export function journalReducer<W>(state: JournalRead<W>, action: JournalAction<W>): JournalRead<W> {
  if (action.type === "answer") return state.id === action.id ? { id: action.id, read: action.read } : state;
  if (state.id !== action.id) return { id: action.id, read: { kind: "loading" } };
  return state.read.kind === "failed" ? { id: action.id, read: { kind: "loading" } } : state;
}

/**
 * A live task's steps with the ones before them that the server kept, none still going (the task's own line says that one). The record's own order
 * decides which come before: everything the journal holds ahead of the first step this device heard, found by id. Not by time: a message is stamped
 * when it was sent and the step it follows when it ended, and messages sent in one moment share a time, so a time cut can drop a step or a message at
 * the seam. A task whose heard steps are none of the journal's (nothing to match) falls back to the time of the first it heard.
 */
function withEarlier(heard: Task, kept: Task): Task {
  const held = new Set(heard.steps.map((s) => s.id));
  const at = kept.steps.findIndex((s) => held.has(s.id));
  const first = heard.steps.at(0)?.at ?? Number.POSITIVE_INFINITY;
  const before = at >= 0 ? kept.steps.slice(0, at) : kept.steps.filter((s) => s.at < first);
  const earlier = before.filter((s) => s.state !== "running" && !held.has(s.id));
  if (earlier.length === 0 && kept.more !== true) return heard;
  return { ...heard, steps: [...earlier, ...heard.steps], ...(kept.more === true ? { more: true as const } : null) };
}
