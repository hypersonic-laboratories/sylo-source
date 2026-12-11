/**
 * ⌘⇧A (Ctrl+Shift+A elsewhere) opens Computer use in Settings with this Mac's activity open. The keys are off with the rest of the shortcuts
 * (Look), and wait while a dialog or a menu holds them. Draws nothing; the layout mounts it only in the desktop window on a Mac with hands.
 */
import { type Href, router } from "expo-router";
import { useEffect } from "react";
import { Platform } from "react-native";

import { useLook } from "@/state/look";
import { isActivityChord } from "./activity-chord";

/** A menu or a dialog holds the keys while it is open. */
const MODAL = 'dialog[open], [aria-modal="true"]';
export const ACTIVITY_ROUTE = "/settings/computer?show=activity" as Href;

export function ActivityShortcut() {
  const shortcuts = useLook((s) => s.keyboardShortcuts);
  useEffect(() => {
    if (!shortcuts || Platform.OS !== "web") return;
    const onKey = (e: KeyboardEvent) => {
      if (!isActivityChord(e) || e.repeat || document.querySelector(MODAL)) return;
      e.preventDefault();
      router.push(ACTIVITY_ROUTE);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [shortcuts]);
  return null;
}
