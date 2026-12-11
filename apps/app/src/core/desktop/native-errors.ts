// The desktop app's native side has no error reporter of its own: it keeps a content-free record of a panic and a marker of a run that never
// ended cleanly (apps/desktop/src-tauri/src/diagnostics.rs), and the page takes them at its next start and sends them to our GlitchTip as
// `component: desktop-native` events, through the same scrubbed path as its own. An update that stopped short is reported from here too, by its
// code. Nothing anywhere else asks the app for these; in a phone or a browser tab there is nothing to take.
import { type NativeEvent, reportNative } from "../errors/reporting.ts";
import { takeNativeDiagnostics } from "./app.ts";
import type { NativeDiagnostics, UpdateFailure, UpdateStatus } from "./hands-commands.ts";

/** The code each way an update stops short is reported under (design: `update.download_failed`, `update.signature_refused`, …). */
export const UPDATE_CODES: Readonly<Record<UpdateFailure, string>> = {
  download: "update.download_failed",
  signature: "update.signature_refused",
  publisher: "update.publisher_mismatch",
  install: "update.install_failed",
  not_writable: "update.not_writable",
  move: "update.move_failed",
};

/** The events a report from the native side becomes: one for its last panic, one for a run that ended without its clean exit. */
export function nativeEvents(report: NativeDiagnostics): NativeEvent[] {
  const events: NativeEvent[] = [];
  if (report.panic !== undefined) {
    events.push({
      site: "desktop.panic",
      code: report.panic.category,
      system: report.system,
      at: { file: report.panic.file || "unknown", line: report.panic.line },
    });
  }
  if (report.uncleanExit) {
    events.push({ site: "desktop.unclean_exit", code: "desktop.unclean_exit", system: report.system });
  }
  return events;
}

/** The computer's system as the app last said it, for the update's events. */
let system: string | undefined;

/** Takes what the native side has to report, once a launch, and reports it. */
export async function reportNativeDiagnostics(take = takeNativeDiagnostics, report: (event: NativeEvent) => void = reportNative): Promise<void> {
  const taken = await take().catch(() => undefined);
  if (taken === undefined) {
    return;
  }
  system = taken.system;
  for (const event of nativeEvents(taken)) {
    report(event);
  }
}

const toldUpdates = new Set<string>();

function updateFailure(status: UpdateStatus | undefined): { code: string; key: string } | undefined {
  if (status?.state === "failed") {
    return { code: UPDATE_CODES[status.code], key: `${status.code}:${status.version ?? ""}` };
  }
  if (status?.state === "ready" && status.problem !== undefined) {
    return { code: `${UPDATE_CODES.install}.${status.problem}`, key: `install:${status.version}:${status.problem}` };
  }
  return undefined;
}

/** Reports an update that stopped short, once a run for each version and reason. */
export function reportUpdateFailure(status: UpdateStatus | undefined, report: (event: NativeEvent) => void = reportNative): void {
  // a build held that Restart couldn't put in place is an install that failed, with its reason in the key so a new reason is told again
  const failed = updateFailure(status);
  if (failed === undefined) {
    return;
  }
  const key = failed.key;
  if (toldUpdates.has(key)) {
    return;
  }
  toldUpdates.add(key);
  report({ site: "desktop.update", code: failed.code, system: system ?? "desktop" });
}
