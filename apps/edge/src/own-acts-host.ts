// The host side of the person's own acts and of the to-do and reminder writes' reasons: plain functions over the narrow parts of `Sylo` they use.
import type { CommandLine } from "@sylo/cli/command-line";
import type { Clock, PendingCard, Routines, SyloContext } from "@sylo/cli/context";
import { quote as quoteArg } from "@sylo/cli/parse";
import { ManualsRead } from "@sylo/cli/run";
import type { CommandReport } from "@sylo/loop/agent-run";
import type { ChatView, Turns } from "@sylo/loop/chats";
import { noteWords, reminderWords, type Source } from "@sylo/loop/look-reads";
import type { RemovalKind } from "@sylo/loop/own-words";
import { recordOf } from "@sylo/loop/person-record";
import { splitQuoted } from "@sylo/loop/quote";
import type { Store } from "@sylo/loop/store";
import { soonest } from "@sylo/protocol/client/to-do";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import { reactionContext } from "./cli/context.ts";
import type { ReminderChange } from "./cli/reminder-cards.ts";
import { withReminderCards } from "./cli/reminder-cards.ts";
import { type TodoChange, todoBook } from "./cli/todo-book.ts";
import type { Log } from "./log.ts";
import { personsWords } from "./notes.ts";
import type { Offers } from "./offers.ts";
import { type EditChange, type OwnAct, type OwnActReceipt, OwnActs, type OwnAnswer, type OwnData, type Removable, type WatchDraft } from "./own-acts.ts";
import type { OwnChanges, OwnKind } from "./own-changes.ts";
import { type RefusalWhy, type ReminderDesk, whyOfEnd } from "./reminders.ts";
import type { RoutineRuns } from "./routine-runs.ts";
import type { Todos } from "./todos.ts";

/** The words of a message the person typed to a task, without the quote a reply opens with (`splitQuoted`): none when what follows opens with a quote, so what someone else wrote is never theirs. */
export function ownBody(text: string): string[] {
  const { quote, body } = splitQuoted(text);
  return /^\s*>/u.test(quote === undefined ? text : body) ? [] : [body];
}

/** The instant the clock of `zone` shows `date` (`YYYY-MM-DD`) and `time` (`HH:MM`) at; UTC when the zone is unknown or cannot be read. */
export function instantOfZone(date: string, time: string, zone: string | undefined): number {
  const naive = Date.parse(`${date}T${time}:00Z`);
  let at = naive;
  // The zone's reading of a guess is off by its offset: move by what it shows, once more for a day with a clock change in it.
  for (let step = 0; step < 3; step += 1) {
    const shown = wallOfZone(at, zone);
    const gap = naive - Date.parse(`${shown.date}T${shown.time}:00Z`);
    if (gap === 0) {
      break;
    }
    at += gap;
  }
  return at;
}

/** The date (`YYYY-MM-DD`) and time (`HH:MM`) the clock of `zone` shows at `at`; UTC when the zone is unknown or cannot be read. */
export function wallOfZone(at: number, zone: string | undefined): { readonly date: string; readonly time: string } {
  let wall: Record<string, string> = {};
  try {
    wall = Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", {
        timeZone: zone ?? "UTC",
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
        .formatToParts(new Date(at))
        .map((part): [string, string] => [part.type, part.value]),
    );
  } catch {
    return wallOfZone(at, "UTC");
  }
  return { date: `${wall.year}-${wall.month}-${wall.day}`, time: `${wall.hour}:${wall.minute}` };
}

/** The check that refused the last to-do or reminder write of each turn or run, until that command's end is logged with it (`why`). Memory only. */
export class RefusedWhy {
  readonly #by = new Map<string, RefusalWhy>();

  /** A write of `work` was refused by the check `why`. */
  note(work: string, why: RefusalWhy): void {
    this.#by.set(work, why);
    for (const old of [...this.#by.keys()].slice(0, Math.max(0, this.#by.size - 64))) {
      this.#by.delete(old);
    }
  }

  /** Which check refused a write of `work`, taken as the command's end is logged (content-free). Every command's end clears the note; only a to-do or reminder command carries it. */
  take(report: CommandReport, work: string | undefined): RefusalWhy | undefined {
    if (work === undefined) {
      return undefined;
    }
    const why = this.#by.get(work);
    this.#by.delete(work);
    return whyOfEnd(report, why);
  }

  /** What a reminder or to-do book takes of a turn's write: the check that refused it is kept (`note`), and why the turn is not the person's own is an outside read that swept it, a claim's follow-up, or not their live turn. */
  ofTurn(
    turns: { ownersTurn(id: string): boolean; followedTurn(id: string): unknown },
    outside: { swept(id: string): boolean },
    turnId: string,
  ): { readonly refused: (why: RefusalWhy) => void; readonly notOwner: () => RefusalWhy } {
    const notOwner = (): RefusalWhy => {
      if (turns.ownersTurn(turnId) && outside.swept(turnId)) {
        return "swept";
      }
      return turns.followedTurn(turnId) !== undefined ? "follow_up" : "owner";
    };
    return { refused: (why) => this.note(turnId, why), notOwner };
  }

  /** The same for a task's write: it is not the person's own when its brief follows a skill's steps, else it carries no ask. */
  ofRun(runs: { briefIsPersons(id: string): boolean }, runId: string): { readonly refused: (why: RefusalWhy) => void; readonly notOwner: () => RefusalWhy } {
    return { refused: (why) => this.note(runId, why), notOwner: () => (runs.briefIsPersons(runId) ? "owner" : "skill") };
  }
}

/** A task's to-do and reminder cards that also record the change as the person's own where the run carries their ask (`own` says whether it does; a routine's run records none). */
export function ownChangeCards(
  tell: { readonly todo: (change: TodoChange) => Promise<void>; readonly reminder: (change: ReminderChange) => Promise<void> },
  own: (kind: "todo" | "reminder", id: string) => void,
): { readonly todo: (change: TodoChange) => Promise<void>; readonly reminder: (change: ReminderChange) => Promise<void> } {
  return {
    todo: async (change) => {
      if (change.change === "added") {
        own("todo", change.item.id);
      }
      await tell.todo(change);
    },
    reminder: async (change) => {
      if (change.change === "set") {
        own("reminder", change.line.id);
      }
      await tell.reminder(change);
    },
  };
}

/** What the acts need of `Sylo`. */
export interface OwnActsDeps {
  readonly kv: { get(key: string): unknown; put(key: string, value: unknown): void };
  /** The chat these acts are made for, and the turn handle of a turn by its id. */
  readonly turns: Pick<ChatView, "current" | "thread"> & { chat(turnId: string): ReturnType<Turns<SyloContext>["chat"]> };
  readonly transcript: Pick<Store["transcript"], "bySeqs">;
  readonly zone: () => string | undefined;
  /** The language the person set their app to (none says the words in English). */
  readonly language?: () => string | undefined;
  /** The name the person gave, which a note's own-owner words may hold ("Mira's locker"); none when they gave none. */
  readonly personName?: () => string | undefined;
  /** Opens the card of a watch on the turn's own routine desk (`ownWatchRoutine`). Absent: no watch act is done. */
  readonly watch?: (draft: WatchDraft) => Promise<OwnAnswer>;
  readonly routineRuns: Pick<RoutineRuns, "runNow" | "started"> | undefined;
  readonly reminders: ReminderDesk | undefined;
  readonly todos: Todos;
  readonly cardsFor: (turnId: string) => { readonly todo: (change: TodoChange) => Promise<void>; readonly reminder: (change: ReminderChange) => Promise<void> };
  readonly source: (turnId: string) => WorkSource;
  readonly clock: Clock;
  readonly line: () => CommandLine<SyloContext>;
  /** Keeps a note of the person's own words through the turn's notes desk (`asked`), as `sylo note add` would. Absent: no note act is done. */
  readonly notes?: (text: string, unasked?: boolean, hidden?: boolean, message?: string) => Promise<OwnAnswer>;
  /** The person's live notes, newest first, with their numbers; a sensitive one is marked private (its words are for code to find it by, never to show); undefined when they cannot be read. Absent: no note is removed. */
  readonly noteRows?: () => Promise<
    | readonly {
        readonly id: number;
        readonly text: string;
        readonly private?: true;
        readonly at?: number;
        readonly starter?: "you" | "sylo" | "guide";
        readonly said?: number;
      }[]
    | undefined
  >;
  /** The numbers of the person's notes nearest `words` in meaning, best first, only those close enough to be meant; none when nothing can be judged. Absent: notes are found by their words alone. */
  readonly nearNotes?: (words: string) => Promise<readonly number[]>;
  /** Takes the one note `id` off through the turn's notes desk as the person's own words asked (checked by `OwnActs`). Absent: no note is removed. */
  readonly noteRemove?: (id: number) => Promise<"removed" | "gone" | "refused">;
  /** Sets the one note `id` to `text` through the turn's notes desk with the person's authority: `gone` when it is not there any more. Absent: no note is changed. */
  readonly noteEdit?: (id: number, text: string) => Promise<"edited" | "gone" | "refused">;
  /** Takes the sensitive mark off the note the chat means, through the turn's notes desk (`asked`). Absent: no ordinary act is done. */
  readonly unmark?: () => Promise<OwnAnswer>;
  /** Writes the page the person's words ask for, through the turn's own documents (`asked`). Absent: no doc act is done. */
  readonly pages?: (title: string) => Promise<OwnAnswer>;
  /** Lab's offers, resolved by the person's next message (`OwnActs.answerOffer`). */
  readonly offers: Offers;
  /** The person's own message right before `seq` in this thread (`OwnActsHost.previousSaid`). */
  readonly previousSaid: (seq: number) => Promise<number | undefined>;
  readonly log: Log;
}

/** The acts of the person's own words (`OwnActs`), on this host's desks. */
export function newOwnActs(d: OwnActsDeps): OwnActs {
  return new OwnActs({
    language: d.language,
    personName: d.personName,
    kv: d.kv,
    turning: () => d.turns.current() !== undefined,
    thread: () => d.turns.thread(),
    said: async (seq) => {
      const [found] = await d.transcript.bySeqs([seq]);
      const text = personsWords(found);
      const [body] = text === undefined ? [] : ownBody(text);
      return found === undefined || found.from !== "person" || body === undefined ? undefined : { body, thread: recordOf(found).thread };
    },
    now: () => Date.now(),
    clock: (at) => wallOfZone(at, d.zone()),
    turnId: () => d.turns.current(),
    instant: (date, time) => ({ at: instantOfZone(date, time, d.zone()), zone: d.zone() ?? "UTC" }),
    run: (id) => {
      const turnId = d.turns.current();
      if (turnId === undefined || d.routineRuns === undefined) {
        return "unavailable";
      }
      const answer = d.routineRuns.runNow(id, "person");
      if (answer.outcome !== "started" && answer.code !== "running") {
        return answer.code;
      }
      d.routineRuns.started(turnId, id);
      return answer.outcome === "started" ? "started" : "running";
    },
    command: (line) => ownActCommand(d, line),
    removables: (what) => ownRemovables(d, what),
    ...(d.nearNotes === undefined ? {} : { nearNotes: d.nearNotes }),
    beside: (what) => ownBeside(d, what),
    remove: (what, id) => ownRemove(d, what, id),
    edit: (what, id, change) => ownEdit(d, what, id, change),
    ...(d.watch === undefined ? {} : { routine: d.watch }),
    zone: d.zone,
    ...(d.notes === undefined ? {} : { note: d.notes }),
    ...(d.unmark === undefined ? {} : { ordinary: d.unmark }),
    ...(d.pages === undefined ? {} : { page: d.pages }),
    offers: d.offers,
    previousSaid: d.previousSaid,
    log: d.log,
  });
}

export type { OwnAct, OwnActReceipt };

/**
 * One command line of an act, run on the command line's own `remind add` or `todo add` with books that are this boundary's: the turn's own cards, the person's own words already checked by
 * `OwnActs`, and no check of the turn's, so no run's predicate refuses it. The answer is the command's own.
 */
async function ownActCommand(d: OwnActsDeps, line: string): Promise<OwnAnswer> {
  const turnId = d.turns.current();
  if (turnId === undefined || d.reminders === undefined) {
    return { text: "Not done: it could not be done just now.", error: "unavailable" };
  }
  const manuals = new ManualsRead();
  manuals.add("remind", "add");
  manuals.add("todo", "add");
  const { ctx, already, data } = ownBooks(d, d.reminders, turnId);
  const outcome = await d.line().execute(line, { manuals, ctx, signal: new AbortController().signal });
  const written = data();
  return {
    text: outcome.text,
    ...(outcome.error === undefined ? {} : { error: outcome.error }),
    ...(already() && outcome.error === undefined ? { already: true as const } : {}),
    ...(outcome.error === undefined && written !== undefined ? { data: written } : {}),
  };
}

/**
 * The reminders or list items the person has, with the desk's own ids, for a removal to find its target among: the reminders soonest first, and the items of their list
 * as Tasks shows them (the app's own first steps and the reminders are not items). Undefined when the store cannot be read: a removal never guesses at what is kept.
 */
async function ownRemovables(d: OwnActsDeps, what: RemovalKind): Promise<readonly Removable[] | undefined> {
  if (what === "note") {
    const notes = await d.noteRows?.();
    const zone = d.zone();
    return notes?.map((note) => ({
      id: String(note.id),
      text: note.text,
      note: note.id,
      ...(note.starter === undefined ? {} : { starter: true as const }),
      ...ifSaid(note.said),
      // A private note's words are read here for code to find it and are never shown; a list says only its number and the day it was written.
      ...(note.private === true
        ? { private: true as const, ...(note.at === undefined ? {} : { from: note.at }), ...(zone === undefined ? {} : { zone }) }
        : {}),
    }));
  }
  if (d.reminders === undefined) {
    return undefined;
  }
  const lines = d.reminders.lines();
  if (lines === "unavailable") {
    return undefined;
  }
  if (what === "remind") {
    return soonest(lines).flatMap((line): Removable[] =>
      line.text === undefined
        ? []
        : [
            {
              id: line.id,
              text: line.text,
              at: line.at,
              zone: line.zone,
              ...(line.repeat !== undefined || line.schedule !== undefined ? { repeats: true as const } : {}),
            },
          ],
    );
  }
  const board = await d.todos.toDo(lines);
  return board === "unavailable" ? undefined : board.rows.flatMap((row): Removable[] => (row.kind === "item" ? [{ id: row.id, text: row.title }] : []));
}

/** How many rows beside the person's own to-dos the Tasks list shows (the reminders and the app's first steps): rows `removables` never offers, so a "nothing to remove" is said truthfully. None for any other kind or when unreadable. */
async function ownBeside(d: OwnActsDeps, what: RemovalKind): Promise<number | undefined> {
  const lines = what === "todo" ? d.reminders?.lines() : undefined;
  if (lines === undefined || lines === "unavailable") {
    return undefined;
  }
  const board = await d.todos.toDo(lines);
  return board === "unavailable" ? undefined : board.rows.filter((row) => row.kind !== "item").length;
}

/**
 * Takes one reminder or list item off through the turn's own books, as the person's own words asked (checked by `OwnActs`): the same cancel and remove their books make, with the card under the reply.
 * No model's command reaches this, and the books the turn's model and a task's hold refuse it in lab, so this is the only way a thing goes off.
 */
async function ownRemove(d: OwnActsDeps, what: RemovalKind, id: string): Promise<"removed" | "gone" | "refused"> {
  if (what === "note") {
    return d.noteRemove === undefined || !/^\d+$/u.test(id) ? "refused" : await d.noteRemove(Number(id));
  }
  const turnId = d.turns.current();
  if (turnId === undefined || d.reminders === undefined) {
    return "refused";
  }
  const cards = d.cardsFor(turnId);
  if (what === "remind") {
    const book = withReminderCards(d.reminders.bookFor({}, turnId), { changed: cards.reminder, log: d.log });
    const ended = await book.cancel(id);
    if (ended === "cancelled") {
      return "removed";
    }
    return ended === "unknown" ? "gone" : "refused";
  }
  const todos = todoBook({
    todos: d.todos,
    source: () => d.source(turnId),
    ownersTurn: () => true,
    changed: cards.todo,
    log: d.log,
  });
  const ended = await todos.remove(id);
  if (ended === "done") {
    return "removed";
  }
  return ended === "already" || ended === "unknown" ? "gone" : "refused";
}

/**
 * Changes one reminder, list item or note through the turn's own desks, as the person's own words asked (checked by `OwnActs`): a note's words, a list item's title, or a reminder
 * moved (the new one is set first and the old one cancelled after, so a time the book refuses leaves the old one as it was). No model's command reaches this, and the books and the notes desk the turn's
 * model and a task's hold refuse a change in lab, so this is the only way a thing that exists is changed.
 */
async function ownEdit(d: OwnActsDeps, what: RemovalKind, id: string, change: EditChange): Promise<"edited" | "gone" | "refused"> {
  if (what === "note") {
    return d.noteEdit === undefined || change.text === undefined || !/^\d+$/u.test(id) ? "refused" : await d.noteEdit(Number(id), change.text);
  }
  if (what === "todo") {
    return change.text === undefined ? "refused" : retitled(await d.todos.retitle(id, change.text));
  }
  return await moveReminder(d, id, change);
}

/** How a to-do's retitle ended, as a change ends. */
function retitled(ended: "done" | "already" | "unknown" | "unavailable"): "edited" | "gone" | "refused" {
  if (ended === "unknown") {
    return "gone";
  }
  return ended === "done" || ended === "already" ? "edited" : "refused";
}

/**
 * One reminder moved: the new one is set first, then the old one cancelled, through the turn's own book and card. One made from a contact's card is changed in
 * place, since an add would make it the person's own words and lose the card (client protocol, rule 1173).
 */
export async function moveReminder(
  d: Pick<OwnActsDeps, "turns" | "reminders" | "cardsFor" | "log">,
  id: string,
  change: EditChange,
): Promise<"edited" | "gone" | "refused"> {
  const turnId = d.turns.current();
  if (turnId === undefined || d.reminders === undefined) {
    return "refused";
  }
  const line = d.reminders.lines();
  const old = line === "unavailable" ? undefined : line.find((each) => each.id === id);
  if (old === undefined) {
    return "gone";
  }
  if (change.at === undefined || change.zone === undefined || old.text === undefined) {
    return "refused";
  }
  const cards = d.cardsFor(turnId);
  if (old.request !== undefined) {
    const own = withReminderCards(d.reminders.bookFor({ changes: async () => true }, turnId), { changed: cards.reminder, log: d.log });
    const changed = await own.change?.(id, { text: old.text, at: change.at, zone: change.zone, request: old.request });
    return changed?.ok === true ? "edited" : "refused";
  }
  const book = withReminderCards(d.reminders.bookFor({}, turnId), { changed: cards.reminder, log: d.log });
  const added = await book.add({ text: old.text, at: change.at, zone: change.zone });
  if (!added.ok) {
    return "refused";
  }
  if (added.already !== true) {
    await book.cancel(id);
  }
  return "edited";
}

/**
 * The instructions a watch's routine runs on: fixed words around the person's own words, quoted. Nothing a page or a model wrote is in them, so what a card carries is theirs alone.
 */
export function watchInstructions(text: string): string {
  return `Their ask, in their own words: "${text.replaceAll('"', "'")}". Each run: look at it on its own page (sylo web read; a browser task only if the page needs one) and compare with what the last run saw. Tell them only when what they asked for happens, or the price or stock changes, with the figure and the page's link; say nothing when nothing changed, never the same news twice. If the page fails three runs in a row, say so once. Once what they asked for has happened and they were told, say so and stop.`;
}

/** The one command a watch runs: a routine on `days` at `at` in `tz`, from the draft's fields. No allowance, no read scope and no `--same-as` ever: the card proposes and the person signs. */
export function watchLine(draft: WatchDraft, fresh: boolean): string {
  return [
    "sylo schedule create",
    // A leading dash would lex as a flag; the title is their words, so only that mark goes.
    `--title ${quoteArg(draft.title.replace(/^[\s-]+/u, ""))}`,
    `--instructions ${quoteArg(watchInstructions(draft.text))}`,
    `--at ${quoteArg(draft.at)}`,
    ...draft.days.map((day) => `--days ${day}`),
    `--tz ${quoteArg(draft.tz)}`,
    ...(fresh ? ["--new"] : []),
  ].join(" ");
}

const sameTitle = (a: string | undefined, b: string): boolean =>
  a !== undefined && a.replaceAll(/\s+/gu, " ").trim().toLocaleLowerCase() === b.toLocaleLowerCase();

/**
 * A watch's card, opened through the turn's own routine desk by the real `schedule create` (so its limits, its alike, joined and live answers, and its card log all apply as they do to a model's
 * call). `run` executes one line on a context whose routines are `routines`, wrapped here to keep the desk's answer. A routine already waiting or kept with this title is `already`; one of another
 * title at the same time is asked again once with `--new`. Never `--same-as`.
 */
export async function ownWatchRoutine(
  d: {
    readonly routines: Routines;
    readonly run: (line: string, routines: Routines) => Promise<{ readonly text: string; readonly error?: string | undefined }>;
    /** Called once a new card is open (never on a refusal, nor when the routine was already there), so a task this turn starts is told. */
    readonly opened?: () => void;
  },
  draft: WatchDraft,
): Promise<OwnAnswer> {
  let pending: PendingCard | undefined;
  const kept: Routines = {
    ...d.routines,
    draft: async (made, signal) => {
      pending = await d.routines.draft(made, signal);
      return pending;
    },
  };
  const attempt = async (fresh: boolean): Promise<{ readonly text: string; readonly error?: string | undefined; readonly card: PendingCard | undefined }> => {
    pending = undefined;
    const outcome = await d.run(watchLine(draft, fresh), kept);
    return { ...outcome, card: pending };
  };
  let end = await attempt(false);
  if (end.error === undefined && (end.card?.alike?.length ?? 0) > 0 && !end.card?.alike?.some((each) => sameTitle(each.title, draft.title))) {
    end = await attempt(true);
  }
  const answer = { text: end.text, ...(end.error === undefined ? {} : { error: end.error }) };
  if (end.error !== undefined) {
    return answer;
  }
  const waiting = end.card?.joined === true || end.card?.live !== undefined || (end.card?.alike?.length ?? 0) > 0;
  // Only a card this act opened is unsigned and the one voice on the watch; a routine found already there (waiting or live) is not.
  if (!waiting) {
    d.opened?.();
  }
  return waiting ? { ...answer, already: true as const, data: { title: draft.title } } : { ...answer, data: { title: draft.title } };
}

/** The books of this boundary: the turn's own cards, the person's words already checked, and no check of the turn's, so no run's predicate refuses a write. `already`: the books left it as it was. */
function ownBooks(
  d: OwnActsDeps,
  desk: ReminderDesk,
  turnId: string,
): { readonly ctx: SyloContext; readonly already: () => boolean; readonly data: () => OwnData | undefined } {
  const cards = d.cardsFor(turnId);
  // The books' own answer for a write they left as it was (the very reminder set, the item already to do), read from the book and never from the command's words.
  let already = false;
  // What the book wrote, as data: the words, the instant a reminder first fires and its zone; never a line the command printed.
  let data: OwnData | undefined;
  const reminders = withReminderCards(desk.bookFor({}, turnId), { changed: cards.reminder, log: d.log });
  const todos = todoBook({
    todos: d.todos,
    source: () => d.source(turnId),
    ownersTurn: () => true,
    changed: cards.todo,
    log: d.log,
  });
  const ctx: SyloContext = {
    ...reactionContext(d.turns.chat(turnId)),
    clock: d.clock,
    reminders: {
      ...reminders,
      add: async (draft) => {
        const added = await reminders.add(draft);
        already ||= added.ok && added.already === true;
        if (added.ok && draft.schedule === undefined && draft.repeat === undefined) {
          data = { text: draft.text, at: added.at, zone: draft.zone };
        }
        return added;
      },
    },
    todos: {
      ...todos,
      add: async (title, source) => {
        const added = await todos.add(title, source);
        already ||= added === "present";
        if (added === "added" || added === "present") {
          data = { text: title };
        }
        return added;
      },
    },
  };
  return { ctx, already: () => already, data: () => data };
}

/** The to-do list with the reminders as it is now, or "unavailable". */
export type OwnBoard = Awaited<ReturnType<Todos["toDo"]>>;

/** The to-do or reminder a change names, as it is now on the `board`: none when it is gone or done; `carded` marks one whose card the person saw (`Source.carded`). */
export function ownRowSource(
  change: { readonly kind: OwnKind; readonly id: string; readonly at: number },
  board: Exclude<OwnBoard, "unavailable">,
  carded: boolean,
): Source | undefined {
  const row = board.rows.find((each) => each.id === change.id && each.kind === (change.kind === "todo" ? "item" : "reminder"));
  const mark = carded ? ({ carded: true } as const) : {};
  if (row?.kind === "item") {
    return { id: row.id, kind: "todo", text: row.title, at: change.at, ...mark };
  }
  return row?.kind === "reminder"
    ? { id: row.id, kind: "reminder", text: reminderWords(row.title, row.reminder?.at, row.reminder?.zone ?? "UTC"), at: change.at, ...mark }
    : undefined;
}

/** What the sources of the person's own changes are read from. */
export interface OwnReads {
  readonly held: OwnChanges;
  readonly board: () => Promise<OwnBoard>;
  readonly notes: Pick<Store["notes"], "list">;
  readonly failed: (error: unknown) => void;
}

/** The note `id` as it is now when it is live and not sensitive (the store leaves a sensitive one out before its words are read), else none. */
async function noteSource(notes: OwnReads["notes"], id: string): Promise<Source | undefined> {
  const number = Number(id);
  const [note] = await notes.list({ limit: 1, offset: 0, before: number + 1, leaveOutSensitive: true, leaveOutFaded: true });
  return note?.id === number && note.sensitive !== true ? { id, kind: "note", at: note.changed ?? note.at, ...noteWords(note) } : undefined;
}

/**
 * The things the person filed or changed that no look run has told (`OwnChanges`), each as it is now, loaded by code from the stores and never through the model
 * (`RoutineRunsHost.ownChanged`; none unless the mode tells changes as news): a note that is live and not sensitive (a routine reads none, rule 372), a to-do still to do, a reminder still active. One that is gone, done or
 * sensitive is skipped; one that cannot be read now is left for the next run.
 */
export async function changedSources(d: OwnReads | undefined): Promise<readonly Source[]> {
  const found: Source[] = [];
  if (d === undefined) {
    return found;
  }
  // The to-do list and the reminders are read once, for every to-do and reminder in the list.
  let board: OwnBoard | undefined;
  const now = Date.now();
  for (const change of d.held.pending(now)) {
    try {
      if (change.kind === "note") {
        const note = await noteSource(d.notes, change.id);
        if (note !== undefined) {
          found.push(note);
        }
        continue;
      }
      board ??= await d.board();
      const row = board === "unavailable" ? undefined : ownRowSource(change, board, d.held.isCarded(change.kind, change.id, change.at, now));
      if (row !== undefined) {
        found.push(row);
      }
    } catch (error) {
      d.failed(error);
    }
  }
  return found;
}

/**
 * The to-dos and reminders whose card the person saw (`OwnChanges.cardedSet`), each as it is now and `carded`, whether or not anything recorded it as a change of theirs: what a run
 * reads of them is marked, so no routine tells the person what the card already did (`RoutineRunsHost.ownCarded`). One that is gone or done is skipped.
 */
export async function cardedSources(d: OwnReads | undefined): Promise<readonly Source[]> {
  const told = d?.held.cardedSet(Date.now()) ?? [];
  const board = d === undefined || told.length === 0 ? "unavailable" : await d.board();
  return board === "unavailable" ? [] : told.flatMap((card) => ownRowSource(card, board, true) ?? []);
}

/** A note's message seq, when it has one. */
function ifSaid(said: number | undefined): { readonly said?: number } {
  return said === undefined ? {} : { said };
}
