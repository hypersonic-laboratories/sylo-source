/**
 * The desktop app's update as the window's screens see it, from one store for the whole window: one poller, asked as the first screen showing
 * it mounts, again as `askAgainIn` says (often while a build downloads or a press is under way), and at once when any screen learned something
 * new (a check's answer). The press of Restart lives here too, so the banner, the Settings row and About show one press: pressed in one, under
 * way in all, until the window goes or the app says it came to nothing. Undefined until the app answers, and where it checks for none (a phone,
 * a browser tab, a build with no feed).
 */
import { useSyncExternalStore } from "react";

import { installAppUpdate, openAppDownload, readAppUpdate } from "@/core/desktop/app";
import type { UpdateStatus } from "@/core/desktop/hands-commands";
import { reportUpdateFailure } from "@/core/desktop/native-errors";
import { askAgainIn, type BannerAction, NO_PRESS, type Press, settlePress, shownStatus } from "@/core/desktop/update";

/** What every screen showing the update reads. */
export interface UpdateView {
  /** The state as the window shows it: a press the app hasn't caught up with yet reads as under way. */
  readonly status: UpdateStatus | undefined;
  /** The action whose answer is awaited now. */
  readonly busy: BannerAction | undefined;
  /** The action that came back undone. */
  readonly failed: BannerAction | undefined;
  /** A press just found nothing to install. */
  readonly nothing: boolean;
}

interface Store {
  readonly status: UpdateStatus | undefined;
  readonly press: Press;
  readonly busy: BannerAction | undefined;
}

let store: Store = { status: undefined, press: NO_PRESS, busy: undefined };
let view: UpdateView = { status: undefined, busy: undefined, failed: undefined, nothing: false };
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;
let asking = false;
let askAfter = false;

function publish(next: Store): void {
  store = next;
  view = { status: shownStatus(next.status, next.press), busy: next.busy, failed: next.press.failed, nothing: next.press.nothingAt !== undefined };
  for (const listener of listeners) listener();
}

function schedule(): void {
  clearTimeout(timer);
  timer = undefined;
  if (listeners.size === 0) return;
  const often = store.press.pressed || store.press.nothingAt !== undefined;
  timer = setTimeout(() => void ask(), askAgainIn(store.status, often));
}

async function ask(): Promise<void> {
  if (asking) {
    askAfter = true;
    return;
  }
  asking = true;
  try {
    const now = await readAppUpdate();
    // an update that stopped short goes to our GlitchTip by its code, once a run for each version and reason
    reportUpdateFailure(now);
    publish({ ...store, status: now, press: settlePress(store.press, now, Date.now()) });
  } finally {
    asking = false;
  }
  if (askAfter) {
    askAfter = false;
    return ask();
  }
  schedule();
}

/** Watches the update outside a screen (the hooks below are its screens' way): the first watcher starts the one poller, the last stops it. */
export function watchAppUpdate(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) void ask();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
}

/** The update as every screen reads it now. */
export function appUpdateView(): UpdateView {
  return view;
}

/** Every screen showing the update asks the app again now. */
export function askAppUpdateAgain(): void {
  void ask();
}

/** The update, a press under way included. */
export function useAppUpdate(): UpdateStatus | undefined {
  return useSyncExternalStore(watchAppUpdate, appUpdateView, appUpdateView).status;
}

/** The update with what its one action came to, for a screen that offers the action. */
export function useUpdateView(): UpdateView {
  return useSyncExternalStore(watchAppUpdate, appUpdateView, appUpdateView);
}

/**
 * The person's press of the update's action, from any screen. Restart lasts until the window goes: while it is under way a second press does
 * nothing. An answer that comes back undone says so, and the state is asked at once so the line can say why.
 */
export async function pressUpdate(action: BannerAction): Promise<void> {
  if (store.busy !== undefined || store.press.pressed) return;
  const press: Press = action === "restart" ? { pressed: true, answeredAt: undefined, nothingAt: undefined, failed: undefined } : NO_PRESS;
  publish({ ...store, busy: action, press });
  if (action === "download") {
    // the browser opens beside this window, which stays
    const answer = await openAppDownload();
    publish({ ...store, busy: undefined, press: answer.ok ? store.press : { ...NO_PRESS, failed: action } });
    return;
  }
  // on success the window goes with the app; an answer that comes back is under way (the state says how next), or couldn't
  const answer = await installAppUpdate();
  if (!answer.ok) {
    publish({ ...store, busy: undefined, press: { ...NO_PRESS, failed: action } });
  } else {
    publish({ ...store, busy: undefined, press: store.press.pressed ? { ...store.press, answeredAt: Date.now() } : store.press });
  }
  await ask();
}
