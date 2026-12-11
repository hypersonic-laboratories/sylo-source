// The line `sylo mac` puts above a window it shows (the `mac-state` capability, the commands spec, rules 258 to 260), the form a result that shows one carries
// for the loop (`WindowForm`), and what an earlier window of the same app is cut to once a later one is in view: the Mac numbers an app's elements again at each
// look, so only the latest window's numbers hold. A window is known only by its form, which the command sets: never by searching a result's text, which can hold
// anything a page, a mail or a note says.

/** How the window under the line was read: settled (two looks matched), changing (they never did), once (one look), stale (a later look failed), or by a look. */
export type WindowState = "settled" | "changing" | "once" | "stale" | "looked";

const SAID: Readonly<Record<WindowState, string>> = {
  settled: "as it is now, once it stopped changing (its numbers are the ones to use next):",
  changing: "as it is now, changing between the last two looks (its numbers are the ones to use next):",
  once: "as read once after it (its numbers are the ones to use next):",
  stale: "as read just after it; a later look failed, so its numbers may no longer hold: run sylo mac look before using them:",
  looked: "as it is now (its numbers are the ones to use next):",
};

/** The line above a window of `app` (the app as the command named it, in JSON quotes, so the line is one line whatever was typed). */
export function windowLine(app: string, state: WindowState): string {
  return `The window of ${JSON.stringify(app)} ${SAID[state]}`;
}

/**
 * What a result that shows a window carries beside its text, for the loop alone (`Call.windows`, `SyloToolDetails.window`): the app, and the result's text before the
 * window (our lines and the Mac's line of what was done), which is what the result reads as once a later window of the app is in view.
 */
export interface WindowForm {
  readonly app: string;
  readonly head: string;
}

/** What an earlier window of `app` is cut to once a later window of it is in view. */
export function earlierWindow(app: string): string {
  return `The window of ${JSON.stringify(app)} that was here is left out: its numbers no longer hold. The latest window of it is further on; use that, or run sylo mac look again.`;
}
