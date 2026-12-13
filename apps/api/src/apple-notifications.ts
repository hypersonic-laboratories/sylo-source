// Apple's notifications taken, by Apple's id (`notificationUUID`), so a redelivery is answered and never applied twice. Their table is in every
// edition's schema, and their count is a field of the hourly sweep's line (`backend.ts`) that their failure withholds, as Stripe's events are, so the
// core forgets them whatever the edition; billing takes them.
import type pg from "pg";
import { deleteInBatches } from "./db/sweep.ts";

/** A notification's id is kept this long: well past Apple's last retry, about six days after its first try, so a late redelivery is still a duplicate. */
export const APPLE_NOTIFICATION_KEEP_MS = 30 * 86_400_000;

/** Forgets the notifications taken more than 30 days ago. Returns how many. */
export function sweepAppleNotifications(db: Pick<pg.Pool, "query">, now: number): Promise<number> {
  return deleteInBatches(
    db,
    "DELETE FROM api.apple_notifications WHERE ctid IN (SELECT ctid FROM api.apple_notifications WHERE received_at < $1 LIMIT $2)",
    now - APPLE_NOTIFICATION_KEEP_MS,
  );
}
