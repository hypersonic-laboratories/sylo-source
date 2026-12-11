// The cards under a reply for a change to the to-dos and reminders (client protocol, rule 1011): what they hold live, and how a sync reads them again.
import type { ReminderLine } from "@sylo/cli/context";
import type { KeptReceipt } from "@sylo/loop/receipt-store";
import { receiptFrameSchema } from "@sylo/protocol/client/frames";
import { STARTERS } from "@sylo/protocol/client/starters";
import { type ToDo, type ToDoItem, toDoOf } from "@sylo/protocol/client/to-do";
import { describe, expect, it } from "vitest";
import { cardRows, itemCard, listCard, reminderCancelledCard, reminderReading, reminderSetCard, todoReading } from "./todo-cards.ts";

const AT = Date.UTC(2026, 10, 3, 9, 0);
const MILK = "t-abcdefg234";
const CALL = "t-hijklmn567";

const item = (id: string, title: string, state: "todo" | "done" = "todo", extra: Partial<ToDoItem> = {}): ToDoItem => ({
  id,
  title,
  addedAt: AT,
  state,
  ...extra,
});

function read(items: readonly ToDoItem[], reminders: readonly ReminderLine[] = []): ToDo {
  return toDoOf({ reminders, list: { items, order: [], offered: STARTERS.map((starter) => starter.id) } });
}

const reminder: ReminderLine = { id: "m-abcdefg234", at: AT + 86_400_000, zone: "Europe/Lisbon", repeat: "weekly", text: "Friday 5 pm: weekly summary" };

const pointer = (change: string, target: string, kind = "todo"): KeptReceipt => ({ kind, target, change, at: AT, turn: "turn-1" });

const frameOf = (card: { kind: string; target: string; change: string; shown: Record<string, unknown> }) => ({
  type: "receipt",
  at: AT,
  turn: "turn-1",
  standing: "current",
  ...card,
});

describe("the card told live", () => {
  it("holds the item's words and the count of To Do after the change, in a frame the codec takes", () => {
    const card = itemCard("added", { id: MILK, title: "Buy oat milk" }, 8);
    expect(card).toEqual({ kind: "todo", target: MILK, change: "added", shown: { title: "Buy oat milk", count: 8 } });
    expect(receiptFrameSchema.safeParse(frameOf(card)).success).toBe(true);
  });

  it("tells no count where it could not be worked out", () => {
    const card = itemCard("done", { id: MILK, title: "Buy oat milk" }, undefined);
    expect(card.shown).toEqual({ title: "Buy oat milk" });
    expect(receiptFrameSchema.safeParse(frameOf(card)).success).toBe(true);
  });

  it("says a reminder set with when it first fires and how it repeats, and one cancelled with its words", () => {
    const set = reminderSetCard(reminder, 9);
    expect(set).toEqual({
      kind: "reminder",
      target: "m-abcdefg234",
      change: "set",
      shown: { title: "Friday 5 pm: weekly summary", at: reminder.at, zone: "Europe/Lisbon", repeat: "weekly", count: 9 },
    });
    expect(receiptFrameSchema.safeParse(frameOf(set)).success).toBe(true);
    const cancelled = reminderCancelledCard(reminder, 8);
    expect(cancelled.shown).toEqual({ title: "Friday 5 pm: weekly summary", count: 8 });
    expect(receiptFrameSchema.safeParse(frameOf(cancelled)).success).toBe(true);
  });

  it("says how a reminder repeats whole: the schedule Tasks draws its row from, beside the nearest of the three words, on the card and on the list", () => {
    const rules: ReminderLine[] = [
      { id: "m-aaaaaaaaaa", at: AT, zone: "Europe/Lisbon", schedule: { at: [480, 600, 720, 840, 960, 1080, 1200, 1320] }, text: "Drink water" },
      { id: "m-bbbbbbbbbb", at: AT, zone: "Europe/Lisbon", schedule: { at: [1080], dates: [-1] }, text: "Send invoices" },
      { id: "m-cccccccccc", at: AT, zone: "Europe/Lisbon", schedule: { at: [540], dates: [1, 15] }, text: "Pay rent" },
      { id: "m-dddddddddd", at: AT, zone: "Europe/Lisbon", repeat: "weekdays", schedule: { at: [540], days: [1, 2, 3, 4, 5] }, text: "Check the build" },
    ];
    for (const line of rules) {
      const card = reminderSetCard(line, 5);
      expect(card.shown).toMatchObject({ schedule: line.schedule, ...(line.repeat === undefined ? {} : { repeat: line.repeat }) });
      expect(receiptFrameSchema.safeParse(frameOf(card)).success).toBe(true);
    }
    const listed = listCard(read([item(MILK, "Buy oat milk")], rules));
    const rows = listed.shown.rows as { id: string; schedule?: unknown }[];
    expect(rows.filter((row) => row.id.startsWith("m-")).map((row) => row.schedule)).toEqual(expect.arrayContaining(rules.map((line) => line.schedule)));
    expect(rows.find((row) => row.id === MILK)).not.toHaveProperty("schedule");
    expect(receiptFrameSchema.safeParse(frameOf(listed)).success).toBe(true);
  });

  it("draws the whole list: every row of To Do in the order Tasks shows, the reminders with when, and the count the rows make", () => {
    const plate = read(
      [
        item(MILK, "Buy oat milk"),
        item(CALL, "Call the plumber"),
        item("t-opqrstu234", "Done already", "done", { doneAt: AT + 5 }),
        { id: "t-vwxyzab234", starter: "import", addedAt: AT, state: "todo" },
      ],
      [reminder],
    );
    const card = listCard(plate);
    expect(card.shown.count).toBe(plate.count);
    const rows = card.shown.rows as { kind: string; id: string; title: string; at?: number; zone?: string }[];
    expect(rows.map((row) => row.id)).toEqual(plate.rows.map((row) => row.id));
    expect(rows.map((row) => row.title)).toEqual(plate.rows.map((row) => row.title));
    expect(rows[0]).toMatchObject({ kind: "reminder", at: reminder.at, zone: "Europe/Lisbon", repeat: "weekly" });
    expect(rows.every((row) => (row.kind === "reminder") === (row.at !== undefined))).toBe(true);
    expect(receiptFrameSchema.safeParse(frameOf(card)).success).toBe(true);
  });

  it("draws every row of a long list, including the ones with no time", () => {
    const items = Array.from({ length: 12 }, (_, at) => item(`t-${"abcdefghijkl"[at]}aaaaaaaaa`, `Item ${at}`));
    const card = listCard(read(items));
    expect(cardRows(read(items))).toHaveLength(12);
    expect(card.shown.count).toBe(12);
    expect(receiptFrameSchema.safeParse(frameOf(card)).success).toBe(true);
  });
});

describe("how a sync reads a to-do's card again", () => {
  it("is current, with the item's words and no count, while the item stands as the change left it", () => {
    const plate = read([item(MILK, "Buy oat milk"), item(CALL, "Call the plumber", "done", { doneAt: AT + 5 })]);
    expect(todoReading(pointer("added", MILK), plate)).toEqual({ standing: "current", shown: { title: "Buy oat milk" } });
    expect(todoReading(pointer("undone", MILK), plate)).toEqual({ standing: "current", shown: { title: "Buy oat milk" } });
    expect(todoReading(pointer("done", CALL), plate)).toEqual({ standing: "current", shown: { title: "Call the plumber" } });
  });

  it("is changed once a device has ticked it the other way, and gone once it is out of the list; neither shows words", () => {
    const ticked = read([item(MILK, "Buy oat milk", "done", { doneAt: AT + 5 }), item(CALL, "Call the plumber")]);
    expect(todoReading(pointer("added", MILK), ticked)).toEqual({ standing: "changed" });
    expect(todoReading(pointer("done", CALL), ticked)).toEqual({ standing: "changed" });
    expect(todoReading(pointer("added", "t-zzzzzzzzzz"), ticked)).toEqual({ standing: "gone" });
    expect(todoReading(pointer("done", "t-zzzzzzzzzz"), ticked)).toEqual({ standing: "gone" });
  });

  it("tells a card again with what it showed, the count of that change included, for every standing, so it reads the same after a reopen", () => {
    const shown = { title: "Buy oat milk", count: 8 };
    const kept = { ...pointer("added", MILK), shown };
    expect(todoReading(kept, read([item(MILK, "Buy oat milk")]))).toEqual({ standing: "current", shown });
    expect(todoReading(kept, read([item(MILK, "Buy oat milk", "done", { doneAt: AT + 5 })]))).toEqual({ standing: "changed", shown });
    expect(todoReading(kept, read([]))).toEqual({ standing: "gone", shown });
    for (const plate of [read([item(MILK, "Buy oat milk")]), read([item(MILK, "Buy oat milk", "done", { doneAt: AT + 5 })]), read([])]) {
      const frame = { type: "receipt", kind: "todo", target: MILK, change: "added", at: AT, turn: "turn-1", ...todoReading(kept, plate) };
      expect(receiptFrameSchema.safeParse(frame).success).toBe(true);
    }
  });

  it("tells the list's card as it stood under its reply, and tells nothing while the list cannot be read", () => {
    const plate = read([item(MILK, "Buy oat milk")], [reminder]);
    const shown = listCard(plate).shown;
    expect(todoReading({ ...pointer("listed", "list"), shown }, read([]))).toEqual({ standing: "current", shown });
    expect(todoReading(pointer("listed", "list"), plate)).toBeUndefined();
    expect(todoReading(pointer("added", MILK), "unavailable")).toBeUndefined();
  });

  it("makes the list's live card from every row, the count the rows", () => {
    const plate = read([item(MILK, "Buy oat milk")], [reminder]);
    const card = listCard(plate);
    expect(card).toMatchObject({ kind: "todo", target: "list", change: "listed", shown: { count: plate.count } });
    const frame = { type: "receipt", at: AT, turn: "turn-1", standing: "current", ...card };
    expect(receiptFrameSchema.safeParse(frame).success).toBe(true);
  });

  it("makes frames the codec takes", () => {
    const plate = read([item(MILK, "Buy oat milk")], [reminder]);
    for (const [change, target] of [["added", MILK]] as const) {
      const reading = todoReading(pointer(change, target), plate);
      const frame = { type: "receipt", kind: "todo", target, change, at: AT, turn: "turn-1", standing: reading?.standing, shown: reading?.shown };
      expect(receiptFrameSchema.safeParse(frame).success).toBe(true);
    }
  });
});

describe("how a sync reads a reminder's card again", () => {
  it("is current with its words and when it next fires while it is active, and gone when it is not", () => {
    expect(reminderReading(pointer("set", reminder.id, "reminder"), [reminder])).toEqual({
      standing: "current",
      shown: { title: reminder.text, at: reminder.at, zone: "Europe/Lisbon", repeat: "weekly" },
    });
    expect(reminderReading(pointer("set", reminder.id, "reminder"), [])).toEqual({ standing: "gone" });
  });

  it("keeps what the card showed, the count and the schedule included, and tells how it repeats as the reminder reads now", () => {
    const shown = { title: reminder.text, at: reminder.at, zone: "Europe/Lisbon", repeat: "weekly", count: 9 };
    const kept = { ...pointer("set", reminder.id, "reminder"), shown };
    expect(reminderReading(kept, [])).toEqual({ standing: "gone", shown });
    expect(reminderReading(kept, [reminder])).toEqual({
      standing: "current",
      shown: { title: reminder.text, at: reminder.at, zone: "Europe/Lisbon", repeat: "weekly", count: 9 },
    });
    const { repeat: _repeat, ...unrepeated } = reminder;
    const water: ReminderLine = { ...unrepeated, schedule: { at: [480, 600, 720] }, text: "Drink water" };
    expect(reminderReading(kept, [{ ...water, id: reminder.id }])?.shown).toMatchObject({ schedule: { at: [480, 600, 720] } });
  });

  it("holds a cancelled reminder current while it stays off the list, and changed if it is back", () => {
    expect(reminderReading(pointer("cancelled", reminder.id, "reminder"), [])).toEqual({ standing: "current" });
    expect(reminderReading(pointer("cancelled", reminder.id, "reminder"), [reminder])).toEqual({ standing: "changed" });
    expect(reminderReading(pointer("set", reminder.id, "reminder"), "unavailable")).toBeUndefined();
  });
});
