// The vault's copy is written as the app goes to the background: a system may end the app there without another word, and the copy's own timer
// would not have fired. `presence` is the app's presence (core/app-presence.ts); this file has no platform in it, so a test can drive it.
import type { AppPresence } from "../app-presence.ts";

/** Has `vault` write what its copy waits to keep when the app is hidden or let go of. Returns the way to stop. */
export function flushCopyInBackground(vault: { flushCopy(): void }, presence: Pick<AppPresence, "subscribe">): () => void {
  return presence.subscribe((event) => {
    if (event === "hidden" || event === "away") {
      vault.flushCopy();
    }
  });
}
