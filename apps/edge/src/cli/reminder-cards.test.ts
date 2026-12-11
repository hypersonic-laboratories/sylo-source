import type { ReminderAdded, ReminderBook, ReminderLine } from "@sylo/cli/context";
import { describe, expect, test } from "vitest";
import { type ReminderChange, withReminderCards } from "./reminder-cards.ts";

const AT = Date.UTC(2026, 10, 6, 17, 0);
const kept: ReminderLine = { id: "m-abcdefg234", at: AT, zone: "Europe/Lisbon", repeat: "weekly", text: "Friday 5 pm: weekly summary" };

function bookOf(added: ReminderAdded, cancelled: "cancelled" | "unknown" | "unchecked" = "cancelled", lines: readonly ReminderLine[] = [kept]): ReminderBook {
  return { add: async () => added, list: async () => lines, cancel: async () => cancelled };
}
const draft = { text: "Friday 5 pm: weekly summary", at: AT, zone: "Europe/Lisbon" } as const;

describe("the cards for a turn's reminders", () => {
  test("tells the host of a reminder set, as the book keeps it now, once the book has committed it", async () => {
    const told: ReminderChange[] = [];
    const book = withReminderCards(bookOf({ ok: true, id: kept.id, at: AT }), { changed: async (change) => void told.push(change) });
    expect(await book.add(draft)).toEqual({ ok: true, id: kept.id, at: AT });
    expect(told).toEqual([{ change: "set", line: kept }]);
  });

  test("tells nothing for a reminder already set, nor for one the book refused", async () => {
    const told: ReminderChange[] = [];
    const changed = async (change: ReminderChange) => void told.push(change);
    await withReminderCards(bookOf({ ok: true, id: kept.id, at: AT, already: true }), { changed }).add(draft);
    for (const reason of ["full", "limit", "not_allowed", "not_asked", "unchecked", "unavailable"] as const) {
      await withReminderCards(bookOf({ ok: false, reason }), { changed }).add(draft);
    }
    expect(told).toEqual([]);
  });

  test("tells the host of a reminder cancelled, with the words it had, and of none for a cancel that did not happen", async () => {
    const told: ReminderChange[] = [];
    const changed = async (change: ReminderChange) => void told.push(change);
    expect(await withReminderCards(bookOf({ ok: false, reason: "unavailable" }), { changed }).cancel(kept.id)).toBe("cancelled");
    expect(told).toEqual([{ change: "cancelled", line: kept }]);
    told.length = 0;
    expect(await withReminderCards(bookOf({ ok: false, reason: "unavailable" }, "unchecked"), { changed }).cancel(kept.id)).toBe("unchecked");
    expect(await withReminderCards(bookOf({ ok: false, reason: "unavailable" }, "unknown", []), { changed }).cancel("m-zzzzzzzzzz")).toBe("unknown");
    expect(told).toEqual([]);
  });

  test("never fails the change when the card cannot be told, and counts it", async () => {
    const logs: string[] = [];
    const book = withReminderCards(bookOf({ ok: true, id: kept.id, at: AT }), {
      changed: async () => {
        throw new Error("gone");
      },
      log: (event, fields) => logs.push(`${event} ${JSON.stringify(fields)}`),
    });
    expect(await book.add(draft)).toMatchObject({ ok: true });
    expect(logs).toEqual(['todos.card_failed {"change":"set"}']);
  });

  test("tells the host of a reminder changed as it is now kept, under its own id, and of none when nothing changed", async () => {
    const told: ReminderChange[] = [];
    const changed = async (change: ReminderChange) => void told.push(change);
    const moved = { ...bookOf({ ok: false, reason: "unavailable" }), change: async () => ({ ok: true, at: AT }) as const };
    expect(await withReminderCards(moved, { changed }).change?.(kept.id, draft)).toEqual({ ok: true, at: AT });
    expect(told).toEqual([{ change: "set", line: kept }]);
    told.length = 0;
    const same = { ...moved, change: async () => ({ ok: true, at: AT, already: true }) as const };
    await withReminderCards(same, { changed }).change?.(kept.id, draft);
    const refused = { ...moved, change: async () => ({ ok: false, reason: "not_allowed" }) as const };
    await withReminderCards(refused, { changed }).change?.(kept.id, draft);
    expect(told).toEqual([]);
    expect(withReminderCards(bookOf({ ok: false, reason: "unavailable" }), { changed }).change).toBeUndefined();
  });
});
