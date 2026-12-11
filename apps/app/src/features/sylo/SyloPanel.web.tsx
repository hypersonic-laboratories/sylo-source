/**
 * Your Sylo as the web's right sidebar (after the founder's reference): a tap on Sylo
 * opens Sylo's page beside the page you're on, not as a page of its own.
 *
 *   ┃ [divider]                                        ✕
 *   ┃                 ( Sylo in its pod window ✎ )
 *   ┃                           Sylo
 *   ┃                    ⁙ Awake in your pod
 *   ┃   ( ▤ ) ( 🏆 ) ( ▭ ) ( ⟳ ) ( 🧬 )
 *   ┃   Journal …
 *
 * - Beside the page while the page keeps 600 (nav/sylonav/layout.ts `panel`): the page makes room
 *   (the tabs' layout pads its <main>, and the frame recentres as it goes), so nothing rests under
 *   it; on a narrower window it lies over the page's edge, over a scrim that closes it (the sidebar
 *   stays clear of the scrim, and works).
 * - It slides in from the right edge on `slow` with the `drawer` curve (the page making room on the
 *   same beat) and out on `medium` (panel open 400, close 350); every move retargets, so a
 *   close mid-open turns round where it is. Reduce Motion: a crossfade of `crossfade`, the page's
 *   room changing at once.
 * - Its left edge is a divider: "Click or drag to close" on hover. A click closes it; a drag pulls
 *   it to the right with the pointer (the page following live), and let go past a third of its width
 *   (or flung) it closes, else it settles back. The divider is the pointer's way; the X and Esc are
 *   everyone's (the divider stays out of the tab order and the reading order).
 * - Focus goes into it when it opens (it's named "Sylo's page"), and back to what opened it when it
 *   closes. Esc closes it from inside it (in a field, the first Esc leaves the field), or from
 *   anywhere while it lies over the page.
 * - The pencil (or the name) opens Customize in it; the rows leave for their thing, page or
 *   Chat beside it and it stays open (over the page, it steps aside for them).
 * - Its state is this session's (features/sylo/open.ts): the section it was on comes back with it.
 * - Never drawn ahead: a page drawn hidden behind the chat (~860 components) is work on the chat's own main thread. The sheet's slide is the
 *   compositor's (Web Animations, transform only: never a forced layout), while its page mounts in a transition, so the page making room keeps
 *   its frames; the page fades in as it arrives (`yp-view-in`).
 *
 * Composition: aside.yp[mode, state] > div.yp-scrim (over) · div.yp-sheet > div.yp-edge(+tip) ·
 *   div.yp-view > YourSylo
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type CSSProperties, type PointerEvent as ReactPointerEvent, startTransition, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useWindowDimensions } from "react-native";
import { markFrame } from "@/core/perf/marks";
import { cssCurve, duration, typeScale, useReducedMotion, useTheme } from "@/design";
import { useDeskOpen, useDeskSidebar, useDeskWidth } from "@/features/sidechats/deskSidebar";
import { injectCSS } from "@/fx/injectCSS.web";
import { CHAT_BESIDE_W, useBesideShown } from "@/nav/chat-beside";
import { MAIN_ID, panel as P, shellGeometry } from "@/nav/sylonav";
import { holdInert } from "@/nav/sylonav/inert";
import { useAgentName } from "@/state/onboarding";
import { useEscape } from "@/ui/escape";
import { closeYourSylo, showSection, takeOpener, useSyloPanel } from "./open";
import { leavingFromPanel } from "./parts";
import { SECTIONS } from "./Segments";
import { sectionShown } from "./section";
import { YourSylo } from "./YourSyloScreen";

/** A drag past this share of the width closes it; less settles it back (unless flung). */
const CLOSE_AT = 1 / 3;
/** px/ms: a fling to the right closes it from anywhere. */
const FLING = 0.5;
/** A press that moves less than this is a click. */
const CLICK_SLOP = 4;
/** The tooltip waits this long under a still pointer. */
const TIP_DELAY = 450;
const OPEN_MS = duration.slow;
const CLOSE_MS = duration.medium;
const SETTLE_MS = duration.fast;

const CSS = `
.yp { position: absolute; top: var(--title-row, 0px); bottom: 0; inset-inline-end: 0; width: ${P.width}px; z-index: 30; }
/* focused by script as it opens, not a control: no ring around the whole panel (its controls keep theirs) */
.yp:focus { outline: none; }
.yp[data-mode="over"] { width: auto; inset-inline-start: var(--yp-start); }
/* the website's main chat beside a page (nav/chat-beside.ts): Your Sylo opens in the chat's own column, over the chat, and the page beside it stays */
.yp[data-mode="column"] { inset-inline-start: var(--yp-start); inset-inline-end: auto; width: ${CHAT_BESIDE_W}px; overflow: hidden; }
.yp[data-mode="column"] .yp-sheet { width: 100%; inset-inline-start: 0; border-inline-end: 1px solid var(--yp-line); }
.yp[data-mode="column"] .yp-edge { display: none; }
.yp-scrim { position: absolute; inset: 0; background: var(--yp-scrim); opacity: 0; transition: opacity ${OPEN_MS}ms ${cssCurve.out}; }
.yp[data-mode="over"][data-state="open"] .yp-scrim { opacity: 1; }
.yp[data-mode="over"][data-state="closing"] .yp-scrim { opacity: 0; transition-duration: ${CLOSE_MS}ms; }
.yp-sheet { position: absolute; top: 0; bottom: 0; inset-inline-end: 0; width: ${P.width}px; display: flex; flex-direction: column;
  background: var(--yp-ground); will-change: transform; outline: none; }
.yp[data-mode="over"] .yp-sheet { box-shadow: var(--yp-shadow); }
/* the divider: a hairline on the sheet's leading edge, its hit area 12 wide across it */
.yp-edge { position: absolute; top: 0; bottom: 0; inset-inline-start: -6px; width: 12px; z-index: 2; cursor: col-resize; touch-action: none; }
.yp-edge::after { content: ''; position: absolute; top: 0; bottom: 0; inset-inline-start: 6px; width: 1px; background: var(--yp-line);
  transition: background-color ${duration.quick}ms ${cssCurve.out}, width ${duration.quick}ms ${cssCurve.out}, transform ${duration.quick}ms ${cssCurve.out}; }
@media (hover: hover) and (pointer: fine) { .yp-edge:hover::after { background: var(--yp-line-hover); width: 2px; transform: translateX(calc(-.5px * var(--yp-dir))); } }
.yp-edge[data-dragging="true"]::after { background: var(--yp-line-hover); width: 2px; }
.yp[dir="rtl"] { --yp-dir: -1; } .yp { --yp-dir: 1; }
.yp-tip { position: absolute; inset-inline-end: calc(100% + 10px); top: 0; transform: translateY(-50%); pointer-events: none; white-space: nowrap;
  height: 28px; padding: 0 10px; display: flex; align-items: center; border-radius: 8px; font: 500 ${typeScale.footnote.fontSize}px/18px var(--yp-font);
  background: var(--yp-tip-bg); color: var(--yp-tip-fg); box-shadow: var(--yp-tip-shadow); animation: yp-tip-in ${duration.quick}ms ${cssCurve.out}; }
@keyframes yp-tip-in { from { opacity: 0; } to { opacity: 1; } }
.yp-view { flex: 1; display: flex; flex-direction: column; min-height: 0; animation: yp-view-in ${duration.fast}ms ${cssCurve.out}; }
@keyframes yp-view-in { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
.yp[data-rm="true"] .yp-view { animation-name: yp-fade; }
.yp[data-rm="true"] .yp-tip { animation: none; }
@keyframes yp-fade { from { opacity: 0; } to { opacity: 1; } }
/* the page making room (the tabs' <main>): on the sheet's beat, but starting gently (inOut:
   on-screen A→B), so a centred frame’s slack is taken over a few frames, never in the first one (the
   drawer’s start moved Today’s title 28 px in one frame); never while dragged */
#${MAIN_ID}[data-yp="open"] { transition: padding-right ${OPEN_MS}ms ${cssCurve.swap}, padding-left ${OPEN_MS}ms ${cssCurve.swap}; }
#${MAIN_ID}[data-yp="close"] { transition: padding-right ${CLOSE_MS}ms ${cssCurve.swap}, padding-left ${CLOSE_MS}ms ${cssCurve.swap}; }
:root[data-reduce-motion] #${MAIN_ID}[data-yp] { transition: none; }
:root[data-reduce-motion] .yp-view { animation-name: yp-fade; }
@media (forced-colors: active) { .yp-sheet { border-inline-start: 1px solid CanvasText; } .yp-tip { border: 1px solid CanvasText; background: Canvas; color: CanvasText; } }
`;

export function SyloPanel() {
  const { colors, isDark } = useTheme();
  const reduced = useReducedMotion();
  const name = useAgentName();
  const { width } = useWindowDimensions();
  const open = useSyloPanel((s) => s.open);
  // a section this build has: the panel starts on the Journal, which the store cut is without
  const section = sectionShown(
    useSyloPanel((s) => s.section),
    SECTIONS.map((s) => s.id),
  );
  const seq = useSyloPanel((s) => s.seq);
  const geometry = shellGeometry(width, open, useDeskOpen(), useDeskWidth());
  // mounted from the open until its exit has played (state, adjusted while rendering: no effect)
  const [shown, setShown] = useState(open);
  if (open && !shown) setShown(true);
  // where it sat while open, kept through its exit (closed, the geometry says no panel)
  // the website's main chat beside a page: it opens in that column instead (nav/chat-beside.ts)
  const inColumn = useBesideShown();
  const placed = inColumn ? "column" : geometry.panel;
  const [mode, setMode] = useState<"beside" | "over" | "column">(placed ?? "beside");
  if (placed && placed !== mode) setMode(placed);
  const [dir] = useState<"ltr" | "rtl">(() => (typeof document !== "undefined" && document.documentElement.dir === "rtl" ? "rtl" : "ltr"));
  const aside = useRef<HTMLElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState(false);
  const tipTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const tipEl = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x0: number; t0: number; dx: number; moved: boolean; last: number; lastT: number; v: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => injectCSS("sylo-panel", CSS), []);
  useEffect(() => () => clearTimeout(tipTimer.current), []);

  // the page's room: which beat it moves on (open / close), and, lying over it, the page stays put
  // and can't be reached under the scrim
  useLayoutEffect(() => {
    const main = document.getElementById(MAIN_ID);
    if (!main) return;
    // Reduce Motion (the system's or the app's own): the page's room changes at once
    main.dataset.yp = reduced ? "still" : open ? "open" : "close";
    // held, not toggled: the chats panel may hold the page inert too, and it stays so while that's open
    return open && mode === "over" ? holdInert(main) : undefined;
  }, [open, mode, reduced]);

  // in: from the window's edge, or (reopened mid-exit) from wherever it is; Reduce Motion: a crossfade.
  // The compositor's: Web Animations on transform (or opacity), never a forced layout
  useLayoutEffect(() => {
    const el = sheet.current;
    if (!open || !el) return;
    const edge = `translateX(${dir === "rtl" ? "-" : ""}100%)`;
    if (reduced) move(el, "opacity", el.dataset.in ? null : "0", "1", duration.crossfade, cssCurve.out);
    else move(el, "transform", el.dataset.in ? null : edge, "none", OPEN_MS, cssCurve.drawer);
    el.dataset.in = "1";
  }, [open, shown, reduced, dir]);

  // its page mounts a frame later, in a transition: the slide and the page making room keep their
  // frames while it draws (it fades in as it arrives)
  const [content, setContent] = useState(false);
  useEffect(() => {
    if (!open) return;
    const f = requestAnimationFrame(() => startTransition(() => setContent(true)));
    return () => cancelAnimationFrame(f);
  }, [open]);

  // out: to the window's edge (from a drag, where the pointer left it), then gone
  useEffect(() => {
    const el = sheet.current;
    if (open || !shown || !el) return;
    if (reduced) move(el, "opacity", null, "0", duration.quick, cssCurve.out);
    else move(el, "transform", null, `translateX(${dir === "rtl" ? "-" : ""}100%)`, CLOSE_MS, cssCurve.out);
    // gone, and its page with it (the next open draws it afresh, a frame in). Both here, never while
    // rendering: a render-time reset of the page's transition state left React holding the closed sheet
    const t = setTimeout(
      () => {
        setShown(false);
        setContent(false);
      },
      reduced ? duration.quick : CLOSE_MS,
    );
    return () => clearTimeout(t);
  }, [open, shown, reduced, dir]);

  // focus: in when it opens (or opens again on a new section), back to what opened it when it closes
  useEffect(() => {
    if (open) aside.current?.focus({ preventScroll: true });
  }, [open, seq]);
  // the speed suite's mark: the frame that draws the panel after the tap (core/perf/marks)
  useEffect(() => (open ? markFrame("sylo", "paint") : undefined), [open, seq]);
  useEffect(() => {
    if (open) return;
    const back = takeOpener();
    const active = document.activeElement;
    if (back && (!active || active === document.body || aside.current?.contains(active))) (back as HTMLElement).focus?.({ preventScroll: true });
  }, [open]);

  // Esc: from inside it (caught before a field can swallow it: react-native-web's TextInput stops
  // its keys; in a field, the first Esc leaves the field, the next one closes), or from anywhere while
  // it lies over the page, as the layer over what's under it (@/ui/escape: a dialog or a menu over it takes it first)
  useEscape(open && mode === "over", closeYourSylo);
  useEffect(() => {
    if (!open) return;
    const inside = (e: KeyboardEvent) => {
      const el = aside.current;
      const active = document.activeElement as HTMLElement | null;
      if (e.key !== "Escape" || !el || !active || !el.contains(active)) return;
      e.preventDefault();
      e.stopPropagation();
      if (/^(INPUT|TEXTAREA)$/.test(active.tagName)) {
        active.blur();
        el.focus({ preventScroll: true });
        return;
      }
      closeYourSylo();
    };
    window.addEventListener("keydown", inside, true);
    return () => window.removeEventListener("keydown", inside, true);
  }, [open]);

  if (!shown) return null;

  // ── the divider: a click closes it, a drag to the right pulls it with the pointer
  const sign = dir === "rtl" ? -1 : 1;
  const main = () => document.getElementById(MAIN_ID);
  const follow = (dx: number) => {
    const el = sheet.current;
    if (!el) return;
    el.getAnimations().forEach((a) => a.cancel());
    el.style.transform = `translateX(${sign * dx}px)`;
    // beside the page, the page follows live (it takes back the room the sheet gives up)
    const m = main();
    if (m && mode === "beside") {
      m.style.transition = "none";
      m.style[dir === "rtl" ? "paddingLeft" : "paddingRight"] = `${Math.max(0, P.width - Math.max(0, dx))}px`;
    }
  };
  const settle = () => {
    const el = sheet.current;
    if (el) move(el, "transform", null, "none", SETTLE_MS, cssCurve.out);
    const m = main();
    if (m && mode === "beside") {
      m.style.transition = `padding-${dir === "rtl" ? "left" : "right"} ${SETTLE_MS}ms ${cssCurve.out}`;
      m.style[dir === "rtl" ? "paddingLeft" : "paddingRight"] = `${P.width}px`;
    }
  };
  const release = () => {
    // the page's own transition (its data-yp rule) carries it home from where the drag left it
    const m = main();
    if (m) m.style.transition = "";
  };
  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x0: e.clientX, t0: e.timeStamp, dx: 0, moved: false, last: e.clientX, lastT: e.timeStamp, v: 0 };
    clearTimeout(tipTimer.current);
    setTip(false);
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) {
      // hovering: the tooltip follows the pointer up and down the edge
      if (tipEl.current) tipEl.current.style.top = `${e.clientY}px`;
      return;
    }
    const raw = sign * (e.clientX - d.x0);
    if (!d.moved && Math.abs(raw) < CLICK_SLOP) return;
    if (!d.moved) setDragging(true);
    d.moved = true;
    // to the right it follows 1:1; to the left it barely gives (it's already as open as it goes)
    d.dx = raw >= 0 ? Math.min(raw, P.width) : -8 * (1 - 1 / (1 + -raw / 40));
    const dt = Math.max(1, e.timeStamp - d.lastT);
    d.v = (sign * (e.clientX - d.last)) / dt;
    d.last = e.clientX;
    d.lastT = e.timeStamp;
    follow(d.dx);
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    setDragging(false);
    if (!d) return;
    if (!d.moved) {
      closeYourSylo();
      return;
    }
    if (d.dx > P.width * CLOSE_AT || d.v > FLING) {
      release();
      closeYourSylo();
    } else settle();
  };
  const onEnter = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse" || drag.current) return;
    const y = e.clientY;
    clearTimeout(tipTimer.current);
    tipTimer.current = setTimeout(() => {
      setTip(true);
      requestAnimationFrame(() => {
        if (tipEl.current) tipEl.current.style.top = `${y}px`;
      });
    }, TIP_DELAY);
  };
  const onLeave = () => {
    clearTimeout(tipTimer.current);
    setTip(false);
  };

  const vars = {
    "--yp-ground": colors.bg.grouped,
    "--yp-scrim": colors.bg.scrim,
    // over the page, its scrim starts where the page does: the sidebar beside it stays clear, the desktop window's included
    "--yp-start": `${geometry.start}px`,
    "--yp-line": colors.separator,
    "--yp-line-hover": colors.border.strong,
    "--yp-shadow": isDark
      ? "0 0 0 1px rgba(255,255,255,.06), -24px 0 60px -24px rgba(0,0,0,.8)"
      : "0 0 0 1px rgba(17,18,23,.06), -24px 0 60px -24px rgba(40,52,110,.28)",
    "--yp-font": "system-ui, -apple-system, sans-serif",
    "--yp-tip-bg": isDark ? colors.bg.muted : colors.bg.inverse,
    "--yp-tip-fg": isDark ? colors.text.primary : colors.text.inverse,
    "--yp-tip-shadow": isDark ? "inset 0 0 0 1px rgba(255,255,255,.08), 0 4px 12px rgba(0,0,0,.5)" : "0 4px 12px rgba(24,28,50,.18)",
  } as CSSProperties;

  return (
    <aside
      ref={aside}
      className="yp"
      dir={dir}
      style={vars}
      data-mode={mode}
      data-state={open ? "open" : "closing"}
      data-rm={reduced}
      aria-label={t`${name}’s page`}
      tabIndex={-1}
      // closing: out of reach at once (the exit is only a picture of it leaving)
      inert={!open}
    >
      {mode === "over" ? <div className="yp-scrim" aria-hidden onClick={closeYourSylo} /> : null}
      <div ref={sheet} className="yp-sheet">
        <div
          className="yp-edge"
          aria-hidden
          data-dragging={dragging}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onPointerEnter={onEnter}
          onPointerLeave={onLeave}
        >
          {tip ? (
            <div ref={tipEl} className="yp-tip">
              <Trans>Click or drag to close</Trans>
            </div>
          ) : null}
        </div>
        {content ? (
          <div className="yp-view">
            <YourSylo variant="panel" section={section} onSection={showSection} onClose={closeYourSylo} />
          </div>
        ) : null}
      </div>
    </aside>
  );
}

/**
 * Move the sheet's `prop` from where it is (or `from`) to `to`, on the compositor (Web Animations):
 * whatever ran before is taken from where it was, so a close mid-open turns round in place. The end
 * value is also set on the element, so it rests there.
 */
function move(el: HTMLElement, prop: "transform" | "opacity", from: string | null, to: string, ms: number, easing: string) {
  const start = from ?? getComputedStyle(el)[prop];
  el.getAnimations().forEach((a) => a.cancel());
  el.style[prop] = to;
  el.animate([{ [prop]: start }, { [prop]: to }], { duration: ms, easing });
}

// rows that leave for a thing, a page or Chat: beside the page the panel stays; over it, it steps aside
leavingFromPanel(() => {
  if (!useSyloPanel.getState().open || typeof window === "undefined") return;
  if (shellGeometry(window.innerWidth, true, useDeskSidebar.getState().open).panel === "over") closeYourSylo();
});
