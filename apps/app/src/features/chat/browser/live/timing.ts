/**
 * Where the speed of a preview is told: each wait on a task's view, once, as numbers and fixed codes in the app's log (the log the person's own
 * Sylo can read, ../../../../core/diagnostics/app-log.ts) and, in a development build on the web, as `window.__syloViewTiming` for a render to read.
 * Nothing of any page or any task is in it.
 */

// relative: the app's tests run this without the bundler's `@/` paths
import type { ViewDriveReport, ViewTimingReport } from "../../../../core/browser/views";
import { appLog } from "../../../../core/diagnostics/app-log";

declare global {
  interface Window {
    /** Development builds on the web only: the timing of every view wait this window has made, oldest first. */
    __syloViewTiming?: ViewTimingReport[];
  }
}

/** The report as the app's log takes it: a field each, numbers, a flag and a code. */
export function timingFields(report: ViewTimingReport): Record<string, number | boolean | string> {
  return {
    outcome: report.outcome,
    ...(report.offerMs === undefined ? {} : { offer_ms: report.offerMs }),
    ...(report.socketMs === undefined ? {} : { socket_ms: report.socketMs }),
    ...(report.liveMs === undefined ? {} : { live_ms: report.liveMs }),
    ...(report.frameMs === undefined ? {} : { frame_ms: report.frameMs }),
    reopens: report.reopens,
    sealed: report.sealed,
    ...(report.code === undefined ? {} : { code: report.code }),
  };
}

export function reportViewTiming(report: ViewTimingReport): void {
  appLog.record("view.timing", timingFields(report));
  if (__DEV__ && typeof window !== "undefined") {
    (window.__syloViewTiming ??= []).push(report);
  }
}

/** A drive report as the app's log takes it: flags, counts, a time and a phase code. */
export function driveFields(report: ViewDriveReport): Record<string, number | boolean | string> {
  return {
    host: report.host,
    wants: report.wants,
    held: report.held,
    phase: report.phase,
    channel: report.channel,
    sealed: report.sealed,
    ms: report.ms,
    ...(report.frames === undefined ? {} : { frames: report.frames }),
    ...(report.framesNew === undefined ? {} : { frames_new: report.framesNew }),
    inputs: report.inputs,
    dropped: report.dropped,
    ...(report.nekoHost === undefined ? {} : { neko_host: report.nekoHost }),
    ...(report.inputsNew === undefined ? {} : { inputs_new: report.inputsNew }),
    ...(report.droppedNew === undefined ? {} : { dropped_new: report.droppedNew }),
  };
}

/** Told every few seconds while the person drives a view (or has asked to): the app's log, for the person's own Sylo to read. */
export function reportViewDrive(report: ViewDriveReport): void {
  appLog.record("view.drive", driveFields(report));
}
