/**
 * What a browser task's detail shows of its browser, from where the task stands: the pure of ./BrowserPreview.tsx, so each case is tested
 * without a screen.
 */

import { BOX_SCREEN } from "../../core/browser/views";

export type PreviewShape = {
  /** `live`: the stream's frame; `still`: the last picture of a task that is over; `none`: no frame at all. */
  readonly frame: "live" | "still" | "none";
  /** Whether the view of the box is asked for at all (the frame plays it). */
  readonly stream: boolean;
  /** The frame's height as a share of its width: the box's screen, whole. */
  readonly cropRatio: number;
  /** Whether Watch is offered, and Take control beside it. */
  readonly watch: boolean;
  readonly take: boolean;
  /** A line instead of the frame and buttons. */
  readonly note: "companion" | null;
};

/**
 * Whether the task waits in line for a browser and for no one's hand: its own explicit wait for a browser (`status` "queued", the exact `waitingForBrowser`
 * test on its updates), with no hand-over to take and nothing asked of the person on its card, and not held by the person (`held`: they wait for nothing but
 * the person's hand-back). A task that waits on the person's answer (`status` "needs") has its browser and is never "waiting for the browser": its frame says
 * it needs them (`waitsForPerson`). The full view says the same of both (features/chat/browser/live/status.ts), so a tile and its Watch never disagree.
 */
export function waitsForBrowser(task: { readonly live: boolean; readonly status: string; readonly hand?: true }, asked: boolean, held = false): boolean {
  return task.live && task.status === "queued" && task.hand !== true && !asked && !held;
}

/** Whether the task waits on the person's answer or hand and is not in line for a browser: its frame says "{name} needs you" instead of a spinner. */
export function waitsForPerson(task: { readonly live: boolean; readonly status: string }, held = false): boolean {
  return task.live && task.status === "needs" && !held;
}

/** The box's screen is a desktop's (1920 by 1200), wider than it is tall; the frame shows all of it. */
export const CROP_RATIO = BOX_SCREEN.height / BOX_SCREEN.width;

/**
 * `live`: the task is running or waiting; `closed`: its browser closed; `companion`: a browser that logged in through a phone and meets a Sylo that
 * cannot show it; `hand`: it waits on the person's hand, whose Take control is the sheet's foot; `hasStill`: a still of its page is held.
 */
export function previewShape({
  live,
  closed,
  companion,
  hand,
  hasStill,
  noBrowser = false,
}: {
  live: boolean;
  closed: boolean;
  companion: boolean;
  hand: boolean;
  hasStill: boolean;
  /** The task waits for a browser (core/browser/tasks.ts `waitingForBrowser`, exactly): there is none to take over yet, so Watch is offered and Take control is not. */
  noBrowser?: boolean;
}): PreviewShape {
  if (live && companion) return { frame: "none", stream: false, cropRatio: CROP_RATIO, watch: false, take: false, note: "companion" };
  if (live && !closed) return { frame: "live", stream: true, cropRatio: CROP_RATIO, watch: true, take: !hand && !noBrowser, note: null };
  return { frame: hasStill ? "still" : "none", stream: false, cropRatio: CROP_RATIO, watch: false, take: false, note: null };
}

/**
 * Whether the live picture is drawn, and the view of the box asked for: not once the sheet is on its way out, as a video surface does not slide with
 * the sheet and would hang over the list under it; the still takes its place at the same size.
 */
export function playsLive(
  shape: PreviewShape,
  { focused, leaving }: { focused: boolean; leaving: boolean },
): { readonly view: boolean; readonly frame: boolean } {
  return { view: shape.stream && focused && !leaving, frame: shape.frame === "live" && !leaving };
}

/**
 * What the detail's Watch does. With the person's hands full on this screen it hands that task back first, then does what Watch does (opens the full view of this task: "Hand back
 * and watch" ends watching, not on the same sheet with the same button); with free hands it is the plain Watch, and absent where the host cannot open a full view.
 */
export function watchTap({
  handsFull,
  handBack,
  open,
}: {
  handsFull: boolean;
  handBack: () => void;
  open: (() => void) | undefined;
}): (() => void) | undefined {
  if (!handsFull) return open;
  return () => {
    handBack();
    open?.();
  };
}

/**
 * Whether the detail asks the server for stills while it is on screen: whenever the task has a browser, closed or not. A task that ends has its last
 * still taken and kept (client protocol, rule 870), but it is sent only to a connection that has stills on, so a detail that stopped asking when the
 * browser closed never got the last page, and drew the site's mark instead.
 */
export function asksStills(run: string | undefined): boolean {
  return run !== undefined;
}

/**
 * The run whose picture the detail shows: the chat row's browser's, else, for a browser task with no row in this chat, the task's own id (a run's id is
 * its task's), so a task that ended while the app was away still shows its last still.
 */
export function previewRun({ turnRun, taskId, browser }: { turnRun: string | undefined; taskId: string; browser: boolean }): string | undefined {
  return turnRun ?? (browser ? taskId : undefined);
}

/** The widest the frame is drawn (pt): the sheet is wider than a picture this small needs. */
export const FRAME_MAX = 320;

/**
 * The frame's size in a window `windowH` tall, with `boxW` of room across. It is a share of the window's height, so the steps under it start in view on
 * a short window; a task that has a question to show above it (its words and the person's reply, a hand-over) takes a smaller share, as that
 * line is room the steps no longer have. Never under 100 pt tall: a page too small to tell what it is is no preview.
 */
export function frameSize({ windowH, boxW, asked }: { windowH: number; boxW: number; asked: boolean }): { width: number; crop: number } {
  const crop = Math.max(100, windowH * (asked ? 0.14 : 0.2));
  const width = Math.round(Math.min(boxW > 0 ? boxW : FRAME_MAX, FRAME_MAX, crop / CROP_RATIO));
  return { width, crop: Math.round(width * CROP_RATIO) };
}
