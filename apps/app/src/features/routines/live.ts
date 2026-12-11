/**
 * The signed-in build's routines, for the designed card and list: the routines core's own hooks (core/routines/use-routines.ts) read from
 * the session, and shaped by ./model.ts. Signing, pausing and stopping all go through those hooks; nothing here reaches past them.
 *
 *   const cards = useLiveCards();                // the cards waiting, what became of the latest, sign, decline
 *   const routines = useLiveRoutines(now, name); // Tasks' Routines as a view, with pause, resume and stop
 *
 * A stop has no outcome this device can read (the core's `remove` says nothing of how it went), so a routine still listed a while after a
 * stop was asked, with nothing on its way any more, says the stop didn't go through (model's STOP_GRACE_MS). When each stop was asked is
 * kept beside the screen, not in it: Your Sylo closes, and a stop asked just before must still be known when it opens again.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import type { RoutineReceipt } from "@/core/chat/store";
import {
  type EditOutcome,
  type RoutineCardShown,
  type RoutineEdit,
  type RoutinesState,
  useRoutineCards,
  useRoutines,
  useWaitingRoutines,
} from "@/core/routines/use-routines";
import { useSession } from "@/session/session";

import { liveRoutinesView, type RoutinesView, STOP_GRACE_MS } from "./model";

/** What the designed routine card draws from, whoever fills it. */
export interface RoutineCardsSource {
  /** The routine cards waiting for the person, oldest first. */
  readonly cards: readonly RoutineCardShown[];
  /** What became of the latest cards this device saw open, newest last. */
  readonly receipts: readonly RoutineReceipt[];
  /** Whether this device can answer a card: false where this build or device has no routines core. */
  readonly canAnswer: boolean;
  /** Signs the card as it was drawn: `reading` is the one that card carried. A card that reads otherwise by now gets no signature. */
  sign(cardId: string, reading: string | undefined): void;
  decline(cardId: string): void;
}

/** What Tasks' Routines draws from, whoever fills it. */
export interface RoutinesSource {
  readonly view: RoutinesView;
  pause(id: string): void;
  resume(id: string): void;
  /** Deletes a routine for good. The page asks first: it can't be taken back. */
  stop(id: string): void;
  /** Changes a routine's title, words or times, signed on this device and sent: what came of it (client protocol, rule 992). */
  edit(id: string, change: RoutineEdit): Promise<EditOutcome>;
  /** Runs a routine now, outside its times (client protocol, rule 132). Its page follows where it stands from the view's `detail.run`, so nothing is returned. */
  runNow(id: string): void;
}

export function useLiveCards(): RoutineCardsSource {
  const chat = useSession((s) => s.chat);
  const core = useSession((s) => s.routines);
  const { cards, receipts, sign, decline } = useRoutineCards(chat, core);
  const canAnswer = core !== undefined;
  // one object while its parts are the same, so the dock handed it draws again only when a card or a receipt moved
  return useMemo(() => ({ cards, receipts, canAnswer, sign, decline }), [cards, receipts, canAnswer, sign, decline]);
}

export function useLiveRoutines(now: number, name: string): RoutinesSource {
  const chat = useSession((s) => s.chat);
  const core = useSession((s) => s.routines);
  // listed wherever there is a chat; acted on only where there is a routines core (the web page lists them and changes them in Chat)
  return useRoutinesFrom(useRoutines(chat, core), chat !== undefined, now, name, useWaitingRoutines(chat, core), core !== undefined);
}

/**
 * When the person asked this device to stop each routine, by the real clock. It outlives the screen: closing Your Sylo mid-stop and
 * opening it again must not lose that a stop was asked, or one that then didn't go through would leave its routine listed as if nothing
 * had been asked of it. It holds routine ids and times, nothing of a routine's content, and only for this run of the app.
 */
let stopsAsked: ReadonlyMap<string, number> = new Map();
const stopsWatched = new Set<() => void>();
const watchStops = (changed: () => void) => {
  stopsWatched.add(changed);
  return () => {
    stopsWatched.delete(changed);
  };
};
const readStops = () => stopsAsked;
function setStops(change: (before: ReadonlyMap<string, number>) => ReadonlyMap<string, number>): void {
  const next = change(stopsAsked);
  if (next === stopsAsked) return;
  stopsAsked = next;
  for (const changed of stopsWatched) changed();
}

/**
 * A second press on one routine's Pause or Resume this soon after the first is its echo. The button turns the moment it is pressed
 * ("Pause" becomes "Resume" while the pause is on its way), so the second tap of a double tap would land on the other word and undo
 * what the first asked.
 */
export const ECHO_MS = 500;

const NONE_WAITING: readonly RoutineCardShown[] = [];

/** The list's view and actions from the core's state (or a sample of it, shaped the same): one path for both. */
export function useRoutinesFrom(
  state: RoutinesState,
  isAvailable: boolean,
  now: number,
  name: string,
  waiting: readonly RoutineCardShown[] = NONE_WAITING,
  canAct = true,
): RoutinesSource {
  const stops = useSyncExternalStore(watchStops, readStops, readStops);
  // the real clock, read again once a stop's grace has passed: a stop that didn't go through says so without waiting for the minute
  const [clock, setClock] = useState(() => Date.now());
  // the soonest grace still to pass, not the newest stop's: of two stops asked apart, the first says it failed when its own grace is up. Read
  // again with each new clock, so the timer then waits on the next one.
  useEffect(() => {
    const at = Date.now();
    const due = [...stops.values()].map((asked) => asked + STOP_GRACE_MS).filter((ends) => ends > clock);
    if (due.length === 0) return;
    const timer = setTimeout(() => setClock(Date.now()), Math.max(0, Math.min(...due) - at) + 50);
    return () => clearTimeout(timer);
  }, [stops, clock]);
  const { isListed, routines, pausedSince } = state;
  // a routine your Sylo no longer lists has stopped (or was never this account's): what was asked of it is forgotten
  useEffect(() => {
    if (!isListed) return;
    const listed = new Set(routines.map((routine) => routine.id));
    setStops((before) => ([...before.keys()].every((id) => listed.has(id)) ? before : new Map([...before].filter(([id]) => listed.has(id)))));
  }, [isListed, routines]);
  const view = useMemo(
    () =>
      liveRoutinesView(
        { isListed, routines, ...(pausedSince === undefined ? {} : { pausedSince }) },
        { isAvailable, canAct, name, now, stops, clock, waiting },
      ),
    [isListed, routines, pausedSince, isAvailable, canAct, name, now, stops, clock, waiting],
  );
  const forget = (id: string) => setStops((before) => (before.has(id) ? new Map([...before].filter(([each]) => each !== id)) : before));
  // when Pause or Resume was last pressed for each routine, to tell a press from its echo
  const pressed = useRef(new Map<string, number>());
  const once = (id: string, ask: (id: string) => void) => {
    const at = Date.now();
    const last = pressed.current.get(id);
    if (last !== undefined && at - last < ECHO_MS) return;
    pressed.current.set(id, at);
    forget(id);
    ask(id);
  };
  return {
    view,
    pause: (id) => once(id, state.pause),
    resume: (id) => once(id, state.resume),
    edit: (id, change) => state.edit(id, change),
    runNow: (id) => void state.runNow?.(id),
    stop: (id) => {
      setClock(Date.now());
      setStops((before) => new Map(before).set(id, Date.now()));
      state.remove(id);
    },
  };
}
