// What a handler gets as `call.ctx`: one person's services, behind interfaces that run on Workers and Node alike. Nothing in it holds a
// credential a handler could return: whatever needs a token attaches it inside its implementation, out of the handler's reach.

import type { CallLine, DialRefusal } from "@sylo/call/dial-policy";
import type { CallOutcome } from "@sylo/call/outcome";
import type { KnownNode, PageNode, Press } from "@sylo/protocol/box/checkout";
import type { Observation } from "@sylo/protocol/box/observation";
import { callVoices } from "@sylo/protocol/client/call";
import type { BookFor, Detail, DetailChange, DetailOutcome, Gone, Held, Near, PersonChange, PersonOutcome, Unnamed } from "@sylo/protocol/client/details";
import { MAX_NOTE_SUBJECTS, MAX_SUBJECT_NAME, type NoteSubjectKind, noteSubjectKinds } from "@sylo/protocol/client/frames";
import type { AppUse } from "@sylo/protocol/client/hub-app";
import type { ReminderRepeat } from "@sylo/protocol/client/reminders";
import type { RoutineAllowance } from "@sylo/protocol/client/routine-allow";
import type { ToDo } from "@sylo/protocol/client/to-do";
import type { VaultAsk } from "@sylo/protocol/client/vault-requests";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import type { CustomPort } from "@sylo/protocol/connectors/custom-port";
import type { ActionMembers, ProposedAction } from "./approval.ts";
import { CommandError } from "./command.ts";
import type { AnswersHeard, KeepsWhole, RunsHeard } from "./command-line.ts";
import type { CommandFailure } from "./flags.ts";
import type { GuardedFetch } from "./guarded-fetch.ts";
import type { HqLink } from "./hq.ts";
import { newRound, type Round } from "./namespaces/browser-round.ts";
import { FailedFills } from "./namespaces/browser-unfilled.ts";
import type { ModelError } from "./output.ts";
import { PageReadings } from "./page-diff.ts";
import type { PodApps, PodBundles } from "./pod-bundles.ts";
import type { Skills } from "./skills.ts";

/**
 * One mail or calendar event a command listed or read, as the provider gave it (typed, after the provider's answer was read and before any word of it is
 * written for the model): what a routine that only looks cites as the source of what it tells (`look-reads.ts`). `text` is the subject or title and the words
 * under it, as far as this read had them.
 */
export interface ReadSeen {
  readonly kind: "mail" | "event";
  /** The id the command prints for it, which the model cites. */
  readonly id: string;
  /** For a mail: the sender as the provider names it, and the conversation. For an event: its title in `thread`, which ties the same event on another day. */
  readonly from?: string;
  readonly thread?: string;
  /** For a mail: when it came in, milliseconds since the epoch, when the provider says; it tells which of a conversation's mails is the newest. */
  readonly at?: number;
  readonly text: string;
}

export interface SyloContext extends AnswersHeard, KeepsWhole, RunsHeard {
  /** Hears each mail and event a listing or a read returned, for a routine that only looks; absent everywhere else, and a read then notes nothing. */
  readonly seen?: (read: ReadSeen) => void;
  /**
   * Writes the line that lists the next notes, from its words after `sylo`, for a person who runs it in a shell of theirs: with their own program, options and
   * quoting. Absent for a Sylo, which reads the line as this command line takes it.
   */
  readonly nextLine?: (words: readonly string[]) => string;
  readonly store: ContextStore;
  readonly clock: Clock;
  /** Public http and https addresses only, with redirects checked and caps on time and size. */
  readonly fetch: GuardedFetch;
  readonly search: WebSearch;
  /** The sources of a reply: the commands that search or read the web put the pages they saw (address and title only, never their words) on their result, so code can name them under the reply. */
  readonly notesPages?: true;
  /**
   * HQ, the team's own company dashboard (`sylo hq`): the edge fills it only for an account it lists in `HQ_ACCOUNTS` (the real HQ) or, on staging and locally,
   * `HQ_FIXTURE_ACCOUNTS` (a made-up company, for the bench). Absent for everyone else, whose catalogue has no `hq`.
   */
  readonly hq?: HqLink;
  /** The place search (`sylo web places`): set only where the host carries the `places` capability. */
  readonly places?: Places;
  readonly cards: Cards;
  readonly approvals: Approvals;
  readonly routines: Routines;
  readonly connectors: Connectors;
  /** The person's custom connectors (connectors spec, "Custom connectors"): the edge fills it where the host carries the `custom-connectors` capability; absent elsewhere, and `sylo app add` says so. */
  readonly custom?: CustomPort;
  readonly browser: Browser;
  readonly browserReads: BrowserReads;
  /**
   * Reads the words out of a document's bytes (a PDF, a Word, Excel or PowerPoint file, OpenDocument, EPUB, RTF, plain text), for a file fetched from the
   * web or attached to a mail. Absent where a host has no reader: such a file is then said to be no page.
   */
  readonly fileWords?: FileWords;
  /**
   * The check an address meets before a command fetches it for the page's sake: the address carries what is in it to its host (the commands spec, rule 85).
   * Absent where nothing is checked.
   */
  readonly outbound?: Outbound;
  /** The press after an approved payment at a checkout (the commands spec, rule 110); absent where no browser box pays. */
  readonly checkouts?: Checkouts;
  readonly runs: BackgroundRuns;
  /** Sylo's own windows in the person's Chrome, read for `sylo task windows`; absent where a host has no Chrome link, and the command says so. */
  readonly chromeWindows?: ChromeWindows;
  /** The page a browser task of this chat last read, for `sylo task look`; absent where a host keeps none. */
  readonly taskPages?: TaskPages;
  readonly hands: Hands;
  readonly chat: Chat;
  /** Search of the person's notes and earlier chats by meaning as well as words; absent where the index is not offered (`sylo note search` then goes by words). */
  readonly memory?: MemorySearch;
  readonly feed: Feed;
  readonly documents: Documents;
  readonly attachments: Attachments;
  /** The task's own computer, where code your Sylo wrote runs (docs/specs/commands/v1.md, rules 122 to 129); a background task's alone. */
  readonly computer: Computer;
  /** The offline sandbox `sylo calc run` works in (docs/specs/commands/v1.md, rule 228); absent where a host has none, and the command says so. */
  readonly sandbox?: Sandbox;
  /** The person's Files (docs/specs/client-protocol/v1.md, rules 767 to 780); absent where a host keeps none, and `NO_FILES` stands in. */
  readonly files?: Files;
  /**
   * The look at a picture file of the person's (`sylo files look`, the commands spec, rule 257): one for each turn or task, which a run's count of looks is kept
   * against. Set by the edge where the host carries the `files-look` capability; absent elsewhere.
   */
  readonly fileLooks?: FileLooks;
  /** The pictures your Sylo makes (docs/specs/commands/v1.md, rules 201 and 202); absent where a host makes none, and `sylo image` says so. */
  readonly pictures?: Pictures;
  /** The short clips your Sylo makes (docs/specs/commands/v1.md, rule 203); absent where a host makes none, and `sylo video` says so. */
  readonly videos?: Videos;
  /** The person's music and the songs your Sylo makes; absent where a host has none (it lacks the `music` capability), and `sylo music` says so. */
  readonly music?: Music;
  /** The phone line, for calls your Sylo places for the person (docs/specs/commands/v1.md, rules 115 to 121). */
  readonly phone: Phone;
  /**
   * Asking the person to add or edit a login or a card, or to set the autonomy level, on their device (docs/specs/commands/v1.md, rules 163 to
   * 165); absent where a host has none, and the `vault` actions say so.
   */
  readonly vault?: VaultRequests;
  /** The person's To Do as their Tasks shows it, and the items of it your Sylo writes (docs/specs/commands/v1.md, rules 192 and 193); absent where a host has none, and `sylo todo` says so. */
  readonly todos?: TodoBook;
  /** The person's contacts and what the two sent each other (docs/specs/commands/v1.md, rules 279 to 282); absent where a host has none, and `sylo people` says so. */
  readonly people?: People;
  /**
   * The work ledger (docs/specs/commands/v1.md, rules 230 to 233): the record of what they asked, the tasks that carry it out and the "when this, do that" they
   * set. A turn of the conversation reads and writes it; a task reads it. Absent where a host keeps none, and `sylo ledger` says so.
   */
  readonly ledger?: WorkLedger;
  /**
   * Marks the work as having read outside content now (commands spec, rule 149): a catalogue write's answer, the app's own data, is as much an
   * outside read as `sylo app run`'s. Absent where a host keeps no marks, and such an answer is then only that it was done.
   */
  readonly outsideRead?: () => void;
  /**
   * Marks the work as having read outside content that the command's own answer carries (the window `sylo mac` shows after an action, `mac-state`): marked as
   * `sylo mac look`'s answer marks it, its record kept whole, as the command line records that answer. Absent where a host has no such mark: `outsideRead` then.
   */
  readonly outsideHeard?: () => void;
  /** The person's reminders (docs/specs/commands/v1.md, rule 195); absent where a host keeps none, and `sylo remind` says so. */
  readonly reminders?: ReminderBook;
  /** The offer desk: where `sylo remind offer` and `sylo todo offer` keep the offer a reply shows, as a record. Absent in work that does not answer the person. */
  readonly offers?: OfferDesk;
  /**
   * Whether the person's own words for this work ask for a note to be kept (`note`) or for the sensitive mark to come off a note (`ordinary`), read by code alone
   * (`asksFor`), never from the model's words. Absent in work that does not carry the person's own ask, where it is false.
   */
  readonly asks?: (kind: "note" | "ordinary") => Promise<boolean>;
  /** The one checked writer of a fact (`keepFact`). A note add goes through it and the store takes no other: the person's own words must be its source. Absent where a host has none. */
  readonly keeper?: NoteKeeper;
  /** Whether code already wrote this work's note, mark, reminder, list item or page, so the model's own write of it is refused `not_asked`. Absent: it is not. */
  readonly codeWrote?: (kind: "note" | "ordinary" | "remind" | "todo" | "doc") => boolean;
  /** The person's coding sessions (docs/specs/commands/v1.md, rules 172 to 178); absent where a host has none, and `sylo remote` says so. */
  readonly remote?: RemoteSessions;
  /**
   * The coding sessions that are lanes of the work ledger (docs/specs/commands/v1.md, rule 241): `sylo task peek`, `steer`, `read` and `cancel` reach a session through
   * its lane id (`c3`). Absent where the ledger is not kept, or the person has no Remote; every task action then runs as it always did.
   */
  readonly lanes?: RemoteLaneBook;
  /** The Hub's skills for this turn or run (docs/specs/commands/v1.md, rules 180 to 189); absent where a host has none, and `sylo skill` says so. */
  readonly skills?: Skills;
  /** The apps, skills and souls installed on the person's Sylo (docs/specs/commands/v1.md, rules 242 and 243); absent where a host offers none, and then `sylo bundle` is not in the command line. */
  readonly bundles?: PodBundles;
  /** The apps installed from bundles and the way to run their actions (with `bundles`). */
  readonly podApps?: PodApps;
  /** The Hub's tool apps the person added, each run in an isolate of its own (apps spec, rules 15 to 22); absent where a host runs none, and an app's tool says so. */
  readonly hubApps?: HubApps;
  /** The person's Journal as this turn or run may read it (docs/specs/commands/v1.md, the rules of `sylo journal`); absent where a host keeps none, and `sylo journal` says so. */
  readonly journal?: JournalBook;
  /** The journal lines and proposed facts a Hub app's tool may write (apps spec, rule 18); absent where a host has none. */
  readonly appWrites?: AppWrites;
  /** Whether this turn's own act already opened the card of the watch the person asked for, so a task it starts is told and neither claims nor denies the watch. Absent: it did not. */
  readonly watchCardOpen?: () => boolean;
  /** Whether the intake's read of this turn's message found that the person wants the link to each thing (a field of the turn, never a pattern over words). Absent: it did not. */
  readonly linksWanted?: () => boolean;
  /**
   * The general memory: `sylo note profile` reads a domain, person or group whole from the notes in memory. Set by the edge where it builds the context
   * for an account that has it, not on the wire. Absent elsewhere, where the command is not in the catalogue.
   */
  readonly profiles?: { read(target: string, history: boolean): Promise<string | undefined> };
  /** Told the id of an installed skill each time this work reads it, where the account keeps a record of its learned skills. Set by the edge; not on the wire. */
  readonly skillUsed?: (id: string) => void;
  /**
   * Core memory (`sylo memory`): the two short lists your Sylo keeps in view in every conversation. Set by the edge where it builds the context for an account that has it,
   * bound to the work that asks; not on the wire. Absent everywhere else, where the namespace is not in the catalogue.
   */
  readonly coreMemory?: CoreMemoryBook;
  /**
   * The skills your Sylo made for the person, their archive and the rewrites waiting for their word (`sylo skill made` and the commands beside it). Set by the edge
   * where the account has learned skills, bound to the work that asks; not on the wire. Absent everywhere else, where those actions are not in the catalogue.
   */
  readonly learned?: LearnedSkillsBook;
  /**
   * The person's own typed or dictated messages this work answers, read when a look in their mail or calendar finds nothing connected. When none of them ask about
   * that inbox or calendar, the refusal points at their notes and owes no card. Set by the edge from not on the wire. Absent: the card is owed.
   */
  readonly notesBeforeConnect?: () => Promise<readonly string[]>;
  /** Set by the edge for code's own act of the person's own fact: `sylo note add` keeps its day as they said it, where it asks a model's note for a day written out. */
  readonly dayAsSaid?: true;
  /** Set by the edge and read by nothing here (no `note edit`, and `note add` has no `--replaces`); goes with the sweep. */
  readonly codeChanges?: true | (() => boolean);
  /** Set by the edge and read by nothing here; goes with the sweep that stops the edge passing it. */
  readonly sessionFolders?: () => readonly string[];
  /** Set by the edge: whether what an action hands the model comes from outside, so the command line fences it (`fence-outside.ts`). */
  readonly fencesOutside?: (action: { readonly namespace: string; readonly action: string; readonly gate: string }) => boolean;
  /**
   * Leaving a subject out of what your Sylo keeps and finds, when the person asks it to forget someone or something (`sylo note forget`, the commands spec,
   * rule 57): a turn of the conversation's alone. Absent anywhere else, and the command is refused there.
   */
  readonly forgetting?: Forgetting;
}

/**
 * What `sylo note forget` asks of the host: the topic, as the client protocol keeps one (rule 156), added to the person's left-out topics, and their notes that
 * match it removed. The host checks the work first: a turn the person's own message started that has read nothing from outside, and nothing else.
 */
export interface Forgetting {
  forget(topic: string, at: number): Promise<Forgotten>;
}

/**
 * How a forget ended. `done`: the topic is on the list now (`added` when this call put it there, false when it was already), the ids of the notes removed,
 * and how many more match and stay (past the most one call removes, or changed while it ran). Otherwise nothing changed: `not_allowed`, not a turn the
 * person's own message started, or one that read outside content; `full`, the list holds no more; `unavailable`, the setting can't be read.
 */
export type Forgotten =
  | { readonly outcome: "done"; readonly added: boolean; readonly removed: readonly number[]; readonly left: number }
  | { readonly outcome: "not_allowed" | "full" | "unavailable" };

/** One call of an installed Hub app's tool (apps spec, rule 17). */
export interface HubAppCall {
  readonly app: string;
  readonly tool: string;
  /**
   * What the manifest the command was made from lists. The desk gives the call no other use, so an app updated since the command line was built never does more than
   * the checks on that line were told.
   */
  readonly uses: readonly AppUse[];
  /** The flags the model gave, by name; the tool's manifest says which and how long. */
  readonly args: Readonly<Record<string, string>>;
  /** What the app's `task` capability does: starts a task as `sylo task start` would, under the same gates, and says so in a line. Only a tool of an app that asks for tasks has it. */
  readonly startTask: (brief: string) => Promise<string>;
  /**
   * What the app's `journal.write`, `todo.write` and `memory.propose` do (apps spec, rule 18): each makes one write to the person's account that carries the app as
   * its source, by the person's own writer and under its own gates, and says how it ended. Absent where the host has no such writer, and the app is then told it is
   * not available. The desk gives an app the call only when its manifest lists the use.
   */
  readonly journal?: (words: { readonly ask: string; readonly done: string }) => Promise<AppWriteResult>;
  readonly todo?: (title: string) => Promise<AppWriteResult>;
  readonly propose?: (fact: string) => Promise<AppWriteResult>;
  /**
   * What a flag of the tool that says `file: true` hands the app (apps spec, rule 18): the file with this id and its bytes, read from the files of the work that made
   * the call, so a turn hands only what that turn reads and a task only what that task reads. Undefined for an id the work cannot read, and absent where the host has no files.
   * The bytes live for the call alone.
   */
  readonly given?: (id: string) => Promise<{ readonly entry: FileEntry; readonly bytes: Uint8Array } | undefined>;
  readonly signal: AbortSignal;
}

/** How a write an app asked for ended: made, there already, no room for it, not allowed by the person's own gates (a to-do they did not ask for, Remember off), or no writer here. */
export type AppWriteResult = "done" | "present" | "full" | "refused" | "unavailable";

/**
 * The writes a Hub app may ask for beyond a task and a to-do (apps spec, rule 18). Each carries `source`, which says the app: made by the host from the app's id and
 * the tool's name, never from anything the app gave. Absent where a host has none, and an app's call is then answered as not available.
 */
export interface AppWrites {
  /** One line in the person's journal, attributed to the app: kept as written there, so a day's pass never rewrites it. */
  journal(words: { readonly ask: string; readonly done: string }, source: WorkSource, signal: AbortSignal): Promise<AppWriteResult>;
  /** One fact the person may keep or drop: a card, never a fact until they keep it. */
  propose(fact: string, from: string, source: WorkSource, signal: AbortSignal): Promise<AppWriteResult>;
}

export interface HubApps {
  /** The tool's answer, as text; a failure is a `CommandError`. */
  run(call: HubAppCall): Promise<string>;
}

/**
 * When a reminder repeats, in the key release spec's terms (rule 8) on the clock of the reminder's zone: its times of day in minutes after
 * midnight, and the weekdays (Monday 1 to Sunday 7) or the days of the month (1 to 31, -1 the last day) it fires on, never both; every day without.
 */
export interface ReminderSchedule {
  readonly at: readonly number[];
  readonly days?: readonly number[];
  readonly dates?: readonly number[];
}

/**
 * An offer Sylo means to make, every field already checked by the book of the item it offers: `shown` is the one line of code's words the reply ends with, and the rest
 * is what a plain yes sets, so nothing the person is shown differs from what their yes does.
 */
export interface OfferDraft {
  readonly kind: "remind" | "todo";
  readonly text: string;
  readonly shown: string;
  /** What the turn reads once their yes has set it: the item as the book writes it, first line of a receipt. */
  readonly done: string;
  readonly at?: number;
  readonly zone?: string;
  readonly schedule?: ReminderSchedule;
}

/** What the model reads when no offer is made: the turn is not the person's own, or their yes in it already took the offer. Fixed words, none of the person's. */
export const YES_TOOK_IT = Object.freeze({
  code: "not_allowed",
  message: "Not offered, and nothing was set or added this time.",
  hint: "If the yes in this chat already set it, say it is set in one line; otherwise say nothing of it.",
});

/** Keeps the turn's offer; the newest of a turn is the one shown and the one a yes can set. `false`: the turn's own yes already took an offer, so none is made. */
export interface OfferDesk {
  make(draft: OfferDraft): boolean;
}

/**
 * A reminder to set: its words, the instant of its first time, the zone its clock is read in, and how it repeats: a `schedule` (the first time is
 * its first occurrence at or after `at`), or one of the three `repeat` words at the clock time of `at`; once without either.
 */
export interface ReminderDraft {
  readonly text: string;
  readonly at: number;
  readonly zone: string;
  readonly repeat?: ReminderRepeat;
  readonly schedule?: ReminderSchedule;
}

/** What a reminder is changed to. `request` keeps the record of the contact's card it was made from (client protocol, rule 1173); without it the reminder is the person's own words. */
export interface ReminderEdit extends ReminderDraft {
  readonly request?: string;
}

/**
 * How setting a reminder ended: set, with its id and the instant it first fires, or why not. `already` when the person had this very reminder
 * (the same words and times), which is then not set a second time.
 */
export type ReminderAdded =
  | {
      readonly ok: true;
      readonly id: string;
      readonly at: number;
      readonly already?: true;
      /** Something the person has told their Sylo that the time goes against, whole: it is set all the same, and the answer says the line. */
      readonly against?: string;
    }
  | { readonly ok: false; readonly reason: "full" | "limit" | "not_allowed" | "not_asked" | "unchecked" | "unavailable" };

/**
 * How changing a reminder ended: changed, with the instant it next fires, or why not. `already` when it was so; `present` when another reminder of theirs says the same at the
 * same times, so it would be a second one of it.
 */
export type ReminderChanged =
  | { readonly ok: true; readonly at: number; readonly already?: true; readonly against?: string }
  | { readonly ok: false; readonly reason: "unknown" | "present" | "not_allowed" | "not_asked" | "unchecked" | "unavailable" };

/** A reminder as `sylo remind list` reads it: when it next fires, and its words. */
export interface ReminderLine {
  readonly id: string;
  readonly at: number;
  readonly zone: string;
  readonly repeat?: ReminderRepeat;
  readonly schedule?: ReminderSchedule;
  readonly text: string;
  /** The record of the contact's card it was made from (client protocol, rule 1173): `text` is then the fixed words. It is never printed. */
  readonly request?: string;
}

/** A one-time reminder that has fired, as `sylo remind list` reads it: when it fired, and its words. It is done, and stays readable for the client protocol's `FIRED_KEPT_MS`. */
export interface FiredReminderLine {
  readonly id: string;
  readonly at: number;
  readonly zone: string;
  readonly text: string;
  /** As `ReminderLine.request`. */
  readonly request?: string;
}

/**
 * What the check of who asked came to for a write: `true`, they asked for it; `false`, the check found they did not; or `"unchecked"`, it gave no answer (a
 * timeout, an error, no model), which is not a no: the host says so, and the model may try again in a moment.
 */
export type AskedAnswer = boolean | "unchecked";

/**
 * The person's reminders as a turn's commands reach them. Setting and cancelling are for the person's own live turn, and not once it met outside
 * content, a few a turn; reading is open to any turn of the conversation. A reminder runs no model and no command.
 */
export interface ReminderBook {
  add(draft: ReminderDraft): Promise<ReminderAdded>;
  /** The active reminders, soonest first; "unavailable" when they can't be read (no keys). */
  list(): Promise<readonly ReminderLine[] | "unavailable">;
  /** The one-time reminders that fired in the last `FIRED_KEPT_MS` (the client protocol's), the latest first; "unavailable" when they can't be read. Absent where the host keeps none. */
  fired?(): Promise<readonly FiredReminderLine[] | "unavailable">;
  cancel(id: string): Promise<"cancelled" | "unknown" | "not_allowed" | "not_asked" | "unchecked" | "unavailable">;
  /** The active reminder `id` made what `draft` says, in place, under its own id. Absent where the host changes none. */
  change?(id: string, draft: ReminderEdit): Promise<ReminderChanged>;
}

/**
 * How adding to the person's to-do list ended: written; already there to do; the list or this turn's share is full; `not_allowed` in work that is not a turn
 * answering the person's own message; `not_asked`, where the check of who asked found they did not ask for this item; or `unchecked`, where it gave no answer.
 */
export type TodoAdded = "added" | "present" | "full" | "limit" | "not_allowed" | "not_asked" | "unchecked" | "unavailable";

/**
 * How ticking an item of the to-do list ended: `done`, it is now in the state asked for; `already`, it was; `unknown`, no item has that id; `first_step`,
 * the id is one of the app's own first steps, which the person ticks on their Tasks themselves; or as for adding, `not_allowed` outside a turn answering the
 * person's own message, `not_asked` where the check of who asked found they did not ask.
 */
export type TodoTicked = "done" | "already" | "unknown" | "first_step" | "not_allowed" | "not_asked" | "unchecked" | "unavailable";

/**
 * The work ledger as a command reaches it. Each call answers in the words the model is told, or throws a `CommandError` that says why not (a task writing,
 * an id that is not in the ledger, a hold set after outside words were read). The ids are the ledger's own (`a3` an ask, `h1` a hold) and a task's.
 */
export interface WorkLedger {
  /**
   * The rows as words, within the command's output limit, and whether they hold words that came from outside (a row marked `outside`, or a task's own words):
   * the command then marks whoever reads them, as `schedule list` does (`outsideRead`). The board that follows each message holds none of those words, so this is
   * the one way they reach a turn or a task.
   */
  show(query: {
    readonly closed?: boolean;
    readonly find?: string;
    readonly id?: string;
    readonly all?: boolean;
  }): Promise<{ readonly text: string; readonly outside: boolean }>;
  /**
   * Files each of `say` as an ask, linking them to the task `lane` when it is given. Each ask's id, in order. Every write that carries words names, with
   * `from`, the rows whose words it builds on: deleting a message those came from takes this with it (client protocol, rule 1035).
   */
  ask(input: { readonly say: readonly string[]; readonly lane?: string; readonly from?: readonly string[] }): Promise<string>;
  /** Closes an ask, a hold or a task's question (q1) as `status` (done when left out), with the outcome in a few words. */
  close(input: {
    readonly id: string;
    readonly status?: "done" | "answered" | "dropped";
    readonly outcome?: string;
    readonly from?: readonly string[];
  }): Promise<string>;
  /** Notes that they asked ask `id` again, which is no new ask and no new task; `add` is what they added or changed, kept with it. */
  again(input: { readonly id: string; readonly add?: string; readonly from?: readonly string[] }): Promise<string>;
  /**
   * Sets a hold: when `until` is so, do `todo` (the `--then` flag); `after` is a task whose good end makes it due, `wake` an instant (ms) at which it falls due and
   * the chat is woken for it (`--in`, `--at`; never with `after`).
   */
  hold(input: {
    readonly until: string;
    readonly todo: string;
    readonly after?: string;
    readonly wake?: number;
    readonly ask?: string;
    readonly from?: readonly string[];
  }): Promise<string>;
  /** Tells the ledger what a task is for and what it owns, and which asks it carries. */
  lane(input: {
    readonly id: string;
    readonly ask?: readonly string[];
    readonly scope?: string;
    readonly repo?: string;
    readonly files?: readonly string[];
    /** Your own note on the lane: what you told it, what it found, what is left. Replaces the last. */
    readonly note?: string;
    readonly from?: readonly string[];
  }): Promise<string>;
  /** Your note on lane `id` as a peek shows it after the lane's state; none when it has no note or is not in view. */
  noteOf?(id: string): Promise<string | undefined>;
  /** Deletes every row of the ledger, at the person's word. */
  clear(): Promise<string>;
}

/** A contact as the person sees them in their own list: never their account, label, birthday or picture, or whether they are muted, moved or were heard from. */
export interface Contact {
  /** The id of the person's own record of them. */
  readonly id: string;
  /** The name the contact wrote on their card; absent while no card of theirs came. */
  readonly name?: string;
  /** The title of the Mepedia page the person linked to them. */
  readonly page?: string;
  /** Their keys changed: nothing passes until the two link again. */
  readonly changed?: true;
}

/** An item with words between the person and a contact, as its card holds it. The words are the contact's in one that came, and in the answer to one that was sent. */
export interface ContactItem {
  readonly id: string;
  readonly way: "in" | "out";
  readonly kind: "request" | "ask";
  readonly at: number;
  readonly state: "open" | "sending" | "sent" | "answered" | "expired" | "withdrawn" | "closed" | "failed";
  /** The contact's name; absent for someone who is no contact any more. */
  readonly name?: string;
  /** Absent where the card shows none: it was taken back, or it can't be read. */
  readonly text?: string;
  /** What the contact answered to one that was sent. */
  readonly answer?: { readonly text: string } | { readonly did: "on_it" | "seen" };
}

/** Why nothing was kept for a contact: the people spec's rule 66, and `locked`, no key being held to write it with. */
export type ContactRefusal =
  | "not_available"
  | "restricted"
  | "terms_required"
  | "no_contact"
  | "contact_moved"
  | "contact_changed"
  | "too_large"
  | "malformed_text"
  | "locked";

/** What taking an item back came to: `before` it left, `after` it did and the contact is told, or `untold` where nothing could be sent to them. */
export type TakenBack =
  | { readonly ok: true; readonly left: "before" | "after" | "untold"; readonly name?: string }
  | { readonly ok: false; readonly code: "locked" | "unknown" }
  | { readonly ok: false; readonly code: "closed"; readonly state: ContactItem["state"] };

/**
 * The person's contacts as this work reaches them. Reading `items` is reading what other people wrote: the host marks the work as private with it, keeps nothing of
 * the result, and leaves the rest of the work out of a diagnostic trace. It answers a contact's card with nothing: that is the person's own tap.
 */
export interface People {
  /** Whether this deployment takes items to another person's Sylo at all. */
  sends(): boolean;
  /** Undefined when no key that opens them is held, or they can't be read now. */
  contacts(): Promise<readonly Contact[] | undefined>;
  /**
   * Whether this work has read outside content, has it in view, or was started by work that had, or that can't be read: a message to a contact then waits for the
   * person's yes (rule 280). Nothing else reads it.
   */
  asksFirst(): boolean;
  /** Why `keep` would keep nothing for this item now; undefined when it would keep it. */
  refuses(item: { readonly kind: "request" | "ask"; readonly contact: string; readonly text: string }): Promise<ContactRefusal | undefined>;
  /** Keeps an item for the contact `id`, to go out when the person's phone next lets it. */
  keep(item: {
    readonly kind: "request" | "ask";
    readonly contact: string;
    readonly text: string;
  }): Promise<{ readonly ok: true; readonly id: string } | { readonly ok: false; readonly code: ContactRefusal }>;
  /** Newest first: what came, of `contact` alone when given, or of it only what waits for the person; and with `sent` what the person sent too. */
  items(asked: { readonly contact?: string; readonly open: boolean; readonly sent: boolean }): Promise<readonly ContactItem[] | undefined>;
  takeBack(id: string): Promise<TakenBack>;
}

/**
 * The person's To Do as their Tasks shows it, and the items among it that your Sylo may write. Writing is for items with a title the person or your Sylo wrote;
 * the app's own first steps (and the person's renames of them) are theirs to tick. What is read is the whole of To Do, made by the one function their Tasks
 * screen is drawn with (`toDoOf`): the reminders, the items and the first steps, in the screen's order, under the screen's count.
 */
export interface TodoBook {
  /**
   * Adds an item to do, on top; `present` when an item to do already has that title, and nothing then changes. `source` says where it came from when it is not
   * this work's own (a Hub app's tool: the host makes it, never the app); the same gates hold.
   */
  add(title: string, source?: WorkSource): Promise<TodoAdded>;
  /**
   * Their To Do as Tasks shows it, made of the `reminders` given (the active ones, soonest first, which the reminder book reads) and the list this book
   * keeps; "unavailable" when the list can't be read.
   */
  toDo(reminders: readonly ReminderLine[]): Promise<ToDo | "unavailable">;
  /** Ticks the titled item `id` off (`done`) or back to do (not `done`), as the person's chat does (`by: "chat"`); a state it is in already changes nothing. */
  tick(id: string, done: boolean): Promise<TodoTicked>;
  /**
   * Takes the titled item `id` off the list, as the person's chat asks: it leaves To Do and Done and is kept, and `tick` with `done` false puts it back. Ends as a
   * tick does (`already`: it is off the list already). The app's first steps are never taken off.
   */
  remove(id: string): Promise<TodoTicked>;
  /** The items taken off the list by the chat, newest first, for `undo` to find by their words. */
  removed?(): Promise<readonly { readonly id: string; readonly title: string; readonly addedBy?: `a-${string}`; readonly fromRequest?: true }[]>;
  /** `sylo todo list` read the whole of To Do for the person: the host draws it as a card under the reply (client protocol, rule 1011), from the same `read`. Answers whether a card is drawn: a run that is not the person's own turn draws none, so its reply must state the rows itself. */
  listed?(read: ToDo): Promise<boolean>;
}

/**
 * How a request to the person's devices ended (the client protocol, rule 820): `done`, the device wrote it after the person's own check;
 * `declined`, their no; `expired`, no answer in time; `closed`, the work that asked ended first; `failed`, a level their yes couldn't set;
 * `busy`, another request is open; `unconfirmable`, no device connected could check it is them.
 */
export type VaultEnd = "done" | "declined" | "expired" | "closed" | "failed" | "busy" | "unconfirmable";

/** One of the person's devices with the Sylo app, as they call it: `device` where which kind isn't known. */
export type VaultDevice = "phone" | "computer" | "device";

/**
 * A request that couldn't open on the device the person wrote from (the client protocol, rule 824), told to them as it is: `openedOn`, where it
 * opened instead for them to finish there, or `none`; `reason`, why not where they wrote: `web`, a browser, which keeps none of their keys;
 * `old_app`, the app on `from` is too old for it; `no_check`, the app on `from` (a computer) can't check it is them yet; `no_device`, none of their
 * devices is connected; `opened`, the turn is told as soon as the form is open on the device they wrote from, and finishes nothing. `sent` when their phone wasn't connected and was sent it as a notification.
 */
export interface VaultAway {
  readonly openedOn: VaultDevice | "none";
  readonly reason: "web" | "old_app" | "no_check" | "no_device" | "opened" | "none_can_confirm";
  readonly from?: VaultDevice;
  readonly sent?: true;
  /** The request is a card that waits a day on their device, and the task that asked is parked on it; how it ends comes back to the task as its next message. */
  readonly parked?: true;
}

/**
 * Your Sylo's requests to change what only the person's devices write (rules 163 to 165). The ask names nothing secret, and what comes back is how
 * it ended, or where it went instead of the device they wrote from: never a password, a number, or whether the vault held anything for the site.
 * `not_allowed` outside a turn answering the person's own message, or once that turn met outside content.
 */
export interface VaultRequests {
  ask(ask: VaultAsk, signal?: AbortSignal): Promise<VaultEnd | VaultAway>;
  /**
   * Whether your Sylo already made and kept a login for `site` (a host the person's words or a task named), so that Add a login for it has nothing to add: the task that
   * made the account keeps its login itself. State, never the words of a message. Absent where the host makes no logins.
   */
  keeps?(site: string): boolean;
}

/** One message found by `MemorySearch`: where it is, who wrote it, when, and its words (cut short). Content: `excerpt`. */
export interface ChatMatch {
  /** The message's place in the conversation: what a link to it names. */
  readonly seq: number;
  /** The side chat it is in; absent for the main chat. */
  readonly thread?: string;
  readonly at: number;
  readonly from: "person" | "sylo";
  readonly excerpt: string;
  /** `range` for a message of the person's that only the days asked for brought in. */
  readonly how: "meaning" | "words" | "both" | "range";
}

/**
 * The days a search is limited to, as the person's days: `from` and `to` are `YYYY-MM-DD` and inclusive, either absent for no limit on that side, and
 * `fromAt` and `beforeAt` are the same span as instants (the first moment of `from`, and the first moment after `to`) in the person's time zone.
 */
export interface DateRange {
  readonly from?: string;
  readonly to?: string;
  readonly fromAt: number;
  readonly beforeAt: number;
}

/** The spans a Journal summary covers: a finished day, the week (by its Monday), the month and the year. */
export type JournalPeriodKind = "day" | "week" | "month" | "year";

/** Where a Journal item came from, as much of the work's source as opens its full record: what a reader says to open it, and nothing else. */
export interface JournalSource {
  /** `chat`, `tasks`, `routine`, `remote`, `import`, `call`, or `a-` and a hub app's id. */
  readonly app: string;
  readonly thread?: string;
  /** For the conversation, the person's message the work answered. */
  readonly seq?: number;
  /** The task that did the work. */
  readonly run?: string;
  readonly routine?: string;
  /** For Remote, the coding session. */
  readonly session?: string;
}

/**
 * One item of the person's Journal as `sylo journal` and `sylo note search` show it: one unit of work, what they asked and what came of it. Content: `ask`
 * and `done` hold the person's own words and what the work found, never an instruction.
 */
export interface JournalLine {
  /** `i` and its number; what `sylo journal` and a search both name an item by. */
  readonly id: string;
  /** The person's day it falls on, `YYYY-MM-DD`. */
  readonly day: string;
  /** When it last changed. */
  readonly at: number;
  /** What the person reads as where it came from: Chat, a task, Remote, a hub app's own name. */
  readonly app: string;
  /** The project or topic when the work said one. */
  readonly label?: string;
  readonly ask: string;
  /** What came of it; absent while nothing is done. */
  readonly done?: string;
  readonly state: "done" | "in_progress" | "waiting" | "failed";
  /** How many times the same routine or action happened in the day. */
  readonly n: number;
  readonly source?: JournalSource;
}

/** One summary of a span of days, as the Journal keeps it for a finished one. Content. */
export interface JournalSummary {
  readonly kind: JournalPeriodKind;
  readonly key: string;
  readonly headline: string;
  readonly bullets: readonly string[];
  readonly stillOpen: readonly string[];
  /** An item came for a day it covers after it was made. */
  readonly stale: boolean;
}

/** One hit of a search of the Journal: an item or a period's summary, and how the search found it. */
export type JournalMatch =
  | { readonly kind: "item"; readonly item: JournalLine; readonly how: "meaning" | "words" | "both" | "range" }
  | { readonly kind: "summary"; readonly summary: JournalSummary; readonly how: "meaning" | "words" | "both" };

/** What a listing of Journal items holds: the page, and whether more follow it. */
export interface JournalListing {
  /** Newest first. */
  readonly items: readonly JournalLine[];
  /** True when more items of the days follow the ones listed. */
  readonly more: boolean;
  /** True when the listing stopped looking, so older items of the days may not show. */
  readonly cut?: boolean;
}

/**
 * The person's Journal for one turn or run: a gate sits in front of it, the same as the chat search's (the commands spec): only the person's own live
 * turn, and a task of theirs that is not in a browser, until outside content was read. Failures are `CommandError`s.
 */
export interface JournalBook {
  /** The items in the days from `from` to `to` (inclusive), newest first, after `skip` of them, at most `limit`; only those of `app` when it is named. */
  list(
    input: { readonly from: string; readonly to: string; readonly app?: string; readonly limit: number; readonly skip: number },
    signal: AbortSignal,
  ): Promise<JournalListing>;
  /** The summary kept for a span, if one was made. */
  summary(kind: JournalPeriodKind, key: string, signal: AbortSignal): Promise<JournalSummary | undefined>;
  /** One day as `sylo journal day` shows it: the items, and the day's summary when it starts from the first (`skip` 0). One read, so one ask of the gate. */
  day(
    input: { readonly day: string; readonly limit: number; readonly skip: number },
    signal: AbortSignal,
  ): Promise<{ readonly listing: JournalListing; readonly summary?: JournalSummary | undefined }>;
}

export interface MemoryMatches {
  /** The notes found, best first, the sensitive ones only where this work may read them. */
  readonly notes: readonly Note[];
  readonly chats: readonly ChatMatch[];
  /** The Journal's items and summaries found, best first; absent when the Journal was not searched. */
  readonly journal?: readonly JournalMatch[];
  /** True when the meaning of the query could not be compared, so only its words were. */
  readonly wordsOnly: boolean;
  /** True while older messages are still being taken in, so one may not show yet. */
  readonly behind: boolean;
  /** True when the chats and the Journal were left out because this work may not read them: only the notes were searched. */
  readonly chatsSkipped?: boolean;
  /** With a range: how many notes it holds in all, and how many of the person's messages and Journal items, whether or not the lists above show them. */
  readonly inRange?: { readonly notes: number; readonly chats: number; readonly journal?: number };
  /** Without a range: how many notes and messages hold all of the query's words, when more than the lists show. Absent when that is not more, or may not be told. */
  readonly crowd?: { readonly notes: number; readonly chats: number };
}

/** What `sylo note search` reads when it finds by meaning: the notes and every message of every chat, nearest to a query first. Failures are `CommandError`s. */
export interface MemorySearch {
  search(
    input: {
      readonly query: string;
      readonly sources: "all" | "notes" | "chats" | "journal";
      /** The most notes. */
      readonly limit: number;
      /** The most messages. */
      readonly chatLimit: number;
      /** The most Journal items and summaries. */
      readonly journalLimit: number;
      /**
       * Only what was said in these days. Every note and message in them is eligible whatever the words: the query puts the best match first, and the
       * rest follow newest first. Absent, the search is by the query alone.
       */
      readonly range?: DateRange;
    },
    signal: AbortSignal,
  ): Promise<MemoryMatches>;
  /**
   * The write-time reconcile (`sylo note add`): the live notes this work may read that stand within the restated-fact cosine band of `text` in meaning, newest first, at
   * most `limit`; none when its meaning can't be compared just now. Absent where a host has no index of meaning, and the command then goes by subject and topic alone.
   */
  near?(text: string, limit: number, signal: AbortSignal): Promise<readonly Note[]>;
}

export interface Clock {
  /** Milliseconds since the Unix epoch. */
  now(): number;
  /** The person's time zone by its IANA name: the one they said they live in, else the last one a device reported; none when neither is known. */
  zone?(): string | undefined;
  /** Keeps `zone` as the zone the person said they live in, sealed with their other words; false where it can't be kept now. Absent: nothing keeps one here. */
  keep?(zone: string): boolean;
  /** The person's units for temperature, rain and wind, from the locale their device reported; none when none has. */
  units?(): "metric" | "imperial" | undefined;
}

/** Which of core memory's two lists: `user` is who the person is, `memory` your Sylo's own working notes. */
export type CoreMemoryTarget = "memory" | "user";

/** One change to a list of core memory: `patch` replaces the one span `oldText` inside its entry with `content`; `remove` drops the entry `oldText` selects. */
export interface CoreMemoryOp {
  readonly action: "add" | "patch" | "remove";
  readonly content?: string;
  readonly oldText?: string;
}

/** One list as it stands: how full it is ("54% — 742/1,375 chars") and its entries. */
export interface CoreMemoryList {
  readonly usage: string;
  readonly entries: readonly string[];
}

/** Why core memory answered nothing or wrote nothing, as a code; `operation` counts from 1 and `over` is in characters, where the code has them. */
export interface CoreMemoryRefused {
  readonly refused: string;
  readonly operation?: number;
  readonly over?: number;
  readonly usage?: string;
  /** The id of the pattern a blocked entry matched: a fixed name of ours, never the entry's words. */
  readonly pattern?: string;
  /** For a write the list has no room for: the list as it stands, so the next write can make room in one call. Content. */
  readonly entries?: readonly string[];
}

/** An entry the review of core memory took out or rewrote, kept for thirty days so it can be put back. Content. */
export interface CoreMemoryRemoved {
  readonly target: CoreMemoryTarget;
  readonly text: string;
  /** The day it went, as YYYY-MM-DD. */
  readonly day: string;
}

export interface CoreMemoryWritten {
  readonly usage: string;
  readonly entries: number;
  readonly changed: boolean;
  /** The whole entries the write took out, and each entry a patch read with what it left. Content. */
  readonly removed: readonly string[];
  readonly patched: readonly { readonly before: string; readonly after: string }[];
}

/** How a change to a made skill ended: fixed words, never anything of a skill. `not_here` and `outside` are the host's refusals of the work that asked. */
export type LearnedSkillsDone = "done" | "none" | "taken" | "refused" | "unavailable" | "unread" | "not_here" | "outside";

/** The made skills as `sylo skill made` lists them. Content: titles and lines of the person's skills. */
export interface LearnedSkillsList {
  readonly made: readonly {
    readonly id: string;
    readonly title: string;
    readonly by: "review" | "turn";
    readonly pinned: boolean;
    readonly stale: boolean;
    readonly reads: number;
    /** When each version kept to go back to was replaced, newest first (`sylo skill back --version 1` is the first). Empty when none is kept. */
    readonly versions: readonly number[];
    /** It holds words from outside: a command that prints its title marks the work as having read some. */
    readonly outside?: boolean;
  }[];
  readonly archived: readonly { readonly id: string; readonly title: string; readonly at: number }[];
  readonly suggested: readonly { readonly id: string; readonly title: string; readonly subtitle: string; readonly at: number }[];
}

/** The made skills as commands reach them: a host builds it for each work, and refuses a change from any work but a turn the person's own message started. */
export interface LearnedSkillsBook {
  made(): Promise<LearnedSkillsList | { readonly refused: "unavailable" }>;
  /** The rewrite that waits for a skill, as it would be written, beside the skill as it stands: what is read before it is accepted. Content: both texts. */
  proposed(id: string): Promise<{ readonly title: string; readonly text: string; readonly now: string } | { readonly refused: "none" | "unavailable" }>;
  restore(id: string): Promise<LearnedSkillsDone>;
  pin(id: string, on: boolean): Promise<LearnedSkillsDone>;
  accept(id: string): Promise<LearnedSkillsDone>;
  dismiss(id: string): Promise<LearnedSkillsDone>;
  /** Back to the kept version `version` (1, the newest, when absent), keeping the one it replaces as the newest. */
  back(id: string, version?: number): Promise<LearnedSkillsDone>;
}

/** Core memory as commands reach it: a host builds it for each work. Content: every entry. */
export interface CoreMemoryBook {
  show(): Promise<(Readonly<Record<CoreMemoryTarget, CoreMemoryList>> & { readonly removed?: readonly CoreMemoryRemoved[] }) | CoreMemoryRefused>;
  /** Has the review read the conversation since its last pass soon, where it would wait for its turns. Absent where a host offers none. */
  review?(): Promise<{ readonly due: true } | CoreMemoryRefused>;
  /** Applies the operations to one list in the order given, all or nothing against the list's size once all are applied. */
  write(target: CoreMemoryTarget, operations: readonly CoreMemoryOp[]): Promise<CoreMemoryWritten | CoreMemoryRefused>;
}

/** The part of the person's store that handlers reach. The loop's store meets it by shape; a namespace adds only the part it needs. */
export interface ContextStore {
  readonly notes: NoteStore;
  /**
   * The person's Mepedia pages as commands reach them, which a host builds for each work, saying who writes: absent where it offers none,
   * and `sylo page` then says so. Not the loop's page store itself, which takes a writer from its caller.
   */
  readonly mepedia?: Pages;
  /** The person's details as commands reach them (the commands spec, rules 166 to 169): absent where a host keeps none, and `sylo details` says so. */
  readonly details?: DetailsBook;
}

/**
 * The person's details: their emails, phone numbers, addresses, names, birthday and ids, which forms and bookings ask for. A host may refuse a
 * change with a `CommandError` (outside a conversation the person is in, or while the details can't be read); a change the rules refuse comes
 * back as its code.
 */
export interface DetailsBook {
  /** Every detail kept: the person's own, and those a `for` names a person they book for. */
  list(): Promise<readonly Detail[]>;
  /** The people they book for (the client protocol, rule 1017): a name, who they are to them, and a link to their Mepedia page. */
  people(): Promise<readonly BookFor[]>;
  /** What they took away in Personal Info and have not kept again: a person, or one detail (a mark, never a value). Newest last. */
  gone(): Promise<readonly Gone[]>;
  /** The name they go by in chat, which is the person and no one else; none when they gave none. */
  goesBy(): Promise<string | undefined>;
  /**
   * Makes one change, after the host's check of the work: in work that read nothing from outside it is made; in limited work it is made only when the person's own message states the whole of it, its value and every word beside it (a label, a country, an expiry, whom it is for), and never a removal, a primary or `other` (commands spec, rule 169). A new detail of a kind
   * they took out of Personal Info comes back `taken_out` unless `other` says it is a different one; `back` is refused in every turn, since they put back what they took out in Personal Info. A new
   * value is kept only when it came from the person: it stands in their own words (typed or dictated, never a tapped option's label), or in what they had in view
   * (Sylo's message before, its question, a message they quoted or replied to, a picture they sent) and then the host's check finds that they asked to keep it
   * (`unnamed`, `nowhere` otherwise: `unnamedDetail`, `valueSource`). A command gives no words for it.
   */
  change(change: DetailChange, flags?: { readonly back?: boolean; readonly other?: boolean }): Promise<DetailOutcome | Held | Unnamed>;
  /**
   * Keeps or changes one of the people they book for, after the same check. A person they took out comes back `taken_out` (as `change` does; a name only
   * near one they took out is let through by `other`), and a name that could be a person already kept comes back `near`, naming them, unless `other` says it
   * is someone else. A name they never said is refused unless `confirmed` says they said or confirmed it whole (a name is kept as said).
   */
  person(
    change: PersonChange,
    flags?: { readonly back?: boolean; readonly other?: boolean; readonly confirmed?: boolean },
  ): Promise<PersonOutcome | Held | Near>;
  /**
   * Keeps a detail for a person they book for who is not kept yet, or whose relation it changes, as one write: the person and the detail are checked together,
   * the whole of it, before anything is kept (limited work, `change`, and `person`, together), and kept together, so either both are or nothing is. In limited work
   * a person is never made or changed (commands spec, rule 169). `put` is the detail without its `for`, which is the person's id once they are kept.
   */
  add(
    person: Extract<PersonChange, { readonly op: "person" }>,
    put: Extract<DetailChange, { readonly op: "put" }>,
    flags?: { readonly back?: boolean; readonly other?: boolean; readonly confirmed?: boolean; readonly says?: string },
  ): Promise<AddedFor>;
}

/** What `add` came to: the person was refused (nothing is kept), or the detail was (nothing is kept either), or both are kept, with the person as kept. */
export type AddedFor =
  | { readonly stage: "person"; readonly outcome: Extract<PersonOutcome, { readonly ok: false }> | Held | Near }
  | { readonly stage: "detail"; readonly outcome: DetailOutcome | Held | Unnamed; readonly person: BookFor | undefined };

export interface Note {
  /** The store's own number for it, from 1 and never given twice. */
  readonly id: number;
  /** When it was kept, in milliseconds since the Unix epoch. */
  readonly at: number;
  /** Who wrote the words it holds now: your Sylo, the person (`you`, as their own screen says it), or an import the person brought in. */
  readonly by: "sylo" | "you" | "import";
  readonly text: string;
  /** When its words last changed; absent until they do. */
  readonly changed?: number;
  /** A short label; absent for none. */
  readonly topic?: string;
  /** 1 when first kept, and one more with each change: what `edit` is asked to match. */
  readonly version: number;
  /** Who or what it is about, the main one first: 1 to `MAX_NOTE_SUBJECTS` subjects; absent for none, never empty. */
  readonly about?: readonly NoteSubject[];
  /** Present and true for a sensitive note: the person's health, money, ids, an exact address and the like, hidden on their screens until shown. */
  readonly sensitive?: true;
  /** `short` for a note about something that stops being true soon; absent or `long` for one that lasts. */
  readonly horizon?: "short" | "long";
  /** The last day the note is current, `YYYY-MM-DD`: after it the note stays, and reads as past. */
  readonly until?: string;
  /** What kind of claim it is, as the loop's store keeps it (`preference` for a like, a dislike, a habit or a taste); absent for none. */
  readonly claim?: "preference" | "plan" | "event" | "person" | "project" | "state";
  /** Present and true for a note archived: one a newer fact replaced is kept as history, below the current one. */
  readonly faded?: true;
  /** The id of the note that took the place of an archived one; only on a note that is `faded`. */
  readonly replacedBy?: number;
  /** The local day the fact was said, `YYYY-MM-DD`; absent on a fact no pass dated. */
  readonly day?: string;
  /** The open attribute a filing gave it, in snake case (`city`); absent for none. */
  readonly key?: string;
  /** What your Sylo, or the assistant the person used before, told them, when that is what the note holds: never a fact about the person. */
  readonly told?: "suggested" | "link" | "number" | "list" | "plan";
  /** An import's source, on a note an import brought in. */
  readonly from?: string;
}

/** Who or what a note is about, and what kind of thing that is: the person's content, both. */
export interface NoteSubject {
  readonly name: string;
  readonly kind: NoteSubjectKind;
}

/** A subject the kept notes name, as the store keeps it, with how many of them name it. */
export interface SubjectInUse extends NoteSubject {
  readonly notes: number;
}

export { MAX_NOTE_SUBJECTS, MAX_SUBJECT_NAME, type NoteSubjectKind, noteSubjectKinds };

/**
 * What a note refused as already noted carries: the texts of the person's notes that hold its words, which the store throws and `sylo note add`
 * and `sylo note edit` answer as a plain result (the model reads which notes hold it; nothing failed and nothing was written).
 */
/**
 * What the notes desk throws, with no gates, for a change of a note's words it will not write: a card, bank or passport number (`card`), or a topic the person leaves out
 * (`left_out`). The codes are the one writer's own (`KeptNote`'s `refused`), so `sylo note edit` answers with the same reason and words as an add. Nothing was written.
 */
export class NoteNotKept extends Error {
  readonly why: "card" | "left_out";

  constructor(why: "card" | "left_out") {
    super(`a note change was not kept: ${why}`);
    this.name = "NoteNotKept";
    this.why = why;
  }
}

export class AlreadyNoted extends Error {
  readonly notes: readonly string[];
  /**
   * Set where the refusal names the note by its number alone (a note that is one thing already, `sameNote`, which may be a sensitive note whose words no result
   * may carry): the whole sentence the result says, with no note's words in it. Then `notes` is empty.
   */
  readonly said: string | undefined;

  constructor(notes: readonly string[], said?: string) {
    super("already noted");
    this.name = "AlreadyNoted";
    this.notes = notes;
    this.said = said;
  }
}

/** The most code points of one note's words a refusal quotes. */
const QUOTED_NOTE_POINTS = 160;

/** The notes a refusal names, each in double quotes on one line (JSON), cut at a length: `"You work at Lumen." and "You live in Porto."`. */
export function quotedNotes(error: AlreadyNoted): string {
  return error.notes
    .map((text) => {
      const points = Array.from(text.replaceAll(/\s+/gu, " ").trim());
      return JSON.stringify(points.length > QUOTED_NOTE_POINTS ? `${points.slice(0, QUOTED_NOTE_POINTS).join("")}...` : points.join(""));
    })
    .join(" and ");
}

/** What the refusal says in words, naming the notes that hold the words: `That's already in your notes as: "...". Nothing was saved.` */
export function alreadyNotedAs(error: AlreadyNoted): string {
  if (error.said !== undefined) {
    return error.said;
  }
  return `That's already in your notes as: ${quotedNotes(error)}. Nothing was saved.`;
}

/**
 * What to change of a note: each member named replaces the one kept, an empty `topic` takes the topic away, and an empty `about` every
 * subject. `about` replaces the subjects whole.
 */
export interface NoteChange {
  /** The mark alone comes off. The host takes it off only where the person's own words ask for it, and refuses it with any other member. */
  readonly sensitive?: false;
  readonly text?: string;
  readonly topic?: string;
  readonly about?: readonly NoteSubject[];
  /** With `replacedBy` and `until`: archives the note as history behind the one that replaced it, `sylo note add --replaces`'s whole change. */
  readonly faded?: true;
  readonly replacedBy?: number;
  readonly until?: string;
}

/**
 * What the model reads when the store refuses a note's subjects (docs/specs/commands/v1.md, rule 59): one fixed sentence for each kind
 * of refusal, by the store's code, under `invalid_flag_value`. None holds a name or a kind, of the note or of any other.
 */
export const SUBJECT_REFUSALS: Readonly<Record<SubjectRefusal, Omit<ModelError, "code">>> = Object.freeze({
  about_malformed: { message: "A subject is a kind and a name, such as person:Ana." },
  about_too_many: { message: `A note is about at most ${MAX_NOTE_SUBJECTS} subjects: give the main one first.` },
  about_kind: { message: `A subject's kind is one of: ${noteSubjectKinds.join(", ")}.` },
  about_name_empty: { message: "A subject needs a name after its kind, such as person:Ana." },
  about_name_too_long: { message: `A subject's name is one line of at most ${MAX_SUBJECT_NAME} characters.` },
  about_name_not_one_line: { message: `A subject's name is one line of at most ${MAX_SUBJECT_NAME} characters.` },
  about_name_not_text: { message: `A subject's name is one line of at most ${MAX_SUBJECT_NAME} characters.` },
  about_you: {
    message: "A subject is never the person themselves: every note is about them already.",
    hint: "Name someone or something else, or leave --about out.",
  },
  about_twice: { message: "A note names each subject once.", hint: "Names that differ only in case or spacing are one subject." },
});

/** The store's codes for a note's subjects it refuses. */
export type SubjectRefusal =
  | "about_malformed"
  | "about_too_many"
  | "about_kind"
  | "about_name_empty"
  | "about_name_too_long"
  | "about_name_not_one_line"
  | "about_name_not_text"
  | "about_you"
  | "about_twice";

/**
 * What became of an edit. `done`: the note as it is now, with `was`, the note before, unless nothing differed and nothing changed. `changed`:
 * its version wasn't the one expected, so nothing changed, and `note` is the note as it is. `gone`: it was removed, or never was.
 */
export type NoteEdit =
  | { readonly outcome: "done"; readonly note: Note; readonly was?: Note }
  | { readonly outcome: "changed"; readonly note: Note }
  | { readonly outcome: "gone" };

/**
 * What became of a removal of notes as they were seen. `done`: each one kept was at the version named and is removed. `changed`: one or more
 * were kept at another version, so none was removed, and `notes` are those, as they are.
 */
export type NoteRemoval =
  | {
      readonly outcome: "done";
      readonly removed: readonly RemovedNote[];
      /** Set where the host also kept the turns the notes were said in, so those chats come up in no search, Journal read or sweep: `remove` may say so. */
      readonly unsaid?: true;
    }
  | { readonly outcome: "changed"; readonly notes: readonly Note[] };

/** A note that was removed: its id, the version its removal took, and the note as it was, handed back once. */
export interface RemovedNote {
  readonly id: number;
  readonly version: number;
  readonly was?: Note;
}

/**
 * The person's notes as handlers reach them: part of the loop store's own shape, so the loop's store serves as it is. Lists are newest first.
 * A handler names one note at a time by its id; nothing here removes an import's notes or every note. A host hands a store that refuses `edit`
 * and `removeSeen` to anything but a turn of the conversation (docs/specs/commands/v1.md, rules 51 and 52).
 */
/** What the writer made of a note's words: the fact in the one voice, or why it is none. `text` is the fact as the notes read it (the person's name in place of the stored token); `token` is handed to the store as it is (the notes desk checks it). */
export type KeptNote =
  | {
      readonly text: string;
      readonly sensitive: boolean;
      readonly both?: true;
      readonly reinforces?: number;
      readonly corrected?: true;
      /** The words the note held before a correction changed it, as the notes read them. */
      readonly was?: string;
      readonly token: unknown;
    }
  | { readonly refused: string };

export type NoteKeeper = (text: string, sensitive: boolean) => Promise<KeptNote>;

export interface NoteStore {
  /**
   * Whether this work may read a sensitive note: true in a turn of the person's own conversation and in a task they started, absent or false
   * in a routine's run, a proactive run and anywhere else. The host that builds the store says it, and its `list`, `search` and `subjects`
   * leave sensitive notes out unless it is true; the commands drop any they are still handed, so a store that forgot loses nothing here.
   */
  readonly readsSensitive?: boolean;
  /**
   * Keeps a note under the next id, from 1, as your Sylo's own; `at` comes from the context's clock. A subject another kept note names is
   * kept with that note's spelling and kind: the note answered says what was kept. With `sensitive` the note is kept sensitive; the store
   * marks one sensitive on its own as well when its words are about health, money or the like.
   */
  add(
    text: string,
    at: number,
    origin?: {
      /** What `NoteKeeper` returned as its `token`. */
      readonly kept?: unknown;
      readonly topic?: string;
      readonly about?: readonly NoteSubject[];
      readonly sensitive?: boolean;
      /** How much the fact matters, 0 to 1 in hundredths: the model's guess, which the person's own word replaces. Absent, the store's default. */
      readonly importance?: number;
      /** `short` for a note about something that stops being true soon, and the last day it holds, `YYYY-MM-DD` (a day alone says short too). */
      readonly horizon?: "short";
      readonly until?: string;
      /** The id of the note this one replaces (`sylo note add --replaces`): a host that refuses a note that says what a live one does leaves that one out; the store keeps nothing of it. */
      readonly replaces?: number;
      /** With `replaces`: the version of that note the command read, which asks the host to retire it in the step that keeps this note (and to refuse the add whole when it cannot). */
      readonly replacesVersion?: number;
      /** The person's own words asked for this note, so a note that merely looks like a live one is kept; only words a live note holds exactly are not written again. */
      readonly asked?: true;
      /** With `asked`: told the number of a live note the new one may be the same thing as, when the host kept the new note beside it (a number alone, never its words). */
      readonly near?: (id: number) => void;
    },
  ): Promise<Note>;
  /** The notes below the id `before` when given, then past `offset` of them, at most `limit`. */
  /** `withTold`: told notes (what your Sylo said) too, which every other list leaves out. */
  list(page: {
    readonly limit: number;
    readonly offset: number;
    readonly before?: number;
    readonly leaveOutFaded?: boolean;
    readonly withTold?: boolean;
  }): Promise<readonly Note[]>;
  /**
   * At most `limit` notes whose text, or the name of one of whose subjects, holds a word of `query` (words apart, ignoring case, accents and little
   * words, as `note-search` reads them): those holding the most words first, then those that matter more, then the more recent.
   */
  search(query: string, limit: number): Promise<readonly Note[]>;
  /** The subjects the kept notes name, each once, with how many name it: those most named first, then by their compared names. */
  subjects(options?: { readonly withSensitive?: boolean }): Promise<readonly SubjectInUse[]>;
  /**
   * Changes a note's words, topic, subjects or any of them when its version is `expectedVersion`, in one step. The new words are your
   * Sylo's (`by`), from `at`; only the new words are kept. A topic or subjects alone leave who wrote the words.
   */
  edit(id: number, expectedVersion: number, change: NoteChange, at: number, by: "sylo"): Promise<NoteEdit>;
  /**
   * Removes the notes `seen` names when every one of them that is kept is at the version named for it, in one step: all of them or, when
   * one is at another version, none, and those are answered as they are. One already removed, or never kept, is left out.
   */
  removeSeen(seen: readonly { readonly id: number; readonly version: number }[], at: number): Promise<NoteRemoval>;
}

/**
 * One of the person's Mepedia pages as a command reads it: one subject's article, in the grammar of `@sylo/mepedia`. Content: `address`,
 * `title`, `article` and `pins`. Its facts, links and sections are read from the article; nothing else of a page is written.
 */
export interface KeptPage {
  /** The store's own random id for it. */
  readonly id: string;
  /** `kind/slug`: what `sylo page list` shows and `--page` takes; `person/you` for the person's own. */
  readonly address: string;
  /** The subject's spelling as the kept notes have it; `You` for the person's own. */
  readonly title: string;
  readonly article: string;
  /** 1 when made, one more with each change: what a write is asked to match. */
  readonly version: number;
  /** Who wrote it last: your Sylo, the person (`you`, as their own screen says it), or an import. */
  readonly by: "sylo" | "you" | "import";
  /** When it last changed. */
  readonly at: number;
  /** What the person's own edits hold against a write that isn't theirs: `fact:<predicate>`, `link:<relation> <type/slug>`, `lead`, `section:<title>`. */
  readonly pins: readonly string[];
  /** How many writes were held to a pin: a count, and nothing of what they proposed. */
  readonly conflicts: number;
}

/** Which page a write is for: one kept, by its id, or a subject's (or the person's, `you`), which is made when it has none. */
export type PageTarget = { readonly id: string } | { readonly subject: NoteSubject | "you" };

/** A place a write was held to the person's pins: the predicate, `relation type/slug`, or the section's title (empty for the lead). */
export interface PageHeld {
  readonly kind: "fact" | "link" | "section";
  readonly key: string;
}

/**
 * What became of a write. `done`: the page as it is now, with where the pins held it and whether it is long; a write that comes to what
 * the page says already answers `done` at the version it was. `changed`: its version wasn't the one expected, and nothing changed. `gone`:
 * no such page.
 */
export type PageWritten =
  | { readonly outcome: "done"; readonly page: KeptPage; readonly held: readonly PageHeld[]; readonly long: boolean }
  | { readonly outcome: "changed"; readonly page: KeptPage }
  | { readonly outcome: "gone" };

/** What became of a removal: done at the version it took, `changed` as a write's, or `gone`. */
export type PageForgotten =
  | { readonly outcome: "done"; readonly id: string; readonly version: number }
  | { readonly outcome: "changed"; readonly page: KeptPage }
  | { readonly outcome: "gone" };

/**
 * The person's pages as commands reach them (docs/specs/commands/v1.md, rules 64 to 71). Who writes is the host's to say, never a
 * handler's: your Sylo, the person's own word only in a turn of theirs. A host hands a store that refuses `write` and `remove` to anything
 * but a turn of the conversation the person is in, counting each against the turn's few it shares with notes (rule 65), and throws
 * `PageWriteRefused` for what the store's gate refuses.
 */
export interface Pages {
  /** A page kept now, by its id or its address; undefined for none. */
  get(which: { readonly id: string } | { readonly address: string }): Promise<KeptPage | undefined>;
  /** The pages most recently changed first, those after `before` when given, at most `limit`. */
  list(page: { readonly limit: number; readonly before?: { readonly at: number; readonly id: string } }): Promise<readonly KeptPage[]>;
  /** Writes `article` as the page's whole article when it is at `expectedVersion` (0 for a subject's page not made yet), through the store's gate. */
  write(target: PageTarget, article: string, expectedVersion: number, at: number): Promise<PageWritten>;
  /** Removes a page's article when it is at `expectedVersion`; the notes it cites stay. */
  remove(id: string, expectedVersion: number, at: number): Promise<PageForgotten>;
  /** The seq of the person's message the turn answers, only in a turn of theirs (rule 65): what `[^said]` cites. Undefined anywhere else. */
  said(): number | undefined;
}

/** The codes of what a page store's gate refuses, each said to the model in fixed words (rule 70). */
export const pageRefusalCodes = [
  "bad_author",
  "subject_malformed",
  "subject_unknown",
  "article_empty",
  "article_not_text",
  "article_too_large",
  "article_unparsed",
  "citation_malformed",
  "citation_unknown",
  "citation_foreign",
  "uncited",
  "foreign_subject",
  "remember_off",
  "left_out",
  "keeping_unavailable",
  "too_many_pins",
  "pinned",
  "pages_full",
  "locked",
] as const;
export type PageRefusalCode = (typeof pageRefusalCodes)[number];

/**
 * What a host's page store throws for a write or a removal its gate refused: nothing was kept or changed. `line` is the line of the article
 * as the write would make it, from 1, and `ref` the citation, as `n<id>` or `t<seq>`: numbers, never a word of the page.
 */
export class PageWriteRefused extends Error {
  readonly code: PageRefusalCode;
  readonly line?: number;
  readonly ref?: string;

  constructor(code: PageRefusalCode, detail: { readonly line?: number; readonly ref?: string; readonly cause?: unknown } = {}) {
    super(`a page write was refused: ${code}`, detail.cause === undefined ? undefined : { cause: detail.cause });
    this.name = "PageWriteRefused";
    this.code = code;
    if (detail.line !== undefined) {
      this.line = detail.line;
    }
    if (detail.ref !== undefined) {
      this.ref = detail.ref;
    }
  }
}

export interface SearchRequest {
  readonly query: string;
  /** The most results wanted. */
  readonly limit: number;
  /** Only results from these sites, such as example.com; any site when empty. */
  readonly sites: readonly string[];
}

/** A page a command saw, as it rides on the command's result (`Call.sources`): the address, the title, and whether the page was read or only listed by a search. Never its words. */
export interface PageNoted {
  readonly url: string;
  readonly title: string;
  readonly read: boolean;
}

/** One result as the search service gives it: outside content, which the handler cleans and caps. */
export interface SearchResult {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
}

/**
 * The host's web search. Its implementation holds whatever key it needs, so a handler gets only results; nothing that identifies the person goes
 * with a query. A failure the model should see is a thrown `CommandError` with fixed words.
 */
export interface WebSearch {
  search(request: SearchRequest, signal: AbortSignal): Promise<readonly SearchResult[]>;
}

/** One place a search found, as the model reads it: no coordinates and no distance (the client protocol, rule 1102). `handle` names it for the turn (`p1`). */
export interface PlaceHit {
  readonly handle: string;
  readonly name: string;
  /** What kind of place, such as "Wine bar". */
  readonly category?: string;
  readonly price?: string;
  readonly address: string;
  readonly hours?: string;
  readonly phone?: string;
  readonly site?: string;
}

/**
 * A search of places near an address (the `places` capability, `sylo web places`): the host resolves where `near` is (the person's own place when it is absent), asks its
 * provider, and holds what came back for the turn so that code draws the map. A place nobody could resolve is a `CommandError` the model can act on. Absent where a host has none.
 */
export interface Places {
  find(request: { readonly query: string; readonly near?: string; readonly limit: number }, signal: AbortSignal): Promise<PlacesFound>;
}

/** What a place search found, and where it searched: `near` as it was placed, and `own` when it was the person's own place because `--near` was left out. */
export interface PlacesFound {
  readonly near: string;
  readonly own: boolean;
  readonly places: readonly PlaceHit[];
}

/** A flight's status (the `flights` capability); same terms as `Places` (`NO_FLIGHTS`). */
export interface FlightStatus {
  status(flight: string, signal: AbortSignal): Promise<string>;
}

export interface ChoiceOption {
  readonly id: string;
  readonly label: string;
}

/** A question the person answers with a tap: the client protocol's `choice` card, which limits each part's length and count. */
export interface ChoiceQuestion {
  readonly title: string;
  readonly note?: string;
  readonly options: readonly ChoiceOption[];
  /** Whether the person may pick more than one option. */
  readonly multiple: boolean;
}

export interface PendingCard {
  readonly cardId: string;
  /**
   * Set when the card was already open: the same routine (schedule, reads, allowances, skills) was already asked for and waits for the person's
   * signature, so no second card was opened and this is that one. `title` is the words the open card shows, when they can be read.
   */
  readonly joined?: true;
  readonly title?: string;
  /**
   * Set when no card was opened: something already has this routine's schedule (rule 47), a new routine of this conversation that waits for a
   * signature or a routine the person keeps, and only the work that asked can say whether this is that routine or another. Each one, waiting
   * cards first and oldest first, with the words it shows when they can be read and, only where its signed fields differ from the draft's, how.
   * `cardId` is the first's id. The work asks again with `sameAs` or with `fresh`, or leaves it.
   */
  readonly alike?: readonly AlikeCard[];
  /**
   * Set when `sameAs` named a routine that is already live (a card signed since the work was told of it, or a routine the person keeps) and
   * its signed fields are the draft's: nothing was opened or joined, and the work is told so. `routine` is the routine's id.
   */
  readonly live?: { readonly routine: string; readonly title?: string };
  /** Set when no card was opened for a change because the person declined, or left unanswered, this very change within the last 7 days; `cardId` is that card's. */
  readonly declined?: true;
}

/** A card that waits, or a routine kept, at the schedule of a routine just asked for: what the work needs to tell whether it is the same routine. */
export interface AlikeCard {
  /** The card's id, or the routine's when `live`. */
  readonly id: string;
  /** Set for a routine the person keeps. */
  readonly live?: true;
  readonly title?: string;
  readonly instructions?: string;
  /** Only where its signed fields (reads, allowances, skills) differ from the draft's: what it has and what this asks for, in words. */
  readonly differs?: string;
}

export interface Cards {
  /**
   * Shows a choice card in the thread and returns at once: the answer comes later, as the person's message to the run that asked, so nothing
   * waits on a tap. A card's answer approves nothing.
   */
  ask(question: ChoiceQuestion, signal: AbortSignal): Promise<PendingCard>;
}

/** A consequential action a command proposes, with the command that carries it out once approved. */
export interface Proposal extends ProposedAction {
  readonly namespace: string;
  readonly action: string;
}

export interface PendingApproval {
  readonly cardId: string;
  /**
   * Set when the desk opened this card for a send the person had not asked to be sent (the commands spec, rule 72): the model is told it was not sent and
   * is on a card to edit and send, so it never calls it sent.
   */
  readonly notSent?: true;
  /**
   * The addresses the desk left off a reply's card because only a message's text names them (the commands spec, rule 72): the model is told, so it never says they
   * are on it. The card tells the person, who may add them with a tap.
   */
  readonly leftOff?: readonly string[];
}

/**
 * A call placed under the person's Transcendence envelope (docs/specs/commands/v1.md, rule 119): its use was recorded and its second step
 * ran, with no card; `result` is that step's result or error, limited as the action's output is.
 */
export interface PlacedAction {
  readonly placed: true;
  readonly result: string;
  /**
   * What let it go out with no card: the Transcendence envelope when absent, a routine's allowance (rule 155), a pre-approval (rule 160),
   * `transcendence`, the person's level (rule 72), or, `direct`, an action that neither reaches other people nor pays, which needs none (rule 37).
   */
  readonly under?: "routine" | "preapproval" | "transcendence" | "direct";
}

/**
 * The consequential gate (docs/specs/commands/v1.md, rules 37 to 43). Only an approval a device signed with a presence key carries an action
 * out, checked where it runs; nothing the model writes approves anything.
 */
export interface Approvals {
  /**
   * Completes and encodes the action object, keeps it sealed with its command, connection and the turn or run that asked, and opens an
   * approval card for it on the person's devices. Returns at once with the card; the outcome reaches the turn or run later. A call the
   * person's Transcendence envelope covers (rule 119, decided by `envelopeRow`) is carried out instead, its use recorded first, and no card
   * opens.
   */
  propose(proposal: Proposal, signal: AbortSignal): Promise<PendingApproval | PlacedAction>;
  /**
   * Counts one more send or delete that reaches other people or removes something and goes with no card, against the day's most (the abuse bound the
   * desk keeps for every such action). False when the day's count is spent: nothing is done then. A host whose actions the desk does not carry out (the
   * person's Mac) counts through this before it calls. Absent where no desk counts.
   */
  spend?(kind: "send" | "delete"): Promise<boolean>;
}

/** When a routine runs, as its routine intent signs it (the key release spec, rule 8): the zone, the times of day, the weekdays. */
export interface RoutineSchedule {
  /** An IANA time zone, by its own spelling. */
  readonly tz: string;
  /** Local times of day in minutes after midnight, strictly increasing. */
  readonly at: readonly number[];
  /** Local ISO weekdays, Monday 1 to Sunday 7, strictly increasing; absent, every day. Never with `dates`. */
  readonly days?: readonly number[];
  /** Local days of the month, 1 to 31 strictly increasing, then -1 (the month's last day) if at all; absent, no month rule. Never with `days`. */
  readonly dates?: readonly number[];
}

/**
 * What a routine's start refused without the person's own ask says: that it did not start, and where it can be started. It states what happened and what to tell them, so
 * the model never repeats a hand-back as fact.
 */
export const NOT_STARTED_WITHOUT_ASK =
  "Not started: a routine starts only on the person's own ask. Tell them it did not start and that Run now on the routine starts it.";

/** The scopes a routine may read (the client protocol, rule 111), in scope order. */
export const routineScopes = ["connectors", "conversation", "core", "files", "profile"] as const;
export type RoutineScope = (typeof routineScopes)[number];

/** A skill a routine keeps (the commands spec, rule 185): the Hub entry's name to show, and the SHA-256 of its body as 64 lower-case hexadecimal characters. */
export interface RoutineSkill {
  readonly name: string;
  readonly hash: string;
}

/** A routine as a command drafts it: what your Sylo calls it and does each time, kept sealed, and the schedule and scopes a device signs. */
export interface RoutineDraft {
  readonly title: string;
  readonly instructions: string;
  readonly schedule: RoutineSchedule;
  /** In scope order, `core` among them: where your Sylo keeps the routine's instructions. */
  readonly scopes: readonly RoutineScope[];
  /**
   * The consequential actions it may take without asking, which the person signs with it (docs/specs/commands/v1.md, rule 154). Absent or
   * empty, none: in a change, empty drops them and absent keeps the routine's own.
   */
  readonly allow?: readonly RoutineAllowance[];
  /**
   * The skills it keeps, by the hash of each body, which the person signs with it (rule 185; the client protocol, rule 841). Absent, none: in a change,
   * empty drops them and absent keeps the routine's own.
   */
  readonly skills?: readonly RoutineSkill[];
  /**
   * The card of a routine waiting for a signature in this conversation that this one is the same as, which the work that proposed it names (rule 47):
   * then no second card is made and this work is told that card's outcome too. Absent, a card of its own is made, whatever else is waiting.
   */
  readonly sameAs?: string;
  /**
   * The work says this is another routine than the ones that exist at the same schedule (rule 47): a card of its own is made. Absent, a call
   * while a card waits in this conversation or a routine is kept with the draft's schedule opens nothing and tells the work which, so it can say
   * which it is.
   */
  readonly fresh?: true;
  /**
   * In a change: the person's own words this turn ask for exactly this change. A change they turned down within the week is refused again only when this is
   * absent; the desk honours it only for work that has met no outside content.
   */
  readonly asked?: true;
}

/** A change to a routine: each member given replaces the one it has; what's left out stays. */
export type RoutineChange = Partial<RoutineDraft>;

/** Running, paused by the person, or stopped by your Sylo until a device's cancel arrives (the client protocol, rules 115 and 117). */
export type RoutineState = "active" | "paused" | "stopping";

/** A routine as the command line shows it. Its title, instructions, schedule and scopes are the person's content. */
export interface RoutineView {
  readonly id: string;
  readonly title: string;
  readonly instructions: string;
  readonly schedule: RoutineSchedule;
  readonly scopes: readonly RoutineScope[];
  readonly state: RoutineState;
  /** The next time it runs, while it's active. */
  readonly next?: number;
  /** When its last run ended, from the records of a deployment that keeps them; absent when none is kept or it has not run. */
  readonly lastRun?: number;
  /** When its signature ends: a device signs it again before then. */
  readonly exp: number;
  /** What its root lets it do without asking (rule 158); absent for none. */
  readonly allow?: readonly RoutineAllowance[];
}

/** A routine the person has been asked to sign and has not yet: the open card, as the command line lists it beside the routines they keep. */
export interface RoutineRequest {
  readonly cardId: string;
  readonly title: string;
  readonly instructions: string;
  readonly schedule: RoutineSchedule;
  readonly scopes: readonly RoutineScope[];
  /**
   * Set when the work that asked for it had met outside content and is not the reader: the words above are unsigned and may be an outsider's, so the
   * list that shows them marks the reader as having read outside content (the way `task peek` does).
   */
  readonly outside?: true;
}

/**
 * Routines (docs/specs/commands/v1.md, rules 47 to 49). Making or changing one opens a routine card and returns at once: only a device signs it,
 * and the outcome reaches the turn or run later. Stopping and pausing change only your Sylo's own record. Failures are `CommandError`s.
 */
export interface Routines {
  /** Opens a routine card for a new routine. */
  draft(draft: RoutineDraft, signal: AbortSignal): Promise<PendingCard>;
  /** Opens a routine card for a change to routine `id`, the same routine once signed. */
  change(id: string, change: RoutineChange, signal: AbortSignal): Promise<PendingCard>;
  /** Every routine, oldest first. */
  list(signal: AbortSignal): Promise<readonly RoutineView[]>;
  /** The new routines asked for and waiting for a signature in this conversation, oldest first (rule 47); absent where none can wait. */
  requests?(signal: AbortSignal): Promise<readonly RoutineRequest[]>;
  /** Asks for no more of routine `id` and lists it as stopping, until a device's cancel stops it for good. */
  stop(id: string, signal: AbortSignal): Promise<RoutineView>;
  /** Pauses routine `id`, or with `paused` false resumes it. */
  pause(id: string, paused: boolean, signal: AbortSignal): Promise<RoutineView>;
  /**
   * Starts a run of routine `id` now, outside its schedule, as a device's `routine_run` does (the client protocol, rules 132 to 135; the
   * commands spec, rule 77): `started`, or `running` when a run of it is already waiting or running. Only a turn of the conversation the
   * person is in has it: absent elsewhere, and `sylo schedule run` then refuses with `not_allowed`. Its other refusals are `CommandError`s.
   */
  runNow?(id: string, signal: AbortSignal): Promise<"started" | "running">;
}

/** A connection's permission levels, lowest first: each allows what the ones before it allow (the commands spec, rule 44). */
export type ConnectionLevel = "read" | "draft" | "act";

/** What a handler asks for (the commands spec, rule 45): a connection serving its namespace at the level its action needs, by label when named. */
export interface ConnectionWanted {
  readonly namespace: string;
  /** `read` for a `read` action, `draft` for `write`, `act` for `consequential`. */
  readonly level: ConnectionLevel;
  /** The label of the account to use, as the action's `--account` gave it. */
  readonly account?: string;
  /** The provider whose connection to use, where several serve the namespace with different tools (`sylo app`). */
  readonly provider?: string;
  /** The connection's id, as an approved action object names it: a second step acts through exactly the account the person approved. */
  readonly connection?: string;
}

/** A request for the provider's API, which the connection sends with the token: never one of the handler's own. */
export interface ProviderRequest {
  readonly method: string;
  /** One of the provider's API origins, then `/` and the rest. */
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  /** Text, or bytes for an upload (a mail with files is `message/rfc822`). */
  readonly body?: string | Uint8Array;
}

/**
 * What a document's bytes were read as: its words, cleaned and capped by the reader (`truncated` when it held more), or why none. The bytes are hostile and
 * the words are outside content: a handler shows them as it shows a page, never as instructions. `not_allowed_type` is a file that is no document (a
 * picture, a video, an archive), `no_text` one with no words in it (scanned pages), and the rest a file the reader could not open or would not finish.
 */
export type FileWordsRead =
  | { readonly ok: true; readonly format: string; readonly text: string; readonly pages?: number; readonly truncated: boolean }
  | { readonly ok: false; readonly code: "not_allowed_type" | "unreadable" | "no_text" | "too_complex" | "too_big" };

/** The host's document reader, as a command reaches it. */
export interface FileWords {
  /** A file's words from its bytes: the format is decided from the bytes, and `name` and `mime` count only for plain text. Never throws. */
  read(bytes: Uint8Array, name: string, mime: string): Promise<FileWordsRead>;
}

/** The provider's answer as it came, its body cut at a handler fetch's cap: outside content, never instructions. */
export interface ProviderResponse {
  readonly status: number;
  /** Lowercase names. */
  readonly headers: Readonly<Record<string, string>>;
  readonly text: string;
  readonly truncated: boolean;
}

/**
 * One of the person's connected accounts, as a handler gets it for one call: its id (which an action object's `connection` names), its provider,
 * its label and level, and a way to call the provider. The token stays inside: it is attached, renewed and kept out of every result and error.
 */
export interface ConnectedAccount {
  readonly id: string;
  readonly provider: string;
  readonly label: string;
  readonly level: ConnectionLevel;
  /** Failures are `CommandError`s; one that fails before its request left, which so changed nothing at the provider, is a `CallNotSent`. */
  call(request: ProviderRequest, signal: AbortSignal): Promise<ProviderResponse>;
  /**
   * Runs one of the connector's tools (connectors spec, rule 82), where its connector runs tools: absent where it doesn't. Failures are as
   * `call`'s; one that may have reached the app is never a `CallNotSent`.
   */
  tool?(call: AppToolCall, signal: AbortSignal): Promise<AppToolAnswer>;
  /**
   * From commands 1.154 (connectors rule 117): the app's own catalogue of tools, every one its toolkit has at the binding's version, read and
   * write, past the curated ones: those matching `query`, or the one named `slug`, each with its class from the provider's own hints and its
   * input schema. Absent where the connection has no catalogue (a home's, an MCP server's). Failures are as `call`'s.
   */
  catalog?(ask: CatalogAsk, signal: AbortSignal): Promise<readonly CatalogTool[]>;
}

/** What a catalogue read asks for: the tools whose words match `query`, or the one tool `slug` names; at most `limit`. */
export interface CatalogAsk {
  readonly query?: string;
  readonly slug?: string;
  readonly limit: number;
}

/**
 * One tool of an app's own catalogue, as the connection read it from the provider: its slug, its description (outside words, which a handler
 * cleans and cuts), its class (the provider's hints, mapped by our code, never the model's), and its arguments' JSON Schema.
 */
export interface CatalogTool {
  readonly slug: string;
  readonly summary: string;
  readonly class: ConnectionLevel;
  readonly schema: Readonly<Record<string, unknown>>;
  /**
   * Whether running it may spend money or start use that is billed (a sponsorship, a machine in the cloud, a paid model), as the connection's
   * check of the tool said, and yes where no check cleared it. No payment confirm fits such a tool, so `sylo app` runs none of them.
   */
  readonly spends: boolean;
}

/** A tool call: our own name of the tool, the toolkit version its definition was written for, and its arguments as the tool takes them. */
export interface AppToolCall {
  readonly name: string;
  readonly version: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  /**
   * From connectors 1.21: the same tool as the connector's MCP server takes it, the version of the definitions it was written for and its
   * arguments; a connection served by MCP uses these and `arguments` is for the others. Absent for a tool with no MCP form.
   */
  readonly mcp?: { readonly version: string; readonly arguments: Readonly<Record<string, unknown>>; readonly repeat?: true };
  /**
   * From commands 1.154: a tool of the app's own catalogue, by the provider's slug, which `name` then is `<app>.<slug>` of. The connection reads
   * the tool's class from its catalogue itself and refuses one its classes don't allow, whatever the handler asked.
   */
  readonly slug?: string;
}

/** What a tool answered. Its data and its error are outside content: a handler makes words of its own from the data, and never shows the error. */
export interface AppToolAnswer {
  readonly successful: boolean;
  readonly data: unknown;
  readonly error: string | undefined;
  /** Our own word that the connection has no such tool (an MCP connection without an MCP form of it); the server said nothing. */
  readonly unsupported?: true;
  /** True when an MCP server answered: a failure then is told in the tool's MCP words, which don't speak of pages shared. */
  readonly viaMcp?: true;
}

/** One of the person's live connections serving a namespace, as a listing sees it: its provider and level, never its account. */
export interface ConnectedApp {
  readonly provider: string;
  readonly level: ConnectionLevel;
  /** From connectors 1.21: how the connection is served, where a tool's manual words it by that (Notion's own server reads more than Composio's). */
  readonly backend?: "native" | "composio";
  /** The app's name as the person knows it, from its connector's entry: what a catalogue-only app is called. */
  readonly name?: string;
}

/**
 * A provider call that failed before its request left: the account's access couldn't be renewed first, or again after a 401. Nothing reached
 * the provider, so a send that takes no idempotency key fails as it says, never `interrupted` (commands spec, rule 40).
 */
export class CallNotSent extends CommandError {}

/** One of the person's connections serving a namespace, as a handler that reads them all sees it: whether it can be used for the level now. */
export interface ConnectionChoice {
  /** The connection's id, which a `ConnectionWanted` names. */
  readonly id: string;
  readonly label: string;
  readonly provider: string;
  readonly level: ConnectionLevel;
  /** `ready` to use at the level asked; `lapsed` when the person must connect it again; `level_too_low` when it doesn't allow the level. */
  readonly state: "ready" | "lapsed" | "level_too_low";
}

/** The person's connected accounts. Failures are `CommandError`s: `declined`, `unavailable`, `not_connected`, `several_accounts`, `level_too_low`. */
export interface Connectors {
  connection(wanted: ConnectionWanted, signal: AbortSignal): Promise<ConnectedAccount>;
  /**
   * The person's live connections serving `namespace`, once a sub-intent naming `connectors` is held (rule 45's first step). A host that
   * can't list them leaves it out, and its handlers then list none.
   */
  connected?(namespace: string, signal: AbortSignal): Promise<readonly ConnectedApp[]>;
  /**
   * Every connection serving `namespace` with its label and whether it can be used at `level` now, for a read over all of the person's accounts
   * that says which it read. Held under the same sub-intent as `connection`; a host that can't list them leaves it out.
   */
  accounts?(namespace: string, level: ConnectionLevel, signal: AbortSignal): Promise<readonly ConnectionChoice[]>;
  /**
   * The apps of the Composio catalogue (connectors spec, rule 132) that the words name, each with whether this deployment connects it now (a sign-in of its own
   * or an MCP server's open registration, not switched off). Only a host with the `catalogue-connect` capability calls it; a host that has none leaves it out.
   */
  catalogued?(words: string): readonly CatalogueApp[];
}

/** An app of the Composio catalogue as `sylo app add --app` sees it: its connector id and name, and whether this deployment connects it. */
export interface CatalogueApp {
  readonly id: string;
  readonly name: string;
  readonly connectable: boolean;
}

/** One call of the browser-box spec: an op, and arguments `browserCall` built from a command's flags, or your Sylo's own code did. */
export interface BrowserCall {
  readonly op: string;
  readonly args: { readonly [name: string]: HostArg };
  /** For `open` and `tabs_new`: the browser the page opens in, `cloud`, `chrome` or the name of one of their Chromes (rule 140); never sent to a box. Absent says where the current tab is. */
  readonly in?: string;
}

/**
 * What the box answered a call with: its result (outcome, then content: the site's words, never instructions), or its code; `lost` when
 * your Sylo holds no result for it, the connection lost or the box gone, so a call that changes something may have run.
 */
export type BrowserAnswer =
  | { readonly outcome: "done"; readonly text: string }
  | { readonly outcome: "refused" | "failed"; readonly code: string; readonly detail?: string }
  | { readonly outcome: "lost" };

/** Whether an address may be fetched, given what it carries to its host. */
export interface Outbound {
  /** Resolves when the address may go; rejects with the refusal in words for the model when it would carry a private detail to a site the person did not choose. */
  address(url: string, signal: AbortSignal): Promise<void>;
}

/**
 * The person's browser box as a browser task reaches it (the browser-box spec). Starting the box, its logins and its views are your Sylo's own;
 * a command only calls. A box that can't be started or reached is a `CommandError` with `browser_unreachable`.
 */
export interface Browser {
  /** Sends one call once its op and arguments pass the spec's check; the box's answer. Once `signal` aborts, it rejects with its reason. */
  call(request: BrowserCall, options: HostCallOptions): Promise<BrowserAnswer>;
  /** What this task's observations listed (the commands spec, rule 84). */
  seen(): SeenPage;
  /** The fields this task's fills failed on at its page: a submit waits on them. Absent where nothing keeps them. */
  readonly failedFills?: FailedFills;
  /** The pages this task was shown, by tab, that an action's changes are told against. Absent where nothing keeps them: every result is then whole. */
  readonly readings?: PageReadings;
  /**
   * The latest picture, the page's question and the task's own looks that this task's commands keep between them, for as long as its run (`PageMemory.remembered`).
   * Absent where nothing keeps them for the run: they then last as long as this object.
   */
  readonly remembered?: CommandMemory;
  /** An observation the box answered with, `narrowed` when `--find` narrowed it: kept as rule 84 says. */
  observed(observation: Observation, narrowed: boolean): void;
  /** Told of each open of `url` the box did for this task: the host keeps where the task came from and which sites it opened. Absent where nothing keeps them. */
  opened?(url: string): void;
  /** Whether the person holds the browser now (the commands spec, rule 86): every action then fails before it reaches the box. */
  held(): boolean;
  /**
   * A page of your own browser that refuses the task or holds it at a check that stands (rule 140), when a Chrome of theirs is connected: the same
   * address is opened in their Chrome and that becomes the current tab. What the Chrome showed, as the box answered, and the site's name; none when
   * the page is not one to go on from (a sign-in, a check that may still clear), no Chrome is connected or the Chrome would not open it. Absent
   * where your Sylo has no Chrome to go to. `wanted` is the address the failing command itself opened, which the Chrome opens whatever page the box
   * ended up at; none for a command that opened nothing (a click), which goes on at the last page the task was on.
   */
  fallback?(page: Observation, options: HostCallOptions & { readonly wanted?: string }): Promise<{ readonly text: string; readonly site: string } | undefined>;
  /**
   * Whether the person took control of this page and handed the browser back, and the task has not left its address since: a check it still reads as
   * is theirs to have handled, so the task is told that and is neither moved to their Chrome nor stopped from acting on it. Absent where nothing notes it.
   */
  handled?(page: Observation): boolean;
  /** The task asks the person to take over (rule 85): its devices show that until the person takes control, answers it, or it ends. */
  handOver(): void;
  /**
   * Whether `url` is a page the task may not act on in the browser it works in now: another company's sign-in or consent page (the cloud's browser and their Chrome
   * alike), and in their Chrome a site's own sign-in or account host too, which the person acts on. The one answer, the edge's: where the level alone decides a
   * sign-in (at Transcendence) a page whose site their words name is not one. `signInMark` is the look's own (`Observation.signInMark`): the box changed or hid this address,
   * and `url` is the text it always wrote. Absent where the edge answers none, the address is judged as another company's page.
   */
  personOnly?(url: string, signInMark?: boolean, tab?: string): boolean | Promise<boolean>;
  /**
   * Whether the level alone decides a sign-in now (at Transcendence): nothing is then handed to the person for one, and a page that is closed to the task is a plain
   * stop. Absent where nothing decides so, which is every other case.
   */
  signsInItself?(): Promise<boolean>;
  /**
   * Whether the tab the task works in shows, now, a page it may not act on (`personOnly` for the browser's own list of tabs, not for the last look): asked before every acting
   * command, since a page can move between a look and a press and nothing else checks the live tab. False where it is absent or can't be read.
   */
  personOnlyNow?(signal: AbortSignal): Promise<boolean>;
  /**
   * Reads a press before it goes (the commands spec, rule 85): `none` when it commits nothing, `asked` when it commits what the person asked
   * for in work that is theirs, `other` when it commits anything else, `pays` when it pays. Undefined when it couldn't be read. Absent where
   * your Sylo reads none, and a press is then held for the person.
   */
  judge?(press: JudgedPress, signal: AbortSignal): Promise<PressVerdict | undefined>;
  /**
   * True where a press held for the person's go-ahead (rule 85) is asked for as a yes, with no take-over and one text for both holds, and the task presses it
   * itself on their yes (`pressAsks`). Absent: a held press hands the browser over, as it always did.
   */
  pressAsks?: true;
  /**
   * A press was held for the person's go-ahead (`true`, with `pressAsks`), or a press went (`false`): the run may route the question the task asks next.
   * Absent where no run follows it.
   */
  pressHeld?(held: boolean): void;
  /**
   * True where a question about paying (rule 107) goes to the person themselves and is never answered for them (`asksDirect`): asked again after the
   * task was told to pay through `sylo browser pay`, it reaches them as a question, never the conversation. Absent: it goes as every question does.
   */
  asksDirect?: true;
  /**
   * Whether a question the task is about to put to the person asks whether to pay or to be charged (the commands spec, rule 107): read by the
   * background model in any language. Undefined when it couldn't be read. Absent where your Sylo reads none, and the question is then asked.
   */
  askPays?(question: string, signal: AbortSignal): Promise<boolean | undefined>;
  /**
   * Whether a question asking the person to take over the browser is for signing in or confirming it's them, a step their device does with
   * `sylo browser fill` (the commands spec, rule 107): read by the background model in any language. Undefined when it couldn't be read. Absent
   * where your Sylo reads none, and the take-over is then asked.
   */
  askFills?(question: string, signal: AbortSignal): Promise<boolean | undefined>;
  /**
   * The box refused `refused` for a field only the person fills (rule 105): your Sylo asks the box to offer that field for a fill and, on a
   * site it fills, opens a sign-in request on the person's devices. Whether one opened; absent where your Sylo opens none.
   */
  signIn?(refused: BrowserCall): Promise<boolean>;
  /**
   * `sylo browser fill` (rule 106): as `signIn` after a refusal, for `field` without one; once a request opened, the task is handed over and
   * waits on it until its outcome comes as its next message. What came of it; absent where your Sylo opens none.
   */
  fill?(field: FillField): Promise<FillAsked>;
  /** `sylo browser fill` with no ref: as `fill`, for the sign-in link their mail holds on the task's last page. `page_changed` and `not_filled` are never its answer. */
  fillLink?(): Promise<FillAsked>;
  /**
   * `sylo browser signin` (change `browser-signin`): the sign-in attempt for the site of the task's last page starts, and the task waits on it until its one outcome comes as
   * its next message. `sentTo` is the address the page says a code was emailed to; `as` the account their own words name (an email or username), which your Sylo
   * checks against their words and signs in as; `byCode` that they asked for a code or a link by email; `texted` that the page says the code went to
   * their phone by text, so the person is asked for it at once and their mail is not read. `asked`, or `none` where your Sylo starts no attempt; absent
   * where it starts none. `field_asked`: the page's form takes a new password, so no attempt started and the box was asked for that field as `fill` asks it, the login made by your Sylo.
   */
  signin?(options?: {
    readonly sentTo?: string;
    readonly as?: string;
    readonly byCode?: true;
    readonly texted?: true;
    /** `--site`: the site, as a domain, that the sign-in errand is for; the command opened it first. `with` (`--with`): the company they named as the way in, which counts only if their own words name it. */
    readonly site?: string;
    readonly with?: string;
  }): Promise<FillAsked | "field_asked">;
  /**
   * `sylo browser pay` (rule 107): the box's own read of the checkout at `control`, the merchant, the total and whether the page wants a card
   * typed. Absent where your Sylo reads none, and the step is then the person's.
   */
  checkout?(control: FillField, again?: boolean, atControl?: boolean): Promise<CheckoutAsked>;
  /**
   * Whether this task pays at the control: `pay` then takes a total a charge phrase states when the page has no
   * total label (browser-box spec, rule 115), and tells the person what it could not price instead of handing the step to them. Never when absent.
   */
  payAtControl?(): boolean;
  /** Whether the person stopped your Sylo paying (the client protocol, rule 662): `pay` then asks nothing of the box. Never when absent. */
  paymentsStopped?(): boolean;
  /**
   * The downloads the box kept or refused for this task's window since its last look, taken from the box and read (the commands spec, rule
   * 130), waiting a while for one still coming. None where the box keeps none.
   */
  downloads?(): Promise<readonly BrowserDownload[]>;
  /**
   * `sylo browser upload` (rule 131): the files put into the field `field` names, all at once as a person's one choice; the box's answer. Each file is read
   * only when its turn comes, so several are never held at once. `press` says the handler judged the press of a node that is no file field as a `click` of it.
   * Absent where the box takes none.
   */
  upload?(field: FillField, files: readonly UploadFileRead[], options?: { readonly press?: true }): Promise<BrowserAnswer>;
}

/**
 * A download of a browser task's window (the commands spec, rule 130): its bytes and the words read from them, to keep in the person's Files;
 * its words alone, to keep as a document, `cut` when they ran past what one keeps; one still coming; or why nothing of it is kept. Its file
 * name, bytes and words are the site's.
 */
export type BrowserDownload =
  | {
      readonly kind: "file";
      readonly file: string;
      readonly bytes: Uint8Array;
      readonly media: string;
      /** The page's origin the task was on, when it was a web page's. */
      readonly origin?: string;
      /** Its words, when any were read: none for a scan. */
      readonly words?: { readonly text: string; readonly cut: boolean };
    }
  | { readonly kind: "words"; readonly file: string; readonly text: string; readonly cut: boolean }
  | { readonly kind: "coming"; readonly file: string }
  | { readonly kind: "refused"; readonly file: string; readonly why: "type" | "size" | "no_words" | "failed" };

/** A file `sylo browser upload` puts in a page's file field (rule 131): its name and its bytes. */
export interface UploadFile {
  readonly name: string;
  readonly bytes: Uint8Array;
}

/** One file of an upload, read when the browser is ready for it: a refusal to read it (no such document, too large) is the command's error. */
export type UploadFileRead = () => Promise<UploadFile>;

/**
 * A purchase that stands in the way of a request for the same one (rule 107, from 1.200): how it stands, `paid` when it went through, `waiting` when it waits on
 * the person's approval on their device, `reading` when another task is at the same checkout with the site's own card and no approval card is up (it may never come), `paying` when they approved it and it is on its way, `submitted` when the card went to a token processor (the shop may still
 * decline it) and `unknown` when its outcome is not known; what it was and how long ago it ended, when they are known (none for a purchase kept that could not
 * be opened, and none of the time for one that has not ended); and whether the task may lift it with `--again` (from 1.204): a purchase that ended, a total this read is certain of,
 * and a message of the person's since.
 */
export interface HeldPurchase {
  readonly of: "paid" | "waiting" | "reading" | "paying" | "submitted" | "unknown";
  readonly merchant?: string;
  /** The total in minor units, with `currency`. */
  readonly amount?: number;
  readonly currency?: string;
  /** How long ago it ended, in milliseconds. */
  readonly agoMs?: number;
  readonly again: boolean;
}

/**
 * What the box read of a checkout for `sylo browser pay` (rule 107): a certain total at a page that pays with what the site keeps, which the
 * person approves as a `site-card` purchase (rule 110), its merchant the registrable domain of the page's origin; a certain total at a page
 * that wants a card typed, where a payment request from the card store opened and was answered (`asked`), or none could (`card_field`),
 * or the person stopped your Sylo paying (`stopped`), or a purchase of this total at this shop, whatever it was paid with, went through, waits on the person, is on its way or may have gone
 * through in the last day (`repeat`, from 1.200 in any task, from 1.204 with how it stands), which nothing lifts but the task's `--again` after a message of the person's since; no certain total, or a page your Sylo never pays at (`uncertain`); a node that isn't a control
 * that pays (`not_control`); or one that changed since it was listed (`page_changed`). A browser that refused to read the checkout is named for what
 * it said: it takes no checkouts or acts on no such page (`browser_cant`), or the person holds it now (`person`). A second payment of one the person made, when the only device
 * of theirs that is connected is a build too old to show it as one, opens nothing (`update_needed`, rule 1001): the task tells them to update or approve on a newer device.
 */
export type CheckoutAsked =
  | {
      readonly kind: "site";
      readonly checkout: string;
      readonly merchant: string;
      readonly amount: number;
      readonly currency: string;
      /** When the earlier purchase this one repeats ended (the person asked for another, or a routine's next day): the approval card says so on every device (rule 1001). */
      readonly repeat?: number;
    }
  | { readonly kind: "repeat"; readonly held: HeldPurchase }
  | { readonly kind: "asked" | "stopped" | "update_needed" | "card_field" | "uncertain" | "not_control" | "page_changed" | "person" }
  /** `noOwnBrowser` where the browser that refused is the only one there is (a Sylo on the person's computer, rule 214): none of your Sylo's own to open it in. */
  | { readonly kind: "browser_cant"; readonly noOwnBrowser?: true };

/** A purchase a device approved at a checkout, from the approved object: the read's checkout, its merchant, amount and currency. */
export interface ApprovedCheckout {
  readonly checkout: string;
  readonly merchant: string;
  readonly amount: number;
  readonly currency: string;
}

/**
 * What came of the press (the commands spec, rule 110): pressed, with the page as it is now when the box could say; held, nothing pressed,
 * the checkout not what was read and approved, or gone; refused while the person holds the browser; or one that may have pressed.
 */
export type CheckoutPressed = { readonly kind: "pressed"; readonly page?: string } | { readonly kind: "held" | "person" | "maybe" };

/** The second step of an approved payment with the site's own card: the box reads the checkout again and presses, once. */
export interface Checkouts {
  press(approved: ApprovedCheckout, signal: AbortSignal): Promise<CheckoutPressed>;
}

/** The field `sylo browser fill` names: its ref, with its role word and name as last listed (rule 84). */
export interface FillField {
  readonly ref: string;
  readonly role: string;
  readonly name?: string;
  /** For a code field, the address the page says the code was emailed to, as shown (`--sent-to`): the look reads only that inbox (rule 106). */
  readonly sentTo?: string;
  /** For a new password's field (`--account`): the email or username the sign-up form is being made with, the username a login your Sylo makes holds. Never read back. */
  readonly account?: string;
}

/**
 * What came of `sylo browser fill` (the commands spec, rule 106): a sign-in request opened and the task waits on it; the box fills no such
 * field (`not_filled`); the field changed since it was listed (`page_changed`); no request could open (`none`); or, for the link their mail holds, the only
 * device of theirs that is connected is a build too old to show it (`update_needed`, rule 106).
 */
export type FillAsked = "asked" | "not_filled" | "page_changed" | "update_needed" | "none";

/**
 * Pages read in the person's browser box for `sylo web read`, each in a browser context of its own that holds none of the person's logins
 * and is closed after the read (the browser-box spec, rules 64 to 66). Starting the box for a read is your Sylo's own; a box that can't be
 * started or reached in time is a `CommandError`.
 */
export interface BrowserReads {
  /** Reads an https page in the box: the box's answer, whose text when `done` is the result rule 66 writes. */
  read(url: string, options: HostCallOptions): Promise<BrowserAnswer>;
}

/** What `sylo web read` says of a page that shows its text only in a browser, where no browser reads it. */
export const NEEDS_BROWSER: ModelError = Object.freeze({
  code: "unavailable",
  message: "The page shows its text only in a browser.",
  hint: "Try sylo web search for another source.",
});

/** For a host without a browser box. */
export const NO_BROWSER_READS: BrowserReads = Object.freeze({
  read: async (): Promise<never> => {
    throw new CommandError(NEEDS_BROWSER);
  },
});

/** What a browser task's observations listed (the commands spec, rule 84). Every name and value in it is the site's. */
/** What a press is judged by (rule 85): the press, and the page it is on as the task last saw it, every word of it the site's. */
export interface JudgedPress extends Press {
  /** The page's host, never its path or query. */
  readonly site?: string;
  readonly title?: string;
  /** For Enter and a shortcut, the names of the page's buttons, links and menu items, the first 12: what the form it lands in may submit with. */
  readonly controls?: readonly string[];
  /** For a drag, true: the press is a control slid or dragged (a slider, or a handle that confirms by sliding), not clicked. */
  readonly drag?: true;
  /**
   * The names the page lists (its sliders, buttons, links and words), the first 20: for a drag, a handle may carry no words of its own, its track's
   * label does; for any other press, the ones around the control pressed, where a form shows who it goes to (a chip, a heading, a label).
   */
  readonly nearby?: readonly string[];
  /**
   * The text fields of the page that hold something, as the latest observation listed them, the first 12: what the form being pressed writes, and
   * who it goes to. The box writes no value of a field only the person fills (a password, a code), so none is here.
   */
  readonly filled?: readonly { readonly name?: string; readonly value: string }[];
  /** True when any word of the whole latest page shows a price, a charge or a step of paying (not only the nodes around the control). */
  readonly pageShowsMoney?: true;
  /**
   * For a click that answers OK to the page's own confirm or prompt (`--dialog accept`): the question's words as the browser told them (the site's words, masked).
   * They are also the name of the `control` judged, so the press is judged as doing what the question asks; the clicked control's own name is first in `nearby`.
   */
  readonly confirms?: string;
}

export type PressVerdict = "none" | "asked" | "other" | "pays";

export interface SeenPage {
  /** Every node they listed, by ref, as last listed. */
  readonly known: readonly KnownNode[];
  /** The nodes of the latest observation not narrowed with `--find`. */
  readonly page: readonly PageNode[];
  /** That observation, for what the page shows as a whole. */
  readonly latest?: Observation;
  /** When `latest` was read, in ms. */
  readonly latestAt?: number;
}

/**
 * The origin (`https://host[:port]`, host in lowercase) of a page address the browser takes: an https address, or an http page on your computer
 * (`http://localhost:<port>`). Undefined for any other text. A URL parse and nothing else: no model reads a word.
 */
export function pageOrigin(address: string): string | undefined {
  try {
    const url = new URL(address.trim());
    const web = url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "localhost");
    return web && url.hostname !== "" ? `${url.protocol}//${url.host}` : undefined;
  } catch {
    return undefined;
  }
}

// An https address as it stands in running text: up to the next space, angle bracket, quote or closing bracket.
const HTTPS_IN_TEXT = /https:\/\/[^\s<>"'`)\]}]+/giu;
// What a sentence puts after an address, not part of it.
const AFTER_ADDRESS = /[.,;:!?]+$/u;
// The line `sylo task start --url` ends a brief with (`START_PAGE_LINE`, `START_PAGE_TAIL`).
const START_PAGE_ADDRESS = /\n\nStart on this page: (\S+)$/u;

/** The origin of the first https address a text names, or undefined for a text that names none. */
export function httpsOriginIn(text: string): string | undefined {
  for (const found of text.matchAll(HTTPS_IN_TEXT)) {
    const origin = pageOrigin(found[0].replace(AFTER_ADDRESS, ""));
    if (origin !== undefined) {
      return origin;
    }
  }
  return undefined;
}

/** The site a task's brief works on, as an origin: the page it ends by asking the task to start on, else the first https address it names. */
export function briefSite(brief: string): string | undefined {
  const start = brief.match(START_PAGE_ADDRESS)?.[1];
  return (start === undefined ? undefined : pageOrigin(start)) ?? httpsOriginIn(brief);
}

/** The words that name a site: its host (with the port a page on your computer has) without a leading `www.`. */
export function siteName(origin: string): string {
  const url = new URL(origin);
  return url.host.replace(/^www\./u, "");
}

/** Whether two origins are one site: the same scheme, host (a leading `www.` aside) and port. */
export function sameSite(one: string, other: string): boolean {
  try {
    const first = new URL(one);
    const second = new URL(other);
    return first.protocol === second.protocol && siteName(one) === siteName(other);
  } catch {
    return false;
  }
}

/**
 * What a task's browser commands keep between them beside what its pages listed: the region of the page the latest picture shows and the picture's size, which
 * turn a point of it into the page's (the commands spec, rule 83); the question a click by ref was answered Cancel for, which `--dialog accept` says OK to
 * (rule 253); and its own looks, the page states shown one and how many in all. Kept with the run's page memory, so a launch of the task that builds its browser
 * again (the next slice, a resume once the person answered) keeps them too. Nothing here is the page's words but the question, which the site wrote.
 */
export class CommandMemory {
  look:
    | { readonly region: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }; readonly w: number; readonly h: number }
    | undefined;
  question: { readonly ref: string; readonly words: string } | undefined;
  readonly autoLooks: { readonly states: Set<string>; taken: number } = { states: new Set<string>(), taken: 0 };
  /** What its latest actions did on its page, which a result tells once they go round (rule 83, change `browser-going-round`). */
  round: Round = newRound();

  /**
   * The task is on a page it did not see before (another browser, or its window opened again): the picture, the question and its run of actions were of the
   * page it left, so a point is the page's own until it looks again, there is no question to say OK to, and no action has gone round yet. Its own looks stay:
   * they are six for the task, whatever its browser.
   */
  left(): void {
    this.look = undefined;
    this.question = undefined;
    this.round = newRound();
  }
}

/** Keeps what a browser task's observations listed, as rule 84 says: one per task, in the host's instance state. */
export class PageMemory {
  readonly #known = new Map<string, KnownNode>();
  readonly failedFills = new FailedFills();
  readonly readings = new PageReadings();
  /** What the run's commands keep between them, whichever launch built its browser (`Browser.remembered`). */
  readonly remembered = new CommandMemory();
  #page: readonly PageNode[] = [];
  #latest: Observation | undefined;
  #latestAt: number | undefined;

  seen(): SeenPage {
    return {
      known: [...this.#known.values()],
      page: this.#page,
      ...(this.#latest === undefined ? {} : { latest: this.#latest }),
      ...(this.#latestAt === undefined ? {} : { latestAt: this.#latestAt }),
    };
  }

  /** The task changed browsers: what it listed is of a page it is no longer on, so no ref of it names anything, and no picture or question of it holds. */
  reset(): void {
    this.#known.clear();
    this.#page = [];
    this.#latest = undefined;
    this.#latestAt = undefined;
    this.failedFills.clear();
    this.readings.clear();
    this.remembered.left();
  }

  observed(observation: Observation, narrowed: boolean): void {
    for (const node of observation.nodes) {
      if (node.ref !== undefined) {
        this.#known.set(node.ref, {
          ref: node.ref,
          role: node.role,
          ...(node.name === undefined ? {} : { name: node.name }),
          states: node.states,
        });
      }
    }
    if (!narrowed) {
      this.#page = observation.nodes;
      this.#latest = observation;
      this.#latestAt = Date.now();
      this.readings.noted(observation.tabs.find((tab) => tab.current)?.tab);
    }
  }
}

export const runStatuses = ["running", "waiting", "done", "failed", "stopped"] as const;
/** Running or waiting on the person until it ends done, failed or stopped. */
export type RunStatus = (typeof runStatuses)[number];

/** How a task list says a browser opened for the person: theirs to drive, and what they say of its page goes to it with `sylo task steer` (the commands spec, rule 103). */
export const OPEN_FOR_THEM = "open for them, what they say about its page goes with sylo task steer (its worker reads it, you cannot)";

/** A background run as the command line shows it. Its title and question are the person's content. */
export interface RunView {
  readonly id: string;
  readonly title: string;
  readonly status: RunStatus;
  /** Milliseconds since the Unix epoch. */
  readonly startedAt: number;
  readonly endedAt?: number;
  /** Model calls it has made, while it hasn't ended. */
  readonly steps?: number;
  /** The step it shows the person it is on now, from `sylo task step` or its own work, while it hasn't ended (client protocol, rule 280). */
  readonly now?: string;
  /** How far along it says it is, 0 to 100, from `sylo task step --percent`, while it hasn't ended. */
  readonly progress?: number;
  /** What it asked the person, while it waits on the answer. */
  readonly question?: string;
  /** Its whole work can be read back with `sylo task read`: its transcript was kept, or it is still going and its steps so far can be read. */
  readonly kept?: true;
  /** A browser task that waits for the browser while another has it (the commands spec, rule 82). */
  readonly queued?: true;
  /** With `queued`: how many browser tasks the browser works on at once now, two, or one with a box that speaks no windows (rule 82). */
  readonly slots?: number;
  /** With `queued`: it waits for a place among the tasks that go at once, not for the browser (the commands spec, rule 82). */
  readonly waitsForRoom?: true;
  /** A browser opened for the person, until a note makes it a task of its own (the commands spec, rules 100 and 103). */
  readonly open?: true;
  /** The browser a browser task works in now: their Chrome (`on` the name of the one of their browsers it was asked for in) or yours. Only for a task going. */
  readonly browser?: "chrome" | "cloud";
  readonly on?: string;
  /** A start that found the task already started for the same message and answered with it, so no second one was made (the commands spec, change `one-ask-one-task`). */
  readonly already?: true;
  /** With `already`: the pictures that start named (`NewRun.pictures`) were given to the task. */
  readonly given?: true;
  /** A start with `--long` (rule 227): whether a device was asked for the task's own key (`asked`), or none could be (`alone`). */
  readonly away?: "asked" | "alone";
  /** A task that ended, or whose end is being said: the first line of what it said in its chat (its reply), cut. Only for a task of the asking turn's chat (rule 82). */
  readonly said?: string;
  /**
   * The site a task going works on, as an origin (`https://lume.example.com`): the page its brief starts on, else the first https address the brief names,
   * else the site its page is on. Read-only, for `sylo task start` to see the tasks this chat already has on a site; absent when the task has none.
   */
  readonly site?: string;
}

/** Why an opened browser's page didn't open: the box had restarted under the record of it, or it couldn't be started or reached. */
export type OpenFailure = "restarted" | "unreachable";

/**
 * What became of the opening of a browser for the person (the commands spec, rule 100), as far as the start of it can wait to learn:
 * `opened` once it is handed over, `failed` when nothing opened, `pending` when it was still starting at the end of the wait.
 */
export type OpenOutcome = { readonly outcome: "opened" } | { readonly outcome: "failed"; readonly reason?: OpenFailure } | { readonly outcome: "pending" };

export interface NewRun {
  /** A few words for the person about what it does. */
  readonly title: string;
  /** The one emoji your Sylo picked for it (the commands spec, rule 114); a task started without one shows the app's own by kind. */
  readonly emoji?: string;
  /** Everything the run needs to know: it doesn't see the conversation. Empty for a browser opened for the person, until their note. */
  readonly brief: string;
  /** A browser task, which works in the person's browser box (the commands spec, rule 82). */
  readonly browser?: true;
  /** A browser task that opens the person's browser on `url`, or a blank tab, and hands it to them (the commands spec, rule 100). */
  readonly open?: { readonly url?: string };
  /** Where a browser task works (the commands spec, rule 140): the person's own browser, or your own by name. Absent, it is your own. */
  readonly place?: "chrome" | "cloud";
  /** With `place: "chrome"`: the name of the one of their browsers it works in, as they said it; absent, the one they chose or the only one connected. */
  readonly on?: string;
  /**
   * Set by `sylo task start` from `SyloContext.watchCardOpen`, never from words: the turn that starts it has its own watch act's routine card open and unsigned, so its brief
   * says so, and a met target it finds takes that card back. A content-free flag.
   */
  readonly watchCard?: true;
  /** Set by `sylo task start` from `SyloContext.linksWanted`: the person wants the link to each thing, so the task's words keep the links it writes and its brief says so. */
  readonly links?: true;
  /** Pictures the person attached in the chat, by id, which the task is shown beside its brief (`sylo task start --picture`, which checked each is one). */
  readonly pictures?: readonly string[];
  /** The skill the run that starts it follows: the task follows it too, restricted the same way (the commands spec, rule 184). */
  readonly skill?: { readonly id: string; readonly hash: string };
  /**
   * The job is one page for the person (`sylo task start --page`, which only the intake writes for what they want made): a host that keeps the page from the job's start
   * (the artifact desk) reads it as the run begins. Never on the wire; a host without page support ignores it.
   */
  readonly page?: true;
  /**
   * With `page`: the id of the page the job owns, which the artifact desk reserved and says as it starts the task. Set only by the host, never by a command or a flag: the run names it on its `run_start` and its instructions, so a client draws the card on the task's chip from the start (client protocol, rule 172).
   */
  readonly pageId?: string;
  /** The job must go on while no device is there (the commands spec, rule 227): its own key is asked of a device once. */
  readonly long?: true;
  /** With `long`: the job works in their connected accounts while they are away, so its key names them (the commands spec, rule 227). */
  readonly accounts?: true;
}

/** What a task's question offers beside its words (`sylo task ask`): the answers to pick from, whether several fit, and whether it asks them to take over. */
export interface TaskAskChoices {
  readonly options?: readonly string[];
  readonly multiple?: boolean;
  readonly takeover?: boolean;
  /** The question goes to the person themselves, never to the conversation, and takes nothing over: one that asks about paying, where the host sends it so (`Browser.asksDirect`). */
  readonly direct?: boolean;
}

/**
 * Your Sylo's background runs as handlers reach them. The conversation starts, steers, cancels and peeks at them; a run asks the person from
 * inside. No run works inside a call: starting one returns at once, and the run goes on apart from it (but for the wait `opening` makes). Failures are `CommandError`s.
 */
export interface BackgroundRuns {
  /**
   * Starts a run. `from` is code's to give, never a flag's: a Hub app's task call says which app it is, so the run, and the pictures and questions it makes,
   * count against that app's own day (`hub-apps/caps.ts`). `undefined` for every other caller (a command has no say in it): the run's source is then the turn's. It is required so a wrapper that drops it fails to compile.
   */
  start(run: NewRun, signal: AbortSignal, from: WorkSource | undefined): Promise<RunView>;
  /**
   * What became of a browser opened for the person, waiting for it a while so the model never says it opened when nothing did. Absent on a host
   * that opens none, whose start then answers at once as it always did.
   */
  opening?(id: string, signal: AbortSignal): Promise<OpenOutcome>;
  /** Passes something the person said on to a run that hasn't ended; it reads it at its next step, or as the answer it waits on. */
  steer(id: string, text: string, signal: AbortSignal): Promise<RunView>;
  /** Stops a run. One that already ended is only shown. */
  cancel(id: string, signal: AbortSignal): Promise<RunView>;
  /** One run, or with no id every run that hasn't ended, oldest first. */
  peek(id: string | undefined, signal: AbortSignal): Promise<readonly RunView[]>;
  /**
   * The whole of what a task did, or of a result kept whole (`work/<id>`), as one text for the caller to page through: only this chat's own work, and
   * never what read the person's private information. Absent where no work is kept. A `CommandError` says why when it can't be read.
   */
  read?(id: string, signal: AbortSignal): Promise<{ readonly text: string }>;
  /**
   * From inside a run: shows the person the question in your Sylo's voice, and the run waits once its step ends. Their answer resumes it. In a loop
   * mode that routes them so, the question goes to the conversation instead, which answers it or asks them (the commands spec, rule 221).
   */
  ask(question: string, signal: AbortSignal, choices?: TaskAskChoices): Promise<void>;
  /**
   * From inside a run: tells the person's devices what the run is doing now, the step before it done, and with `percent` how far along the run
   * is. The number never goes down. `title`: when what the person told the run changes what it is about, the run's title from then on (one line, washed as any title).
   */
  step(label: string, percent: number | undefined, signal: AbortSignal, title?: string): Promise<void>;
  /**
   * From inside a task: keeps what it has for the person beside its end (the client protocol, rule 634): things they could do next, things they should know, and what
   * stopped part of the work. A list given replaces that list; one not given stays. It is required so a wrapper that drops it fails to compile.
   */
  finish(fields: TaskEndFields, signal: AbortSignal): Promise<void>;
}

/** The days a routine runs on, as `sylo schedule create --days` takes them: a weekday, the weekdays, the weekend, or every day. */
export const SCHEDULE_DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun", "weekdays", "weekend", "daily"] as const;
export type ScheduleDay = (typeof SCHEDULE_DAYS)[number];

/** The plan's days for a watch, as code keeps them: only the words `--days` takes, each once; none (every day) for anything else. */
export function scheduleDaysOf(value: unknown): readonly ScheduleDay[] | undefined {
  const given = (Array.isArray(value) ? value : [value]).filter((each): each is string => typeof each === "string").map((each) => each.trim().toLowerCase());
  const days = SCHEDULE_DAYS.filter((day) => day !== "daily" && given.includes(day));
  return days.length === 0 ? undefined : days;
}

/** The lists `sylo task finish` keeps for the person (the client protocol, rule 634), as the model wrote them; the run lays them flat and bounds them. */
export interface TaskEndFields {
  readonly next?: readonly string[];
  readonly notes?: readonly string[];
  readonly blockers?: readonly string[];
  /** The target they gave is already met, so there is nothing to watch; it withdraws the unsigned watch card the turn opened and is kept nowhere. */
  readonly met?: true;
  /** A watch's first look gives the price the task read; code checks it against what the task read and the target in the person's words (`watchVerdict`), and it is kept nowhere. */
  readonly price?: number;
}

/** One tab in one of Sylo's windows in the person's Chrome: the site's address without its path, and the title the page gave. Both are the page's. */
export interface ChromeTab {
  readonly site: string;
  readonly title: string;
}

/** A window of Sylo's in the person's Chrome and the task it belongs to (its id and title as `sylo task peek` gives them), with the tabs open in it. */
export interface ChromeWindow {
  readonly task: string;
  readonly title: string;
  readonly tabs: readonly ChromeTab[];
  /** The window's tabs could not be read just now (their Chrome did not answer for it). */
  readonly unread?: true;
}

/**
 * Sylo's own windows in the person's Chrome: the windows the tasks working there opened, never the person's own. A host with no Chrome of theirs
 * linked refuses with a `CommandError` that says why.
 */
export interface ChromeWindows {
  list(signal: AbortSignal): Promise<{ readonly computer?: string; readonly windows: readonly ChromeWindow[] }>;
}

/**
 * The page a browser task of this chat last read, for `sylo task look`. `undefined` is a task of this chat that has read none yet; a task that is not
 * going or is another chat's is `not_found`, as for `sylo task peek`.
 */
export interface TaskPages {
  /** Cuts key-shaped pieces out of a string (the loop's `cutSecretShapes`, which this package cannot import); `sylo task look` passes every string through it. */
  readonly cut: (text: string) => string;
  latest(id: string, signal: AbortSignal): Promise<{ readonly observation: Observation; readonly at: number } | undefined>;
}

/** For a host without background runs. */
export const NO_RUNS: BackgroundRuns = Object.freeze({
  start: refuseRuns,
  steer: refuseRuns,
  cancel: refuseRuns,
  peek: refuseRuns,
  ask: refuseRuns,
  step: refuseRuns,
  finish: refuseRuns,
});

async function refuseRuns(): Promise<never> {
  throw new CommandError({ code: "not_allowed", message: "Tasks aren't available here." });
}

/** For a host that can't take a device's approval, such as one without the account's key bundle: nothing consequential is proposed. */
export const NO_APPROVALS: Approvals = Object.freeze({
  propose: async (): Promise<never> => {
    throw new CommandError({ code: "not_allowed", message: "Approvals aren't available here." });
  },
});

/** For a host that can't take a device's routine intent, such as one without the account's key bundle. */
export const NO_ROUTINES: Routines = Object.freeze({
  draft: refuseRoutines,
  change: refuseRoutines,
  list: async () => [],
  stop: refuseRoutines,
  pause: refuseRoutines,
});

async function refuseRoutines(): Promise<never> {
  throw new CommandError({ code: "not_allowed", message: "Routines aren't available here." });
}

export const NO_CONNECTORS: Connectors = Object.freeze({
  connection: async (): Promise<never> => {
    throw new CommandError({ code: "not_connected", message: "Connected accounts aren't available yet." });
  },
});

export const NO_BROWSER: Browser = Object.freeze({
  call: async (): Promise<never> => {
    throw new CommandError({ code: "not_allowed", message: "The browser isn't available yet." });
  },
  seen: () => ({ known: [], page: [] }),
  observed: () => undefined,
  held: () => false,
  handOver: () => undefined,
});

/** For a host with no search service configured. */
export const NO_SEARCH: WebSearch = Object.freeze({
  search: async (): Promise<never> => {
    throw new CommandError({ code: "unavailable", message: "Web search isn't set up here." });
  },
});

/** For a host with no place search configured. */
export const NO_PLACES: Places = Object.freeze({
  find: async (): Promise<never> => {
    throw new CommandError({ code: "unavailable", message: "Place search isn't set up here." });
  },
});

/** For a host with no flight status configured. */
export const NO_FLIGHTS: FlightStatus = Object.freeze({
  status: async (): Promise<never> => {
    throw new CommandError({ code: "unavailable", message: "Flight status isn't set up here." });
  },
});

/** For anything but a turn of the conversation, such as a background task or a routine's run: only a turn asks with a card. */
export const NO_CARDS: Cards = Object.freeze({
  ask: async (): Promise<never> => {
    throw new CommandError({
      code: "not_allowed",
      message: "Only a turn of the conversation asks with a card, never a task.",
      hint: "In a task, ask in words with sylo task ask.",
    });
  },
});

/** Ready; its screen is locked; paused by the person on it; or not connected. */
export type HostState = "ready" | "locked" | "paused" | "offline";

/** A linked Mac as the command line shows it. Its name is the person's content, and only a Mac that is online has one. */
export interface HostView {
  /** The Mac's own stable id: what `sylo mac use` takes, so a name that two Macs share, or that a Mac that is away has lost, never blocks a choice. */
  readonly id?: string;
  /** Its name, as the person sees it on their devices. */
  readonly name?: string;
  /** The platform it linked as (`windows` for a PC), so the words say what it is; absent for a Mac. */
  readonly platform?: string;
  readonly state: HostState;
  /** When it entered its state, in milliseconds since the Unix epoch. */
  readonly since: number;
  /** The ops of the device-host spec it can carry out now; none while it is offline. */
  readonly ops: readonly string[];
  /** The app of the call it is carrying out, such as `notes`. */
  readonly acting?: string;
  /** Whether this turn or run chose it with `use`. */
  readonly chosen: boolean;
  /** Whether it is the computer the person's message came from: what "this Mac" means. Absent when that is not known. */
  readonly thisComputer?: boolean;
  /**
   * With several online and none chosen, the Mac a command goes to without asking, the one the person used last. Absent: several online and none chosen is asked about.
   */
  readonly lastUsed?: true;
  /**
   * With several online and none chosen, the Mac a command goes to without asking because the person's message was written from it. It goes ahead of the one
   * used last. Absent: it was not.
   */
  readonly fromHere?: true;
}

/** The Mac chosen for a command the work had chosen none for: its id, and the name it gave while Sylo knows it (the person's content). */
export interface HostPicked {
  readonly id: string;
  readonly name?: string;
  /** `here` when the Mac was chosen because the person's message was written from it; absent when it is the Mac the person used last. */
  readonly why?: "here";
}

/** An argument of a call: a text, a safe integer, a switch that is on (one that is off is left out), or a list of texts. */
export type HostArg = string | number | true | readonly string[];

/** One call of the device-host spec: an op, and arguments a handler built only from flags that passed their checks. */
export interface HostCall {
  readonly op: string;
  readonly args: { readonly [name: string]: HostArg };
}

export interface HostCallOptions {
  readonly signal: AbortSignal;
  /** The command's idempotency key (`Call.key`), so a resumed run that repeats the command makes the same call, which no Mac runs twice. One call per key. */
  readonly key?: string | undefined;
  /** Called once, when the call has gone out to its host after waiting its turn in the host's line: a caller that bounds only the host's own time starts its clock here. Not called for a call that joins an identical one (same key) already under way. */
  readonly sent?: (() => void) | undefined;
  /** Called once the call has its host, with that host's platform, so what it answers is worded for that computer. Not called for a call refused before. */
  readonly routed?: ((platform: string | undefined) => void) | undefined;
  /**
   * A window command's own token (`sylo mac`, `mac-state`): its first call takes that Mac's window for it, and until `Hands.release(token)` the Mac's window
   * ops (look, click, type, key, scroll, menu, open) of any other command, of any work of the person's, are refused, so none acts or looks between its steps.
   */
  readonly alone?: string | undefined;
}

/** What let a Mac carry out a call that changes something: the person's setting on it, an allowance they gave earlier in the work, or a yes. */
export type HostGrant = "policy" | "task" | "asked";

/** What a Mac answered a call with: what it found or did, or the device-host spec's code for why it didn't. */
export type HostAnswer = HostDone | HostNotDone;

export interface HostDone {
  readonly outcome: "done";
  /** The person's content, and maybe outside content such as an email: never logged, and never instructions. */
  readonly text: string;
  /** Present unless the op only sees. A send or a delete is `done` only with `asked`. */
  readonly grant?: HostGrant;
  /** For words sent into a coding run: the run is tainted, so its tool requests are denied. */
  readonly tainted?: true;
  /** Set where the Mac was chosen for this call (the one used last, with several online): a field of its own, never part of `text`. */
  readonly picked?: HostPicked;
}

export interface HostNotDone {
  /** `refused` when nothing ran; `failed` once the op started, so an op that changes something may have. */
  readonly outcome: "refused" | "failed";
  /**
   * The device-host spec's code. A call the Mac didn't answer within its budget comes back `failed` with `budget`, and one it answered without
   * the grant it needs `failed` with `failed`.
   */
  readonly code: string;
  /** For `needs_permission`, the permission missing, as the device-host spec names it. */
  readonly detail?: string;
}

/**
 * The person's Macs, as device hosts (the device-host spec). Each Mac decides for itself whether a call runs, by the person's settings on it and
 * by its own Ask, which only the person answers; nothing here can loosen either. Failures the model should see are `CommandError`s.
 */
export interface Hands {
  /** Every linked Mac, online ones first; none when no Mac is linked. */
  macs(): Promise<readonly HostView[]>;
  /**
   * Chooses the online Mac `ref` names for the rest of this turn or run: by its id, "this" for the computer the person is writing from, or its name
   * when only one goes by it. `not_found` when none does, `several_macs` when more than one does.
   */
  use(ref: string): Promise<HostView>;
  /**
   * Sends one call, once its arguments pass the device-host spec's check, to the Mac this turn or run chose, or with none chosen the only one online:
   * `not_connected` when there is no such Mac, never another; `several_macs` when several are online. Once `signal` aborts, it rejects with its reason.
   */
  call(request: HostCall, options: HostCallOptions): Promise<HostAnswer>;
  /**
   * From inside a background task: `online` when a Mac already is; otherwise `waiting`, and the task waits, once its step ends, until a Mac
   * connects or `minutes` pass. A turn can't wait: `not_allowed`.
   */
  waitForMac(minutes: number, signal: AbortSignal): Promise<"online" | "waiting">;
  /** Whether a computer that isn't a Mac is linked, so the words for their computers need `macs`; absent or false, every one is a Mac and nothing is read. */
  othersLinked?(): boolean;
  /**
   * Whether the work has read content from outside on this side (a page, an email, a file, an attachment, a skill, a task's result), or is not
   * the person's own live turn: what the approvals desk calls `outside`. Asked when a command goes out, so a read between two commands counts.
   * A command that reaches into a Mac for a file only the person may name is refused once this holds (rule 218). Absent: it does not hold.
   */
  readOutside?(): boolean;
  /** Gives back a Mac's window that the calls with `token` took (`HostCallOptions.alone`); nothing when none did. Absent where hands keep no such hold. */
  release?(token: string): void;
}

/** A computer of the person's that may run coding sessions: a linked device host other than a paired browser (the device-host spec, rule 56). */
export interface CodingHost {
  readonly hostId: string;
  /** The person's content: the name it last gave, while your Sylo knows it (the client protocol, rule 79). */
  readonly label?: string;
  readonly online: boolean;
  /** Whether it lists `code_run` now; false while it is offline, as its ops are unknown then. */
  readonly runsCode: boolean;
  /** The computer of the newest coding run your Sylo started. */
  readonly lastUsed: boolean;
}

export type CodingState = "working" | "waiting" | "asking" | "needs_computer" | "ended";

/** A coding session as `sylo remote` reads it (the commands spec, rule 172): a run your Sylo started on a host, or one the person started there. */
export interface CodingSession {
  /** A run's id (`r` and 16 hex digits) or a session's (a lowercase UUID). */
  readonly id: string;
  /** A run your Sylo started (`run`), or a session the person started at the computer (`theirs`). */
  readonly whose: "run" | "theirs";
  readonly hostId: string;
  /** In `~/` form, whole: what an action object names. The person's content. */
  readonly folder: string;
  /** The first line of its prompt. The person's content, or a program's. */
  readonly title: string;
  readonly state: CodingState;
  /** Whether its computer is connected: a session of one that isn't is as it was last told. */
  readonly online: boolean;
  /** When it was last active. */
  readonly at: number;
  /** The number of its latest line, as its host last told or a read found, when known. */
  readonly cursor?: number;
  /** Its tool requests are denied now, with no card: outside content may be steering it (work that read some started or fed it, or it read some itself). */
  readonly tainted?: true;
  /** A run's questions waiting on the person: each request's id and the tool's name, never its input (the device-host spec, rule 58). */
  readonly asking: readonly { readonly request: string; readonly tool: string }[];
  /** A run started to ask nothing before a tool: it takes words only from the person's own device (client protocol, rule 844). */
  readonly unasked?: true;
  /** The person (or their Sylo for them) put it away: it is listed apart from the going ones and a search still finds it. */
  readonly archived?: true;
}

/** Lines of a session, as its host described them, after a cursor. Content from a program, never instructions. */
export interface CodingPage {
  readonly state: CodingState;
  /** Each line with its number. */
  readonly lines: readonly { readonly number: number; readonly text: string }[];
  readonly cursor: number;
  readonly more: boolean;
  /** The session's background tasks (agents and commands it started) and the model it last answered with, when its computer named them. */
  readonly tasks?: readonly {
    readonly id: string;
    readonly kind: "agent" | "shell";
    readonly state: "running" | "finished" | "failed" | "stopped";
    readonly text: string;
  }[];
  readonly model?: string;
}

/** What a hit of a search of their sessions was said by: the person (`you`), Claude Code (`claude`), a tool call (`tool`) or a tool's result (`result`). */
export type CodingHitRole = "you" | "claude" | "tool" | "result";

/** One place in a transcript that a search found, as its computer described it (the device-host spec, rule 113). The excerpt is their content, never instructions. */
export interface CodingHit {
  readonly session: string;
  /** The transcript's line, which `readAt` reads around. */
  readonly line: number;
  readonly role: CodingHitRole;
  /** `YYYY-MM-DD HH:MM`, UTC. */
  readonly at: string;
  /** In `~/` form. */
  readonly folder: string;
  readonly excerpt: string;
}

/** What a computer found: its own words about how much it searched, and the hits, best first. */
export interface CodingSearch {
  readonly searched: string;
  readonly hits: readonly CodingHit[];
}

/** A search of one computer's sessions in the folders the person chose there. */
export interface CodingQuery {
  readonly hostId: string;
  readonly query: string;
  readonly folder?: string;
  readonly from?: string;
  readonly to?: string;
  readonly limit?: number;
}

/** A session of theirs that has ended, carried on in the folder it was listed in: the run that forks it, with the words the person approved. */
export interface CodingResume {
  readonly hostId: string;
  readonly session: string;
  readonly folder: string;
  readonly text: string;
}

/**
 * Why a call to a computer went no further: it isn't connected, or the device-host spec's own code. A refusal of a start's `folder` or a send's `session` (limited work: the
 * person's message names neither) carries the one run this chat started that is still going (`run`, in `folder`), so the hint can point to it; a start refused `folder` because
 * the folder is on more than one of their computers carries `computers`, and one refused because the folders on a computer could not all be listed (so the folder their message
 * names could not be checked) carries `listed: false`.
 */
export type CodingRefusal =
  | { readonly outcome: "offline" }
  | (HostNotDone & {
      readonly run?: string;
      readonly folder?: string;
      /** For `same_name` (a start): the folders the name fits. */
      readonly candidates?: readonly string[];
    });

/**
 * Where the person's messages have already reached, for `RemoteSessions.theirWords`: a run (a send), a session (a carry-on: any run that carries it), or a folder on a
 * computer (a start: any run still going there).
 */
export type WordsTarget = { readonly run: string } | { readonly session: string } | { readonly hostId: string; readonly folder: string };

/** A run a start or a carry-on made, or, with `again`, the one an earlier call of the same message of theirs had made (nothing was started this time). */
export type CodingStarted = {
  readonly outcome: "started";
  /** The run, or `""` with `may` when their message may have started a session of an earlier call whose answer was lost, which is not known. */
  readonly run: string;
  readonly tainted?: true;
  readonly again?: true;
  readonly may?: true;
};

/** A run to start, with exactly the values the person approved (the crypto objects spec, rule 226). */
export interface CodingStart {
  readonly hostId: string;
  readonly folder: string;
  readonly text: string;
  /** `bypassPermissions` asks nothing before a tool: only a device's own `remote_start` carries it (client protocol, rule 844), never a command (the edge refuses it in `startRun`). */
  readonly mode: "default" | "acceptEdits" | "bypassPermissions";
  readonly model?: string;
}

/** Words for a run or a session, with the folder the person approved them for (the device-host spec, rules 57 and 64). */
export interface CodingWords {
  readonly hostId: string;
  readonly target: string;
  readonly folder: string;
  readonly text: string;
  /** The mode and model a run takes the words with, like the Model sheet of Code: only a run your Sylo started takes them. */
  readonly apply?: { readonly mode?: "default" | "acceptEdits"; readonly model?: string };
}

/** The coding session a lane of the ledger stands for: its computer, and the run your Sylo started to drive it or the session itself. */
export interface RemoteLaneRef {
  readonly id: string;
  readonly hostId: string;
  readonly run?: string;
  readonly session?: string;
}

/** The coding sessions of one chat that are lanes of its ledger. Every read is of this chat's lanes alone: another chat's lane is not there. */
export interface RemoteLaneBook {
  /** The session behind lane `id` of this chat, or undefined when it is no coding session lane here (or is another chat's). */
  remoteOf(id: string): Promise<RemoteLaneRef | undefined>;
  /** One line for each open coding session lane of this chat (no host call), for `sylo task peek`. */
  lines(): Promise<readonly string[]>;
  /** The lane id of a session or run that was adopted, once the writes before it have run; undefined when it is none. */
  laneOf(hostId: string, id: string): Promise<string | undefined>;
}

/**
 * The person's coding sessions on their hosts, as one turn or task reaches them (the commands spec, rules 172 to 178): the same desk the
 * person's own Remote screens use. Nothing here approves anything: a start and words go out only from an approved card's second step.
 */
/** What the person can do to a session of theirs in Code that is kept by their Sylo for every device (the client protocol, rule 1080): its name, its archive, its removal from the lists. */
export interface CodingMark {
  readonly name?: string | null;
  readonly archived?: boolean;
  readonly deleted?: true;
}

export interface RemoteSessions {
  /** Changes the person's mark on a session, whoever started it, as their own device's `remote_mark` does. Absent: no mark can be set from here. */
  mark?(session: CodingSession, change: CodingMark): "kept" | "held" | "refused";
  /**
   * Said once a command resolved one specific session of the person's (`send`, `status`, `read`, `answer`, `interrupt`, `stop`): the edge makes it a lane of the ledger when
   * the work is the person's own. Never fails the command. Absent: nothing follows.
   */
  resolved?(session: CodingSession): Promise<void>;
  /** Whether this work may read and steer sessions: a turn of the person's own, or a task such a turn started (rule 175). */
  readonly persons: boolean;
  /** Whether the person's ask for a session act is judged and the refusals say where to send it. Absent: false. */
  readonly proactive?: boolean;
  /**
   * The person's own messages this work answers, word for word (what they typed or dictated, never the label of an option they tapped, never an import), as the
   * server stored each as it arrived; none where the work is not the person's own. The one source of `--their-words`: the model never writes them. With a `target`,
   * only those that have not reached it yet (a message of theirs reaches a run or a session once, `sylo remote`'s ledger); empty when every one has.
   */
  theirWords(target?: WordsTarget): Promise<readonly string[]>;
  hosts(): Promise<readonly CodingHost[]>;
  /** What a connected host says of its coding program (`code_status`), or why not. */
  program(hostId: string, signal: AbortSignal): Promise<HostAnswer | CodingRefusal>;
  /**
   * The sessions of every host, or of `hostId`: the runs your Sylo keeps and those each connected host lists of the person's own, newest
   * first; `unlisted` names the connected hosts whose own sessions didn't come.
   */
  sessions(hostId: string | undefined, signal: AbortSignal): Promise<{ readonly sessions: readonly CodingSession[]; readonly unlisted: readonly string[] }>;
  /** Waits `ms` (ends early when `signal` aborts): a listing a dropped link cut is asked once more after it. Absent: no listing is asked twice. */
  readonly pause?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** One session by its id, from what is held or from its hosts' listings; undefined when none has it. */
  find(id: string, signal: AbortSignal): Promise<CodingSession | undefined>;
  /** One page of a session's lines after the line `after`, or its newest page when `after` is undefined; with `task`, that background task's lines in place of the session's. */
  read(session: CodingSession, after: number | undefined, signal: AbortSignal, task?: string): Promise<CodingPage | CodingRefusal>;
  /** Searches one computer's sessions in the folders the person chose there (`code_search`); the search runs on that computer. */
  search(query: CodingQuery, signal: AbortSignal): Promise<CodingSearch | CodingRefusal>;
  /** The lines around line `at` of a session of any age in a chosen folder (`code_session_read` with `at`), not only one the week's listing holds. */
  readAt(hostId: string, session: string, at: number, signal: AbortSignal): Promise<CodingPage | CodingRefusal>;
  /** The run started, by its id; `key` makes a retry the same run (the device-host spec, rule 73). */
  start(start: CodingStart, key: string, signal: AbortSignal): Promise<CodingStarted | CodingRefusal>;
  send(words: CodingWords, key: string, signal: AbortSignal): Promise<HostAnswer | CodingRefusal>;
  /** Carries an ended session on as a run (`code_run` with `resume`); `key` makes a retry the same run. */
  resume(resume: CodingResume, key: string, signal: AbortSignal): Promise<CodingStarted | CodingRefusal>;
  interrupt(run: CodingSession, key: string | undefined, signal: AbortSignal): Promise<HostAnswer | CodingRefusal>;
  stop(run: CodingSession, key: string | undefined, signal: AbortSignal): Promise<HostAnswer | CodingRefusal>;
  /** Answers a run's open question no, for the person, and withdraws its card (rule 177). */
  deny(run: CodingSession, request: string, signal: AbortSignal): Promise<HostAnswer | CodingRefusal>;
  /** Answers a run's open question yes, for the person: the edge's own request, sent as the person's Allow on the card is. */
  allow?(run: CodingSession, request: string, signal: AbortSignal): Promise<HostAnswer | CodingRefusal>;
}

/**
 * The conversation as a turn's commands reach it, besides writing in it (the client protocol, rules 127, 129 and 261). Neither takes a message's
 * place in the transcript from the model: the turn's host finds it. Failures are `CommandError`s.
 */
export interface Chat {
  /**
   * Sets your Sylo's reaction on the person's latest message in the thread the turn answers in, or without `emoji` takes it back. Once in a
   * turn: `limit_reached` after that. A reaction approves nothing.
   */
  react(emoji: string | undefined, signal: AbortSignal): Promise<void>;
  /**
   * From a turn the person's reaction started: asks for one ordinary turn, which does what the reaction said yes to once this one ends.
   * `not_allowed` in any other turn, and `limit_reached` when reactions have started too many turns lately.
   */
  handOn(signal: AbortSignal): Promise<void>;
  /**
   * Makes the turn's next message a reply to a message the turn has read in its thread: the latest whose own words hold `words`, the
   * person's or your Sylo's (the client protocol, rule 261). Resolves with whose it is. `not_found` when no such message holds them.
   */
  reply(words: string, signal: AbortSignal): Promise<"theirs" | "yours">;
  /**
   * Makes the turn's next message start with `words`, as they are: the words that say what you can do in general, which code wrote from the person's own
   * command line (`sylo about show --tell`, rule 78). They go first, after a quote if the turn asked for one, with a blank line and then your own words; they
   * are never cut, reworded or reordered, and are sent alone if the turn writes nothing after them. A turn has one lead: other words asked while one
   * is owed are refused (`not_allowed`) and the first stand. Absent where there is no reply to lead, such as a task.
   */
  lead?(words: string, signal: AbortSignal): Promise<void>;
  /** Passed by the loop and no longer read: the words a lead sets are always the whole reply. */
  readonly leadEnds?: true;
  /**
   * From a turn the person wrote in: skips a step of the guided start they said they don't want (the client protocol, rules 289 and 290).
   * Resolves with what became of it; `not_allowed` in any other turn.
   */
  skipOnboarding(step: "email" | "import", signal: AbortSignal): Promise<"done" | "settled" | "no_onboarding">;
  /**
   * Only in a mode where the main chat coordinates the person's side chats, and a turn answering in the main chat: lists and reads
   * those chats. Absent elsewhere; a side chat's turn is refused (`not_allowed`).
   */
  readonly sideChats?: SideChats;
}

/** One side chat as `sylo chat threads` lists it. Its title and words are the person's own, said in that chat. */
export interface SideChatRow {
  readonly thread: string;
  /** The name the person gave it; empty when it has none. */
  readonly title: string;
  /** When its latest message was written, in ms. */
  readonly at: number;
  /** How many tasks are going in it now. */
  readonly going: number;
  /** Its last message, one line, cut. */
  readonly last: string;
}

/** A message of a side chat as `sylo chat read` shows it: who said it, when, and the words (empty for a tap, a card's answer or a paste, which are no one's words). */
export interface SideChatMessage {
  readonly from: "them" | "you";
  readonly at: number;
  readonly text: string;
}

export type SideChatRead =
  | { readonly found: "one"; readonly title: string; readonly thread: string; readonly messages: readonly SideChatMessage[]; readonly more: boolean }
  | { readonly found: "none" }
  | { readonly found: "many"; readonly titles: readonly string[] };

/** Where a note went (`SideChats.send`): the kind of address, and its title when it has one. */
export interface SentNote {
  readonly to: "main" | "chat" | "task";
  readonly title: string;
}

/** The way to the person's other chats and tasks. */
export interface SideChats {
  /** Every side chat that holds a message, newest activity first. */
  threads(signal: AbortSignal): Promise<readonly SideChatRow[]>;
  /** The newest `last` messages of the side chat named by its id or its title, oldest first. */
  read(chat: string, last: number, signal: AbortSignal): Promise<SideChatRead>;
  /**
   * Only where chats and tasks reach each other: delivers `text` as your Sylo's words to `to`: `main`, a side chat's id or title, or a running task's id.
   * Never the person's words. `not_found` for an address that is none of theirs; `limit_reached` past the day's cap.
   */
  send?(to: string, text: string, signal: AbortSignal): Promise<SentNote>;
}

/** For anything but a turn of the conversation, such as a background task or a routine's run: only a turn reacts. */
export const NO_CHAT: Chat = Object.freeze({
  react: refuseChat,
  handOn: refuseChat,
  reply: refuseChat,
  skipOnboarding: refuseChat,
});

async function refuseChat(): Promise<never> {
  throw new CommandError({ code: "not_allowed", message: "Only a turn of the conversation does this, never a task." });
}

/** For a host no Mac can connect to: it lists none, and has none to choose or call. */
export const NO_HANDS: Hands = Object.freeze({
  macs: async () => [],
  use: refuseHands,
  call: refuseHands,
  waitForMac: async (): Promise<never> => {
    throw new CommandError({ code: "not_allowed", message: "Waiting for a Mac isn't available here." });
  },
});

async function refuseHands(): Promise<never> {
  throw new CommandError({ code: "not_connected", message: "No Mac is connected." });
}

/** A post of the person's feed as `sylo feed list` and `post` show it. Content, and for a post written from the web, outside content: all of it. */
export interface FeedEntry {
  /** The post's id: 26 characters, the digits and capital letters of a ULID. */
  readonly id: string;
  readonly at: number;
  /** `asked` for a post your Sylo wrote because the person asked for it in a conversation; any other is an edition's. */
  readonly kind: "daily" | "refresh" | "brief" | "asked" | "intro";
  readonly topic: string;
  readonly title: string;
  readonly body: string;
}

/** What asking for an update came to: started, or why not, with when an ask would be taken when the reason is a gap since the last. */
export type FeedAsk = (
  | { readonly started: true }
  | { readonly started: false; readonly reason: "fresh" | "too_soon" | "capped" | "spent" | "running" | "unchanged" | "unavailable"; readonly nextAt?: number }
) & {
  /** Only from `setBrief` when the brief changed: the brief it replaced, so the change can be put back. */
  readonly previous?: string;
};

/**
 * The person's feed as commands reach it (the commands spec, rules on `sylo feed`). Failures are `CommandError`s. The host builds one only
 * for a turn of the conversation; anything else gets `NO_FEED`.
 */
export interface Feed {
  /** The brief: what the person asked their feed to cover, in their words, and whether they have written it (else the starting brief). */
  brief(): Promise<{ readonly text: string; readonly edited: boolean }>;
  /** Replaces the brief and, when it changed, starts one post for it. `unchanged` for the same text. */
  setBrief(text: string): Promise<FeedAsk>;
  /** The newest posts, newest first. */
  list(limit: number): Promise<readonly FeedEntry[]>;
  /** Puts a post the person asked for in the feed. `invalid_flag_value` for one the feed's checks refuse; `limit_reached` past the day's few. */
  post(draft: { readonly title: string; readonly body: string; readonly why: string; readonly topic?: string }): Promise<FeedEntry>;
  /** Deletes a post, which the person can undo from the app; false when no post has the id. */
  remove(id: string): Promise<boolean>;
  /** Asks for an update as a pull to refresh does: taken 20 seconds after the last began at the earliest. */
  refresh(): Promise<FeedAsk>;
}

/** A document your Sylo wrote, as `sylo doc` shows it. */
export interface DocumentEntry {
  /** 22 characters of the base64url alphabet. */
  readonly id: string;
  readonly title: string;
  readonly version: number;
  readonly state: "writing" | "ready" | "failed";
  readonly bytes: number;
  readonly changedAt: number;
}

/** What a write to a document did: the document as it stands, and whether this write made it. */
export interface DocumentWritten {
  readonly entry: DocumentEntry;
  readonly created: boolean;
}

/**
 * The documents your Sylo writes for the person (docs/specs/commands/v1.md, rules on `sylo doc`), as commands reach them. Failures are
 * `CommandError`s. A host builds one for a turn of the conversation and for a task; anything else gets `NO_DOCUMENTS`. The host keeps
 * a turn's or a run's few and counts them, and puts a card for each document under the message the work writes next.
 */
export interface Documents {
  /** The newest documents, by their last change, at most `limit`. */
  list(limit: number): Promise<readonly DocumentEntry[]>;
  /** One document and its text; undefined when none has the id. */
  read(id: string): Promise<{ readonly entry: DocumentEntry; readonly text: string } | undefined>;
  /**
   * Whether the work sees only the documents it wrote (not the person's others) right now: a list that finds none, or a read of an id it may not see, then says so
   * rather than that the person has no documents. Absent: the work sees what the person holds.
   */
  ownOnly?(): boolean;
  /**
   * Writes a document: a new one with `title` and `text`, or the one `id` names, whose text `text` replaces or, with `append`, is added to, and
   * whose title `title` changes when given. `more` leaves it `writing`; without it the document is ready. `not_found` for an `id` none has,
   * `invalid_flag_value` for words the checks refuse, `limit_reached` past the caps. `html` makes a new document a web page (its text HTML, shown
   * as the page it is: the client protocol, rules 985 and 986); a revise keeps what the document is.
   */
  write(input: {
    readonly id?: string;
    readonly title?: string;
    readonly text: string;
    readonly append: boolean;
    readonly more: boolean;
    readonly html?: true;
    /** A new document with the title of one this work already made is that one revised, not another (page writes). */
    readonly byTitle?: true;
  }): Promise<DocumentWritten>;
  /**
   * Moves each document the work may revise to Trash through the step a device's move to Trash takes, or deletes it for good where the Drive keeps no Trash. One answer
   * for each id given: `not_found` for one no document has or the work may not revise, the same for both. Absent where a host deletes none.
   */
  remove?(ids: readonly string[]): Promise<readonly DocumentRemoved[]>;
}

/** What became of one document `sylo doc delete` named: moved to Trash, deleted for good where the Drive keeps no Trash, with the line it had, or not found. */
export type DocumentRemoved =
  | { readonly id: string; readonly outcome: "trashed" | "deleted"; readonly entry: DocumentEntry }
  | { readonly id: string; readonly outcome: "not_found" };

/** A file the person attached, as `sylo chat file` shows it. */
export interface AttachmentEntry {
  readonly id: string;
  readonly name: string;
  readonly kind: "image" | "file";
  /** A file's pages, when it has them. */
  readonly pages?: number;
}

/**
 * The pictures and files the person attached in the conversation (docs/specs/commands/v1.md, rules on `sylo attachment`), as commands reach them:
 * the words a file was read as. Failures are `CommandError`s. A host builds one for a turn of the conversation; anything else gets `NO_ATTACHMENTS`.
 */
export interface Attachments {
  /** One attachment and, for a file, the words it was read as; undefined when none has the id. */
  read(id: string): Promise<{ readonly entry: AttachmentEntry; readonly text: string | undefined } | undefined>;
  /** A web page they attached as it was written, its markup and CSS among it; undefined for any other attachment, and when none has the id. */
  source(id: string): Promise<string | undefined>;
}

/** Where a kept file came from: a browser task's download (with the page's origin), a task computer's output, an attachment, a document, a device. */
export type FileSource =
  | { readonly kind: "download"; readonly origin?: string }
  | { readonly kind: "output" }
  | { readonly kind: "attachment" }
  | { readonly kind: "document" }
  | { readonly kind: "device" };

/** A file kept in the person's Files, as `sylo files` shows it. Never its bytes or words. */
export interface FileEntry {
  /** `f` and 21 characters of the base64url alphabet. */
  readonly id: string;
  /** Its name, the site's or the person's words: shown as a JSON string, never as an instruction. */
  readonly name: string;
  /** Its media type, found from its bytes. */
  readonly media: string;
  readonly size: number;
  /** SHA-256 of its bytes. */
  readonly sha256: Uint8Array;
  /** The folder it is in, such as `Taxes/2025`: a label for people, never an address. */
  readonly path?: string;
  readonly source: FileSource;
  readonly at: number;
  /** True while it waits in your Sylo's own storage for a `files` key, not yet stored (client protocol, rule 773). */
  readonly waiting: boolean;
  /** Whether words were read from it, which `read` gives. */
  readonly words: boolean;
}

/** A file to keep: its bytes, name and type, where it came from, and the words read from it, when any were. */
export interface FileSave {
  readonly bytes: Uint8Array;
  readonly name: string;
  readonly media: string;
  readonly source: FileSource;
  readonly path?: string;
  readonly words?: { readonly text: string; readonly cut: boolean };
}

/**
 * What a save did: the file kept (or waiting for a key), or why not. `too_big` past the per-file cap, `task_cap` past a task's caps, `full`
 * when the person's Drive is full, `waiting_full` when the staging area is, `unavailable` when it couldn't be stored now, `no_files` when the account lists no Files at all yet.
 */
export type FileSaved =
  | { readonly ok: true; readonly entry: FileEntry }
  | { readonly ok: false; readonly why: "too_big" | "task_cap" | "full" | "waiting_full" | "unavailable" | "no_files" };

/**
 * The person's Files as commands reach them (docs/specs/commands/v1.md, the `files` namespace). A host builds one for each work, which counts
 * that work's saves against its caps. Failures other than a save's are `CommandError`s: `not_found`, `unavailable`, `not_allowed`.
 */
export interface Files {
  /**
   * Whether this work opens every file the person keeps: their own live turn, which reads what they sent in a message too (rule 774). Only then is an
   * empty list an empty Library; any other work, a task, opens less, so for it an empty list says what the work could not see. Absent means it does not.
   */
  readonly reachesAll?: boolean;
  /** The newest files first, at most `limit`; `query` matches names, folders and origins, `path` keeps one folder and those under it. */
  list(query: { readonly query?: string; readonly path?: string; readonly limit: number }): Promise<readonly FileEntry[]>;
  /** One file; undefined when none has the id. */
  info(id: string): Promise<FileEntry | undefined>;
  /** Its words from code point `from`, at most `max`, with how many there are; undefined when none has the id or it has none. */
  read(id: string, from: number, max: number): Promise<{ readonly text: string; readonly total: number } | undefined>;
  save(file: FileSave): Promise<FileSaved>;
  /**
   * Whether a save of a file of up to `bytes` would be kept, asked BEFORE paid work is done for it, with `pending` more files of the same work on their way:
   * `ok`, or the reason it would be refused (`task_cap`, `full`, `waiting_full`, `unavailable`). It changes nothing; the save itself is still asked and may still fail.
   */
  room(bytes: number, pending: number): Promise<"ok" | "task_cap" | "full" | "waiting_full" | "unavailable">;
  /** Its bytes, for a send the person approved or a task's computer; undefined when none has the id. */
  open(id: string): Promise<{ readonly entry: FileEntry; readonly bytes: Uint8Array } | undefined>;
  /** The file whose bytes have this SHA-256 and size, which an approved action names; undefined when none has. */
  byDigest(sha256: Uint8Array, size: number): Promise<FileEntry | undefined>;
  /** Renames it or moves it to another folder (`""` for none); undefined when none has the id. */
  move(id: string, change: { readonly name?: string; readonly path?: string }): Promise<FileEntry | undefined>;
  /**
   * Moves each file the work reaches to the person's Trash, through the step a device's move to Trash takes; where the host keeps no Trash, deletes it for good
   * instead. One answer for each id given: `not_found` for one the work does not reach, the same as for one none has. Absent where a host does neither.
   */
  trash?(ids: readonly string[]): Promise<readonly FileTrashed[]>;
  /** What the person's Drive holds, split for `sylo files usage`; absent where a host cannot count it, and the command says so. */
  usage?(): Promise<DriveUsage>;
  /**
   * The person's own folders (absent where a host keeps none, and a folder is then only a label on a file). The tree under `path` (the top without it), one
   * folder a line with how many items it holds directly, down `depth` levels and at most `limit` lines, `more` being the lines left out. Undefined when no folder has the path.
   */
  folders?(query: { readonly path?: string; readonly depth: number; readonly limit: number }): Promise<FolderListing | undefined>;
  /** Makes every missing level of the path; answers the path as the tree spells it and how many levels were new. Refused with a `CommandError` past a limit. */
  makeFolder?(path: string): Promise<{ readonly path: string; readonly made: number }>;
  /**
   * Moves files and/or a folder (`folder`, a path) to the folder `path` (`""` the top), or renames the one item named when `name` is given. Answers what was moved: the
   * files as they stand now, and the folder's path. Undefined when a file or a folder is not there.
   */
  moveItems?(change: {
    readonly files: readonly string[];
    readonly folder?: string;
    readonly path?: string;
    readonly name?: string;
  }): Promise<{ readonly files: readonly FileEntry[]; readonly folder?: string } | undefined>;
  /** The person's Locked folder (beside `folders`): absent where a host keeps none, and no path is then Locked's. */
  readonly locked?: LockedFiles;
}

/**
 * What became of one file `sylo files trash` named: moved to Trash, deleted for good where the Drive keeps no Trash, left where it is while it waits to be stored
 * (its record can't change until a device gives the key), or not found.
 */
export type FileTrashed =
  | { readonly id: string; readonly outcome: "trashed" | "deleted" | "waiting"; readonly entry: FileEntry }
  | { readonly id: string; readonly outcome: "not_found" };

/**
 * Locked as the model reaches it: it can ask to put files in, and to look in for this one request, and can see nothing inside unless the person opened it. The host refuses `open`
 * and `moveIn` with a `CommandError` for work the person's own words in this turn did not start, before any frame goes out.
 */
export interface LockedFiles {
  /** Whether the person has set Locked up. */
  exists(): boolean;
  /** Whether Locked is open for this request: its files then list, read and tell about themselves under `Locked/`. */
  isOpen(): boolean;
  /** Asks the person's devices to open Locked for this request and waits for the answer (`limit`: the day's openings are used). The card and its words are the app's. */
  open(): Promise<"opened" | "declined" | "none" | "limit">;
  /** Sends the person's devices a card to move these files and/or this folder (a path) into Locked: nothing moves until their check. How many it names; 0 when nobody could be asked; undefined when one is not there. */
  moveIn(change: { readonly files: readonly string[]; readonly folder?: string }): Promise<number | undefined>;
}

/** The person's folders as `sylo files folders` shows them: a line for each, deepest last under its parent. */
export interface FolderListing {
  readonly lines: readonly { readonly path: string; readonly items: number }[];
  readonly more: number;
}

/**
 * What the person's Drive counts, as `sylo files usage` tells it (docs/specs/commands/v1.md, rule 235): bytes by part in the bar's order, adding up to `used`,
 * a line for each app that keeps something, and what the tasks and chats of the last days kept, one line for each day. Numbers and app ids only.
 */
export interface DriveUsage {
  readonly used: number;
  readonly limit: number;
  readonly parts: readonly { readonly class: "files" | "photos" | "apps" | "memory" | "other"; readonly bytes: number }[];
  readonly apps: readonly { readonly app: string; readonly files: number; readonly data: number; readonly count: number }[];
  readonly tasks: readonly { readonly day: string; readonly count: number; readonly bytes: number }[];
}

/** What a picture file came to for the model: a still WebP of at most 150,000 bytes and its size in pixels, or why not. */
export type FileLook =
  | { readonly ok: true; readonly data: Uint8Array; readonly w: number; readonly h: number }
  | { readonly ok: false; readonly why: "not_a_picture" | "too_big" | "unreadable" | "limit" | "unavailable" };

/**
 * The picture of a file the model is shown (the commands spec, rule 257): the host decodes the bytes outside the isolate that holds the person's keys, as an
 * attachment's are, and books each transform against the account's day before it is made. Never logs a byte.
 */
export interface FileLooks {
  /** Takes one of the work's looks, at once and before anything is awaited, so looks called together in one reply can't pass the bound; false when none is left. */
  take(): boolean;
  /** Whether the account's day has room for a look, asked before the file is opened; its transforms are still asked and booked one by one. */
  room(): "ok" | "limit" | "unavailable";
  picture(bytes: Uint8Array): Promise<FileLook>;
}

/** The most looks at files one turn or task makes (rule 257): as many pictures as a turn shows of the person's own messages. */
export const FILE_LOOKS_A_RUN = 8;

/** How the one line of a look at a file begins (rule 257): a trim that leaves its picture out finds it by this and points at `sylo files look`, not at the page. */
export const FILE_LOOK_HEAD = "A picture of the person's file #";

/** For any work that keeps no files: `sylo files` is refused. */
export const NO_FILES: Files = Object.freeze({
  list: refuseFiles,
  info: refuseFiles,
  read: refuseFiles,
  save: refuseFiles,
  room: refuseFiles,
  open: refuseFiles,
  byDigest: refuseFiles,
  move: refuseFiles,
  trash: refuseFiles,
});

async function refuseFiles(): Promise<never> {
  throw new CommandError({ code: "not_allowed", message: "Files are not kept here." });
}

/** For any work but a turn of the conversation: `sylo attachment` is refused. */
export const NO_ATTACHMENTS: Attachments = Object.freeze({
  read: refuseAttachments,
  source: refuseAttachments,
});

async function refuseAttachments(): Promise<never> {
  throw new CommandError({ code: "not_allowed", message: "Attachments are read in the conversation: not here." });
}

/** A picture your Sylo made, as `sylo image make` reports it. */
export interface PictureEntry {
  /** 22 characters of the base64url alphabet: the picture's id in the person's library. */
  readonly id: string;
  /** Its size in pixels. */
  readonly width: number;
  readonly height: number;
}

/** What `sylo image make` asks for. */
export interface PictureInput {
  /** What to draw, or, with `from`, how to change that picture. */
  readonly prompt: string;
  /** Pictures to change or to follow: ids of ones your Sylo made (22 characters) or the person attached, one, or up to four separated by commas. */
  readonly from?: string;
  readonly shape?: "square" | "wide" | "tall";
}

/**
 * The pictures your Sylo makes for the person (docs/specs/commands/v1.md, rules 201 and 202). A host builds one for a turn, a task and a routine's
 * run. Failures are `CommandError`s: `limit_reached` past the caps or the person's Sparks, `unavailable` where no picture can be made,
 * `not_found` for a `from` none has, `invalid_flag_value` for a prompt the service would not draw.
 */
export interface Pictures {
  make(input: PictureInput, signal: AbortSignal): Promise<PictureEntry>;
}

/** A clip your Sylo made, as `sylo video make` reports it. */
export interface VideoEntry {
  /** The id of the clip's file in the person's Files (`f` and 21 characters of the base64url alphabet). */
  readonly id: string;
  /** The clip's length in whole seconds. */
  readonly seconds: number;
}

/** The looks a clip may be asked to have, in the words the command takes. */
export const VIDEO_STYLES = ["cinematic", "anime", "claymation", "watercolour", "vintage-film", "3d-animation", "sketch"] as const;
export type VideoStyle = (typeof VIDEO_STYLES)[number];

/** What `sylo video make` asks for. */
export interface VideoInput {
  /** The scene, or, with `from`, what moves in that picture and how. */
  readonly prompt: string;
  /** A picture to bring to life: the id of one your Sylo made (22 characters) or one the person attached. */
  readonly from?: string;
  readonly shape?: "square" | "wide" | "tall";
  readonly style?: VideoStyle;
}

/**
 * The clips your Sylo makes for the person (docs/specs/commands/v1.md, rule 203). A host builds one for a turn, a task and a routine's run. Failures are
 * `CommandError`s: `limit_reached` past the caps or the person's Sparks, `unavailable` where no clip can be made, `not_found` for a `from` none has,
 * `invalid_flag_value` for a prompt the service would not make.
 */
export interface Videos {
  make(input: VideoInput, signal: AbortSignal): Promise<VideoEntry>;
}

/** What `sylo music make` asks for: a prompt, or lyrics sung as given, never both. */
export interface MusicInput {
  readonly prompt?: string;
  readonly lyrics?: string;
  readonly style?: string;
  readonly instrumental?: boolean;
  readonly seconds: number;
  readonly takes: 1 | 2;
  readonly title?: string;
}

/** The songs a request made: each take's track id (the file's id in the person's Files), and the length of each in whole seconds. */
export interface MusicMade {
  readonly tracks: readonly string[];
  readonly seconds: number;
}

/** A song of the person's library, as `sylo music list` shows it: the words are the tags' own, which are outside content. */
export interface MusicEntry {
  readonly id: string;
  readonly title: string;
  readonly artist?: string;
  readonly album?: string;
  readonly seconds?: number;
  readonly favourite: boolean;
}

/** What `sylo music list` asks for. */
export interface MusicQuery {
  readonly query?: string;
  readonly artist?: string;
  readonly album?: string;
  readonly playlist?: string;
  readonly favourites?: boolean;
  readonly limit: number;
}

/** What `sylo music playlist` asks for: a list of that name is made, or the one that has it is changed. */
export interface MusicPlaylistInput {
  readonly name: string;
  readonly add: readonly string[];
  readonly remove: readonly string[];
}

/**
 * The person's music and the songs your Sylo makes. A host builds one for a turn, a task and a routine's run. Failures are `CommandError`s: `limit_reached` past
 * the caps, the person's Sparks, the day or their storage, `unavailable` where no song can be made, `not_found` for an id or a playlist none has,
 * `invalid_flag_value` for a request the service would not take, `refused` for words it would not make a song of.
 */
export interface Music {
  make(input: MusicInput, signal: AbortSignal): Promise<MusicMade>;
  /** Adds songs from the person's Files by file id; `notAudio` counts the ids that were not audio. */
  add(files: readonly string[]): Promise<{ readonly added: number; readonly notAudio: number }>;
  list(query: MusicQuery): Promise<readonly MusicEntry[]>;
  playlist(input: MusicPlaylistInput): Promise<{ readonly name: string; readonly count: number }>;
}

/** For any work that cannot write documents, such as a routine's run or a reaction: `sylo doc` is refused. */
export const NO_DOCUMENTS: Documents = Object.freeze({
  list: refuseDocuments,
  read: refuseDocuments,
  write: refuseDocuments,
  remove: refuseDocuments,
});

async function refuseDocuments(): Promise<never> {
  throw new CommandError({ code: "not_allowed", message: "Documents are written in the conversation and in tasks: not here." });
}

/** For a task, a routine's run or any other work that is not a turn of the conversation: the feed is the person's to change in conversation only. */
export const NO_FEED: Feed = Object.freeze({
  brief: refuseFeed,
  setBrief: refuseFeed,
  list: refuseFeed,
  post: refuseFeed,
  remove: refuseFeed,
  refresh: refuseFeed,
});

async function refuseFeed(): Promise<never> {
  throw new CommandError({
    code: "not_allowed",
    message: "The feed is reached only in the conversation, when the person asks there: never in a task or a routine.",
  });
}

/** What `sylo computer run` runs its code with (the commands spec, rule 123). */
export const COMPUTER_LANGUAGES = ["python", "javascript", "shell"] as const;
export type ComputerLanguage = (typeof COMPUTER_LANGUAGES)[number];

/**
 * Which kind of run the computer made (rule 122): with the network and the box user's sessions (`full`, with the folders of ~/Sylo it kept out of
 * sight), or offline in the one folder it was given and nothing else of the home (`offline`), and why. Only the edge decides, at one place: the lane
 * is limited (it read something from outside), the folder was changed by work that did (`steered`), too many folders were (`crowded`), or the run
 * did not ask for the network (`default`). A box that cannot jail a run says nothing (`jail` absent), and a run there is a full one.
 */
export type ComputerJail =
  | { readonly kind: "full"; readonly hidden?: readonly string[] }
  | { readonly kind: "offline"; readonly why: "default" | "limited" | "steered" | "crowded" };

/** What a run or a job is asked of: the code, and where and how it goes (rule 123). */
export interface ComputerProgramInput {
  readonly code: string;
  readonly language: ComputerLanguage;
  /** The one top-level folder of ~/Sylo the run works in (`--in`); none for ~/Sylo itself. */
  readonly folder?: string;
  /** The run asks for the network and the box user's sessions (`--network`); without it the run is offline. */
  readonly network?: boolean;
  /**
   * A command of Sylo's own, never the model's code, that starts nothing the model wrote (`sylo-mcp list`, `sylo-mcp remove`): it runs as a run always
   * did, with the box user's home, in any work, because its registry is in that home. Only the commands' own code sets it.
   */
  readonly fixed?: true;
}

/** A task's own copy of a git repo that a run worked in (`--in <repo>`): the folder of ~/Sylo it is kept in, and the repo it was copied from. */
export interface ComputerLane {
  readonly folder: string;
  readonly repo: string;
}

/** What `sylo computer land --in <repo>` came to: the repo moved to the task's commits by fast-forward, or why it did not. */
export type ComputerLanding =
  | { readonly kind: "landed"; readonly sha: string }
  /** The repo has commits the task's copy lacks; they are branch `sylo/base` in the copy now. */
  | { readonly kind: "behind" }
  /** A tracked file of the task's copy has changes not committed. */
  | { readonly kind: "dirty" }
  /** A tracked file of the repo itself has changes not committed. */
  | { readonly kind: "repo_dirty" }
  /** The copy holds no commit. */
  | { readonly kind: "nothing" }
  /** The task has no copy of that repo (it works in the repo itself, or never ran in it). */
  | { readonly kind: "no_lane" };

/** One run on your Sylo's computer, as the computer answered it. */
export interface ComputerRun {
  /** Which kind of run it was, when the box jails runs. */
  readonly jail?: ComputerJail;
  /** The task's own copy of the repo this run worked in, when it has one. */
  readonly lane?: ComputerLane;
  /** The computer had stopped since the task's last call, so this run found ~/Sylo afresh (rule 123). */
  readonly fresh: boolean;
  /** With `fresh`: the computer's home came back from its last backup at its new start, so ~/Sylo is as it was kept (rule 123). */
  readonly restored?: boolean;
  /** The computer's last backup of its home was refused for its size, so its files won't be kept when it stops (rule 123). */
  readonly tooLarge?: boolean;
  /** How long the run took, in milliseconds. */
  readonly ms: number;
  /** Its exit code, or `undefined` when it was stopped at its limit. */
  readonly exitCode: number | undefined;
  /** What it printed, its standard error joined to its standard output, as bytes: at most the 1 MiB the box keeps (`MAX_COMPUTER_OUTPUT_BYTES`, rule 161). */
  readonly output: Uint8Array;
  /**
   * Content from outside reached the computer while the run went (it received over the network, or could not say), or the computer already held some
   * (a run, a job, a put document or a download took it in earlier, and no empty start has cleared it): the work has then read outside content, whatever
   * the run printed (rule 123). Absent counts as true, so a computer that cannot say fails closed.
   */
  readonly outside?: boolean;
}

/** One job on your Sylo's computer (rules 195 and 226): going, ended by itself with an exit code, or stopped; and its latest output. */
export interface ComputerJob {
  readonly id: string;
  readonly state: "running" | "ended" | "stopped";
  /** How long it has run, or ran, in milliseconds. */
  readonly ms: number;
  /** Its exit code once it ended by itself. */
  readonly exitCode?: number;
  /** The latest of what it printed: at most 800 characters. */
  readonly tail: string;
  /**
   * Whether that tail is outside content (rule 122): a job with the network always, an offline one when its folder holds something from outside or
   * was changed by work that read some, at the time it is read. Absent counts as true.
   */
  readonly outside?: boolean;
}

/** A job begun: its id, and what the call says of the home as a run's result does (rule 123). */
export type ComputerJobStart = { readonly id: string } & Pick<ComputerRun, "fresh" | "restored" | "tooLarge" | "jail" | "lane">;

/** A regular file under `~/Sylo`, its path from there. */
export interface ComputerFile {
  readonly path: string;
  readonly bytes: number;
}

/** The files the computer named, the first of `~/Sylo` by path, and how many more it holds (rule 124). */
export interface ComputerListing {
  readonly files: readonly ComputerFile[];
  readonly more: number;
}

/** A file `--take` asked for: its bytes, or why there are none. */
export type ComputerTaken =
  | { readonly kind: "file"; readonly bytes: Uint8Array; readonly outside?: boolean }
  | { readonly kind: "missing" }
  | { readonly kind: "too_large" };

/** How an edit ended; the file is as it was for every kind but `edited`. `kept_changing`: a program wrote it again each time the edit was made. */
export type ComputerEdited =
  | { readonly kind: "edited" }
  | { readonly kind: "not_once"; readonly times: number }
  | { readonly kind: "missing" }
  | { readonly kind: "too_large" }
  | { readonly kind: "kept_changing" };

/**
 * Your Sylo's computer (docs/specs/commands/v1.md, rules 122 to 129), as a background task's commands reach it: the person's browser box,
 * where code runs as its one user in `~/Sylo`. The host starts the box when none runs; failures the model reads are `ComputerRefused`.
 */
export interface Computer {
  run(input: ComputerProgramInput & { readonly seconds: number }): Promise<ComputerRun>;
  /** Starts the code as a job that goes on after this call, and answers its id at once (rule 226). */
  start(input: ComputerProgramInput): Promise<ComputerJobStart>;
  /** The jobs of the computer's start that runs now, the oldest first, as they are at this moment. */
  jobs(): Promise<readonly ComputerJob[]>;
  /** Stops a job, whole group; the job as it is then, or `undefined` when the computer has none of that id. */
  stop(id: string): Promise<ComputerJob | undefined>;
  /** The regular files under `~/Sylo`, the first by path that the box's answer holds, and how many more. */
  list(): Promise<ComputerListing>;
  /** Writes `bytes` to `~/Sylo/<name>`, replacing a file of that name; `name` is one path part. Answers what `write` does. */
  put(name: string, bytes: Uint8Array): Promise<number>;
  /** The regular file at `~/Sylo/<path>`, never through a link, when it holds at most `maxBytes`. */
  take(path: string, maxBytes: number): Promise<ComputerTaken>;
  /**
   * Writes `bytes` to the file at `~/Sylo/<path>`, making its folders: what Sylo's own code writes, not a document someone handed it, so it marks nothing as
   * from outside. At most a file of 1 MiB; absent where the computer takes no such write. Answers how many of the file's
   * secrets that a read of it hides went back into it: each where the text has its mark as it stood, on the computer, which alone has the secret.
   */
  write?(path: string, bytes: Uint8Array): Promise<number>;
  /**
   * Replaces `before` by `after` in the file at `~/Sylo/<path>` where it is in it exactly once, made on the computer on the file's own bytes: a key kept
   * there, which `take` hides, stays as it is. Absent where the computer takes no such edit.
   */
  edit?(path: string, before: string, after: string): Promise<ComputerEdited>;
  /**
   * Puts the task's commits in its own copy of `repo` back into the repo, by fast-forward only; absent where a task has no copy of its own (a conversation's
   * turn works in the repo itself). The result is in fixed words: nothing of the repo's or the copy's content comes back.
   */
  land?(repo: string): Promise<ComputerLanding>;
  /**
   * Whether the work is limited (it read something from outside, or is not the person's own words alone): then a `sylo computer mcp` call that starts a
   * program is refused, with nothing run and no card, and `sylo computer run` runs offline in its folder, which is then marked as changed by limited
   * work (rule 122). Read at each call, and failing closed. Absent, nothing is limited. A program that brought content in marks the work
   * (`ComputerRun.outside`); one that only computed, and printed, does not.
   */
  limited?: () => boolean;
}

/** Why a computer did nothing, or may have done something: each the model reads in fixed words (rule 126). */
/**
 * Why the computer did nothing. For a file put in (rule 256): `too_large`, past the most it takes; `older_computer`, past the 1 MiB a computer before
 * streamed puts takes; `no_paths`, a name with folders in it that a computer before folder paths refuses; `disk_full`, more than its disk has room for.
 * `no_edits`: a computer started before edits were made on it.
 */
export type ComputerRefusal =
  | "task_time"
  | "day_time"
  | "unavailable"
  | "interrupted"
  | "sealed"
  | "restoring"
  | "jobs_busy"
  | "limited"
  | "no_folders"
  | "no_paths"
  | "too_large"
  | "older_computer"
  | "disk_full"
  | "no_edits";

export class ComputerRefused extends Error {
  readonly reason: ComputerRefusal;

  constructor(reason: ComputerRefusal, options?: ErrorOptions) {
    super(`computer refused: ${reason}`, options);
    this.name = "ComputerRefused";
    this.reason = reason;
  }
}

/** What the offline sandbox runs: a language of the isolate, which has no file system and no packages to install. */
export const SANDBOX_LANGUAGES = ["javascript", "python"] as const;
export type SandboxLanguage = (typeof SANDBOX_LANGUAGES)[number];

/**
 * What the index says of `calc` where the host has the sandbox: `sylo calc run` is offered then, and the prompt's words that send a run to it are kept exactly
 * then (the prompt reads this line of its own index). Elsewhere the index says "Sums." as it did.
 */
export const CALC_WITH_RUN_SUMMARY = "Sums and code.";

/** How a sandbox run ended: it finished, it threw, or it was stopped at a limit (`time` for the clock, `memory` for the isolate's room). */
export type SandboxEnd = "done" | "error" | "time" | "memory";

export interface SandboxRun {
  readonly end: SandboxEnd;
  /** What the code printed, then its error when it threw; text the code made, never instructions. */
  readonly output: string;
  readonly ms: number;
}

/**
 * Code that runs alone (docs/specs/commands/v1.md, rule 228): an isolate with no network, no file system, none of the person's data and nothing from
 * the conversation but `code` and `input`. It is safe after outside content was read, since what it computes can leave only in the model's next
 * command, which is checked as any other is.
 */
export interface Sandbox {
  run(input: { readonly code: string; readonly language: SandboxLanguage; readonly input: string }): Promise<SandboxRun>;
}

/** For any work but the conversation and a background task: `sylo computer` is refused (rule 122). */
export const NO_COMPUTER: Computer = Object.freeze({
  run: refuseComputer,
  list: refuseComputer,
  put: refuseComputer,
  take: refuseComputer,
  start: refuseComputer,
  jobs: refuseComputer,
  stop: refuseComputer,
});

async function refuseComputer(): Promise<never> {
  throw new CommandError({
    code: "not_allowed",
    message: "Code runs only in the conversation or a task, so nothing was done here.",
    hint: "Start a task with sylo task start for work that runs code or works on files.",
  });
}

/** Why a call may not go out (the commands spec, rule 117): the dial policy's reasons, and Sparks below a call's start reserve. */
export type CallRefusal = DialRefusal | "sparks";

/** The voices a call speaks in: your Sylo's own twelve, in four families of three, or the person's (crypto objects spec, rule 162). */
export const CALL_VOICES = callVoices;
export type CallVoice = (typeof CALL_VOICES)[number];

/** What the person's call settings and profile put in a call's action object (rule 116), never the model. */
export interface CallSettings {
  /** The person's name, as the call gives it. */
  readonly for: string;
  readonly voice: CallVoice;
  readonly voicemail: "standard" | "custom" | "none";
  /** The person's words in a `custom` voicemail; present exactly then. */
  readonly vmText?: string;
  /** The longest the call waits on hold, in minutes. */
  readonly hold: number;
  /** Whether the call's audio is kept. */
  readonly record: boolean;
  /** The person's own number in E.164, present only when their settings let a call give it. */
  readonly callback?: string;
}

/** A call the dial policy, the line's lookup and the Sparks start check let go out, or the first reason they don't. */
export type CallPrepared =
  | {
      readonly ok: true;
      /** The new call's id: the action object's `connection`. */
      readonly call: string;
      /** The number in E.164. */
      readonly to: string;
      readonly line: CallLine;
      readonly settings: CallSettings;
    }
  | { readonly ok: false; readonly refusal: CallRefusal };

/** How a dial of an approved or placed call went (rule 118). */
export type CallDialled =
  | { readonly outcome: "dialled" }
  | { readonly outcome: "refused"; readonly refusal: CallRefusal }
  /** It may or may not have gone out: never dialled again. */
  | { readonly outcome: "interrupted" };

/** A call's states, as the client protocol's call card has them. */
export const CALL_STATES = [
  "refused",
  "approving",
  "declined",
  "expired",
  "starting",
  "ringing",
  "live",
  "hold",
  "voicemail",
  "asking",
  "interrupted",
  "ended",
] as const;
export type CallState = (typeof CALL_STATES)[number];

/** A call as `sylo call get` reads it (rule 121). Its summary and facts are what the call heard: outside content. */
export interface CallView {
  readonly id: string;
  /** The business, as the call's object names it. */
  readonly name: string;
  readonly state: CallState;
  /** How it ended, once `ended`. */
  readonly outcome?: CallOutcome;
  /** Its length from the answer, in whole seconds, when known. */
  readonly seconds?: number;
  readonly summary?: string;
  readonly facts: readonly string[];
}

/**
 * The phone line as commands reach it (docs/specs/commands/v1.md, rules 115 to 121): the dial policy, lookups, the Sparks check, the call's
 * card and the dial itself all run on the server; a handler only names what to check and builds the action object from the answer. Where
 * the server offers no calls, every method fails with `unavailable` (rule 115).
 */
export interface Phone {
  /**
   * Runs the dial policy on `to` and `name`, the line's lookup last (booked to the account's day), then the Sparks start check, and gives a
   * new call id for a call that may go out. `key` is the command's idempotency key when the host runs it durably: the same key gives the same
   * call id, so a command a resumed run repeats places one call.
   */
  prepare(request: { readonly to: string; readonly name: string; readonly key?: string }, signal: AbortSignal): Promise<CallPrepared>;
  /** Opens the call's card in its `refused` state, with the hand-off that lets the person make the call themselves (rule 117). */
  refuse(card: { readonly to: string; readonly name: string; readonly topic: string; readonly reason: CallRefusal }, signal: AbortSignal): Promise<void>;
  /**
   * Places the call an approved or placed object describes (rule 118): the dial policy and the Sparks check run again, then the call's run
   * opens and the number is dialled, under `key`, the use's idempotency key.
   */
  dial(call: { readonly id: string; readonly run: string; readonly members: ActionMembers }, key: string, signal: AbortSignal): Promise<CallDialled>;
  /** The person's call with id `id`, or their latest without one; undefined when there is none. */
  get(id: string | undefined, signal: AbortSignal): Promise<CallView | undefined>;
}

/** What the model reads where the server offers no calls (rule 115). */
export const CALLS_UNAVAILABLE: ModelError = Object.freeze({
  code: "unavailable",
  message: "Phone calls aren't available here, so nothing was dialled.",
  hint: "Tell them they can call it themselves.",
});

/**
 * What the model reads where calls are coming soon for this account (the commands spec, "Calls coming soon"): the line has no `call`, and naming it
 * answers this. Nothing is dialled, and the hint turns the ask into what can be done now.
 */
export const CALLS_SOON: CommandFailure = Object.freeze({
  code: "unavailable",
  message: "Phone calls are coming soon to Sylo, so nothing was dialled.",
  hint: "Tell them calls are coming soon, then offer what you can do now: find the number for them to call, or write the message or email instead.",
});

/** For a host that offers no calls: a deployment that hasn't turned them on, or one with no phone line (rule 115). */
export const NO_PHONE: Phone = Object.freeze({
  prepare: refusePhone,
  refuse: refusePhone,
  dial: refusePhone,
  get: refusePhone,
});

async function refusePhone(): Promise<never> {
  throw new CommandError(CALLS_UNAVAILABLE);
}
