/**
 * What a Settings page needs to know about where it's drawn (SettingsShell provides it):
 *
 *   const { wide, close } = useSettingsShell();
 *
 * - `wide`: the web's two-pane modal (a window at least 840 × 520). The page draws the pane's top
 *   (its title, Back for a pushed page, the X) and scrolls inside the pane.
 * - `web`: Settings sits in its own overlay on the web at every width (full-page when narrow).
 * - `close`: Settings goes away. On the web the overlay fades, then its route; on the phone the
 *   sheet is dismissed. `now` skips the fade (a dialog that already faded out on its own).
 * - `tab`: the tab whose page is showing (the sidebar's lit row).
 * - `leaveTo`: Settings goes and another place opens (Data controls → Mepedia's import): on the web
 *   the overlay fades first.
 * - `useOpenPlace()`: the one way a Settings page opens a place outside Settings (a person's Mepedia page, Coding on your Mac).
 */
import { type Href, router } from "expo-router";
import { createContext, use } from "react";
import { Platform, useWindowDimensions } from "react-native";

import { layout } from "@/design";

import type { SettingsTabId } from "./tabs";

/**
 * From this window size on the web, Settings is the two-pane modal; below it, the phone's pages. The
 * height: the card (the window less 64) must hold the title, ten tabs (closed up) and Log out: 496.
 */
export const WIDE_AT = { width: layout.breakpoints.expanded, height: 560 } as const;

export function useWideSettings(): boolean {
  const { width, height } = useWindowDimensions();
  return Platform.OS === "web" && width >= WIDE_AT.width && height >= WIDE_AT.height;
}

/** Close the Settings sheet on the phone (it's a modal over the app). */
export function closeSettings() {
  if (router.canDismiss()) router.dismiss();
  else router.replace("/chat" as Href);
}

/** A navigation state, as far as Settings reads it. */
export type NavState = { routes?: { name: string; params?: object; state?: unknown }[]; index?: number };

/**
 * The first route with this name anywhere in a navigation state (depth first). Expo Router wraps the
 * root Stack in a route of its own, so the root's routes aren't the app's.
 */
export function findRoute(state: unknown, name: string): { name: string; params?: object; state?: unknown } | undefined {
  const routes = (state as NavState | undefined)?.routes ?? [];
  for (const r of routes) if (r.name === name) return r;
  for (const r of routes) {
    const hit = findRoute(r.state, name);
    if (hit) return hit;
  }
  return undefined;
}

export type SettingsShell = {
  wide: boolean;
  web: boolean;
  close: (opts?: { now?: boolean }) => void;
  leaveTo: (href: Href) => void;
  tab: SettingsTabId;
};

/**
 * Open a place in the app once Settings has gone (the shell pops Settings' route first). Pushed with
 * its layout's anchor: a page inside a tab ("/mepedia/import") opens with the tab's own page under it,
 * so Back lands on Mepedia's map, not on whichever tab the app started on.
 */
export function leaveSettingsFor(href: Href, settingsPopped: boolean) {
  // opened straight from a link there's nothing under Settings to pop back to: the place replaces it
  if (settingsPopped) router.push(href, { withAnchor: true });
  else router.replace(href, { withAnchor: true });
}

export const SettingsShellContext = createContext<SettingsShell>({
  wide: false,
  web: false,
  close: () => closeSettings(),
  leaveTo: (href) => leaveSettingsFor(href, false),
  tab: "general",
});

export function useSettingsShell(): SettingsShell {
  return use(SettingsShellContext);
}

/**
 * Opens a place outside Settings from one of its pages. The web draws Settings in an overlay above the whole app, so a plain push opened the place
 * underneath it, dimmed, with the overlay unchanged on top: Settings goes first there (`leaveTo`). The phone's sheet is a screen of the app's own
 * stack, so the place opens over it and Back returns to the page.
 */
export function openPlace(shell: Pick<SettingsShell, "web" | "leaveTo">, href: Href): void {
  if (shell.web) shell.leaveTo(href);
  else router.push(href);
}

export function useOpenPlace(): (href: Href) => void {
  const shell = useSettingsShell();
  return (href) => openPlace(shell, href);
}
