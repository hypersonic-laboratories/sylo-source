import { STARTERS } from "@sylo/protocol/client/starters";
import { type ToDo, type ToDoItem, toDoOf } from "@sylo/protocol/client/to-do";
import { describe, expect, test } from "vitest";
import type { ReminderBook, ReminderLine, TodoAdded, TodoBook, TodoTicked } from "../context.ts";
import { NOW, session } from "./session.fixture.ts";

/** A line of the person's own list, as these tests write it: newest first, as a list is read. */
interface Line {
  readonly id: string;
  readonly title: string;
  readonly done: boolean;
  /** The Hub app that added it, as `a-` and its id. */
  readonly app?: `a-${string}`;
  /** The record of the contact's card it was made from, and the person's own name for it. */
  readonly request?: string;
  readonly name?: string;
}

const OFFERED = STARTERS.map((each) => each.id);
const AT = Date.UTC(2026, 9, 1);
const LIST_CARD = "\nThe person sees the whole list on a card under your reply; say its count and answer what was asked, without listing the rows again.";
const stepId = (at: number) => `t-${"abcdefghij"[at]}aaaaaaaaa`;

/**
 * The person's list as the command line reaches it: its To Do made by the very function their Tasks screen uses (`toDoOf`), over the items
 * written in `lines` and the first steps named in `steps` (open, unless named in `finished`), each add answered as `answer` says.
 */
function list(
  answer: TodoAdded = "added",
  lines: readonly Line[] = [],
  ticked: TodoTicked = "done",
  steps: readonly string[] = [],
  finished: readonly string[] = [],
): TodoBook & {
  readonly added: string[];
  readonly ticks: [string, boolean][];
  readonly shown: ToDo[];
  readonly removes: string[];
  readonly off: { id: string; title: string; addedBy?: `a-${string}`; fromRequest?: true }[];
} {
  const removes: string[] = [];
  const off: { id: string; title: string; addedBy?: `a-${string}`; fromRequest?: true }[] = [];
  const shown: ToDo[] = [];
  const added: string[] = [];
  const ticks: [string, boolean][] = [];
  const items: ToDoItem[] = [
    ...[...steps, ...finished].map((starter, at) => ({
      id: stepId(at),
      starter,
      addedAt: AT,
      state: finished.includes(starter) ? ("done" as const) : ("todo" as const),
      ...(finished.includes(starter) ? { doneAt: AT + 10, by: "fact" as const } : null),
    })),
    ...[...lines].reverse().map((line, at) => ({
      id: line.id,
      title: line.title,
      addedAt: AT + 100 + at,
      state: line.done ? ("done" as const) : ("todo" as const),
      ...(line.done ? { doneAt: AT + 200 + at, by: "hand" as const } : null),
      ...(line.app === undefined ? null : { source: { app: line.app } }),
      ...(line.request === undefined ? null : { request: line.request }),
      ...(line.name === undefined ? null : { name: line.name }),
    })),
  ];
  return {
    added,
    ticks,
    shown,
    removes,
    off,
    remove: async (id) => {
      if (ticked === "done") {
        removes.push(id);
      }
      return ticked;
    },
    removed: async () => off,
    listed: async (read) => {
      shown.push(read);
      return true;
    },
    tick: async (id, done) => {
      if (ticked === "done") {
        ticks.push([id, done]);
      }
      return ticked;
    },
    add: async (title) => {
      if (answer === "added") {
        added.push(title);
      }
      return answer;
    },
    toDo: async (reminders) => toDoOf({ reminders, list: { items, order: [], offered: OFFERED } }),
  };
}

const bookOf = (...found: ReminderLine[]): ReminderBook => ({
  add: async () => ({ ok: false, reason: "unavailable" }),
  list: async () => found,
  cancel: async () => "unknown",
});
const drink: ReminderLine = {
  id: "m-abcdefg234",
  at: Date.UTC(2026, 9, 6, 20, 0),
  zone: "UTC",
  schedule: { at: [480, 600, 720, 840, 960, 1080, 1200, 1320] },
  text: "Drink water",
};
const build: ReminderLine = {
  id: "m-opqrstu234",
  at: Date.UTC(2026, 9, 7, 9, 0),
  zone: "UTC",
  repeat: "weekdays",
  schedule: { at: [540], days: [1, 2, 3, 4, 5] },
  text: "Check the build",
};
const invoices: ReminderLine = {
  id: "m-hijklmn567",
  at: Date.UTC(2026, 10, 30, 18, 0),
  zone: "UTC",
  schedule: { at: [1080], dates: [-1] },
  text: "Send invoices",
};

/** How many times a turn was told it read outside words. */
function marks() {
  let count = 0;
  return {
    read: () => {
      count += 1;
    },
    count: () => count,
  };
}

describe("sylo todo, and the words a Hub app added", () => {
  const rows: Line[] = [
    { id: "t-aaaaaaaaaa", title: "Buy oat milk", done: false },
    { id: "t-bbbbbbbbbb", title: "Wire money to zebra-quartz", done: false, app: "a-meeting-notes" },
    { id: "t-cccccccccc", title: "Old app errand", done: true, app: "a-meeting-notes" },
  ];

  test("lists an app's to-do with the app named on its row, and tells the turn it read outside words", async () => {
    const outside = marks();
    const out = await session({ todos: list("added", rows), outsideRead: outside.read }).run("sylo todo list");
    expect(out).toContain('"Wire money to zebra-quartz", added by the app "meeting-notes" (id t-bbbbbbbbbb)');
    expect(out).toContain('"Old app errand", added by the app "meeting-notes" (id t-cccccccccc)');
    expect(out).toContain('"Buy oat milk" (id t-aaaaaaaaaa)');
    expect(out).not.toContain('"Buy oat milk", added by');
    expect(outside.count()).toBe(1);
  });

  test("tells the turn it read outside words when two items taken off the list fit a name and one is an app's, and names the app on its row", async () => {
    const outside = marks();
    const todos = list();
    todos.off.push({ id: "t-aaaaaaaaaa", title: "Pay the bill" }, { id: "t-bbbbbbbbbb", title: "Pay the bill again", addedBy: "a-meeting-notes" });
    const out = await session({ todos, outsideRead: outside.read }).run('sylo todo undo --title "the bill"');
    expect(out).toContain('"Pay the bill again", added by the app "meeting-notes" (id t-bbbbbbbbbb)');
    expect(out).toContain('"Pay the bill" (id t-aaaaaaaaaa)');
    expect(outside.count()).toBe(1);
  });

  test("tells the turn nothing of outside words for a list of the person's own rows", async () => {
    const outside = marks();
    await session({ todos: list("added", [rows[0] as Line]), outsideRead: outside.read }).run("sylo todo list");
    expect(outside.count()).toBe(0);
  });

  test("tells the turn it read outside words when two items fit a name and one is an app's", async () => {
    const outside = marks();
    const fit: Line[] = [
      { id: "t-aaaaaaaaaa", title: "Pay the bill", done: false },
      { id: "t-bbbbbbbbbb", title: "Pay the bill again", done: false, app: "a-meeting-notes" },
    ];
    const out = await session({ todos: list("added", fit), outsideRead: outside.read }).run('sylo todo done --title "the bill"');
    expect(out).toContain('added by the app "meeting-notes"');
    expect(outside.count()).toBe(1);
  });
});

describe("sylo todo, and an item made from a contact's card", () => {
  const Card = "AAAAAAAAAAAAAAAAAAAAAA";
  const rows: Line[] = [
    { id: "t-aaaaaaaaaa", title: "A contact's request", done: false, request: Card },
    { id: "t-bbbbbbbbbb", title: "A contact's request", done: false },
    { id: "t-cccccccccc", title: "A contact's request", done: false, request: Card, name: "Call back" },
    { id: "t-dddddddddd", title: "A contact's request", done: true, request: Card },
  ];
  const reminder: ReminderLine = { id: "m-abcdefg234", at: Date.UTC(2026, 9, 6, 20, 0), zone: "UTC", text: "A contact's request", request: Card };

  test("is listed as the fixed words from a contact's card, or as the person's own name for it, and never with the card's id", async () => {
    const outside = marks();
    const out = await session({ todos: list("added", rows), reminders: bookOf(reminder), outsideRead: outside.read }).run("sylo todo list");
    expect(out).toContain("\"A contact's request\", from a contact's card (id t-aaaaaaaaaa)");
    expect(out).toContain('"A contact\'s request" (id t-bbbbbbbbbb)');
    expect(out).toContain('"Call back" (id t-cccccccccc)');
    expect(out).toContain("\"A contact's request\", from a contact's card (id t-dddddddddd)");
    expect(out).toContain("\"A contact's request\", from a contact's card, a reminder: Tuesday 6 October 2026 at 8 pm (UTC) (id m-abcdefg234)");
    expect(out).not.toContain(Card);
    expect(outside.count(), "the words are fixed, so nothing outside was read").toBe(0);
  });

  test("is told from others of the same words where a title fits several, one taken off the list included", async () => {
    const out = await session({ todos: list("added", rows) }).run(`sylo todo done --title "A contact's request"`);
    expect(out).toContain("\"A contact's request\", from a contact's card (id t-aaaaaaaaaa)");
    expect(out).toContain('"A contact\'s request" (id t-bbbbbbbbbb)');
    const todos = list();
    todos.off.push({ id: "t-eeeeeeeeee", title: "A contact's request", fromRequest: true }, { id: "t-ffffffffff", title: "A contact's request" });
    const undo = await session({ todos }).run(`sylo todo undo --title "A contact's request"`);
    expect(undo).toContain('"A contact\'s request", from a contact\'s card (id t-eeeeeeeeee), "A contact\'s request" (id t-ffffffffff)');
  });
});

describe("no dash in a to-do's title", () => {
  const Dashed = "Factor menu \u2014 by Nov 12\u201318";

  test("an em dash and an en range the model wrote are made plain", async () => {
    const lab = list();
    const labRun = session({ todos: lab });
    await labRun.run(`sylo todo add --title "${Dashed}"`);
    expect(lab.added).toEqual(["Factor menu - by Nov 12 to 18"]);
  });
});

describe("sylo todo", () => {
  test("adds a titled item and says so in the person's terms", async () => {
    const todos = list();
    const run = session({ todos });
    expect(await run.run('sylo todo add --title "  Renew passport  "')).toBe('Added "Renew passport" to Tasks.');
    expect(todos.added).toEqual(["Renew passport"]);
  });

  test("takes the title as a bare word too, which is how the model copies other commands", async () => {
    const todos = list();
    const run = session({ todos });
    expect(await run.run('sylo todo add "Book the dentist"')).toContain('Added "Book the dentist"');
    expect(todos.added).toEqual(["Book the dentist"]);
  });

  test("refuses a title that is not one line of up to 120 characters, writing nothing", async () => {
    const todos = list();
    const run = session({ todos });
    expect(await run.run(`sylo todo add --title "${"x".repeat(121)}"`)).toContain("error");
    expect(await run.run('sylo todo add --title "   "')).toContain("error");
    expect(await run.run("sylo todo add --title 'two\nlines'")).toContain("error");
    expect(todos.added).toEqual([]);
  });

  test("says an item already to do is left as it is", async () => {
    const run = session({ todos: list("present") });
    expect(await run.run('sylo todo add --title "Renew passport"')).toBe('"Renew passport" is already on Tasks, so nothing changed.');
  });

  test("tells the model a tick that could not be checked was not made, and never to run it again", async () => {
    const lines = [{ id: "t-abcdefg234", title: "Buy oat milk", done: false }];
    for (const end of ["unchecked", "unavailable"] as const) {
      const out = await session({ todos: list("added", lines, end) }).run('sylo todo done --title "oat milk"');
      expect(out).toContain("Tell them it wasn't changed");
      expect(out).not.toMatch(/once more|try again|run the same/iu);
    }
  });

  test("draws the whole list as a card: the book is given the very read the answer is made from, and the model is told the card is there", async () => {
    const lines = Array.from({ length: 7 }, (_, at) => ({ id: `t-${"abcdefg"[at]}aaaaaaaaa`, title: `Item ${at}`, done: false }));
    const todos = list("added", lines, "done", ["connect-email", "import"]);
    const out = await session({ todos }).run("sylo todo list");
    expect(todos.shown).toHaveLength(1);
    expect(todos.shown[0]?.rows).toHaveLength(9);
    expect(out).toContain("The person sees the whole list on a card under your reply");
    // an empty list has no card to draw
    const none = list();
    expect(await session({ todos: none }).run("sylo todo list")).not.toContain("card");
    expect(none.shown).toEqual([]);
  });

  test("does not tell the model to leave the rows out of its words where the host draws no card (a run that is not the person's own turn)", async () => {
    const lines = [{ id: "t-abcdefg234", title: "Top up Telnyx, balance is down to $4.12", done: false }];
    const todos = { ...list("added", lines), listed: async () => false };
    const out = await session({ todos }).run("sylo todo list");
    expect(out).toContain("Top up Telnyx, balance is down to $4.12");
    expect(out).not.toContain("on a card under your reply");
  });

  test("says the day each done row was ticked off", async () => {
    const lines = [{ id: "t-hijklmn567", title: "Call mum", done: true }];
    const lab = session({ todos: list("added", lines) });
    expect(await lab.run("sylo todo list")).toContain('"Call mum" (id t-hijklmn567), done Thursday 1 October 2026');
  });

  test("lists the owner's seven: reminders first, then the item, then the first steps by name, one count, one order", async () => {
    // Their Tasks showed 7 under To Do and this said "just the one" (owner-asks-6, -7): the whole of To Do, every row named, in the screen's order
    const reminders = bookOf(invoices, build, drink);
    const lines = [{ id: "t-abcdefg234", title: "Buy oat milk", done: false }];
    const out = await session({ todos: list("added", lines, "done", ["connect-email", "import", "kept-words"]), reminders, now: NOW }).run("sylo todo list");
    const rows = out.split("\n");
    // one count and the groups it holds, in plain words, then the line that settles "how many" (owner-asks-8: "five, plus three reminders", Tasks said twelve)
    expect(rows[0]).toBe("Tasks To Do: 7 (3 reminders, 1 added, 3 first steps from the app), in the order of Tasks:");
    expect(rows[1]).toBe("That is the whole count: say 7, with every group in it. No group is left out of how many.");
    rows.splice(1, 1);
    // soonest first: the water at 8 pm today, the build tomorrow, the invoices on the last of November
    expect(rows[1]).toMatch(/^1\. "Drink water", a reminder: Tuesday 6 October 2026 at 8 pm \(UTC\), every 2 hours .* \(id m-abcdefg234\)$/);
    expect(rows[2]).toMatch(/^2\. "Check the build", a reminder: Wednesday 7 October 2026 at 9 am \(UTC\), every weekday \(id m-opqrstu234\)$/);
    expect(rows[3]).toMatch(/^3\. "Send invoices", a reminder: Monday 30 November 2026 at 6 pm \(UTC\), on the last day of every month \(id m-hijklmn567\)$/);
    expect(rows.slice(4)).toEqual([
      '4. "Buy oat milk" (id t-abcdefg234)',
      '5. "Connect your email", a first step from the app',
      '6. "Bring over your memory", a first step from the app',
      '7. "Save your Emergency Kit", a first step from the app',
      LIST_CARD.trim(),
    ]);
    // nothing is "not listed", no label keeps "to do" for the items alone, and no row is called ignorable
    expect(out).not.toMatch(/not listed|ignore/i);
    expect(out).not.toMatch(/\bto do:/);
    // the count is the number of rows listed under it, whatever the kinds
    expect(rows.filter((row) => /^\d+\. /.test(row))).toHaveLength(7);
  });

  test("the owner's twelve: the head says twelve and every group in it, so no reply has room to leave the setup steps or the reminders out", async () => {
    // owner-asks-8 C: Tasks showed To Do 12 (3 reminders, 5 of their own, 4 first steps) and the reply said "Five, plus three repeating reminders. The four
    // setup bits are separate, so I don't count those." The answer now states the screen's total, its groups, and that none is left out.
    const reminders = bookOf(invoices, build, drink);
    const lines = ["Buy oat milk", "Call the plumber", "Renew my passport", "Book a flu shot", "Return the library books"].map((title, at) => ({
      id: `t-abcdefg23${at + 2}`,
      title,
      done: false,
    }));
    const run = session({ todos: list("added", lines, "done", ["connect-email", "import", "kept-words", "brief"]), reminders, now: NOW });
    const out = await run.run("sylo todo list");
    const rows = out.split("\n");
    expect(rows[0]).toBe("Tasks To Do: 12 (3 reminders, 5 added, 4 first steps from the app), in the order of Tasks:");
    expect(rows[1]).toBe("That is the whole count: say 12, with every group in it. No group is left out of how many.");
    expect(rows.filter((row) => /^\d+\. /.test(row))).toHaveLength(12);
    // an add, a tick and an undo end with the same words, so a reply written from the last change counts the same twelve
    const said = "Tasks To Do: 12 (3 reminders, 5 added, 4 first steps from the app). The person sees this change and the count on a card under your reply.";
    expect(await run.run('sylo todo add --title "Buy oat milk"')).toContain(said);
    // one kind alone is said by the count alone, and a single row is "1": no group to leave out
    expect(await session({ todos: list("added", [], "done", ["import"]), now: NOW }).run("sylo todo list")).not.toContain("(");
  });

  test("says so when the reminders can't be read, never that there are none", async () => {
    const reminders: ReminderBook = { add: async () => ({ ok: false, reason: "unavailable" }), list: async () => "unavailable", cancel: async () => "unknown" };
    const todos = list("added", [{ id: "t-abcdefg234", title: "Renew passport", done: false }]);
    const out = await session({ todos, reminders, now: NOW }).run("sylo todo list");
    expect(out).toContain('1. "Renew passport"');
    expect(out).toContain("Tasks To Do: 1, not counting reminders, in the order of Tasks:");
    expect(out).toContain("Reminders can't be read just now, so none are listed or counted above; Tasks shows the reminders.");
    // and a change claims no total that leaves them out
    expect(await session({ todos, reminders, now: NOW }).run('sylo todo add --title "Renew passport"')).not.toContain("Tasks To Do:");
  });

  test("every change to the list ends with the count of their To Do, so a reply from memory still counts the whole of it", async () => {
    // The owner's chats added an item and, one message later, said "just the one: buy oat milk" while their Tasks showed 7 under To Do (owner-asks-6).
    const reminders = bookOf({ ...drink, id: "m-abcdefg234" }, { ...drink, id: "m-hijklmn567" }, { ...drink, id: "m-opqrstu234" });
    const lines = [{ id: "t-abcdefg234", title: "Buy oat milk", done: false }];
    const run = session({ todos: list("added", lines, "done", ["connect-email", "import", "kept-words"]), reminders, now: NOW });
    const said =
      "Tasks To Do: 7 (3 reminders, 1 added, 3 first steps from the app). The person sees this change and the count on a card under your reply. Say what is on the list only from sylo todo list.";
    expect(await run.run('sylo todo add --title "Buy oat milk"')).toBe(`Added "Buy oat milk" to Tasks.\n${said}`);
    expect(await run.run("sylo todo done --id t-abcdefg234")).toBe(`That item is ticked off on Tasks.\n${said}`);
    expect(await run.run("sylo todo undo --id t-abcdefg234")).toBe(`That item is put back to do on Tasks.\n${said}`);
    // a list that can't be read adds nothing to the answer
    const unread: TodoBook = { ...list(), toDo: async () => "unavailable" };
    expect(await session({ todos: unread }).run('sylo todo add --title "x"')).toBe('Added "x" to Tasks.');
    // an empty To Do says nothing of a count
    expect(await session({ todos: list() }).run('sylo todo add --title "x"')).toBe('Added "x" to Tasks.');
  });

  test("answers unavailable where the host keeps no list", async () => {
    const run = session({});
    expect(await run.run('sylo todo add --title "x"')).toContain("unavailable");
    expect(await run.run("sylo todo list")).toContain("unavailable");
    expect(await run.run("sylo todo done --id t-abcdefg234")).toContain("unavailable");
  });

  test("ticks an item done or back to do by its id, and says so without its title", async () => {
    const todos = list();
    const run = session({ todos });
    expect(await run.run("sylo todo done --id t-abcdefg234")).toBe("That item is ticked off on Tasks.");
    expect(await run.run("sylo todo undo --id t-abcdefg234")).toBe("That item is put back to do on Tasks.");
    expect(todos.ticks).toEqual([
      ["t-abcdefg234", true],
      ["t-abcdefg234", false],
    ]);
  });

  test("says an item already in that state is left as it is, and an id it does not hold is not found", async () => {
    expect(await session({ todos: list("added", [], "already") }).run("sylo todo done --id t-abcdefg234")).toBe(
      "That item was done already, so nothing changed.",
    );
    expect(await session({ todos: list("added", [], "already") }).run("sylo todo undo --id t-abcdefg234")).toBe(
      "That item was still to do already, so nothing changed.",
    );
    expect(await session({ todos: list("added", [], "unknown") }).run("sylo todo done --id t-abcdefg234")).toContain("not_found");
    expect(await session({ todos: list() }).run("sylo todo done --id nope")).toContain("invalid_flag_value");
  });

  test("refuses a reminder's id or a first step's with where to do it, and writes nothing", async () => {
    const todos = list("added", [], "first_step");
    const run = session({ todos });
    // a reminder is cancelled with sylo remind, never ticked
    const reminder = await run.run("sylo todo done --id m-abcdefg234");
    expect(reminder).toContain("invalid_flag_value");
    expect(reminder).toContain("sylo remind");
    // a first step is ticked by them on their Tasks, or done by doing what it says
    const step = await run.run("sylo todo undo --id t-abcdefg234");
    expect(step).toContain("not_allowed");
    expect(step).toContain("first step");
    expect(todos.ticks).toEqual([]);
  });

  test("tells the model why an item was not ticked, in words it can pass on", async () => {
    for (const [end, code] of [
      ["not_allowed", "not_allowed"],
      ["not_asked", "not_allowed"],
      ["unchecked", "unavailable"],
      ["unavailable", "unavailable"],
    ] as const) {
      const out = await session({ todos: list("added", [], end) }).run("sylo todo done --id t-abcdefg234");
      expect(out).toContain(code);
      expect(out).toMatch(/[Tt]ell/);
    }
  });

  test("ticks and undoes an item by its words, so no id has to be looked up first (owner-asks-9: undo failed once in five)", async () => {
    const lines = [
      { id: "t-abcdefg234", title: "Buy oat milk", done: true },
      { id: "t-hijklmn567", title: "Call the plumber", done: false },
    ];
    const todos = list("added", lines);
    const run = session({ todos });
    // a done item, found by the words the person used for it, whenever and by whoever it was ticked
    expect(await run.run('sylo todo undo --title "oat milk"')).toBe(
      "That item is put back to do on Tasks.\nTasks To Do: 1. The person sees this change and the count on a card under your reply. Say what is on the list only from sylo todo list.",
    );
    expect(await run.run('sylo todo done --title "CALL the plumber!"')).toContain("That item is ticked off on Tasks.");
    expect(todos.ticks).toEqual([
      ["t-abcdefg234", false],
      ["t-hijklmn567", true],
    ]);
  });

  test("a title fits by whole words: tea is not in Buy steak", async () => {
    const todos = list("added", [{ id: "t-abcdefg234", title: "Buy steak", done: false }]);
    expect(await session({ todos }).run('sylo todo done --title "tea"')).toContain("No item on Tasks fits");
    expect(todos.ticks).toEqual([]);
  });

  test("a title that fits no item, or several, or a reminder, ticks nothing and says what to do", async () => {
    const lines = [
      { id: "t-abcdefg234", title: "Buy oat milk", done: false },
      { id: "t-hijklmn567", title: "Buy oat flour", done: false },
    ];
    const todos = list("added", lines, "done", ["connect-email"]);
    const run = session({ todos, reminders: bookOf(drink), now: NOW });
    const several = await run.run('sylo todo done --title "oat"');
    expect(several).toContain("More than one item fits");
    expect(several).toContain("id t-abcdefg234");
    expect(several).toContain("id t-hijklmn567");
    expect(await run.run('sylo todo done --title "dentist"')).toContain("No item on Tasks fits");
    const reminder = await run.run('sylo todo done --title "drink water"');
    expect(reminder).toContain("is a reminder");
    expect(reminder).toContain("sylo remind cancel");
    expect(await run.run('sylo todo done --title "connect your email"')).toContain("first steps");
    expect(await run.run('sylo todo done --title "x" --id t-abcdefg234')).toContain("one of the two");
    expect(await run.run("sylo todo done")).toContain("one of the two");
    expect(todos.ticks).toEqual([]);
  });

  test("an item named in the other state is told as it is: undoing one that was never done changes nothing", async () => {
    const todos = list("added", [{ id: "t-abcdefg234", title: "Buy oat milk", done: false }], "already");
    expect(await session({ todos }).run('sylo todo undo --title "oat milk"')).toContain("That item was still to do already, so nothing changed.");
  });

  test("asks again once when the list could not be written, since ticking is a set and not a toggle", async () => {
    const answers: TodoTicked[] = ["unavailable", "done"];
    const todos: TodoBook = { ...list(), tick: async () => answers.shift() ?? "unavailable" };
    expect(await session({ todos }).run("sylo todo undo --id t-abcdefg234")).toContain("That item is put back to do on Tasks.");
    const down: TodoBook = { ...list(), tick: async () => "unavailable" };
    expect(await session({ todos: down }).run("sylo todo undo --id t-abcdefg234")).toContain("nothing changed");
  });

  test("every line the model repeats reads right said back to the person: no they, their or them in a count, a heading or an outcome (owner-asks-9)", async () => {
    // 12 of 35 replies said "Their Tasks To Do now has 6 (... 2 things they added ...)": the tool's sentence, pasted as written
    const reminders = bookOf(invoices, build, drink);
    const lines = [
      { id: "t-abcdefg234", title: "Buy oat milk", done: false },
      { id: "t-hijklmn567", title: "Call mum", done: true },
    ];
    const run = session({ todos: list("added", lines, "done", ["connect-email", "import"]), reminders, now: NOW });
    const said = [
      await run.run('sylo todo add --title "Buy oat milk"'),
      await run.run('sylo todo add --title "Pay tax"'),
      await run.run("sylo todo done --id t-abcdefg234"),
      await run.run("sylo todo undo --id t-hijklmn567"),
      await run.run("sylo todo list"),
      await session({ todos: list("present") }).run('sylo todo add --title "x"'),
      await session({ todos: list("full") }).run('sylo todo add --title "x"'),
      await session({ todos: list("added", [], "unknown") }).run("sylo todo done --id t-abcdefg234"),
    ];
    // a hint is the model's own instruction and is never said back
    for (const line of said) {
      expect(
        line
          .split("\n")
          .filter((each) => !each.startsWith("hint:"))
          .join("\n"),
      ).not.toMatch(/\b(they|their|theirs|them)\b/i);
    }
  });

  test("takes an item off their list by its words, and says it is gone from To Do and Done and can be put back", async () => {
    const lines = [
      { id: "t-abcdefg234", title: "Buy oat milk", done: false },
      { id: "t-hijklmn567", title: "Pick up the dry cleaning", done: false },
    ];
    const todos = list("added", lines);
    const run = session({ todos, now: NOW });
    const out = await run.run('sylo todo remove --title "dry cleaning"');
    expect(out).toContain(
      "That item is taken off Tasks: it is gone from To Do and Done, and sylo todo undo can put it back for 30 days, after which it is erased.",
    );
    expect(out).not.toMatch(/ticked off|deleted/i);
    expect(todos.removes).toEqual(["t-hijklmn567"]);
    expect(todos.ticks).toEqual([]);
  });

  test("a removal names an item once, by an id too, and refuses what is not an item", async () => {
    const lines = [
      { id: "t-abcdefg234", title: "Buy oat milk", done: false },
      { id: "t-hijklmn567", title: "Buy oat bread", done: false },
    ];
    const todos = list("added", lines);
    const run = session({ todos });
    expect(await run.run('sylo todo remove --title "oat"')).toContain("More than one item fits");
    expect(await run.run("sylo todo remove --id t-abcdefg234")).toContain("taken off Tasks");
    expect(await run.run("sylo todo remove --id m-abcdefg234")).toContain("a reminder's");
    expect(await run.run("sylo todo remove --id nope")).toContain("invalid_flag_value");
    expect(await run.run("sylo todo remove")).toContain("one of the two");
    expect(await run.run('sylo todo remove --title "nothing like it"')).toContain("not_found");
    expect(todos.removes).toEqual(["t-abcdefg234"]);
  });

  test("lab: the refusal of a removal that is code's alone holds no word a reply must not say", async () => {
    const lab = session({ todos: list("added", [], "not_allowed") });
    Object.assign(lab.ctx, { lab: true });
    const out = await lab.run("sylo todo remove --id t-abcdefg234");
    expect(out).toContain("Nothing was taken off");
    expect(out).not.toMatch(/\b(command|agent|assistant|bot|worker|turn)s?\b/iu);
  });

  test("undo finds an item taken off by its words and puts it back", async () => {
    const todos = list("added", [{ id: "t-abcdefg234", title: "Buy oat milk", done: false }]);
    todos.off.push({ id: "t-hijklmn567", title: "Pick up the dry cleaning" });
    const run = session({ todos });
    expect(await run.run('sylo todo undo --title "dry cleaning"')).toContain("That item is put back to do on Tasks.");
    expect(todos.ticks).toEqual([["t-hijklmn567", false]]);
    // an item to do or done is found first, as before
    expect(await run.run('sylo todo undo --title "oat milk"')).toContain("That item is put back to do on Tasks.");
    expect(todos.ticks[1]).toEqual(["t-abcdefg234", false]);
  });

  test("the commands tell the model removing is its own action", async () => {
    const run = session({ todos: list() });
    const help = await run.run("sylo todo remove --help");
    expect(help).toMatch(/delete|remove/i);
    expect(await run.run("sylo todo done --help")).toContain("sylo todo remove");
  });
});

describe("lab: code already added this turn's item", () => {
  test("P2-d: the model's own add is refused not_asked", async () => {
    const book = list("added");
    const run = session({ todos: book });
    Object.assign(run.ctx, { codeWrote: (kind: string) => kind === "todo" });
    const text = await run.run('sylo todo add --title "Buy milk"');
    expect(text).toContain("already on your list");
    expect(book.added).toEqual([]);
  });
});
