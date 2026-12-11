/**
 * How long the Kit's PDF copy stays in the cache after the share sheet: on iOS the sheet has finished when the share resolves, so it goes at once;
 * on Android the sheet resolves before the target has read the file (a slow target, a mail draft or an upload may read it a minute later), so it
 * stays a generous while, and an app killed meanwhile is swept at the next launch (kitCopy.ts `sweepKitCopy`).
 */
export const ANDROID_LINGER_MS = 10 * 60_000;

/** Runs `sweep` now, or on Android after the linger; `later` is the timer (a test passes its own). */
export function sweepAfterShare(platform: string, sweep: () => void, later: (run: () => void, ms: number) => unknown = setTimeout): void {
  if (platform === "android") {
    later(sweep, ANDROID_LINGER_MS);
    return;
  }
  sweep();
}

/**
 * Whether leaving the Kit screen sweeps the copy: on iOS (the sheet has finished by then); not on Android, where the person typically comes back
 * from a share and taps "I've saved it" within seconds, which would pull the file from under a target that is still reading it. The linger and the
 * next launch's sweep cover it there.
 */
export function sweepsOnLeaving(platform: string): boolean {
  return platform === "ios";
}
