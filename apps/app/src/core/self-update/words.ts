// What the update card, About and the Update screen say, one source for all three. `app` is the build's own name ("Sylo Dev").
import { t } from "@lingui/core/macro";
import type { UpdatePhase, UpdateSnapshot } from "./updater-core.ts";

/** The line and its one action, by phase. */
export function updateWords(phase: UpdatePhase, app: string, progress: number, error?: string, waiting?: boolean): { text: string; action?: string } {
  switch (phase) {
    case "available":
      return { text: t`New version ready`, action: t`Install` };
    case "downloading": // the system carries the download on its own when the connection comes back, with the app open or not
      {
        const percent = Math.round(progress * 100);
        return { text: waiting === true ? t`Waiting for a connection · ${percent}%` : t`Downloading the update · ${percent}%` };
      }
    case "verifying":
      return { text: t`Checking the download…` };
    case "ready":
      return { text: t`The update is downloaded`, action: t`Install` };
    case "permission":
      return { text: t`Allow ${app} to install updates`, action: t`Open Settings` };
    case "installing":
      return { text: t`Installing the update…` };
    case "error":
      return { text: error ?? t`The update didn't work.`, action: t`Try again` };
    default:
      return { text: "" };
  }
}

/**
 * Whether the update card shows: a newer build on offer, until "Later" was pressed (it comes back each time the app comes to the front), and
 * every step of getting it. A build found while the app is open shows at once, on any screen, with no wait for a restart: a phone that is
 * never closed would otherwise never hear of it. A check reading behind an offer already made (the app coming to the front, About's Check for
 * updates) never takes the offer down: it would blink.
 */
export function cardShows(phase: UpdatePhase, newer: boolean, snoozed: boolean): boolean {
  if (phase === "available" || phase === "checking") {
    return newer && !snoozed;
  }
  return phase === "downloading" || phase === "verifying" || phase === "ready" || phase === "permission" || phase === "installing" || phase === "error";
}

/** "Later" holds for the build it was said to: the next build, and only that, brings the card back (not the app coming to the front, nor a screen change). */
export const laterHolds = (code: number | undefined, laterCode: number | undefined): boolean => code !== undefined && code === laterCode;

/** The phase the card is drawn in: a check behind an offer reads as the offer. */
export const stripPhase = (phase: UpdatePhase): UpdatePhase => (phase === "checking" ? "available" : phase);

/** What the system notification says when a newer build is first seen (one per build). */
export function noticeWords(app: string, build: number): { title: string; body: string } {
  return { title: t`New version ready`, body: t`${app} build ${build} is ready. Open it and tap Install.` };
}

/** The notification's kind, so the foreground handler can tell it from a message. */
export const UPDATE_NOTICE_KIND = "app-update";

/** Whether a build just seen deserves its notification: a newer build on offer that was not announced yet. */
export function shouldAnnounce(phase: UpdatePhase, versionCode: number | undefined, announced: number | undefined): boolean {
  return phase === "available" && versionCode !== undefined && versionCode !== announced;
}

/** What Settings → About says after a check, in words. */
export function checkWords(s: UpdateSnapshot, newer: boolean, app: string, current: string | null): string | undefined {
  if (s.phase === "checking") {
    return t`Checking…`;
  }
  if (newer) {
    return t`A new ${app} is ready.`;
  }
  if (s.checkError !== undefined) {
    return s.checkError;
  }
  if (s.phase !== "current") {
    return undefined;
  }
  return current === null ? t`You're on the latest version.` : t`You're on the latest version, build ${current}.`;
}

/** What to do when the action is pressed in this phase: the name of the core's method. */
export function actionFor(phase: UpdatePhase): "update" | "install" | "openPermission" | undefined {
  if (phase === "available" || phase === "error") {
    return "update";
  }
  if (phase === "ready") {
    return "install";
  }
  return phase === "permission" ? "openPermission" : undefined;
}
