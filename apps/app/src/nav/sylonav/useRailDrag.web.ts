/**
 * The rail's hold-and-drag (Rail.web.tsx): an app held (a still pointer for a moment, or a mouse that starts moving while pressed) lifts, follows the pointer up
 * and down the column, and the others make room where it would land (./rail-drag.ts works out where); let go and it lands there, the record taking the new
 * place, every app gliding from where it was drawn to where it now is.
 *
 *   press ─ hold (or a mouse drag) ─▶ lifted ─ move ─▶ the others part ─ release ─▶ the record's place, a glide into it
 *                                         └─ Escape, a lost pointer, the window losing focus ─▶ back where it was
 *
 * The moves are the elements' own transforms, set as the pointer moves (no render per move): React draws the column again only when a drag starts or ends
 * (the divider shows while a drag is on) and when the record answers. A finger that holds still and lets go opens the app's menu, as a long press did, since
 * a touch screen has no right click; a finger that moves before the hold is a scroll, left to the browser.
 */
import { type PointerEvent as ReactPointerEvent, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { columnAt, columnAtRest, type Landing, landingAt, type RailColumn, sameLanding, startOf, topsOf } from "./rail-drag";
import { CELL } from "./rail-fit";

/** How long a still pointer holds before the app lifts (ms): a finger longer than a mouse, which can also lift by starting to move. */
const HOLD_TOUCH = 320;
const HOLD_MOUSE = 220;
/** How far a mouse moves while pressed before it is a drag, and how far a finger may drift before the hold is a scroll instead (px). */
const MOUSE_START = 5;
const SLOP = 9;
/** Near the scroller's top or bottom edge the column scrolls under a lifted app, faster the nearer (px, px a frame). */
const EDGE = 32;
const SCROLL_MAX = 12;
/** The glide into place, matching the CSS (Rail.web.tsx): past it a landing the record never answered goes back. */
const SETTLE_MS = 260;

interface Press {
  readonly id: string;
  readonly pointerId: number;
  readonly mouse: boolean;
  readonly anchor: HTMLElement;
  readonly x0: number;
  readonly y0: number;
  readonly column: RailColumn;
  readonly start: Landing;
  readonly first: number;
  x: number;
  y: number;
  timer: ReturnType<typeof setTimeout> | null;
  lifted: boolean;
  grab: number;
  rest: Map<string, number>;
  landing: Landing | null;
  raf: number | null;
  off: () => void;
}

export interface RailDragArgs {
  list: RefObject<HTMLUListElement | null>;
  scroller: RefObject<HTMLDivElement | null>;
  column: RailColumn;
  /** Takes the landing as the record's place; true when the column will be drawn again in its new order. */
  drop: (id: string, landing: Landing) => boolean;
  /** A finger held still and let go: the app's menu. */
  onStillHold: (id: string, anchor: HTMLElement) => void;
}

const slots = (list: HTMLElement): HTMLElement[] => Array.from(list.querySelectorAll<HTMLElement>(":scope > li[data-rail-id]"));
const keyOf = (el: HTMLElement): string => el.dataset.railId ?? "";
const shift = (dy: number): string => (Math.abs(dy) < 0.5 ? "" : `translate3d(0, ${dy}px, 0)`);

export function useRailDrag(args: RailDragArgs) {
  const live = useRef(args);
  live.current = args;
  const [dragging, setDragging] = useState<string | null>(null);
  const press = useRef<Press | null>(null);
  // the landing the record took: where each app was drawn as it let go, and the order the column will be drawn in once the record answers
  const flip = useRef<{ tops: Map<string, number>; lifted: string; was: string; timer: ReturnType<typeof setTimeout> } | null>(null);

  const listEl = () => live.current.list.current;

  /** Every app back to its own place, gliding (the CSS's transition), the lifted one settling as it lands. */
  const home = useCallback((lifted: string | null) => {
    const list = listEl();
    if (!list) return;
    for (const el of slots(list)) {
      el.style.transform = "";
      if (keyOf(el) === lifted) el.classList.remove("sr-lifted");
    }
  }, []);

  /** The press is over: its listeners go, and a lifted app lands (`commit`) or goes back. */
  const end = useCallback(
    (commit: boolean) => {
      const p = press.current;
      if (!p) return;
      press.current = null;
      if (p.timer) clearTimeout(p.timer);
      if (p.raf !== null) cancelAnimationFrame(p.raf);
      p.off();
      const list = listEl();
      if (!p.lifted || !list) return;
      list.classList.remove("sr-sorting");
      const landing = p.landing;
      const moves = commit && landing !== null && !sameLanding(landing, p.start);
      const was = orderOf(list);
      if (moves && live.current.drop(p.id, landing)) {
        // the record took it: what each app is drawn at now is where its glide starts once the column is drawn again (`settle`)
        const tops = new Map<string, number>();
        for (const el of slots(list)) tops.set(keyOf(el), el.getBoundingClientRect().top);
        if (flip.current) clearTimeout(flip.current.timer);
        flip.current = {
          tops,
          lifted: p.id,
          was,
          // the column is drawn again in the same frame or the next; a record that never answers leaves nothing hanging in the air
          timer: setTimeout(() => {
            if (flip.current?.was !== was) return;
            flip.current = null;
            home(p.id);
          }, SETTLE_MS),
        };
      } else home(p.id);
      setDragging(null);
    },
    [home],
  );

  /** Where the lifted app is drawn, and (when the place under it changes) where the others make room. */
  const track = useCallback(() => {
    const p = press.current;
    const list = listEl();
    if (!p?.lifted || !list) return;
    const box = list.getBoundingClientRect();
    const rests = [...p.rest.values()];
    const lo = p.first - CELL / 4;
    const hi = Math.max(...rests) + CELL / 4;
    const top = Math.min(Math.max(p.y - box.top - p.grab, lo), hi);
    const own = p.rest.get(p.id) ?? 0;
    const landing = landingAt(p.column, p.id, top + CELL / 2, p.first);
    const els = slots(list);
    for (const el of els) if (keyOf(el) === p.id) el.style.transform = `translate3d(0, ${top - own}px, 0)`;
    if (sameLanding(landing, p.landing) || landing === null) return;
    p.landing = landing;
    const preview = topsOf(columnAt(p.column, p.id, landing), p.first);
    for (const el of els) {
      const key = keyOf(el);
      if (key === p.id) continue;
      el.style.transform = shift((preview.get(key) ?? 0) - (p.rest.get(key) ?? 0));
    }
  }, []);

  /** Near the scroller's edges, the column scrolls under the lifted app; the place under it follows. */
  const scroll = useCallback(() => {
    const p = press.current;
    const scroller = live.current.scroller.current;
    if (!p?.lifted) return;
    p.raf = requestAnimationFrame(scroll);
    if (!scroller || scroller.scrollHeight <= scroller.clientHeight + 1) return;
    const r = scroller.getBoundingClientRect();
    const up = p.y - r.top;
    const down = r.bottom - p.y;
    const dy = up < EDGE ? -SCROLL_MAX * (1 - Math.max(up, 0) / EDGE) : down < EDGE ? SCROLL_MAX * (1 - Math.max(down, 0) / EDGE) : 0;
    if (dy === 0) return;
    const before = scroller.scrollTop;
    scroller.scrollTop = before + dy;
    if (scroller.scrollTop !== before) track();
  }, [track]);

  const lift = useCallback(() => {
    const p = press.current;
    const list = listEl();
    if (!p || p.lifted || !list) return;
    if (p.timer) clearTimeout(p.timer);
    p.timer = null;
    p.lifted = true;
    // the column as drawn while a drag is on (the divider showing), from the same numbers the CSS draws
    p.rest = topsOf(columnAtRest(p.column, true), p.first);
    p.grab = p.y - list.getBoundingClientRect().top - (p.rest.get(p.id) ?? 0);
    p.landing = p.start;
    list.classList.add("sr-sorting");
    for (const el of slots(list)) if (keyOf(el) === p.id) el.classList.add("sr-lifted");
    try {
      list.setPointerCapture(p.pointerId);
    } catch {
      // a pointer already gone: its up or cancel ends the press
    }
    setDragging(p.id);
    p.raf = requestAnimationFrame(scroll);
    track();
  }, [scroll, track]);

  const onPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLUListElement>) => {
      if (press.current || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      const list = e.currentTarget;
      const li = (e.target as Element).closest<HTMLElement>("li[data-rail-id]");
      const anchor = li?.querySelector<HTMLElement>("a");
      if (!li || !anchor || li.parentElement !== list) return;
      const column = live.current.column;
      const id = keyOf(li);
      const start = startOf(column, id);
      if (!start) return;
      const first = slots(list)[0]?.offsetTop ?? 0;
      const mouse = e.pointerType === "mouse";
      const ac = new AbortController();
      const p: Press = {
        id,
        pointerId: e.pointerId,
        mouse,
        anchor,
        x0: e.clientX,
        y0: e.clientY,
        x: e.clientX,
        y: e.clientY,
        column,
        start,
        first,
        timer: null,
        lifted: false,
        grab: 0,
        rest: new Map(),
        landing: null,
        raf: null,
        off: () => ac.abort(),
      };
      press.current = p;
      p.timer = setTimeout(lift, mouse ? HOLD_MOUSE : HOLD_TOUCH);
      const opts = { signal: ac.signal, capture: true };
      window.addEventListener(
        "pointermove",
        (ev) => {
          if (ev.pointerId !== p.pointerId) return;
          p.x = ev.clientX;
          p.y = ev.clientY;
          if (!p.lifted) {
            const far = Math.hypot(p.x - p.x0, p.y - p.y0);
            if (mouse && far > MOUSE_START) lift();
            else if (!mouse && far > SLOP) end(false);
            return;
          }
          ev.preventDefault();
          track();
        },
        opts,
      );
      window.addEventListener(
        "pointerup",
        (ev) => {
          if (ev.pointerId !== p.pointerId) return;
          if (p.lifted) {
            swallowClick();
            // a finger held still and let go: the menu a long press opens, as the rail had it before it sorted
            const still = !mouse && Math.hypot(p.x - p.x0, p.y - p.y0) <= SLOP;
            end(!still);
            if (still) live.current.onStillHold(p.id, p.anchor);
          } else end(false);
        },
        opts,
      );
      window.addEventListener("pointercancel", (ev) => ev.pointerId === p.pointerId && end(false), opts);
      window.addEventListener("blur", () => end(false), opts);
      window.addEventListener(
        "keydown",
        (ev) => {
          if (ev.key !== "Escape") return;
          if (p.lifted) {
            ev.preventDefault();
            ev.stopPropagation();
          }
          end(false);
        },
        opts,
      );
      // a lifted finger moves the app, not the page; the browser's own long-press menu never comes up over a hold
      list.addEventListener("touchmove", (ev) => p.lifted && ev.preventDefault(), { signal: ac.signal, passive: false });
      list.addEventListener(
        "contextmenu",
        (ev) => {
          if (mouse && !p.lifted) return;
          ev.preventDefault();
          ev.stopPropagation();
        },
        opts,
      );
    },
    [end, lift, track],
  );

  /**
   * The column drawn again (Rail.web.tsx calls this as its order changes, before the frame is painted): each app starts where it was drawn as the drag let go
   * and glides into its new place.
   */
  const settle = useCallback(() => {
    const f = flip.current;
    const list = listEl();
    if (!f || !list || orderOf(list) === f.was) return;
    flip.current = null;
    clearTimeout(f.timer);
    const els = slots(list);
    for (const el of els) {
      el.style.transition = "none";
      el.style.transform = "";
    }
    for (const el of els) {
      const was = f.tops.get(keyOf(el));
      if (was !== undefined) el.style.transform = shift(was - el.getBoundingClientRect().top);
    }
    // the starting places are drawn before the glide is asked for
    void list.offsetHeight;
    for (const el of els) {
      el.style.transition = "";
      el.style.transform = "";
      if (keyOf(el) === f.lifted) el.classList.remove("sr-lifted");
    }
  }, []);

  useEffect(
    () => () => {
      end(false);
      if (flip.current) clearTimeout(flip.current.timer);
    },
    [end],
  );

  return { dragging, onPointerDown, settle };
}

/** The column's order as drawn; a divider with nothing after it (drawn only while a drag is on) is not part of it. */
const orderOf = (list: HTMLElement): string => {
  const keys = slots(list).map(keyOf);
  if (keys[keys.length - 1] === "rule") keys.pop();
  return keys.join(" ");
};

/** The click a released drag would make on the app under it: not a press. */
function swallowClick(): void {
  const stop = (ev: MouseEvent) => {
    ev.preventDefault();
    ev.stopPropagation();
  };
  window.addEventListener("click", stop, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", stop, { capture: true }), 60);
}
