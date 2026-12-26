// Whether the person is looking at the app, as the chat connection and the live browser screens read it: the platform's own word for the app going to the
// background (AppState: on the web it is the page's `visibilitychange`), with a grace for a short trip.
//
//   appPresence.isAway()               // true once the app has been in the background for good: the connection has been let go of
//   appPresence.isHidden()             // true in the background, inside the grace: the connection is kept, and the server is told nobody is looking
//   appPresence.subscribe(listener)    // heard "hidden" (kept for a short trip: say so), "away" (let go now), "front" (in front again with the connection
//                                      // kept), "back" (in front after "away": connect), each with how long the app was in the background
//   (the app's own is ./app-presence-platform.ts, which reads AppState; this file has no platform in it, so a test can drive it)
//   appPresence.keep(holding)          // a screen that shows a browser, or the Music player while its play-ahead window fills, says it is holding one in the background;
//                                      // and a chat with another person while a message of the person's own is on its way to it (core/chats/sending.ts), which
//                                      // calls `recheck` once it has its answer
//   appPresence.hold(holding)          // the same, kept on this side alone: the chat while a message waits for its ack (or, on the web, while its connection is
//                                      // open); the device's keeper is not told, so it raises no cover and runs no service for it
//   appPresence.needs(ready)           // the connection says it can be kept: the server must be able to be told the app is hidden (client protocol, rule 1018)
//   appPresence.recheck()              // a screen stopped holding: the grace ends with it
//   appPresence.lost()                 // the connection closed inside the grace: nothing is kept any more, so the grace ends now
//   appPresence.beforeAway(hook)       // runs first when the grace ends, while the connection (if it is still there) can carry a goodbye: the views close here
//
// An app switch, the notification shade, the share sheet or a call are seconds in the background. While a live browser screen is in use the app keeps its
// connection through such a trip (`BACKGROUND_GRACE_MS`), because the connection is what carries the view: the edge ends every view its opener's connection
// opened, and a view of the person's own Chrome cannot resume after a lost message (its counters are strict), so a connection let go of for a second costs the
// whole view, a new offer and the first picture. A message the person wrote and your Sylo has not taken holds it too (a connection not open yet included),
// and on the web an open connection does, so a tab switch is not a new connection and a whole sync; these are held on this side alone (`hold`), with no cover
// and no service of the native keeper's, so a phone that suspends the app ends them and the message goes on the return, as before. The
// connection says it is hidden (`visibility`, rule 1018), so the server counts nobody as looking and asks
// for a notification, a payment or a Vault request as it would with the connection closed (backend API spec, rule 111). With nothing held, or a server that
// cannot be told, the app lets go at once, as it always did.
//
// The grace is a timer, and a system may suspend the app before it fires; on Android React Native's timers do not run in the background at all, and from
// Android 15 the system blocks a backgrounded app's network about 5 s after its activity stops. Nothing here depends on the timer: the server lets go of a
// connection hidden past its limit (rule 1018), a connection that closes inside the grace ends it (`lost`), and a return that finds the grace over lets go
// first, so the connection starts again whichever of the late timer and the app's `active` is heard first. The grace also ends on the word of the app's
// native keeper (modules/sylo-keep, `keeper` below), which keeps the network for it and has a timer that runs in the background.
/** How long the app keeps its connection and its live browser screens after it goes to the background, when something holds them (`keep`). */
export const BACKGROUND_GRACE_MS = 30_000;
/** How long a screen that stopped holding a view may be gone before the grace ends for it: a view asked for again in the same breath is no end. */
export const RECHECK_MS = 1_000;

export type PresenceEvent = "hidden" | "away" | "back" | "front";

export interface AppPresence {
  /** The app has been in the background past the grace (or with nothing held): its connection is let go of until it is in front again. */
  isAway(): boolean;
  /** The app is in the background inside the grace: its connection is kept and the server is told it is hidden. */
  isHidden(): boolean;
  /** Heard with how long the app was in the background, in milliseconds: 0 for "hidden" and "away" at the moment it left. */
  subscribe(listener: (event: PresenceEvent, backgroundMs: number) => void): () => void;
  /** `holding` says whether a screen of this app shows a live browser now: asked as the app goes to the background. Returns the way to stop. */
  keep(holding: () => boolean): () => void;
  /**
   * `holding` says whether the chat holds the connection through a trip, and whether it can (it is asked of no `needs`): the grace runs for it as for `keep`, but
   * only while the app's own code runs, as the device's keeper is never told of it. That keeper covers the window whenever the app goes inactive on iOS and runs
   * a service on Android: a live view's needs, not a message's. Returns the way to stop.
   */
  hold(holding: () => boolean): () => void;
  /** `ready` says whether the connection can be kept through a trip: asked as the app goes to the background, and all of them must say so. Returns the way to stop. */
  needs(ready: () => boolean): () => void;
  /** What `keep` reads may have changed: in the grace, with nothing held any more, the connection is let go of now. */
  recheck(): void;
  /**
   * The connection closed while the app is hidden in its grace: nothing is kept any more (the system took the network, or the server let go), so the grace ends
   * now and the return is `back` (connect at once), never `front` (ask a dead socket whether it is there).
   */
  lost(): void;
  /**
   * Runs `hook` first when the grace ends (before `away` is told), whatever ended it: what must say its goodbyes while the connection is still there, in this
   * order. The views close here (a detached lease in the person's own Chrome is handed back; a cloud box's task they took control of stays held, rule 343), and the chat is let go of after. Returns the way to stop.
   */
  beforeAway(hook: () => void): () => void;
  /**
   * A clock that stands still while the app is in the background: what a view measures the silence of its pictures with, so a trip to the background
   * is not a page that stopped drawing, and the picture on return is not dimmed before the first one of the return has had its moment.
   */
  now(): number;
}

/**
 * The device's own keeper of a short trip to the background (modules/sylo-keep): on Android a started service that holds the app above the system's background
 * bar, so the network is not blocked and the sockets are not destroyed seconds after the activity stops; on iOS a background task. It runs the grace's timer
 * natively (the app's own do not run in the background) and says when it is over.
 */
export interface PresenceKeeper {
  /** A live view is held now (`holds()`): said on every change while the app is in front, as the keeper only starts when the app goes to the background holding one. */
  setHolding(holding: boolean): void;
  /** Hears the keeper say the grace is over (its timer, or the system's end of the task). Returns the way to stop. */
  onOver(listener: () => void): () => void;
}

export interface PresenceParts {
  readonly onState: (listener: (state: string) => void) => () => void;
  /** The device's native keeper of the grace; none where the app has none (the web, a build from before the module). */
  readonly keeper?: PresenceKeeper | undefined;
  readonly later: (ms: number, run: () => void) => () => void;
  readonly graceMs?: number | undefined;
  /** The wall clock (`Date.now`). */
  readonly clock?: () => number;
}

export function createAppPresence(parts: PresenceParts): AppPresence {
  const grace = parts.graceMs ?? BACKGROUND_GRACE_MS;
  const listeners = new Set<(event: PresenceEvent, backgroundMs: number) => void>();
  const keepers = new Set<() => boolean>();
  const holders = new Set<() => boolean>();
  const needers = new Set<() => boolean>();
  const farewells = new Set<() => void>();
  // (an app launched in the background connects as it did: it has no screen holding anything, and `back` only starts a connection that is started)
  let away = false;
  let kept = false;
  let cancelGrace: (() => void) | undefined;
  let cancelRecheck: (() => void) | undefined;
  const clock = parts.clock ?? Date.now;
  // the time the app has spent in the background, and since when it has been
  let hidden = 0;
  let hiddenSince: number | undefined;
  const tell = (event: PresenceEvent, backgroundMs = 0): void => {
    for (const listener of [...listeners]) {
      listener(event, backgroundMs);
    }
  };
  const leave = (): void => {
    cancelGrace?.();
    cancelGrace = undefined;
    cancelRecheck?.();
    cancelRecheck = undefined;
    kept = false;
    if (!away) {
      away = true;
      for (const hook of [...farewells]) {
        try {
          hook();
        } catch {
          // a goodbye that fails must not keep the connection from being let go of
        }
      }
      tell("away", hiddenSince === undefined ? 0 : clock() - hiddenSince);
    }
  };
  const keeperHolds = (): boolean => [...keepers].some((holding) => holding()) && [...needers].every((ready) => ready());
  const holds = (): boolean => keeperHolds() || [...holders].some((holding) => holding());
  // what the native keeper is told: whether a live view is held, whenever that may have changed (it starts only for the app going to the background with one held)
  const tellKeeper = (): void => parts.keeper?.setHolding(keeperHolds());
  const wentToBackground = (): void => {
    hiddenSince ??= clock();
    if (away || kept) {
      return;
    }
    if (holds()) {
      kept = true;
      cancelGrace = parts.later(grace, leave);
      tell("hidden");
    } else {
      leave();
    }
  };
  const cameBack = (): void => {
    const gone = hiddenSince === undefined ? 0 : clock() - hiddenSince;
    if (hiddenSince !== undefined) {
      hidden += gone;
      hiddenSince = undefined;
    }
    // a return that finds the grace over lets go first: the timer may have been held back with the app (the system suspended it), and then it is not
    // for the timer to say whether the connection survived
    if (kept && gone >= grace) {
      leave();
    }
    cancelGrace?.();
    cancelGrace = undefined;
    cancelRecheck?.();
    cancelRecheck = undefined;
    const wasAway = away;
    away = false;
    kept = false;
    // back inside the grace: nothing was let go of, nothing is opened again
    tell(wasAway ? "back" : "front", gone);
  };
  parts.onState((state) => {
    if (state === "background") {
      wentToBackground();
    } else if (state === "active") {
      cameBack();
    }
    tellKeeper();
  });
  // the keeper's word that the grace is over comes from its own timer, which runs when the app's do not: the same end as the timer's, and once
  parts.keeper?.onOver(() => {
    if (kept) {
      leave();
    }
    tellKeeper();
  });
  return {
    isAway: () => away,
    isHidden: () => kept,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    now: () => (hiddenSince ?? clock()) - hidden,
    keep: (holding) => {
      keepers.add(holding);
      tellKeeper();
      return () => {
        keepers.delete(holding);
        tellKeeper();
      };
    },
    hold: (holding) => {
      holders.add(holding);
      return () => void holders.delete(holding);
    },
    needs: (ready) => {
      needers.add(ready);
      tellKeeper();
      return () => {
        needers.delete(ready);
        tellKeeper();
      };
    },
    lost: () => {
      if (kept) {
        leave();
      }
    },
    beforeAway: (hook) => {
      farewells.add(hook);
      return () => void farewells.delete(hook);
    },
    recheck: () => {
      tellKeeper();
      if (!kept || cancelRecheck !== undefined || holds()) {
        return;
      }
      // (a view that ended may be asked for again in the same breath, by the screen that shows it: it is looked at again after a moment)
      cancelRecheck = parts.later(RECHECK_MS, () => {
        cancelRecheck = undefined;
        if (kept && !holds()) {
          leave();
        }
      });
    },
  };
}
