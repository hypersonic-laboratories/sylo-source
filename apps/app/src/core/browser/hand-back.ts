// The person's press on Hand back (rule 341), on this device: the view gives the browser back, and the task is told it was handed back only when
// your Sylo certainly accepts it.

import { type BrowserTasks, handsBack, recordsHandBack } from "./tasks.ts";
import type { BrowserViews } from "./views.ts";

/**
 * Hands task `runId`'s browser back from this device when that gives anything back (`handsBack`), and returns whether it did. A hold this view
 * never took (`asked`) is handed back only if your Sylo accepts it (it refuses one while another device drives): its own update says so, and
 * nothing is written here before, so "You handed it back" never shows for a press that was refused (`recordsHandBack`).
 */
export function handBackFromView(tasks: BrowserTasks, views: BrowserViews, runId: string, words: string | undefined, asked: boolean): boolean {
  const task = tasks.get(runId);
  const view = views.stateOf(runId);
  if (task === undefined || view === undefined || !handsBack(task, view, asked)) {
    return false;
  }
  const handle = views.use(runId);
  handle.giveBack(asked);
  handle.release();
  if (recordsHandBack(view)) {
    tasks.handedBack(runId, words);
  }
  return true;
}
