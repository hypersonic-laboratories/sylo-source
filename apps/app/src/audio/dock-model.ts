/** What the global player says and where it stands: pure, so a test reads it without a screen. */
import type { PlayerState, MusicTrack as PlayerTrack } from "./types";

/** A position in milliseconds as a clock: 0:48, or 1:02:03 from an hour. */
export function clockOf(ms: number): string {
  const whole = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = String(whole % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

/** The global player draws while an item is held and the session has not been cleared. */
export const dockShown = (state: PlayerState | undefined): state is PlayerState & { current: PlayerTrack } =>
  state?.current !== undefined && state.status !== "idle";

/** Widths under this show the elapsed time alone beside the source, never the length. */
export const NARROW = 360;

/** The time under the title: elapsed, and the length where width allows (V2). */
export function timeLine(positionMs: number, durationMs: number, width: number): string {
  const elapsed = clockOf(positionMs);
  return durationMs > 0 && width >= NARROW ? `${elapsed} / ${clockOf(durationMs)}` : elapsed;
}

/** The share of the item played, 0 to 1. */
export const shareOf = (positionMs: number, durationMs: number): number => (durationMs > 0 ? Math.min(1, Math.max(0, positionMs / durationMs)) : 0);

/** Routes where the global player is not drawn: Music's own Now Playing (it is the player) and Chat (the dock is part of its composer). */
export function dockOwnedElsewhere(pathname: string): boolean {
  const path = pathname.replace(/\/$/u, "");
  return path === "/music/now" || path === "/chat" || path.startsWith("/chat/");
}
