// The cards for the person's to-dos and reminders (./todo-receipts, ./todo-words): driven the way the app drives them, by the `receipt` events a chat
// hears on `onReceipts`, live and again in a sync, placed against a chat's items, and read in the card's own words. Nothing draws.
import type { ReceiptFrame } from "@sylo/protocol/client/frames";
import { describe, expect, test } from "vitest";

import type { ChatSnapshot, ReceiptEvent } from "../../../core/chat/store";
import { reminderWhen } from "../../things/reminders";
import { LiveTodoReceipts, type TodoReceiptRow, type TodoReceiptsLink, type TodoReceiptsSnapshot } from "./todo-receipts";
import { countWords, rowWords, todoReceiptView } from "./todo-words";

type Items = ChatSnapshot["items"];

const AT = Date.UTC(2026, 10, 3, 9);
const ITEM = "t-abcdefg234";
const REMINDER = "m-abcdefg234";

function sylo(key: string, turn: string, isStreaming = false, thread?: string): Items[number] {
  return { kind: "sylo", key, turn, isStreaming, ...(thread === undefined ? {} : { thread }) } as unknown as Items[number];
}
function person(key: string, seq?: number): Items[number] {
  return { kind: "person", key, status: "sent", ...(seq === undefined ? {} : { seq }) } as unknown as Items[number];
}

function rig(items: () => Items, over: Partial<TodoReceiptsSnapshot> = {}) {
  const listeners = new Set<(event: ReceiptEvent) => void>();
  const snapshot = (): TodoReceiptsSnapshot =>
    ({ items: items(), isOpen: true, isSynced: true, isReplying: false, status: { kind: "open" }, ...over }) as unknown as TodoReceiptsSnapshot;
  const chat = {
    onReceipts: (listener: (event: ReceiptEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    subscribe: () => () => undefined,
    getSnapshot: snapshot,
  } as unknown as TodoReceiptsLink;
  const receipts = new LiveTodoReceipts({ now: () => AT });
  receipts.link(chat);
  const hear = (receipt: Partial<ReceiptFrame> & Pick<ReceiptFrame, "kind" | "target" | "change">) => {
    const frame = { type: "receipt", at: AT, turn: "t1", standing: "current", ...receipt } as ReceiptFrame;
    for (const listener of listeners) listener({ kind: "receipt", receipt: frame, store: "s" } as ReceiptEvent);
  };
  return { receipts, hear, snapshot };
}

const first = (rows: readonly TodoReceiptRow[] | undefined): TodoReceiptRow => {
  const row = rows?.[0];
  if (row === undefined) throw new Error("no card");
  return row;
};

describe("a to-do the server saved in a turn", () => {
  test("shows under that turn's reply as one line, 'Added to To Do · item', a checkbox and Undo, and opens Tasks", () => {
    const t = rig(() => [person("p1"), sylo("s1", "t1")]);
    t.hear({ kind: "todo", target: ITEM, change: "added", shown: { title: "Buy oat milk", count: 8 } });
    const row = first(t.receipts.place(t.snapshot()).under.get("s1"));
    expect(todoReceiptView(row, AT, "UTC")).toMatchObject({
      mark: "box",
      quiet: false,
      title: "Added to To Do · Buy oat milk",
      acts: [{ key: "undo", label: "Undo", hint: "Takes it off your To Do" }],
      opens: { hint: "Opens Tasks" },
      label: "Added to To Do · Buy oat milk.",
    });
    expect(todoReceiptView(row, AT, "UTC").line).toBeUndefined();
    expect(countWords(8)).toBe("To\u00A0Do\u00A08");
  });

  test("carries the item's id for Undo to name, and once this device took it off the card stands as gone with no Undo, a card of another item unmoved", () => {
    const t = rig(() => [person("p1"), sylo("s1", "t1")]);
    t.hear({ kind: "todo", target: ITEM, change: "added", shown: { title: "Buy oat milk", count: 8 } });
    t.hear({ kind: "todo", target: "t-zzzzzzzzzz", change: "added", shown: { title: "Water the plants", count: 9 } });
    const rows = () => t.receipts.place(t.snapshot()).under.get("s1") ?? [];
    expect(rows().map((row) => row.target)).toEqual([ITEM, "t-zzzzzzzzzz"]);
    t.receipts.gone(ITEM);
    expect(rows().map((row) => row.standing)).toEqual(["gone", "current"]);
    expect(todoReceiptView(rows()[0] as TodoReceiptRow, AT, "UTC").acts).toEqual([]);
    expect(todoReceiptView(rows()[1] as TodoReceiptRow, AT, "UTC").acts).toHaveLength(1);
  });

  test("says done and put back with a check and a plus, and the card is one card when a sync tells it again", () => {
    const t = rig(() => [sylo("s1", "t1")]);
    t.hear({ kind: "todo", target: ITEM, change: "done", shown: { title: "Buy oat milk", count: 7 } });
    t.hear({ kind: "todo", target: ITEM, change: "done", shown: { title: "Buy oat milk", count: 7 } });
    t.hear({ kind: "todo", target: ITEM, change: "undone", shown: { title: "Buy oat milk", count: 8 } });
    const rows = t.receipts.place(t.snapshot()).under.get("s1") ?? [];
    expect(rows.map((row) => todoReceiptView(row, AT, "UTC").title)).toEqual(["Done in To Do · Buy oat milk", "Put back in To Do · Buy oat milk"]);
    expect(todoReceiptView(rows[0] as TodoReceiptRow, AT, "UTC")).toMatchObject({ mark: "check", line: "To\u00A0Do\u00A07" });
  });

  test("a sync only moves how a card stands, and a card whose item changed says so and keeps its words", () => {
    const t = rig(() => [sylo("s1", "t1")]);
    t.hear({ kind: "todo", target: ITEM, change: "added", shown: { title: "Buy oat milk", count: 8 } });
    t.hear({ kind: "todo", target: ITEM, change: "added", standing: "changed" });
    const view = todoReceiptView(first(t.receipts.place(t.snapshot()).under.get("s1")), AT, "UTC");
    expect(view).toMatchObject({ title: "Added to To Do · Buy oat milk", quiet: true, line: "Changed since", acts: [] });
    t.hear({ kind: "todo", target: ITEM, change: "added", standing: "gone" });
    expect(todoReceiptView(first(t.receipts.place(t.snapshot()).under.get("s1")), AT, "UTC").line).toBe("No longer on the list");
  });

  test("a card replayed to a device that was away stands after the message its turn answered, with the count it was told with", () => {
    const t = rig(() => [person("p1", 4), person("p2", 6)]);
    t.hear({ kind: "todo", target: ITEM, change: "added", seq: 6, shown: { title: "Buy oat milk", count: 8 } });
    const placed = t.receipts.place(t.snapshot());
    expect(placed.loose).toMatchObject([{ thread: null, after: "p2", receipts: [{ change: "added", title: "Buy oat milk", count: 8 }] }]);
    expect(todoReceiptView(first(placed.loose[0]?.receipts), AT, "UTC").title).toBe("Added to To Do · Buy oat milk");
  });

  test("the list's card told again in its turn is the same card with the newer rows, and a card of a changed item keeps the count it showed", () => {
    const t = rig(() => [sylo("s1", "t1")]);
    const row = (id: string, title: string) => ({ kind: "item", id, title });
    t.hear({ kind: "todo", target: "list", change: "listed", shown: { count: 1, rows: [row(ITEM, "Buy oat milk")] } });
    t.hear({ kind: "todo", target: "t-hijklmn567", change: "added", shown: { title: "Call the plumber", count: 2 } });
    t.hear({ kind: "todo", target: "list", change: "listed", shown: { count: 2, rows: [row(ITEM, "Buy oat milk"), row("t-hijklmn567", "Call the plumber")] } });
    const rows = t.receipts.place(t.snapshot()).under.get("s1") ?? [];
    expect(rows).toHaveLength(2);
    expect(todoReceiptView(first(rows), AT, "UTC")).toMatchObject({ title: "To Do · 2", text: "Buy oat milk\nCall the plumber" });
    // the same list told again as it was is no change
    t.hear({ kind: "todo", target: "list", change: "listed", shown: { count: 2, rows: [row(ITEM, "Buy oat milk"), row("t-hijklmn567", "Call the plumber")] } });
    expect(t.receipts.place(t.snapshot()).under.get("s1")).toHaveLength(2);
    // replayed as changed, with what it showed
    t.hear({ kind: "todo", target: "t-hijklmn567", change: "added", standing: "changed", shown: { title: "Call the plumber", count: 2 } });
    expect(todoReceiptView(rows[1] as TodoReceiptRow, AT, "UTC")).toBeDefined();
    const changed = t.receipts.place(t.snapshot()).under.get("s1")?.[1];
    expect(changed).toMatchObject({ standing: "changed", title: "Call the plumber", count: 2 });
  });

  test("a repeating reminder reads on its card and in the list exactly as the Tasks row reads it", () => {
    const t = rig(() => [sylo("s1", "t1")]);
    const zone = "Europe/Lisbon";
    const at = Date.UTC(2026, 10, 3, 8, 0);
    const water = { at: [480, 600, 720, 840, 960, 1080, 1200, 1320] };
    t.hear({ kind: "reminder", target: REMINDER, change: "set", shown: { title: "Drink water", at, zone, schedule: water, count: 9 } });
    t.hear({
      kind: "reminder",
      target: "m-bcdefgh234",
      change: "set",
      shown: { title: "Send invoices", at, zone, schedule: { at: [1080], dates: [-1] }, count: 10 },
    });
    t.hear({
      kind: "reminder",
      target: "m-cdefghi234",
      change: "set",
      shown: { title: "Pay rent", at, zone, schedule: { at: [540], dates: [1, 15] }, count: 11 },
    });
    t.hear({
      kind: "reminder",
      target: "m-defghij234",
      change: "set",
      shown: { title: "Check the build", at, zone, repeat: "weekdays", schedule: { at: [540], days: [1, 2, 3, 4, 5] }, count: 12 },
    });
    const lines = (t.receipts.place(t.snapshot()).under.get("s1") ?? []).map((row) => todoReceiptView(row, at, zone).line ?? "");
    const tasks = (reminder: Parameters<typeof reminderWhen>[0]) => reminderWhen(reminder, at, zone);
    expect(lines[0]).toBe(`${tasks({ at, zone, schedule: water })} · To\u00A0Do\u00A09`);
    expect(lines[0]).toMatch(/every 2 hours/i);
    expect(lines[1]).toMatch(/last day/i);
    expect(lines[2]).toMatch(/1st/);
    expect(lines[2]).toMatch(/15th/);
    expect(lines[3]).toBe(`${tasks({ at, zone, repeat: "weekdays", schedule: { at: [540], days: [1, 2, 3, 4, 5] } })} · To\u00A0Do\u00A012`);
    expect(lines.every((line) => !/^Today|^Tomorrow/.test(line))).toBe(true);
    // the list's row reads the same
    const rows = [{ kind: "reminder" as const, id: REMINDER, title: "Pay rent", at, zone, schedule: { at: [540], dates: [1, 15] } }];
    expect(rowWords(rows[0] as (typeof rows)[number], at, zone)).toBe(`Pay rent · ${tasks({ at, zone, schedule: { at: [540], dates: [1, 15] } })}`);
  });

  test("a card that names a message older than the replay is passed over", () => {
    const t = rig(() => [person("p2", 6)]);
    t.hear({ kind: "todo", target: ITEM, change: "added", seq: 2, shown: { title: "Buy oat milk" } });
    expect(t.receipts.place(t.snapshot())).toEqual({ under: new Map(), loose: [] });
  });

  test("waits while the turn may still write, and goes under a reply being written", () => {
    const items: Items = [person("p1"), sylo("s1", "t1", true)];
    const waiting = rig(() => [person("p1")], { isReplying: true });
    waiting.hear({ kind: "todo", target: ITEM, change: "added", shown: { title: "Buy oat milk", count: 8 } });
    expect(waiting.receipts.place(waiting.snapshot())).toEqual({ under: new Map(), loose: [] });
    const writing = rig(() => items, { isReplying: true });
    writing.hear({ kind: "todo", target: ITEM, change: "added", shown: { title: "Buy oat milk", count: 8 } });
    expect(writing.receipts.place(writing.snapshot()).under.get("s1")).toHaveLength(1);
  });

  test("a turn that writes a second reply after its first (a task run) takes its cards along, as a reload would place them", () => {
    let items: Items = [person("p1"), sylo("s1", "t1")];
    const t = rig(() => items);
    t.hear({ kind: "todo", target: ITEM, change: "added", shown: { title: "Bin liners", count: 8 } });
    expect(t.receipts.place(t.snapshot()).under.get("s1")).toHaveLength(1);
    // the run's final reply lands under the same turn, after the first line: the card follows it
    items = [...items, sylo("s2", "t1")];
    const live = t.receipts.place(t.snapshot());
    expect(live.under.get("s1")).toBeUndefined();
    expect(live.under.get("s2")).toHaveLength(1);
    // a fresh device that holds both replies from the start puts it in the same place
    const reload = rig(() => items);
    reload.hear({ kind: "todo", target: ITEM, change: "added", shown: { title: "Bin liners", count: 8 } });
    expect([...reload.receipts.place(reload.snapshot()).under.keys()]).toEqual(["s2"]);
    // a later turn's reply does not take it
    items = [...items, person("p2"), sylo("s3", "t2")];
    expect([...t.receipts.place(t.snapshot()).under.keys()]).toEqual(["s2"]);
  });

  test("never goes under another turn's reply or a side chat's, and passes over kinds it does not know", () => {
    const t = rig(() => [sylo("s1", "t0"), sylo("s2", "t1", false, "side")]);
    t.hear({ kind: "todo", target: ITEM, change: "added", shown: { title: "Buy oat milk", count: 8 } });
    t.hear({ kind: "page", target: "x", change: "made" } as never);
    t.hear({ kind: "todo", target: ITEM, change: "added", shown: { title: "Buy oat milk", count: 8, note: "x" } as never, turn: "t2" });
    const placed = t.receipts.place(t.snapshot());
    expect(placed.under.size).toBe(0);
    expect(placed.loose).toHaveLength(1);
    expect(placed.loose[0]?.receipts).toHaveLength(1);
  });

  test("lets go of everything when the chat is unlinked", () => {
    const t = rig(() => [sylo("s1", "t1")]);
    t.hear({ kind: "todo", target: ITEM, change: "added", shown: { title: "Buy oat milk", count: 8 } });
    t.receipts.unlink();
    expect(t.receipts.place(t.snapshot()).under.size).toBe(0);
  });
});

describe("a reminder the server saved", () => {
  test("says when it first fires on its own clock, with the count", () => {
    const t = rig(() => [sylo("s1", "t1")]);
    const at = Date.UTC(2026, 10, 4, 14);
    t.hear({ kind: "reminder", target: REMINDER, change: "set", shown: { title: "Call mum", at, zone: "UTC", count: 9 } });
    const view = todoReceiptView(first(t.receipts.place(t.snapshot()).under.get("s1")), Date.UTC(2026, 10, 3, 9), "UTC");
    expect(view).toMatchObject({ title: "Reminder set · Call mum", line: "Tomorrow 2:00 PM · To\u00A0Do\u00A09", mark: "plus" });
  });

  test("a reminder cancelled is quiet, with a minus", () => {
    const t = rig(() => [sylo("s1", "t1")]);
    t.hear({ kind: "reminder", target: REMINDER, change: "cancelled", shown: { title: "Call mum", count: 8 } });
    expect(todoReceiptView(first(t.receipts.place(t.snapshot()).under.get("s1")), AT, "UTC")).toMatchObject({
      title: "Reminder cancelled · Call mum",
      mark: "minus",
      quiet: true,
      line: "To\u00A0Do\u00A08",
    });
  });
});

describe("the whole list as a card", () => {
  const rows = [
    { kind: "reminder", id: REMINDER, title: "Call mum", at: Date.UTC(2026, 10, 4, 14), zone: "UTC" },
    { kind: "item", id: ITEM, title: "Buy oat milk" },
    { kind: "first-step", id: "name-your-sylo", title: "Name your Sylo" },
  ] as const;

  test("has the count in its title and every row in Tasks' order, a reminder with when it fires", () => {
    const t = rig(() => [sylo("s1", "t1")]);
    t.hear({ kind: "todo", target: "list", change: "listed", shown: { count: 3, rows: [...rows] } });
    const view = todoReceiptView(first(t.receipts.place(t.snapshot()).under.get("s1")), Date.UTC(2026, 10, 3, 9), "UTC");
    expect(view).toMatchObject({
      mark: "list",
      title: "To Do · 3",
      text: "Call mum · Tomorrow 2:00 PM\nBuy oat milk\nName your Sylo",
      opens: { hint: "Opens Tasks" },
    });
    expect(view.label).toBe("To Do · 3. Call mum · Tomorrow 2:00 PM. Buy oat milk. Name your Sylo.");
  });

  test("an empty list says so", () => {
    const t = rig(() => [sylo("s1", "t1")]);
    t.hear({ kind: "todo", target: "list", change: "listed", shown: { count: 0, rows: [] } });
    expect(todoReceiptView(first(t.receipts.place(t.snapshot()).under.get("s1")), AT, "UTC")).toMatchObject({ title: "To Do · 0", line: "Nothing is on it" });
  });
});

// A card keeps its place in time: the server's clock says where it stands, so no look at the chat (a relaunch, a sync that tells the old cards again, a
// partial replay, more replies after) moves it to the foot, under replies that came after it.
describe("a card told again for a turn whose reply this device does not hold", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const timed = (item: Items[number], at: number): Items[number] => ({ ...item, at }) as unknown as Items[number];
  const gap = { kind: "gap", key: "gap", missing: 40 } as unknown as Items[number];
  const rowIds = (placed: ReturnType<LiveTodoReceipts["place"]>) => placed.loose.map((row) => row.after);

  test("stands after the last message made before it, not at the foot, when it names no message and no reply of its turn is held", () => {
    const items = [
      timed(person("p9", 9), AT - 2 * DAY),
      timed(sylo("s9", "t9"), AT - 2 * DAY + 1000),
      timed(person("p20", 20), AT - 1000),
      timed(sylo("s20", "t20"), AT - 500),
      timed(person("p30", 30), AT + 5 * DAY),
      timed(sylo("s30", "t30"), AT + 5 * DAY + 1000),
    ];
    const t = rig(() => items);
    // the turn names no message of the person's and no reply of it is held; it was made between `s9` and `p20`
    t.hear({ kind: "todo", target: ITEM, change: "added", turn: "t-old", at: AT - 2 * DAY + 60_000, shown: { title: "Milk", count: 5 } });
    const placed = t.receipts.place(t.snapshot());
    expect(placed.under.size).toBe(0);
    expect(rowIds(placed)).toEqual(["s9"]);
  });

  test("a pile of old cards keeps its order and its places as new replies come after", () => {
    const base: Items = [
      timed(person("p1", 1), AT - 3 * DAY),
      timed(sylo("s1", "t1"), AT - 3 * DAY + 100),
      timed(person("p2", 2), AT - 2 * DAY),
      timed(sylo("s2", "t2"), AT - 2 * DAY + 100),
    ];
    let items = base;
    const t = rig(() => items);
    t.hear({ kind: "todo", target: ITEM, change: "added", turn: "t-a", at: AT - 3 * DAY + 50, shown: { title: "Milk", count: 5 } });
    t.hear({
      kind: "reminder",
      target: REMINDER,
      change: "set",
      turn: "t-b",
      at: AT - 2 * DAY + 50,
      shown: { title: "Call mum", at: AT, zone: "UTC", count: 6 },
    });
    const before = rowIds(t.receipts.place(t.snapshot()));
    expect(before).toEqual(["p1", "p2"]);
    for (let n = 3; n < 8; n++) {
      items = [...items, timed(person(`p${n}`, n), AT + n * 1000), timed(sylo(`s${n}`, `t${n}`), AT + n * 1000 + 100)];
      expect(rowIds(t.receipts.place(t.snapshot()))).toEqual(before);
    }
  });

  test("older than everything held, with earlier messages not held, it waits; it shows once they are", () => {
    let items: Items = [gap, timed(person("p5", 5), AT - 1000), timed(sylo("s5", "t5"), AT - 900)];
    const t = rig(() => items);
    t.hear({ kind: "todo", target: ITEM, change: "added", turn: "t-old", at: AT - 10 * DAY, shown: { title: "Milk", count: 5 } });
    expect(t.receipts.place(t.snapshot())).toEqual({ under: new Map(), loose: [] });
    items = [timed(person("p1", 1), AT - 10 * DAY - 500), timed(sylo("s1", "t1"), AT - 10 * DAY - 400), ...items.slice(1)];
    expect(rowIds(t.receipts.place(t.snapshot()))).toEqual(["s1"]);
  });

  test("a row of its own is placed again at every look: when the reply it lacked arrives, the card goes under it", () => {
    let items: Items = [timed(person("p1", 1), AT - 1000)];
    const t = rig(() => items);
    t.hear({ kind: "todo", target: ITEM, change: "added", turn: "t1", at: AT - 500, shown: { title: "Milk", count: 5 } });
    expect(rowIds(t.receipts.place(t.snapshot()))).toEqual(["p1"]);
    items = [...items, timed(sylo("s1", "t1"), AT - 400)];
    const placed = t.receipts.place(t.snapshot());
    expect(placed.loose).toEqual([]);
    expect(placed.under.get("s1")).toHaveLength(1);
  });

  test("the row of its own is timed by the server's clock, not by when this device heard the card", () => {
    const t = rig(() => [timed(person("p1", 1), AT - 3 * DAY)]);
    t.hear({ kind: "todo", target: ITEM, change: "added", turn: "t-old", at: AT - 3 * DAY + 60_000, shown: { title: "Milk", count: 5 } });
    expect(t.receipts.place(t.snapshot()).loose[0]?.at).toBe(AT - 3 * DAY + 60_000);
  });

  test("a card that names the message it answered stands after that message, whatever came since", () => {
    const items = [timed(person("p4", 4), AT - 3000), timed(person("p5", 5), AT - 2000), timed(sylo("s5", "t5"), AT - 1000)];
    const t = rig(() => items);
    t.hear({ kind: "todo", target: ITEM, change: "added", turn: "t-old", seq: 4, at: AT - 500, shown: { title: "Milk", count: 5 } });
    expect(rowIds(t.receipts.place(t.snapshot()))).toEqual(["p4"]);
  });
});
