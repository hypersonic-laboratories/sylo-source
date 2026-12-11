// How big a page Sylo works in is, and where its window sits. One page size for every task tab, for the life of the task: 1280x800 CSS pixels at a scale of 1, which is
// the cloud browser's own page (1920x1200 at 1.5), so Sylo sees the same page in both places. `Emulation.setDeviceMetricsOverride` gives a tab a viewport of its own,
// whatever its window is; `PAGE_METRICS` is the one set of parameters it is ever written with (debugger-cdp.ts), at every attach and every re-attach, and nothing
// else writes or clears it. There is no `scale`: a window smaller than the page shows the page's top-left corner at 1:1.
//
// The WINDOW is made to fit the page where the display allows (`placeAside`), on the display the person uses least, so a full-size window never lands on their work.

/** The part of a screen the browser may use, in CSS pixels, as `chrome.system.display` says it. */
export interface WorkArea {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface DisplayInfo {
  readonly workArea?: WorkArea;
}

/** The size of every page of Sylo's, in CSS pixels. */
export const PAGE = { width: 1280, height: 800 } as const;

/** What a task tab's size override is written with, whole and identical each time (`Emulation.setDeviceMetricsOverride`). */
export const PAGE_METRICS = Object.freeze({
  width: PAGE.width,
  height: PAGE.height,
  deviceScaleFactor: 1,
  mobile: false,
  screenWidth: PAGE.width,
  screenHeight: PAGE.height,
});

/**
 * The height Chrome's debugging bar takes off a page (it comes up at a moment `tabs.get` does not show), and what the tab strip and toolbar take: Sylo's window is this
 * much taller than the page, so the page fits in its content area with the bar up.
 */
export const BAR_RESERVE = 40;
export const FRAME_HEIGHT = 85;

/** How far from the corner of the display Sylo's window sits. */
export const WINDOW_MARGIN = 16;

const area = (box: { readonly width: number; readonly height: number }): number => Math.max(0, box.width) * Math.max(0, box.height);

const usable = (display: DisplayInfo): WorkArea | undefined => {
  const box = display.workArea;
  return box !== undefined && [box.left, box.top, box.width, box.height].every(Number.isFinite) && area(box) > 0 ? box : undefined;
};

const overlap = (a: WorkArea, b: WorkArea): number => {
  const width = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
  const height = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
  return width > 0 && height > 0 ? width * height : 0;
};

/**
 * Where Sylo's window goes: the bottom-right corner of the display the person's window overlaps least (another monitor if they have one, else their own
 * screen's corner), as large as the page needs (its content area is the page, with the bar up) and no larger than the display. No bounds at all when the
 * browser says nothing about its displays, which leaves the choice to Chrome as before.
 */
export function placeAside(
  displays: readonly DisplayInfo[] | undefined,
  focused: Partial<WorkArea> | undefined,
): { left: number; top: number; width: number; height: number } | undefined {
  const boxes = (displays ?? []).map(usable).filter((box): box is WorkArea => box !== undefined);
  const his =
    focused !== undefined && [focused.left, focused.top, focused.width, focused.height].every((each) => Number.isFinite(each))
      ? (focused as WorkArea)
      : undefined;
  const target = [...boxes].sort((a, b) => (his === undefined ? 0 : overlap(a, his) - overlap(b, his)) || area(b) - area(a))[0];
  if (target === undefined) {
    return undefined;
  }
  const width = Math.min(PAGE.width, target.width);
  const height = Math.min(PAGE.height + FRAME_HEIGHT + BAR_RESERVE, target.height);
  // Never off the screen's own top-left, for a screen no larger than the window.
  const left = Math.max(target.left, target.left + target.width - width - WINDOW_MARGIN);
  const top = Math.max(target.top, target.top + target.height - height - WINDOW_MARGIN);
  return { left: Math.round(left), top: Math.round(top), width, height };
}
