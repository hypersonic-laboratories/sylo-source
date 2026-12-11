/**
 * The limits of the words that wait for a computer (the outbox of one session): at most `OUTBOX_MAX` and none older than `OUTBOX_DAYS`. Pure: it names the rows that
 * give way, the store turns them to "Not sent".
 */
import type { Sent } from "./model";

export const OUTBOX_MAX = 20;
export const OUTBOX_MS = 7 * 24 * 60 * 60_000;

/** The ids of queued rows past a limit, oldest first: those older than the span, then the oldest of what is left beyond the count. */
export function overLimit(sent: readonly Sent[], now: number): readonly string[] {
  const waiting = sent.filter((m) => m.state.kind === "queued");
  const old = waiting.filter((m) => m.state.kind === "queued" && now - (m.at ?? m.state.at) >= OUTBOX_MS);
  const kept = waiting.filter((m) => !old.includes(m));
  return [...old, ...kept.slice(0, Math.max(0, kept.length - OUTBOX_MAX))].map((m) => m.id);
}
