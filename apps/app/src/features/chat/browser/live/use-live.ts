/**
 * What a screen holds while it shows a real browser task: its view, open only while the screen is in use (`active`) and the app is in front.
 */

import { COMPANION_VIEW_MINOR } from "@sylo/protocol/client/frames";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { appPresence } from "@/core/app-presence-platform";
import { type KeptFrame, lastFrameOf, subscribeKeptFrames } from "@/core/browser/last-frames";
import type { Picture } from "@/core/browser/sealed";
import { waitingForBrowser } from "@/core/browser/tasks";
import { BOX_SCREEN, type ViewHandle, type ViewKind, type ViewState } from "@/core/browser/views";

import { liveBrowser } from "./live";
import { useBrowserTask } from "./use-task";

const IDLE: ViewState = Object.freeze({
  phase: "opening",
  stream: undefined,
  firstFrame: false,
  screen: BOX_SCREEN,
  holdsControl: false,
  wantsControl: false,
  focused: false,
  focusSeq: 0,
});
const NOTHING = () => undefined;
const NONE = Object.freeze({ getState: () => IDLE, subscribe: () => () => undefined });

/** Dev states only: a page for the cards to draw where a live run's picture would be (the dev states have no browser behind them). */
let devPage: Picture | undefined;
/** Dev states only: show the card as another task streams (`idle`), with no picture; `hands`: because that task is in the person's hands. */
let devPhase: { readonly hands: boolean } | undefined;
/** Dev states only: this view holds the browser, so its panel draws as it does while the person drives. */
let devHolds = false;
/** Dev states only: the shape the sample page is drawn in, a phone's, as a box that a phone holds shapes its screen. */
const DEV_PAGE_SCREEN = Object.freeze({ width: 768, height: 1536 });
/** Dev states only: the box's screen, when it is not that phone shape (a landscape window). */
let devScreen: { readonly width: number; readonly height: number } | undefined;
/** Dev states only: the view is not available (turned down, with a Watch again), so the stage's words and its button draw as they do for a Chrome that dropped. */
let devUnavailable = false;
/** Dev states only: a browser's web login met the view of a task in the person's own Chrome (named so), which it is turned down for (`device_required`). */
let devOwnChrome: string | undefined;
/** Dev states only: the cloud's browser, turned down `device_required` because a Vault sign-in was filled into it (rule 729). */
let devVaultFill = false;
export function setDevPage(picture: Picture | undefined) {
  if (__DEV__) {
    devPage = picture;
    devPhase = undefined;
    devHolds = false;
    devScreen = undefined;
    devUnavailable = false;
    devOwnChrome = undefined;
    devVaultFill = false;
  }
}
export function setDevVaultFill(fill: boolean) {
  if (__DEV__) devVaultFill = fill;
}
export function setDevOwnChrome(chrome: string | undefined) {
  if (__DEV__) devOwnChrome = chrome;
}
export function setDevUnavailable(unavailable: boolean) {
  if (__DEV__) devUnavailable = unavailable;
}
export function setDevIdle(idle: { readonly hands: boolean } | undefined) {
  if (__DEV__) devPhase = idle;
}
export function setDevScreen(screen: { readonly width: number; readonly height: number } | undefined) {
  if (__DEV__) devScreen = screen;
}
export function setDevHolds(holds: boolean) {
  if (__DEV__) devHolds = holds;
}
const devSource = (picture: Picture) => {
  const state: ViewState = Object.freeze(
    devVaultFill
      ? { ...IDLE, phase: "refused", code: "device_required" }
      : devOwnChrome !== undefined
        ? { ...IDLE, phase: "refused", code: "no_view", chrome: devOwnChrome }
        : devUnavailable
          ? { ...IDLE, phase: "refused", code: "unavailable" }
          : devPhase === undefined
            ? {
                ...IDLE,
                phase: "live",
                firstFrame: true,
                picture,
                screen: devScreen ?? DEV_PAGE_SCREEN,
                ...(devHolds ? { holdsControl: true } : null),
              }
            : { ...IDLE, phase: "idle", ...(devPhase.hands ? { blockedBy: "hands" as const } : null) },
  );
  return Object.freeze({ getState: () => state, subscribe: () => () => undefined });
};

/**
 * Task `runId`'s view while `active` and the app is in front; none otherwise, and none for a sample browser. `queued`: the task waits for a browser, and
 * the box turns its view down until it has one: when it stops waiting, the view that was turned down is asked for again, whatever its tries came to.
 * (A take is dropped by the exact test of core/browser/tasks.ts `waitingForBrowser`, not by `queued`, which also reads a question or an approval.)
 */
export function useLiveView(
  runId: string | undefined,
  active: boolean,
  kind: ViewKind = "deliberate",
  queued = false,
  shape?: { readonly width: number; readonly height: number },
): {
  readonly state: ViewState;
  readonly handle: ViewHandle | undefined;
  readonly watch: (() => void) | undefined;
  /** The phone's own last frame of this task's stream, for the stage to stand on while the view is lost (`useKeptFrame`): the one source every stage is given. */
  readonly kept: KeptFrame | undefined;
} {
  const front = useAppInFront();
  const [handle, setHandle] = useState<ViewHandle | undefined>(undefined);
  const on = runId !== undefined && active && front;
  // The stage's shape as it is when the view is asked for: the first `view_open` carries it, and a later change of the stage is said by the screen's own `viewport`.
  const shaped = useRef(shape);
  shaped.current = shape;
  useEffect(() => {
    const views = on ? liveBrowser()?.views : undefined;
    if (!views || runId === undefined) {
      setHandle(undefined);
      return;
    }
    const held = views.use(runId, kind, shaped.current);
    setHandle(held);
    return () => {
      held.release();
      setHandle(undefined);
    };
  }, [on, runId, kind]);
  const wasQueued = useRef(queued);
  useEffect(() => {
    if (wasQueued.current && !queued) handle?.retry();
    wasQueued.current = queued;
  }, [queued, handle]);
  // a take that was asked for before the task queued (or that no screen had dropped) must not carry over to the task's start: it would take the
  // browser before the task has opened a page, and the task would wait for a hand-back it never asked for. Only a task that waits for a browser
  // exactly (`waitingForBrowser`) drops it: one with its browser that asks the person something reads as `queued` here too, and keeps its take.
  const noBrowser = waitingForBrowser(useBrowserTask(runId));
  useEffect(() => {
    if (noBrowser) handle?.cancelTake();
  }, [noBrowser, handle]);
  const source = handle ?? (__DEV__ && devPage !== undefined && runId !== undefined ? devSource(devPage) : NONE);
  const state = useSyncExternalStore(source.subscribe, source.getState, source.getState);
  // (the dev states have no view to take the lease with: their idle card shows its Watch all the same)
  const watch = handle ? handle.watch : __DEV__ && (state.phase === "idle" || devUnavailable) ? NOTHING : undefined;
  // (not gated on `front`: the frame is for while the view is not there)
  const kept = useKeptFrame(runId !== undefined && active ? runId : undefined);
  return { state, handle, watch, kept };
}

/**
 * Whether the linked chat is a browser's that logged in through a phone and meets a Sylo older than 1.70: that browser can't watch (client
 * protocol, rule 345). A Sylo of 1.70 or more lets it watch and take over like a device; until `welcome` says, it is assumed to.
 */
export function cannotWatchChat(): boolean {
  const chat = liveBrowser()?.chat;
  if (chat?.getSnapshot().isCompanion !== true) {
    return false;
  }
  const minor = chat.serverMinor;
  return minor !== undefined && minor < COMPANION_VIEW_MINOR;
}

/**
 * Whether the app is in front: a view closes when it goes to the background for good. A short trip (an app switch, the shade, the share sheet)
 * keeps it for `BACKGROUND_GRACE_MS`, with the connection that carries it (core/app-presence.ts), so the screen comes back as it was left.
 */
export function useAppInFront(): boolean {
  return useSyncExternalStore(listenToPresence, appIsFront, appIsFront);
}

/**
 * The phone's own last frame of the task's stream (core/browser/last-frames.ts), for a stage whose view was live and is reconnecting: undefined when none is
 * held or it is older than its time. It is read, not asked for: it was kept when the stream left.
 */
export function useKeptFrame(runId: string | undefined): KeptFrame | undefined {
  return useSyncExternalStore(
    subscribeKeptFrames,
    () => (runId === undefined ? undefined : lastFrameOf(runId, Date.now())),
    () => undefined,
  );
}
const listenToPresence = (listener: () => void): (() => void) => appPresence.subscribe(() => listener());
const appIsFront = (): boolean => !appPresence.isAway();
