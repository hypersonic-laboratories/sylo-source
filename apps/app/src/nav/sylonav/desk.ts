/**
 * The wide window's shell (the web and the desktop window alike): a rail down the left edge with the avatar, the apps and ☰ (nav/sylonav/Rail.web.tsx),
 * and beside it the sidebar, the phone's sidebar body, in place of the bar and the chats panel (features/sidechats/SideDrawer.web.tsx). Arithmetic, as
 * layout.ts: never measured.
 */
export const desk = {
  /** The rail's width, the line at its edge included: always there while the window is wide. */
  rail: 76,
  /**
   * The face's diameter at the top of the rail, at most: Sylo RS's rail keeps the same 14 of air either side of it, which a 56 face (4 each side in a 64 rail) did not.
   * A smaller Avatar size in Settings keeps its own.
   */
  face: 48,
  /** Its usual width, the line at its edge included: the person drags its edge to make it narrower or wider (`deskWidth`). */
  width: 280,
  /** From this window width the rail and the sidebar sit beside the page, which keeps at least 400 (a phone's column); narrower, the window is a phone's. */
  breakpoint: 76 + 280 + 400,
  /** Putting it away and bringing it back: a slide, or a fade under Reduce Motion. */
  ms: 200,
} as const;

/**
 * Whether the sidebar lists the apps. Beside the page the rail holds them, all of them, in the bar's order: the sidebar is then for conversations (and the
 * app's own content), and listing the apps a second time next to the rail's would be one list drawn twice. Only a phone's sidebar, which has no rail, lists them.
 */
export function sidebarListsApps(besideRail: boolean): boolean {
  return !besideRail;
}

/** How narrow and how wide the person may drag the sidebar, and the page it always leaves beside it (a phone's column). */
export const DESK_MIN = 240;
export const DESK_MAX = 440;
const PAGE_MIN = 400;

// the width the person chose, kept here so the page's geometry (pure, read in render) takes it without a hook; its store sets it
// (features/sidechats/deskSidebar.ts) before it tells its readers, and every reader of the geometry follows that store
let chosen: number = desk.width;

/** The person's chosen width, as its store has it now (features/sidechats/deskSidebar.ts `setDeskWidth`). */
export function chooseDeskWidth(width: number): void {
  chosen = width;
}

/** The sidebar's width in a window `windowW` wide: the chosen one, kept within its bounds and short of the page's own room. */
export function deskWidth(windowW: number, width: number = chosen): number {
  const most = Math.max(DESK_MIN, Math.min(DESK_MAX, windowW - desk.rail - PAGE_MIN));
  return Math.round(Math.min(Math.max(width, DESK_MIN), most));
}

/**
 * Where the page starts beside the rail and the sidebar: past the rail, and past the sidebar while it's open; null where there's no rail (a phone's window).
 * `width` is the person's chosen width: a render passes it (useDeskWidth), so a memoised geometry is drawn again as it changes; a press may leave it out.
 */
export function deskStart(windowW: number, open: boolean, width: number = chosen): number | null {
  if (windowW < desk.breakpoint) return null;
  return desk.rail + (open ? deskWidth(windowW, width) : 0);
}

/**
 * Whether bringing the sidebar back would push Your Sylo's panel off its place beside the page: the window keeps the panel (`width`, beside
 * a page of at least `minMain`) beside the page with the sidebar away, and not with it open.
 */
export function crowdsPanel(windowW: number, panel: { width: number; minMain: number }): boolean {
  if (deskStart(windowW, true) === null) return false;
  const spare = windowW - panel.width - panel.minMain;
  return spare >= 0 && spare < deskWidth(windowW);
}

/**
 * ⌘\ or Ctrl+\: the character, or the key where a US keyboard has it (many layouts type \ only with Alt or Shift). Alone, never with Alt or
 * Shift: AltGr is Ctrl+Alt on Windows, and with it these keys type a character.
 */
export function isSidebarChord(e: { key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }): boolean {
  return (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key === "\\" || e.code === "Backslash");
}
