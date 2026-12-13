// The app back in front is a moment to post what the App Store's transactions left waiting: the network may be back, and the person is looking. The
// inbox's own retries wait longer each time, and stand still while the app is in the background.
import type { AppPresence } from "../../app-presence.ts";
import type { AppleInbox } from "./inbox.ts";

/** Nudges the inbox each time the app comes to the front again; returns the stop. */
export function postOnReturn(presence: Pick<AppPresence, "subscribe">, inbox: Pick<AppleInbox, "nudge">): () => void {
  return presence.subscribe((event) => {
    if (event === "back" || event === "front") {
      inbox.nudge();
    }
  });
}
