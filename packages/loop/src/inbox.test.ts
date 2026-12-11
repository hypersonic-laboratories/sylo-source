import { describe, expect, test } from "vitest";
import { batchClosesAt, DEFAULT_INBOX } from "./inbox.ts";

describe("inbox batching", () => {
  test("a batch closes a short quiet after its latest message", () => {
    expect(batchClosesAt([0], undefined)).toBe(DEFAULT_INBOX.quietMs);
    expect(batchClosesAt([0, 200, 400], undefined)).toBe(400 + DEFAULT_INBOX.quietMs);
  });

  test("typing after the latest message holds the batch, at most a few seconds past that message", () => {
    expect(batchClosesAt([0], 500)).toBe(500 + DEFAULT_INBOX.typingMs);
    expect(batchClosesAt([0], 2800)).toBe(DEFAULT_INBOX.typingMaxMs);
    // Typing before the latest message was what that message said.
    expect(batchClosesAt([0, 1000], 900)).toBe(1000 + DEFAULT_INBOX.quietMs);
  });

  test("a batch never stays open past its limit from its first message", () => {
    expect(batchClosesAt([0, 3800], 3900)).toBe(4000);
    expect(batchClosesAt([0, 1000, 2000, 3000, 3700], undefined)).toBe(DEFAULT_INBOX.maxBatchMs);
  });

  test("a follow-up whose first key was heard within the quiet window joins the batch, one whose first key was not heard does not", () => {
    const { quietMs, typingMs } = DEFAULT_INBOX;
    // The first key lands a little before the quiet window ends, and the follow-up is sent a second after the first message.
    const typedAt = quietMs - 100;
    const followUpAt = 1000;
    expect(batchClosesAt([0], typedAt)).toBeGreaterThan(followUpAt);
    expect(batchClosesAt([0, followUpAt], typedAt)).toBe(followUpAt + quietMs);
    // Without that `typing`, the batch had closed before the follow-up was sent.
    expect(batchClosesAt([0], undefined)).toBeLessThan(followUpAt);
    expect(typedAt + typingMs).toBeGreaterThan(followUpAt);
  });

  test("takes other timings", () => {
    expect(batchClosesAt([10], undefined, { quietMs: 5, typingMs: 20, typingMaxMs: 30, maxBatchMs: 40 })).toBe(15);
  });
});
