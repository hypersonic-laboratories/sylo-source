/**
 * What the guide takes from the live sources into this device's record, and what it tells the creature: the screens call these with what
 * they read (the connect core's state, Mepedia's import), so the walk test can call them with the same shapes.
 *
 *   takeConnectors(state);          // an email connected, however it came about (the sheet, or a page that went out and came back): done
 *   following = followConnect(following, state);   // a connection that ended without one: said once, the task left open
 *   takeImport(run);                // an import that brought notes in: counted once, by its batch; and the filing after it (./born)
 *   leaveImport(brings);            // the import page left, whichever way: an ended import counted or told, and let go of (once its filing has ended)
 *   followImport(brings);           // each state the guide sees: taken, and an import left mid-filing let go of once the filing ends
 *   skip("connect");
 *
 * Each moves the record only while the guide is due (state/onboarding.ts): an address typed after onboarding moves nothing.
 */

import { guideConnected, guideConnectionLost, guideFiled, guideImported, skipGuideTask, useOnboarding } from "../../../state/onboarding";
import type { BringsSource, NotedImport } from "../../mepedia/noted/source";
import type { ConnectorsState } from "../connect/source";

import { tellGuide } from "./news";
import { connectionGone, emailConnected, type GuideTask, mailAccount, mailProvider } from "./tasks";

/**
 * An email the live source shows as connected marks the task done, and the creature thanks them (once: only when the record changed).
 * One the record calls connected that the accounts, read, no longer list (disconnected elsewhere, lapsed) opens the task again, quietly.
 */
export function takeConnectors(state: ConnectorsState): void {
  if (!emailConnected(state)) {
    const record = useOnboarding.getState().guide;
    if (record !== null && connectionGone(record, state)) guideConnectionLost();
    return;
  }
  if (guideConnected()) tellGuide({ kind: "connected", address: mailAccount(state)?.label });
}

/**
 * Follows a connection of the guide's provider, from under way to how it ended: called with each state the source shows, and whether one
 * was being followed; returns whether one still is. One that ended with nothing connected (a no, a closed page, too long, a failure) is
 * said once, and the task stays open (its row says how it ended, from the source). The source shows the end a moment after the attempt
 * goes (the connect core settles its promise after its snapshot changes), so a followed connection with no end yet is still followed.
 */
export function followConnect(following: boolean, now: ConnectorsState): boolean {
  const provider = mailProvider(now);
  if (provider === undefined) return false;
  if (now.attempt?.provider === provider.id) return true;
  if (!following) return false;
  const end = now.ended?.provider === provider.id ? now.ended.end : undefined;
  if (end === undefined) return !emailConnected(now);
  if (end.kind !== "connected") tellGuide({ kind: "connect-ended", end: end.kind });
  return false;
}

/**
 * An import that ended with notes in is counted once, and the creature reacts. Whether the record changed (the count). Then the filing
 * that follows it, once it has ended (./born `filedTask`): a globe owed, or, said once, that it named no one or failed.
 */
export function takeImport(run: NotedImport | undefined): boolean {
  if (run?.kind !== "done" || run.came <= 0) return false;
  const changed = guideImported(run.batch, run.came);
  if (changed) tellGuide({ kind: "imported", notes: run.came });
  if (guideFiled(run.labels)) {
    const globe = useOnboarding.getState().guide?.globe;
    if (globe === "nothing") tellGuide({ kind: "filed-nothing" });
    else if (globe === "failed") tellGuide({ kind: "filing-failed" });
  }
  return changed;
}

/**
 * Whether what follows an ended import is still under way: your Sylo filing it, or (a file of notes exported from Mepedia) the notes it
 * said were about someone still being filed, after which your Sylo's filing starts. Letting go of the import then would drop the filing's
 * outcome (the source keeps it on the import), so the globe would never be born from it.
 */
function following(run: NotedImport): boolean {
  if (run.labels?.kind === "filing") return true;
  return run.labels === undefined && run.about !== undefined && run.about.filed + run.about.failed < run.about.count;
}

type Brings = {
  getState(): Pick<ReturnType<BringsSource["getState"]>, "importing">;
  does: Pick<BringsSource["does"], "settleImport">;
};

/**
 * The import (its batch) the page was left on while what follows it was under way: let go of once that ends (`followImport`). By batch, so
 * a guide that ended meanwhile leaves nothing that could let go of another import later.
 */
let settleWhenFiled: string | undefined;

/**
 * The import page opened from the guide is left, whichever way: its back button, its done state's "Back to Maple", a swipe, Android's
 * back, the browser's. An import that ended is counted (or, with nothing new in it, told) and let go of, so Mepedia's own Import opens
 * fresh later. One still on its way is left to go on; the guide follows it.
 */
export function leaveImport(brings: Brings): void {
  const run = brings.getState().importing;
  if (run?.kind !== "done") return;
  if (!takeImport(run) && run.came === 0) tellGuide({ kind: "import-nothing" });
  // its filing still under way: held until it ends, so the guide hears how it went
  if (following(run)) {
    settleWhenFiled = run.batch;
    return;
  }
  settleWhenFiled = undefined;
  brings.does.settleImport();
}

/**
 * Each state of Mepedia's import the guide sees: taken (`takeImport`), and an import the page was left on mid-filing let go of once the
 * filing has ended and been taken. The letting go waits for the source's own step to finish (it publishes as it settles).
 */
export function followImport(brings: Brings): void {
  const run = brings.getState().importing;
  takeImport(run);
  if (run?.kind !== "done" || run.batch !== settleWhenFiled || following(run)) return;
  settleWhenFiled = undefined;
  queueMicrotask(() => {
    if (brings.getState().importing === run) brings.does.settleImport();
  });
}

/** A task skipped for now. */
export function skip(task: GuideTask): void {
  if (skipGuideTask(task)) tellGuide({ kind: "skipped", task });
}
