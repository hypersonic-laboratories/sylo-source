// Whether this install is pinned to a server the person chose, for the readers that decide what a pinned install hides and can't wait for the
// pin: a link opened at a cold start, a row drawn, the onboarding's facts. Kept current by the store module (core/platform/storage.ts), which
// reads the pin; imports nothing, so any module may ask. A build that offers no server never sets it: it stays "no", as before the feature.
//
// "unknown" is a build that offers a server whose pin isn't read yet: it counts as pinned, so nothing a pinned install hides is offered or read
// in that moment (a pairing link opened before the read is refused, not taken for the cloud's).

import type { Pin } from "./pin.ts";

export type PinnedState = "no" | "yes" | "unknown";

let state: PinnedState = "no";
let edge: string | undefined;
let server: Pin | undefined;
const listeners = new Set<() => void>();

/** Whether what a pinned install hides is hidden now: pinned, or not known yet in a build that offers a server. */
export function isPinned(): boolean {
  return state !== "no";
}

export function pinnedState(): PinnedState {
  return state;
}

/** The pinned server's edge origin (`https://` and its host), for a reader that names the edge outside a session; undefined unless pinned. */
export function pinnedEdge(): string | undefined {
  return state === "yes" ? edge : undefined;
}

/** The pinned server's public facts (its address, fingerprint and release), for the screens that show them; undefined unless pinned. */
export function pinnedServer(): Pin | undefined {
  return state === "yes" ? server : undefined;
}

/** The store module's word: the pin is not read yet, read (with its edge origin and the pin, or none), or adopted after a choice. */
export function setPinned(next: PinnedState, edgeOrigin?: string, pin?: Pin): void {
  const nextEdge = next === "yes" ? edgeOrigin : undefined;
  const nextServer = next === "yes" ? pin : undefined;
  if (next === state && nextEdge === edge && nextServer === server) {
    return;
  }
  state = next;
  edge = nextEdge;
  server = nextServer;
  for (const listener of listeners) {
    listener();
  }
}

/** Hears each change of the state (./use-pinned.ts, for the screens that draw it); returns the stop. */
export function subscribePinned(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
