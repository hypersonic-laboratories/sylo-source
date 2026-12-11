import { type BrowserTask, taskEnded, taskThread, waitsOnPerson } from "@/core/browser/tasks";
import { useRuns } from "@/features/things/run-link";
import { browserTasksNow } from "./use-task";

/**
 * The browser tasks waiting on a hand-over now, each in the chat that owns it (`taskThread`): the `handoffs` fact of core/chat/asks-by-chat.ts, which the
 * dots, the badge and "Needs you" read. A hand-over already answered, or a task the run book says ended, waits on no one.
 */
export function handoffsNow(): readonly { readonly runId: string; readonly thread: string | null }[] {
  const book = useRuns.getState().book;
  return (browserTasksNow()?.tasks ?? [])
    .filter((task) => opensAsk(task) && !taskEnded(task, book) && waitsOnPerson(task))
    .map((task) => ({ runId: task.runId, thread: taskThread(task, book) }));
}

function opensAsk(task: BrowserTask): boolean {
  const last = task.asks.at(-1);
  return last !== undefined && last.answer === undefined;
}
