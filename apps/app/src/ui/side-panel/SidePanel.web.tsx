/**
 * The right side panel (the wide web, and the desktop window): the one container everything that opens beside a page lives in, the live browser,
 * a file to read, a task, an idea.
 *
 *   ┌─ page ──────────────────┬┃──────────────────────┐
 *   │                         │┃  what it holds       │   ┃ the edge: drag it, or Left / Right (16, Shift 64), Home / End;
 *   │                         │┃                      │     double-click puts it back to 480
 *   └─────────────────────────┴┃──────────────────────┘
 *
 * - Full height at the window's right edge, over a hairline. The shell pads its page by the panel's width (the page keeps 420 at least), so
 *   nothing rests under it and the page stays live beside it.
 * - Its width is one number for every kind (./geometry.ts): 480 to open, 360 to three quarters of the window, the person's own once they drag it, kept on this device.
 * - One at a time (./stack.ts): a new panel swaps the one in front, except the live browser, which waits behind it and returns when it closes.
 * - Escape closes the one in front wherever focus is on the page, except in a field (the composer beside it keeps its own Escape); focus goes in as
 *   it opens and back to where it was when it closes.
 * - On a tab left behind (still mounted, invisible) a panel is away: no room, no Escape (./stack.ts, ./context.tsx).
 * - Fixed to the window's right edge, and drawn on the document's body, so a route's panel and the reader's are the same element on the same edge
 *   whatever tree asked for it. Drawn where it was asked for, a box that contains its descendants (the chat list's rows carry `contain: paint
 *   layout style`) makes `position: fixed` relative to itself: a picture opened from a message was a 480 x 208 box inside the thread.
 */

import { t } from "@lingui/core/macro";
import { type CSSProperties, createElement, type ReactNode, type PointerEvent as ReactPointerEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { View } from "react-native";
import { cssEase, distance, duration, useReducedMotion, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { useEscape } from "../escape";
import { focusedByKeyboard } from "../keyboard-focus";
import { useScreenOnShow } from "./context";
import { SIDE_PANEL, widthForDrag, widthForKey } from "./geometry";
import { letPageThrough } from "./page-through";
import type { SidePanelProps } from "./SidePanel";
import {
  awayPanel,
  chooseWidth,
  closePanel,
  dragWidth,
  expandPanel,
  openPanel,
  resetWidth,
  setOpensAt,
  setPanelCloser,
  usePanelStanding,
  usePanelStore,
  wayOut,
} from "./store";
import { useSidePanel } from "./use-side-panel";

export type { SidePanelProps } from "./SidePanel";

/**
 * react-dom's one call here, typed where it is used: the app takes no @types/react-dom, and a module declaration for the whole package would hide
 * its real types from whoever adds them.
 */
const { createPortal } = require("react-dom") as { createPortal: (children: ReactNode, container: Element) => ReactNode };

let seq = 0;

export function SidePanel({
  label,
  kind,
  onDismiss,
  onGiveWay,
  leaving = false,
  expanded = false,
  surface = "sheet",
  closesOnEscape = true,
  takeFocus = true,
  quiet = false,
  reachesTitleRow = false,
  opensAt,
  children,
}: SidePanelProps) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const [id] = useState(() => `side-panel-${++seq}`);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  const giveWay = useRef(onGiveWay);
  giveWay.current = onGiveWay;
  const frame = useRef<HTMLElement | null>(null);
  // where the panel was asked for, in the tree it came from (an empty box): the route layer around it is found from here
  const anchor = useRef<HTMLSpanElement | null>(null);
  const undo = useRef<(() => void) | null>(null);
  const [entered, setEntered] = useState(false);
  const { windowW, pageW, start, width, max } = useSidePanel();

  const onShow = useScreenOnShow();
  const mountedOnShow = useRef(onShow);
  // in front as it mounts (the stack decides what it swaps), gone as it unmounts
  useLayoutEffect(() => {
    openPanel({ id, kind, away: !mountedOnShow.current, quiet });
    setPanelCloser(id, ...wayOut(dismiss, giveWay));
    return () => {
      setPanelCloser(id, null);
      closePanel(id);
    };
  }, [id, kind, quiet]);
  useEffect(() => expandPanel(id, expanded), [id, expanded]);
  // its own opening width while it is open (the person's dragged width still wins)
  useLayoutEffect(() => {
    if (opensAt === undefined) return;
    setOpensAt(opensAt);
    return () => setOpensAt(null);
  }, [opensAt]);
  // on a tab that is not on show it counts for nothing (no room, no Escape), and is back in front when the tab is
  useLayoutEffect(() => awayPanel(id, !onShow), [id, onShow]);
  const standing = usePanelStanding(id);
  const shown = standing === "show";

  // swapped out by a newer panel and in front again: it has nothing left to show, so it goes (a route is only closed from the top)
  useLayoutEffect(() => {
    if (standing === "close") dismiss.current();
  }, [standing]);

  // a field keeps its own Escape (the composer beside the panel): the panel closes from anywhere else
  useEscape(shown && closesOnEscape, () => dismiss.current(), { fromField: false });

  useEffect(() => {
    const raf = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(raf);
  }, []);

  // a route's panel is drawn in the route's own layer, which covers the page: the layer lets the page beside the panel through (see `letPageThrough`)
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      if (anchor.current) undo.current = letPageThrough(anchor.current, document.body, (node) => getComputedStyle(node as HTMLElement).position);
    });
    return () => {
      cancelAnimationFrame(raf);
      undo.current?.();
    };
  }, []);

  // focus goes in as it opens, and back to what had it when it closes. It goes in once the panel is on show: a panel that is drawn before the stack has put it in
  // front is `display: none`, which takes no focus, so a viewer's arrow keys did nothing until a click
  const before = useRef<Element | null>(null);
  useEffect(() => {
    before.current = document.activeElement;
    return () => {
      const was = before.current;
      const now = document.activeElement;
      if (was instanceof HTMLElement && was.isConnected && (now === document.body || now === null || frame.current?.contains(now))) {
        was.focus({ preventScroll: true });
      }
    };
  }, []);
  useEffect(() => {
    if (takeFocus && shown) frame.current?.focus({ preventScroll: true });
  }, [takeFocus, shown]);

  const style: CSSProperties = {
    position: "fixed",
    // under the Mac window's title row, which is the window's chrome (nav/TitleRow.web.tsx); a coding session's panel reaches up into it, over the row's strip
    top: reachesTitleRow && !expanded ? 0 : "var(--title-row, 0px)",
    bottom: 0,
    insetInlineEnd: 0,
    ...(expanded ? { insetInlineStart: start } : { width }),
    zIndex: reachesTitleRow && !expanded ? 46 : 40,
    display: shown ? "flex" : "none",
    flexDirection: "column",
    boxSizing: "border-box",
    // the app's own page colour, not a lighter sheet: a panel docked beside the page is part of the page (the sheet colour is for what floats over it)
    background: surface === "sheet" ? colors.bg.canvas : "transparent",
    borderInlineStart: `1px solid ${colors.border.strong}`,
    outline: "none",
    pointerEvents: "auto",
    opacity: leaving || !entered ? 0 : 1,
    // a short slide in from its edge (`distance.line`), out faster than in; Reduce Motion: a fade alone, never a cut
    transform: entered || reduced ? "none" : `translateX(${distance.line}px)`,
    transition: reduced
      ? `opacity ${duration.quick}ms ${cssEase.out}`
      : leaving
        ? `opacity ${duration.quick}ms ${cssEase.out}, transform ${duration.quick}ms ${cssEase.out}`
        : `opacity ${duration.fast}ms ${cssEase.out}, transform ${duration.fast}ms ${cssEase.out}`,
  };

  return (
    <>
      <span ref={anchor} hidden data-side-panel-anchor={id} />
      {createPortal(
        <aside ref={frame} id={id} aria-label={label} tabIndex={-1} style={style} data-side-panel={kind}>
          {expanded ? null : <Edge controls={id} width={width} max={max} windowW={windowW} pageW={pageW} />}
          <View style={{ flex: 1, minHeight: 0 }}>{children}</View>
        </aside>,
        document.body,
      )}
    </>
  );
}

/**
 * The edge: a 14 px target over the hairline (nothing drawn on it at rest: the pointer finds it by its cursor), a separator the pointer drags and the keyboard steps. It thickens to a 2 px accent line with a soft
 * band on hover, and holds 3 px while dragged; under the keyboard it takes the focus ring's colour as well as the 3 px line.
 */
function Edge({ controls, width, max, windowW, pageW }: { controls: string; width: number; max: number; windowW: number; pageW: number }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const drag = useRef<{ x: number; width: number } | null>(null);
  const [hover, setHover] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [ringed, setRinged] = useState(false);
  const chosen = usePanelStore((s) => s.chosen);
  const active = dragging || ringed;

  const down = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, width };
    setDragging(true);
  };
  const move = (e: ReactPointerEvent<HTMLElement>) => {
    if (drag.current) dragWidth(widthForDrag(drag.current.width, drag.current.x, e.clientX, windowW, pageW));
  };
  const up = (e: ReactPointerEvent<HTMLElement>) => {
    if (!drag.current) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    drag.current = null;
    setDragging(false);
    const w = usePanelStore.getState().chosen;
    if (w !== null) chooseWidth(w);
  };
  const keys = (e: { key: string; shiftKey: boolean; preventDefault: () => void }) => {
    const next = widthForKey(e.key, e.shiftKey, width, windowW, pageW);
    if (next === null) return;
    e.preventDefault();
    chooseWidth(next);
  };

  const line = dragging ? 3 : hover || ringed ? 2 : 1;
  return createElement(
    "div",
    {
      role: "separator",
      "aria-orientation": "vertical",
      "aria-label": t`Resize the panel`,
      "aria-controls": controls,
      "aria-valuenow": width,
      "aria-valuetext": t`${width} pixels wide`,
      "aria-valuemin": SIDE_PANEL.min,
      "aria-valuemax": max,
      tabIndex: 0,
      title: chosen === null ? t`Drag to resize` : t`Drag to resize, double-click for the usual width`,
      onPointerDown: down,
      onPointerMove: move,
      onPointerUp: up,
      onPointerCancel: up,
      onDoubleClick: resetWidth,
      onKeyDown: keys,
      // a mouse's hover only: a touch screen's tap fires the mouse's enter too, and the edge would stay lit after it
      onPointerEnter: (e: { pointerType: string }) => e.pointerType === "mouse" && setHover(true),
      onPointerLeave: () => setHover(false),
      onFocus: () => setRinged(focusedByKeyboard()),
      onBlur: () => setRinged(false),
      style: {
        position: "absolute",
        top: 0,
        bottom: 0,
        insetInlineStart: -7,
        width: 14,
        cursor: "col-resize",
        touchAction: "none",
        userSelect: "none",
        zIndex: 3,
        outline: "none",
      } satisfies CSSProperties,
    },
    createElement("div", {
      style: {
        position: "absolute",
        top: 0,
        bottom: 0,
        insetInlineStart: 0,
        width: 14,
        background: dragging ? colors.accent.border : active || hover ? colors.accent.subtle : "transparent",
        opacity: 1,
        transition: "background 120ms",
        pointerEvents: "none",
      } satisfies CSSProperties,
    }),
    createElement("div", {
      style: {
        position: "absolute",
        top: 0,
        bottom: 0,
        insetInlineStart: 7 - Math.floor(line / 2),
        width: line,
        borderRadius: 2,
        background: active || hover ? (ringed ? colors.border.focus : colors.accent.solid) : "transparent",
        transition: "width 120ms, background 120ms, inset-inline-start 120ms",
        pointerEvents: "none",
      } satisfies CSSProperties,
    }),
  );
}
