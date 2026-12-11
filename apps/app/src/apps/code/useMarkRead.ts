/**
 * A session on screen is read up to its own time, as its computer's list says it, while it moves (./readState.ts). Only times of the list are stamped, never this
 * device's clock: a phone minutes off could otherwise hide a reply or leave a read session unread. A thread that is mounted and not on screen stamps nothing.
 */
import { useEffect } from "react";

import { useReadState } from "./readState";

/** `at`: the session's time while it is on screen, undefined while it is not. */
export function useMarkRead(key: string, at: number | undefined): void {
  useEffect(() => {
    if (at !== undefined && at > 0) useReadState.getState().markRead(key, at);
  }, [key, at]);
}

/** The later of the times the session is known by (the plane's and the connection's list): the sidebar's dot compares the list's, so reading to the earlier one leaves it on. */
export function readTime(...times: readonly (number | undefined)[]): number | undefined {
  const known = times.filter((t): t is number => t !== undefined && t > 0);
  return known.length === 0 ? undefined : Math.max(...known);
}
