// The guest view of the web app: it shows only Code, and in it only the sessions the guest started. A guest is a login the edge says is one (its `welcome` names `guest_view`),
// never anything the page or its address says. The edge treats it as a full login (the owner's decision), so this narrows what the page draws and protects nothing.
import { useSyncExternalStore } from "react";

import { newId } from "./platform/random.ts";

// Kept on the page's own storage so a refresh draws the guest view from its first frame, before the connection's `welcome` says it again.
const KEY = "sylo.guest";

function stored(): boolean {
  try {
    return globalThis.localStorage?.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

function store(said: boolean): void {
  try {
    if (said) {
      globalThis.localStorage?.setItem(KEY, "1");
    } else {
      globalThis.localStorage?.removeItem(KEY);
    }
  } catch {
    // No storage (native, or a page that refuses it): the flag lives in memory alone.
  }
}

let on = stored();
const listeners = new Set<() => void>();

/** The edge's word, from each `welcome` of the connection: a guest connection is told `guest_view`, any other never is. */
export function setGuest(said: boolean): void {
  store(said);
  if (on === said) {
    return;
  }
  on = said;
  for (const listener of listeners) {
    listener();
  }
}

export function isGuest(): boolean {
  return on;
}

/** Calls `listener` whenever the flag changes; returns what ends it. */
export function onGuestChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether this page's connection is a guest's, re-read when the edge's word changes. */
export function useGuest(): boolean {
  return useSyncExternalStore(subscribe, isGuest, isGuest);
}

/** The screens of the onboarding group that are signing in, and so the guest's too: every other one (name, egg, walk, where, arrival) is the person's own. */
const GUEST_SIGN_IN_SCREENS: ReadonlySet<string> = new Set(["sign-in", "verify", "phone", "phone-code", "country", "join", "new-device"]);

/**
 * Whether a route belongs to the guest: Code (and its old address), and the sign-in routes. `first` is the route's first segment, `second` the one under
 * the onboarding group (a guest's page can hold a stale `/name` before the connection says it is a guest's, or be opened on it, and must leave it).
 */
export function guestMayVisit(first: string | undefined, second?: string): boolean {
  if (first === "(onboarding)") {
    return second !== undefined && GUEST_SIGN_IN_SCREENS.has(second);
  }
  return first === "code" || first === "remote" || first === "web-login" || first === "dev-sign-in" || first === "pairing";
}

/** The one folder a guest's Code sessions start in, whatever the page or a frame says. */
export const GUEST_FOLDER = "~/Developer/sylo-cloud";

/** The last 12 hex digits of every session id a guest's page makes ("guest" and a zero), which is how its list tells its own sessions from the owner's after a refresh. */
const GUEST_ID_TAIL = "677565737400";

/** A new session's id: a UUID, ending in the guest mark when this page is a guest's. */
export function newSessionId(): string {
  const id = newId();
  return isGuest() ? `${id.slice(0, 24)}${GUEST_ID_TAIL}` : id;
}

/** Whether a session id was made by a guest's page. */
export function isGuestSession(id: string | undefined): boolean {
  return id?.endsWith(`-${GUEST_ID_TAIL}`) === true;
}
