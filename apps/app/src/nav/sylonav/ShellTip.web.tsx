/**
 * One tooltip for the shell's icon-only buttons on the website and the desktop app (the rail's apps, the sidebar button, Back and Forward, the rail foot), in
 * place of the browser's `title`, which shows late, in the system's own style, and cannot show a shortcut. A button asks for it with data attributes:
 *
 *   <button aria-label="Sidebar" data-tip="Sidebar" data-tip-keys="⌘\" data-tip-side="right">
 *
 * - Shows after 400 ms the first time; for 300 ms after one hides (a warm window), the next shows at once and the same bubble glides there (160 ms), so
 *   running the pointer down the rail reads the names as fast as the eye moves. Hides at once on leave, press, scroll, Escape or the window losing focus:
 *   a close is never delayed.
 * - A keyboard focus shows it at once (no delay), so a Tab through the shell names each button.
 * - Pointers that can hover only (a mouse, a trackpad): a touch never leaves one behind.
 * - It is drawn, not read: the button already carries its name (`aria-label`), so the bubble is `aria-hidden` and says nothing twice.
 * - Reduce Motion: it fades only; no glide, no scale.
 */
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import { cssCurve, duration, face, radius, scale, typeScale, useTheme, withAlpha } from "@/design";

import { type Side, TIP_DELAY, TIP_WARM, tipAnchor, tipSide } from "./shell-tip";

// the app's web code reaches react-dom this way (ui/side-panel/SidePanel.web.tsx): it carries no types here
const { createPortal } = require("react-dom") as { createPortal: (children: ReactNode, container: Element) => ReactNode };

type Tip = { text: string; keys: string | null; x: number; y: number; side: Side; glide: boolean };
/** Kept off the window's edges. */
const EDGE = 6;

export function ShellTip({ reduced }: { reduced: boolean }) {
  const { colors, isDark } = useTheme();
  const [tip, setTip] = useState<Tip | null>(null);
  const [shown, setShown] = useState(false);
  const bubble = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const hover = window.matchMedia?.("(hover: hover) and (pointer: fine)");
    let timer: ReturnType<typeof setTimeout> | undefined;
    let current: HTMLElement | null = null;
    let showing = false;
    let warmUntil = 0;

    const show = (el: HTMLElement, glide: boolean) => {
      const text = el.dataset.tip;
      if (!text) return;
      const side = tipSide(el.dataset.tipSide, getComputedStyle(el).direction === "rtl");
      const { x, y } = tipAnchor(el.getBoundingClientRect(), side);
      showing = true;
      setTip({ text, keys: el.dataset.tipKeys || null, x, y, side, glide });
      setShown(true);
    };
    const hide = () => {
      clearTimeout(timer);
      if (showing) warmUntil = Date.now() + TIP_WARM;
      showing = false;
      current = null;
      setShown(false);
    };
    const reach = (el: HTMLElement | null, now: boolean) => {
      if (el === current) return;
      clearTimeout(timer);
      if (el === null) return hide();
      current = el;
      // warm: the bubble is up or has just gone, so the next one is there at once (gliding from where it was, when it was up)
      if (now || showing || Date.now() < warmUntil) show(el, showing);
      else timer = setTimeout(() => current === el && show(el, false), TIP_DELAY);
    };
    const tipOf = (target: EventTarget | null) => (target instanceof Element ? (target.closest("[data-tip]") as HTMLElement | null) : null);

    // the gap between two buttons of one group (the rail's apps, the title row's steps, `data-tip-group`) keeps the last tip up until the next takes over,
    // so running down the rail glides instead of blinking at every gap
    const inCurrentGroup = (target: EventTarget | null) => {
      const group = current?.closest("[data-tip-group]");
      return group != null && target instanceof Node && group.contains(target);
    };
    const onOver = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || hover?.matches === false) return;
      const el = tipOf(e.target);
      if (el === null && inCurrentGroup(e.target)) return;
      reach(el, false);
    };
    const onOut = (e: PointerEvent) => {
      if (current !== null && !(e.relatedTarget instanceof Node && current.contains(e.relatedTarget))) {
        // straight onto another tipped button: it takes over (warm); into a gap of the same group: it stays (above); anywhere else: gone now
        if (tipOf(e.relatedTarget) === null && !inCurrentGroup(e.relatedTarget)) hide();
      }
    };
    const onFocus = (e: FocusEvent) => {
      const el = tipOf(e.target);
      if (el !== null && el.matches(":focus-visible")) reach(el, true);
    };
    // any key puts it away (typing, a shortcut, Escape); a Tab's new focus brings the next one back (onFocus)
    const onKey = () => hide();
    document.addEventListener("pointerover", onOver);
    document.addEventListener("pointerout", onOut);
    document.addEventListener("pointerdown", hide, true);
    document.addEventListener("focusin", onFocus);
    document.addEventListener("focusout", hide);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("blur", hide);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerover", onOver);
      document.removeEventListener("pointerout", onOut);
      document.removeEventListener("pointerdown", hide, true);
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("focusout", hide);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("blur", hide);
    };
  }, []);

  // its own width, measured before the frame is painted, to keep it inside the window (a bubble by the rail's last app, a long name near the right edge)
  useLayoutEffect(() => {
    if (tip && bubble.current) setWidth(bubble.current.offsetWidth);
  }, [tip]);

  if (tip === null || typeof document === "undefined") return null;
  const across = tip.side === "right" || tip.side === "left";
  const maxX = window.innerWidth - EDGE;
  // beside a button it stands off the edge (left of it when it is on the left side); above or below, centred and held inside the window
  const x =
    tip.side === "right"
      ? Math.min(tip.x, maxX - width)
      : tip.side === "left"
        ? Math.max(tip.x - width, EDGE)
        : Math.min(Math.max(tip.x, EDGE + width / 2), maxX - width / 2);
  const shift = across ? "translateY(-50%)" : tip.side === "top" ? "translate(-50%, -100%)" : "translateX(-50%)";
  const origin = tip.side === "right" ? "left center" : tip.side === "left" ? "right center" : tip.side === "top" ? "center bottom" : "center top";
  const out = cssCurve.out;
  const motion = reduced
    ? `opacity ${duration.micro}ms ${out}`
    : [`opacity ${shown ? 125 : duration.micro}ms ${out}`, `scale ${125}ms ${out}`, ...(tip.glide ? [`translate 160ms ${out}`] : [])].join(", ");
  return createPortal(
    <div
      ref={bubble}
      aria-hidden
      style={{
        position: "fixed",
        left: 0,
        top: 0,
        zIndex: 2147483000,
        pointerEvents: "none",
        translate: `${x}px ${tip.y}px`,
        transform: shift,
        scale: shown || reduced ? "1" : String(scale.enterTooltip),
        transformOrigin: origin,
        opacity: shown ? 1 : 0,
        transition: motion,
        display: "flex",
        alignItems: "center",
        gap: 6,
        padding: "4px 8px",
        borderRadius: radius.tile - 2,
        background: colors.bg.inverse,
        color: colors.text.inverse,
        boxShadow: isDark ? "inset 0 0 0 1px rgba(255,255,255,.10), 0 6px 16px -8px rgba(0,0,0,.6)" : "0 6px 16px -8px rgba(24,28,50,.45)",
        ...face("500"),
        fontSize: typeScale["caption.strong"].fontSize,
        lineHeight: `${typeScale["caption.strong"].lineHeight}px`,
        // a name on one line; a longer line (an update's words) wraps at a reading width
        maxWidth: 280,
        userSelect: "none",
      }}
    >
      <span>{tip.text}</span>
      {tip.keys ? (
        <span
          style={{
            fontVariantNumeric: "tabular-nums",
            whiteSpace: "nowrap",
            padding: "0 5px",
            borderRadius: 5,
            // the key on the bubble: its ink at a fifth, so it reads in both themes (the bubble is near black in light, near white in dark)
            background: withAlpha(colors.text.inverse, 0.2),
            color: colors.text.inverse,
          }}
        >
          {tip.keys}
        </span>
      ) : null}
    </div>,
    document.body,
  );
}
