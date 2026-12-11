import { describe, expect, it } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { CancelKeeper } from "./cancel-keeper.ts";

const DAY = 24 * 60 * 60 * 1000;
const START = Date.UTC(2026, 9, 26);

async function settled(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("the cancelled intents a phone keeps", () => {
  it("keeps a cancel for as long as a lasting hands grant could be presented (3650 days), not for the month a week-long grant needed", async () => {
    let now = START;
    const store = memoryStore();
    const keeper = new CancelKeeper(store, () => now);
    await settled();
    keeper.record(new Uint8Array(32).fill(1));
    await settled();
    // Two years on, a second cancel is written: the first, which the extension could still present, stays.
    now = START + 730 * DAY;
    keeper.record(new Uint8Array(32).fill(2));
    await settled();
    expect(keeper.records()?.map((each) => each.intent[0])).toEqual([1, 2]);
    // After the longest grant and a month, the first has nothing left to cancel and leaves.
    now = START + 3700 * DAY;
    keeper.record(new Uint8Array(32).fill(3));
    await settled();
    expect(keeper.records()?.map((each) => each.intent[0])).toEqual([2, 3]);
  });
});
