/**
 * Phone calls live or coming soon (release.ts `calls`), as ./live reads it on a device: pure, so it is tested without one. The edge decides who
 * may call: it syncs call settings only to an account it offers calls to, which is what `offered` is.
 */
export type CallsMode = "soon" | "on";

/** Live: the build says "on", or "soon" and the edge offers this account calls. */
export function callsLive(mode: CallsMode, offered: boolean): boolean {
  return mode === "on" || (mode === "soon" && offered);
}

/** The ways in are greyed with the Coming soon sheet: calls are shown in this build and not live. */
export function callsComingSoon(mode: CallsMode, offered: boolean): boolean {
  return !callsLive(mode, offered);
}

/**
 * A page of calls is turned away (Settings opens with the sheet): calls are coming soon and this account's first sync has come, so a missing
 * offer means none. Before that sync an account the edge offers calls to looks the same as one it doesn't, so its pages wait for the word.
 */
export function callsTurnedAway(mode: CallsMode, offered: boolean, synced: boolean): boolean {
  return synced && callsComingSoon(mode, offered);
}
