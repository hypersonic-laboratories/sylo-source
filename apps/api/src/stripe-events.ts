// The Stripe events billing's webhook applied. Their table is in every edition's schema, and their count is a field of the hourly sweep's line
// (`backend.ts`) that their failure withholds, so the core forgets them whatever the edition.
import type pg from "pg";
import { deleteInBatches } from "./db/sweep.ts";

/** A Stripe event's id is kept this long: well past the 3 days Stripe redelivers for, so a late redelivery is still answered `duplicate`. */
export const STRIPE_EVENT_KEEP_MS = 30 * 86_400_000;

/** Forgets the events applied more than 30 days ago. Returns how many. */
export function sweepStripeEvents(db: Pick<pg.Pool, "query">, now: number): Promise<number> {
  return deleteInBatches(
    db,
    "DELETE FROM api.stripe_events WHERE ctid IN (SELECT ctid FROM api.stripe_events WHERE received_at < $1 LIMIT $2)",
    now - STRIPE_EVENT_KEEP_MS,
  );
}
