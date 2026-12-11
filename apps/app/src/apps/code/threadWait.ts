// Remote's wait: the thread's bones, drawn ONCE per visit by ONE owner, the layout (./CodeApp.tsx), over a thread that is laid out under it and not seen. This is the
// state of that layer as pure steps, and the small store the layout makes for itself (no module state: a layout that unmounts takes its wait with it).
//
// The layer stands from the layout's first render (`opens`, from the address) and is taken down exactly once, in one commit, by one of three events:
//   drawn    the thread's rows are painted (the Transcript's `onDrawn`)
//   nothing  the host answered, and there is nothing for bones to stand for: a read refused, a session that answered with no lines, a session it will not read, a list with no
//            sessions, Remote off. Each is a fact of the host's answer (RemoteThread.tsx `nothingToShow`), never an in-between state: a cache paint is not an answer
//   cap      the wait ran out (WAIT_MAX, from the later of the layer going up and a source being attached: ./CodeApp.tsx)
// A session released stays released for the visit. The layer goes up again only on the person's own switch to a session not yet released; a navigation the app makes
// itself (a started session's address, a run carried on) releases its destination first (`release`, `quiet`).

/**
 * How long the layer stands before it gives up, so the composer is reachable when a thread never draws. It is the safety net, not a pace: a cap in a normal launch would show
 * the pill, composer, approval card and chips over an empty body (measured: rows arrive 3.2-4.8 s after the bones on a loaded Android emulator, past the 4 s of the empty chat's hold).
 */
export const WAIT_MAX = 10_000;

export type WaitWhy = "drawn" | "nothing" | "cap";

export interface WaitState {
  /** The layer stands (an episode). */
  readonly standing: boolean;
  /** The session (or "new") on show, as the last screen to publish it said. */
  readonly target: string | undefined;
  /** Sessions whose wait is over this visit. */
  readonly released: readonly string[];
  /** Counts the times the layer went up: a cap timer belongs to one. */
  readonly episode: number;
  /** The next target published is a destination the app chose: it is released, never waited for. */
  readonly quiet: boolean;
}

/** The first state of a visit: the layer stands when the address opens a thread (`layoutOpensThread`, lazy/remoteThread.ts). */
export const waitStart = (opens: boolean): WaitState => ({ standing: opens, target: undefined, released: [], episode: 0, quiet: false });

/** Whether the thread is hidden and the bones drawn: the layer stands and the session on show is not released. */
export const held = (s: WaitState): boolean => s.standing && !(s.target !== undefined && s.released.includes(s.target));

const add = (released: readonly string[], key: string): readonly string[] => (released.includes(key) ? released : [...released, key]);

/** A screen says which session is on show. Goes up only for the person's own switch to one not released; a released one lowers it. */
export function waitFor(s: WaitState, key: string): WaitState {
  if (s.quiet) return { ...s, target: key, released: add(s.released, key), standing: false, quiet: false };
  if (s.released.includes(key)) return { ...s, target: key, standing: false };
  if (!s.standing && s.target !== key) return { ...s, target: key, standing: true, episode: s.episode + 1 };
  return s.target === key ? s : { ...s, target: key };
}

/** The wait of `key` is over. A release of another key never lowers the layer. */
export function release(s: WaitState, key: string): WaitState {
  const released = add(s.released, key);
  return { ...s, released, standing: s.target === key ? false : s.standing };
}

/** The person went to a page that is not a thread (settings, a new session): the layer comes down and the session on show is released for the visit. */
export function leave(s: WaitState): WaitState {
  return { ...s, standing: false, released: s.target === undefined ? s.released : add(s.released, s.target) };
}

/** The wait ran out: the session on show is released with it. */
export const cap = leave;

/** The app is about to navigate on its own to a destination not known yet: whatever it publishes next is released. */
export const quietly = (s: WaitState): WaitState => ({ ...s, quiet: true });

export interface Wait {
  readonly get: () => WaitState;
  readonly subscribe: (listener: () => void) => () => void;
  readonly waitFor: (key: string) => void;
  /** `why` is told to the dev log, once per release that lowers the layer. */
  readonly release: (key: string, why: WaitWhy) => void;
  readonly leave: () => void;
  readonly cap: () => void;
  readonly quiet: () => void;
}

/** The wait of one layout: a store of its own. */
export function createWait(opens: boolean, log: (why: WaitWhy, key: string | undefined) => void = devLog): Wait {
  let state = waitStart(opens);
  // a release that came before its screen published the session on show (a child's effect runs before its parent's): told when the layer comes down for it
  const early = new Map<string, WaitWhy>();
  const listeners = new Set<() => void>();
  const set = (next: WaitState) => {
    if (next === state) return;
    state = next;
    for (const l of listeners) l();
  };
  return {
    get: () => state,
    subscribe: (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    waitFor: (key) => {
      const was = held(state);
      set(waitFor(state, key));
      if (was && !held(state)) log(early.get(key) ?? "nothing", key);
      early.delete(key);
    },
    release: (key, why) => {
      const was = held(state);
      if (state.target !== key) early.set(key, why);
      set(release(state, key));
      if (was && !held(state)) log(why, key);
    },
    leave: () => set(leave(state)),
    cap: () => {
      const was = held(state);
      const key = state.target;
      set(cap(state));
      if (was) log("cap", key);
    },
    quiet: () => set(quietly(state)),
  };
}

/** The release of a visit, for a film to count (dev builds only, no content). */
function devLog(why: WaitWhy): void {
  if (__DEV__) console.debug(`[remote-wait] release ${why}`);
}
