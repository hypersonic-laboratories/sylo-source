// The web: the sign-in walk's screens (./walk) are a chunk of their own, so a signed-in first load carries none of them. It is asked for when the walk is about to
// be shown (an address of the walk, the session settling signed out, the root's redirect into it, Log out opening), and the root's redirect waits for it, so the
// walk's first frame is its own screen. A slow line is not a broken one: a walk screen still waiting draws nothing (the canvas, as before the routes start) and
// draws itself the moment the chunk arrives, however late. A load that fails, or a minute with no answer while the walk is waited on, reaches the error screen,
// as a chunk's failure: Start again loads the page afresh (core/errors/chunk-failure.ts), keeping what it already has in the cache.
import { type ComponentType, createElement, useEffect, useState, useSyncExternalStore } from "react";

import { chunkFailure } from "@/core/errors/chunk-failure";

import type * as WalkModule from "./walk";

type Screens = typeof WalkModule.WALK_SCREENS;

/** How long the walk is waited on with no answer before it says so: a script request of the web build never times out by itself, and 107 KB that has not
 * come in a minute is not coming (the slowest line measured took 11 s). */
const WALK_WAIT_MS = 60_000;
/** How long after the last reader stopped waiting a new one carries the same wait on: the root's redirect hands the wait to the walk's screen in one commit. */
const HANDOVER_MS = 1_000;

/** One download of the chunk. The browser's loader asks for a script once, so there is never a second beside one on its way. */
interface Download {
  readonly promise: Promise<Screens>;
  /** It failed to load (a script error, the page answered for a file a deploy took away), marked as a chunk's. */
  error?: Error;
}

/** The table once any download has answered, however late: a walk screen drawn after that is an ordinary component. */
let screens: Screens | undefined;
let download: Download | undefined;
/** When the walk began to be waited on by something drawing it (the routes held for it, a walk screen still blank), never by a preload no one waits on. */
let waitingSince: number | undefined;
let readers = 0;
let lastLeft = Number.NEGATIVE_INFINITY;
let deadline: ReturnType<typeof setTimeout> | undefined;
/** The error a wait that ran out throws, the same one on every draw of it (React draws a screen that threw once more before the boundary shows). */
let stall: { since: number; error: Error } | undefined;

const listeners = new Set<() => void>();
const tell = () => {
  for (const heard of [...listeners]) heard();
};
const follow = (heard: () => void): (() => void) => {
  listeners.add(heard);
  return () => listeners.delete(heard);
};

function fetchWalk(): Download {
  if (download !== undefined && download.error === undefined) return download;
  const started: { promise?: Promise<Screens>; error?: Error } = {};
  started.promise = import("./walk").then(
    (walk) => {
      screens = walk.WALK_SCREENS;
      waitingSince = undefined;
      clearTimeout(deadline);
      tell();
      return walk.WALK_SCREENS;
    },
    (error: unknown) => {
      started.error = chunkFailure(error);
      tell();
      throw started.error;
    },
  );
  // whoever asked handles the failure their own way; a preload asks no one
  started.promise.catch(() => undefined);
  download = started as Download;
  return download;
}

/** Something drawing the walk starts waiting on it; the returned function ends that. The minute counts from the first of them, carried across a handover. */
function startWaiting(): () => void {
  if (screens === undefined && readers === 0 && (waitingSince === undefined || Date.now() - lastLeft > HANDOVER_MS)) {
    waitingSince = Date.now();
    clearTimeout(deadline);
    deadline = setTimeout(tell, WALK_WAIT_MS);
  }
  readers += 1;
  return () => {
    readers -= 1;
    if (readers === 0) lastLeft = Date.now();
  };
}

/** The wait ran out: a minute with no answer while something drawing the walk waited (or has just handed the wait on). */
function ranOut(): boolean {
  if (screens !== undefined || waitingSince === undefined) return false;
  const waited = readers > 0 || Date.now() - lastLeft <= HANDOVER_MS;
  return waited && Date.now() - waitingSince >= WALK_WAIT_MS;
}

/** Where the walk is, as `useWalkReady` and the walk's screens read it (an external store: a change is told, the minute running out included). */
function statusNow(): "arrived" | "failed" | "ran-out" | "waiting" {
  if (screens !== undefined) return "arrived";
  if (download?.error !== undefined) return "failed";
  return ranOut() ? "ran-out" : "waiting";
}

function stallError(since: number): Error {
  if (stall?.since !== since) stall = { since, error: chunkFailure(new Error("The sign-in's screens did not arrive within a minute")) };
  return stall.error;
}

/** The table, asked for where it isn't here: a failure is marked as a chunk's; a download that goes quiet is never given up on here. */
export function loadWalk(): Promise<Screens> {
  return screens === undefined ? fetchWalk().promise : Promise.resolve(screens);
}

/** Asks for the walk's chunk ahead of the walk. Whatever becomes of it leaves nothing behind: the minute is counted only once something drawing the walk waits. */
export function preloadWalk(): void {
  if (screens === undefined) fetchWalk();
}

/**
 * Whether what draws the walk may go on: the walk is not `needed`, its chunk has arrived, its download failed (the walk's screen asks once more) or a minute
 * passed with no answer (the walk's screen says so). Asks for it when needed. Read as an external store, so the commit it lets go of is the same synchronous one
 * the session's own changes make: a step that leaves at once (signed out, on a link to Join) is gone before the browser paints it.
 */
export function useWalkReady(needed: boolean): boolean {
  // what it reads lies outside React (the download, the clock), which the compiler cannot see change: it would keep the first answer
  "use no memo";
  const status = useSyncExternalStore(follow, statusNow, statusNow);
  const waits = needed && status !== "arrived";
  useEffect(() => {
    if (!waits) return undefined;
    if (download === undefined) fetchWalk();
    return startWaiting();
  }, [waits]);
  return !waits || status !== "waiting";
}

/** The screen for the walk's route `key` (its path under src/app, without the extension): what the route file exports as its default. */
export function walkScreen(key: string): ComponentType {
  return function WalkScreen(props: object) {
    // what it reads lies outside React (the table, its download, the clock), which the compiler cannot see change: it would keep the first answer
    "use no memo";
    const status = useSyncExternalStore(follow, statusNow, statusNow);
    // decided once for this screen: the download it waits on, if the table isn't here yet (one that failed before is asked for again)
    const [mine] = useState(() => (screens === undefined ? fetchWalk() : undefined));
    useEffect(() => (screens === undefined ? startWaiting() : undefined), []);
    const screen = screens?.[key]?.();
    if (screen) return createElement(screen as ComponentType<object>, props);
    if (mine?.error) throw mine.error;
    if (status === "ran-out" && waitingSince !== undefined) throw stallError(waitingSince);
    return null;
  };
}
