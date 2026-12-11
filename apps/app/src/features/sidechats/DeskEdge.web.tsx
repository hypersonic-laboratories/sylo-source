/** The wide window's sidebar's edge (./SideDrawer.web.tsx draws it at the sidebar's end): the person drags it to make the sidebar narrower or wider. */
import { t } from "@lingui/core/macro";
import { type CSSProperties, type PointerEvent as ReactPointerEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useWindowDimensions } from "react-native";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { DESK_MAX, DESK_MIN, desk, deskWidth } from "@/nav/sylonav/desk";
import { MAIN_ID } from "@/nav/sylonav/target";
import { setDeskWidth, useDeskSidebar } from "./deskSidebar";

/**
 * The page's room while the edge is dragged: one rule, outranking <main>'s own padding (React's) and only while `data-desk-resizing` is on the document, so
 * the page keeps to the edge with no React render and nothing else restyled; its padding is <main>'s alone, and the rule names <main> by its id.
 */
let roomRule: CSSStyleDeclaration | null = null;
function dragRoom(): CSSStyleDeclaration | null {
  if (roomRule) return roomRule;
  const el = document.createElement("style");
  el.dataset.sylo = "desk-drag";
  document.head.appendChild(el);
  const sheet = el.sheet;
  if (!sheet) return null;
  sheet.insertRule(`:root[data-desk-resizing] #${MAIN_ID} {}`, 0);
  roomRule = (sheet.cssRules[0] as CSSStyleRule).style;
  return roomRule;
}

type Drag = {
  x0: number;
  w0: number;
  /** <main>'s start padding at the press: the page's room grows and shrinks with the sidebar from there. */
  pad0: number;
  slot: HTMLElement | null;
  raf: number | null;
  next: number;
};

/**
 * The sidebar's edge: dragged, it makes the sidebar narrower or wider and the page follows it as it moves; the window remembers the width once it is let go.
 * The arrow keys step it, Home and End take it to its bounds, and a double click puts it back to its usual width.
 *
 * While it's dragged nothing renders: each frame writes the sidebar's width on its own slot (the one element whose styles read it) and the page's room in
 * one rule, and the width reaches the store, and every page that lays itself out from it, once, when the edge is let go.
 */
export function DeskEdge() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const { width: windowW } = useWindowDimensions();
  const chosen = useDeskSidebar((s) => s.width);
  const width = deskWidth(windowW, chosen);
  const [dragging, setDragging] = useState(false);
  const self = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  // the sidebar's slot and the sidebar take their width from the slot (./SideDrawer.web.tsx), from the first frame; set there, not on the document, so a
  // new width restyles the sidebar alone
  useLayoutEffect(() => {
    self.current?.parentElement?.style.setProperty("--desk-w", `${width}px`);
  }, [width]);
  // gone mid-drag (the sidebar closed under it): no resize mark left on the page, no frame left to run
  useEffect(
    () => () => {
      const d = drag.current;
      if (d?.raf != null) cancelAnimationFrame(d.raf);
      drag.current = null;
      delete document.documentElement.dataset.deskResizing;
    },
    [],
  );
  const rtl = document.documentElement.dir === "rtl";
  // one frame's width: the sidebar's slot, the page's room and the splitter's value, written where they are read
  const draw = (d: Drag, w: number) => {
    d.slot?.style.setProperty("--desk-w", `${w}px`);
    dragRoom()?.setProperty("padding-inline-start", `${d.pad0 + w - d.w0}px`, "important");
    self.current?.setAttribute("aria-valuenow", String(w));
  };
  const end = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    if (d.raf !== null) cancelAnimationFrame(d.raf);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    drag.current = null;
    const w = deskWidth(window.innerWidth, d.next);
    // the last move is drawn even if its frame hadn't come
    draw(d, w);
    setDragging(false);
    // the one commit: the width lands while the page still keeps to the edge (the rule above), and the rule and the page's ease go once that is drawn
    setDeskWidth(w, true);
    requestAnimationFrame(() => requestAnimationFrame(() => delete document.documentElement.dataset.deskResizing));
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a window splitter (WAI-ARIA) is a focusable separator the pointer drags and the keys step; an <hr> is neither
    <div
      ref={self}
      className="sd-edge"
      role="separator"
      aria-orientation="vertical"
      aria-label={t`Resize the sidebar`}
      aria-valuenow={width}
      aria-valuemin={DESK_MIN}
      aria-valuemax={DESK_MAX}
      tabIndex={0}
      title={t`Drag to resize, double-click for the usual width`}
      data-dragging={dragging}
      style={{ "--sd-accent": colors.accent.solid, "--sd-focus": colors.border.focus } as CSSProperties}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const main = document.getElementById(MAIN_ID);
        const pad0 = main ? Number.parseFloat(getComputedStyle(main).paddingInlineStart) || 0 : 0;
        drag.current = { x0: e.clientX, w0: width, pad0, slot: e.currentTarget.parentElement, raf: null, next: width };
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // a pointer already gone: its up or cancel ends the drag
        }
        setDragging(true);
        // the page's room starts where it stands, before the mark puts the rule on it
        draw(drag.current, width);
        document.documentElement.dataset.deskResizing = "";
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        d.next = d.w0 + (e.clientX - d.x0) * (rtl ? -1 : 1);
        // one change a frame: the sidebar and the page follow the edge without drawing more often than the screen does
        if (d.raf !== null) return;
        d.raf = requestAnimationFrame(() => {
          d.raf = null;
          draw(d, deskWidth(window.innerWidth, d.next));
        });
      }}
      onPointerUp={end}
      onPointerCancel={end}
      // the window lost the pointer some other way (it lost focus, a system gesture took it): the drag ends here too, never leaving the whole app on a
      // resize cursor with text unselectable
      onLostPointerCapture={end}
      onDoubleClick={() => setDeskWidth(desk.width, true)}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 40 : 10;
        const next =
          e.key === "ArrowLeft"
            ? width - step * (rtl ? -1 : 1)
            : e.key === "ArrowRight"
              ? width + step * (rtl ? -1 : 1)
              : e.key === "Home"
                ? DESK_MIN
                : e.key === "End"
                  ? DESK_MAX
                  : null;
        if (next === null) return;
        e.preventDefault();
        setDeskWidth(deskWidth(window.innerWidth, next), true);
      }}
    />
  );
}
