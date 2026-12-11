/**
 * The size the backdrop and the fades are drawn for, on the web: the page's own (the layout viewport), never what a phone's keyboard leaves of it.
 * react-native-web's window size is the visual viewport, which a phone browser's keyboard shortens, and the picture was placed again for the short,
 * wide window that left (it zoomed and moved as the message box was tapped, and back as the keyboard went), the sky's horizon and city rose, and a
 * band of flat colour showed under it. One reading for every user of it, so the backdrop and each fade's copy of it stay on the same numbers.
 */
import { useSyncExternalStore } from "react";
import { Dimensions } from "react-native";

export type Size = { width: number; height: number };

/** A touch screen with a field in focus: what shortens the visible page then is a keyboard, not the window (as nav/keyboard-up.web.ts reads it). */
export function sizeAfter(was: Size | null, now: Size, typing: boolean): Size {
  if (was === null) return now;
  // the same width, shorter, while typing: the page itself did not change; it turns or truly resizes otherwise
  if (typing && now.width === was.width && now.height < was.height) return was;
  return was.width === now.width && was.height === now.height ? was : now;
}

const isField = (el: Element | null): boolean => {
  const node = el as HTMLElement | null;
  return node !== null && (node.tagName === "INPUT" || node.tagName === "TEXTAREA" || node.isContentEditable);
};

let size: Size | null = null;
const listeners = new Set<() => void>();
/** When a field was last left: a keyboard that shrank the page (Firefox and WebViews on Android) is still going for a moment after. */
let leftAt = 0;
/** How long after a field is left a shorter page of the same width is still the keyboard's. */
const KEYBOARD_GOING_MS = 400;

function measure(): Size {
  const root = document.documentElement;
  // the layout viewport: what the page is laid out in, which the keyboard does not shorten (the inner size where a browser reports none)
  return { width: root.clientWidth || window.innerWidth, height: root.clientHeight || window.innerHeight };
}

function read() {
  const coarse = typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
  const typing = isField(document.activeElement) || Date.now() - leftAt < KEYBOARD_GOING_MS;
  const next = sizeAfter(size, measure(), coarse && typing);
  if (next === size) return;
  size = next;
  for (const l of [...listeners]) l();
}

let stop: (() => void) | null = null;

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    // react-native-web's window size moves with the window and with the visual viewport both: each is a moment to read the page's own size again
    const sub = Dimensions.addEventListener("change", read);
    const left = () => {
      leftAt = Date.now();
      read();
    };
    document.addEventListener("focusout", left);
    stop = () => {
      sub.remove();
      document.removeEventListener("focusout", left);
    };
  }
  listeners.add(listener);
  // the window may have changed while nothing listened (no backdrop then): read it as the first reader comes
  if (listeners.size === 1) read();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stop?.();
      stop = null;
      // unheard from here on: the next reader measures afresh
      size = null;
    }
  };
}

const SERVER: Size = { width: 0, height: 0 };

function current(): Size {
  if (typeof document === "undefined") return SERVER;
  if (size === null) size = measure();
  return size;
}

export function useBackdropSize(): Size {
  return useSyncExternalStore(subscribe, current, () => SERVER);
}
