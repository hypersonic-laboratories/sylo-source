import { taskThread } from "@/core/browser/tasks";
import { useSideChats } from "@/features/sidechats/store";
import { useRuns } from "@/features/things/run-link";
import { browserTasksNow } from "../../browser/live/use-task";

/** Brings the chat that owns a browser task on screen (the one `taskThread` names), so taking its hand-over opens the live view from its own chat. */
export function openOwningChat(runId: string | undefined): void {
  const task = runId === undefined ? undefined : browserTasksNow()?.get(runId);
  if (runId === undefined) return;
  const thread = taskThread(task ?? { runId }, useRuns.getState().book);
  if (useSideChats.getState().current !== thread) useSideChats.getState().open(thread);
}
