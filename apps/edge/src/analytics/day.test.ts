import { describe, expect, it } from "vitest";
import type { Counts } from "./counts.ts";
import { DayCounts } from "./day.ts";
import type { CountContext, CountEvent } from "./events.ts";
import { MonthlyPseudonym, type PseudonymStorage } from "./pseudonym.ts";

const DAY = 86_400_000;
const NOV_1 = Date.parse("2026-11-01T10:00:00Z");

function storage(): PseudonymStorage & { readonly map: Map<string, unknown> } {
  const map = new Map<string, unknown>();
  return { map, get: (key) => map.get(key), put: (key, value) => void map.set(key, value) };
}

function recorder() {
  const seen: { event: CountEvent; context: CountContext | undefined }[] = [];
  const counts: Counts = { record: (event, context) => void seen.push({ event, context }) };
  return { seen, counts };
}

describe("the pseudonym", () => {
  it("is random: two objects of the same account id never agree, and nothing of the id is in it", () => {
    const a = new MonthlyPseudonym(storage()).current(NOV_1);
    const b = new MonthlyPseudonym(storage()).current(NOV_1);
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(b).toMatch(/^[0-9a-f]{32}$/);
    expect(a).not.toBe(b);
  });

  it("holds for the month and is replaced on the first of the next, never reusing the old one", () => {
    const kv = storage();
    const pseudonym = new MonthlyPseudonym(kv);
    const first = pseudonym.current(NOV_1);
    expect(pseudonym.current(NOV_1 + 20 * DAY)).toBe(first);
    expect(new MonthlyPseudonym(kv).current(NOV_1 + 20 * DAY)).toBe(first);
    const december = pseudonym.current(Date.parse("2026-12-01T00:00:00Z"));
    expect(december).not.toBe(first);
    expect(JSON.stringify([...kv.map])).not.toContain(first);
  });
});

describe("an account's day", () => {
  it("writes nothing while the day runs, and one account_day with the day's numbers once a later day's count arrives", () => {
    const { seen, counts } = recorder();
    const day = new DayCounts(storage());
    const note = (event: CountEvent, at: number) => day.note(event, at, counts);
    note({ name: "message_sent", from: "person" }, NOV_1);
    note({ name: "message_sent", from: "sylo" }, NOV_1);
    note({ name: "message_sent", from: "person" }, NOV_1 + 1000);
    note({ name: "task_started", kind: "task" }, NOV_1);
    note({ name: "task_ended", outcome: "done" }, NOV_1);
    note({ name: "spend_booked", category: "chat", cents: 12.3 }, NOV_1);
    note({ name: "spend_booked", category: "chat", cents: 0.4 }, NOV_1);
    note({ name: "connector_used", provider: "other" as never }, NOV_1);
    note({ name: "connector_used", provider: "other" as never }, NOV_1);
    expect(seen).toEqual([]);
    note({ name: "message_sent", from: "person" }, NOV_1 + DAY);
    expect(seen).toHaveLength(1);
    const written = seen[0];
    expect(written?.event).toMatchObject({ name: "account_day", messages: 2, tasksStarted: 1, tasksEnded: 1, connectors: 1 });
    expect(written?.event).toHaveProperty("spendCents", expect.closeTo(12.7, 9));
    expect(written?.context).toEqual({ pseudonym: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(written?.context?.pseudonym).toMatch(/^[0-9a-f]{32}$/);
    // The new day starts from that message alone, and the old one is not written twice.
    note({ name: "message_sent", from: "person" }, NOV_1 + DAY + 5);
    note({ name: "message_sent", from: "person" }, NOV_1 + 2 * DAY);
    expect(seen).toHaveLength(2);
    expect(seen[1]?.event).toMatchObject({ messages: 2, spendCents: 0 });
  });

  it("writes a day that closes after the month turned under the new month's pseudonym", () => {
    const { seen, counts } = recorder();
    const day = new DayCounts(storage());
    const at = Date.parse("2026-11-29T10:00:00Z");
    day.note({ name: "message_sent", from: "person" }, at, counts);
    day.note({ name: "message_sent", from: "person" }, at + DAY, counts);
    day.note({ name: "message_sent", from: "person" }, at + 4 * DAY, counts);
    day.note({ name: "message_sent", from: "person" }, at + 10 * DAY, counts);
    const pseudonyms = seen.map((entry) => entry.context?.pseudonym);
    expect(pseudonyms).toHaveLength(3);
    // The day that closes after the month turned is written under the new month's pseudonym, so no two months share one.
    expect(pseudonyms[1]).not.toBe(pseudonyms[0]);
    expect(pseudonyms[2]).toBe(pseudonyms[1]);
  });

  it("keeps a day with nothing to say out of the counts, and never writes an account_day for an account_day", () => {
    const { seen, counts } = recorder();
    const day = new DayCounts(storage());
    day.note({ name: "session_ended", duration: "<1m" }, NOV_1, counts);
    day.note({ name: "session_ended", duration: "<1m" }, NOV_1 + DAY, counts);
    day.note({ name: "account_day", spendCents: 1, messages: 1, tasksStarted: 1, tasksEnded: 1, connectors: 1 }, NOV_1 + 2 * DAY, counts);
    expect(seen).toEqual([]);
  });
});
