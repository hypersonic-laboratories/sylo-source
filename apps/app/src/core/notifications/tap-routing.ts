// Where a tap on a notification goes, and when. The tap that launched the app from closed is read as soon as the notifications core starts,
// which is before the session is published and before the routes are up: opened then, it was dropped (onboarding looked unfinished while the
// session still read as loading) or overridden (the entry route's redirect came after it). So a tap waits here until the app can take it,
// and opens its place once:
//
//   waiting  the session is loading, the routes aren't up, or the entry route hasn't chosen yet   a tap is held (the newest one)
//   open     the routes are up past the entry, and onboarding is over                           a held tap opens; a new one at once
//   closed   the routes are up and the person is in onboarding                                  a tap opens nothing, as before
//
// A tap is opened once by its notification's id: expo-notifications can tell the launch's tap twice (its last response, read at start,
// and its listener), and a core made again (a new session) reads the last response again.

export type TapReadiness = "waiting" | "open" | "closed";

/** A tap on one of our notifications: the notification's id, when the OS gave one, and the kind it carried. */
export interface Tap {
  readonly id: string | undefined;
  readonly kind: string | undefined;
  /** The link a tap came as, where it came through the activity's own record (core/links/held-link.ts) and not as a notification response. */
  readonly link?: string;
}

/** The facts readiness is read from: the session's phase, the root navigator, the route shown, and the onboarding walk. */
export interface TapFacts {
  readonly sessionLoading: boolean;
  /** Whether the root navigator is mounted and holds its state. */
  readonly routesUp: boolean;
  /** The route shown: "/" is the entry, which redirects once the session is read. */
  readonly at: string;
  readonly onboardingOver: boolean;
}

export function tapReadiness(facts: TapFacts): TapReadiness {
  if (facts.sessionLoading || !facts.routesUp || facts.at === "/") {
    return "waiting";
  }
  return facts.onboardingOver ? "open" : "closed";
}

/** How many opened taps' ids are remembered, against one told twice: a launch's, and a few after it. */
const REMEMBERED = 20;

export class TapRouting {
  readonly #open: (kind: string | undefined, link: string | undefined) => void;
  #readiness: TapReadiness = "waiting";
  #held: Tap | undefined;
  readonly #opened: string[] = [];

  constructor(open: (kind: string | undefined, link: string | undefined) => void) {
    this.#open = open;
  }

  /** A tap, from the launch's last response or the listener. */
  heard(tap: Tap): void {
    if (tap.id !== undefined && this.#opened.includes(tap.id)) {
      return;
    }
    if (this.#readiness === "open") {
      this.#route(tap);
    } else if (this.#readiness === "waiting") {
      this.#held = tap;
    }
  }

  /** The app's readiness changed: a held tap opens once it's open, and goes if the person is in onboarding. */
  setReadiness(readiness: TapReadiness): void {
    this.#readiness = readiness;
    if (readiness === "waiting") {
      return;
    }
    const held = this.#held;
    this.#held = undefined;
    if (held !== undefined && readiness === "open") {
      this.#route(held);
    }
  }

  #route(tap: Tap): void {
    if (tap.id !== undefined) {
      this.#opened.push(tap.id);
      if (this.#opened.length > REMEMBERED) {
        this.#opened.shift();
      }
    }
    this.#open(tap.kind, tap.link);
  }
}
