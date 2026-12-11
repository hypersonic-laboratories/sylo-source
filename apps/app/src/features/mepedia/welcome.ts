/**
 * What Mepedia says before it has much to show, in as few words as possible (the owner: "a little bit unclear what it is right now").
 *
 *   an empty Mepedia (no note at all, you alone on the globe)      a few notes, all yours, no page beside yours yet
 *   ┌──────────────────────────────────────────┐                  ┌──────────────────────────────────────────┐
 *   │ Your world, as I know it                 │                  │ [ Add a memory              ] (⚙)        │
 *   │ People, places, plans. Add a memory or   │                  │              (you)                       │
 *   │ bring yours in.                          │                  │ Pages form as notes about one person,    │
 *   │ [ Add a memory          ] [Import] (⚙)   │                  │ place or thing add up.  · All notes      │
 *   │              (you)                       │                  └──────────────────────────────────────────┘
 *   └──────────────────────────────────────────┘
 *
 * - `welcomeView` says which, if either: the hello where Mepedia is truly empty and was read (never while the first read is on its way,
 *   and never where the notes weren't read: an unread Mepedia is not an empty one, ./pages/view `frontUnread` says why instead), the
 *   hint where notes are held but none names anyone yet. Import is offered beside the field only where this build can import.
 * - The tip over the globe, the first time Mepedia has pages on this device ("Tap a page to read it. Drag to turn the graph."), is shown
 *   until it is dismissed, then never again on this device. One flag in the device's own storage, read and written behind a try: storage
 *   that throws (a private window, blocked site data) shows the tip, and a dismissal still holds for as long as the screen is up.
 *
 * Pure: the same state always reads the same; the storage is handed in.
 */

import { t } from "@lingui/core/macro";

/** Mepedia's empty state: one headline and one short line, and the label of the import beside the field. */
export const WELCOME = {
  get title() {
    return t`Your world, as I know it`;
  },
  get line() {
    return t`People, places, plans. Add a fact or bring yours in.`;
  },
  /** What happens next, under the line: how the first pages come, and the one other way to start. */
  get next() {
    return t`Tell your Sylo a few things in Chat, and your first pages show up here.`;
  },
  get chatLabel() {
    return t`Tell Sylo something`;
  },
  get importLabel() {
    return t`Import memories`;
  },
  get importHint() {
    return t`Bring in what ChatGPT, Claude or another app knows about you`;
  },
};

/** Notes held, none naming anyone yet: how pages come. */
export const forming = () => t`Pages form as facts about one person, place or thing add up.`;

/** The one-time tip over the globe. */
export const GLOBE_TIP = {
  get words() {
    return t`Tap a page to read it. Drag to turn the graph.`;
  },
  get close() {
    return t`Dismiss tip`;
  },
};

export type Welcome = { kind: "hello"; canImport: boolean } | { kind: "forming" } | undefined;

export function welcomeView({
  alone,
  loading,
  anyNote,
  unread,
  canImport,
}: {
  /** The front is you alone (no page beside yours). */
  alone: boolean;
  /** The pages' first read is on its way. */
  loading: boolean;
  /** A note anywhere, yours among them. */
  anyNote: boolean;
  /** Why the notes weren't read, where they weren't (./pages/view `frontUnread`). */
  unread: string | undefined;
  /** This build can import (the source `brings`). */
  canImport: boolean;
}): Welcome {
  if (loading || !alone || unread !== undefined) return undefined;
  return anyNote ? { kind: "forming" } : { kind: "hello", canImport };
}

/** The device's storage, as much as the tip needs (MMKV; localStorage on the web). */
export type TipStore = { getBoolean(key: string): boolean | undefined; set(key: string, value: boolean): void };

const TIP_DISMISSED = "sylo.mepedia.tip.globe";

/** Whether the tip over the globe was dismissed on this device. Storage that can't be read: not dismissed. */
export function globeTipDismissed(store: TipStore): boolean {
  try {
    return store.getBoolean(TIP_DISMISSED) === true;
  } catch {
    return false;
  }
}

/** The tip over the globe dismissed, for good on this device where the storage takes it. */
export function dismissGlobeTip(store: TipStore): void {
  try {
    store.set(TIP_DISMISSED, true);
  } catch {
    // the screen still hides it while it is up
  }
}

/** The tip shows over a globe with pages on it, once the first read has answered, until it is dismissed. */
export function showGlobeTip({ dismissed, loading, alone }: { dismissed: boolean; loading: boolean; alone: boolean }): boolean {
  return !dismissed && !loading && !alone;
}
