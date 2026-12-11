/** How long (ms) a held value (useHeldValue) still waits before showing `next`: nothing for a change named `atOnce`, else what is left of the hold since the last change. */
export function heldWait<T>(a: { shown: T; next: T; since: number; now: number; hold: number; atOnce?: (shown: T, next: T) => boolean }): number {
  if (a.atOnce?.(a.shown, a.next)) return 0;
  return Math.max(0, a.since + a.hold - a.now);
}
