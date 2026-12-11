/**
 * What waits on the person in any chat, found from the run book and the browser tasks this device holds (pure; ./NeedsDock.tsx draws it). In the
 * lab mode a task's sign-in, hand-over or check for people reaches the main chat whichever chat started the task, each under its task's emoji and title.
 *
 *   needsOf({ tasks, signins, pays, book, thread })   // [{ runId, emoji, title, row }]
 *   captionOf({ runId, book, thread, asking })        // { emoji, title } | undefined: the line over a task's message in another chat
 *
 * The row is the very one the task's own chat draws (./browser/live/items.ts), so its cards answer through the same frames: one card state, two places.
 */
import { type BrowserTask, taskEnded, taskThread } from "@/core/browser/tasks";
import { kindEmoji } from "../../things/emoji";
import type { RunBook } from "../../things/runs";
import { browserTaskRows } from "../browser/live/items";
import { NO_PAYS, type PlacedPays } from "../browser/live/pays";
import type { PlacedSignins } from "../browser/live/signins";
import { NO_SIGNINS } from "../browser/live/signins";
import { isOpenedOffer } from "../cards/browser/standing";
import type { AssistantItem } from "../store";

/** A task as a line names it: the emoji your Sylo picked for it (its kind's own mark until it has one) and its title. */
export interface TaskLabel {
  readonly emoji: string;
  readonly title: string;
}

export interface Need extends TaskLabel {
  readonly runId: string;
  /** The chat that owns the task (`taskThread`): the one place its card shows. */
  readonly thread: string | null;
  /** Only hand-overs wait: another chat shows one pointer line, never the card (the card lives in its own chat). */
  readonly pointer: boolean;
  /** The task's row with only its open asks: what the dock draws cards from. */
  readonly row: AssistantItem;
}

/** The label of a run from the book, else undefined: a run this device has never heard of is not named. */
export function labelOf(book: RunBook, runId: string): (TaskLabel & { readonly thread: string | null }) | undefined {
  const run = book.going.find((each) => each.runId === runId) ?? book.ended.find((each) => each.runId === runId);
  if (run === undefined) return undefined;
  return { emoji: run.emoji || kindEmoji(run.kind), title: run.title, thread: run.thread };
}

/**
 * The line over a task's message: for a message of a task started in another chat, or any question a task asks. Nothing when the run is unknown, or
 * the message is a plain report in the task's own chat.
 */
export function captionOf(input: { runId: string | undefined; book: RunBook; thread: string | null; asking: boolean }): TaskLabel | undefined {
  if (input.runId === undefined) return undefined;
  const run = labelOf(input.book, input.runId);
  if (run === undefined || (run.thread === input.thread && !input.asking)) return undefined;
  return { emoji: run.emoji, title: run.title };
}

/**
 * Every task of the person with a sign-in or hand-over open, except those of the chat on screen (its own row shows the card there), oldest first.
 * A browser opened for them is an offer, not a need; a payment is decided on its own sheet.
 */
export function needsOf(input: {
  tasks: readonly BrowserTask[];
  signins?: PlacedSignins;
  pays?: PlacedPays;
  book: RunBook;
  thread: string | null;
}): readonly Need[] {
  const needs: Need[] = [];
  for (const task of input.tasks) {
    const home = taskThread(task, input.book);
    if (taskEnded(task, input.book) || home === input.thread) continue;
    const [row] = browserTaskRows([task], home, input.signins ?? NO_SIGNINS, input.pays ?? NO_PAYS, input.book);
    if (row === undefined) continue;
    const open = (row.requests ?? []).filter(
      (each) => each.answer === undefined && (each.request.kind === "signin" || (each.request.kind === "handoff" && !isOpenedOffer(each.request))),
    );
    if (open.length === 0) continue;
    const label = labelOf(input.book, task.runId);
    needs.push({
      runId: task.runId,
      thread: home,
      pointer: open.every((each) => each.request.kind === "handoff"),
      emoji: label?.emoji ?? kindEmoji("browser"),
      title: label?.title ?? task.title,
      row: { ...row, requests: open },
    });
  }
  return needs;
}
