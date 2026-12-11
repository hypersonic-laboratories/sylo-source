// Inbox batching: the person's messages that arrive close together become one batch, so a burst gets one reply instead of one per message.
// Pure: callers pass times, so the hold works the same under a timer, an alarm or a test's clock.

export interface InboxTiming {
  /** A batch closes this long after its latest message. */
  readonly quietMs: number;
  /** A `typing` frame counts as typing for this long; clients send one at most once a second while the person types, and at once at the first key after a send. */
  readonly typingMs: number;
  /** Typing keeps a batch open at most this long after its latest message. */
  readonly typingMaxMs: number;
  /** A batch never stays open longer than this after its first message. */
  readonly maxBatchMs: number;
}

export const DEFAULT_INBOX: InboxTiming = Object.freeze({ quietMs: 400, typingMs: 1500, typingMaxMs: 3000, maxBatchMs: 4000 });

/**
 * When a batch closes: `quietMs` after its latest message, later while the person keeps typing after it (up to `typingMaxMs` after it), and
 * never later than `maxBatchMs` after its first. `arrivals` are the batch's messages' times; `typingAt` the latest `typing`, if any.
 */
export function batchClosesAt(arrivals: readonly number[], typingAt: number | undefined, timing: InboxTiming = DEFAULT_INBOX): number {
  const first = Math.min(...arrivals);
  const last = Math.max(...arrivals);
  let closes = last + timing.quietMs;
  if (typingAt !== undefined && typingAt > last) {
    closes = Math.max(closes, Math.min(typingAt + timing.typingMs, last + timing.typingMaxMs));
  }
  return Math.min(closes, first + timing.maxBatchMs);
}
