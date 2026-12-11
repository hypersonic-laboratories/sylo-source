/**
 * Moving through where your Sylo lives: each page writes the person's answer first, then opens the page the answers lead to, so the page
 * shown and the page a relaunch opens are always the same one.
 */
import { type Href, router } from "expo-router";
import { CHROME_HERE } from "@/features/chrome/here";
import { answerFirstRun, HANDS_HERE, useHands } from "@/features/hands/store";
import { backTo } from "@/features/onboarding/back-to";
import { entryRoute, leftWhere, STEP_ROUTE, setWhere, useOnboarding, WHERE_CONTEXT } from "@/state/onboarding";

import { AFTER_CHROME, type AllowAnswer, afterAllow, type ComputerRecord, computer, pastAllow, whereRoute } from "./route";

/** The computer's record as kept, or a new one (a page opened by its address before the choice was kept). */
export function computerRecord(): ComputerRecord {
  const kept = useOnboarding.getState().where;
  return kept !== null && kept.where === "computer" ? kept : computer();
}

/** Keeps `patch` on the computer's record and says the page it leads to (null where none does). */
export function keepWhere(patch: Partial<Omit<ComputerRecord, "where">>): Href | null {
  const next = { ...computerRecord(), ...patch };
  setWhere(next);
  return whereRoute(next, false, WHERE_CONTEXT) as Href | null;
}

/** How long after one move on a second is taken for the same press (ms): the egg's and every other step's own guard. */
const MOVE_GUARD_MS = 800;
let movedAt = Number.NEGATIVE_INFINITY;

/**
 * One press, one move: a second tap while the next page comes in (easy on the web) would push it twice, or settle twice and fade the egg in twice.
 * True when this move may go; the moves below take it before anything changes.
 */
export function mayMove(now: number = Date.now()): boolean {
  if (now - movedAt < MOVE_GUARD_MS) return false;
  movedAt = now;
  return true;
}

/** Keeps `patch` on the computer's record, then opens the page it leads to (pushed, so Back returns here). */
export function goOn(patch: Partial<Omit<ComputerRecord, "where">>, how: "push" | "replace" = "push") {
  // a press pushes; a replace is the page going on by itself (Approve once the computer joined), never a second tap
  if (how === "push" && !mayMove()) return;
  const route = keepWhere(patch);
  if (route === null) return;
  // a window with no hands has nothing to allow: past the permissions page at once, never opened only to be replaced as it lands
  if (route === "/where/allow" && !mayAllow()) {
    passAllow(null, how);
    return;
  }
  if (how === "push") router.push(route);
  else router.replace(route);
}

/**
 * A move begun from Pod once the walk is over. The layout opens only the `where` pages for it, and its end leads back to the app, never
 * on along the walk. Not kept: a relaunch part way opens the app, and the move in carries on without the page.
 */
let fromSettings = false;

/** Whether the pages of where your Sylo lives are open for a move begun from Pod, not for the walk. */
export function movingFromSettings(): boolean {
  return fromSettings;
}

/** Pod's move in: keeps `patch` as `keepWhere` does and says the page it leads to, opened for the move rather than the walk. */
export function moveFromSettings(patch: Partial<Omit<ComputerRecord, "where">>): Href | null {
  const route = keepWhere(patch);
  if (route !== null) fromSettings = true;
  return route;
}

/** The step is settled: on to the egg, with no way back into the setup; a move begun from Pod goes back to the app instead. */
export function settle() {
  if (mayMove()) settleNow();
}

/** The same, as the page goes on by itself (moved in: ThisComputer's end), never a press: not guarded. */
export function settleNow() {
  if (fromSettings) {
    fromSettings = false;
    router.replace(entryRoute(useOnboarding.getState()) as Href);
    return;
  }
  router.replace(STEP_ROUTE[leftWhere()] as Href);
}

/** The cloud, chosen on the first page or instead of a computer part way: nothing to set up, on to the egg. */
export function toCloud() {
  if (!mayMove()) return;
  setWhere({ where: "cloud" });
  settleNow();
}

/** Back from a page of the setup: the page before it, or the first page where nothing is under it (opened by a relaunch), coming in as Back does. */
export function back(fallback = "/where") {
  if (router.canGoBack()) router.back();
  else backTo(fallback);
}

/**
 * Whether this window may have something to allow: Computer use in this build and window, and a host that didn't say it has none (not asked
 * yet still may). A Mac with neither has no permissions page.
 */
export function mayAllow(): boolean {
  return HANDS_HERE && useHands.getState().state !== null;
}

/**
 * Past the permissions page: kept as passed, then on to Sylo in Chrome where this build has it, else to Keep it on. A Chrome that is
 * connected already (`linked`) has nothing to ask, so the page is not shown. Set up later also answers Computer use's offer ("later"), so it
 * doesn't open over the app afterwards; Continue and `null` (a window with nothing to allow) answer nothing, so that offer still links the Mac.
 */
export function goPastAllow(answer: AllowAnswer | null, how: "push" | "replace" = "push", linked = false) {
  // the page passed by itself (nothing to allow) replaces, right after the press that opened it: only a press is guarded
  if (how === "push" && !mayMove()) return;
  passAllow(answer, how, linked);
}

/** The move past the permissions page, once the press (if any) has its guard. */
function passAllow(answer: AllowAnswer | null, how: "push" | "replace", linked = false) {
  const past = answer === null ? { route: afterAllow(CHROME_HERE && !linked), firstRun: null } : pastAllow(answer, CHROME_HERE && !linked);
  if (past.firstRun !== null) answerFirstRun(past.firstRun);
  setWhere({ ...computerRecord(), allowed: true });
  if (how === "push") router.push(past.route as Href);
  else router.replace(past.route as Href);
}

/** Past Sylo in Chrome, added or skipped: on to Keep it on. */
export function goPastChrome() {
  if (!mayMove()) return;
  router.push(AFTER_CHROME as Href);
}
