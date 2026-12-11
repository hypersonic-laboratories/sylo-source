/**
 * Which starters that need something connected (./starters.ts) are still worth offering: one that says "Connect your email and ..." is wrong to a person
 * whose email is connected, and wrong while the accounts are not read, or cannot be connected from this device. Read from the connect source's state,
 * the same one the guide and Settings follow.
 */
import type { ConnectorsState } from "@/features/onboarding/connect/source";
import { emailConnected } from "../onboarding/guide/tasks";

import type { StarterNeeds } from "./starters";

/** Whether a working account of a provider that serves calendars is listed. */
export function calendarConnected(state: ConnectorsState): boolean {
  const serving = new Set(state.providers.filter((p) => p.calendar === true).map((p) => p.id));
  return state.accounts.some((a) => serving.has(a.provider) && !a.lapsed);
}

/** Whether a starter with this need is still to be offered: nothing needed always, email or calendar only once the accounts are read and it is not there. */
export function canOffer(needs: StarterNeeds, state: ConnectorsState | undefined): boolean {
  if (needs === "nothing") return true;
  // only a read that worked: after a failed first read (an offline cold launch) the accounts listed are none, which says nothing of what is connected
  if (state?.status !== "ready") return false;
  return needs === "email" ? !emailConnected(state) : !calendarConnected(state);
}
