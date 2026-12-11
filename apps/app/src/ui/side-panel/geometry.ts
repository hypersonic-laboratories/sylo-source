/**
 * The right side panel's numbers, as arithmetic (never measured), apart from the component so the tests pin them without the app.
 *
 * One panel on the wide web holds whatever opens beside a page: the live browser, a file to read, a task, an idea. It opens at 480, the person
 * drags its edge from 360 out to three quarters of the window, and the page beside it never goes under 420, so what is read
 * there stays a column. The width is the person's and stays on this device; a window that cannot hold it clamps it for as long as it is that small.
 */

export const SIDE_PANEL = {
  /** The window width (pt) from which a panel docks beside the page; narrower, a detail is the sheet it always was. */
  wide: 900,
  /** The width it opens at: the live browser's panel and the reader's both started here. */
  initial: 480,
  min: 360,
  /** No window is wider than this: it only bounds a width read back from storage. What a window allows is `panelMax`. */
  max: 4000,
  /** Its widest, as a share of the window. */
  maxShare: 0.75,
  /** The page beside it keeps at least this. */
  mainMin: 420,
  /** What an arrow key on its edge moves it by, and with Shift. */
  step: 16,
  bigStep: 64,
} as const;

/** Whether a window `windowW` wide, whose page (less the sidebar) is `pageW`, has the room for a panel beside the page. */
export function panelFits(windowW: number, pageW: number = windowW): boolean {
  return windowW >= SIDE_PANEL.wide && pageW - SIDE_PANEL.min >= SIDE_PANEL.mainMin;
}

/** The widest the panel goes here: 75% of the window, and what leaves the page its 420. Never under the minimum. */
export function panelMax(windowW: number, pageW: number = windowW): number {
  return Math.max(SIDE_PANEL.min, Math.floor(Math.min(SIDE_PANEL.max, windowW * SIDE_PANEL.maxShare, pageW - SIDE_PANEL.mainMin)));
}

/** A width held between the minimum and what this window allows. */
export function clampPanelWidth(width: number, windowW: number, pageW: number = windowW): number {
  return Math.round(Math.max(SIDE_PANEL.min, Math.min(panelMax(windowW, pageW), width)));
}

/** The panel's width now: the one the person chose (null until they have), else 480, held to this window. */
export function panelWidth(windowW: number, chosen: number | null, pageW: number = windowW): number {
  return clampPanelWidth(chosen ?? SIDE_PANEL.initial, windowW, pageW);
}

/** A width read back from storage: a number between the extremes, else nothing (a stale or hand-edited value never sizes the panel). */
export function parseChosenWidth(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= SIDE_PANEL.min && n <= SIDE_PANEL.max ? Math.round(n) : null;
}

/**
 * Where the edge goes for a key: the arrows step it (the panel is on the right, so Left widens it), Shift steps four times as far, Home is the
 * narrowest and End the widest. Null for any other key.
 */
export function widthForKey(key: string, shift: boolean, current: number, windowW: number, pageW: number = windowW): number | null {
  const step = shift ? SIDE_PANEL.bigStep : SIDE_PANEL.step;
  const next =
    key === "ArrowLeft" || key === "ArrowUp"
      ? current + step
      : key === "ArrowRight" || key === "ArrowDown"
        ? current - step
        : key === "Home"
          ? SIDE_PANEL.min
          : key === "End"
            ? panelMax(windowW, pageW)
            : null;
  return next === null ? null : clampPanelWidth(next, windowW, pageW);
}

/** The width a drag gives the panel: its width when it was grabbed, plus how far the pointer moved left of where it was. */
export function widthForDrag(startWidth: number, startX: number, x: number, windowW: number, pageW: number = windowW): number {
  return clampPanelWidth(startWidth + (startX - x), windowW, pageW);
}

/**
 * Where a detail opens. `panel` is whether the sheet is one that docks (a detail, a file) and not a short question or a form; `web` is the
 * wide-web build. `docking` is false inside a page that is itself on the right edge (Your Sylo's): there it is the card. A phone's width (under 600) is the bottom sheet, the middle is the card, and from `wide` a docking detail is the panel.
 */
export type DetailPlace = "panel" | "card" | "sheet";
export function detailPlace(o: { web: boolean; docks: boolean; docking?: boolean; windowW: number; pageW?: number; sheetBelow: number }): DetailPlace {
  if (o.windowW < o.sheetBelow) return "sheet";
  return o.web && o.docks && o.docking !== false && panelFits(o.windowW, o.pageW ?? o.windowW) ? "panel" : "card";
}
