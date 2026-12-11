/**
 * The desktop window's title row on a Mac (./title-row.web.ts says when): the window's own title bar is an overlay (apps/desktop tauri.conf.json), so the traffic lights
 * stand in the page's first 52 points, and the page draws that row itself: the lights over the rail, Back, Forward and the sidebar's button right after them, and the
 * rest of the row the page's own (Code's toolbar) or an empty strip the window is dragged by. A phone, a browser tab, and the desktop window on Windows and Linux (their
 * own title bar) have none.
 */
export const TITLE_ROW_H = 52;

export function useTitleRow(): boolean {
  return false;
}

export function titleRowOn(): boolean {
  return false;
}

export const STEPS_AFTER_LIGHTS = 76 + 4;
export const STEPS_FULL_SCREEN = 16;

export function useFullScreen(): boolean {
  return false;
}

export function useMacLights(): boolean {
  return false;
}

export function useStepsLeft(): number {
  return STEPS_AFTER_LIGHTS;
}
