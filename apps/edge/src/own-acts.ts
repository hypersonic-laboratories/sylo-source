// What the person asks in so many words (run a routine of theirs now, remind them of something, put something on their list) is done by code from their own message, at one
// boundary, and not by whichever run happens to carry the turn. The intake plan names the act; `OwnActs.execute` is the only place that carries it out, and
// the authority is the person's own record: the seqs are their typed or dictated messages of this thread, the act's words are found in that record's own body (never a quoted reply,
// a page or the model's brief), and the act is done once, in a few at most. It writes through the same desks the Run now button and the books use, so the card stands
// under the turn's reply and the own change is recorded as for the turn's own write (`Sylo.ownAct` gives it the desks); it never pays, sends, shares, reads outside content or
// touches the Vault, keys or sign-in. Logs carry kinds, outcomes and codes, never a word of the person's.
import { type ScheduleDay, scheduleDaysOf } from "@sylo/cli/context";
import { quote } from "@sylo/cli/parse";
import {
  type Edited,
  editedText,
  namesNothing,
  offerLine,
  type Proposed,
  type Removal,
  type RemovalRow,
  receiptText,
  removalText,
} from "@sylo/loop/code-reply";
import { valueSwapped } from "@sylo/loop/keep";
import {
  asksFor,
  DOC_ASKS,
  holdsEdit,
  holdsRemoval,
  isBareForget,
  NOTE_ASKS,
  numberChosen,
  type PendingKind,
  pendingHolds,
  type RemovalKind,
  RUN_ASKS,
  RUN_STOPS,
  removalMeansAll,
  removalNamesEvery,
  STATE_ASKS,
  TIME_NAMED,
} from "@sylo/loop/own-words";
import type { Log } from "./log.ts";
import type { Offers } from "./offers.ts";

/**
 * One act the intake plan names, as the host takes it (a structural type: the loop's own type for it arrives with the plan, and this is what a hook of it must give).
 * `index` is the item's place in the plan; `routine` is the id code resolved from the desk's own list for the title, never the model's.
 */
export type OwnAct =
  | { readonly kind: "run"; readonly index: number; readonly routine: string; readonly title: string }
  | { readonly kind: "remind"; readonly index: number; readonly text: string; readonly date?: string; readonly time?: string; readonly in?: string }
  | { readonly kind: "todo"; readonly index: number; readonly text: string }
  | {
      readonly kind: "note";
      readonly index: number;
      readonly text: string;
      readonly fact?: string;
      readonly date?: string;
      readonly time?: string;
      readonly unasked?: true;
      readonly private?: true;
    }
  | { readonly kind: "ordinary"; readonly index: number }
  | { readonly kind: "doc"; readonly index: number; readonly title: string }
  | {
      readonly kind: "watch";
      readonly index: number;
      readonly text: string;
      readonly title: string;
      readonly time?: string;
      readonly days?: readonly ScheduleDay[];
    }
  | { readonly kind: "remove"; readonly index: number; readonly what: RemovalKind; readonly words: string; readonly date?: string }
  | { readonly kind: "edit"; readonly index: number; readonly what: RemovalKind; readonly words: string; readonly date?: string; readonly to: EditTo };

/** A removal of a reminder, a to-do or a note: the kinds the lists and the notes desk take; a standing instruction has its own way (`#carryRemoveInstruction`). */
type RemoveAct = Omit<Extract<OwnAct, { kind: "remove" }>, "what"> & { readonly what: RemovalKind };

/** What an edit act changes: the new words, day or time (`intake.ts`'s `EditTo`, structurally). */
export interface EditTo {
  readonly text?: string;
  readonly date?: string;
  readonly time?: string;
  /** A note's correction read by code from their words: `text` is the new value, put in place of the old one in the one note they mean (`mended`). */
  readonly fix?: true;
  /** With `fix`: the words naming what a changed value belongs to; the one note holding them has its closest value put right, else the statement is kept as a new note. */
  readonly about?: string;
}

/** What a change sets of one item the person has (`OwnActsHost.edit`): a note's or a list item's new words, or a reminder's new first time and its zone. */
export interface EditChange {
  readonly text?: string;
  readonly at?: number;
  readonly zone?: string;
}

/**
 * What a watch's routine card is made of, and nothing more: a closed type, so no edit can add an allowance, a read scope, a send or a pay to a card code opens (`sameAs` and `instructions` are code's
 * alone, built in the host from `text`). `at` is `HH:MM`, `days` the days it runs (`daily` for every day) and `tz` the person's own zone.
 */
export interface WatchDraft {
  readonly title: string;
  readonly text: string;
  readonly at: string;
  readonly days: readonly ScheduleDay[];
  readonly tz: string;
}

/** What a desk wrote, as data: the words, the instant a reminder first fires and its zone, a note's number and the one it is close to, a page's or routine's title. */
export interface OwnData {
  readonly text?: string;
  readonly at?: number;
  readonly zone?: string;
  readonly note?: number;
  readonly near?: number;
  readonly title?: string;
  /** A note kept private as the person asked: code says it stays private, and a list shows it by its number alone. */
  readonly private?: true;
}

/** A desk's answer to an act, shaped as a command's (`text`, `error`, `already`), with the data of what it wrote when it says. */
export interface OwnAnswer {
  readonly text: string;
  readonly error?: string;
  readonly already?: true;
  readonly data?: OwnData;
}

/** How an act ended, for the turn's reading: the line is the command's own first line (or code's, for a run), a fixed line with no word of the person's but their own text; the data is what the desk wrote, which `code-reply.ts` words. */
export interface OwnActReceipt extends OwnData {
  readonly kind: OwnAct["kind"];
  readonly outcome: "ran" | "already" | "refused";
  /** The command's error code for a refusal. */
  readonly code?: string;
  readonly line: string;
  /** Every kind an offer's set wrote (a plain yes to a set of several): the reply check marks each of them done. */
  readonly kinds?: readonly OwnAct["kind"][];
  /** A plain yes that set several alternatives of an offer: one receipt of data for each, in the order the line showed them. */
  readonly parts?: readonly OwnActReceipt[];
  /** A plain yes to a prose offer that code turned into its own: what code asks the person to confirm. Nothing was written. */
  readonly offered?: readonly Proposed[];
  /** A plain yes to a prose offer for which the model proposed nothing code can set. Nothing was written. */
  readonly none?: true;
  /** A removal: what was taken off, or the list code asks which of, or the "all" it asks to confirm. Code words it from this alone. */
  readonly removal?: Removal;
  /** A change: the item as it reads now, or the list code asks which of. Code words it from this alone. */
  readonly edited?: Edited;
}

/** One reminder or list item the person has, as a removal finds it: the desk's own id, and the words (and for a reminder the time) code shows. */
export interface Removable extends RemovalRow {
  readonly id: string;
  /** A reminder that repeats: a change would drop its schedule, so code never moves it. */
  readonly repeats?: true;
  /** A private (sensitive) note: code finds, changes (its mark stays) and removes it as the person's own, and never shows its words. */
  readonly private?: true;
  /** A note the first-run seed made: words that name nothing ("the old note") never mean it, while its number or its words still do. */
  readonly starter?: true;
  /** A note: the seq of the person's message the turn that kept it answered, so a correction with no old words finds the note a model kept from the message before it. */
  readonly said?: number;
}

/** What `OwnActs` needs of the host. */
export interface OwnActsHost {
  /** The language the person set their app to (none says the words in English). */
  readonly language?: (() => string | undefined) | undefined;
  /** The name the person gave, so "mine" finds the notes that name them as the owner. */
  readonly personName?: (() => string | undefined) | undefined;
  /** The object's key-value storage, for the once-only record. */
  readonly kv: { get(key: string): unknown; put(key: string, value: unknown): void };
  /** The person's own typed or dictated words at `seq` without the quote a reply opens with, and the thread it was written in; none for any other record (Sylo's, a card's, a tap, a paste, a missing one). */
  readonly said: (seq: number) => Promise<{ readonly body: string; readonly thread: string | undefined } | undefined>;
  /** The thread the turn answers in (the main chat when none). */
  readonly thread: () => string | undefined;
  /** Whether a turn is running to put the card under. */
  readonly turning: () => boolean;
  /** Runs one command line (`sylo remind add ...`, `sylo todo add ...`) on books that are this boundary's, through the turn's cards. */
  readonly command: (line: string) => Promise<OwnAnswer>;
  /** Keeps a note of the person's own words through the turn's notes desk, with the person's authority (`asked`): the answer shaped as a command's. Absent: no note act is done. */
  readonly note?: (text: string, unasked?: boolean, hidden?: boolean, message?: string) => Promise<OwnAnswer>;
  /** Takes the sensitive mark off the note the chat means, through the turn's notes desk with the person's authority (`asked`). Absent: no ordinary act is done. */
  readonly ordinary?: () => Promise<OwnAnswer>;
  /** Writes the page the person's words ask for, through the turn's own documents (`asked`). Absent: no doc act is done. */
  readonly page?: (title: string) => Promise<OwnAnswer>;
  /** Opens the routine's card for a watch (`sylo schedule create`, daily at `at`) under the turn's own desk; the person's device still signs it. Absent: no watch act is done. */
  readonly routine?: (draft: WatchDraft) => Promise<OwnAnswer>;
  /** The person's own zone; none when it is not known, and no watch is then opened (a zone is never guessed). */
  readonly zone?: () => string | undefined;
  /** The time as the person's clock says it: `date` is `YYYY-MM-DD`, `time` is `HH:MM`, `at` is the instant; the zone is theirs. */
  readonly clock: (at: number) => { readonly date: string; readonly time: string };
  readonly now: () => number;
  /** Lab's offers: the thread's open offer, which the person's next message resolves (`answerOffer`). */
  readonly offers: Pick<Offers, "open" | "resolve" | "make" | "pend" | "pending" | "resolvePending" | "pendingTakenBy" | "spendPending">;
  /** The turn the acts are done for: the one an offer made by an act belongs to. */
  readonly turnId: () => string | undefined;
  /** The person's own message right before `seq` in this thread; none when there is none or the thread cannot be read. A correction with no old words means the note that message saved. */
  readonly previousSaid: (seq: number) => Promise<number | undefined>;
  /** The instant a date and time of day are on the person's clock, and the zone that clock is in. */
  readonly instant: (date: string, time: string) => { readonly at: number; readonly zone: string };
  /** Starts the routine `id` as the Run now button does and notes it for the turn's records; its refusal code otherwise. */
  readonly run: (id: string) => "started" | "running" | string;
  /** The reminders or the list items the person has, each with the id code resolved from the desk (never a model's), soonest first; undefined when they cannot be read. Absent: no removal is done. */
  readonly removables?: (what: RemovalKind) => Promise<readonly Removable[] | undefined>;
  /** The numbers of the notes nearest words in meaning, best first, close enough to be meant: what a removal offers when no note holds its words. Absent: words alone. */
  readonly nearNotes?: (words: string) => Promise<readonly number[]>;
  /** For to-dos: how many rows beside the person's own the list shows (reminders, the app's first steps), which code never removes as to-dos; so "no to-dos" is never said of a list that shows rows. */
  readonly beside?: (what: RemovalKind) => Promise<number | undefined>;
  /** Takes the one item `id` off through the turn's own desk with the person's authority (`asked`): `gone` when it was already gone. Absent: no removal is done. */
  readonly remove?: (what: RemovalKind, id: string) => Promise<"removed" | "gone" | "refused">;
  /** Changes the one item `id` through the turn's own desk with the person's authority (`asked`), as their words named it: `gone` when it is not there any more. Absent: no change is done. */
  readonly edit?: (what: RemovalKind, id: string, change: EditChange) => Promise<"edited" | "gone" | "refused">;
  readonly log: Log;
}

/** The most reminders, to-dos, notes, marks and pages one message's acts make: the reminder book's per-turn most, the to-do book's, three notes and one of each of the others. A run has no count: each routine runs once, by its own key. */
export const MOST_REMINDERS = 5;
export const MOST_TODOS = 5;
export const MOST_NOTES = 3;
export const MOST_MARKS = 1;
export const MOST_PAGES = 1;
export const MOST_WATCHES = 1;
/** One message names at most this many items to take off, each its own act (a which-one list or an all is not a removal). */
export const MOST_REMOVALS = 3;

const KEY = "own.acts";
/** The thread's open question about a removal (which one, or all of them), kept as the offers are: for the person's next message to answer. */
const REMOVAL_KEY = "own.removal";
/** How long an open removal question waits for its answer: an hour, as a stale list is never answered by a number said later. */
const REMOVAL_LIFE_MS = 3_600_000;
/** The thread's reminder ask code handed to the turn's model, by the person's message that asked it: state only, which the very next message of theirs reads. */
const HANDED_KEY = "own.handed";
/** The newest messages whose acts are kept as done. */
const MESSAGES_KEPT = 64;

interface Done {
  readonly seq: number;
  /** Each act done, by its once-only key (`actKey`), and how it ended. */
  readonly done: Readonly<Record<string, "ran" | "already" | "refused">>;
  readonly reminders: number;
  readonly todos: number;
  readonly notes: number;
  readonly marks: number;
  readonly pages: number;
  readonly watches?: number;
  readonly removals?: number;
  /** The removal acts' receipts, by once-only key: a replay after a restart says what the first said, from the same data. */
  readonly kept?: Readonly<Record<string, OwnActReceipt>>;
  /** The note acts that made an offer, by once-only key: the receipt's own data, so a replay after a restart makes the same offer again (the in-memory draft is lost with the restart). */
  readonly offered?: Readonly<Record<string, OfferedNote>>;
  /** The numbers of the notes this message's acts saved: a correction with no old words in it ("sorry, it's Dr Leigh") means the note saved from the person's message before it. */
  readonly noted?: readonly number[];
  /** The thread those notes were saved in. */
  readonly thread?: string;
}

/** What a saved note that offered a reminder gave back: the data the receipt and the offer's alternative are made of. */
interface OfferedNote {
  readonly text: string;
  readonly at: number;
  readonly zone: string;
  readonly note?: number;
  readonly near?: number;
}

/**
 * The once-only key of an act: a short hash of its kind and words (a reminder's time too), not its place in the plan, so a plan made again with the same act at another place is the act done, and other words
 * at the same place are another act. FNV-1a over the words as the check reads them; deterministic, no word of the person's kept.
 */
function actKey(act: OwnAct): string {
  // A reminder's when is part of the act: the same words at another time are another reminder.
  const subject = subjectOf(act);
  const when = whenKeyOf(act);
  let hash = 0x811c9dc5;
  for (const char of `${act.kind}\u0000${subject}\u0000${when}`) {
    hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

/** What else makes an act another one: a reminder's day and time, and what a change sets. */
function whenKeyOf(act: OwnAct): string {
  if (act.kind === "remind") {
    return `${act.date ?? ""}|${act.time ?? ""}|${act.in ?? ""}`;
  }
  return act.kind === "edit" ? `${wordsOf(act.to.text ?? "").join(" ")}|${act.to.date ?? ""}|${act.to.time ?? ""}` : "";
}

/** The words an act's once-only key hashes: a routine's id, the mark itself, a page's title, or the act's own words. */
function subjectOf(act: OwnAct): string {
  if (act.kind === "run") {
    return act.routine;
  }
  if (act.kind === "remove" || act.kind === "edit") {
    return `${act.what} ${wordsOf(act.words).join(" ")}`;
  }
  if (act.kind === "ordinary") {
    return "ordinary";
  }
  return act.kind === "doc" ? wordsOf(act.title).join(" ") : wordsOf(act.text).join(" ");
}

/** The record after an act of `kind` ended: one more of that kind when it ran. */
function counted(
  record: Done,
  kind: OwnAct["kind"],
  receipt: OwnActReceipt,
): Pick<Done, "reminders" | "todos" | "notes" | "marks" | "pages" | "watches" | "removals"> {
  const ran = receipt.outcome === "ran";
  const kept = receipt.outcome !== "refused";
  const plus = (was: number | undefined, mine: OwnAct["kind"], when: boolean): number => (was ?? 0) + (kind === mine && when ? 1 : 0);
  return {
    reminders: plus(record.reminders, "remind", ran),
    todos: plus(record.todos, "todo", ran),
    notes: plus(record.notes, "note", ran),
    marks: plus(record.marks, "ordinary", ran),
    pages: plus(record.pages, "doc", ran),
    watches: plus(record.watches, "watch", kept),
    removals: (record.removals ?? 0) + ((kind === "remove" || kind === "edit") && kept ? 1 : 0),
  };
}

/** A refusal names the words it did not carry out, so code can say what was not done: the act's own words, never the model's. */
function withWords(act: OwnAct, receipt: OwnActReceipt): OwnActReceipt {
  if (receipt.outcome !== "refused" || receipt.text !== undefined || receipt.title !== undefined) {
    return receipt;
  }
  if (act.kind === "remind" || act.kind === "todo" || act.kind === "note") {
    return { ...receipt, text: act.text };
  }
  return act.kind === "run" || act.kind === "doc" || act.kind === "watch" ? { ...receipt, title: act.title } : receipt;
}

const refused = (kind: OwnAct["kind"], code: string, line: string): OwnActReceipt => ({ kind, outcome: "refused", code, line });

/** What a removal or a change code left to the turn says: what to read and run, to ask when more than one could be meant, and to change nothing their message does not ask for. */
const PICKS_LINES = Object.freeze({
  remind: Object.freeze({
    remove:
      "Left to you: code cancelled nothing, as it cannot tell which reminder their words mean. Read sylo remind list and cancel the ones they mean with sylo remind cancel --id, from what this chat shows; if more than one could be meant, ask which; if their message does not ask for this, change nothing.",
    edit: "Left to you: code changed nothing, as it cannot tell which reminder their words mean. Read sylo remind list and change the one they mean with sylo remind change --id, from what this chat shows; if more than one could be meant, ask which; if their message does not ask for this, change nothing.",
  }),
  todo: Object.freeze({
    remove:
      "Left to you: code took nothing off, as it cannot tell which to-do their words mean. Read sylo todo list and do what they ask to the one they mean, sylo todo done --id to tick it off or sylo todo remove --id to take it off, from what this chat shows; if more than one could be meant, ask which; if their message does not ask for this, change nothing.",
    edit: "Left to you: code changed nothing, as it cannot tell which to-do their words mean. Read sylo todo list and change the one they mean: first sylo todo add with its new words, then sylo todo remove --id for the old one, so nothing is lost if the add fails; work it out from what this chat shows; if more than one could be meant, ask which; if their message does not ask for this, change nothing.",
  }),
});

/**
 * A reminder's or a to-do's removal, change or tick whose words code cannot tie to one of them ("whatever you just made", "all of them", "make that 4pm", "tick it off", words that are not
 * theirs): code removes, changes and asks nothing, and the item stays the turn's, whose model reads the chat and the list, picks by id, and asks when more than one could be meant. Code
 * reads no word for "all", "which" or "it", and never acts on a guess.
 */
const modelPicks = (kind: "remove" | "edit", what: "remind" | "todo" = "remind"): OwnActReceipt => refused(kind, "model_picks", PICKS_LINES[what][kind]);

/**
 * Whether a removal or a change code cannot tie to one item goes to the turn's model (`modelPicks`): a reminder's always (its removal or change is the plan's reading of their message), a
 * to-do's only when one of their messages opens a removal or a change of a to-do (`holdsRemoval`, `holdsEdit`); a note's never.
 */
function handsOver(act: OwnAct, bodies: readonly string[]): act is Extract<OwnAct, { kind: "remove" | "edit" }> & { readonly what: "remind" | "todo" } {
  if ((act.kind !== "remove" && act.kind !== "edit") || act.what === "note") {
    return false;
  }
  return act.what === "remind" || bodies.some((body) => (act.kind === "remove" ? holdsRemoval("todo", body) : holdsEdit("todo", body)));
}

/**
 * A reminder whose words name no day or time code can read ("remind me to take out the bins", "a week before my mom's birthday"): code sets nothing at a time it would make up, and the
 * turn's model works the time out from the chat or their notes, or asks.
 */
const modelReads = (): OwnActReceipt =>
  refused(
    "remind",
    "model_reads",
    "Left to you: code set nothing, as no day or time it can read was named. If their message asks for a reminder, set it with sylo remind add at the time they mean, worked out from this chat or their notes (sylo note search), or ask when; if their message does not ask for this, change nothing.",
  );

/** The times of day a removal's or a change's words name, on one day when they say "today" or "tomorrow". */
interface NamedTime {
  readonly date?: string;
  readonly times: readonly string[];
}

/** The words of `text` as the check reads them: case, punctuation and accents folded, split on spaces. */
function wordsOf(text: string): string[] {
  return text
    .normalize("NFKD")
    .replaceAll(/\p{M}+/gu, "")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}\s]+/gu, " ")
    .split(/\s+/u)
    .filter((word) => word !== "");
}

/** Every word of three or more letters, and every number, of `act` is a word of `body` (case and punctuation folded). */
export function wordsAreTheirs(act: string, body: string): boolean {
  const theirs = new Set(wordsOf(body));
  return wordsOf(act)
    .filter((word) => /^\p{N}+$/u.test(word) || /\p{L}{3,}/u.test(word))
    .every((word) => theirs.has(word));
}

/** Some run of the body's words, joined with no gap, is `joined`: "heads up" and "headsup" both hold "headsup". */
function holdsRun(body: readonly string[], joined: string): boolean {
  return body.some((_, start) => {
    let run = "";
    for (let end = start; end < body.length && run.length < joined.length; end += 1) {
      run += body[end];
    }
    return run === joined;
  });
}

/**
 * A routine's title is named in the message: every word of three letters or more of it is a word of the body (every word, when it has none that long), case and hyphens folded.
 * A title that is one word with a hyphen ("Heads-up") is also named when its parts run together or apart ("headsup", "heads up"). "Morning plan" needs both words.
 */
function titleIsNamed(title: string, body: string): boolean {
  const mine = wordsOf(title);
  const theirs = wordsOf(body);
  if (mine.length === 0) {
    return false;
  }
  const words = new Set(theirs);
  const long = mine.filter((word) => /\p{L}{3,}/u.test(word));
  return (long.length === 0 ? mine : long).every((word) => words.has(word)) || holdsRun(theirs, mine.join(""));
}

const GAP = /^(\d{1,3})\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours)$/iu;

/** A gap such as `3m` or `2h` in milliseconds, none for anything else or one over a day. */
function gapMs(text: string): number | undefined {
  const [, amount, unit] = text.trim().match(GAP) ?? [];
  if (amount === undefined || unit === undefined) {
    return undefined;
  }
  const ms = Number(amount) * (unit.toLowerCase().startsWith("h") ? 3_600_000 : 60_000);
  return ms > 0 && ms <= 86_400_000 ? ms : undefined;
}

/** The time a reminder with a date and no time is set for: the reminder command's own default time of day (`DEFAULT_AT`, 9 am, in `packages/cli/src/namespaces/remind.ts`); that command takes no bare date. */
export const DEFAULT_REMINDER_TIME = "09:00";

/** The times of day a date alone is set for today, in order: the morning's 9 am, then the next of noon and 6 pm still ahead. */
const DATE_ALONE_TIMES: readonly string[] = Object.freeze([DEFAULT_REMINDER_TIME, "12:00", "18:00"]);

const dateAloneTimes = (today: boolean): readonly string[] => (today ? DATE_ALONE_TIMES : [DEFAULT_REMINDER_TIME]);

const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/u;

/** The acts of the person's own words: carried out once, in lab, for their own record, within a message's few. */
export class OwnActs {
  readonly #host: OwnActsHost;
  /** One act at a time: the once-only record and the few are read and kept without another act between them. */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(host: OwnActsHost) {
    this.#host = host;
  }

  /**
   * Carries out one act for the messages `seqs`, or refuses it with a code and does nothing. The checks, in order: lab, a turn to answer, the seqs are the person's own records of this
   * thread, the act's words are in one of their bodies, the act is not done already, and the message's few are not spent. Never throws.
   */
  async execute(seqs: readonly number[], act: OwnAct): Promise<OwnActReceipt> {
    const host = this.#host;
    const turn = this.#queue
      .then(() => this.#checked(seqs, act))
      .catch((): OwnActReceipt => refused(act.kind, "unavailable", "Not done: it could not be done just now."));
    this.#queue = turn;
    const receipt = withWords(act, await turn);
    this.#pend(act, receipt, seqs);
    // A removal says what it took off (a fixed word: note, remind, todo), so a record reads it as the command a model would have called.
    host.log("own.act", {
      kind: act.kind,
      outcome: receipt.outcome,
      code: receipt.code,
      ...(act.kind === "remove" || act.kind === "edit" ? { what: act.what } : {}),
    });
    return receipt;
  }

  /**
   * A reminder refused for a time gone by (`time_passed`) keeps a pending record, once, with the life of an offer: the refusal line promises "say a time and it is set", so the person's next
   * message that names the time completes it. The record holds the act's own words and the refusal line that carries it, never a time; any other message lets it lapse. A reminder handed to
   * the turn's model (`model_reads`) keeps no reminder text: it marks the thread as handed over instead (`#markHanded`), so the model, which asked, also answers what comes next.
   */
  #pend(act: OwnAct, receipt: OwnActReceipt, seqs: readonly number[]): void {
    const host = this.#host;
    const turn = host.turnId();
    if (act.kind === "remind" && receipt.code === "model_reads") {
      this.#markHanded(seqs);
      return;
    }
    if (
      act.kind !== "remind" ||
      receipt.outcome !== "refused" ||
      receipt.code !== "time_passed" ||
      // "the thing" is no reminder to wait for a time: a later bare "9 am" would set one of that name. Code asked for the whole of it instead.
      namesNothing(act.text) ||
      turn === undefined
    ) {
      return;
    }
    const shown = receiptText(receipt, undefined, host.language?.());
    if (shown !== undefined) {
      host.offers.pend(turn, oneLine(act.text), shown);
    }
  }

  /** The thread's reminder ask code handed to the turn's model at message `seq` (the newest of `seqs`): state, no word of the person's. */
  #markHanded(seqs: readonly number[]): void {
    const seq = Math.max(0, ...seqs.filter((each) => Number.isSafeInteger(each)));
    if (seq > 0) {
      this.#host.kv.put(HANDED_KEY, { thread: this.#host.thread() ?? "", seq });
    }
  }

  /**
   * Whether the person's message `seqs` is the very next of theirs after a reminder ask code handed to the turn's model in this thread: the model asked about it, so a reminder act in
   * this message is its too. The mark lives for that one message: any later one finds it stale and drops it. Never throws.
   */
  async #answersHanded(seqs: readonly number[]): Promise<boolean> {
    const host = this.#host;
    const held: unknown = host.kv.get(HANDED_KEY);
    const mark = typeof held === "object" && held !== null ? (held as { readonly thread?: unknown; readonly seq?: unknown }) : undefined;
    if (mark === undefined || mark.thread !== (host.thread() ?? "") || typeof mark.seq !== "number") {
      return false;
    }
    const first = Math.min(...seqs);
    const before = await host.previousSaid(first).catch((): undefined => undefined);
    if (first > mark.seq && before !== mark.seq) {
      host.kv.put(HANDED_KEY, undefined);
    }
    return before === mark.seq;
  }

  /**
   * A message of the person's that skips the intake (an attachment, a Hub item's page, a follow-up) answers no pending record: it lets the thread's record lapse, as any other message does, so a
   * later "9 am" sets nothing. Never throws; nothing is done when no record is open or this is not lab.
   */
  async lapsePending(seqs: readonly number[]): Promise<void> {
    const host = this.#host;
    const turn = this.#queue
      .then(() => {
        const thread = host.thread() ?? "";
        const newest = Math.max(0, ...seqs.filter((seq) => Number.isSafeInteger(seq)));
        if (newest !== 0 && this.#asked(thread) !== undefined && (this.#asked(thread)?.seq ?? newest) < newest) {
          host.kv.put(REMOVAL_KEY, undefined);
        }
        if (newest !== 0 && host.offers.pending(thread) !== undefined) {
          host.offers.resolvePending(thread, newest, false);
          host.log("own.act", { kind: "remind", outcome: "none", reason: "pending_lapsed" });
        }
        return undefined;
      })
      .catch((): undefined => undefined);
    this.#queue = turn;
    await turn;
  }

  /**
   * The person's newest message answers the thread's open offer. Any message of their own takes the offer for the turn's model, which reads whether it is a yes and writes what it decides (a write the offer allows once); a message that is not theirs lets it lapse. Never throws.
   * Undefined: no open offer, or not lab, so nothing here was touched.
   */
  async answerOffer(seqs: readonly number[], reading = false): Promise<OwnActReceipt | undefined> {
    const host = this.#host;
    if (!host.turning()) {
      return undefined;
    }
    const turn = this.#queue.then(() => this.#answered(seqs, reading)).catch((): OwnActReceipt | undefined => undefined);
    this.#queue = turn;
    return await turn;
  }

  /**
   * The person's message `newest` answers the thread's pending record, a reminder refused for want of a time. A message of their own that names a time takes it: the record
   * is kept as completed by that message, for the act or the turn that sets exactly its text, and nothing is written here. A plain yes names no time, so it lets the record lapse and code says
   * nothing is set yet; any other message lets it lapse. Undefined: no record was open.
   */
  async #pendingAnswered(thread: string, newest: number): Promise<OwnActReceipt | undefined> {
    const host = this.#host;
    if (newest === 0 || host.offers.pending(thread) === undefined) {
      return undefined;
    }
    const said = await host.said(newest).catch(() => undefined);
    const own = said !== undefined && said.thread === host.thread();
    const taken = own;
    host.offers.resolvePending(thread, newest, taken);
    host.log("own.act", { kind: "remind", outcome: "none", reason: taken ? "pending_taken" : "pending_lapsed" });
    return undefined;
  }

  async #answered(seqs: readonly number[], reading: boolean): Promise<OwnActReceipt | undefined> {
    const host = this.#host;
    const thread = host.thread() ?? "";
    const newest = Math.max(0, ...seqs.filter((seq) => Number.isSafeInteger(seq)));
    // A question about a removal (which one, or all of them) is answered before any offer: asking it closed them.
    return (await this.#removalAnswered(thread, newest, reading)) ?? (await this.#offerAnswered(thread, newest));
  }

  async #offerAnswered(thread: string, newest: number): Promise<OwnActReceipt | undefined> {
    const host = this.#host;
    const open = newest === 0 ? undefined : host.offers.open(thread);
    if (open === undefined) {
      return await this.#pendingAnswered(thread, newest);
    }
    const said = await host.said(newest).catch(() => undefined);
    // Anything but the person's own record of this thread in a plain yes, a named yes or a yes with a change lets the offer lapse.
    const own = said !== undefined && said.thread === host.thread();
    // Whether the reply is a yes to the offer, and which of its alternatives, is the turn's model's to read: it takes the offer and writes what it decides.
    host.offers.resolve(thread, newest, own);
    return undefined;
  }

  async #checked(seqs: readonly number[], act: OwnAct): Promise<OwnActReceipt> {
    const first = seqs[0];
    const bodies = first === undefined ? undefined : await this.#theirBodies(seqs);
    if (first === undefined || bodies === undefined) {
      return refused(act.kind, "not_allowed", "Not done: this was not asked in a message of theirs.");
    }
    // Step 2: the act's words are in one of their bodies, and for a reminder, a to-do or a note that body asks for one; or it is the reminder code refused for want of a time, which this message names.
    const completed = askHolds(act, bodies) ? undefined : this.#completes(act, seqs, bodies);
    if (completed === undefined && !askHolds(act, bodies)) {
      // A reminder's removal or change, or a to-do's their words open with a removal or a change of a to-do (`holdsRemoval`, `holdsEdit`), that code cannot tie to one item is the turn's
      // model's to pick from the chat; anything else is code's own line, as before (a note's always).
      if (handsOver(act, bodies)) {
        return modelPicks(act.kind, act.what);
      }
      // The next message after a reminder ask code handed to the turn's model ("What time?", "When is her birthday?") answers the model: its reminder is the model's to set, never code's.
      return act.kind === "remind" && (await this.#answersHanded(seqs))
        ? modelReads()
        : refused(act.kind, "not_asked", "Not done: their own words did not ask for it.");
    }
    const receipt = await this.#once(untimed(act, bodies), first, bodies);
    // The record is code's one authority for this write: spent once the act ended in a write, so the turn's model has no second.
    if (completed !== undefined && receipt.outcome !== "refused") {
      this.#host.offers.spendPending(Math.max(...seqs), act.kind === "remind" ? act.text : "");
    }
    return receipt;
  }

  /** The reminder record the person's newest message completed, when this act is exactly its words and a message of theirs names the time. */
  #completes(act: OwnAct, seqs: readonly number[], bodies: readonly string[]): PendingKind | undefined {
    const pending = act.kind === "remind" ? this.#host.offers.pendingTakenBy(Math.max(...seqs)) : undefined;
    return pending !== undefined &&
      act.kind === "remind" &&
      pendingHolds(pending, act.text) &&
      asksFor("remind", { said: bodies, pending }) &&
      timeIsTheirs(act, bodies)
      ? pending
      : undefined;
  }

  /**
   * An act that was done already: the person's message is replayed (a turn that restarted before it committed). A note that offered a reminder makes the same offer again from the data kept with
   * it and answers with the receipt it had, so the replay's message says what the first would have; any other act is told as done already.
   */
  #replayed(record: Done, key: string, act: OwnAct): OwnActReceipt {
    const host = this.#host;
    const said = act.kind === "remove" || act.kind === "edit" ? record.kept?.[key] : undefined;
    if (said !== undefined) {
      return said;
    }
    const kept = act.kind === "note" ? record.offered?.[key] : undefined;
    const turn = host.turnId();
    if (kept === undefined || turn === undefined) {
      return { kind: act.kind, outcome: "already", line: "Already done for this message." };
    }
    host.offers.make(turn, {
      kind: "remind",
      text: kept.text,
      shown: offerLine([kept]) ?? "",
      done: "Reminder set for the time shown.",
      at: kept.at,
      zone: kept.zone,
    });
    return {
      kind: "note",
      outcome: "ran",
      text: kept.text,
      at: kept.at,
      zone: kept.zone,
      ...(kept.note === undefined ? {} : { note: kept.note }),
      ...(kept.near === undefined ? {} : { near: kept.near }),
      line: "Saved.",
    };
  }

  /** Steps 3 to 5: once, a few, and the write, kept once it has an end (a restart repeats the act, which the books' own twin check answers as `already`). */
  async #once(act: OwnAct, first: number, bodies: readonly string[]): Promise<OwnActReceipt> {
    const record = this.#records().find((each) => each.seq === first) ?? {
      seq: first,
      done: {},
      reminders: 0,
      todos: 0,
      notes: 0,
      marks: 0,
      pages: 0,
      watches: 0,
    };
    const key = actKey(act);
    if (record.done[key] !== undefined) {
      return this.#replayed(record, key, act);
    }
    if (spentOf(record, act.kind)) {
      return refused(act.kind, "limit_reached", "Not done: that is as many as one message sets.");
    }
    const receipt = await this.#carry(act, bodies, first);
    const offer = offeredNote(receipt);
    this.#keep({
      ...record,
      done: { ...record.done, [key]: receipt.outcome },
      ...(offer === undefined ? {} : { offered: { ...record.offered, [key]: offer } }),
      ...(act.kind === "note" && receipt.outcome !== "refused" && receipt.note !== undefined
        ? { noted: [...(record.noted ?? []), receipt.note], thread: this.#host.thread() ?? "" }
        : {}),
      ...((act.kind === "remove" && receipt.removal !== undefined) || (act.kind === "edit" && receipt.edited !== undefined)
        ? { kept: { ...record.kept, [key]: receipt } }
        : {}),
      ...counted(record, act.kind, receipt),
    });
    return receipt;
  }

  /** Step 1 and the first of step 2: in lab with a turn to answer, the bodies of `seqs`, each the person's own record of this thread; none when any is not. */
  async #theirBodies(seqs: readonly number[]): Promise<string[] | undefined> {
    const host = this.#host;
    if (!host.turning() || seqs.length > 20 || !seqs.every((seq) => Number.isSafeInteger(seq) && seq > 0)) {
      return undefined;
    }
    const bodies: string[] = [];
    for (const seq of seqs) {
      const said = await host.said(seq).catch(() => undefined);
      if (said === undefined || said.thread !== host.thread()) {
        return undefined;
      }
      bodies.push(said.body);
    }
    return bodies;
  }

  /** Step 5: the same desks the button and the books use. */
  async #carry(act: OwnAct, bodies: readonly string[], seq: number): Promise<OwnActReceipt> {
    try {
      switch (act.kind) {
        case "run":
          return this.#carryRun(act);
        case "note":
          return await this.#carryNote(act, bodies);
        case "ordinary":
          return await this.#carryAsked("ordinary", this.#host.ordinary);
        case "doc":
          return await this.#carryPage(act.title);
        case "watch":
          return await this.#carryWatch(act);
        case "remove":
          return await this.#carryRemove(act, bodies, seq);
        case "edit":
          return await this.#carryEdit(act, bodies, seq);
        default:
          return await this.#carryCommand(act);
      }
    } catch {
      return refused(act.kind, "unavailable", "Not done: it could not be done just now.");
    }
  }

  /**
   * A removal: code's removal of a reminder, a list item or a note. The items are the person's own, listed by the desk with their ids; a name is found among them, never trusted
   * from the call. Exactly one named match is removed; several are the list with a question. A reminder the words name none of is the turn's model's, which picks by id (`modelPicks`); a list item that
   * names none is the list, and "all" or the plural noun asks to confirm. Nothing is removed for a question until their next message answers (`#removalAnswered`).
   */
  async #carryRemove(act: Extract<OwnAct, { kind: "remove" }>, bodies: readonly string[], seq: number): Promise<OwnActReceipt> {
    const host = this.#host;
    if (host.removables === undefined || host.remove === undefined) {
      return refused("remove", "unavailable", "Not removed: it could not be done just now.");
    }
    // A private note is the person's own: code finds it by its words, read here and never shown, and a which-one list names it by its number and its day alone.
    const plain: RemoveAct = { ...act, what: act.what };
    const rows = await host.removables(act.what);
    if (rows === undefined) {
      return refused("remove", "unavailable", "Not removed: it could not be done just now.");
    }
    if (rows.length === 0) {
      const beside = (await host.beside?.(act.what).catch((): undefined => undefined)) ?? 0;
      return this.#removalReceipt({ what: act.what, state: "none", rows: [], ...(beside > 0 ? { beside } : {}) }, "refused");
    }
    if (act.what === "note") {
      return await this.#carryRemoveNote(plain, bodies, rows, seq);
    }
    const byTime = act.what === "remind" ? await this.#carryRemoveTimed(plain, rows, seq) : undefined;
    if (byTime !== undefined) {
      return byTime;
    }
    return await this.#carryRemoveNamed(plain, bodies, rows, seq);
  }

  /** A removal that names its item by words, or names none: the one match is removed, and any other is the list that asks which (or all). */
  async #carryRemoveNamed(act: RemoveAct, bodies: readonly string[], rows: readonly Removable[], seq: number): Promise<OwnActReceipt> {
    const named = namedWords(act.words);
    const matches = named ? rows.filter((row) => holdsEachOther(row.text, act.words)) : [];
    const [only] = matches;
    if (matches.length === 1 && only !== undefined) {
      return await this.#removeOne(act.what, only);
    }
    if (act.what === "remind" && matches.length === 0) {
      return modelPicks("remove");
    }
    const all = !named && bodies.some((body) => removalMeansAll(act.what, body));
    const listed = all || matches.length === 0 ? rows : matches;
    const state = all ? "all" : "which";
    const receipt = this.#removalReceipt(
      { what: act.what, state, rows: listed.map(rowOf), ...(named && matches.length === 0 ? { matched: false } : {}) },
      "refused",
    );
    this.#ask({ what: act.what, state, rows: listed }, seq);
    return receipt;
  }

  /**
   * A reminder named by its time alone ("Cancel my 3pm"): matched by its time of day across all the reminders he has, on whatever day (narrowed to the day the plan gave,
   * when it gave one). One match is removed, several are the list that asks which (each by its day and time), and none is code's line, `Not changed: no reminder at 3 pm.` Undefined when the words
   * name more than a time, so the removal is read as any other.
   */
  async #carryRemoveTimed(act: RemoveAct, rows: readonly Removable[], seq: number): Promise<OwnActReceipt | undefined> {
    const timed = namedByTime(act);
    if (timed === undefined) {
      return undefined;
    }
    const at = rows.filter((row) => this.#firesAt(row, timed));
    const [one] = at;
    if (at.length === 0) {
      return this.#removalReceipt({ what: act.what, state: "none", rows: [], at: timesLabel(timed.times) }, "refused");
    }
    if (at.length === 1 && one !== undefined) {
      return await this.#removeOne(act.what, one);
    }
    const receipt = this.#removalReceipt({ what: act.what, state: "which", rows: at.map(rowOf) }, "refused");
    this.#ask({ what: act.what, state: "which", rows: at }, seq);
    return receipt;
  }

  /** A bare "forget that" of a note: whether the words are one, and the removal of the one note the previous message saved when there is exactly one. */
  async #forgetThat(
    act: RemoveAct,
    bodies: readonly string[],
    number: number | undefined,
    rows: readonly Removable[],
    seq: number,
  ): Promise<{ readonly bare: boolean; readonly receipt?: OwnActReceipt }> {
    if (number !== undefined || act.words !== "" || !bodies.some(isBareForget)) {
      return { bare: false };
    }
    const [last, ...more] = await this.#previousNote(rows, seq);
    return last !== undefined && more.length === 0 ? { bare: true, receipt: await this.#removeOne("note", last) } : { bare: true };
  }

  /**
   * A note's removal: named by its number ("Delete note #19"), by words that one note holds, or by a subject named with "everything"
   * (`#namedRemoval`); anything else is the list of notes by number and the question of which. Never a bare "all": notes are the person's own and a word
   * cannot clear them. The newest few are listed.
   */
  async #carryRemoveNote(act: RemoveAct, bodies: readonly string[], rows: readonly Removable[], seq: number): Promise<OwnActReceipt> {
    const number = noteNumberOf([act.words, ...bodies]);
    const byNumber = number === undefined ? [] : rows.filter((row) => row.note === number);
    // "forget that" names nothing: it is the one note the person's previous message saved, and no other; with no such note the notes are listed and asked about.
    const forgot = await this.#forgetThat(act, bodies, number, rows, seq);
    if (forgot.receipt !== undefined) {
      return forgot.receipt;
    }
    const bare = forgot.bare;
    // Intake's words may name nothing ("forget my dog" sent with none): the person's own message, without the removal verb, is then what they named.
    const said = namedWords(act.words) ? act.words : (bodies.map(removalClause).find(namedWords) ?? act.words);
    const words = namedWords(said) ? said : (personMeant([act.words, ...bodies.map(removalClause)], bodies, rows) ?? said);
    const named = namedWords(words);
    const byName = named && number === undefined;
    const matches = byName ? rows.filter((row) => holdsEachOther(row.text, words)) : byNumber;
    const removed = await this.#namedRemoval(matches, byName, bodies);
    if (removed !== undefined) {
      return removed;
    }
    // Words that name nothing ("the old note", "that note") with exactly one note kept name that one: no other note could be meant. Any word that names something no note holds is not this.
    // Starter notes are not candidates for such words: exactly one note of the person's own is the one meant.
    const own = rows.filter((row) => row.starter !== true);
    const [sole] = own;
    if (number === undefined && !named && !bare && own.length === 1 && sole !== undefined) {
      return await this.#removeOne("note", sole);
    }
    const listed = (await this.#nearWhenNone(notesListed(own, matches, number, words), own, byName, words)).slice(0, MOST_LISTED_NOTES);
    const receipt = this.#removalReceipt(
      { what: "note", state: "which", rows: listed.map(rowOf), ...((number !== undefined || named) && matches.length === 0 ? { matched: false } : {}) },
      "refused",
    );
    // Nothing close to offer is a plain "none match": there is no question to answer.
    if (listed.length > 0) {
      this.#ask({ what: "note", state: "which", rows: listed }, seq);
    }
    return receipt;
  }

  /**
   * What a removal by words offers when no note holds a word like them: the notes nearest in meaning ("forget the salary bit" and a note "earns £74k"),
   * at most a few, as the list that asks which. Never removed on meaning alone: the person picks. `listed` as it is when it holds any, or when the words
   * name nothing.
   */
  async #nearWhenNone(listed: readonly Removable[], own: readonly Removable[], byWords: boolean, words: string): Promise<readonly Removable[]> {
    if (listed.length > 0 || !byWords || this.#host.nearNotes === undefined) {
      return listed;
    }
    const near = await this.#host.nearNotes(words).catch((): readonly number[] => []);
    return near.flatMap((id) => own.filter((row) => row.note === id)).slice(0, MOST_OFFERED_NOTES);
  }

  /**
   * The notes a removal names, taken off with no question: the one note its number or words hold, or each note a subject named with "everything", "all" or
   * the plural holds ("forget everything you know about Marco"), up to `MOST_REMOVALS`; more is the list that asks, where "all" asks to confirm. Nothing
   * named is never the second: a word does not clear the person's notes. Undefined when it is a question.
   */
  async #namedRemoval(matches: readonly Removable[], byWords: boolean, bodies: readonly string[]): Promise<OwnActReceipt | undefined> {
    const [only] = matches;
    if (matches.length === 1 && only !== undefined) {
      return await this.#removeOne("note", only);
    }
    if (byWords && matches.length > 1 && matches.length <= MOST_REMOVALS && bodies.some(removalNamesEvery)) {
      return await this.#removeRows("note", matches);
    }
    return undefined;
  }

  /**
   * A change: the only place a reminder, a to-do or a note that exists is changed by anything but the person's own tap. The item is found among the person's own as a removal finds it (a
   * note by its number or by words one note holds, a reminder by its time alone or by words, an item by words); exactly one match is changed, and several or none is the list that asks which, with nothing
   * changed. A note's new words are theirs, or its old words with the clock time they name put in place of the old one; a reminder moves to the day and time they name on their own clock, never into the past.
   */
  async #carryEdit(act: Extract<OwnAct, { kind: "edit" }>, bodies: readonly string[], seq: number): Promise<OwnActReceipt> {
    const host = this.#host;
    const unavailable = refused("edit", "unavailable", "Not changed: it could not be done just now.");
    if (host.removables === undefined || host.edit === undefined) {
      return unavailable;
    }
    const rows = await host.removables(act.what);
    if (rows === undefined) {
      return unavailable;
    }
    if (rows.length === 0) {
      return this.#editReceipt({ what: act.what, state: "none", rows: [] }, "refused");
    }
    const matches = await this.#editMatches(act, bodies, rows, seq);
    const [only] = matches;
    const phrase = bodies.map(clockPhraseOf).find((each) => each !== undefined);
    if (act.what === "remind" && matches.length === 0) {
      return modelPicks("edit");
    }
    if (matches.length !== 1 || only === undefined) {
      return this.#editWhich(act, bodies, rows, matches, phrase, seq);
    }
    return await this.#editOne(act, phrase, only);
  }

  /** The one item a change names, changed: its new words or time are made from the person's own words and the item as it is now, never from a model's. */
  async #editOne(act: Extract<OwnAct, { kind: "edit" }>, phrase: string | undefined, only: Removable): Promise<OwnActReceipt> {
    const host = this.#host;
    const change = this.#editChange(act, phrase, only);
    if (change === undefined || only.repeats === true) {
      return refused("edit", "invalid_flag_value", "Not changed: that change is not one code can make.");
    }
    if (change.at !== undefined && change.at <= host.now()) {
      return refused("edit", "time_passed", "Not changed: that time has passed.");
    }
    const ended = (await host.edit?.(act.what, only.id, change)) ?? "refused";
    if (ended === "refused") {
      return refused("edit", "unavailable", "Not changed: it could not be done just now.");
    }
    return this.#editReceipt(
      { what: act.what, state: "done", rows: ended === "edited" ? [editedRow(act.what, only, change)] : [] },
      ended === "edited" ? "ran" : "already",
    );
  }

  /**
   * Several or none matched what the change named: the list that asks which, nothing changed, and the change kept with the question. The answer is read as a removal's which-one
   * list is (`removalAnswered`: a number, or words the listed rows answer to) and then code makes the change it kept, so no model ever finishes it.
   */
  #editWhich(
    act: Extract<OwnAct, { kind: "edit" }>,
    bodies: readonly string[],
    rows: readonly Removable[],
    matches: readonly Removable[],
    phrase: string | undefined,
    seq: number,
  ): OwnActReceipt {
    const named = namedWords(act.words) || (act.what === "note" ? noteNumberOf([act.words, ...bodies]) !== undefined : namedByTime(act) !== undefined);
    const listed = (matches.length === 0 ? rows : matches).slice(0, MOST_LISTED_NOTES);
    const receipt = this.#editReceipt(
      { what: act.what, state: "which", rows: listed.map(rowOf), ...(named && matches.length === 0 ? { matched: false } : {}) },
      "refused",
    );
    this.#ask({ what: act.what, state: "which", rows: listed, edit: { words: act.words, to: act.to, ...(phrase === undefined ? {} : { phrase }) } }, seq);
    return receipt;
  }

  /** The items a change names: a note by its number or by words one note holds, a reminder by its time alone or its words, an item by words. */
  async #editMatches(
    act: Extract<OwnAct, { kind: "edit" }>,
    bodies: readonly string[],
    rows: readonly Removable[],
    seq: number,
  ): Promise<readonly Removable[]> {
    const byWords = namedWords(act.words) ? rows.filter((row) => holdsEachOther(row.text, act.words)) : [];
    if (act.what === "note") {
      const number = noteNumberOf([act.words, ...bodies]);
      if (number !== undefined) {
        return rows.filter((row) => row.note === number);
      }
      return act.to.fix === true ? this.#mendable(act, rows, seq) : byWords;
    }
    const timed = act.what === "remind" ? namedByTime(act) : undefined;
    if (timed !== undefined) {
      return rows.filter((row) => this.#firesAt(row, timed));
    }
    return byWords;
  }

  /**
   * The notes a correction means: those that hold the old words it names; with none named, only the one note the person's immediately previous message of this thread saved (read from the acts' own
   * record, never a model's). Nothing else is guessed: no such note is the which-one list. One is changed; none or several is the list, as for any change.
   */
  async #mendable(act: Extract<OwnAct, { kind: "edit" }>, rows: readonly Removable[], seq: number): Promise<readonly Removable[]> {
    const old = wordsOf(act.to.about ?? act.words);
    if (old.length > 0) {
      // A changed value's "my locker" names its thing by "locker": the note says it in its own words ("Mira's gym locker is A4"), so every word that names it, in any order, is the match.
      const naming = act.to.about === undefined ? undefined : old.filter((word) => !OWNERS.test(word));
      if (naming !== undefined && naming.length > 0) {
        return rows.filter((row) => naming.every((word) => wordsOf(row.text).includes(word)));
      }
      return rows.filter((row) => runsIn(old, wordsOf(row.text)));
    }
    return await this.#previousNote(rows, seq);
  }

  /** The one note the person's immediately previous message of this thread saved (by the acts' own record, else by the note's own message seq); none when it saved none or more than one. */
  async #previousNote(rows: readonly Removable[], seq: number): Promise<readonly Removable[]> {
    const fresh = await this.#savedBefore(seq);
    if (fresh !== undefined) {
      return rows.filter((row) => row.note === fresh);
    }
    // A note the model kept from that message is no act's record: the note's own message seq says it, and only when it is the one note that message kept.
    const previous = await this.#host.previousSaid(seq).catch((): undefined => undefined);
    const kept = previous === undefined ? [] : rows.filter((row) => row.said === previous && row.starter !== true);
    return kept.length === 1 ? kept : [];
  }

  /** The number of the one note the person's message right before `seq` saved in this thread, from the acts' own record; none when it saved none or more than one. */
  async #savedBefore(seq: number): Promise<number | undefined> {
    const previous = await this.#host.previousSaid(seq).catch((): undefined => undefined);
    const record = previous === undefined ? undefined : this.#records().find((each) => each.seq === previous);
    return record?.thread === (this.#host.thread() ?? "") && record.noted?.length === 1 ? record.noted[0] : undefined;
  }

  /** What the change sets of the one item, or none when it names nothing code can set (a note with no new words and no time to put in, a reminder with no day or time). */
  #editChange(act: Extract<OwnAct, { kind: "edit" }>, phrase: string | undefined, row: Removable): EditChange | undefined {
    const { to } = act;
    if (act.what === "remind") {
      if (row.at === undefined || (to.date === undefined && to.time === undefined)) {
        return undefined;
      }
      const was = this.#host.clock(row.at);
      const moved = this.#host.instant(to.date ?? was.date, to.time ?? was.time);
      return { at: moved.at, zone: moved.zone };
    }
    if (to.text !== undefined) {
      return this.#newWords(act.words, to, row);
    }
    if (act.what !== "note" || phrase === undefined) {
      return undefined;
    }
    const swapped = row.text.replace(CLOCK_PHRASE, phrase);
    return { text: swapped === row.text && clockPhraseOf(row.text) === undefined ? `${row.text} at ${phrase}` : swapped };
  }

  /** A note's or list item's new words: a correction's value put in place of the old one in the item (`mended`), else the words they wrote. */
  #newWords(words: string, to: EditTo, row: Removable): EditChange | undefined {
    if (to.fix !== true) {
      return { text: oneLine(to.text ?? "") };
    }
    // A changed value ("my locker is now B12") is put where the note's own value stands, which is no stretch the new value looks like ("A4" is not like "B12").
    // A value that cannot be put where the old one stands is no wording fix: the note is left and the statement goes beside it (`#edit`), never spliced by likeness.
    const text = to.about === undefined ? mended(row.text, words, to.text ?? "") : valueSwapped(row.text, to.text ?? "");
    return text === undefined ? undefined : { text };
  }

  /** The receipt of a change: its words are code's, made from `edited` alone. */
  #editReceipt(edited: Edited, outcome: OwnActReceipt["outcome"]): OwnActReceipt {
    return { kind: "edit", outcome, ...(outcome === "refused" ? { code: edited.state } : {}), edited, line: editedText(edited) };
  }

  /** Whether a reminder fires at a time `timed` names, on its day when it names one. */
  #firesAt(row: Removable, timed: NamedTime): boolean {
    const when = row.at === undefined ? undefined : this.#host.clock(row.at);
    return when !== undefined && timed.times.includes(when.time) && (timed.date === undefined || when.date === timed.date);
  }

  /** The one named item, taken off. */
  async #removeOne(what: RemovalKind, row: Removable): Promise<OwnActReceipt> {
    const ended = await this.#host.remove?.(what, row.id);
    if (ended === undefined || ended === "refused") {
      return refused("remove", "unavailable", "Not removed: it could not be done just now.");
    }
    return this.#removalReceipt({ what, state: "removed", rows: ended === "removed" ? [rowOf(row)] : [] }, ended === "removed" ? "ran" : "already");
  }

  /** The receipt of a removal: its words are code's, made from `removal` alone. */
  #removalReceipt(removal: Removal, outcome: OwnActReceipt["outcome"]): OwnActReceipt {
    return { kind: "remove", outcome, ...(outcome === "refused" ? { code: removal.state } : {}), removal, line: removalText(removal) };
  }

  /** Keeps the open question of a removal for the thread, asked by the person's message `seq`: it closes any offer or time still open, as any other message does. */
  #ask(
    question: {
      readonly what: RemovalKind;
      readonly state: "which" | "all";
      readonly rows: readonly Removable[];
      readonly edit?: PendingEdit;
      readonly missed?: number;
    },
    seq: number,
    receipt?: OwnActReceipt,
  ): void {
    const host = this.#host;
    const thread = host.thread() ?? "";
    if (host.offers.open(thread) !== undefined) {
      host.offers.resolve(thread, seq, false);
    }
    if (host.offers.pending(thread) !== undefined) {
      host.offers.resolvePending(thread, seq, false);
    }
    host.kv.put(REMOVAL_KEY, {
      thread,
      seq,
      at: host.now(),
      what: question.what,
      state: question.state,
      // A private note's words are never kept with the question: its number is all an answer needs, and the change is made from the note as it is then.
      rows: question.rows.map((row) => (row.private === true ? { ...row, text: "" } : row)),
      ...(question.edit === undefined ? {} : { edit: question.edit }),
      ...(question.missed === undefined ? {} : { missed: question.missed }),
      ...(receipt === undefined ? {} : { shown: receipt }),
    });
  }

  /** The thread's open removal question, or none: a stored value is never trusted. */
  #asked(thread: string): OpenRemoval | undefined {
    const held: unknown = this.#host.kv.get(REMOVAL_KEY);
    const record = typeof held === "object" && held !== null ? (held as Partial<OpenRemoval>) : undefined;
    if (
      record === undefined ||
      record.thread !== thread ||
      typeof record.seq !== "number" ||
      typeof record.at !== "number" ||
      this.#host.now() - record.at > REMOVAL_LIFE_MS ||
      (record.what !== "remind" && record.what !== "todo" && record.what !== "note") ||
      (record.state !== "which" && record.state !== "all") ||
      !Array.isArray(record.rows)
    ) {
      return undefined;
    }
    const rows = keptRows(record.rows);
    const edit = pendingEditOf(record.edit);
    return {
      thread,
      seq: record.seq,
      at: record.at,
      what: record.what,
      state: record.state,
      rows,
      ...(edit === undefined ? {} : { edit }),
      ...(typeof record.missed === "number" ? { missed: record.missed } : {}),
      ...(record.shown === undefined ? {} : { shown: record.shown }),
      ...(record.took === undefined ? {} : { took: record.took }),
    };
  }

  /**
   * The person's newest message answers the thread's open removal question. On their own record: a number takes that one off, "all" asks to confirm taking every one listed, a plain yes
   * to "all?" takes every one listed off, a plain no closes it; any other message closes it and is the turn's own. An answer already taken (a replay after a restart) says what it said. Undefined when no
   * question was open or this message does not answer it.
   */
  async #removalAnswered(thread: string, newest: number, reading: boolean): Promise<OwnActReceipt | undefined> {
    const host = this.#host;
    const open = newest === 0 ? undefined : this.#asked(thread);
    if (open === undefined || newest < open.seq) {
      return undefined;
    }
    // The message that asked the question is answered by its own act (a replay says it again from the act's record); a question an answer made says what it said.
    if (newest === open.seq) {
      return open.shown;
    }
    if (open.took !== undefined) {
      if (open.took.seq === newest) {
        return open.took.receipt;
      }
      host.kv.put(REMOVAL_KEY, undefined);
      return undefined;
    }
    // A message that only asks code to read state ("What reminders do I have?") neither answers nor lapses a which-one question: the next answer still resolves it.
    if (reading && (open.state === "which" || open.state === "all")) {
      host.log("own.act", { kind: open.edit === undefined ? "remove" : "edit", outcome: "none", reason: "removal_kept" });
      return undefined;
    }
    return await this.#removalAnswer(open, newest);
  }

  /**
   * The item an answer picked from a which-one list of a change gets the change that list kept. The item is read again from the desk, so a note's new words are made from
   * its words as they are now; one that is gone says so and changes nothing.
   */
  async #editPicked(what: RemovalKind, edit: PendingEdit, picked: Removable): Promise<OwnActReceipt> {
    const rows = await this.#host.removables?.(what).catch((): undefined => undefined);
    if (rows === undefined) {
      return refused("edit", "unavailable", "Not changed: it could not be done just now.");
    }
    const row = rows.find((each) => each.id === picked.id);
    if (row === undefined) {
      return this.#editReceipt({ what, state: "done", rows: [] }, "already");
    }
    return await this.#editOne({ kind: "edit", index: 0, what, words: edit.words, to: edit.to }, edit.phrase, row);
  }

  /** The rows an answer chose, each taken off through the desk; what was gone is the receipt, the others already were. */
  async #removeRows(what: RemovalKind, rows: readonly Removable[]): Promise<OwnActReceipt> {
    const gone: Removable[] = [];
    for (const row of rows) {
      if ((await this.#host.remove?.(what, row.id).catch((): "refused" => "refused")) === "removed") {
        gone.push(row);
      }
    }
    return this.#removalReceipt({ what, state: "removed", rows: gone.map(rowOf) }, gone.length > 0 ? "ran" : "already");
  }

  /** Several rows or none held the words that answered a which-one list: nothing is removed, and the question stays open with code's list again (the several that match, or all when none does). */
  #removalAskedAgain(open: OpenRemoval, matches: readonly Removable[], newest: number): OwnActReceipt {
    const listed = matches.length === 0 ? open.rows : matches;
    const shown = { what: open.what, state: "which", rows: listed.map(rowOf), ...(matches.length === 0 ? { matched: false } : {}) } as const;
    const receipt = open.edit === undefined ? this.#removalReceipt(shown, "refused") : this.#editReceipt(shown, "refused");
    this.#ask(
      { what: open.what, state: "which", rows: listed, ...(open.edit === undefined ? {} : { edit: open.edit }), missed: (open.missed ?? 0) + 1 },
      newest,
      receipt,
    );
    this.#host.log("own.act", { kind: open.edit === undefined ? "remove" : "edit", outcome: "refused", code: "which", reason: "removal_answered" });
    return receipt;
  }

  /** What the person's message `newest` says to the open removal question `open`. */
  async #removalAnswer(open: OpenRemoval, newest: number): Promise<OwnActReceipt | undefined> {
    const host = this.#host;
    const said = await host.said(newest).catch(() => undefined);
    const body = said !== undefined && said.thread === host.thread() ? said.body : undefined;
    if (open.edit !== undefined) {
      return await this.#changeAnswer(open, open.edit, newest, body);
    }
    const chosen = body === undefined ? [] : removalChosen(open, body);
    // Not a number of the list (a number past its end is read as a date, "the 16th"): the person may have said which in words, which code reads against the listed rows alone.
    const heard =
      chosen.length === 0 && body !== undefined && open.state === "which"
        ? removalSaid(open.rows, body, (at) => host.clock(at), host.now(), host.personName?.())
        : undefined;
    const rows = heard?.state === "one" ? heard.rows : chosen;
    const missed = this.#missed(open, newest, body, chosen, heard);
    if (missed !== undefined) {
      return missed;
    }
    if (rows.length === 0 || host.remove === undefined) {
      host.kv.put(REMOVAL_KEY, undefined);
      host.log("own.act", { kind: "remove", outcome: "none", reason: "removal_lapsed" });
      return undefined;
    }
    return this.#took(open, newest, await this.#removeRows(open.what, rows));
  }

  /**
   * An answer that picked no row: asked again once, then closed with nothing removed. A short answer with no act of its own is the which-one's, never the turn model's (a longer message,
   * a question or one with an act lapses to the turn). Undefined when the answer picked a row or is not the which-one's.
   */
  #missed(
    open: OpenRemoval,
    newest: number,
    body: string | undefined,
    chosen: readonly Removable[],
    heard: ReturnType<typeof removalSaid> | undefined,
  ): OwnActReceipt | undefined {
    const host = this.#host;
    const again = host.remove === undefined ? undefined : this.#askAgainWith(open, body, chosen, heard);
    if (again === undefined) {
      return undefined;
    }
    if ((open.missed ?? 0) >= 1) {
      return this.#took(open, newest, this.#removalReceipt({ what: open.what, state: "declined", rows: [], left: true }, "refused"));
    }
    return this.#removalAskedAgain(open, again, newest);
  }

  /**
   * The rows a which-one question is asked again with, or none when it is not asked again: the several rows the answer in words matched, or, for a bare number that is none of the listed ones,
   * no matches, so the same list comes back. Such an answer never lapses the question.
   */
  #askAgainWith(
    open: OpenRemoval,
    body: string | undefined,
    chosen: readonly Removable[],
    heard: ReturnType<typeof removalSaid> | undefined,
  ): readonly Removable[] | undefined {
    if (heard?.state === "open") {
      return heard.rows;
    }
    return open.state === "which" && body !== undefined && chosen.length === 0 && heard?.state !== "one" && numberChosen(body) !== undefined ? [] : undefined;
  }

  /** The answer taken: kept with the question, so a replay says the same, and logged. */
  #took(open: OpenRemoval, newest: number, receipt: OwnActReceipt): OwnActReceipt {
    this.#host.kv.put(REMOVAL_KEY, { ...open, took: { seq: newest, receipt } });
    this.#host.log("own.act", { kind: receipt.kind, outcome: receipt.outcome, code: receipt.code, reason: "removal_answered" });
    return receipt;
  }

  /**
   * What the person's message says to a which-one list of a change, read as a removal's is (a number, or words the listed rows alone answer to, no negation and no act of its own),
   * and then made by code from the change the list kept. "all" and a change of their own are no answer, and the question lapses.
   */
  async #changeAnswer(open: OpenRemoval, kept: PendingEdit, newest: number, body: string | undefined): Promise<OwnActReceipt | undefined> {
    const host = this.#host;
    const asked = body !== undefined && !holdsEdit(open.what, body);
    const chosen = asked ? removalChosen(open, body) : [];
    const heard = asked && chosen.length === 0 ? removalSaid(open.rows, body, (at) => host.clock(at), host.now(), host.personName?.()) : undefined;
    const again = host.edit === undefined ? undefined : this.#askAgainWith(open, body, chosen, heard);
    if (again !== undefined) {
      return this.#removalAskedAgain(open, again, newest);
    }
    const rows = heard?.state === "one" ? heard.rows : chosen;
    const [picked] = rows;
    if (rows.length !== 1 || picked === undefined || host.edit === undefined) {
      host.kv.put(REMOVAL_KEY, undefined);
      host.log("own.act", { kind: "edit", outcome: "none", reason: "removal_lapsed" });
      return undefined;
    }
    return this.#took(open, newest, await this.#editPicked(open.what, kept, picked));
  }

  /** A routine started as the Run now button starts it. */
  #carryRun(act: Extract<OwnAct, { kind: "run" }>): OwnActReceipt {
    const answer = this.#host.run(act.routine);
    if (answer === "started") {
      return { kind: "run", outcome: "ran", title: act.title, line: `Started: ${act.title} is running now.` };
    }
    return answer === "running"
      ? { kind: "run", outcome: "already", title: act.title, line: `Already running: ${act.title}.` }
      : { ...refused("run", answer, `Not started: ${act.title} did not start (${answer}).`), title: act.title };
  }

  /** A watch: its card opened by the host's routine desk from the draft's fields alone, never from a line parsed from words. With no days or time from the plan, daily at 09:00. */
  async #carryWatch(act: Extract<OwnAct, { kind: "watch" }>): Promise<OwnActReceipt> {
    const host = this.#host;
    const tz = host.zone?.();
    if (host.routine === undefined || tz === undefined) {
      return refused("watch", "unavailable", "No watch is set: it could not be done just now.");
    }
    if (act.time !== undefined && !TIME.test(act.time)) {
      return refused("watch", "invalid_flag_value", "No watch is set: that time of day can't be read.");
    }
    const days = scheduleDaysOf(act.days) ?? ["daily"];
    const answer = await host.routine({ title: oneLine(act.title), text: oneLine(act.text), at: act.time ?? DEFAULT_REMINDER_TIME, days, tz });
    const first = answer.text.split("\n")[0] ?? "";
    if (answer.error !== undefined) {
      return refused("watch", answer.error, `Not done: ${first}`);
    }
    return { kind: "watch", outcome: answer.already === true ? "already" : "ran", title: oneLine(act.title), line: first };
  }

  /** The page act, through the host's own page write; none where the host does no pages. */
  async #carryPage(title: string): Promise<OwnActReceipt> {
    const page = this.#host.page;
    if (page === undefined) {
      return refused("doc", "unavailable", "No page yet: it could not be written just now.");
    }
    return await this.#carryAsked("doc", () => page(title));
  }

  /** A reminder or a to-do, through the turn's own command line. */
  async #carryCommand(act: Extract<OwnAct, { kind: "remind" | "todo" }>): Promise<OwnActReceipt> {
    // A reminder whose words name no day and no time is not set at a time code made up, and the command is not run (it needs an `--at` it was given none of): the turn's model works the
    // time out from the chat or their notes ("a week before my mom's birthday"), or asks.
    if (act.kind === "remind" && act.date === undefined && act.time === undefined && act.in === undefined) {
      return modelReads();
    }
    const line = act.kind === "remind" ? this.#remindLine(act) : `sylo todo add --title ${quote(oneLine(act.text))}`;
    if (line === undefined) {
      // A time read but not ahead (a date alone with no 9 am, noon or 6 pm left, or a named time already gone) is told as what it is, with a pending record: "Sure, 9 am" then sets it.
      const passed =
        act.kind === "remind" && act.in === undefined && (act.date === undefined || DATE.test(act.date)) && (act.time === undefined || TIME.test(act.time));
      return refused(act.kind, passed ? "time_passed" : "invalid_flag_value", "Not set: that time is not ahead.");
    }
    const answer = await this.#host.command(line);
    const first = answer.text.split("\n")[0] ?? "";
    if (answer.error !== undefined) {
      return refused(act.kind, answer.error, `Not done: ${first}`);
    }
    // The books' own answer, never the command's words: its first line carries the person's own text, which may say "already".
    return { kind: act.kind, outcome: answer.already === true ? "already" : "ran", ...(answer.data ?? {}), line: first };
  }

  /**
   * A note act, kept through the turn's notes desk: its own first line (`Saved note #12.`, or the already path's) is the receipt. A note saved with a time its words name makes the turn's one offer
   * (`#offered`): a reminder for it, as a record, set only by the person's own yes.
   */
  async #carryNote(act: Extract<OwnAct, { kind: "note" }>, bodies: readonly string[]): Promise<OwnActReceipt> {
    if (this.#host.note === undefined) {
      return refused("note", "unavailable", "Not saved: it could not be saved just now.");
    }
    const message = bodies.join("\n");
    try {
      // Only the model's fact line is written, through the one writer (`keepFact`) at the notes desk; with none, nothing is saved, and the person's own words are never written in its place.
      if (act.fact === undefined) {
        return refused("note", "not_kept", "Not saved: nothing to keep.");
      }
      const kept = await this.#host.note(act.fact, act.unasked === true, act.private === true, message);
      const first = kept.text.split("\n")[0] ?? "";
      if (kept.error !== undefined) {
        return refused("note", kept.error, `Not saved: ${first}`);
      }
      // The writer's refusal is an answer, not an error: nothing was saved, and the line says why (a card number names the Wallet).
      // A standing instruction or a permission over a payment is the instruction desk's: code's own line for it leads the reply, so the note act says nothing of it.
      if (/^Not kept: (?:that is a standing instruction|it would let a payment or a card go)/u.test(first)) {
        return refused("note", "standing", first);
      }
      if (/^Not kept:/u.test(first)) {
        return refused("note", "not_kept", first);
      }
      const receipt: OwnActReceipt = {
        kind: "note",
        outcome: kept.already === true ? "already" : "ran",
        ...noteNumbers(kept.text),
        ...(act.private === true && kept.already !== true ? { private: true as const } : {}),
        // A repeat the writer reinforced answers "Already kept: <its words>": the receipt carries the fixed line alone, never a word of a note.
        line: kept.already === true && first.startsWith("Already kept: ") ? "Already kept." : first,
      };
      return receipt.outcome === "ran" ? this.#offered(act, receipt) : receipt;
    } catch {
      return refused("note", "unavailable", "Not saved: it could not be saved just now.");
    }
  }

  /**
   * The offer a saved note makes when its words name a time that is ahead: one alternative `{ remind, the note's words, the instant }` of the turn's set, from the checked fields alone.
   * The receipt carries the same fields (`text`, `at`, `zone`), so the line code shows and the record the person's yes sets are made of one thing. A note with no such time makes none.
   */
  #offered(act: Extract<OwnAct, { kind: "note" }>, receipt: OwnActReceipt): OwnActReceipt {
    const host = this.#host;
    const turn = host.turnId();
    if (act.time === undefined || turn === undefined) {
      return receipt;
    }
    // The instant the intake picked, as it picked it (its date and time of day, checked ahead there): none is chosen here, so no default, no next day, no other time can stand in for it.
    const wall = host.clock(host.now());
    const date = act.date ?? wall.date;
    const time = act.time;
    if (!DATE.test(date) || !TIME.test(time) || `${date}T${time}` <= `${wall.date}T${wall.time}`) {
      return receipt;
    }
    // A private note's words are never shown in chat, so its reminder is named by its number: the offer, its record and its receipt are all made of this one text.
    const text = act.private === true ? `your private note${receipt.note === undefined ? "" : ` #${receipt.note}`}` : oneLine(act.text);
    const { at, zone } = host.instant(date, time);
    host.offers.make(turn, { kind: "remind", text, shown: offerLine([{ text, at, zone }]) ?? "", done: "Reminder set for the time shown.", at, zone });
    return { ...receipt, text, at, zone };
  }

  /** An act whose write the host makes with the person's own authority (`asked`): its first line is the receipt, its error the refusal's code. */
  async #carryAsked(kind: "ordinary" | "doc", write: (() => Promise<OwnAnswer>) | undefined): Promise<OwnActReceipt> {
    if (write === undefined) {
      return refused(kind, "unavailable", kind === "doc" ? "No page yet: it could not be written just now." : "Not changed: it could not be changed just now.");
    }
    try {
      const kept = await write();
      const first = kept.text.split("\n")[0] ?? "";
      if (kept.error !== undefined) {
        return refused(kind, kept.error, first);
      }
      return { kind, outcome: kept.already === true ? "already" : "ran", ...askedData(kind, kept), line: first };
    } catch {
      return refused(kind, "unavailable", "Not done: it could not be done just now.");
    }
  }

  /** The reminder command for an act: the time on the person's clock from the date and time the plan named, or a gap from now; none when it is not ahead. */
  #remindLine(act: Extract<OwnAct, { kind: "remind" }>): string | undefined {
    const at = this.#remindAt(act);
    if (at === null) {
      return undefined;
    }
    return `sylo remind add --text ${quote(oneLine(act.text))}${at === undefined ? "" : ` --at ${at}`}`;
  }

  /** The `--at` of a reminder act: none when the plan named no time, `null` when what it named is not a time ahead. */
  #remindAt(act: Extract<OwnAct, { kind: "remind" }>): string | undefined | null {
    const host = this.#host;
    const now = host.now();
    if (act.in !== undefined) {
      const gap = gapMs(act.in);
      if (gap === undefined) {
        return null;
      }
      const wall = host.clock(now + gap);
      return `${wall.date}T${wall.time}`;
    }
    if ((act.date !== undefined && !DATE.test(act.date)) || (act.time !== undefined && !TIME.test(act.time))) {
      return null;
    }
    if (act.date === undefined && act.time === undefined) {
      return undefined;
    }
    const today = host.clock(now);
    const date = act.date ?? today.date;
    // A time of day with no date is the next one: today's when it is ahead, else tomorrow's.
    const rolled = act.date === undefined && act.time !== undefined && act.time <= today.time ? host.clock(now + 86_400_000).date : date;
    // A date with no time is carried: 9 am on that day; when the day is today and 9 am has gone by, the next of noon and 6 pm still ahead; none ahead is not set.
    const times = act.time === undefined ? dateAloneTimes(rolled === today.date) : [act.time];
    const time = times.find((each) => `${rolled}T${each}` > `${today.date}T${today.time}`);
    return time === undefined ? null : `${rolled}T${time}`;
  }

  #records(): Done[] {
    const held = this.#host.kv.get(KEY);
    return Array.isArray(held) ? held.flatMap((each: unknown): Done[] => recordOf(each)) : [];
  }

  #keep(record: Done): void {
    const others = this.#records().filter((each) => each.seq !== record.seq);
    this.#host.kv.put(KEY, [...others, record].slice(-MESSAGES_KEPT));
  }
}

/** The most of `kind` one message sets. */
/** The numbers the notes desk's own fixed lines carry: the note kept or already there, and the live note a new one may be the same thing as. Numbers only, never a word. */
function noteNumbers(text: string): { readonly note?: number; readonly near?: number } {
  const lines = text.split("\n");
  const kept = (lines[0] ?? "").match(/^(?:Saved note|Already in your notes as) #(\d+)\b/u)?.[1];
  // The command says it in the sentence after the saved line, on the same line (`Saved note #6. Note #5 may be the same thing changed: ...`) or on its own: either way, the number alone is read.
  const near = text.match(/(?:^|\n|\.\s)Note #(\d+) may be the same thing changed\b/u)?.[1];
  return { ...(kept === undefined ? {} : { note: Number(kept) }), ...(near === undefined ? {} : { near: Number(near) }) };
}

/** The data of a mark taken off (the note's number, from the desk's fixed line) and of a page written (its title, as the desk gave it). */
function askedData(kind: "ordinary" | "doc", kept: OwnAnswer): OwnData {
  if (kind === "doc") {
    return kept.data?.title === undefined ? {} : { title: kept.data.title };
  }
  const number = (kept.text.split("\n")[0] ?? "").match(/^Note #(\d+) is an ordinary note\b/u)?.[1];
  return number === undefined ? {} : { note: Number(number) };
}

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

/** One stored record, read back with every count a number and the offers it kept; none for one that is not a record. */
function recordOf(each: unknown): Done[] {
  const record = (typeof each === "object" && each !== null ? each : {}) as Partial<Done>;
  if (typeof record.seq !== "number" || typeof record.done !== "object" || record.done === null) {
    return [];
  }
  return [
    {
      seq: record.seq,
      done: record.done,
      reminders: Number(record.reminders) || 0,
      todos: Number(record.todos) || 0,
      notes: Number(record.notes) || 0,
      marks: Number(record.marks) || 0,
      pages: Number(record.pages) || 0,
      watches: Number(record.watches) || 0,
      removals: Number(record.removals) || 0,
      ...(isObject(record.kept) ? { kept: record.kept } : {}),
      ...(isObject(record.offered) ? { offered: record.offered } : {}),
      ...notedOf(record),
    },
  ];
}

/** The notes a record saved and the thread they were saved in, read back. */
function notedOf(record: Partial<Done>): Pick<Done, "noted" | "thread"> {
  return {
    ...(Array.isArray(record.noted) ? { noted: record.noted.filter((n): n is number => typeof n === "number") } : {}),
    ...(typeof record.thread === "string" ? { thread: record.thread } : {}),
  };
}

/** What a ran note receipt that carries an offer's instant gives back, to be kept with the act's record. */
function offeredNote(receipt: OwnActReceipt): OfferedNote | undefined {
  if (receipt.kind !== "note" || receipt.outcome !== "ran" || receipt.text === undefined || receipt.at === undefined || receipt.zone === undefined) {
    return undefined;
  }
  return {
    text: receipt.text,
    at: receipt.at,
    zone: receipt.zone,
    ...(receipt.note === undefined ? {} : { note: receipt.note }),
    ...(receipt.near === undefined ? {} : { near: receipt.near }),
  };
}

/** Whether an act's ask holds over the person's bodies: its words are theirs and the body asks for that kind, and a reminder's time is named too. */
function askHolds(act: OwnAct, bodies: readonly string[]): boolean {
  return actNamed(act, bodies) && timeIsTheirs(act, bodies);
}

/** A note's time its words do not name is the call's guess: it is taken off, and the note is kept as it is (no reminder is offered for it). A watch's time and days are the plan's reading. */
function untimed(act: OwnAct, bodies: readonly string[]): OwnAct {
  if (act.kind !== "note" || (act.time === undefined && act.date === undefined) || bodies.some((body) => TIME_NAMED.test(body))) {
    return act;
  }
  return {
    kind: "note",
    index: act.index,
    text: act.text,
    ...(act.fact === undefined ? {} : { fact: act.fact }),
    ...(act.unasked === true ? { unasked: true as const } : {}),
    ...(act.private === true ? { private: true as const } : {}),
  };
}

/** Whether a reminder's time of day is named in one of their bodies (a date alone needs none). */
function timeIsTheirs(act: OwnAct, bodies: readonly string[]): boolean {
  return act.kind !== "remind" || act.time === undefined || bodies.some((body) => TIME_NAMED.test(body));
}

/** Whether an act's words are in one of the person's bodies, and that body asks for the act's kind (a run by its title and ask words; a note, to-do or reminder by its own; a mark by the words that call a note ordinary; a page by the words that ask for their week on one page). */
function actNamed(act: OwnAct, bodies: readonly string[]): boolean {
  return bodies.some((body) => bodyNamesAct(act, body));
}

/** Whether one body of the person's names the act and asks for its kind. */
function bodyNamesAct(act: OwnAct, body: string): boolean {
  switch (act.kind) {
    case "run":
      return titleIsNamed(act.title, body) && RUN_ASKS.test(body) && !RUN_STOPS.test(body);
    case "ordinary":
      return NOTE_ASKS.ordinary.test(body);
    case "doc":
      return DOC_ASKS.test(body);
    case "watch":
      // That it is a watch, how often and when is the plan's reading of their message, in any language; code holds only its words to theirs.
      return wordsAreTheirs(act.text, body) && wordsAreTheirs(act.title, body);
    case "remove":
      // The words naming the item are theirs (none is fine). A reminder's removal is the plan's reading of their message, never a pattern over it; a to-do's or a note's still opens one.
      return (
        (act.what === "remind" || holdsRemoval(act.what, body) || (act.what === "note" && act.words === "" && isBareForget(body))) &&
        wordsAreTheirs(act.words, body) &&
        (act.what !== "remind" || clockIsTheirs(act.words, body))
      );
    case "edit":
      // The words naming the item and any new words are theirs; a reminder's change is the plan's reading, a to-do's or a note's still opens with a change verb (`holdsEdit`).
      return (
        (act.what === "remind" || holdsEdit(act.what, body)) &&
        wordsAreTheirs(act.words, body) &&
        (act.what !== "remind" || clockIsTheirs(act.words, body)) &&
        (act.to.text === undefined || wordsAreTheirs(act.to.text, body))
      );
    default:
      // A note with no lead (`unasked`) is saved as an ordinary note that was not asked for, unless its words ask for something else.
      // The write floor for a reminder, a to-do and an asked note (`asksFor`) is untouched.
      // A note's words are held to the person's own by the writer (`keepFact`) when it is saved, so only the other kinds are checked here.
      return (
        (act.kind === "note" || wordsAreTheirs(act.text, body)) &&
        (act.kind === "todo" || asksFor(act.kind, { said: [body] }) || (act.kind === "note" && act.unasked === true && !asksSomethingElse(act.text)))
      );
  }
}

/** Whether `words` ask for something other than keeping a fact: a question or a quote, a read of what they have, a removal or a change, a reminder or a to-do. */
function asksSomethingElse(words: string): boolean {
  return (
    /[?"\u201C\u201D]/u.test(words) ||
    STATE_ASKS.test(words) ||
    (["remind", "todo", "note"] as const).some((kind) => holdsRemoval(kind, words) || holdsEdit(kind, words)) ||
    asksFor("remind", { said: [words] }) ||
    asksFor("todo", { said: [words] })
  );
}

/** Whether the message's few of this kind are spent. */
function spentOf(record: Done, kind: OwnAct["kind"]): boolean {
  if (kind === "remind") {
    return record.reminders >= MOST_REMINDERS;
  }
  if (kind === "todo") {
    return record.todos >= MOST_TODOS;
  }
  if (kind === "note") {
    return record.notes >= MOST_NOTES;
  }
  if (kind === "ordinary") {
    return record.marks >= MOST_MARKS;
  }
  if (kind === "watch") {
    return (record.watches ?? 0) >= MOST_WATCHES;
  }
  if (kind === "remove" || kind === "edit") {
    return (record.removals ?? 0) >= MOST_REMOVALS;
  }
  return kind === "doc" && record.pages >= MOST_PAGES;
}

/** The words and the new value of a change that asked which item: what `EditAct` held, and the clock time the person typed (a note's words take it in place of the old one). */
interface PendingEdit {
  readonly words: string;
  readonly to: EditTo;
  readonly phrase?: string;
}

/** The rows of a kept question, read back one by one: a stored value is never trusted. */
function keptRows(held: readonly unknown[]): Removable[] {
  return held.flatMap((each: unknown): Removable[] => {
    const row = typeof each === "object" && each !== null ? (each as Partial<Removable>) : {};
    const [id, text] = [row.id, row.text];
    return typeof id === "string" && typeof text === "string"
      ? [
          {
            id,
            text,
            ...ifTyped("note", row.note, "number"),
            ...ifTyped("at", row.at, "number"),
            ...ifTyped("from", row.from, "number"),
            ...ifTyped("zone", row.zone, "string"),
            ...ifTyped("private", row.private === true || undefined, "boolean"),
          },
        ]
      : [];
  });
}

/** `{ [key]: value }` when `value` is of the stated type, else nothing: the one place a kept value is let in. */
function ifTyped<K extends string, V>(key: K, value: V | undefined, type: "number" | "string" | "boolean"): { [P in K]?: V } {
  return typeof value === type ? ({ [key]: value } as { [P in K]?: V }) : {};
}

/** A kept change, read back: a stored value is never trusted. */
function pendingEditOf(held: unknown): PendingEdit | undefined {
  const record = typeof held === "object" && held !== null ? (held as Partial<PendingEdit>) : undefined;
  const to = typeof record?.to === "object" && record.to !== null ? (record.to as Partial<EditTo>) : undefined;
  if (record === undefined || to === undefined || typeof record.words !== "string") {
    return undefined;
  }
  return {
    words: record.words,
    to: {
      ...(typeof to.text === "string" ? { text: to.text } : {}),
      ...(typeof to.date === "string" ? { date: to.date } : {}),
      ...(typeof to.time === "string" ? { time: to.time } : {}),
      ...(to.fix === true ? { fix: true as const } : {}),
    },
    ...(typeof record.phrase === "string" ? { phrase: record.phrase } : {}),
  };
}

/** The thread's open question about a removal, as kept: which of these items, or all of them, with the receipt it said and the answer taken. */
interface OpenRemoval {
  readonly thread: string;
  /** The person's message that asked it. */
  readonly seq: number;
  /** When it was asked. */
  readonly at: number;
  readonly what: RemovalKind;
  readonly state: "which" | "all";
  readonly rows: readonly Removable[];
  /** The change a which-one list of a change waits to make on the item the answer picks. */
  readonly edit?: PendingEdit;
  /** How many answers of the person's did not pick a row: the second closes the question, so a short answer is never left to the turn's model. */
  readonly missed?: number;
  /** What an answer made of the question said (a "which" answered with "all"), so a replay says it again. */
  readonly shown?: OwnActReceipt;
  /** The answer already taken: the message and what it said. */
  readonly took?: { readonly seq: number; readonly receipt: OwnActReceipt };
}

/** The most notes a which-one list shows. */
const MOST_LISTED_NOTES = 10;

/** The note number the person's words name: "note #19", "#19", "note 19", "note number 19"; none when no words name one. */
function noteNumberOf(texts: readonly string[]): number | undefined {
  for (const text of texts) {
    const found = [
      ...text.matchAll(/(?:^|[^\p{L}\p{N}])(?:#\s*|notes?\s+(?:#\s*|number\s+|no\.?\s*)?)(\d{1,6})(?![\p{N}:]|\s*(?:am|pm|a\.m\.|p\.m\.)(?![\p{L}]))/giu),
    ].at(0)?.[1];
    if (found !== undefined) {
      return Number(found);
    }
  }
  return undefined;
}

/** The item as it reads once changed: a note with its new words, a list item with its new title, a reminder at its new time. */
function editedRow(what: RemovalKind, row: Removable, change: EditChange): RemovalRow {
  if (what === "remind") {
    return { text: row.text, ...(change.at === undefined ? {} : { at: change.at }), ...(change.zone === undefined ? {} : { zone: change.zone }) };
  }
  return {
    text: row.private === true ? "" : (change.text ?? row.text),
    ...(row.private === true ? { private: true as const } : {}),
    ...(row.private === true && row.from !== undefined ? { from: row.from, ...(row.zone === undefined ? {} : { zone: row.zone }) } : {}),
    ...(what === "note" && row.note !== undefined ? { note: row.note } : {}),
  };
}

/** A clock time as the person typed it ("4:30 pm", "4pm", "16:30", "noon"), for a note's words to say. */
const CLOCK_PHRASE = /(?<![\p{L}\p{N}:])(?:\d{1,2}(?::[0-5]\d)?\s*(?:am|pm|a\.m\.|p\.m\.)|(?:[01]?\d|2[0-3]):[0-5]\d|noon|midnight)(?![\p{L}\p{N}])/iu;

/** The first clock time `text` holds, as written; none when it names none. */
function clockPhraseOf(text: string): string | undefined {
  return text.match(CLOCK_PHRASE)?.[0];
}

/** A time of day as code says it: "15:00" is "3 pm", "09:30" is "9:30 am". */
function clockLabel(time: string): string {
  const [hour = 0, minute = 0] = time.split(":").map(Number);
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${twelve}${minute === 0 ? "" : `:${String(minute).padStart(2, "0")}`} ${hour < 12 ? "am" : "pm"}`;
}

/** The time a removal named, as a person reads it: "3 pm" for one time of day, and "7:30" with no am or pm when it named both halves of the day. */
function timesLabel(times: readonly string[]): string {
  const [first = "00:00"] = times;
  return times.length > 1 ? clockLabel(first).replace(/ [ap]m$/u, "") : clockLabel(first);
}

/** The time of day (`HH:MM`) a few words name alone: "3pm", "3 pm", "3:30pm", "15:00", "noon", "midnight"; none for any other. */
function clockOf(text: string): string | undefined {
  const [hour, minute, meridiem, hour24, minute24, noon, midnight] = clockGroups(text);
  const pad = (value: number): string => String(value).padStart(2, "0");
  if (noon !== undefined) {
    return "12:00";
  }
  if (midnight !== undefined) {
    return "00:00";
  }
  if (hour24 !== undefined && minute24 !== undefined) {
    return `${pad(Number(hour24))}:${minute24}`;
  }
  const at = Number(hour);
  if (hour === undefined || at < 1 || at > 12) {
    return undefined;
  }
  return `${pad((at % 12) + (/^p/iu.test(meridiem ?? "") ? 12 : 0))}:${minute ?? "00"}`;
}

/**
 * Every time of day the first clock time in `text` can be: one, except a 12-hour clock written without am or pm ("the 7:30 one"), which is either half of the day, as people
 * say it. A leading zero ("07:30") or an hour past 12 is a 24-hour clock and stays one time.
 */
function clockTimesOf(text: string): readonly string[] {
  const time = clockOf(text);
  if (time === undefined) {
    return [];
  }
  const [, , , hour24] = clockGroups(text);
  if (hour24 === undefined || hour24.startsWith("0") || Number(hour24) < 1 || Number(hour24) > 12) {
    return [time];
  }
  return [time, `${String((Number(hour24) + 12) % 24).padStart(2, "0")}:${time.slice(3)}`];
}

/** The seven groups of the first clock time `text` names ("3pm", "3:30 pm", "15:00", "noon", "midnight"): none of them set when it names none. */
function clockGroups(text: string): readonly (string | undefined)[] {
  const read = /(?:^|[^\p{L}\p{N}:])(?:(\d{1,2})(?::([0-5]\d))?\s*(am|pm|a\.m\.|p\.m\.)|([01]?\d|2[0-3]):([0-5]\d)|(noon)|(midnight))(?![\p{L}\p{N}])/giu;
  return [...text.matchAll(read)].at(0)?.slice(1) ?? [];
}

/** Every clock time `text` names, each as all the times of day it can be (`clockTimesOf`). */
function clockTimesIn(text: string): readonly string[] {
  return [...text.matchAll(/(?:\d{1,2}(?::[0-5]\d)?\s*(?:am|pm|a\.m\.|p\.m\.)|(?:[01]?\d|2[0-3]):[0-5]\d|noon|midnight)/giu)].flatMap((found) =>
    clockTimesOf(found[0]),
  );
}

/** Whether a clock time the plan's words name for a reminder is one the person's message names too: a time is read as a format, so "3pm" and "15:00" are one. Words with none hold. */
function clockIsTheirs(words: string, body: string): boolean {
  const named = clockTimesOf(words);
  const theirs = clockTimesIn(body);
  return named.length === 0 || named.some((time) => theirs.includes(time));
}

/** `text` with the clock time it names taken out, so what is left names whatever else the removal means. */
function stripClock(text: string): string {
  return text.replace(/(?:\d{1,2}(?::[0-5]\d)?\s*(?:am|pm|a\.m\.|p\.m\.)|(?:[01]?\d|2[0-3]):[0-5]\d|noon|midnight)/giu, " ");
}

/**
 * Every time of day a removal's or a change's words name alone ("3pm", "the 7:30 one"), on the day the plan gave when it gave one, or none when the words name anything else. A time alone is any
 * day; `times` holds both halves of the day for a 12-hour clock with no am or pm (`clockTimesOf`).
 */
function namedByTime(act: { readonly words: string; readonly date?: string }): NamedTime | undefined {
  const times = clockTimesOf(act.words);
  if (times.length === 0 || namedWords(stripClock(act.words))) {
    return undefined;
  }
  return { ...(act.date === undefined ? {} : { date: act.date }), times };
}

/** The rows an answer to an open removal question takes off: the numbered one of a "which", none for an "all?" (the turn's model reads that reply). */
function removalChosen(open: OpenRemoval, body: string): readonly Removable[] {
  // Whether a reply confirms the "all?" is the turn's model's to read: code takes nothing off for it.
  if (open.state === "all") {
    return [];
  }
  const chosen = numberChosen(body);
  // A list of notes is numbered by the notes' own numbers, so the answer is one of them; any other list by its place.
  if (chosen === undefined) {
    return [];
  }
  return open.what === "note" ? open.rows.filter((row) => row.note === chosen) : open.rows.slice(chosen - 1, chosen);
}

const WEEKDAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"] as const;

/** A day-of-week or month word as written in full or by its first three letters ("mon", "tues", "thurs", "nov", "sept"); its index, or none. */
function nameIndex(word: string, names: readonly string[]): number | undefined {
  const at = names.findIndex((name) => word === name || (word.length >= 3 && name.startsWith(word) && word.length <= name.length));
  return at < 0 ? undefined : at;
}

/** The calendar facts of an instant on the person's clock that a spoken answer can name: weekday, day of the month, month, "today" or "tomorrow", and the time of day. */
function dayFacts(
  at: number,
  clock: (at: number) => { readonly date: string; readonly time: string },
  now: number,
): Record<"weekday" | "day" | "month" | "time" | "today" | "tomorrow", string | number | boolean> {
  const { date, time } = clock(at);
  const [year = 0, month = 1, day = 1] = date.split("-").map(Number);
  return {
    weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay(),
    day,
    month: month - 1,
    time,
    today: date === clock(now).date,
    tomorrow: date === clock(now + 86_400_000).date,
  };
}

/** What a listed row answers to: its weekday, date, time, and the words of its title, read with the real clock in the person's zone. */
interface RowFacts {
  readonly row: Removable;
  readonly when: ReturnType<typeof dayFacts> | undefined;
  readonly title: ReadonlySet<string>;
}

/** What one word of an answer in words asks of a row: its day ("today", "tomorrow", a weekday, a date, a month) or a word of its title; none when no listed row can answer to it. */
function answerTest(word: string, facts: readonly RowFacts[]): ((each: RowFacts) => boolean) | undefined {
  const ordinal = Number((/^(\d{1,2})(?:st|nd|rd|th)?$/u.exec(word) as RegExpExecArray | null)?.[1]);
  const weekday = nameIndex(word, WEEKDAY_NAMES);
  const month = nameIndex(word, MONTH_NAMES);
  if (word === "today" || word === "tonight") {
    return (each) => each.when?.today === true;
  }
  if (word === "tomorrow") {
    return (each) => each.when?.tomorrow === true;
  }
  if (ordinal >= 1 && ordinal <= 31) {
    return (each) => each.when?.day === ordinal;
  }
  if (weekday !== undefined) {
    return (each) => each.when?.weekday === weekday;
  }
  if (month !== undefined) {
    return (each) => each.when?.month === month;
  }
  return facts.some((each) => each.title.has(word)) ? (each) => each.title.has(word) : undefined;
}

/**
 * The person's words answering a which-one list: "the Monday one", "the 3 pm", "the 16th", "the dentist forms". Strict, because it removes data: the message must
 * hold no negation and no act of its own (`holdsAct`), and each of its words must be a closed answer filler word (`ANSWER_FILLER`) or one the listed rows can answer to (a row's weekday, date, month,
 * "today" or "tomorrow", time of day, or a word of its title); any other word makes the message not an answer at all (`unrelated`: the question lapses and the message is the turn's own). Of the rows, those that hold every such word are `matches`: exactly one is `one`, several or none leave the question `open`.
 * Matching is against the rows' own fields only, never a list of phrases.
 */
export function removalSaid(
  rows: readonly Removable[],
  body: string,
  clock: (at: number) => { readonly date: string; readonly time: string },
  now: number,
  person?: string,
): { readonly state: "one" | "open" | "unrelated"; readonly rows: readonly Removable[] } {
  // A message with an act of its own is never an answer (the intake's own reading of it: an add, a note, a page, a removal, a stop).
  if (holdsAct(body)) {
    return { state: "unrelated", rows: [] };
  }
  const facts: RowFacts[] = rows.map((row) => ({
    row,
    when: row.at === undefined ? undefined : dayFacts(row.at, clock, now),
    title: new Set(wordsOf(row.text)),
  }));
  // A time of day is read first, whole ("3 pm", "15:00"), so its digits are not a date.
  const times: string[] = [];
  const rest = body.replaceAll(/(?:\d{1,2}(?::[0-5]\d)?\s*(?:am|pm|a\.m\.|p\.m\.)|(?:[01]?\d|2[0-3]):[0-5]\d|noon|midnight)/giu, (found) => {
    const time = clockOf(found);
    if (time !== undefined) {
      times.push(time);
    }
    return " ";
  });
  const tests: ((each: RowFacts) => boolean)[] = times.map((time) => (each) => each.when?.time === time);
  // A bare number is an hour, not a date, when "at" comes before it or a weekday is named ("Thursday at 10", "Thursday 10"): the row's time is that hour, either half of the day.
  const weekdayNamed = wordsOf(rest).some((word) => nameIndex(word, WEEKDAY_NAMES) !== undefined);
  const bare = rest.replaceAll(
    /(?<lead>\bat\s+|\b(?:the|on|of)\s+)?(?<hour>\b(?:[01]?\d|2[0-3])\b)(?!\s*(?:st|nd|rd|th|:|[a-z]{3,}))/giu,
    (found, ...groups) => {
      const { lead, hour } = groups.at(-1) as { lead?: string; hour: string };
      const read = lead === undefined ? weekdayNamed : /^at/iu.test(lead);
      if (!read) {
        return found;
      }
      const at = Number(hour);
      const hours = at > 12 || at === 0 ? [at] : [at % 12, (at % 12) + 12];
      tests.push((each) => hours.some((each24) => each.when?.time === `${String(each24).padStart(2, "0")}:00`));
      return " ";
    },
  );
  for (const word of wordsOf(bare)) {
    if (NEGATES.test(word)) {
      return { state: "unrelated", rows: [] };
    }
    if (OWNER_WORD.test(word)) {
      // "mine" picks the person's own rows, read from the rows' own words; it never picks a row that is another's ("Tom's locker is B12").
      tests.push((each) => !namesAnotherOwner(each.row.text, person));
      continue;
    }
    if (ANSWER_FILLER.test(word)) {
      continue;
    }
    const test = answerTest(word, facts);
    if (test === undefined) {
      return { state: "unrelated", rows: [] };
    }
    tests.push(test);
  }
  if (tests.length === 0) {
    return { state: "unrelated", rows: [] };
  }
  const matches = facts.filter((each) => tests.every((test) => test(each))).map((each) => each.row);
  const [only] = matches;
  return matches.length === 1 && only !== undefined ? { state: "one", rows: [only] } : { state: "open", rows: matches };
}

/** The closed set of words an answer in words may hold besides a row's own field: determiners, pronouns and the joins of a day and a time. They name nothing; a verb, a question word or a negation is never among them. */
const ANSWER_FILLER = /^(?:the|a|this|that|one|ones|mean|please|at|on|s|it|is|its)$/u;

/** The words that say a row is the person's own ("mine", "my one"): they select by the row's owner, and name nothing else. */
const OWNER_WORD = /^(?:mine|my|own|me|i|myself|yours)$/u;

/** Whether a row's words give the thing to someone other than the person: a possessive that is not "{user}'s", "the person's", "their" or the person's own name ("Tom's locker is B12."). */
function namesAnotherOwner(text: string, person: string | undefined): boolean {
  const owner = (/^\s*(?<who>[\p{L}{}][\p{L}{}-]*)['\u2019]s\s/u.exec(text) as RegExpExecArray | null)?.groups?.who?.toLowerCase();
  if (owner === undefined || owner === "{user}" || owner === "person") {
    return false;
  }
  const own = (person ?? "").trim().toLowerCase();
  return owner !== own && owner !== own.split(/\s+/u)[0];
}

/** A negation: "not the dentist", "don't cancel the dentist one" are no answer even when every other word names a row. */
const NEGATES = /^(?:no|nope|not|never|don|dont|t|nt|nor|neither|without|except|instead)$/u;

/** Whether `body` holds an act of its own in the intake's reading: a reminder, list item, note or page asked for, a removal of any kind, or a verb that stops or changes a routine. */
function holdsAct(body: string): boolean {
  const said = { said: [body] } as const;
  return (
    (["remind", "todo", "note", "doc"] as const).some((kind) => asksFor(kind, said)) ||
    (["remind", "todo", "note"] as const).some((kind) => holdsRemoval(kind, body)) ||
    RUN_STOPS.test(body)
  );
}

/** A row as the receipt carries it: its words and time, never its id. */
function rowOf(row: Removable): RemovalRow {
  return {
    text: row.private === true ? "" : row.text,
    ...(row.private === true ? { private: true as const } : {}),
    ...(row.private === true && row.from !== undefined ? { from: row.from } : {}),
    ...(row.note === undefined ? {} : { note: row.note }),
    ...(row.at === undefined ? {} : { at: row.at }),
    ...(row.zone === undefined ? {} : { zone: row.zone }),
  };
}

/**
 * Words that never name an item: the noun and verb of the removal itself, and the small words around them ("my dentist reminder" names "dentist"; "all my reminders" names nothing; "everything you
 * know about him" names nothing, and the person it means is found by `personMeant`).
 */
const GENERIC =
  /^(?:a|an|the|my|your|our|me|it|its|them|they|that|this|those|these|one|ones|any|all|every|everything|each|to|do|don|dont|t|not|no|more|longer|anymore|again|please|also|and|or|of|for|about|from|off|on|in|remind|reminder|reminders|reminding|reminds|todo|todos|dos|task|tasks|list|lists|item|items|checklist|cancel|cancelled|delete|deleted|remove|removed|clear|stop|take|note|notes|old|older|oldest|previous|earlier|last|latest|newest|recent|you|know|knew|him|her|his|hers|he|she|their|bit|bits|part|piece|thing|stuff)$/u;

const PRONOUN = /(?:^|[^\p{L}])(?:him|her|them|he|she|his|hers|their)(?![\p{L}])/iu;

/**
 * The person a removal means by a pronoun ("Marco and I fell out. Forget everything you know about him"): the one capitalised name in their own message that their notes hold. Undefined when the
 * removal names no pronoun, or the message holds no such name or more than one, so the removal is read as before (the local bench, 2026-11-23, answered "none match" with three notes on Marco).
 */
function personMeant(removal: readonly string[], bodies: readonly string[], rows: readonly Removable[]): string | undefined {
  if (!removal.some((words) => PRONOUN.test(words))) {
    return undefined;
  }
  const names = new Set(
    bodies
      .flatMap((body) => [...body.matchAll(/(?<![\p{L}\p{N}])\p{Lu}[\p{Ll}'’-]{2,}(?![\p{L}\p{N}])/gu)].map((found) => found[0]))
      .filter((name) => namedWords(name) && rows.some((row) => holdsEachOther(row.text, name))),
  );
  const [only, ...more] = [...names];
  return more.length === 0 ? only : undefined;
}

/** What follows the removal's verb in the person's message, up to the end of that clause: the words they named, when intake's name nothing (`#carryRemoveNote`). */
function removalClause(body: string): string {
  return body.match(/\b(?:forget|delete|remove|erase|drop|clear)\b\s+(.*?)(?=[.,;!?]|\band\b|$)/iu)?.[1] ?? "";
}

/** The words of `text` that can name an item: folded as `wordsOf` folds them, without the words that name no item. */
function nameOf(text: string): string[] {
  return wordsOf(text)
    .filter((word) => !GENERIC.test(word))
    .map(sameThing);
}

/**
 * Words that name one thing in a note, read as one word, so a removal finds the note by the person's word for it: "forget the salary bit" and "Alex earns £74k" (the local bench,
 * 2026-11-23, offered it and removed nothing), "forget my address" and "Alex lives at 12 Elm Street". A closed list: a word not in it matches only itself.
 */
const SALARY_WORD = /^(?:salary|salaries|pay|paid|wages?|income|earn(?:s|ed|ing|ings)?)$/u;
const ADDRESS_WORD = /^(?:address|lives|live|living)$/u;
function sameThing(word: string): string {
  if (SALARY_WORD.test(word)) {
    return "salary";
  }
  return ADDRESS_WORD.test(word) ? "address" : word;
}

/** Whether `words` name something: a word of three letters or more, or a number, that is not one of the removal's own words. "it" and "me" name nothing, nor does "my reminders", so those are the list or the all-ask. */
function namedWords(words: string): boolean {
  return nameOf(words).some((word) => /^\p{N}+$/u.test(word) || /\p{L}{3,}/u.test(word));
}

/** How many of their own notes a no-match removal offers. */
const MOST_OFFERED_NOTES = 3;

/** Two words are one when they are equal or one begins the other ("favourite" and "favourites"; four letters at least) or they share their first five letters. */
function likeWord(a: string, b: string): boolean {
  const short = Math.min(a.length, b.length);
  return a === b || (short >= 4 && (a.startsWith(b) || b.startsWith(a))) || (short >= 5 && a.slice(0, 5) === b.slice(0, 5));
}

/**
 * What a note removal lists when it named no one note: the matches, else the person's own notes and never the starters. Words or a number that match none offer only the own notes close to them, at
 * most a few (the newest few for a number no note has), and none when none is close.
 */
function notesListed<T extends { readonly text: string }>(own: readonly T[], matches: readonly T[], number: number | undefined, words: string): readonly T[] {
  if (matches.length > 0) {
    return matches;
  }
  if (number === undefined && !namedWords(words)) {
    return own;
  }
  return number === undefined ? closestNotes(own, words) : own.slice(0, MOST_OFFERED_NOTES);
}

/** The notes whose words hold a word like one the person's words name, the most alike first, at most a few; none when none is close. */
function closestNotes<T extends { readonly text: string }>(rows: readonly T[], words: string): T[] {
  const naming = nameOf(words).filter((word) => /\p{L}{3,}/u.test(word));
  return rows
    .map((row, at) => {
      const mine = nameOf(row.text);
      return { row, at, score: naming.filter((word) => mine.some((own) => likeWord(own, word))).length };
    })
    .filter((each) => each.score > 0)
    .sort((a, b) => b.score - a.score || a.at - b.at)
    .slice(0, MOST_OFFERED_NOTES)
    .map((each) => each.row);
}

/** The words that say whose a thing is, left off the words that name it. */
const OWNERS = /^(?:my|our|his|her|their|the)$/u;

/** Some run of `inner`'s words is all of `outer`'s, both folded: "call Sam" holds "call Sam" and is held by "to call Sam". */
function runsIn(inner: readonly string[], outer: readonly string[]): boolean {
  return inner.length > 0 && outer.some((_word, start) => inner.every((word, at) => outer[start + at] === word));
}

/** An item's words hold the words that name it, or are held by them (case, accents, white space and the removal's own words folded): the one match a named removal finds. An item with no word that names anything is never held by them. */
function holdsEachOther(item: string, words: string): boolean {
  const mine = nameOf(item);
  const named = nameOf(words);
  return runsIn(named, mine) || (namedWords(item) && runsIn(mine, named));
}

/**
 * Whether the person's words name the list item `title`: every word of it that can name one (three letters or more, or a number) is a word of theirs, or one a word of theirs
 * begins with or is begun by ("finish" and "finished"; four letters at least). An item with no such word is never named. The one test of who may tick or untick an item
 * that exists in lab: the person's own words name it, or it is refused.
 */
export function itemIsNamed(title: string, body: string): boolean {
  const naming = nameOf(title).filter((word) => /^\p{N}+$/u.test(word) || /\p{L}{3,}/u.test(word));
  const theirs = wordsOf(body);
  const same = (mine: string, word: string): boolean =>
    mine === word || (Math.min(mine.length, word.length) >= 4 && (mine.startsWith(word) || word.startsWith(mine)));
  return naming.length > 0 && naming.every((mine) => theirs.some((word) => same(mine, word)));
}

/** How alike two folded words are: 1 for the same, down to 0 (edit distance over the longer length). */
function likeness(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, at) => at);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0] ?? 0;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j] ?? 0;
      row[j] = Math.min(above + 1, (row[j - 1] ?? 0) + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return 1 - (row[b.length] ?? 0) / Math.max(a.length, b.length, 1);
}

/**
 * A note's words with a correction made: the old words `from` (when the person named them) replaced by `to`, else the one stretch of the note as long as `to` that is closest to it without being the same
 * ("Dr Lee" for "Dr Leigh"; at least 0.6 alike). Whole words only, case kept as typed. Undefined when the note holds no such stretch, or two are equally close: nothing is guessed.
 */
function mended(text: string, from: string, to: string, least = 0.4): string | undefined {
  const spans = [...text.matchAll(/[^\s]+/gu)];
  const old = from
    .trim()
    .split(/\s+/u)
    .filter((word) => word !== "");
  const wanted = to
    .trim()
    .split(/\s+/u)
    .filter((word) => word !== "");
  const fold = (word: string): string => wordsOf(word).join("");
  const length = old.length > 0 ? old.length : wanted.length;
  const scored: { readonly at: number; readonly like: number }[] = [];
  for (let at = 0; at + length <= spans.length; at++) {
    const here = spans.slice(at, at + length).map((each) => fold(each[0]));
    const target = (old.length > 0 ? old : wanted).map(fold);
    const like = here.every((word, i) => word === target[i]) ? 1 : here.reduce((sum, word, i) => sum + likeness(word, target[i] ?? ""), 0) / length;
    scored.push({ at, like });
  }
  const best = old.length > 0 ? scored.filter((each) => each.like === 1) : scored.filter((each) => each.like >= least && each.like < 1);
  const top = Math.max(...best.map((each) => each.like), 0);
  const chosen = best.filter((each) => each.like === top);
  const [only] = chosen;
  if (chosen.length !== 1 || only === undefined) {
    return undefined;
  }
  const first = spans[only.at];
  const last = spans[only.at + length - 1];
  if (first === undefined || last === undefined) {
    return undefined;
  }
  // Trailing punctuation of the old stretch stays after the new words ("Dr Lee." becomes "Dr Leigh.").
  const tail = (/[.,;:!?]+$/u.exec(last[0]) as RegExpExecArray | null)?.[0] ?? "";
  return oneLine(`${text.slice(0, first.index)}${to.trim().replace(/[.,;:!?]+$/u, "")}${tail}${text.slice(last.index + last[0].length)}`);
}

/** `value` on one line, as a command line's flag takes it. */
function oneLine(value: string): string {
  return value.replaceAll(/\s+/gu, " ").trim();
}
