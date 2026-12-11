/**
 * Whether a session the thread was opened on is really not there, so that "That session isn't here" is said only of one that is gone: never while the list has not
 * answered, while it is a kept picture, while its computer is away or not heard yet, and never for the moment between a start and the list that first names the run, or
 * a push that leaves a session out while the list is asked again. Its computer's own answer has to leave it out for `goneWait.ms` together.
 */
import { useEffect, useRef, useState } from "react";
import { sessionsOf, useSessions } from "./data/sessions";
import { keptHostOf } from "./kept";
import type { Session } from "./model";
import { awayOf } from "./presence";
import type { Snapshot } from "./source";
import { isKeptView, useCode } from "./store";

/** How long a session the computer's list leaves out is held as still coming (`ms`; a render test of what is drawn after the wait sets it to 0). */
export const goneWait = { ms: 5000 };

/** Whether a list names `key`, under any of the names a session goes by. */
export const namesSession = (sessions: readonly Pick<Session, "key" | "run" | "session">[], key: string): boolean =>
  sessions.some((s) => s.key === key || s.run === key || s.session === key);

/** Pure: the list is the computers' own answer, and it names `key` under none of the names a session goes by. */
export function answeredWithout(snap: Snapshot, kept: boolean, key: string, host: string | undefined): boolean {
  if (!snap.loaded || snap.unavailable || kept) return false;
  if (namesSession(snap.sessions, key)) return false;
  // nothing says which computer it is on: no computer's answer will ever name it, so the wait is the one for a start's first list
  if (host === undefined) return true;
  // its computer away, or not heard from yet, has not said what it holds; one no longer linked has
  const known = snap.hosts.find((h) => h.id === host);
  return known === undefined || (awayOf(known) === undefined && known.unheard !== true);
}

/** True once the computers' own lists have left `key` out for `goneWait.ms` running, while the thread holds no session for it (`held`). */
export function useGone(key: string, held: boolean): boolean {
  // one yes or no, not the list: the thread asking draws again when its session is named or dropped, never for another session's line
  const named = useSessions((s) => namesSession(sessionsOf(s), key));
  const without = useCode((s) => !held && !named && answeredWithout({ ...s.snapshot, sessions: [] }, isKeptView(s.snapshot), key, keptHostOf(key)));
  // each stretch without the session is its own wait: a timer that fired for an earlier one never counts for the next, not even for the frame before its effect runs
  const stretch = useRef(0);
  const was = useRef<{ key: string; without: boolean }>({ key, without: false });
  if (without && (!was.current.without || was.current.key !== key)) stretch.current += 1;
  was.current = { key, without };
  const now = stretch.current;
  const [fired, setFired] = useState(-1);
  useEffect(() => {
    if (!without) return;
    const t = setTimeout(() => setFired(now), goneWait.ms);
    return () => clearTimeout(t);
  }, [without, now, key]);
  return without && (fired === now || goneWait.ms === 0);
}
