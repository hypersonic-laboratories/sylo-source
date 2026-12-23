import type { AppPresence } from "../app-presence.ts";

/** The part of the chat the app's presence drives. */
export interface PresenceChat {
  start(): void;
  stop(): void;
  /** Asks an open connection whether it is still there, `quick` for one the system may have taken while the app was away. */
  retryNow(quick?: boolean): void;
  /** Tells the server whether the app is out of sight (client protocol, rule 1018). */
  setHidden(hidden: boolean): void;
  /** The app came to the front or left it, whatever becomes of the connection: what the device's releases to open rest on (people spec, rule 67). */
  setInFront(inFront: boolean): void;
  /** Whether the connection is open and the server can be told so. */
  readonly takesVisibility: boolean;
  /** Whether the connection is open. */
  readonly isOpen: boolean;
  /** Whether a message of the person's waits for your Sylo's ack. */
  readonly hasUnconfirmed: boolean;
  /** Hears the chat change (any change: the caller reads what it needs). Returns the way to stop. */
  subscribe(listener: () => void): () => void;
  /** Hears an open connection close under the app (not the app letting go of it). Returns the way to stop. */
  onClosed(listener: () => void): () => void;
}

/** A return after this long in the background asks the connection quickly whether the system took it: it may have, and a view cannot be served on another. */
export const QUICK_CHECK_AFTER_MS = 2_000;

/** How the chat follows the app's presence on this platform. */
export interface PresenceOptions {
  /**
   * The desktop app: a full device that holds the Vault and answers sign-ins by itself, so it stays connected while its window is hidden, covered or closed to
   * the menu bar, and never tells the server it is hidden (the server lets go of a hidden connection after `HIDDEN_LIMIT_MS`, which would end the connection
   * this keeps). A phone or the web gives way as it always did: this is the one place the platform decides it.
   */
  readonly staysConnected?: boolean;
  /**
   * The web: an open connection is kept through the grace of every trip out of sight, told hidden, so a tab switched away from and back is not a new
   * connection and a whole sync, and a reply being written is not cut off. A phone keeps it only for what holds it.
   */
  readonly keepsOpenWhileHidden?: boolean;
}

/**
 * Follows the app to the background and back. The views close before the connection does (`appPresence.beforeAway`, features/chat/browser/live/live.ts). Out of sight for a short trip with a screen holding a live browser, or
 * a message of the person's waiting for its ack, or on the web, the connection is kept and the server is
 * told nobody is looking (rule 1018), so it asks for a notification, a payment or a Vault request as with the connection closed (backend API spec, rule
 * 111); coming back says so, and asks the open connection whether it is still there. Out of sight for good (or with nothing held) the connection is let go
 * of, and connects at once when the person is back instead of waiting out the backoff.
 */
export function followPresence(
  chat: PresenceChat,
  presence: Pick<AppPresence, "subscribe" | "needs" | "hold" | "lost" | "recheck">,
  options: PresenceOptions = {},
): () => void {
  const staysConnected = options.staysConnected === true;
  const keepsOpen = options.keepsOpenWhileHidden === true;
  const unneed = presence.needs(() => chat.takesVisibility);
  // A message waiting for its ack holds the connection, and so does an open one on the web, on this side alone: the device's keeper is not told (it would cover
  // the window on iOS). A connection not open yet is no one looking, and is told hidden on its welcome (rule 1018), so it is kept for the message; an open one
  // whose server can't be told is not.
  const holding = (): boolean => (chat.hasUnconfirmed && (chat.takesVisibility || !chat.isOpen)) || (keepsOpen && chat.takesVisibility);
  const unhold = staysConnected ? () => undefined : presence.hold(holding);
  // whether the connection can be told the app is hidden is half of "a view is held" (`holds()`), and the hold the rest: the keeper is told when either changes
  // (a connection that opens after the view, or closes under it; the message taken), not only at the next change of the app's state
  let was = { takes: chat.takesVisibility, holding: holding() };
  const unwatch = chat.subscribe(() => {
    const now = { takes: chat.takesVisibility, holding: holding() };
    if (now.takes !== was.takes || now.holding !== was.holding) {
      was = now;
      presence.recheck();
    }
  });
  // a connection that closes while the app is hidden is nothing kept any more (Android 15 destroys a backgrounded app's sockets a few seconds after its activity
  // stops; the server lets go of a hidden one after a minute): the grace ends now, and the person's return is a start, not a question to a dead socket
  const unclosed = chat.onClosed(() => presence.lost());
  const unsubscribe = presence.subscribe((event, backgroundMs) => {
    if (event === "hidden") {
      if (!staysConnected) {
        chat.setHidden(true);
      }
    } else if (event === "away") {
      if (!staysConnected) {
        chat.stop();
      }
    } else if (event === "back") {
      chat.setHidden(false);
      chat.start();
    } else {
      chat.setHidden(false);
      chat.retryNow(backgroundMs >= QUICK_CHECK_AFTER_MS);
    }
  });
  const unfronted = presence.subscribe((event) => chat.setInFront(event === "back" || event === "front"));
  return () => {
    unsubscribe();
    unfronted();
    unneed();
    unhold();
    unwatch();
    unclosed();
  };
}

/**
 * A wake of the running desktop app (core/desktop/wake.ts): connects now if it is not connected, without waiting out the backoff. An open connection is only
 * asked, quickly, whether it is still there. A chat that was stopped stays stopped (`retryNow` leaves it).
 */
export function followWake(chat: Pick<PresenceChat, "retryNow">, wakes: (listener: () => void) => () => void): () => void {
  return wakes(() => chat.retryNow(true));
}
