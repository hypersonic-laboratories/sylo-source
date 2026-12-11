/**
 * The Browser panel's state (the desktop app: ./BrowserPanel.web.tsx draws it, core/desktop/browser.ts puts the pages in it): whether it is open, its tabs in order, the
 * one on show, and what each page last said of itself. A tab the person has typed nothing into yet is a new tab of the panel's own (`page` undefined): no web view is
 * made until there is an address to load.
 */
import { create } from "zustand";

import { closeTab as closeNative, hideTabs } from "@/core/desktop/browser";
import type { BrowserPage } from "@/core/desktop/browser-shared";

export interface BrowserTab {
  /** The panel's own key for the tab. */
  readonly key: string;
  /** The window's web view for it, once an address was loaded. */
  readonly native?: number;
  readonly page?: Omit<BrowserPage, "tab">;
}

export type Viewport = "responsive" | "tablet" | "mobile";

/** The page's width in each viewport (CSS pixels); Responsive is the frame's own. */
export const VIEWPORT_WIDTH: Readonly<Record<Exclude<Viewport, "responsive">, number>> = { tablet: 820, mobile: 390 };

/** The zoom steps Zoom in and Zoom out move through, as browsers have them. */
export const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3] as const;

interface BrowserState {
  readonly open: boolean;
  readonly tabs: readonly BrowserTab[];
  readonly active: string | undefined;
  readonly full: boolean;
  /** How wide the page is drawn in the frame: the frame's own width, or a tablet's or a phone's, centred. */
  readonly viewport: Viewport;
  /** Each tab's zoom, by its web view's number: 1 when not set. */
  readonly zoom: Readonly<Record<number, number>>;
}

let seq = 0;
const newKey = (): string => {
  seq += 1;
  return `tab-${seq}`;
};

export const useBrowserPanel = create<BrowserState>(() => ({ open: false, tabs: [], active: undefined, full: false, viewport: "responsive", zoom: {} }));

/** Opens the panel; with no tab yet it starts on a new one. */
export function openBrowser(): void {
  const { tabs } = useBrowserPanel.getState();
  if (tabs.length === 0) {
    const key = newKey();
    useBrowserPanel.setState({ open: true, tabs: [{ key }], active: key });
    return;
  }
  useBrowserPanel.setState({ open: true });
}

export function toggleBrowser(): void {
  if (useBrowserPanel.getState().open) closeBrowser();
  else openBrowser();
}

/** Puts the panel away: every page is hidden and kept, as it was, for when it opens again. */
export function closeBrowser(): void {
  void hideTabs();
  useBrowserPanel.setState({ open: false, full: false });
}

export function newTab(): void {
  const key = newKey();
  useBrowserPanel.setState((s) => ({ tabs: [...s.tabs, { key }], active: key }));
}

export function selectTab(key: string): void {
  useBrowserPanel.setState({ active: key });
}

/** The new tab `key` now has the window's web view `native`, at `url`. */
export function tabOpened(key: string, native: number, url: string): void {
  useBrowserPanel.setState((s) => ({ tabs: s.tabs.map((t) => (t.key === key ? { key, native, page: { url, title: "", loading: true } } : t)) }));
}

/** Closes a tab (and its web view); the one beside it is shown, and the panel closes with its last tab. */
export function closeBrowserTab(key: string): void {
  const { tabs, active } = useBrowserPanel.getState();
  const at = tabs.findIndex((t) => t.key === key);
  if (at < 0) return;
  const gone = tabs[at];
  if (gone?.native !== undefined) void closeNative(gone.native);
  const rest = tabs.filter((t) => t.key !== key);
  if (rest.length === 0) {
    useBrowserPanel.setState({ tabs: [], active: undefined });
    closeBrowser();
    return;
  }
  useBrowserPanel.setState({ tabs: rest, active: active === key ? rest[Math.min(at, rest.length - 1)]?.key : active });
}

/** What the window says each page is now: its address, title and whether it loads. */
export function pagesRead(pages: readonly BrowserPage[]): void {
  const byTab = new Map(pages.map((p) => [p.tab, p]));
  useBrowserPanel.setState((s) => {
    let changed = false;
    const tabs = s.tabs.map((t) => {
      const now = t.native === undefined ? undefined : byTab.get(t.native);
      const icon = now?.icon ?? t.page?.icon;
      if (now === undefined || (t.page?.url === now.url && t.page?.title === now.title && t.page?.loading === now.loading && t.page?.icon === icon)) return t;
      changed = true;
      return { ...t, page: { url: now.url, title: now.title, loading: now.loading, ...(icon ? { icon } : null) } };
    });
    return changed ? { tabs } : s;
  });
}

export function setViewport(viewport: Viewport): void {
  useBrowserPanel.setState({ viewport });
}

/** The zoom one step in (+1) or out (-1) from `now`, or the page's own size (0). */
export function zoomStep(now: number, step: -1 | 0 | 1): number {
  if (step === 0) return 1;
  if (step > 0) return ZOOM_STEPS.find((z) => z > now + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1] ?? now;
  return [...ZOOM_STEPS].reverse().find((z) => z < now - 0.001) ?? ZOOM_STEPS[0] ?? now;
}

export function zoomSet(native: number, scale: number): void {
  useBrowserPanel.setState((s) => ({ zoom: { ...s.zoom, [native]: scale } }));
}

/** The frame the page is drawn in: the frame itself (Responsive), or a tablet's or a phone's width centred in it when the frame is wider. */
export function pageFrame<F extends { x: number; w: number }>(frame: F, viewport: Viewport): F {
  if (viewport === "responsive") return frame;
  const w = Math.min(frame.w, VIEWPORT_WIDTH[viewport]);
  return { ...frame, x: frame.x + Math.round((frame.w - w) / 2), w };
}

export function toggleBrowserFull(): void {
  useBrowserPanel.setState((s) => ({ full: !s.full }));
}

/** A tab's name in its tab: the page's title, else its host, else New tab's words (the caller's). */
export function tabName(tab: BrowserTab, untitled: string): string {
  if (tab.page?.title) return tab.page.title;
  if (tab.page?.url) {
    try {
      return new URL(tab.page.url).host;
    } catch {
      return tab.page.url;
    }
  }
  return untitled;
}
