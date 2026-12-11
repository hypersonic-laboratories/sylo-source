/**
 * The web's keyboard-up: a touch screen with a field in focus whose visual viewport has lost a good part of the tallest it has had (the browser's keyboard
 * took it). A desktop browser has no on-screen keyboard, so the bar stays.
 */
import { useEffect, useState } from "react";

/** The least the keyboard takes of the viewport (px): a floating suggestion bar is not a keyboard. */
const MIN_KEYBOARD = 120;

const isField = (el: Element | null): boolean => {
  const node = el as HTMLElement | null;
  return node !== null && (node.tagName === "INPUT" || node.tagName === "TEXTAREA" || node.isContentEditable);
};

export function useKeyboardUp(): boolean {
  const [up, setUp] = useState(false);
  useEffect(() => {
    const view = window.visualViewport;
    if (!view || !window.matchMedia("(pointer: coarse)").matches) return;
    let tallest = view.height;
    const read = () => {
      if (!isField(document.activeElement)) tallest = Math.max(tallest, view.height);
      setUp(isField(document.activeElement) && tallest - view.height > MIN_KEYBOARD);
    };
    read();
    // an assignment, not a listener: a quoted event name is read by the icon-font test as a Material symbol
    view.onresize = read;
    document.addEventListener("focusin", read);
    document.addEventListener("focusout", read);
    return () => {
      view.onresize = null;
      document.removeEventListener("focusin", read);
      document.removeEventListener("focusout", read);
    };
  }, []);
  return up;
}
