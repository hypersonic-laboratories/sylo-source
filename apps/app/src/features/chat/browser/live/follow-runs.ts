import type { BrowserTasks } from "@/core/browser/tasks";
import type { ChatStore as CoreChat } from "@/core/chat/store";

/**
 * Keeps `tasks` as the chat's list of runs says, for as long as it is followed (called by ./live.ts `linkBrowser`): read now and at each snapshot,
 * a task its list no longer holds is marked, and has ended once a later sync still leaves it out (or 120 s pass with nothing heard), whether or not its end was heard (core/browser/tasks.ts `seen`), as the run book reads it. The list
 * counts as your Sylo's only once its sync is over and it could read what it holds (a sealed Sylo's, with no keys, says nothing of what ended).
 * A snapshot that brings the same list and the same sync (each word of a reply makes one) is not read again. Returns the way to stop.
 */
export function followRuns(chat: Pick<CoreChat, "getSnapshot" | "subscribe">, tasks: Pick<BrowserTasks, "seen">): () => void {
  let runs: ReturnType<CoreChat["getSnapshot"]>["runs"] | undefined;
  let synced: boolean | undefined;
  // syncs completed: one list that leaves a task out only marks it, a later sync that still does ends it
  let gen = 0;
  const settle = () => {
    const snapshot = chat.getSnapshot();
    const mine = snapshot.isSynced && !snapshot.isSyncHeld;
    if (snapshot.runs === runs && mine === synced) return;
    if (mine && synced !== true) gen += 1;
    runs = snapshot.runs;
    synced = mine;
    tasks.seen(snapshot.runs, mine, gen);
  };
  settle();
  return chat.subscribe(settle);
}
