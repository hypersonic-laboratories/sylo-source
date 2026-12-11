// What a turn or run that ended without answering leaves: the notice, and the words beside a page it had written.
import type { AgentRunResult } from "./agent-run.ts";
import type { Notice } from "./checkpoint.ts";

/**
 * What a run that wrote a document but never answered says in place of "I stopped there": a card hangs under the next message of the work, so the
 * words beside the finished page must not say it didn't finish.
 */
export const WRITTEN_UP_TEXT = "It's written up, on the card under this. There was more I could dig into if you'd like it.";

/** The line a task's reply ends with when it runs past the most messages one reply takes (`MAX_REPLY_PARTS`): plain words, never a bracketed note. */
export const REPLY_TOO_LONG_TEXT = "This was too long to send in full, so it stops here. Ask for the rest or a shorter version and I'll write it again.";

/**
 * The notice a run or turn that ended without answering leaves, with its id and, when it had written a document, the mark that has the notice say
 * so (`WRITTEN_UP_TEXT`) instead of "I stopped there": it only lacked its last words. None when it left no notice.
 */
export function noticeEnd(notice: Notice | undefined, result: AgentRunResult, newId: () => string): { notice?: Notice; noticeId?: string; wrote?: true } {
  if (notice === undefined) {
    return {};
  }
  const wrote = result.wrote === true && (notice === "out_of_room" || notice === "lost_thread");
  return { notice, noticeId: newId(), ...(wrote ? { wrote: true as const } : {}) };
}

/**
 * The notice of a turn or run the account's limit ended (it failed, or met its cost ceiling): `sparks_out` for the week, `day_limit` for the day, else none. The limit that
 * refused its call (`AgentRunResult.limited`) says which first: read again at the end, the account may have room by then, once the calls in flight that held it are booked.
 */
export function limitNotice(result: AgentRunResult, dayLimited: boolean, weekLimited: boolean): "sparks_out" | "day_limit" | undefined {
  if (result.outcome !== "failed" && result.outcome !== "cost_ceiling") {
    return undefined;
  }
  const week = result.limited === undefined ? weekLimited : result.limited === "week";
  const day = result.limited === undefined ? dayLimited : result.limited === "day";
  if (week) {
    return "sparks_out";
  }
  return day ? "day_limit" : undefined;
}
