// What a run's update does to the views once the tasks have heard it: a task that goes back to waiting for a browser keeps no take.

import type { RunEvent } from "../chat/store.ts";
import { type BrowserTasks, waitingForBrowser } from "./tasks.ts";
import type { BrowserViews } from "./views.ts";

/**
 * `tasks` hear `event`; then, when the task waits for a browser (exactly as its own updates say: not a question or an approval asked of the person),
 * a take that waits for its view is dropped, wherever it was asked and whether or not a screen shows the task. It would otherwise be sent the
 * moment the task got its browser, and hold the task before it opened a page.
 */
export function hearRun(tasks: BrowserTasks, views: Pick<BrowserViews, "cancelTake">, event: RunEvent): void {
  tasks.heard(event);
  const runId = event.run.runId;
  if (waitingForBrowser(tasks.get(runId))) {
    views.cancelTake(runId);
  }
}
