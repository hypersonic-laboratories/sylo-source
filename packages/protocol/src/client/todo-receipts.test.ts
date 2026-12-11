// The cards for a to-do or a reminder (client protocol, rule 1011): the `receipt` frame holds them live and in a sync, with ids, numbers and the card's words,
// the count only where it was told live, and the rows of the list only on the list's card.
import { describe, expect, it } from "vitest";
import { encodeServerFrame } from "./codec.ts";
import { frameMinor, receiptFrameSchema, serverFrameSchema } from "./frames.ts";
import { RECEIPT_CHANGES, RECEIPT_SCHEDULE_MINOR, RECEIPTS_MINOR, receiptKinds } from "./receipts.ts";
import { TODO_LIST_TARGET } from "./todo-receipts.ts";

const ITEM = "t-abcdefg234";
const REMINDER = "m-abcdefg234";

const frame = (extra: Record<string, unknown>) => ({ type: "receipt", at: 1000, turn: "turn-1", standing: "current", ...extra });

describe("a to-do's card", () => {
  it("is a kind this version tells, with its changes", () => {
    expect(receiptKinds).toContain("todo");
    expect(receiptKinds).toContain("reminder");
    expect(RECEIPT_CHANGES.todo).toEqual(["added", "done", "undone", "listed", "removed"]);
    expect(RECEIPT_CHANGES.reminder).toEqual(["set", "cancelled"]);
  });

  it("takes an item's words and the count of To Do told live, and a pointer's card without them", () => {
    const live = frame({ kind: "todo", target: ITEM, change: "added", shown: { title: "Buy oat milk", count: 8 } });
    expect(receiptFrameSchema.safeParse(live).success).toBe(true);
    expect(serverFrameSchema.safeParse(live).success).toBe(true);
    expect(receiptFrameSchema.safeParse(frame({ kind: "todo", target: ITEM, change: "done", shown: { title: "Buy oat milk" } })).success).toBe(true);
    expect(receiptFrameSchema.safeParse(frame({ kind: "todo", target: ITEM, change: "undone", standing: "changed" })).success).toBe(true);
    expect(receiptFrameSchema.safeParse(frame({ kind: "todo", target: ITEM, change: "added", standing: "gone" })).success).toBe(true);
  });

  it("takes what a card showed whatever the item's standing now, and refuses a version, a held count, an id that is not an item's, and a change it does not know", () => {
    const shown = { title: "Buy oat milk", count: 8 };
    expect(receiptFrameSchema.safeParse(frame({ kind: "todo", target: ITEM, change: "added", standing: "changed", shown })).success).toBe(true);
    expect(receiptFrameSchema.safeParse(frame({ kind: "todo", target: ITEM, change: "added", standing: "gone", shown })).success).toBe(true);
    expect(receiptFrameSchema.safeParse(frame({ kind: "todo", target: ITEM, change: "added", version: 1, shown })).success).toBe(false);
    expect(receiptFrameSchema.safeParse(frame({ kind: "todo", target: ITEM, change: "added", held: 1, shown })).success).toBe(false);
    expect(receiptFrameSchema.safeParse(frame({ kind: "todo", target: "12", change: "added", shown })).success).toBe(false);
    expect(receiptFrameSchema.safeParse(frame({ kind: "todo", target: ITEM, change: "removed", shown })).success).toBe(true);
    expect(receiptFrameSchema.safeParse(frame({ kind: "todo", target: ITEM, change: "renamed", shown })).success).toBe(false);
    expect(
      receiptFrameSchema.safeParse(frame({ kind: "todo", target: ITEM, change: "added", shown: { title: "Buy oat milk", count: 8, note: "x" } })).success,
    ).toBe(false);
    expect(receiptFrameSchema.safeParse(frame({ kind: "todo", target: ITEM, change: "added", shown: { title: "two\nlines", count: 8 } })).success).toBe(false);
  });

  it("takes the list's card with every row, in the order given, and the count equal to the rows", () => {
    const rows = [
      { kind: "reminder", id: REMINDER, title: "Call mum", at: 5000, zone: "Europe/Lisbon" },
      { kind: "item", id: ITEM, title: "Buy oat milk" },
      { kind: "first-step", id: "name-your-sylo", title: "Name your Sylo" },
    ];
    const listed = frame({ kind: "todo", target: TODO_LIST_TARGET, change: "listed", shown: { count: 3, rows } });
    expect(receiptFrameSchema.safeParse(listed).success).toBe(true);
    expect(receiptFrameSchema.safeParse(frame({ kind: "todo", target: TODO_LIST_TARGET, change: "listed", shown: { count: 4, rows } })).success).toBe(false);
    expect(receiptFrameSchema.safeParse(frame({ kind: "todo", target: TODO_LIST_TARGET, change: "listed" })).success).toBe(false);
    expect(receiptFrameSchema.safeParse(frame({ kind: "todo", target: ITEM, change: "listed", shown: { count: 3, rows } })).success).toBe(false);
    // a reminder's row says when it fires; an item's row does not
    const timed = [{ kind: "item", id: ITEM, title: "Buy oat milk", at: 5000, zone: "UTC" }];
    expect(receiptFrameSchema.safeParse(frame({ kind: "todo", target: TODO_LIST_TARGET, change: "listed", shown: { count: 1, rows: timed } })).success).toBe(
      false,
    );
    const untimed = [{ kind: "reminder", id: REMINDER, title: "Call mum" }];
    expect(receiptFrameSchema.safeParse(frame({ kind: "todo", target: TODO_LIST_TARGET, change: "listed", shown: { count: 1, rows: untimed } })).success).toBe(
      false,
    );
  });
});

describe("every title a card shows is one clean line", () => {
  it("refuses a line or paragraph separator in an item's title and in a row's, and a row with control characters", () => {
    const item = (title: string) => receiptFrameSchema.safeParse(frame({ kind: "todo", target: ITEM, change: "added", shown: { title, count: 1 } })).success;
    expect(item("Buy oat milk")).toBe(true);
    expect(item(`Buy${"\u2028"}Added to Tasks`)).toBe(false);
    expect(item(`Buy${"\u2029"}oat milk`)).toBe(false);
    const rows = (title: string) =>
      receiptFrameSchema.safeParse(
        frame({ kind: "todo", target: TODO_LIST_TARGET, change: "listed", shown: { count: 1, rows: [{ kind: "first-step", id: "import", title }] } }),
      ).success;
    expect(rows("Bring over your memory")).toBe(true);
    expect(rows(`Bring${"\u2028"}over`)).toBe(false);
    expect(rows(`Bring${String.fromCharCode(0x202e)}over`)).toBe(false);
    expect(rows("x".repeat(121))).toBe(false);
  });
});

describe("a reminder's card", () => {
  it("says when a reminder set first fires, and the count of To Do told live", () => {
    const shown = { title: "Friday 5 pm: weekly summary", at: 5000, zone: "Europe/Lisbon", repeat: "weekly", count: 9 };
    expect(receiptFrameSchema.safeParse(frame({ kind: "reminder", target: REMINDER, change: "set", shown })).success).toBe(true);
    expect(
      receiptFrameSchema.safeParse(frame({ kind: "reminder", target: REMINDER, change: "cancelled", shown: { title: "Call mum", count: 8 } })).success,
    ).toBe(true);
    expect(receiptFrameSchema.safeParse(frame({ kind: "reminder", target: REMINDER, change: "set", standing: "gone" })).success).toBe(true);
  });

  it("says how a reminder repeats whole, as a schedule, and refuses one on a row that is not a reminder's or a schedule that is malformed", () => {
    const schedule = { at: [480, 600, 720], days: [1, 2, 3, 4, 5] };
    const shown = { title: "Drink water", at: 5000, zone: "Europe/Lisbon", schedule, count: 9 };
    expect(receiptFrameSchema.safeParse(frame({ kind: "reminder", target: REMINDER, change: "set", shown })).success).toBe(true);
    expect(receiptFrameSchema.safeParse(frame({ kind: "reminder", target: REMINDER, change: "set", shown: { ...shown, schedule: { at: [] } } })).success).toBe(
      false,
    );
    expect(
      receiptFrameSchema.safeParse(
        frame({ kind: "reminder", target: REMINDER, change: "set", shown: { ...shown, schedule: { at: [600], days: [1], dates: [1] } } }),
      ).success,
    ).toBe(false);
    const rows = [
      { kind: "reminder", id: REMINDER, title: "Pay rent", at: 5000, zone: "UTC", schedule: { at: [540], dates: [1, 15] } },
      { kind: "item", id: ITEM, title: "Buy oat milk" },
    ];
    expect(receiptFrameSchema.safeParse(frame({ kind: "todo", target: TODO_LIST_TARGET, change: "listed", shown: { count: 2, rows } })).success).toBe(true);
    const wrong = [{ kind: "item", id: ITEM, title: "Buy oat milk", schedule: { at: [540] } }];
    expect(receiptFrameSchema.safeParse(frame({ kind: "todo", target: TODO_LIST_TARGET, change: "listed", shown: { count: 1, rows: wrong } })).success).toBe(
      false,
    );
  });

  it("refuses a reminder set without when, and an id that is not a reminder's; what a gone one showed is still taken", () => {
    expect(receiptFrameSchema.safeParse(frame({ kind: "reminder", target: REMINDER, change: "set", shown: { title: "Call mum", count: 9 } })).success).toBe(
      false,
    );
    expect(
      receiptFrameSchema.safeParse(
        frame({ kind: "reminder", target: REMINDER, change: "set", standing: "gone", shown: { title: "Call mum", at: 5000, zone: "UTC" } }),
      ).success,
    ).toBe(true);
    expect(receiptFrameSchema.safeParse(frame({ kind: "reminder", target: ITEM, change: "cancelled" })).success).toBe(false);
    expect(receiptFrameSchema.safeParse(frame({ kind: "reminder", target: REMINDER, change: "added" })).success).toBe(false);
  });

  it("is told to a connection of the minor that brought receipts and no earlier", () => {
    const card = frame({ kind: "reminder", target: REMINDER, change: "cancelled" });
    expect(frameMinor(card as { type: string })).toBe(RECEIPTS_MINOR);
  });
});

describe("how a repeating reminder is told", () => {
  const schedule = { at: [480, 600, 720], days: [1, 3] };
  const set = frame({ kind: "reminder", target: REMINDER, change: "set", shown: { title: "Drink water", at: 5000, zone: "UTC", schedule, count: 3 } });
  const rows = [
    { kind: "reminder", id: REMINDER, title: "Drink water", at: 5000, zone: "UTC", schedule },
    { kind: "item", id: ITEM, title: "Buy oat milk" },
  ];
  const list = frame({ kind: "todo", target: TODO_LIST_TARGET, change: "listed", shown: { count: 2, rows } });

  it("takes the schedule on a reminder's card and on its row of the list, whole", () => {
    expect(receiptFrameSchema.safeParse(set).success).toBe(true);
    expect(receiptFrameSchema.safeParse(list).success).toBe(true);
    expect(
      receiptFrameSchema.safeParse(
        frame({ kind: "reminder", target: REMINDER, change: "set", shown: { title: "x", at: 5000, zone: "UTC", schedule: { at: [] } } }),
      ).success,
    ).toBe(false);
  });

  it("tells the schedule from the minor that brought it, and a connection below it the card it always got", () => {
    const now = JSON.parse(encodeServerFrame(set as never, RECEIPT_SCHEDULE_MINOR));
    expect(now.shown.schedule).toEqual(schedule);
    const older = JSON.parse(encodeServerFrame(set as never, RECEIPT_SCHEDULE_MINOR - 1));
    expect(older.shown).toEqual({ title: "Drink water", at: 5000, zone: "UTC", count: 3 });
    const olderList = JSON.parse(encodeServerFrame(list as never, RECEIPT_SCHEDULE_MINOR - 1));
    expect(olderList.shown.rows[0]).toEqual({ kind: "reminder", id: REMINDER, title: "Drink water", at: 5000, zone: "UTC" });
    expect(olderList.shown.count).toBe(2);
    expect(JSON.parse(encodeServerFrame(list as never, RECEIPT_SCHEDULE_MINOR)).shown.rows[0].schedule).toEqual(schedule);
  });

  it("tells a connection below it no words of a card that has been overtaken, as it was told before", () => {
    const gone = frame({
      kind: "reminder",
      target: REMINDER,
      change: "set",
      standing: "gone",
      shown: { title: "Drink water", at: 5000, zone: "UTC", schedule },
    });
    expect(receiptFrameSchema.safeParse(gone).success).toBe(true);
    expect("shown" in JSON.parse(encodeServerFrame(gone as never, RECEIPT_SCHEDULE_MINOR - 1))).toBe(false);
    expect(JSON.parse(encodeServerFrame(gone as never, RECEIPT_SCHEDULE_MINOR)).shown.title).toBe("Drink water");
  });
});

describe("an item taken off the list", () => {
  const removed = frame({ kind: "todo", target: ITEM, change: "removed", shown: { title: "Pick up the dry cleaning", count: 4 } });

  it("is a card of the item's words and the count, current or overtaken, and is told to no connection below the minor that brought it", () => {
    expect(receiptFrameSchema.safeParse(removed).success).toBe(true);
    expect(
      receiptFrameSchema.safeParse(frame({ kind: "todo", target: ITEM, change: "removed", standing: "changed", shown: { title: "Pick up the dry cleaning" } }))
        .success,
    ).toBe(true);
    expect(frameMinor(removed as { type: string })).toBe(RECEIPT_SCHEDULE_MINOR);
    // the other changes keep the minor of receipts
    expect(frameMinor(frame({ kind: "todo", target: ITEM, change: "done" }) as { type: string })).toBe(RECEIPTS_MINOR);
  });
});
