// The moments when notifications first matter: the person starts something that will want to tell them later. Each is a thing that happened
// on the chat in front of them, never a clock: a task starts in the background, a turn begins work that takes steps, or an approval or a
// question is waiting for an answer. Cards, tasks and approvals already there when the link starts, or that the first replay of the thread
// brings, are not moments (they were not started now, so opening the app never offers anything).
import type { ChatSnapshot } from "../chat/store.ts";

/** What the person is waiting to hear: that something is done, or that something needs them. */
export type Moment = "done" | "needs";

/** What this reads of the chat: its snapshot and the way to hear it change. */
export interface MomentChat {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => Pick<ChatSnapshot, "runs" | "approvals" | "cards" | "steps" | "hasSynced">;
}

/** Whether any of `ids` is new to `seen`; all of them are then seen. */
function anyNew(seen: Set<string>, ids: readonly string[]): boolean {
  let fresh = false;
  for (const id of ids) {
    if (!seen.has(id)) {
      seen.add(id);
      fresh = true;
    }
  }
  return fresh;
}

const asksOf = (snapshot: ReturnType<MomentChat["getSnapshot"]>): string[] => [
  ...snapshot.approvals.map((approval) => approval.cardId),
  ...snapshot.cards.map((card) => card.cardId),
];

/**
 * Calls `heard` with the moment each time something new starts. A burst in one change says one moment, "needs" before "done" (a question is the
 * more pressing). Returns the way to stop.
 */
export function watchMoments(chat: MomentChat, heard: (moment: Moment) => void): () => void {
  const first = chat.getSnapshot();
  const runs = new Set(first.runs.map((run) => run.runId));
  const asks = new Set(asksOf(first));
  let working = first.steps.length > 0;
  return chat.subscribe(() => {
    const now = chat.getSnapshot();
    // what the first replay brings is what was already there, not something the person started
    const replaying = !now.hasSynced;
    const needs = anyNew(asks, asksOf(now));
    let done = anyNew(
      runs,
      now.runs.map((run) => run.runId),
    );
    // a turn that starts taking steps is work the person may leave: heard once as it starts, again only after a quiet turn
    const steps = now.steps.length > 0;
    done ||= steps && !working;
    working = steps;
    if (replaying) {
      return;
    }
    if (needs) {
      heard("needs");
    } else if (done) {
      heard("done");
    }
  });
}
