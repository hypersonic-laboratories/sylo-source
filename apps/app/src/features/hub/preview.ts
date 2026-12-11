/**
 * The Hub's apps are a research preview: a quiet tag beside each app's name (./preview-tag.tsx), and a short note the first time a person adds an app from it
 * (./PreviewNote.tsx). The note is shown once on this device, and remembered here (MMKV; localStorage on the web): there is no per-account record of
 * notes seen to sync it through, and a note seen twice on two devices is a small thing.
 *
 *   notePreviewOnce();                              // after an app is added: opens the note, the first time only
 *   const open = useHubPreview((s) => s.open);      // the frame draws the note while this is true
 *
 * The note never stands in the way of the add: the app is added first, and the note only says what the Hub is.
 */
import { t } from "@lingui/core/macro";
import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";

import { announce } from "@/design";
import { kv } from "@/state/storage";

/** The words of the tag and the note, in one place so the copy is read as a whole. */
export const PREVIEW_LINES = {
  get tag() {
    return t`Research preview`;
  },
  get body() {
    return t`Hub apps are new and may change. Tell us what breaks.`;
  },
  get ok() {
    return t`Got it`;
  },
} as const;

/** This device's storage, any failure swallowed: storage that throws (a private window) shows the note again next time, and never breaks an add. */
const safe: StateStorage = {
  getItem: (name) => {
    try {
      return kv.getString(name) ?? null;
    } catch {
      return null;
    }
  },
  setItem: (name, value) => {
    try {
      kv.set(name, value);
    } catch {
      // kept for this session only
    }
  },
  removeItem: (name) => {
    try {
      kv.remove(name);
    } catch {
      // nothing to do
    }
  },
};

type HubPreview = {
  /** The note has been shown on this device. */
  seen: boolean;
  /** The note is up now. */
  open: boolean;
  /** Got it, the backdrop, Escape or a drag down: the note goes. */
  dismiss: () => void;
};

export const useHubPreview = create<HubPreview>()(
  persist(
    (set) => ({
      seen: false,
      open: false,
      dismiss: () => set({ open: false }),
    }),
    {
      name: "sylo.hub.preview-seen",
      storage: createJSONStorage(() => safe),
      version: 1,
      partialize: ({ seen }) => ({ seen }),
    },
  ),
);

/**
 * After an app is added from the Hub: the note, the first time only. It counts as seen the moment it opens, so an app closed with the note up does not bring
 * it back. A screen reader hears its words as it opens, after the line that says the app was added (queued behind it, not over it).
 */
export function notePreviewOnce(): void {
  if (useHubPreview.getState().seen) return;
  useHubPreview.setState({ seen: true, open: true });
  announce(`${PREVIEW_LINES.tag}. ${PREVIEW_LINES.body}`);
}
