/**
 * Back, Forward and the sidebar's button at the start of a page's own header, on a wide window (the web and the desktop window, beside the rail): Code's
 * header has them in place of ≡ (apps/code/CodeHeader.tsx, drawn by ./PageSteps.web.tsx). The rail then draws no ☰ of its own while that app is in front,
 * so the sidebar has one button on screen, never two. Only the desktop app has them: a browser has its own Back and Forward, so the website's Code collapses the
 * sidebar from the rail's ☰ as Chat does.
 *
 *   (‹) (›) (▯)   Back and Forward through the window's history (the browser's own, which the router follows), and the sidebar put away or brought back (⌘\)
 */
import { DESKTOP } from "./desktop";
import type { AppId } from "./tab-table";

/** The apps whose header holds the sidebar's button beside the rail. */
const HOLDS: ReadonlySet<AppId> = new Set<AppId>(["remote"]);

/** Whether the page of the app in front holds the sidebar's button itself, so the rail leaves it out: the desktop app's Code, never a browser tab. */
export function pageHoldsSidebar(tab: AppId | null | undefined, desktop: boolean = DESKTOP): boolean {
  return desktop && tab !== null && tab !== undefined && HOLDS.has(tab);
}

/** The cluster's places: a button each, the air between them, and the width it takes in a header's start (for the slot at the end to match, so a pill stays centred). */
export const STEP = { size: 32, gap: 2 } as const;
export const STEPS_WIDTH = 3 * STEP.size + 2 * STEP.gap;
