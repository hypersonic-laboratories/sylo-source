// Keeping the Mac's hands in step with the page, on iOS and Android: nothing to keep. A phone has no host, so nothing is read and no token is
// handed anywhere. The web build takes hands-link.web.ts instead, which Metro picks for an import of "./hands-link" without an extension.
import type { Answer, Hands, HandsState, HostDevice } from "./hands-commands.ts";

export interface HandsLinkOptions {
  readonly hands: Hands;
  /** The session's edge tokens, asked for at each use: undefined while nobody is signed in. */
  readonly token: () => (() => Promise<string>) | undefined;
  /** The device the host signs as, handed with each token (client protocol, rule 972): undefined where this device's keys are the page's. */
  readonly device?: () => (() => Promise<HostDevice | undefined>) | undefined;
  /**
   * The signed-in session's secret, handed to the host once it is linked so it renews its own tokens and its link recovers with no page behind it
   * (`hands_session`): undefined while nobody is signed in with a session (a dev token is never handed). The host never gives it back.
   */
  readonly session?: () => string | undefined;
  /** Calls `ready` whenever the session's token source appears or changes; returns how to stop. The host is handed its token then, not at its next status. */
  readonly onToken?: (ready: () => void) => () => void;
  /** Every status read. Undefined says this window has no hands. */
  readonly onState: (state: HandsState | undefined) => void;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** The wait before a renewal the session couldn't make is tried again (hands-link.web.ts): its own, so the loop's short pauses stay the tests'. */
  /** The wait after which a hand-over that hasn't answered is given up on (hands-link.web.ts): its own, as `retryAfter` is. */
  readonly giveUpAfter?: (ms: number) => Promise<void>;
  readonly retryAfter?: (ms: number) => Promise<void>;
}

export interface HandsLink {
  /** Reads the status again now: after every request the page makes, since only the host says what applied. */
  refresh(): Promise<HandsState | undefined>;
  /** The person's own act, in setup: hands the host one token, so it can ask them itself whether this Mac works for their Sylo. */
  link(): Promise<Answer>;
  stop(): void;
}

export function startHandsLink(_options: HandsLinkOptions): HandsLink {
  return {
    refresh: () => Promise.resolve(undefined),
    link: () => Promise.resolve({ ok: false, code: "unsupported" }),
    stop: () => undefined,
  };
}
