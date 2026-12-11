// What the app's log keeps of EAS Update: each check for new JavaScript and each download, how it ended, and the update's id. The update an
// app runs is applied as it launches, which the launch's own entry says.
import { errorCode } from "@sylo/diagnostics/error-event";
import { addUpdatesStateChangeListener, isEnabled, latestContext, type UpdatesNativeStateMachineContext } from "expo-updates";
import type { AppLog } from "./app-log.ts";

type Context = Pick<
  UpdatesNativeStateMachineContext,
  | "isChecking"
  | "isDownloading"
  | "isUpdateAvailable"
  | "isUpdatePending"
  | "checkError"
  | "downloadError"
  | "latestManifest"
  | "downloadedManifest"
  | "lastCheckForUpdateTime"
>;

/** The entries a change from `before` to `after` makes: a check or a download that ended. */
export function updateEntries(log: AppLog, before: Context, after: Context): void {
  if (before.isChecking && !after.isChecking) {
    log.record("update.check", {
      outcome: checkOutcome(after),
      code: errorCode(after.checkError),
      update: after.latestManifest?.id,
    });
  }
  if (before.isDownloading && !after.isDownloading) {
    log.record("update.download", {
      outcome: downloadOutcome(after),
      code: errorCode(after.downloadError),
      update: after.downloadedManifest?.id,
    });
  }
}

function checkOutcome(context: Context): string {
  if (context.checkError !== undefined) {
    return "error";
  }
  return context.isUpdateAvailable ? "available" : "none";
}

function downloadOutcome(context: Context): string {
  if (context.downloadError !== undefined) {
    return "error";
  }
  return context.isUpdatePending ? "ready" : "none";
}

/** Logs the checks and downloads from now on, and the launch's own check if it ended before the app was listening. */
export function watchUpdates(log: AppLog): void {
  if (!isEnabled) {
    return;
  }
  let before: Context = latestContext;
  if (!before.isChecking && before.lastCheckForUpdateTime !== undefined) {
    updateEntries(log, { ...before, isChecking: true, isDownloading: false }, before);
  }
  addUpdatesStateChangeListener(({ context }) => {
    updateEntries(log, before, context);
    before = context;
  });
}
