// The To Do the person's Tasks shows, as one pure function every side calls (to-do.ts): which rows, in which order, under which count.
import { describe, expect, it } from "vitest";
import { FLAT_STARTERS, STARTER_TITLES, STARTERS } from "./starters.ts";
import { type ToDoItem, type ToDoReminder, toDoOf } from "./to-do.ts";

const AT = 1_790_000_000_000;
const DAY = 86_400_000;
const id = (n: number) => `t-${"abcdefghij".slice(0, 9)}${"234567"[n % 6]}${"abcdefghij"[Math.floor(n / 6)]}`;
const starter = (name: string, more: Partial<ToDoItem> = {}): ToDoItem => ({
  id: id(FLAT_STARTERS.indexOf(name) + 20),
  starter: name,
  addedAt: AT,
  state: "todo",
  ...more,
});
const item = (n: number, title: string, more: Partial<ToDoItem> = {}): ToDoItem => ({ id: id(n), title, addedAt: AT + n, state: "todo", ...more });
const done = (more: Partial<ToDoItem> = {}): Partial<ToDoItem> => ({ state: "done", doneAt: AT + DAY, ...more });
const reminder = (n: number, at: number, text: string | null = `r${n}`): ToDoReminder => ({
  id: `m-${"abcdefghij".slice(0, 9)}${"234567"[n]}`,
  at,
  zone: "UTC",
  ...(text === null ? null : { text }),
});
const OFFERED = STARTERS.map((each) => each.id);
const rowsOf = (input: Parameters<typeof toDoOf>[0]) => toDoOf(input).rows.map((row) => row.title);

/** A real account's state: three reminders, "buy oat milk", and three of the four first steps still open. */
function ownerWorld() {
  const reminders = [
    reminder(2, AT + 3 * DAY, "Send invoices on the last day"),
    reminder(0, AT + 1000, "Drink water"),
    reminder(1, AT + 2 * DAY, "Check the build"),
  ];
  const list = {
    items: [starter("connect-email"), starter("import"), starter("kept-words"), starter("brief", done()), item(1, "Buy oat milk")],
    order: [],
    offered: OFFERED,
  };
  return { reminders, list };
}

describe("toDoOf", () => {
  it("is the owner's seven rows: reminders first, soonest first, then their items, then the first steps in their own order", () => {
    const out = toDoOf(ownerWorld());
    expect(out.count).toBe(7);
    expect(out.rows.map((row) => `${row.kind}:${row.title}`)).toEqual([
      "reminder:Drink water",
      "reminder:Check the build",
      "reminder:Send invoices on the last day",
      "item:Buy oat milk",
      "first-step:Connect your email",
      "first-step:Bring over your memory",
      "first-step:Save your Emergency Kit",
    ]);
    // the count is the rows, never a number kept beside them
    expect(out.count).toBe(out.rows.length);
  });

  it("puts a done item in Done and out of the count, a done first step too", () => {
    const out = toDoOf(ownerWorld());
    expect(out.done.map((row) => `${row.kind}:${row.title}`)).toEqual(["first-step:Set up morning brief"]);
    const list = { ...ownerWorld().list, items: [item(1, "Buy oat milk", done({ doneAt: AT + 5 })), item(2, "Call mum", done({ doneAt: AT + 9 }))] };
    const both = toDoOf({ reminders: [], list });
    expect(both.rows).toEqual([]);
    expect(both.count).toBe(0);
    // newest first, as Tasks lists Done
    expect(both.done.map((row) => row.title)).toEqual(["Call mum", "Buy oat milk"]);
  });

  it("leaves out a first step this server does not offer, one the screen does not draw and a catalog parent", () => {
    const list = {
      items: [starter("connect-email"), starter("import"), starter("card"), { ...starter("connect"), id: id(30) }, { ...starter("own-face"), id: id(31) }],
      order: [],
      offered: ["import"],
    };
    expect(rowsOf({ reminders: [], list })).toEqual(["Bring over your memory"]);
    // offered but not one of the flat four: still never a row
    expect(rowsOf({ reminders: [], list: { ...list, offered: OFFERED } })).toEqual(["Connect your email", "Bring over your memory"]);
  });

  it("names a renamed first step by the person's own name", () => {
    const list = { items: [starter("import", { name: "Bring my notes" })], order: [], offered: OFFERED };
    expect(rowsOf({ reminders: [], list })).toEqual(["Bring my notes"]);
  });

  it("names a reminder with no words by the fixed word", () => {
    expect(rowsOf({ reminders: [reminder(0, AT, null)], list: null })).toEqual(["Reminder"]);
  });

  it("keeps the person's order keys: keys the order lacks on top, the rest as ordered, first steps after the items", () => {
    const [a, b, c] = [item(1, "A"), item(2, "B"), item(3, "C")];
    const list = { items: [a, b, c, starter("import")], order: [`t:${c.id}`, `t:${a.id}`], offered: OFFERED };
    expect(rowsOf({ reminders: [], list })).toEqual(["B", "C", "A", "Bring over your memory"]);
    expect(rowsOf({ reminders: [], list: { ...list, order: [`t:${b.id}`, "t:t-zzzzzzzzzz", `t:${a.id}`, `t:${c.id}`] } })).toEqual([
      "B",
      "A",
      "C",
      "Bring over your memory",
    ]);
  });

  it("always leads with the reminders, whatever the order says", () => {
    const [a] = [item(1, "A")];
    const out = toDoOf({ reminders: [reminder(0, AT + 9, "R")], list: { items: [a], order: [`t:${a.id}`], offered: OFFERED } });
    expect(out.rows.map((row) => row.title)).toEqual(["R", "A"]);
  });

  it("carries a reminder's time and repeat for a caller that says when it fires", () => {
    const row = toDoOf({
      reminders: [{ ...reminder(0, AT + 1, "Drink water"), repeat: "daily", schedule: { at: [480, 600] } }],
      list: null,
    }).rows[0];
    expect(row).toMatchObject({ kind: "reminder", reminder: { at: AT + 1, zone: "UTC", repeat: "daily", schedule: { at: [480, 600] } } });
  });

  it("is empty for a person with nothing, and reads reminders alone while the list is not there", () => {
    expect(toDoOf({ reminders: [], list: null })).toEqual({ rows: [], done: [], count: 0 });
    expect(toDoOf({ reminders: [reminder(0, AT)], list: null }).count).toBe(1);
  });

  it("a tie in time keeps the reminders' id order", () => {
    expect(rowsOf({ reminders: [reminder(1, AT), reminder(0, AT)], list: null })).toEqual(["r0", "r1"]);
  });
});

describe("STARTER_TITLES", () => {
  it("names exactly the starters Tasks draws", () => {
    expect(Object.keys(STARTER_TITLES).sort()).toEqual([...FLAT_STARTERS].sort());
  });
});

describe("the rows a Hub app added", () => {
  const items: ToDoItem[] = [
    { id: "t-aaaaaaaaaa", title: "Buy oat milk", addedAt: AT, state: "todo", source: { app: "chat" } },
    { id: "t-bbbbbbbbbb", title: "Wire money to zebra-quartz", addedAt: AT + 1, state: "todo", source: { app: "a-meeting-notes" } },
    { id: "t-cccccccccc", title: "Renamed by the person", name: "Call Ana", addedAt: AT + 2, state: "todo", source: { app: "a-meeting-notes" } },
    { id: "t-dddddddddd", title: "Old app errand", addedAt: AT + 3, state: "done", doneAt: AT + 4, source: { app: "a-meeting-notes" } },
  ];
  const read = toDoOf({ reminders: [], list: { items, order: [], offered: [] } });

  it("say the app on an open row and a done row, and none on the person's own", () => {
    const by = Object.fromEntries(read.rows.map((row) => [row.id, row.addedBy]));
    expect(by["t-aaaaaaaaaa"]).toBeUndefined();
    expect(by["t-bbbbbbbbbb"]).toBe("a-meeting-notes");
    expect(read.done.map((row) => row.addedBy)).toEqual(["a-meeting-notes"]);
  });

  it("are the person's own words once the person gave the item a name of their own", () => {
    expect(read.rows.find((row) => row.id === "t-cccccccccc")).toMatchObject({ title: "Call Ana" });
    expect(read.rows.find((row) => row.id === "t-cccccccccc")?.addedBy).toBeUndefined();
  });
});
