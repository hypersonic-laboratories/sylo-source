// Whether this install is pinned (./pinned.ts), for a component that draws what a pinned install hides: it draws again when the pin is chosen,
// changed or left, as the store module tells the state each time it adopts a pin.
import { useSyncExternalStore } from "react";
import type { Pin } from "./pin.ts";
import { isPinned, pinnedServer, subscribePinned } from "./pinned.ts";

export function usePinned(): boolean {
  return useSyncExternalStore(subscribePinned, isPinned, isPinned);
}

/** The pinned server's public facts, for a screen that shows them; drawn again on the same changes. */
export function usePinnedServer(): Pin | undefined {
  return useSyncExternalStore(subscribePinned, pinnedServer, pinnedServer);
}
