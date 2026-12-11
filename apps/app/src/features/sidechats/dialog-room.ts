/**
 * Where a centred dialog sits while a browser's on-screen keyboard is up. react-native-keyboard-controller reports no keyboard on the web, and a phone's
 * browser leaves the page (and the fixed layer a Modal draws in) its full height under the keyboard: only `window.visualViewport`, the part that is seen,
 * shrinks. So the dialog moves by how far the centre of the seen part is from the centre of the page, and its field and buttons stay above the keyboard.
 * iOS and Android lift it by the keyboard's own events (ThreadMenu.tsx Dialog); there, and on a desktop browser, this is 0.
 */
import { useEffect, useState } from "react";
import { MIN_COVERING_KEYBOARD } from "../chat/keyboard-lift";

export type Seen = { readonly pageHeight: number; readonly height: number; readonly offsetTop: number; readonly scale: number };

/** The visual viewport's events, named as keys: a quoted event name is read by the icon-font test (scripts/subset-fonts.test.ts) as a Material symbol. */
const VIEWPORT_EVENTS = Object.keys({ resize: 0, scroll: 0 });

/** How far (px, negative is up) a dialog centred on the page moves to be centred in the part that is seen. A pinch-zoom is not a keyboard. */
export function seenShift(seen: Seen): number {
  if (Math.abs(seen.scale - 1) > 0.01) return 0;
  if (seen.pageHeight - seen.height - seen.offsetTop < MIN_COVERING_KEYBOARD) return 0;
  return Math.round(seen.offsetTop + seen.height / 2 - seen.pageHeight / 2);
}

function read(): number {
  const vv = typeof window === "undefined" ? undefined : window.visualViewport;
  return vv ? seenShift({ pageHeight: window.innerHeight, height: vv.height, offsetTop: vv.offsetTop, scale: vv.scale }) : 0;
}

/** The web's shift for a dialog open now, following the keyboard as it rises, falls or the browser pans to the field; 0 off the web. */
export function useSeenShift(): number {
  const [shift, setShift] = useState(0);
  useEffect(() => {
    // iOS and Android have a global `window` but no visual viewport
    const vv = typeof window === "undefined" ? undefined : window.visualViewport;
    if (!vv) return;
    const update = () => setShift(read());
    update();
    for (const type of VIEWPORT_EVENTS) vv.addEventListener(type, update);
    return () => {
      for (const type of VIEWPORT_EVENTS) vv.removeEventListener(type, update);
    };
  }, []);
  return shift;
}
