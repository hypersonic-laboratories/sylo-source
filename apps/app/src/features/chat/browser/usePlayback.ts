/**
 * usePlayback: Sylo's actions, played on the page sketch. The turn's browser log (store: every action
 * in order, `url` when it brought a new page) says what happened; this hook turns the newest action
 * into a small scene, so the card and the live view show cause before effect:
 *
 *   aim    the cursor glides to the block the action names (the page as it was before it)
 *   press  it lands: a ripple, the button's beat, the box ticks, the chip is picked
 *   type   "Filled in …": the value types in, a character every 55 ms
 *   rest   a click that left the page: the next page crossfades in, and the cursor steps out until
 *          Sylo's next action names something on it (`leaving` is the page going out, drawn under
 *          the new one while it fades in)
 *
 *   const play = usePlayback(turn.id, turn.browser);   // { page, geo, state, typing, pressed, point, ripple }
 *
 * - Seeded or scrolled-back cards mount at rest: the page drawn as the log leaves it, nothing plays.
 * - Only the newest action plays; anything that arrived with it is already settled (catch-up never
 *   queues a backlog of little animations).
 * - Reduce Motion: the cursor jumps (Cursor crossfades it), nothing types (the value is there).
 * - A new turn holding the session (Sylo going on after you answered) starts its own log: the scene
 *   starts over on the page the session is on.
 * - Timers advance the phases (no state is set in an effect's body; React Compiler rules).
 */
import { useEffect, useState } from "react";

import { useReducedMotion } from "@/design";

import type { AssistantItem } from "../store";
import {
  applyAction,
  findTarget,
  hotPoint,
  idlePoint,
  layoutPage,
  normalizeUrl,
  type PageAction,
  type PageLayout,
  type PageSpec,
  pageFor,
  parseAction,
  type SketchState,
  settle,
  shownValue,
  syloValue,
  type Target,
} from "./pages";

type Browser = NonNullable<AssistantItem["browser"]>;
type LogEntry = NonNullable<Browser["log"]>[number];
type Phase = "rest" | "aim" | "press" | "type";
type Point = { x: number; y: number };

type Scene = {
  turnId: string;
  /** The page the session opened on (needed while no action has brought a new one). */
  first: string;
  /** Log entries played. */
  n: number;
  /** The page on screen (lags the store's while a click lands on the page it leaves). */
  url: string;
  /** Where the newest action takes the page. */
  to: string;
  phase: Phase;
  act: PageAction;
  target: Target | null;
  typed: number;
  press: number;
  /** Where the cursor rests (page units). */
  point: Point | null;
  /** The page changed under the cursor: it steps out until Sylo's next action names something. */
  away: boolean;
  /** The page a click leaves, and every action it saw (drawn under the next page while it fades in). */
  leave: { url: string; actions: string[] } | null;
  /** Leaving now (cleared once the next page has faded in). */
  left: { url: string; actions: string[] } | null;
};

export type Playback = {
  page: PageSpec;
  geo: PageLayout;
  state: SketchState;
  typing: { field: string; count: number } | null;
  pressed: { block: string; item?: string; key: number } | null;
  /** The cursor, in page units. */
  point: Point;
  /** Sylo's hand is on this page (it has pointed at something here; after a click that changed the page, not until the next). */
  pointed: boolean;
  /** The newest press, for its ripple (page units; re-key on `key`). */
  ripple: { key: number; x: number; y: number } | null;
  /** The page going out while the next one fades in over it. */
  leaving: { page: PageSpec; geo: PageLayout; state: SketchState } | null;
};

const AIM = 420;
const AIM_CALM = 180;
const PRESS = 260;
const KEY = 55;
/** The crossfade between two pages (in-place swaps; under Reduce Motion it stays: it's a fade). */
export const PAGE_FADE = 220;

/** The page the session was on after the first `m` actions, and what Sylo did on it since it arrived. */
function pageAt(log: LogEntry[], m: number, first: string): { url: string; actions: string[] } {
  let url = first;
  let from = 0;
  // never past the log's end, whatever the caller's count
  const end = Math.min(m, log.length);
  for (let i = 0; i < end; i++) {
    const u = log[i].url;
    if (u) {
      url = normalizeUrl(u);
      from = i + 1;
    }
  }
  return { url, actions: log.slice(from, end).map((e) => e.action) };
}

/** The page the session is on now, as Sylo's actions left it (where you start when you take the wheel). */
export function pageNow(b: Browser): { url: string; state: SketchState } {
  const log = b.log ?? [];
  const here = pageAt(log, log.length, normalizeUrl(b.session.url));
  const s = settle(pageFor(here.url, b.session.title), here.actions);
  return { url: here.url, state: { ...s, focus: undefined, read: undefined } };
}

function begin(turnId: string, b: Browser): Scene {
  const log = b.log ?? [];
  const now = normalizeUrl(b.session.url);
  const here = pageAt(log, log.length, now);
  const page = pageFor(here.url, b.session.title);
  const last = log[log.length - 1];
  const act = parseAction(last?.action);
  // the newest action's mark stays where it was made, if it was made on this page
  const target = here.actions.length ? findTarget(page, act, settle(page, here.actions.slice(0, -1)).revealed) : null;
  const point = target ? hotPoint(page, layoutPage(page), target) : null;
  return {
    turnId,
    first: now,
    n: log.length,
    url: here.url,
    to: here.url,
    phase: "rest",
    act,
    target,
    typed: Infinity,
    press: 0,
    point,
    away: false,
    leave: null,
    left: null,
  };
}

/** The scene for the newest action (the log grew while you watched). */
function next(s: Scene, log: LogEntry[]): Scene {
  const m = log.length;
  const e = log[m - 1];
  const before = pageAt(log, m - 1, s.first);
  const beforePage = pageFor(before.url);
  const base = settle(beforePage, before.actions);
  const act = parseAction(e.action);
  const to = e.url ? normalizeUrl(e.url) : before.url;
  const keep = { turnId: s.turnId, first: s.first, n: m, to, act, typed: 0, press: s.press, left: s.left };
  if (to !== before.url && act.verb !== "open") {
    // a click that leaves the page lands on the page it leaves, then the next one comes in
    const t = findTarget(beforePage, act, base.revealed);
    if (t)
      return {
        ...keep,
        url: before.url,
        phase: "aim",
        target: t,
        point: hotPoint(beforePage, layoutPage(beforePage), t) ?? s.point,
        away: false,
        leave: { url: before.url, actions: [...before.actions, e.action] },
      };
  }
  if (to !== before.url)
    return { ...keep, url: to, phase: "rest", target: null, point: s.point, away: true, leave: null, left: { url: before.url, actions: before.actions } };
  const t = findTarget(beforePage, act, base.revealed);
  if (!t) return { ...keep, url: to, phase: "rest", target: null, point: s.point, away: s.away, leave: null };
  return {
    ...keep,
    url: to,
    phase: "aim",
    target: t,
    point: hotPoint(beforePage, layoutPage(beforePage, base.revealed), t) ?? s.point,
    away: false,
    leave: null,
  };
}

export function usePlayback(turnId: string, b: Browser): Playback {
  const reduced = useReducedMotion();
  const log = b.log ?? [];
  const [stored, setScene] = useState<Scene>(() => begin(turnId, b));
  // the cause arrives as a prop (the store applied an action): the scene starts in this render, and
  // this render draws it too. (Drawing the stored scene until the re-render read past the end of a
  // shorter log, when the session moved on to a newer turn while the view was open: a crash.)
  let scene = stored;
  if (stored.turnId !== turnId || log.length < stored.n) scene = begin(turnId, b);
  else if (log.length > stored.n) scene = next(stored, log);
  if (scene !== stored) setScene(scene);

  const { phase, n, typed, url, target } = scene;
  useEffect(() => {
    if (phase === "aim") {
      const t = setTimeout(
        () => setScene((s) => (s.n === n && s.phase === "aim" ? { ...s, phase: "press", press: s.press + 1 } : s)),
        reduced ? AIM_CALM : AIM,
      );
      return () => clearTimeout(t);
    }
    if (phase === "press") {
      const t = setTimeout(
        () =>
          setScene((s) => {
            if (s.n !== n || s.phase !== "press") return s;
            // the click took the page somewhere: it comes in, and the cursor steps out (where it
            // pressed means nothing on the new page)
            if (s.to !== s.url) return { ...s, url: s.to, phase: "rest", target: null, away: true, left: s.leave, leave: null };
            if (s.act.verb === "fill" && !reduced) return { ...s, phase: "type", typed: 0 };
            return { ...s, phase: "rest", typed: Infinity };
          }),
        PRESS,
      );
      return () => clearTimeout(t);
    }
    if (phase === "type" && target) {
      const page = pageFor(url);
      const length = shownValue(page, target.block, syloValue(page, target.block)).length;
      const t = setTimeout(
        () =>
          setScene((s) =>
            s.n !== n || s.phase !== "type" ? s : s.typed + 1 >= length ? { ...s, phase: "rest", typed: Infinity } : { ...s, typed: s.typed + 1 },
          ),
        KEY,
      );
      return () => clearTimeout(t);
    }
  }, [phase, n, typed, url, target, reduced]);

  // the page that went out is dropped once the next one has faded in over it
  const { left } = scene;
  useEffect(() => {
    if (!left) return;
    const t = setTimeout(() => setScene((s) => (s.left === left ? { ...s, left: null } : s)), PAGE_FADE + 60);
    return () => clearTimeout(t);
  }, [left]);

  // what's drawn: the page on screen, as the log leaves it (before the newest action while the cursor is still on its way)
  const now = normalizeUrl(b.session.url);
  const page = pageFor(url, url === now ? b.session.title : undefined);
  const landed = phase !== "aim";
  let state: SketchState;
  if (url === scene.to) {
    const here = pageAt(log, n, scene.first);
    const onThisPage = here.url === url ? here.actions : [];
    // the newest action belongs to this page (no url of its own): hold its effect until the press lands
    const newestHere = n > 0 && !log[n - 1]?.url && onThisPage.length > 0;
    state = settle(page, landed || !newestHere ? onThisPage : onThisPage.slice(0, -1));
  } else {
    // the page being left: everything before the newest action, then the press itself
    const before = pageAt(log, n - 1, scene.first);
    const base = settle(page, before.actions);
    state = landed ? applyAction(page, base, scene.act, target) : base;
  }
  // a closed browser keeps its page, not Sylo's hand on it (no caret, no reading wash)
  if (b.closedAt) state = { ...state, focus: undefined, read: undefined };
  const geo = layoutPage(page, state.revealed);
  const point = scene.point ?? idlePoint(geo);
  const clicks = scene.act.verb === "click" || scene.act.verb === "choose";
  let leaving: Playback["leaving"] = null;
  if (left && left.url !== url) {
    const lp = pageFor(left.url);
    const ls = settle(lp, left.actions);
    leaving = { page: lp, geo: layoutPage(lp, ls.revealed), state: ls };
  }
  return {
    leaving,
    page,
    geo,
    state,
    typing:
      phase === "type" && target
        ? { field: target.block, count: typed }
        : phase === "press" && scene.act.verb === "fill" && !reduced && target
          ? { field: target.block, count: 0 }
          : null,
    pressed: target && clicks ? { block: target.block, item: target.item, key: scene.press } : null,
    point,
    pointed: !!scene.point && !scene.away,
    ripple: scene.press > 0 && target && scene.act.verb !== "read" && scene.point ? { key: scene.press, x: scene.point.x, y: scene.point.y } : null,
  };
}
