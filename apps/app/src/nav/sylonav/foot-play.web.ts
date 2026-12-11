/** The rail foot's hover motions (its menu, the week's Sparks): when each plays, and for how long. Their CSS is in Rail.web.tsx. */

/** How long the foot's hover motions run (ms): the menu's lines, the week's Sparks round their ring (Rail.web.tsx's CSS). */
export const MENU_PLAY = 1500;
export const SPARKS_PLAY = 1400;

const playing = new WeakSet<Element>();

/**
 * Plays a foot button's hover motion once (`data-play`, which its CSS animates): on a mouse's arrival, to its end even if the pointer leaves,
 * again on the next arrival once it's done. Never under Reduce Motion, nor while the rail ignores hover after the sidebar moved.
 */
export function playFoot(el: Element, ms: number, reduced: boolean, pointer: string) {
  if (reduced || pointer !== "mouse" || playing.has(el) || el.closest("[data-quiet]")) return;
  playing.add(el);
  el.setAttribute("data-play", "");
  setTimeout(() => {
    el.removeAttribute("data-play");
    playing.delete(el);
  }, ms + 60);
}
