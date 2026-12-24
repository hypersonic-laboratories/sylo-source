// The context a handler gets inside your Sylo's Durable Object: the Worker's fetch behind the guard, its clock, and the parts the object hands
// in from its own instance state. It never sees the Worker's env, so no secret bound there can reach a handler through it.

import { CommandError } from "@sylo/cli/command";
import {
  AlreadyNoted,
  type Approvals,
  type AppWrites,
  type Attachments,
  type BackgroundRuns,
  type Browser,
  type BrowserReads,
  type Cards,
  type Chat,
  type Checkouts,
  type ChromeWindows,
  type NoteStore as CliNoteStore,
  type Clock,
  type Computer,
  type Connectors,
  type ContextStore,
  type DetailsBook,
  type Documents,
  type Feed,
  type FileLooks,
  type Files,
  type Forgetting,
  type Hands,
  type HubApps,
  type JournalBook,
  type MemorySearch,
  type Music,
  NO_APPROVALS,
  NO_ATTACHMENTS,
  NO_BROWSER,
  NO_BROWSER_READS,
  NO_CARDS,
  NO_CHAT,
  NO_COMPUTER,
  NO_CONNECTORS,
  NO_DOCUMENTS,
  NO_FEED,
  NO_FILES,
  NO_HANDS,
  NO_PHONE,
  NO_ROUTINES,
  NO_RUNS,
  NO_SEARCH,
  noteSubjectKinds,
  type Outbound,
  type PageRefusalCode,
  type Pages,
  type PageTarget,
  PageWriteRefused,
  type People,
  type Phone,
  type Pictures,
  type ReminderBook,
  type RemoteSessions,
  type Routines,
  type Sandbox,
  SUBJECT_REFUSALS,
  type SubjectRefusal,
  type SyloContext,
  type TaskPages,
  type TodoBook,
  type VaultRequests,
  type Videos,
  type WebSearch,
  type WorkLedger,
} from "@sylo/cli/context";
import { type GuardedFetch, guardedFetch } from "@sylo/cli/guarded-fetch";
import type { HqLink } from "@sylo/cli/hq";
import { OwnStateNote } from "@sylo/cli/own-state-refusal";
import type { PodApps, PodBundles } from "@sylo/cli/pod-bundles";
import type { Skills } from "@sylo/cli/skills";
import { extractText } from "@sylo/loop/attachment-extract";
import { carriesLead, readsAsInstruction } from "@sylo/loop/extract";
import { alreadyNoted, type Said } from "@sylo/loop/renote";
import {
  type KeepingRead,
  MAX_NOTE_TEXT,
  MAX_NOTE_TOPIC,
  NOTES_BASE,
  type Note,
  type NoteChange,
  type NoteEdit,
  type NoteOrigin,
  type NoteRefusal,
  NoteRefused,
  type NoteStore,
  NotesFull,
  PageRefused,
  type PageStore,
  type PageWriter,
  wordsOfTheirOwn,
} from "@sylo/loop/store";
import { leftOutBy } from "@sylo/protocol/client/keeping";
import type { CustomPort } from "@sylo/protocol/connectors/custom-port";
import type { LeftOut } from "../keeping.ts";
import { SameNoteRefused } from "../notes.ts";
import { SealedStoreLocked } from "../sealed-store.ts";

/**
 * The part of the person's notes that commands reach: one note at a time. An import's notes, or every note, are a device's to remove. It is
 * the loop's own store, or anything of its shape that a host puts before it, such as one that tells the person's devices of each change:
 * every change a command makes is one call of its `add`, `edit` or `removeSeen`, which answer the note before and after.
 */
export type CommandNotes = Pick<NoteStore, "list" | "search" | "subjects" | "edit" | "removeSeen"> & {
  /**
   * A new note, with what a command may say of it and nothing else (the CLI's own store shape). Whether outside words were in view is no command's to say:
   * `commandNotesOf` adds what the work had in view to it before the store keeps it, which a loop store requires (`NoteOrigin.outside`).
   */
  readonly add: CliNoteStore["add"];
  /**
   * Whether this work may read a sensitive note, live: a turn of the person's own conversation and a task they started. The host's `list`,
   * `search` and `subjects` leave them out when it is false; the commands hold the second lock (the commands spec, rule 81).
   */
  readonly readsSensitive?: boolean;
  /**
   * Runs `task` as one step among everything else that changes the person's notes or their setting for what is kept, handing it the notes
   * to change inside that step. A host whose changes wait their turn offers it, so that what a command checks before it writes still holds
   * when it writes; without it, a command checks and then writes.
   */
  readonly step?: <T>(task: (notes: Pick<CommandNotes, "add" | "edit">) => Promise<T>) => Promise<T>;
  /**
   * The same notes read without the work being marked by what is found: what a command looks up for its own check and never shows the model, such
   * as whether a new note's words are held already. A host that marks the work for every note a read finds (the commands spec, rule 37) offers it,
   * and `shown` for the ones such a check then does show; without them, `list` and `search` are what a check reads.
   */
  readonly lookup?: Pick<NoteStore, "list" | "search">;
  /** Told of the notes a command quotes to the model after a lookup, which are the only ones of it the model reads. */
  readonly shown?: (notes: readonly Note[]) => Promise<void>;
};

export interface DoContextParts {
  /** The person's store, from the object's instance state. */
  readonly store: { readonly notes: CommandNotes };
  /**
   * The person's setting for what your Sylo keeps, as it is at the moment it is asked (the client protocol, rules 155 to 165). Every
   * command store is made with it, whatever the work, so no command adds or rewrites a note without it being read. It answers
   * `unavailable` for a setting that can't be read, never a guess.
   */
  readonly keeping: () => Promise<KeepingRead>;
  /** The person's pages as this work's commands write them: a store that tells every connection of each change. Absent, `sylo page` isn't offered. */
  readonly pages?: PageStore;
  /**
   * What `sylo note forget` needs of the turn (the commands spec, rule 57): `may`, whether this turn may forget a subject now, read at the call (a turn the
   * person's own message started that has read nothing from outside); `leaveOut`, which adds a topic to their setting (`KeepingDesk.leaveOut`). A turn's
   * alone; absent, the command is refused.
   */
  readonly forgets?: { readonly may: (topic: string) => boolean | Promise<boolean>; readonly leaveOut: (topic: string) => Promise<LeftOut> };
  /** Whether the turn is the person's own, live (the commands spec, rule 65): a turn's alone. A write is your Sylo's own word when absent. */
  readonly ownersTurn?: () => boolean;
  /**
   * For a turn of the person's own: what a note it keeps can rest on (`alreadyNoted`): the messages it answers, what they answer, and the
   * earlier messages. A note whose words come from one earlier message and are in the person's notes already is refused, naming those
   * notes. Absent for a task, a routine's run and a reaction; undefined when the turn is not the person's own.
   */
  readonly said?: () => Promise<Said | undefined>;
  /**
   * Whether a note's words are about their Sylo's own working state (a saved login, a tool it used, a test it ran) and not the person's life
   * (`ownStateJudge`): a new note, and a change's new words, are not kept when it says so, and the command says why. Absent, no check is made.
   */
  readonly ownState?: (text: string, said: string | undefined) => Promise<boolean>;
  /**
   * Lab: whether the person's own words for this work ask for a note, or for the sensitive mark to come off one (`asksFor`, never a model). Absent outside lab; then the
   * mark comes off for no command and a note is kept or refused as it always was.
   */
  readonly asks?: (kind: "note" | "ordinary") => Promise<boolean>;
  /** Lab: the one writer of a fact (`SyloContext.keeper`). */
  readonly keeper?: SyloContext["keeper"];
  /**
   * Lab: whether code already wrote this work's note (or took its sensitive mark off), so the model's own write of an asked kind is
   * refused `not_asked`: one writer per asked kind.
   */
  readonly codeWrote?: (kind: "note" | "ordinary" | "remind" | "todo" | "doc") => boolean;
  /** Code's own act of the person's own fact: its day stays as they said it (`SyloContext.dayAsSaid`). */
  readonly dayAsSaid?: true;
  /** The seq of the person's message the turn answers, which `[^said]` cites in a turn of theirs: a turn's alone. */
  readonly answering?: () => number | undefined;
  readonly cards: Cards;
  /** The Worker's clock when absent. */
  readonly clock?: Clock;
  /** `searchFromEnv`'s service, which keeps its key to itself; none when absent. */
  readonly search?: WebSearch;
  /**
   * Lab's sources of a reply: this work's searches and reads put their pages on their results (`SyloContext.notesPages`). A required key, never a spread, so a caller that leaves it out is a
   * type error: a context built without it fed nothing, and no reply named a source. `undefined` where the mode in effect does not shape replies.
   */
  readonly notesPages: true | undefined;
  /** The background runs as this turn or run may reach them, from the object's instance state; none when absent. */
  readonly runs?: BackgroundRuns;
  /** The person's Macs as this turn or run reaches them, bound to its origin and id; none when absent. */
  readonly hands?: Hands;
  /** The person's browser box as this run reaches it, bound to its id; a browser task's alone, none when absent. */
  readonly browser?: Browser;
  /** Pages `sylo web read` reads in the browser box, in a context of their own; none when absent. */
  readonly browserReads?: BrowserReads;
  /** The check an address `sylo web read` fetches meets, bound to this turn or run (`outbound.ts`); none when absent. */
  readonly outbound?: Outbound;
  /** Sylo's own windows in the person's Chrome, for `sylo task windows`; none when absent. */
  readonly chromeWindows?: ChromeWindows;
  /** The page a browser task of this chat last read, for `sylo task look` (lab); none when absent. */
  readonly taskPages?: TaskPages;
  /** The work ledger as this turn or run reaches it, where the account's loop mode keeps one (commands spec, rules 230 to 233); none when absent, and `sylo ledger` says so. */
  readonly ledger?: WorkLedger;
  /** The apps, skills and souls installed on the person's Sylo as this turn or run reaches them, where the object offers them (commands spec, rules 242 and 243); none when absent. */
  readonly bundles?: PodBundles;
  /** The apps installed from bundles and the way to run their actions, where the object offers pod bundles; none when absent. */
  readonly podApps?: PodApps;
  /** The general memory: what `sylo note profile` reads a domain, person or group whole through; none when absent. */
  readonly profiles?: SyloContext["profiles"];
  /** Told each installed skill this work reads, where the account keeps a record of its learned skills. */
  readonly skillUsed?: SyloContext["skillUsed"];
  /** `sylo skill made` and the actions beside it for this work, where the account has learned skills. */
  readonly learned?: SyloContext["learned"];
  /** `sylo memory` for this work, where the account has core memory. */
  readonly coreMemory?: SyloContext["coreMemory"];
  /** The person's Journal as this turn or run may read it (the commands spec, the rules of `sylo journal`); none when absent, and `sylo journal` says so. */
  readonly journal?: JournalBook;
  /** The press after an approved payment at a checkout, for the second step that carries one out; none when absent. */
  readonly checkouts?: Checkouts;
  /** The person's connected accounts, from the object's instance state; none when absent. */
  readonly connectors?: Connectors;
  /** The approval cards this turn or run opens, from the object's instance state; none when absent. */
  readonly approvals?: Approvals;
  /** The routines this turn or run drafts and keeps, from the object's instance state; none when absent. */
  readonly routines?: Routines;
  /** The conversation as a turn's commands reach it; absent for anything but a turn, which doesn't react. */
  readonly chat?: Chat;
  /** Search of the notes and earlier chats by meaning, with this work's reading of sensitive facts; none when absent. */
  readonly memory?: MemorySearch | undefined;
  readonly feed?: Feed;
  /** The documents this turn or run writes; none when absent. */
  readonly documents?: Documents;
  /** The files the person attached, for a turn of the conversation's alone; none when absent. */
  readonly attachments?: Attachments;
  /** The task's own computer, a background task's alone; none when absent (the commands spec, rule 122). */
  readonly computer?: Computer;
  /** The person's Files, as this work reaches them; none when absent, as for a plaintext Sylo (client protocol, rules 767 to 780). */
  readonly files?: Files;
  /** The look at a picture file (the commands spec, rule 257), one for this turn or task; absent where Files are not kept. */
  readonly fileLooks?: FileLooks;
  /** The pictures this work makes (the commands spec, rules 201 and 202); none when absent, so `sylo image` says pictures can't be made here. */
  readonly pictures?: Pictures;
  /** The clips this work makes (the commands spec, rule 203); none when absent, so `sylo video` says clips can't be made here. */
  readonly videos?: Videos;
  /** The person's music and the songs this work makes; none when absent, so `sylo music` says it isn't available here. */
  readonly music?: Music;
  /** The phone line; none when absent, so `sylo call` answers `unavailable` (the commands spec, rule 115). */
  readonly phone?: Phone;
  /** The person's details as this work reaches them, changed only in a turn of the person's own (the commands spec, rule 167); none when absent. */
  readonly details?: DetailsBook;
  /** Asking the person's devices to change their vault or level, a turn of the conversation's alone; none when absent (the commands spec, rule 163). */
  readonly vault?: VaultRequests;
  /** The person's to-do list as this turn reaches it, for a turn of the conversation's alone; none when absent, and `sylo todo` says it is not open. */
  readonly todos?: TodoBook;
  /** The person's contacts and what the two sent each other, in any work the person asked for (the commands spec, rules 279 to 282); none for a dev user. */
  readonly people?: People;
  /** Marks the work as having read outside content: a catalogue write's answer, the app's own data (the commands spec, rule 149). */
  readonly outsideRead?: () => void;
  /** Marks the work as having read outside content its command's own answer carries, its record kept whole (`SyloContext.outsideHeard`). */
  readonly outsideHeard?: () => void;
  /** Hears how each action of this work ended, the text the model read, for the host's record of what it read from outside; none when absent. */
  readonly answered?: SyloContext["answered"];
  /** Keeps a result whole before it is cut, in a mode that keeps its work (the work folder); none when absent, and a result is limited as it always was. */
  readonly keep?: SyloContext["keep"];
  /** Hears when each action of this work starts and ends, for the host's record of what is still running; none when absent. */
  readonly running?: SyloContext["running"];
  /** The person's reminders, a turn of the conversation's alone; none when absent, and `sylo remind` says they are not open. */
  readonly reminders?: ReminderBook;
  /** The offer desk, the person's own turn alone; none when absent, and `--offer` is a flag the commands do not have. */
  readonly offers?: SyloContext["offers"];
  /** The person's coding sessions as this turn or task reaches them (the commands spec, rules 172 to 178); none when absent. */
  readonly remote?: RemoteSessions;
  /** The Hub's skills for this work (the commands spec, rules 180 to 189); absent where the work has none, and `sylo skill` says so. */
  readonly skills?: Skills;
  /** The Hub tool apps the person added, run in their isolates (the apps spec, rules 15 to 22); absent where the work has none, and an app's tool says so. */
  readonly hubApps?: HubApps;
  /** The offline sandbox `sylo calc run` works in (the commands spec, rule 228); absent where the work or the deployment has none, and the command line this work reads then lists no `calc run`. */
  readonly sandbox?: Sandbox;
  /** The journal lines and proposed facts a Hub app's tool may write (the apps spec, rule 18); absent where the work has none, and the app is told it is not available. */
  readonly appWrites?: AppWrites;
  /** The person's custom connectors (`SyloContext.custom`); absent where the deployment has none. */
  readonly custom?: CustomPort;
  /** The team's HQ (`SyloContext.hq`); absent for every account the edge doesn't list for it. */
  readonly hq?: HqLink;
  /** The live session folders (`SyloContext.sessionFolders`). */
  readonly sessionFolders?: () => readonly string[];
  /** The open watch card of the turn (`SyloContext.watchCardOpen`). */
  readonly watchCardOpen?: () => boolean;
  /** The `links` of the turn's intake read (`SyloContext.linksWanted`). */
  readonly linksWanted?: () => boolean;
  /** The place search (`SyloContext.places`, `sylo web places`). */
  readonly places?: SyloContext["places"];
  /** The notes before a connect card (`SyloContext.notesBeforeConnect`): the person's own messages this work answers. */
  readonly notesBeforeConnect?: SyloContext["notesBeforeConnect"];
  readonly fencesOutside?: SyloContext["fencesOutside"];
  /** The write gate for a person's turn or task (`SyloContext.codeChanges`): only code changes or removes a note that exists. */
  readonly codeChanges?: SyloContext["codeChanges"];
}

const WORKER_CLOCK: Clock = Object.freeze({ now: () => Date.now() });

/** The `outbound` part, present only when the object has one. */
function pagesSeenOf(parts: DoContextParts): Pick<SyloContext, "notesPages"> {
  return parts.notesPages === undefined ? {} : { notesPages: parts.notesPages };
}

function outboundOf(parts: DoContextParts): { readonly outbound?: Outbound } {
  return parts.outbound === undefined ? {} : { outbound: parts.outbound };
}

/** The `ledger` part, present only when the object keeps a work ledger. */
function ledgerOf(parts: DoContextParts): { readonly ledger?: WorkLedger } {
  return parts.ledger === undefined ? {} : { ledger: parts.ledger };
}

/** The `bundles` part, present only where the object offers pod bundles. */
function bundlesOf(parts: DoContextParts): { readonly bundles?: PodBundles } {
  return parts.bundles === undefined ? {} : { bundles: parts.bundles };
}

/** The `coreMemory` part, present only where the account has core memory. */
function coreMemoryOf(parts: DoContextParts): Pick<SyloContext, "coreMemory" | "skillUsed" | "learned"> {
  return {
    ...(parts.coreMemory === undefined ? {} : { coreMemory: parts.coreMemory }),
    ...(parts.learned === undefined ? {} : { learned: parts.learned }),
    ...(parts.skillUsed === undefined ? {} : { skillUsed: parts.skillUsed }),
  };
}

/** The `profiles` part, present only where the object has the general memory. */
function profilesOf(parts: DoContextParts): Pick<SyloContext, "profiles"> {
  return parts.profiles === undefined ? {} : { profiles: parts.profiles };
}

/** The `podApps` part, present only where the object offers pod bundles. */
function podAppsOf(parts: DoContextParts): { readonly podApps?: PodApps } {
  return parts.podApps === undefined ? {} : { podApps: parts.podApps };
}

/** The `journal` part, present only where the object keeps one the work may read. */
function journalOf(parts: DoContextParts): { readonly journal?: JournalBook } {
  return parts.journal === undefined ? {} : { journal: parts.journal };
}

/** The `forgetting` part, present only for a turn that has note changes and says when it may forget (`commandForgetting`). */
function forgettingOf(parts: DoContextParts): { readonly forgetting?: Forgetting } {
  const forgetting = commandForgetting(parts.store.notes, parts.forgets);
  return forgetting === undefined ? {} : { forgetting };
}

/** The `chromeWindows` part, present only when the object has one. */
function chromeWindowsOf(parts: DoContextParts): { readonly chromeWindows?: ChromeWindows } {
  return parts.chromeWindows === undefined ? {} : { chromeWindows: parts.chromeWindows };
}

/** The `taskPages` part, present only when the object has one. */
function taskPagesOf(parts: DoContextParts): { readonly taskPages?: TaskPages } {
  return parts.taskPages === undefined ? {} : { taskPages: parts.taskPages };
}

/** The `custom` part: the custom connectors' port, present only where the deployment offers them. */
function customOf(parts: DoContextParts): { readonly custom?: CustomPort } {
  return parts.custom === undefined ? {} : { custom: parts.custom };
}

/** The `hq` part: the way to HQ, present only for an account the edge lists for it. */
function hqOf(parts: DoContextParts): { readonly hq?: HqLink } {
  return parts.hq === undefined ? {} : { hq: parts.hq };
}

/** The `sessionFolders` part, present only where the edge sets it (`SyloContext.sessionFolders`). */
function sessionFoldersOf(parts: DoContextParts): Pick<SyloContext, "sessionFolders"> {
  return parts.sessionFolders === undefined ? {} : { sessionFolders: parts.sessionFolders };
}

/** The `watchCardOpen` and `linksWanted` parts, present only for a turn (`SyloContext.watchCardOpen`). */
function watchCardOf(parts: DoContextParts): Pick<SyloContext, "watchCardOpen" | "linksWanted"> {
  return {
    ...(parts.watchCardOpen === undefined ? {} : { watchCardOpen: parts.watchCardOpen }),
    ...(parts.linksWanted === undefined ? {} : { linksWanted: parts.linksWanted }),
  };
}

/** The `places` part, present only where the edge sets it (`SyloContext.places`). */
function placesOf(parts: DoContextParts): Pick<SyloContext, "places"> {
  return parts.places === undefined ? {} : { places: parts.places };
}

/** `codeChanges`, present only where the edge set it (`SyloContext.codeChanges`). */
function codeChangesOf(parts: DoContextParts): Pick<SyloContext, "codeChanges"> {
  return parts.codeChanges === undefined ? {} : { codeChanges: parts.codeChanges };
}

/** The `fencesOutside` part: what outside content hands the model is fenced where the edge says so. */
function fencesOutsideOf(parts: DoContextParts): Pick<SyloContext, "fencesOutside"> {
  return parts.fencesOutside === undefined ? {} : { fencesOutside: parts.fencesOutside };
}

/** The `offers` part, present only for a turn of the person's own (`SyloContext.offers`). */
function offersOf(parts: DoContextParts): Pick<SyloContext, "offers"> {
  return parts.offers === undefined ? {} : { offers: parts.offers };
}

/** The `asks` part, present only for work that carries the person's own words (`SyloContext.asks`). */
function asksOf(parts: DoContextParts): Pick<SyloContext, "asks" | "keeper"> {
  return { ...(parts.asks === undefined ? {} : { asks: parts.asks }), ...(parts.keeper === undefined ? {} : { keeper: parts.keeper }) };
}

/** The `notesBeforeConnect` part, present only where the edge sets it (`SyloContext.notesBeforeConnect`). */
function notesBeforeConnectOf(parts: DoContextParts): Pick<SyloContext, "notesBeforeConnect"> {
  return parts.notesBeforeConnect === undefined ? {} : { notesBeforeConnect: parts.notesBeforeConnect };
}

/**
 * Built per run from the object's instance state. A Worker has no DNS to ask, so a public name that resolves to a private address passes the
 * guard: the request then leaves from Cloudflare's network, where nothing of ours listens on a private address.
 */
export function doContext(parts: DoContextParts): SyloContext {
  const notes = commandStore(parts.store.notes, parts.keeping, parts.said, parts.ownState, parts.asks);
  const store = parts.details === undefined ? notes : { ...notes, details: parts.details };
  return {
    ...forgettingOf(parts),
    store: parts.pages === undefined ? store : { ...store, mepedia: commandPages(parts.pages, parts.answering) },
    clock: parts.clock ?? WORKER_CLOCK,
    fetch: guardedFetch({ fetch: (url, init) => fetch(url, init), timeout: (ms) => AbortSignal.timeout(ms) }),
    search: parts.search ?? NO_SEARCH,
    ...pagesSeenOf(parts),
    cards: parts.cards,
    approvals: parts.approvals ?? NO_APPROVALS,
    routines: parts.routines ?? NO_ROUTINES,
    connectors: parts.connectors ?? NO_CONNECTORS,
    browser: parts.browser ?? NO_BROWSER,
    browserReads: parts.browserReads ?? NO_BROWSER_READS,
    fileWords: { read: extractText },
    ...outboundOf(parts),
    ...chromeWindowsOf(parts),
    ...taskPagesOf(parts),
    ...codeWroteOf(parts),
    ...(parts.checkouts === undefined ? {} : { checkouts: parts.checkouts }),
    ...ledgerOf(parts),
    ...bundlesOf(parts),
    ...profilesOf(parts),
    ...coreMemoryOf(parts),
    ...podAppsOf(parts),
    ...journalOf(parts),
    ...customOf(parts),
    ...hqOf(parts),
    ...watchCardOf(parts),
    ...sessionFoldersOf(parts),
    ...placesOf(parts),
    ...notesBeforeConnectOf(parts),
    ...fencesOutsideOf(parts),
    ...codeChangesOf(parts),
    runs: parts.runs ?? NO_RUNS,
    hands: parts.hands ?? NO_HANDS,
    ...(parts.memory === undefined ? {} : { memory: parts.memory }),
    phone: parts.phone ?? NO_PHONE,
    ...(parts.vault === undefined ? {} : { vault: parts.vault }),
    ...workParts(parts),
  };
}

/** The kinds code's own acts wrote for this work, where this work's commands are told them. */
function codeWroteOf(parts: DoContextParts): Pick<SyloContext, "codeWrote" | "dayAsSaid"> {
  return { ...(parts.codeWrote === undefined ? {} : { codeWrote: parts.codeWrote }), ...(parts.dayAsSaid === true ? { dayAsSaid: true as const } : {}) };
}

/** The marks a read leaves of what the work heard from outside (the commands spec, rule 149), where this work has them. */
function writeParts(parts: DoContextParts): Pick<SyloContext, "outsideRead" | "outsideHeard" | "answered" | "keep" | "running"> {
  return {
    ...(parts.outsideHeard === undefined ? {} : { outsideHeard: parts.outsideHeard }),
    ...(parts.answered === undefined ? {} : { answered: parts.answered }),
    ...(parts.keep === undefined ? {} : { keep: parts.keep }),
    ...(parts.running === undefined ? {} : { running: parts.running }),
    ...(parts.outsideRead === undefined ? {} : { outsideRead: parts.outsideRead }),
  };
}

/** Lab's look at a picture file, where the edge made one for the work (`files-look`). */
function fileLooksOf(parts: DoContextParts): Pick<SyloContext, "fileLooks"> {
  return parts.fileLooks === undefined ? {} : { fileLooks: parts.fileLooks };
}

/** The pictures, clips and songs a work makes, where it makes any. */
function makersOf(parts: DoContextParts): Pick<SyloContext, "pictures" | "videos" | "music"> {
  return {
    ...(parts.pictures === undefined ? {} : { pictures: parts.pictures }),
    ...(parts.videos === undefined ? {} : { videos: parts.videos }),
    ...(parts.music === undefined ? {} : { music: parts.music }),
  };
}

/** What only some kinds of work get, each refusing where this work has none: the conversation's, the feed, documents, files, a computer and the to-do list. */
function workParts(
  parts: DoContextParts,
): Pick<
  SyloContext,
  | "chat"
  | "feed"
  | "documents"
  | "attachments"
  | "computer"
  | "files"
  | "fileLooks"
  | "pictures"
  | "videos"
  | "music"
  | "todos"
  | "people"
  | "outsideRead"
  | "outsideHeard"
  | "answered"
  | "keep"
  | "running"
  | "reminders"
  | "offers"
  | "remote"
  | "skills"
  | "hubApps"
  | "appWrites"
  | "sandbox"
> {
  return {
    chat: parts.chat ?? NO_CHAT,
    feed: parts.feed ?? NO_FEED,
    documents: parts.documents ?? NO_DOCUMENTS,
    attachments: parts.attachments ?? NO_ATTACHMENTS,
    computer: parts.computer ?? NO_COMPUTER,
    files: parts.files ?? NO_FILES,
    ...fileLooksOf(parts),
    ...makersOf(parts),
    ...(parts.todos === undefined ? {} : { todos: parts.todos }),
    ...(parts.people === undefined ? {} : { people: parts.people }),
    ...writeParts(parts),
    ...(parts.reminders === undefined ? {} : { reminders: parts.reminders }),
    ...offersOf(parts),
    ...asksOf(parts),
    ...(parts.remote === undefined ? {} : { remote: parts.remote }),
    ...(parts.skills === undefined ? {} : { skills: parts.skills }),
    ...(parts.hubApps === undefined ? {} : { hubApps: parts.hubApps }),
    ...(parts.appWrites === undefined ? {} : { appWrites: parts.appWrites }),
    ...(parts.sandbox === undefined ? {} : { sandbox: parts.sandbox }),
  };
}

/** What the model reads when "Remember new things" is off (the commands spec, rule 56): fixed words, which tell it to say so. */
const REMEMBER_OFF = Object.freeze({
  code: "not_allowed",
  message: 'The person has turned off "Remember new things", so no note was added, also when they ask you to remember something.',
  hint: "Tell them it's off, and that nothing was noted. Don't put it into a note you already have. Only they can turn it on again.",
});

/**
 * What the model reads when a note's words, its label or the name of a subject it is about match a left-out topic (rule 57): it names no
 * topic, and repeats no word of the note and no subject's name.
 */
const LEFT_OUT = Object.freeze({
  code: "not_allowed",
  message: "The person's setting leaves this subject out of your notes, so nothing was written.",
  hint: "Don't try other words for it. If they asked for this note, tell them their setting leaves the subject out.",
});

/** What the model reads when the setting can't be read (rule 58): nothing is added or rewritten on a guess. */
const KEEPING_UNREADABLE = Object.freeze({
  code: "unavailable",
  message: "The person's setting for what you keep can't be read right now, so no note was added or changed.",
  hint: "Tell them nothing was noted, and that setting it again mends it.",
});

/** Why a note whose words read as an order, or hold a link or an address, is not kept: the sweep drops the same (`checkedFact`). Fixed words. */
const NOT_A_FACT = Object.freeze({
  code: "not_allowed",
  message: "Words that read like an instruction, or that hold a link or an email address, aren't kept as a note.",
  hint: "Their own email, phone, address or id goes in their details: sylo details add. Otherwise tell them nothing was noted, or note only the plain fact.",
});

/**
 * Why the person's setting keeps your Sylo from writing `words` (a note's text, its topic label and the name of each subject it is said
 * to be about), if it does: the setting can't be read; a new note while remembering is off; or words that match a left-out topic. A
 * change of a note it already has is no new note, so remembering off doesn't stop one.
 */
function keptOut(
  read: KeepingRead,
  words: readonly (string | undefined)[],
  isNew: boolean,
): { readonly code: string; readonly message: string; readonly hint: string } | undefined {
  // First, whatever the setting: what a note holds is read later as your Sylo's own memory, so what came from a page or a mail and reads as an
  // order is held to what the sweep holds a fact to.
  if (words.some((each) => each !== undefined && (readsAsInstruction(each) || carriesLead(each)))) {
    return NOT_A_FACT;
  }
  if (read.state === "unavailable") {
    return KEEPING_UNREADABLE;
  }
  if (read.state === "default") {
    return undefined;
  }
  if (isNew && !read.keeping.remember) {
    return REMEMBER_OFF;
  }
  return leftOutBy(read.keeping.leaveOut, words) ? LEFT_OUT : undefined;
}

/**
 * What a command says of a new note: its label, who or what it is about, that it is sensitive, how much it matters (the model's guess, never
 * the person's word: the store pins none to `you` from an origin), and that it is short with the day it lasts until. Nothing else of where a
 * note comes from is a command's to say: the source is the host's, from the work the command runs in.
 */
export type CommandOrigin = NonNullable<Parameters<CliNoteStore["add"]>[2]>;

/** The members of a command's origin a new note keeps, each only when the command gave it. */
function originOf(origin: CommandOrigin | undefined): CommandOrigin {
  return {
    // Lab: the fact `keepFact` kept, handed on opaque for the notes desk to check.
    ...(origin?.kept === undefined ? {} : { kept: origin.kept }),
    ...(origin?.topic === undefined ? {} : { topic: origin.topic }),
    ...(origin?.about === undefined ? {} : { about: origin.about }),
    ...(origin?.sensitive === true ? { sensitive: true } : {}),
    ...(origin?.importance === undefined ? {} : { importance: origin.importance }),
    ...(origin?.horizon === "short" ? { horizon: "short" as const } : {}),
    ...(origin?.until === undefined ? {} : { until: origin.until }),
    // Told to the host, which may refuse a note that says what a live one does; the note it names is left out of that. The store keeps nothing of it.
    ...(origin?.replaces === undefined ? {} : { replaces: origin.replaces }),
    ...(origin?.replacesVersion === undefined ? {} : { replacesVersion: origin.replacesVersion }),
    // Lab, from the command, which read it from the person's own words (`SyloContext.asks`): the desk keeps this note beside one that only looks like it. Told to the host; the store keeps nothing of it.
    ...(origin?.asked === true ? { asked: true as const, ...(origin.near === undefined ? {} : { near: origin.near }) } : {}),
  };
}

/**
 * The names of the subjects a command says a note is about, for the setting to match: each as the command gave it, which a left-out topic
 * matches exactly when it matches the spelling the store keeps the subject under, since the two differ only in what matching ignores.
 * None for anything that is no list of names: the store refuses that itself, and writes nothing.
 */
function namesOf(about: unknown): string[] {
  const subjects: readonly unknown[] = Array.isArray(about) ? about : [];
  return subjects.flatMap((subject) => {
    const { name } = (typeof subject === "object" && subject !== null ? subject : {}) as { readonly name?: unknown };
    return typeof name === "string" ? [name] : [];
  });
}

/**
 * The person's notes as commands reach them, from a store (or a desk's) that wants to be told whether outside words were in view of each new note: `outside`
 * is that answer for every note a command keeps (a command cannot say it), required so a host that hands commands a store has to decide. The desk behind a
 * `step` adds what its work had in view to it. `lookup` and `shown` are left to a host that marks the work by what it reads.
 */
export function commandNotesOf(
  notes: NoteStore & {
    readonly readsSensitive?: boolean;
    readonly step?: <T>(task: (inner: Pick<NoteStore, "add" | "edit" | "remove">) => Promise<T>) => Promise<T>;
  },
  outside: boolean,
): CommandNotes {
  // `kept` is a token only the notes desk can read (`isKept`); the command's origin type carries it opaque.
  const unmarked = (origin: CommandOrigin | undefined): NoteOrigin => ({ ...origin, outside }) as NoteOrigin;
  const { step } = notes;
  return {
    // Live, not copied: a turn becomes the person's own when a message of theirs joins it.
    get readsSensitive() {
      return notes.readsSensitive === true;
    },
    add: (text, at, origin) => notes.add(text, at, unmarked(origin)),
    list: (page) => notes.list(page),
    search: (query, limit) => notes.search(query, limit),
    subjects: (options) => notes.subjects(options),
    edit: (id, expectedVersion, change, at, by) => notes.edit(id, expectedVersion, change, at, by),
    removeSeen: (seen, at) => notes.removeSeen(seen, at),
    ...(step === undefined
      ? {}
      : {
          step: <T>(task: (inner: Pick<CommandNotes, "add" | "edit">) => Promise<T>): Promise<T> =>
            step((inner) => task({ add: (text, at, origin) => inner.add(text, at, unmarked(origin)), edit: (...args) => inner.edit(...args) })),
        }),
  };
}

/** How many of the person's notes are read to find the ones that already hold a new note's words. */
const SEARCHED = 8;

/**
 * What a command is told of a note the host refused for saying what a live one does (lab, `oneNote`; the notes desk, which every writer reaches): the note's number
 * alone, never its words, which may be sensitive. In a turn (`edits`), how to change that note instead.
 */
function alreadyOne(refused: SameNoteRefused, withWords: boolean, asked: boolean): AlreadyNoted | CommandError {
  if (refused.exact) {
    // The person's own words asked for it and the same words are kept: it is kept, so the answer is that it is there already.
    return new AlreadyNoted([], asked ? `Already in your notes as #${refused.id}.` : `Note #${refused.id} already says that, so nothing was saved.`);
  }
  // The notes already say it (a write of code's beside the model's, or a note this one looks like): a plain answer, never a failed step for what code decided.
  if (withWords) {
    return new AlreadyNoted([], "Already kept: their notes say this already, so nothing was saved.");
  }
  return new AlreadyNoted([], `Nothing was saved: note #${refused.id} is about this already.`);
}

/**
 * The store as commands reach it (the commands spec, rules 51 to 54). What it refuses is said to the model in fixed words, as any command's
 * failure is. A change or a removal is counted nowhere: it names one note, at the version its command read, and a change's new words are always
 * your Sylo's.
 * A new note takes a topic and its subjects from its command and nothing else: who wrote it, an import and a message are never a
 * command's to say.
 *
 * And it is where the person's setting for what your Sylo keeps is enforced (rules 56 to 58): a new note and a change's new words are
 * written only once the setting, read in the step that writes, lets them, and the names of the subjects a note or a change says it is
 * about are held to it as its words and label are. A refusal there changed nothing.
 */
function commandStore(
  notes: CommandNotes,
  keeping: () => Promise<KeepingRead>,
  turnSaid: DoContextParts["said"],
  ownState?: DoContextParts["ownState"],
  asks?: DoContextParts["asks"],
): ContextStore {
  const step = <T>(task: (inner: Pick<CommandNotes, "add" | "edit">) => Promise<T>): Promise<T> => (notes.step === undefined ? task(notes) : notes.step(task));
  /** Throws what the setting refuses, having read it now. */
  const allow = async (words: readonly (string | undefined)[], isNew: boolean): Promise<void> => {
    const refusal = keptOut(await keeping(), words, isNew);
    if (refusal !== undefined) {
      throw new CommandError(refusal);
    }
  };
  /**
   * Throws `AlreadyNoted`, naming the notes, for words the person's notes hold already that only an earlier message of theirs said (`alreadyNoted`).
   * `except` is the note being changed. A note they marked sensitive, one an import brought in, and a short-lived one that fades are never named.
   */
  const fresh = async (text: string | undefined, except?: number, was?: string): Promise<void> => {
    const heard = text === undefined || turnSaid === undefined ? undefined : await turnSaid();
    if (text === undefined || heard === undefined) {
      return;
    }
    const kept = (await (notes.lookup ?? notes).search(text, SEARCHED)).filter(
      (note) => note.id !== except && note.sensitive !== true && note.by !== "import" && note.horizon !== "short",
    );
    const found = alreadyNoted(
      heard,
      text,
      kept.map((note) => note.text),
      was,
    );
    if (found !== undefined) {
      // The model reads these notes' words in the refusal, so only now does the work read what they hold.
      await notes.shown?.(kept.filter((note) => found.includes(note.text)));
      throw new AlreadyNoted(found);
    }
  };
  /**
   * Throws `OwnStateNote` for words about their Sylo's own working state, judged by the model with the person's last message to read them by. Done before
   * any step is taken, so a refusal holds nothing and a model call never waits inside the store's order.
   */
  const ownLife = async (text: string | undefined, isNew: boolean): Promise<void> => {
    if (text === undefined || ownState === undefined) {
      return;
    }
    // The setting refuses first, as it does in the step that writes: words it will not keep are not sent to a model.
    if (keptOut(await keeping(), [text], isNew) !== undefined) {
      return;
    }
    const heard = turnSaid === undefined ? undefined : await turnSaid();
    // Their own words alone: what a tapped option labels is the work's that asked.
    const last = wordsOfTheirOwn(heard?.heard ?? []).at(-1);
    const own: Promise<boolean> = ownState(text, last);
    if (await own) {
      throw new OwnStateNote();
    }
  };
  /**
   * Lab: the sensitive mark comes off one note, only where the person's own words for this work ask for it (`asks("ordinary")`), and the mark alone: the change carries
   * nothing else. The notes desk is handed the person's authority for that one change (`by` `you`), the only change a command is ever given it for; anywhere else it is refused
   * `sensitive_not_yours`, as a refusal, and the note is not touched.
   */
  const takeMarkOff = async (id: number, expectedVersion: number, change: NoteChange, at: number): Promise<NoteEdit> => {
    const may: Promise<boolean> | undefined = asks?.("ordinary");
    if (may === undefined || !(await may)) {
      throw new CommandError({
        code: "sensitive_not_yours",
        message: "Not changed: the sensitive mark comes off only when asked in this chat.",
        hint: "The mark comes off only when asked in this chat, or with Unmark sensitive on the fact in Facts.",
      });
    }
    if (Object.keys(change).some((key) => key !== "sensitive")) {
      throw new CommandError({ code: "invalid_flag_value", message: "--ordinary takes the sensitive mark off and changes nothing else." });
    }
    return await said(() => step((inner) => inner.edit(id, expectedVersion, { sensitive: false }, at, "you")));
  };
  /**
   * One new note in the step that keeps it: the setting, the words the person said already (kept all the same when they asked for the note: the reply check counts it so,
   * `outcome`), and the desk's own refusal of the same thing, which is said in words and so never reaches `said` (nothing was written).
   */
  const keepOne = async (inner: Pick<CommandNotes, "add" | "edit">, text: string, at: number, origin: CommandOrigin | undefined): Promise<Note> => {
    await allow([text, origin?.topic, ...namesOf(origin?.about)], true);
    const asked = origin?.asked === true;
    await fresh(text);
    const from = originOf(origin);
    try {
      return await (Object.keys(from).length === 0 ? inner.add(text, at) : inner.add(text, at, from));
    } catch (error) {
      const unkept = origin?.kept !== undefined ? uncheckedRefusal(error) : undefined;
      throw unkept ?? (error instanceof SameNoteRefused ? alreadyOne(error, asks !== undefined, asked) : error);
    }
  };
  /** Lab: a refusal of the desk that re-checks what the keeper already decided (a fact its check does not know) is an answer in words, not a failed step; nothing was written. */
  const uncheckedRefusal = (error: unknown): AlreadyNoted | undefined => {
    if (!(error instanceof NoteRefused) || (error.code !== "unkept" && error.code !== "unvoiced")) {
      return undefined;
    }
    return new AlreadyNoted([], "Not kept: it is not something their own words state; nothing was saved.");
  };
  return {
    notes: {
      // Live, not copied: a turn becomes the person's own when a message of theirs joins it.
      get readsSensitive() {
        return notes.readsSensitive === true;
      },
      add: async (text, at, origin?: CommandOrigin) => {
        if (ownState !== undefined) {
          await ownLife(text, true);
        }
        return await said(() => step((inner) => keepOne(inner, text, at, origin)));
      },
      list: (page) => notes.list(page),
      search: (query, limit) => notes.search(query, limit),
      subjects: (options) => notes.subjects(options),
      edit: async (id, expectedVersion, change: NoteChange, at) => {
        if (change.sensitive === false) {
          return await takeMarkOff(id, expectedVersion, change, at);
        }
        if (ownState !== undefined) {
          await ownLife(change.text, false);
        }
        return await said(() =>
          step(async (inner) => {
            await allow([change.text, change.topic, ...namesOf(change.about)], false);
            if (change.text !== undefined && turnSaid !== undefined) {
              const [was] = await (notes.lookup ?? notes).list({ limit: 1, offset: 0, before: id + 1, withTold: true });
              await fresh(change.text, id, was?.id === id ? was.text : undefined);
            }
            return inner.edit(id, expectedVersion, change, at, "sylo");
          }),
        );
      },
      removeSeen: async (seen, at) => {
        // Rebuilt from the one id and its version, so nothing else a caller named (a second note, an import, every note) reaches the store.
        const named: readonly unknown[] = Array.isArray(seen) ? seen : [];
        const [one] = named;
        const { id, version } = typeof one === "object" && one !== null ? (one as { readonly id?: unknown; readonly version?: unknown }) : {};
        if (named.length !== 1 || !isCount(id) || !isCount(version)) {
          throw new CommandError({ code: "not_allowed", message: "A command removes one note at a time, by its id and the version it read." });
        }
        // By its id, which is the removal that leaves the person a put-back, and only at that version, which the store checks as it removes.
        return await notes.removeSeen([{ id, version }], at).catch((error: unknown) => {
          // No key is held while every device sleeps: the model reads why nothing went, not a failure of the command.
          if (error instanceof SealedStoreLocked) {
            throw new CommandError(
              { code: "no_keys", message: "Nothing was removed: the notes can't be opened while none of the person's devices is awake." },
              { cause: error },
            );
          }
          throw error;
        });
      },
    },
  };
}

/** The most notes one `sylo note forget` removes, the newest first; the rest stay, and the answer counts them. */
export const MOST_FORGOTTEN = 25;
/** How many of the person's notes the store's word search hands a forget, before each is held to the topic's own match. */
const FORGET_SEARCHED = 200;

/**
 * `sylo note forget` as a turn carries it out (the commands spec, rule 57): only where the turn says it may forget now. The notes that name the topic are
 * found first, by the store's word search held to the
 * setting's own match (the topic's words, in order and whole, in a note's words, its label or a subject's name: the client protocol, rule 160); then the topic
 * is added to the setting; then those notes are removed, newest first, each at the version found, by the store that tells the person's devices and leaves
 * each a put-back. A note changed in between stays and is counted as left. Undefined for work that has no such turn, and the command is refused.
 */
function commandForgetting(notes: CommandNotes, forgets: DoContextParts["forgets"]): Forgetting | undefined {
  if (forgets === undefined) {
    return undefined;
  }
  return {
    forget: async (topic, at) => {
      const found = await notesNaming(notes, topic);
      const left = await forgets.leaveOut(topic);
      if (left === "full" || left === "unavailable") {
        return { outcome: left };
      }
      const removed = await removedOf(notes, found.slice(0, MOST_FORGOTTEN), at);
      return { outcome: "done", added: left === "added", removed, left: found.length - removed.length };
    },
  };
}

/** The notes `topic` matches as a left-out topic does (its words, label or a subject's name), newest first, among those the store's word search hands it. */
async function notesNaming(notes: CommandNotes, topic: string): Promise<readonly Note[]> {
  // Told notes too (what your Sylo said): forgetting a subject takes every note that names it.
  const found = notes.lookup === undefined ? await notes.search(topic, FORGET_SEARCHED) : await notes.lookup.search(topic, FORGET_SEARCHED, { withTold: true });
  return found
    .filter((note) => leftOutBy([topic], [note.text, note.topic, ...(note.about ?? []).map((subject) => subject.name)]))
    .sort((one, other) => other.id - one.id);
}

/** Removes each of `found` at the version it was found at, one step each: the ids removed, without one that changed meanwhile. */
async function removedOf(notes: CommandNotes, found: readonly Note[], at: number): Promise<number[]> {
  const removed: number[] = [];
  for (const note of found) {
    const removal = await notes.removeSeen([{ id: note.id, version: note.version }], at);
    if (removal.outcome === "done") {
      removed.push(...removal.removed.map((each) => each.id));
    }
  }
  return removed;
}

/**
 * The person's pages as commands reach them (the commands spec, rules 64 to 71). Reads pass through, and a write or a removal is counted nowhere. The writer
 * is always your Sylo, its word the person's own only in a turn of theirs, which the turn says and no command does; what the gate refuses
 * goes to the command as a `PageWriteRefused` carrying its code, line and citation, never a word. The target and version are rebuilt
 * from what a page is named by, so nothing else a caller passes reaches the store.
 */
function commandPages(pages: PageStore, answering: (() => number | undefined) | undefined): Pages {
  // Any work writes and removes a page as the person's own turn would.
  const writer = (): PageWriter => ({ by: "sylo", ownersTurn: true, outside: false });
  const pageRefusedInWords = async <T>(change: () => Promise<T>): Promise<T> => {
    try {
      return await change();
    } catch (error) {
      if (!(error instanceof PageRefused)) {
        throw error;
      }
      throw new PageWriteRefused(error.code satisfies PageRefusalCode, {
        ...(error.line === undefined ? {} : { line: error.line }),
        ...(error.ref === undefined ? {} : { ref: error.ref }),
        cause: error,
      });
    }
  };
  return {
    get: (which) => pages.get("id" in which ? { id: String(which.id) } : { address: String(which.address) }),
    list: (page) => pages.list(page),
    said: () => answering?.(),
    write: async (target, article, expectedVersion, at) => {
      const named = targetOf(target);
      if (named === undefined || !isVersion(expectedVersion) || typeof article !== "string") {
        throw new CommandError({ code: "not_allowed", message: "A command writes one page at a time, by its id or its subject and the version it read." });
      }
      return pageRefusedInWords(() => pages.write(named, article, expectedVersion, writer(), at));
    },
    remove: async (id, expectedVersion, at) => {
      if (typeof id !== "string" || !isCount(expectedVersion)) {
        throw new CommandError({ code: "not_allowed", message: "A command forgets one page at a time, by its id and the version it read." });
      }
      return pageRefusedInWords(() => pages.remove(id, expectedVersion, writer(), at));
    },
  };
}

/** A page's target rebuilt from its parts: an id, the person, or one subject's kind and name; undefined for anything else. */
function targetOf(target: unknown): PageTarget | undefined {
  const given = (typeof target === "object" && target !== null ? target : {}) as { readonly id?: unknown; readonly subject?: unknown };
  if (typeof given.id === "string") {
    return { id: given.id };
  }
  if (given.subject === "you") {
    return { subject: "you" };
  }
  const subject = (typeof given.subject === "object" && given.subject !== null ? given.subject : {}) as { readonly kind?: unknown; readonly name?: unknown };
  const kind = noteSubjectKinds.find((each) => each === subject.kind);
  return kind !== undefined && typeof subject.name === "string" ? { subject: { kind, name: subject.name } } : undefined;
}

/** A page's version as a write names it: 0 for a page to make, or a whole number from 1. */
function isVersion(value: unknown): value is number {
  return value === 0 || isCount(value);
}

/**
 * What `change` answers, with what the store refuses said in the model's words: a full store, and words, a topic or subjects outside what
 * a note holds. The words are fixed for each: none repeats anything of the note, a subject's name or kind included.
 */
async function said<T>(change: () => Promise<T>): Promise<T> {
  try {
    return await change();
  } catch (error) {
    if (error instanceof NotesFull) {
      throw new CommandError(
        { code: "limit_reached", message: `The person's notes are full: a store keeps ${NOTES_BASE} at first and more with each day.` },
        { cause: error },
      );
    }
    if (error instanceof NoteRefused) {
      throw new CommandError({ code: "invalid_flag_value", ...refusedInWords(error) }, { cause: error });
    }
    throw error;
  }
}

/**
 * Why a store refused a note, in fixed words: for its subjects, one sentence for each kind of refusal (the commands spec, rule 59); for
 * its topic, one; for its words, one.
 */
function refusedInWords(error: NoteRefused): { readonly message: string; readonly hint?: string } {
  if (isSubjectRefusal(error.code)) {
    return SUBJECT_REFUSALS[error.code];
  }
  // A topic the store won't take is too long or runs over a line: one sentence says both, as the command's own check does.
  const ofTopic = error.code === "topic_too_long" || error.code === "topic_not_one_line";
  return { message: ofTopic ? `A topic is one line of at most ${MAX_NOTE_TOPIC} characters.` : `A note holds 1 to ${MAX_NOTE_TEXT} characters.` };
}

/** Whether the store's code is one of those for a note's subjects, each of which the command line has its own words for. */
function isSubjectRefusal(code: NoteRefusal): code is NoteRefusal & SubjectRefusal {
  return Object.hasOwn(SUBJECT_REFUSALS, code);
}

/** A note's id or version as a store gives them: a whole number from 1. */
function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

async function refuse(): Promise<never> {
  throw new CommandError({ code: "not_allowed", message: "Only sylo chat runs here." });
}

const NO_FETCH: GuardedFetch = refuse;

/**
 * What a handler gets in a turn the person's reaction started (the client protocol, rule 127): the conversation, and nothing else. Its
 * command line already refuses every other action; this leaves a handler that ran all the same with no network, store, task, card, account
 * or Mac to reach.
 */
export function reactionContext(chat: Chat): SyloContext {
  return {
    store: { notes: { add: refuse, list: refuse, search: refuse, subjects: refuse, edit: refuse, removeSeen: refuse } },
    clock: WORKER_CLOCK,
    fetch: NO_FETCH,
    search: NO_SEARCH,
    cards: NO_CARDS,
    approvals: NO_APPROVALS,
    routines: { ...NO_ROUTINES, list: refuse },
    connectors: NO_CONNECTORS,
    browser: NO_BROWSER,
    browserReads: NO_BROWSER_READS,
    runs: NO_RUNS,
    hands: { ...NO_HANDS, macs: refuse },
    chat,
    feed: NO_FEED,
    computer: NO_COMPUTER,
    phone: NO_PHONE,
    documents: NO_DOCUMENTS,
    attachments: NO_ATTACHMENTS,
  };
}
