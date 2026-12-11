/**
 * The web's keyboard shortcuts, in one place: the sidebar runs them, the ≡
 * menu shows theirs beside its rows, and the Keyboard shortcuts dialog lists every one. ⌘ on a Mac
 * (and iPad), Ctrl elsewhere. Look's `keyboardShortcuts` turns them all off (WCAG 2.1.4); Esc is no
 * shortcut (it always closes the last thing that opened), so it stays.
 *
 *   chord(',')        // "⌘," on a Mac, "Ctrl+," elsewhere
 *   keysOf('1')       // ['⌘', '1'] (one chip each, in the dialog)
 */
import { t } from "@lingui/core/macro";
import { Platform } from "react-native";

import type { AppId } from "./tabs";
import { useTabs } from "./use-tabs";

/** The shortcuts that aren't tabs: what each does, and its key with ⌘/Ctrl. */
export const SHORTCUTS = {
  /** Search: the app on show opens its own search (nav/app-keys.ts); Chat's is the app's one, over every chat. */
  search: {
    key: "k",
    get label() {
      return t`Search`;
    },
  },
  shortcuts: {
    key: "/",
    get label() {
      return t`Keyboard shortcuts`;
    },
  },
  settings: {
    key: ",",
    get label() {
      return t`Settings`;
    },
  },
  /** The desktop window's sidebar: put away, or back (features/sidechats/SideDrawer.web.tsx). */
  sidebar: {
    key: "\\",
    get label() {
      return t`Show or hide the sidebar`;
    },
  },
} as const;

export type ShortcutId = keyof typeof SHORTCUTS;

/** The tabs, ⌘1 onward in the bar's order as the person has it (tab-table.ts gives each its digit: with Chat and Things alone, ⌘1 and ⌘2). */
export function useTabShortcuts(): readonly { tab: AppId; key: string; label: string }[] {
  return useTabs()
    .filter((t) => t.shortcut !== "")
    .map((t) => ({ tab: t.id, key: t.shortcut, label: t.label }));
}

/** A Mac (or an iPad with a keyboard): ⌘. Read once; a page never changes platform. */
const APPLE =
  Platform.OS === "web" &&
  typeof navigator !== "undefined" &&
  // "macOS" (userAgentData) or "MacIntel" (platform): either way, a Mac
  /mac|iphone|ipad|ipod/i.test((navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform ?? "");

export const MOD = APPLE ? "⌘" : "Ctrl";

/** The keys of a shortcut, one per chip (a letter as its key cap: K). */
export function keysOf(key: string): string[] {
  return [MOD, key.length === 1 ? key.toUpperCase() : key];
}

/** A shortcut as one short string (a menu row's hint): "⌘," or "Ctrl+,"; a letter as its key cap ("⌘K"). */
export function chord(key: string): string {
  const cap = key.length === 1 ? key.toUpperCase() : key;
  return APPLE ? `${MOD}${cap}` : `${MOD}+${cap}`;
}

/** The same with Shift held too: "⇧⌘D" on a Mac, as its menus write it, and "Ctrl+Shift+D" elsewhere. */
export function shiftChord(key: string): string {
  const cap = key.length === 1 ? key.toUpperCase() : key;
  return APPLE ? `⇧${MOD}${cap}` : `${MOD}+Shift+${cap}`;
}

/** `aria-keyshortcuts` for a ⌘/Ctrl shortcut (both, so it's true on every keyboard). */
export function ariaKeys(key: string): string {
  return `Meta+${key} Control+${key}`;
}

/** The ⌘/Ctrl key alone was held with `key` (no Alt, no Shift): never text, so it works while typing. */
export function isChord(e: KeyboardEvent): boolean {
  return (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey;
}
