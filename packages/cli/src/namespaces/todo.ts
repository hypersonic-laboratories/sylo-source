// `sylo todo`: your Sylo adds an item to the person's Tasks, and reads back what their Tasks shows under To Do and Done (docs/specs/commands/v1.md, rules
// 192 and 193; the client protocol, rule 348). What it reads is the whole of To Do, as the screen shows it: the reminders, the items they or your Sylo
// wrote and the app's own first steps, in the screen's order, each by name, under one count. It is made by the function the screen is drawn with
// (`toDoOf`, @sylo/protocol/client/to-do), so a reply that says what is on their list says what their Tasks says. Writing is for a turn of the person's
// own, a few a turn, and for items only: the item appears on their devices as it is written and they tick it off there.
import { REMINDER_ID } from "@sylo/protocol/client/reminders";
import type { DoneRow, ToDo, ToDoRow } from "@sylo/protocol/client/to-do";
import { cleanTodoName, MAX_TODO_TITLE, TODO_ID } from "@sylo/protocol/client/todos";
import { type Call, CommandError, defineCommand, defineNamespace, type Namespace } from "../command.ts";
import type { ReminderLine, SyloContext, TodoBook } from "../context.ts";
import { plainTitleDashes } from "../title.ts";
import { FROM_CARD, firing } from "./remind.ts";
import { dayWords, wallTime, zoneReader } from "./zoned.ts";

// Voice: what the model may say back (the count line, the list's heading, an item's outcome) is written so it reads right when said back to the person:
// neutral nouns ("Tasks To Do: 12 (3 reminders, 5 added, 4 first steps from the app)"), never "they" or "their" about the person. A reply that pasted
// "Their Tasks To Do now has 6 (... things they added ...)" called the person "they" in 12 of 35 replies (owner-asks-9). `relay-voice.test.ts` holds it.
//
// What a change did and the count after it are the server's to say, on a card under the reply (client protocol, rule 1011), never the model's: a tool's
// answer tells the model the card is there and asks it to repeat nothing. A hint says what is true, never a command to run again: a retry is the host's.

/** The most finished rows `sylo todo list` shows (every row of To Do is always shown). */
const LIST_MAX = 50;

/** What the model is told of the card that draws the list: the person has every row there, so the reply says the count and answers what was asked. */
const LIST_CARD = "\nThe person sees the whole list on a card under your reply; say its count and answer what was asked, without listing the rows again.";

function book(call: Call<SyloContext>): TodoBook {
  const todos = call.ctx.todos;
  if (todos === undefined) {
    throw new CommandError({
      code: "unavailable",
      message: "Tasks isn't open to you here.",
      hint: "Tell them where to add it, or keep it as a note if they want it remembered.",
    });
  }
  return todos;
}

/** The reminders, read the way `sylo remind list` reads them: the same book, so the two never disagree. "unavailable" when they can't be read. */
async function remindersOf(call: Call<SyloContext>): Promise<readonly ReminderLine[] | "unavailable"> {
  return (await call.ctx.reminders?.list()) ?? [];
}

/**
 * The rows of To Do said by kind, the way Tasks groups what it counts: `3 reminders, 5 added, 4 first steps from the app`. Every group is
 * in the one count, so it is said where there is more than one: a reply that has the groups in front of it counts all of them, and has no room to say "five,
 * plus three reminders" for a screen that says twelve (owner-asks-8). Empty for one group or none: the count alone says it then.
 */
export function groupsOf(rows: readonly ToDoRow[]): string {
  const count = (kind: ToDoRow["kind"]): number => rows.filter((row) => row.kind === kind).length;
  const groups = [
    [count("reminder"), "reminder", "reminders"],
    [count("item"), "added", "added"],
    [count("first-step"), "first step from the app", "first steps from the app"],
  ] as const;
  const present = groups.filter(([n]) => n > 0).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`);
  return present.length > 1 ? present.join(", ") : "";
}

/** `12 (3 reminders, 5 added, 4 first steps from the app)`: the count Tasks shows, and what is in it. */
function countWords(read: ToDo): string {
  const groups = groupsOf(read.rows);
  return groups === "" ? String(read.count) : `${read.count} (${groups})`;
}

/**
 * The line a change to the list ends with: the count of To Do now and what is in it, for the model's own knowledge, and where the person sees it. Nothing
 * where it can't be read. The person sees the change and this count on a card under the reply, so the model repeats neither.
 */
async function ending(call: Call<SyloContext>): Promise<string> {
  const reminders = await remindersOf(call);
  // a total that leaves the reminders out would say less than their Tasks shows, so where they can't be read nothing is claimed
  if (reminders === "unavailable") {
    return "";
  }
  const read = await book(call).toDo(reminders);
  if (read === "unavailable" || read.count === 0) {
    return "";
  }
  return `\nTasks To Do: ${countWords(read)}. The person sees this change and the count on a card under your reply. Say what is on the list only from sylo todo list.`;
}

/**
 * A row of To Do, as one line: its title quoted (the words are the person's, or a name they gave a first step, and a break in them cannot pass for a row). The
 * title of an item a Hub app added is the app's words, and the line says so, as it does of the fixed words of one made from a contact's card.
 */
function rowLine(row: ToDoRow | DoneRow): string {
  if (row.kind === "first-step") {
    return `${JSON.stringify(row.title)}, a first step from the app`;
  }
  if (row.fromRequest === true) {
    return `${JSON.stringify(row.title)}, ${FROM_CARD}`;
  }
  return row.addedBy === undefined ? JSON.stringify(row.title) : `${JSON.stringify(row.title)}, added by the app ${JSON.stringify(row.addedBy.slice(2))}`;
}

/**
 * Tells the turn that what it is about to read back holds a Hub app's words, which are not the person's: after it nothing in the turn passes for their word (the
 * commands spec, rule 149), as after any other outside read. One rule for every place a row's title is given to the model (the list, the rows that fit a name).
 */
function readingRows(call: Call<SyloContext>, rows: readonly { readonly addedBy?: string | undefined }[]): void {
  if (rows.some((row) => row.addedBy !== undefined)) {
    call.ctx.outsideRead?.();
  }
}

/** The rows of To Do, each numbered in the order their Tasks shows them, with the id the commands that change one take. */
function todoRows(rows: readonly ToDoRow[]): string[] {
  return rows.map((row, at) => {
    const n = `${at + 1}. `;
    if (row.kind === "reminder" && row.reminder !== undefined) {
      const line: ReminderLine = { id: row.id, text: row.title, ...row.reminder };
      return `${n}${rowLine(row)}, a reminder: ${firing(line)} (id ${row.id})`;
    }
    return row.kind === "item" ? `${n}${rowLine(row)} (id ${row.id})` : `${n}${rowLine(row)}`;
  });
}

/** The finished rows, newest first; `when` says the day a row was ticked off, where the reader is asked to. */
function doneRows(rows: readonly DoneRow[], when?: (at: number) => string): string[] {
  return rows.map((row) => {
    const line = row.kind === "item" ? `${rowLine(row)} (id ${row.id})` : rowLine(row);
    return when === undefined || row.doneAt === undefined ? line : `${line}, done ${when(row.doneAt)}`;
  });
}

/** The day an instant falls on in the person's zone, in full (`Monday 26 October 2026`): what a done row says it was ticked off. */
function doneDay(call: Call<SyloContext>): (at: number) => string {
  const reader = zoneReader(call.ctx.clock.zone?.() ?? "UTC");
  return (at) => dayWords(wallTime(at, reader));
}

/** What `sylo todo list` says: their To Do whole, under its count, and then what is finished. */
export function listed(read: ToDo, doneLimit: number, remindersRead: boolean, when?: (at: number) => string): string {
  if (read.count === 0 && read.done.length === 0 && remindersRead) {
    return "Tasks has nothing under To Do or Done.";
  }
  const unread = remindersRead ? "" : ", not counting reminders";
  const head = read.count === 0 ? `Tasks To Do: 0${unread}.` : `Tasks To Do: ${countWords(read)}${unread}, in the order of Tasks:`;
  // where the list holds more than one kind of row, the line that settles "how many": their Tasks counts every group, so that is the answer, whole
  const whole =
    groupsOf(read.rows) === "" || !remindersRead
      ? []
      : [`That is the whole count: say ${read.count}, with every group in it. No group is left out of how many.`];
  const lines = [head, ...whole, ...todoRows(read.rows)];
  if (read.done.length > 0) {
    lines.push(`Tasks Done: ${read.done.length}`, ...doneRows(read.done.slice(0, doneLimit), when));
    if (read.done.length > doneLimit) {
      lines.push("There are more done; ask for a longer list with --limit.");
    }
  }
  if (!remindersRead) {
    lines.push("Reminders can't be read just now, so none are listed or counted above; Tasks shows the reminders.");
  }
  return lines.join("\n");
}

/** An item the person's words did not ask for is refused: no offer is made from it, so the model says nothing of it. */
function notAsked(): CommandError {
  return new CommandError({
    code: "not_asked",
    message: "Nothing was added: nothing on the list was asked for.",
  });
}

export const todoAdd = defineCommand(
  {
    namespace: "todo",
    action: "add",
    summary: "Add an item to their Tasks, under To Do, where they tick it off.",
    description: `The title is what they will read: one line, up to ${MAX_TODO_TITLE} characters, in their words. Not for a reminder at a time (use sylo remind), and not for a note to remember. An item already under To Do is left as it is.`,
    gate: "write",
    flags: [{ name: "title", type: "string", description: "What there is to do, in a line.", required: true, maxLength: 400 }],
    output: { maxChars: 480 },
    examples: [{ command: 'sylo todo add --title "Renew passport"', description: "They asked you to put renewing their passport on their list." }],
  },
  async (flags, call: Call<SyloContext>) => {
    const title = cleanTodoName(plainTitleDashes(flags.title));
    if (title === undefined || title === "") {
      throw new CommandError({
        code: "invalid_flag_value",
        message: `--title is one line of up to ${MAX_TODO_TITLE} characters.`,
        hint: "Shorten it to what they will read on the list.",
      });
    }
    // Code already added this turn's item from the person's own words: one writer per ask.
    if (call.ctx.codeWrote?.("todo") === true) {
      throw new CommandError({ code: "not_asked", message: "It is already on your list." });
    }
    const added = await book(call).add(title);
    switch (added) {
      case "added":
        return `Added "${title}" to Tasks.${await ending(call)}`;
      case "present":
        return `"${title}" is already on Tasks, so nothing changed.${await ending(call)}`;
      case "full":
        throw new CommandError({
          code: "limit_reached",
          message: "The Tasks list is full, so nothing was added.",
          hint: "Tell them to clear some items, then ask again if they still want it.",
        });
      case "limit":
        throw new CommandError({
          code: "limit_reached",
          message: "That's as many items as one reply adds to the list.",
          hint: "Tell them what is left to add, and add it if they ask again.",
        });
      case "not_allowed":
        throw new CommandError({
          code: "not_allowed",
          message: "Nothing was added: items go on Tasks only in a turn that answers a message of the person's own.",
          hint: "Tell them it wasn't added. They can add it on their list themselves.",
        });
      // Their words asked for nothing on their list (a plan, a goal, a problem they told): none is added for them, and none is offered.
      case "not_asked":
        throw notAsked();
      case "unchecked":
        throw new CommandError({
          code: "unavailable",
          message: "Nothing was added: it couldn't be checked just now.",
          hint: "Tell them it wasn't added (it couldn't be checked just now).",
        });
      case "unavailable":
        throw new CommandError({
          code: "unavailable",
          message: "Tasks can't be written just now, so nothing was added.",
          hint: "Tell them it wasn't added.",
        });
    }
  },
);

export const todoList = defineCommand(
  {
    namespace: "todo",
    action: "list",
    summary: "List everything on their Tasks under To Do and Done, as the screen shows it.",
    description:
      "Their to-do list is their Tasks screen's To Do: reminders, items and first steps alike. This is all of it, every row by name in the order their Tasks shows them, under one count: the reminders first (with when each fires), then the items they or you put on their list, then the app's own first steps. Then what is done. Say what is on their list only from this, and say its count.",
    gate: "read",
    flags: [{ name: "limit", type: "integer", description: "Most done rows to list.", min: 1, max: LIST_MAX, default: 20 }],
    output: { maxChars: 8000, paged: true },
    examples: [{ command: "sylo todo list", description: "What is on their list now." }],
  },
  async (flags, call: Call<SyloContext>) => {
    // Their Tasks lists the reminders first under To Do, soonest first: the same book `sylo remind list` reads, so the two never disagree.
    const reminders = await remindersOf(call);
    const read = await book(call).toDo(reminders === "unavailable" ? [] : reminders);
    if (read === "unavailable") {
      throw new CommandError({
        code: "unavailable",
        message: "Tasks can't be read just now.",
        hint: "Tell them you couldn't look just now.",
      });
    }
    // A Hub app's to-do comes back as the app's words, marked on its row, and the turn has read outside words.
    readingRows(call, [...read.rows, ...read.done.slice(0, flags.limit)]);
    // The whole list is drawn under the reply from the same read, so no row can be left out of what the person sees (an empty one has nothing to draw).
    // Where none is drawn (a routine's run is not the person's own turn), the model is not told to leave the rows out of what it says: its words are all they get.
    const drawn = read.count > 0 && ((await book(call).listed?.(read)) ?? true);
    // A done row says the day it was ticked off, which the Done section groups by and a question about last week is answered from.
    const when = doneDay(call);
    return `${listed(read, flags.limit, reminders !== "unavailable", when)}${drawn ? LIST_CARD : ""}`;
  },
);

const ID_FLAG = { name: "id", type: "string", description: "The item's id, from sylo todo list. Or give --title.", maxLength: 16 } as const;
const TITLE_FLAG = {
  name: "title",
  type: "string",
  description: 'The item by its words, as the person says it ("oat milk" finds "Buy oat milk"). Or give --id.',
  maxLength: 400,
} as const;

/** Words as they are compared: lower case, letters and numbers only, one space between. */
function plain(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

type Findable = ToDoRow | DoneRow;

/**
 * The item `words` names among `rows`: the one whose title is those words, else the one whose title holds them, whole words, or is held by them
 * ("oat milk" is "Buy oat milk"). `several` where more than one fits, so nothing is ticked on a guess.
 */
function named(words: string, rows: readonly Findable[]): { readonly found: Findable } | { readonly several: readonly Findable[] } | undefined {
  const wanted = plain(words);
  if (wanted === "") {
    return undefined;
  }
  const exact = rows.filter((row) => plain(row.title) === wanted);
  // Every item made from a contact's card has the same fixed words, so those alone never say which one is meant.
  if (exact.length > 1 && exact.some((row) => row.fromRequest === true)) {
    return { several: exact };
  }
  if (exact.length > 0) {
    return { found: exact[0] as Findable };
  }
  // whole words: "tea" is not in "Buy steak", and "pen" is not in "Open bank account"
  const near = rows.filter((row) => {
    const title = plain(row.title);
    return title !== "" && (` ${title} `.includes(` ${wanted} `) || ` ${wanted} `.includes(` ${title} `));
  });
  if (near.length === 1) {
    return { found: near[0] as Findable };
  }
  return near.length === 0 ? undefined : { several: near };
}

/**
 * The id of the item `--title` names. Looked for first where the change would act (a done item for undo, one still to do for done), then in the other
 * state, which gives the id for the answer "already so": undoing an item that was never done changes nothing and says so, as an id would.
 */
async function idOf(title: string, mode: "done" | "undo" | "remove", call: Call<SyloContext>): Promise<string> {
  const reminders = await remindersOf(call);
  const read = await book(call).toDo(reminders === "unavailable" ? [] : reminders);
  if (read === "unavailable") {
    throw new CommandError({
      code: "unavailable",
      message: "Tasks can't be read just now.",
      hint: "Tell them it wasn't changed (Tasks couldn't be read just now).",
    });
  }
  const items = (rows: readonly Findable[]): Findable[] => rows.filter((row) => row.kind === "item");
  const open = items(read.rows);
  const finished = items(read.done);
  // an item the chat took off the list is found last, and only to be put back
  const off: Findable[] =
    mode === "undo"
      ? ((await book(call).removed?.()) ?? []).map((row) => ({
          kind: "item" as const,
          id: row.id,
          title: row.title,
          ...(row.addedBy === undefined ? null : { addedBy: row.addedBy }),
          ...(row.fromRequest === undefined ? null : { fromRequest: row.fromRequest }),
        }))
      : [];
  for (const rows of mode === "undo" ? [finished, open, off] : [open, finished]) {
    const found = named(title, rows);
    if (found === undefined) {
      continue;
    }
    if ("found" in found) {
      return found.found.id;
    }
    readingRows(call, found.several);
    throw new CommandError({
      code: "invalid_flag_value",
      message: `More than one item fits ${JSON.stringify(title)}: ${found.several.map((row) => `${rowLine(row)} (id ${row.id})`).join(", ")}.`,
      hint: "Run the command again with the --id of the one that was meant, or ask which.",
    });
  }
  const first = read.rows.find((row) => row.kind !== "item" && named(title, [row]) !== undefined);
  throw new CommandError({
    code: "not_found",
    message: notAnItem(title, first),
    hint: first?.kind === "reminder" ? REMIND_CANCEL : "sylo todo list lists the items.",
  });
}

const REMIND_CANCEL = "sylo remind cancel takes a reminder off Tasks, as asked.";

/** Why no item fits `title`: it names a reminder or a first step, which are not ticked here, or nothing at all. */
function notAnItem(title: string, row: ToDoRow | undefined): string {
  if (row?.kind === "reminder") {
    return `${JSON.stringify(row.title)} is a reminder, not an item: a reminder isn't ticked off.`;
  }
  if (row !== undefined) {
    return `${JSON.stringify(row.title)} is one of the app's first steps, ticked on Tasks by the person alone.`;
  }
  return `No item on Tasks fits ${JSON.stringify(title)}.`;
}

/** Ticks an item off or back, and tells it as it ended. */
async function tick(flags: { readonly id?: string | undefined; readonly title?: string | undefined }, done: boolean, call: Call<SyloContext>): Promise<string> {
  if ((flags.id === undefined) === (flags.title === undefined)) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "Give the item as --title (its words) or --id, one of the two.",
      hint: '--title "oat milk" is enough; no need to look the id up first.',
    });
  }
  const id = flags.id ?? (await idOf(flags.title ?? "", done ? "done" : "undo", call));
  if (REMINDER_ID.test(id)) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "That id is a reminder's, not an item's: a reminder isn't ticked off.",
      hint: "sylo remind cancel takes a reminder off Tasks, as asked.",
    });
  }
  if (!TODO_ID.test(id)) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "--id is an item's id, such as t-abcdefg234.",
      hint: "Or give --title; sylo todo list lists the ids.",
    });
  }
  const wording = done ? "ticked off" : "put back to do";
  let ended = await book(call).tick(id, done);
  if (ended === "unavailable") {
    // a set, not a toggle: asking again is safe, and the list is often there a moment later
    ended = await book(call).tick(id, done);
  }
  switch (ended) {
    case "done":
      return `That item is ${wording} on Tasks.${await ending(call)}`;
    case "already":
      return `That item was ${done ? "done" : "still to do"} already, so nothing changed.${await ending(call)}`;
    case "unknown":
      throw new CommandError({ code: "not_found", message: "No item on Tasks has that id.", hint: "Give --title instead, or sylo todo list lists the ids." });
    case "first_step":
      throw new CommandError({
        code: "not_allowed",
        message: "That id is one of the app's first steps, ticked on Tasks by the person alone.",
        hint: "Tell them where it is, and that it is theirs to tick; you can't do it for them.",
      });
    case "not_allowed":
      throw new CommandError({
        code: "not_allowed",
        message: `Not ${wording}: items are ticked here only in a turn that answers the person's own message.`,
        hint: "Tell them it wasn't changed. They can tick it on their Tasks themselves.",
      });
    case "not_asked":
      throw new CommandError({
        code: "not_allowed",
        message: `Not ${wording}: that is not what was asked for. Change only what was asked.`,
        hint: "Tell them it wasn't changed. They can tick it on their Tasks themselves.",
      });
    case "unchecked":
      throw new CommandError({
        code: "unavailable",
        message: `Not ${wording}: it couldn't be checked just now.`,
        hint: "Tell them it wasn't changed (it couldn't be checked just now).",
      });
    case "unavailable":
      throw new CommandError({
        code: "unavailable",
        message: "Tasks can't be written just now, so nothing changed.",
        hint: "Tell them it wasn't changed.",
      });
  }
}

/** Takes an item off their list, and tells it as it ended. */
async function takeOff(flags: { readonly id?: string | undefined; readonly title?: string | undefined }, call: Call<SyloContext>): Promise<string> {
  if ((flags.id === undefined) === (flags.title === undefined)) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "Give the item as --title (its words) or --id, one of the two.",
      hint: '--title "oat milk" is enough; no need to look the id up first.',
    });
  }
  const id = flags.id ?? (await idOf(flags.title ?? "", "remove", call));
  if (REMINDER_ID.test(id)) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "That id is a reminder's, not an item's: a reminder is cancelled, not taken off.",
      hint: "sylo remind cancel takes a reminder off Tasks, as asked.",
    });
  }
  if (!TODO_ID.test(id)) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "--id is an item's id, such as t-abcdefg234.",
      hint: "Or give --title; sylo todo list lists the ids.",
    });
  }
  let ended = await book(call).remove(id);
  if (ended === "unavailable") {
    // a set, not a toggle: asking again is safe
    ended = await book(call).remove(id);
  }
  switch (ended) {
    case "done":
      return `That item is taken off Tasks: it is gone from To Do and Done, and sylo todo undo can put it back for 30 days, after which it is erased.${await ending(call)}`;
    case "already":
      return `That item was off Tasks already, so nothing changed.${await ending(call)}`;
    case "unknown":
      throw new CommandError({ code: "not_found", message: "No item on Tasks has that id.", hint: "Give --title instead, or sylo todo list lists the ids." });
    case "first_step":
      throw new CommandError({
        code: "not_allowed",
        message: "That id is one of the app's first steps, ticked on Tasks by the person alone.",
        hint: "Tell them it stays on the list; you can't take it off.",
      });
    case "not_allowed":
      throw new CommandError({
        code: "not_allowed",
        message: "Nothing was taken off: a list item comes off when the person's own message names which one.",
        hint: "Tell them in one short line that nothing was taken off, and to say which item. Say nothing of how it is done.",
      });
    case "not_asked":
      throw new CommandError({
        code: "not_allowed",
        message: "Not taken off: that is not what was asked for. Change only what was asked.",
        hint: "Tell them it wasn't removed.",
      });
    case "unchecked":
      throw new CommandError({
        code: "unavailable",
        message: "Not taken off: it couldn't be checked just now.",
        hint: "Tell them it wasn't removed (it couldn't be checked just now).",
      });
    case "unavailable":
      throw new CommandError({
        code: "unavailable",
        message: "Tasks can't be written just now, so nothing changed.",
        hint: "Tell them it wasn't removed.",
      });
  }
}

export const todoRemove = defineCommand(
  {
    namespace: "todo",
    action: "remove",
    summary: "Take an item off their Tasks altogether, as they ask to delete or remove it.",
    description:
      'For "done" or "tick it off" use sylo todo done, which leaves it under Done. Name it by its words with --title ("oat milk" finds "Buy oat milk"), or by --id from sylo todo list. The item leaves To Do and Done; sylo todo undo --title puts it back if they change their mind within 30 days; after that it is erased. A reminder is cancelled with sylo remind cancel, and the app\'s own first steps stay.',
    gate: "write",
    flags: [TITLE_FLAG, ID_FLAG],
    output: { maxChars: 480 },
    examples: [{ command: 'sylo todo remove --title "dry cleaning"', description: "They said to delete the dry cleaning to-do." }],
  },
  async (flags, call: Call<SyloContext>) => takeOff(flags, call),
);

export const todoDone = defineCommand(
  {
    namespace: "todo",
    action: "done",
    summary: "Tick an item off their Tasks, as they ask.",
    description:
      'Name it by its words with --title (their words are enough: "oat milk" finds "Buy oat milk"), or by --id from sylo todo list. It works on any item still to do; one already done is left as it is. To delete or remove an item use sylo todo remove, never this.',
    gate: "write",
    flags: [TITLE_FLAG, ID_FLAG],
    output: { maxChars: 480 },
    examples: [{ command: 'sylo todo done --title "oat milk"', description: "They said to mark buying oat milk as done." }],
  },
  async (flags, call: Call<SyloContext>) => tick(flags, true, call),
);

export const todoUndo = defineCommand(
  {
    namespace: "todo",
    action: "undo",
    summary: "Put a ticked item of their Tasks back to do, as they ask.",
    description:
      'Name it by its words with --title ("oat milk" finds "Buy oat milk"), or by --id from sylo todo list. It works on any item that is done, whenever it was ticked, by them or by you. It also puts back an item sylo todo remove took off.',
    gate: "write",
    flags: [TITLE_FLAG, ID_FLAG],
    output: { maxChars: 480 },
    examples: [{ command: 'sylo todo undo --title "oat milk"', description: "They ticked it by mistake and asked for it back." }],
  },
  async (flags, call: Call<SyloContext>) => tick(flags, false, call),
);

export const TODO: Namespace<SyloContext> = defineNamespace({ name: "todo", summary: "To-dos: add/list/done/remove/undo." }, [
  todoAdd,
  todoList,
  todoDone,
  todoRemove,
  todoUndo,
]);
