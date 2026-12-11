// On the web and in the desktop app, a mouse drags words to select them (the bubble's text is selectable there: ./Messages.tsx `Words`, and
// your own bubble's). A mouse held down on a bubble is the start of that drag, so it opens no menu: the menu is the right click and the ⋯.
// A finger's hold (touchstart) still opens it, as on a phone.

/** Whether a hold on a bubble is a mouse about to select words, from the event the hold started with (`web`: this is the web build). */
export function holdIsSelection(web: boolean, startedBy: string | undefined): boolean {
  return web && startedBy === "mousedown";
}

/**
 * A finger held on a bubble opens the menu and starts no selection of the page's own: on a touch-screen laptop the words are selectable (a
 * mouse is the primary pointer), so the browser's word selection that a hold may begin is dropped as the menu opens.
 */
export function dropTouchSelection(web: boolean, startedBy: string | undefined, clear: () => void = clearSelection): void {
  if (web && startedBy === "touchstart") {
    clear();
  }
}

function clearSelection(): void {
  (globalThis as { getSelection?: () => { removeAllRanges(): void } | null }).getSelection?.()?.removeAllRanges();
}
