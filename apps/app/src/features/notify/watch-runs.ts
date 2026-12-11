/**
 * Where run completions come from: the run book (features/things/run-link), watched read-only. A run that ends `done` is a completion to tell
 * (./banner-store `notifyTaskDone`); one that ends failed, stopped or unseen is not. Runs the book already held when it began to be watched,
 * and those it holds again after a re-link, are not new.
 *
 * News is a run this device saw going and then saw end. A run that only turns up already ended (read back from the journal when a device
 * signs in or restarts, `restored` in ../things/runs) ended before this device was listening: it is Done's, never a banner, whichever device
 * it is and however long the history. A chat that has just linked is a device coming back: what its first sync says ended while the app was
 * away, of runs this device held, is one banner at most (./banner-queue).
 *
 * Nothing is logged: a run's title is the person's.
 */
import { useRuns } from "../things/run-link";
import { markBack, notifyTaskDone, resetBanners } from "./banner-store";

/** Watch the run book; returns the way to stop. */
export function watchRuns(): () => void {
  let linked = useRuns.getState().linked;
  let known = new Set(useRuns.getState().book.ended.map((run) => run.runId));
  // the runs this device has seen going since it linked: the only ones whose end it can be first to tell
  let going = new Set(useRuns.getState().book.going.map((run) => run.runId));
  return useRuns.subscribe((s) => {
    if (s.linked !== linked) {
      linked = s.linked;
      known = new Set(s.book.ended.map((run) => run.runId));
      going = new Set(s.book.going.map((run) => run.runId));
      // a sign-out takes what waited with it; a link is a device coming back
      if (linked) markBack();
      else resetBanners();
      return;
    }
    for (const run of s.book.going) going.add(run.runId);
    for (const run of s.book.ended) {
      if (known.has(run.runId)) continue;
      known.add(run.runId);
      if (run.ending === "done" && going.has(run.runId))
        notifyTaskDone({ kind: "run_end", runId: run.runId, title: run.title, outcome: "done", at: run.endedAt });
    }
  });
}
