/**
 * The keyboard's part of the call screen's room, on the web. react-native-keyboard-controller reports no keyboard there, so the screen reads the
 * browser's own: `window.visualViewport` is the part of the page that is seen, and it is what a phone's on-screen keyboard shortens. The column is
 * pinned to it (its height and its offset), so the browser's scroll-into-view of a focused box cannot push the header out of the window, and the
 * dock keeps a small gap above the keyboard (stage.ts bottomPad). A desktop browser has no on-screen keyboard and gets a lift of 0.
 *
 * Dev only: `/call?kb=<px>` makes this report a keyboard of that height (the screen draws a neutral block there), so the headless render check
 * (scripts/call-layout) exercises the real room path with a keyboard. It is read in a dev build only.
 */
import { useEffect, useState } from "react";
import { MIN_COVERING_KEYBOARD } from "../chat/keyboard-lift";
import type { KeyboardRoom } from "./keyboard-room";
import { bottomPad } from "./stage";

export type { KeyboardRoom } from "./keyboard-room";

type Seen = { readonly keyboard: number; readonly height: number; readonly top: number };
const NONE: Seen = { keyboard: 0, height: 0, top: 0 };
/** The visual viewport's events, named as keys: a quoted event name is read by the icon-font test (scripts/subset-fonts.test.ts) as a Material symbol. */
const VIEWPORT_EVENTS = Object.keys({ resize: 0, scroll: 0 });

/** What the visual viewport says of the keyboard: how much of the window it covers, and where the part that is seen starts. A pinch-zoom is not a keyboard. */
function read(): Seen {
  const vv = typeof window === "undefined" ? undefined : window.visualViewport;
  if (!vv || Math.abs(vv.scale - 1) > 0.01) return NONE;
  const keyboard = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
  return keyboard >= MIN_COVERING_KEYBOARD ? { keyboard, height: Math.round(vv.height), top: Math.round(vv.offsetTop) } : NONE;
}

export function useKeyboardRoom(insets: { readonly bottom: number }, simulated = 0): KeyboardRoom {
  const [seen, setSeen] = useState<Seen>(() => read());
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () =>
      setSeen((was) => {
        const now = read();
        return was.keyboard === now.keyboard && was.height === now.height && was.top === now.top ? was : now;
      });
    update();
    for (const type of VIEWPORT_EVENTS) vv.addEventListener(type, update);
    return () => {
      for (const type of VIEWPORT_EVENTS) vv.removeEventListener(type, update);
    };
  }, []);
  const dev = __DEV__ && simulated > 0 ? Math.round(simulated) : 0;
  const keyboard = dev || seen.keyboard;
  // pinned to the part of the page that is seen while a keyboard covers the rest: its height already leaves the keyboard out
  const column = dev
    ? { paddingBottom: dev }
    : seen.keyboard > 0
      ? ({ position: "absolute", top: 0, left: 0, right: 0, height: seen.height, transform: [{ translateY: seen.top }] } as const)
      : {};
  // the column already ends above the keyboard, so the dock's pad is bottomPad less the keyboard it counts
  return { column, dock: { paddingBottom: bottomPad({ keyboard, insets }) - keyboard }, simulated: dev };
}
