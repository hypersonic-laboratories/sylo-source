// Where the person's own activity log is kept (client protocol, rules 682 to 686): one sealed record for each thing done to their things, metadata
// only (who, what, when, on which device, how it ended), always on, whatever the debug mode says. Every store implements it, the sealed one for an
// account and the plaintext one for local development. A store keeps an event for `ACTIVITY_DAYS` days and at most `MAX_ACTIVITY_EVENTS` of them,
// the oldest dropped first. What a store keeps in the clear is content-free: a number and a time.
import { ACTIVITY_DAYS, type ActivityEntry, type AuditEvent, MAX_ACTIVITY_EVENTS } from "@sylo/protocol/client/audit";

export { ACTIVITY_DAYS, MAX_ACTIVITY_EVENTS };

/** How long an event is kept, in milliseconds. */
export const ACTIVITY_AGE_MS = ACTIVITY_DAYS * 24 * 60 * 60_000;

export interface ActivityStore {
  /** Keeps an event as the next one of the log, and drops what is past its age or its cap. Its number in the log. */
  append(event: AuditEvent, now: number): Promise<number>;
  /** Up to `limit` events newest first, those below number `before` (the newest when absent), and whether older ones remain. Needs the key. */
  page(before: number | undefined, limit: number, now: number): Promise<{ readonly entries: readonly ActivityEntry[]; readonly more: boolean }>;
  /** How many events the log holds. */
  count(): Promise<number>;
}
