/**
 * The launch screen and the chat's first frame. A signed-in phone's cold start reads what it kept of the chat only once its keys have opened
 * (core/cache), a beat after the chat's header and composer could draw. Drawn at once they stand over an empty list for that beat; so the launch
 * screen stays up until the kept chat's rows are laid out at their newest message, and leaves on that frame.
 *
 *   firstFrame.begin()                    the app's first line: the launch screen is held, and the cap starts
 *   firstFrame.send({ kind: "kept", found })   the cache was open and read: the chat has kept rows (`found`) or none
 *   firstFrame.send({ kind: "mounted" })  the chat list is on screen (Transcript), with its rows or its placeholder
 *   firstFrame.send({ kind: "drawn" })    the list laid out its rows at the newest one (Transcript)
 *   firstFrame.send({ kind: "none" })     the keys won't open, or the device keeps nothing: nothing will be drawn from the cache
 *   firstFrame.send({ kind: "away" })     the app opens on something other than the chat (sign-in, onboarding, joining an account, a link into
 *                                         another app or screen: nav/launch-place.ts says so from the router's own state)
 *
 * The hold is capped (`FIRST_FRAME_CAP_MS`): a phone whose keys are slow still opens, onto the chat's own placeholder (ChatBones) and not an
 * empty chat. The chat list says it is on screen (`mounted`); a cap that runs out before that waits for it, because opening onto nothing is a
 * blank screen. It ends once and does not start again.
 *
 * The wait for the chat list has an end of its own (`FIRST_FRAME_HARD_CAP_MS`). The chat tab mounts only when it is visited, so a launch that
 * opens on any other screen (a link to a Hub page, a Drive folder, a Feed card) has no chat list to wait for, and a hold that waited for one
 * kept the launch screen up for good. Whatever else goes unsignalled, the launch screen leaves by then.
 */

/** How long the launch screen waits for the kept chat before the chat opens anyway, from the app's first line. */
export const FIRST_FRAME_CAP_MS = 2500;

/** The most the launch screen is ever held, from the app's first line, whatever has or has not been said (a screen nobody thought to signal from). */
export const FIRST_FRAME_HARD_CAP_MS = 8000;

/** Why the launch screen left: the kept rows were drawn, there are none to draw, the app is opening elsewhere, the cap ran out, or the hard cap did (`stuck`: nothing said anything). */
export type Reveal = "drawn" | "none" | "away" | "capped" | "stuck";

export type FirstFrameState =
  /** `kept` is "found" once the cache said the chat has rows: the launch screen then waits for them to be drawn, however long up to the cap. */
  | {
      readonly kind: "holding";
      readonly kept: "unknown" | "found";
      /** The chat list is on screen (under the launch screen): what the cap opens onto. */
      readonly mounted: boolean;
      /** The cap ran out before the chat list was on screen: the launch screen leaves as it is. */
      readonly capDue: boolean;
    }
  | { readonly kind: "revealed"; readonly by: Reveal };

export type FirstFrameEvent =
  | { readonly kind: "kept"; readonly found: boolean }
  | { readonly kind: "mounted" }
  | { readonly kind: "drawn" }
  | { readonly kind: "none" }
  | { readonly kind: "away" }
  | { readonly kind: "cap" }
  | { readonly kind: "hardCap" };

export const HOLDING: FirstFrameState = { kind: "holding", kept: "unknown", mounted: false, capDue: false };

/** The hold after `event`: it ends on the first thing that settles it, and an ended hold stays ended. */
export function nextFirstFrame(state: FirstFrameState, event: FirstFrameEvent): FirstFrameState {
  if (state.kind === "revealed") {
    return state;
  }
  switch (event.kind) {
    case "kept":
      return event.found ? { ...state, kept: "found" } : { kind: "revealed", by: "none" };
    case "mounted":
      return state.capDue ? { kind: "revealed", by: "capped" } : { ...state, mounted: true };
    case "drawn":
      return { kind: "revealed", by: "drawn" };
    case "none":
      return { kind: "revealed", by: "none" };
    case "away":
      return { kind: "revealed", by: "away" };
    case "hardCap":
      // its own reason: a screen nobody signals from shows up in the log, and is not taken for a phone whose keys are slow
      return { kind: "revealed", by: "stuck" };
    case "cap":
      // a phone whose keys are very slow has no chat to open onto yet: the launch screen stays until the chat's own placeholder can be drawn
      return state.mounted ? { kind: "revealed", by: "capped" } : { ...state, capDue: true };
  }
}

export type FirstFrameEnv = {
  readonly capMs: number;
  /** The wait for the chat list is over after this, from the app's first line, chat list or none. */
  readonly hardCapMs: number;
  /** Runs `run` after `ms`; returns what cancels it. */
  readonly later: (run: () => void, ms: number) => () => void;
  /** The clock `heldMs` reads (ms); the device's by default. */
  readonly now?: () => number;
};

export interface FirstFrame {
  readonly state: () => FirstFrameState;
  /** Starts the cap. Once. */
  begin(): void;
  send(event: FirstFrameEvent): void;
  /** How long the hold has been on, from `begin` (0 before it): what a log says of a hold that ended. */
  heldMs(): number;
  /** Hears the hold end (at once when it has). */
  onReveal(listener: (by: Reveal) => void): () => void;
}

export function createFirstFrame(env: FirstFrameEnv): FirstFrame {
  let state = HOLDING;
  let began = false;
  let beganAt = 0;
  const now = env.now ?? Date.now;
  let cancelCap: (() => void) | undefined;
  let cancelHardCap: (() => void) | undefined;
  const listeners = new Set<(by: Reveal) => void>();
  const send = (event: FirstFrameEvent) => {
    const before = state;
    state = nextFirstFrame(state, event);
    if (before.kind === "holding" && state.kind === "revealed") {
      cancelCap?.();
      cancelCap = undefined;
      cancelHardCap?.();
      cancelHardCap = undefined;
      for (const listener of [...listeners]) {
        listener(state.by);
      }
    }
  };
  return {
    state: () => state,
    begin: () => {
      if (began) {
        return;
      }
      began = true;
      beganAt = now();
      if (state.kind === "holding") {
        cancelCap = env.later(() => send({ kind: "cap" }), env.capMs);
        cancelHardCap = env.later(() => send({ kind: "hardCap" }), env.hardCapMs);
      }
    },
    send,
    heldMs: () => (began ? Math.max(0, now() - beganAt) : 0),
    onReveal: (listener) => {
      if (state.kind === "revealed") {
        listener(state.by);
        return () => {};
      }
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The app's own: the launch screen (design/splash.ts) and the chat's signals share it. */
export const firstFrame: FirstFrame = createFirstFrame({
  capMs: FIRST_FRAME_CAP_MS,
  hardCapMs: FIRST_FRAME_HARD_CAP_MS,
  later: (run, ms) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
});
