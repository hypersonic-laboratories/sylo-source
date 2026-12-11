// The outbox's limits (./outbox.ts): 20 words and 7 days a session, the oldest giving way first.
import { describe, expect, it } from "vitest";

import type { Sent } from "./model";
import { OUTBOX_MAX, OUTBOX_MS, overLimit } from "./outbox";
import { queued } from "./send-row";

const NOW = 100 * OUTBOX_MS;
const row = (n: number, at: number, kind: "queued" | "delivered" = "queued"): Sent => ({
  id: `m${n}`,
  text: `words ${n}`,
  after: 0,
  to: { host: "h1" },
  at,
  state: kind === "queued" ? queued(`k${n}`, at) : { kind: "delivered" },
});

describe("overLimit", () => {
  it("is nothing for a short, recent outbox", () => {
    expect(overLimit([row(1, NOW - 1000), row(2, NOW - 500)], NOW)).toEqual([]);
  });

  it("gives the oldest way once there are more than twenty", () => {
    const rows = Array.from({ length: OUTBOX_MAX + 3 }, (_, i) => row(i, NOW - 60_000 + i));
    expect(overLimit(rows, NOW)).toEqual(["m0", "m1", "m2"]);
  });

  it("gives way a row of seven days, and counts only the rows that wait", () => {
    const rows = [
      row(1, NOW - OUTBOX_MS),
      row(2, NOW - OUTBOX_MS + 1),
      ...Array.from({ length: OUTBOX_MAX - 1 }, (_, i) => row(10 + i, NOW - i)),
      row(99, NOW - 5, "delivered"),
    ];
    expect(overLimit(rows, NOW)).toEqual(["m1"]);
  });
});
