/**
 * Whether phone calls are live on this device or coming soon (release.ts `calls`). Coming soon greys every way in and a tap opens the one sheet
 * (./CallsSoonSheet). The edge decides who may call: it syncs call settings only to an account it offers calls to (its testers while calls are
 * tested), so an account whose settings arrived has them live on any of its devices, and everyone else sees Coming soon.
 */
import { useSyncExternalStore } from "react";

import { RELEASE } from "@/release";
import { useSession } from "@/session/session";

import { callsComingSoon, callsLive, callsTurnedAway } from "./soon-state";
import { useCalls } from "./store";

/** Whether the edge has offered this account calls: it sent the call settings. */
function useOffered(): boolean {
  return useCalls((s) => s.settings.held !== undefined);
}

export function useCallsLive(): boolean {
  return callsLive(RELEASE.calls, useOffered());
}

export function useCallsComingSoon(): boolean {
  return callsComingSoon(RELEASE.calls, useOffered());
}

const noStore = () => () => {};

/** Whether this account's chat has had its first sync, which carries the call settings to an account the edge offers calls to. */
function useSynced(): boolean {
  const chat = useSession((s) => s.chat);
  return useSyncExternalStore(chat?.subscribe ?? noStore, () => chat?.getSnapshot().hasSynced === true);
}

/** Whether a page of calls (Phone calls, Your voice, Calls) is turned away to Settings with the sheet: ./soon-state `callsTurnedAway`. */
export function useCallsTurnedAway(): boolean {
  return callsTurnedAway(RELEASE.calls, useOffered(), useSynced());
}
