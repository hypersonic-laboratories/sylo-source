// The phone web's sideways swipe for the chats panel (SideDrawer.web.tsx): right opens it, left puts it away. A browser hands a sideways move
// that starts in a scrolling list to its own pan (pointercancel), so the gesture handler never sees it; touch events keep coming, so this
// reads them instead. Only a touch screen: with a mouse, dragging still selects words.
import { type RefObject, useEffect } from "react";
import { Platform } from "react-native";

import { SIDEBAR_PAN } from "./swipe-arbitration";

/** The same thresholds as the native swipe: 24 pt sideways before 12 pt up or down. */
export const GO_AFTER = SIDEBAR_PAN.activateX;
export const GIVE_UP_Y = SIDEBAR_PAN.failY;

/** Pure: what a move from the touch's start means so far, for a swipe toward `way` (1 right, -1 left). Tested. */
export function swipeIntent(dx: number, dy: number, way: 1 | -1 = 1): "go" | "pending" | "abandon" {
  const along = dx * way;
  if (Math.abs(dy) > GIVE_UP_Y || along < -GIVE_UP_Y) return "abandon";
  if (along >= GO_AFTER) return "go";
  return "pending";
}

/** A touch that starts in something scrolled sideways (a code block, a table, the staged files) belongs to it. */
function inSidewaysScroller(target: EventTarget | null, stop: Element): boolean {
  let el = target instanceof Element ? target : null;
  while (el && el !== stop) {
    if (el.scrollWidth > el.clientWidth + 1) {
      const ox = getComputedStyle(el).overflowX;
      if ((ox === "auto" || ox === "scroll") && el.scrollLeft > 0) return true;
    }
    el = el.parentElement;
  }
  return false;
}

/** Calls `onSwipe` when a single touch inside `ref`'s element (the document, when null) swipes toward `way`. */
export function useWebSwipe(ref: RefObject<unknown> | null, way: 1 | -1, enabled: boolean, onSwipe: () => void) {
  useEffect(() => {
    if (Platform.OS !== "web" || !enabled) return;
    const el = (ref ? (ref.current as HTMLElement | null) : document.documentElement) ?? null;
    if (!el?.addEventListener) return;
    let start: { x: number; y: number } | null = null;
    const down = (e: TouchEvent) => {
      const t = e.touches[0];
      start = e.touches.length === 1 && t && !inSidewaysScroller(e.target, el) ? { x: t.clientX, y: t.clientY } : null;
    };
    const move = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!start || !t) return;
      const intent = swipeIntent(t.clientX - start.x, t.clientY - start.y, way);
      if (intent === "pending") return;
      start = null;
      if (intent === "go") onSwipe();
    };
    const end = () => {
      start = null;
    };
    el.addEventListener("touchstart", down, { passive: true });
    el.addEventListener("touchmove", move, { passive: true });
    el.addEventListener("touchend", end, { passive: true });
    el.addEventListener("touchcancel", end, { passive: true });
    return () => {
      el.removeEventListener("touchstart", down);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", end);
      el.removeEventListener("touchcancel", end);
    };
  }, [ref, way, enabled, onSwipe]);
}

/** A touch screen (a mouse keeps its clicks and drags). */
export const touchScreen = () => typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches;
