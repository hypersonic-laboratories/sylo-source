/**
 * The rail's hover (polish #21): one highlight under the apps that follows the pointer, in place of a fill on each app. Its two edges ride two springs,
 * the one leading the way on `snap` and the one behind on `settle`, so it stretches as it travels and gathers as it lands, and a quick run down the rail
 * lights each app it crosses. The app in front keeps its own mark (`accent.subtle`, Rail.web.tsx); this is the ink at a few percent, a separate layer.
 *
 * - It comes in where the pointer is (no travel from where it last was), fading in `quick`; it then glides from app to app.
 * - The pointer leaving the apps, or resting in a gap between two, starts a grace of 200 ms: an app reached in it is glided to; past it the highlight
 *   fades out where it is, in ~60% of its fade in.
 * - For 300 ms after the sidebar or the chat beside a page opens or closes (the drawer's spring settling), hover is ignored: the rail under a still pointer lights nothing
 *   and plays no glyph (NavItem.web.tsx reads `data-quiet`), so nothing flickers as the page moves. The next move after that lights the app again.
 * - A mouse or a pen only, behind a fine hovering pointer: a touch never leaves it lit. Not while an app is carried (sorting). Not for keyboard focus,
 *   which has its own ring.
 * - Reduce Motion: no glide or stretch; it fades in on the app it is over and moves with the pointer at once.
 *
 * The highlight is an absolute element with nothing in it: its top is a transform and its height is its two edges apart (the one exception to
 * "transform and opacity only": its corners stay round). One requestAnimationFrame loop runs only while an edge is moving.
 */
import { type RefObject, useEffect, useRef } from "react";

import { duration, ms, springs } from "@/design";

import { type Edge, edgeAtRest, edgeSprings as edgeSpringsOf, HIGHLIGHT_GRACE, HIGHLIGHT_QUIET, type Spring, stepEdge } from "./rail-highlight";

export { HIGHLIGHT_GRACE, HIGHLIGHT_QUIET } from "./rail-highlight";

/** The highlight's fade out (ms): ~60% of its fade in (`quick`). */
export const HIGHLIGHT_OUT = Math.round(duration.quick * 0.6);

/** Which spring each edge rides: the leading one `snap`, the trailing one `settle` (./rail-highlight.ts). */
const edgeSprings = (from: { top: number; bottom: number }, to: { top: number; bottom: number }) => edgeSpringsOf(from, to, springs.snap, springs.settle);

/**
 * Drives the highlight `hl` over the apps in `list`, inside the rail's scrolling middle `mid`, from the pointer. `nav` is the rail (it carries
 * `data-quiet` while hover is ignored). `quietKey` changes when the sidebar opens or closes; `carrying` while an app is dragged.
 */
export function useRailHighlight({
  hl,
  mid,
  list,
  nav,
  reduced,
  quietKey,
  carrying,
  on,
}: {
  /** The rail is drawn (a window wide enough): its elements exist. */
  on: boolean;
  hl: RefObject<HTMLDivElement | null>;
  mid: RefObject<HTMLDivElement | null>;
  list: RefObject<HTMLUListElement | null>;
  nav: RefObject<HTMLElement | null>;
  reduced: boolean;
  quietKey: unknown;
  carrying: boolean;
}): void {
  // what the loop reads without re-binding its listeners
  const live = useRef({ reduced, carrying, quietUntil: 0, hide: () => {} });
  useEffect(() => {
    live.current.reduced = reduced;
    live.current.carrying = carrying;
    if (carrying) live.current.hide();
  }, [reduced, carrying]);

  useEffect(() => {
    const el = hl.current;
    const area = mid.current;
    const apps = list.current;
    if (!el || !area || !apps) return;
    const fine = window.matchMedia?.("(hover: hover) and (pointer: fine)");
    let top: Edge = { x: 0, v: 0, to: 0 };
    let bottom: Edge = { x: 0, v: 0, to: 0 };
    let pair: { top: Spring; bottom: Spring } = { top: springs.settle, bottom: springs.snap };
    let shown = false;
    let over: Element | null = null;
    let raf = 0;
    let last = 0;
    let grace: ReturnType<typeof setTimeout> | undefined;

    const draw = () => {
      el.style.transform = `translateY(${top.x}px)`;
      el.style.height = `${Math.max(0, bottom.x - top.x)}px`;
    };
    const frame = (now: number) => {
      // dev: a slowed MOTION_SCALE (`?slow=`) slows the springs as it does every duration
      const dt = Math.max(0, now - last) / 1000 / ms(1);
      last = now;
      top = stepEdge(top, pair.top, dt);
      bottom = stepEdge(bottom, pair.bottom, dt);
      if (edgeAtRest(top) && edgeAtRest(bottom)) {
        top = { x: top.to, v: 0, to: top.to };
        bottom = { x: bottom.to, v: 0, to: bottom.to };
        draw();
        raf = 0;
        return;
      }
      draw();
      raf = requestAnimationFrame(frame);
    };
    const place = (app: Element) => {
      const li = app as HTMLElement;
      // the app's place in the middle's own content (its layout box: a sort's glide is a transform and is not counted)
      const y = apps.offsetTop + li.offsetTop;
      const to = { top: y, bottom: y + li.offsetHeight };
      if (!shown || live.current.reduced) {
        // it comes in where the pointer is: no travel from where it last was
        cancelAnimationFrame(raf);
        raf = 0;
        top = { x: to.top, v: 0, to: to.top };
        bottom = { x: to.bottom, v: 0, to: to.bottom };
        draw();
      } else {
        pair = edgeSprings({ top: top.to, bottom: bottom.to }, to);
        top = { ...top, to: to.top };
        bottom = { ...bottom, to: to.bottom };
        if (raf === 0) {
          last = performance.now();
          raf = requestAnimationFrame(frame);
        }
      }
      if (!shown) {
        shown = true;
        el.setAttribute("data-on", "");
      }
    };
    const hide = () => {
      clearTimeout(grace);
      over = null;
      if (!shown) return;
      shown = false;
      // it fades where it is: whatever edge was still moving stops there
      cancelAnimationFrame(raf);
      raf = 0;
      el.removeAttribute("data-on");
    };
    live.current.hide = hide;
    const leave = () => {
      clearTimeout(grace);
      over = null;
      if (shown) grace = setTimeout(hide, HIGHLIGHT_GRACE);
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === "touch" || fine?.matches === false) return;
      if (live.current.carrying || apps.classList.contains("sr-sorting") || performance.now() < live.current.quietUntil) {
        hide();
        return;
      }
      const app = (e.target as Element | null)?.closest?.("li[data-rail-id]:not(.sr-rule)") ?? null;
      if (app === over) return;
      if (app === null || !apps.contains(app)) {
        leave();
        return;
      }
      clearTimeout(grace);
      over = app;
      place(app);
    };
    area.addEventListener("pointermove", onMove);
    area.addEventListener("pointerover", onMove);
    area.addEventListener("pointerleave", leave);
    return () => {
      area.removeEventListener("pointermove", onMove);
      area.removeEventListener("pointerover", onMove);
      area.removeEventListener("pointerleave", leave);
      cancelAnimationFrame(raf);
      clearTimeout(grace);
      live.current.hide = () => {};
    };
  }, [on, hl, mid, list]);

  // the sidebar opened or closed beside the rail: hover is ignored while its spring settles, and what was lit goes
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    live.current.quietUntil = performance.now() + HIGHLIGHT_QUIET;
    live.current.hide();
    const rail = nav.current;
    rail?.setAttribute("data-quiet", "");
    const t = setTimeout(() => rail?.removeAttribute("data-quiet"), HIGHLIGHT_QUIET);
    return () => {
      clearTimeout(t);
      rail?.removeAttribute("data-quiet");
    };
  }, [quietKey, nav]);
}

/** The highlight's rules, for the rail's stylesheet: `--sr-hl` its fill. */
export function highlightCss(cell: number): string {
  return `
.sr-mid { position: relative; }
.sr-hl { position: absolute; top: 0; left: 50%; width: ${cell}px; height: ${cell}px; margin-left: ${-cell / 2}px; border-radius: 14px; background: var(--sr-hl);
  pointer-events: none; opacity: 0; will-change: transform; transition: opacity ${HIGHLIGHT_OUT}ms var(--sn-out); }
.sr-hl[data-on] { opacity: 1; transition-duration: ${duration.quick}ms; }
@media (forced-colors: active) { .sr-hl { display: none; } }
`;
}
