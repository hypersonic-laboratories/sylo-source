/** What taking a Hub app away says and does, apart from the sheet that asks: the words, and the save-then-remove order. */
import { t } from "@lingui/core/macro";
import { create } from "zustand";

import type { FolderAnswer } from "@/core/files/files";

import { sizeOf } from "../library/words";
import { HUB_LINES } from "./words";

/** The words of the sheet and its toasts, in one place so the copy is read as a whole. */
export const REMOVE_LINES = {
  title: (app: string) => t`Remove ${app}?`,
  body: (app: string, bytes: number | undefined) => {
    if (bytes === undefined || bytes <= 0) return t`Removes ${app}.`;
    const size = sizeOf(bytes);
    return t`Removes ${app} and the ${size} it keeps.`;
  },
  get save() {
    return t`Save its files to Drive`;
  },
  get remove() {
    return t`Remove`;
  },
  get cancel() {
    return t`Cancel`;
  },
  saved: (app: string) => t`Removed ${app}. Its files are in your Drive.`,
  get saveFailed() {
    return t`Couldn't save its files. Nothing was removed.`;
  },
} as const;

/** What the sheet is asked for: the app and its name. */
export type Removal = { readonly app: string; readonly title: string };

/** The app being removed, if the sheet is open. One sheet at a time; the Hub's frame draws it. */
export const useRemoval = create<{ removal: Removal | undefined; open: (removal: Removal) => void; close: () => void }>((set) => ({
  removal: undefined,
  open: (removal) => set({ removal }),
  close: () => set({ removal: undefined }),
}));

/** What taking an app away needs: the save, the removal from the person's apps, and the one line said after. */
export type RemoveDeps = {
  keep: () => Promise<FolderAnswer>;
  remove: () => boolean;
  say: (line: string, assertive?: boolean) => void;
  /** Called once the app is removed (the haptic). */
  done?: () => void;
};

/**
 * Removes an app, first saving its files when asked. A save that is refused, not understood or unanswered removes nothing and says so; only a saved folder is
 * followed by the removal. Resolves whether the app was removed.
 */
export async function removeApp(deps: RemoveDeps, title: string, save: boolean): Promise<boolean> {
  if (save) {
    const kept = await deps.keep();
    if (kept !== "done") {
      deps.say(REMOVE_LINES.saveFailed, true);
      return false;
    }
  }
  if (!deps.remove()) {
    deps.say(HUB_LINES.failed, true);
    return false;
  }
  deps.done?.();
  deps.say(save ? REMOVE_LINES.saved(title) : HUB_LINES.removedNow(title));
  return true;
}
