/**
 * A signed-in build's Mepedia: the notes your Sylo keeps, read and changed over the chat's own connection (client protocol, rules 137 to
 * 153). The chat's session lists them a page at a time, keeps the list current with every change whoever made it, and carries each
 * change this device asks for as an op it sends until your Sylo answers. This file turns that into what the list draws (./source):
 * nothing here opens a connection, reads a record or keeps anything on the device.
 *
 *   const live = new LiveNoted({ handOver });   // ./live-link.ts makes the app's one, and links it to the session's chat
 *   live.link(chat);                            // for as long as that chat is the session's
 *
 * WHAT IT WILL NOT DO
 * - Ask for a change to a line that isn't the one the person read. Every change is asked for with the line as it was drawn, and every
 *   line is drawn with the marker of the store its note was read under (rule 138: an id means a note only in its store). That marker
 *   goes back with the op, never one read afresh when the person presses: under a marker the session no longer holds, the session sends
 *   nothing and the row says the notes were read again. Under the same store, if the note held under the id reads otherwise by now
 *   (another device or your Sylo changed it), nothing is sent and the row says the note changed. Your Sylo checks the version again on
 *   its side.
 * - Say something happened before your Sylo said so. A change shows as on its way until its answer; an answer that never comes ends in
 *   words (`unknown`), never in a spinner.
 * - Forget everything on a list that moved. `forgetAll` takes what the screen showed (how many, and the newest): if the list reads
 *   otherwise by now, or isn't whole and current, nothing is sent. What is sent names the newest note listed, so a note added after it
 *   stays.
 * - Export a list that may be stale. The file is made from the notes held once every page is in and the list is current; a note removed
 *   before that is not in it.
 * - Read the words before a change your Sylo made (`was` on a `note` event). They are for Chat's receipt (features/chat/noted); this
 *   file never touches them.
 * - Count an imported line as in before your Sylo said so, or send one twice as two. See AN IMPORT below.
 * - Show a subject as your Sylo keeps it before it says so. A note's subjects are drawn from the note your Sylo lists, never from what
 *   was sent: a name another note already uses is kept as that note spells it (rule 179), and what was kept otherwise is said once.
 *
 * FILING AN IMPORT'S NOTES
 * Notes your Sylo brought in from a file of Mepedia's own export are given their subjects once they are in, since an import carries words
 * alone (rule 184): one correction for each, from the version the note came in at. They go one at a time, each once the one before is
 * answered, and no more than `FILE_PACE` in any minute, so your Sylo's sixty a minute (rule 150) are never spent by filing alone. When your
 * Sylo is busy the same correction is sent again after a minute, twice at most; when the connection is lost, your Sylo is sealed or the
 * notes were read again from another store, the rest aren't sent, and the import says how many.
 *
 * AN IMPORT
 * The lines go in the chunks the wire takes (the protocol's `importChunks`), one op a chunk, in order, each sent once the one before it
 * is answered and the pace allows (`FILE_PACE` a minute, so a long paste never trips your Sylo's sixty a minute), all under one batch id made here: however many chunks, it is one import, one count and one
 * "Remove these". Each chunk has one op id for as long as the import lasts: a chunk your Sylo didn't
 * take is sent again as the same op, which your Sylo does once however often it arrives, so sending again never keeps a line twice
 * (and a line it already keeps is skipped and counted whatever the op). The numbers the screen shows are summed from your Sylo's own
 * answers. A chunk it turns down, or one that can't be sent, stops the import there, in words, with the rest still held here to send
 * again or let go; nothing is sent again without the person asking. The lines not yet sent are held in memory only, for the session
 * they were handed over under and no other: they go with it, as everything here does, and lines handed over while no session is linked
 * are held for nobody and never sent. An app that is closed part-way keeps nothing to resume, and the notes that came in say so
 * themselves, since each carries its batch. Removing an import names that batch, and is asked only for the lines the screen showed.
 *
 * FORGETTING MANY AT ONCE
 * Forgetting a page's notes (`forgetMany`) is a removal by id, as forgetting one note is, so each note keeps its put-back: the notes
 * go in removals of at most `MAX_REMOVE_NOTES` each, ids rising, each note at the version its line was drawn at. A note that reads
 * otherwise by now is not sent and says so on its row. Your Sylo removes none of a removal's notes when one of them changed meanwhile
 * (rule 144): the notes of that removal that still read as drawn are sent once more, in a removal of their own, and the one that
 * changed says so on its row. One press of Put back puts back every note held, `PUT_BACK_AT_ONCE` at once and as many again each minute
 * after (the soonest to run out first), so putting back a page's many notes never spends your Sylo's sixty ops a minute (rule 150) at once
 * and never takes a press per forty. A refusal other than one note's own (too late, or read again) stops it there, and the bar says how
 * many came back and why the rest didn't.
 *
 * THE WORDS KEPT FOR A PUT-BACK
 * Forgetting one note can be undone for ten minutes, with the words this device still holds: your Sylo keeps none. They are held here,
 * in memory only, with the note's id and the marker of the store it was forgotten under, from the moment your Sylo says the note is
 * gone, and they are let go
 * - at ten minutes from when the removal was sent (a few seconds less, so a put-back offered is one your Sylo still takes),
 * - when the person puts the note back or dismisses the offer,
 * - when everything is forgotten from this device, when the session ends, and
 * - when the session holds another store's marker than the one the note was forgotten under: the id names another note there, so the
 *   offer ends, and the bar says the note can no longer be put back in place of vanishing.
 * A list read again under the same store (after a change this device missed, or a moment without a connection) keeps the offer: the
 * marker says the id still names the same note. A put-back is always sent under the marker kept with its words.
 * A put-back that was sent and not yet answered is the session's to resend, with its words, until your Sylo answers or the shelf
 * lets go of them: the op names that time, and the session gives it up then, connected or not (client protocol, rule 174).
 *
 * BETWEEN ONE SESSION AND THE NEXT
 * Everything held here is one session's, and the next person to sign in on this device may be another. Unlinking lets go of all of
 * it, and so does linking, for whatever was asked in between:
 * - the words kept for a put-back: gone at unlink, and none can be made without a session;
 * - an op on its way (a pending forget among them): this file forgets it at unlink; the session it was sent on still finishes it;
 * - an import's lines: gone at unlink, and lines handed over with no session are never held (AN IMPORT);
 * - what was said of things asked with no session (couldn't forget, couldn't export: no words in them): gone at link;
 * - the lines drawn: a line drawn under one session names no note under the next, even one that reads the same under the same number.
 *
 * THE ONE PLACE A PUT-BACK IS HELD
 * Chat offers a note back too: on the receipt under the reply in which your Sylo forgot it, or from which the person removed it
 * (features/chat/noted). Its words are handed here (`putBacks.hold`) and held nowhere else, so every rule above lets go of them as
 * it does of the list's own, the bar and the receipt always offer the same notes until the same moment, and a put-back from either
 * is one op, sent once (`putBacks.putBack`). A note your Sylo forgot is told to every device with its words, so another device may
 * put it back first: the receipt hears the note is kept again and has the shelf let go of it (`putBacks.letGo`).
 *
 * Nothing here is logged or reported: a note's words are the person's.
 */
import { MAX_REMOVE_NOTES, type NoteSubject } from "@sylo/protocol/client/frames";
import { importChunks, type NotesView, noteTextProblem } from "@sylo/protocol/client/notes";

import type { ChatSnapshot, ChatStore, NoteEvent } from "@/core/chat/store";

import { type ExportFile, exportFile } from "./export";
import { IMPORT_LINES } from "./import-lines";
import {
  type ImportReading,
  NOTED_SOURCES,
  type NotedDoes,
  type NotedDoing,
  type NotedExport,
  type NotedForgetAll,
  type NotedFormat,
  type NotedFrom,
  type NotedHeld,
  type NotedImport,
  type NotedLabels,
  type NotedLine,
  type NotedPutBack,
  type NotedRemoveImport,
  type NotedSaid,
  type NotedSource,
  type NotedState,
  type NotedStatus,
  type NotedWeight,
  type NotedWhy,
  PUT_BACK_AT_ONCE,
  PUT_BACK_MARGIN_MS,
  PUT_BACK_MS,
} from "./source";
import { readSubjects, sameAbout } from "./subjects";

// the put-back's times and pace are the list's own words too (./source): kept here for what already reads them from this file
export { PUT_BACK_AT_ONCE, PUT_BACK_MARGIN_MS, PUT_BACK_MS };

type Listed = NotesView["notes"][number];

/** What this file needs of the chat: src/core's chat store has it. */
export type NotesLink = Pick<
  ChatStore,
  | "notes"
  | "listNotes"
  | "moreNotes"
  | "start"
  | "forgetNotes"
  | "addNote"
  | "editNote"
  | "removeNotes"
  | "restoreNote"
  | "importNotes"
  | "stopRun"
  | "labelNotes"
  | "onNotes"
  | "subscribe"
  | "takesSubjects"
  | "takesSources"
  | "takesLabels"
  | "takesImportTasks"
> & { getSnapshot(): Pick<ChatSnapshot, "isOpen" | "status"> };

export type LiveOptions = {
  now?: () => number;
  /** A fresh random id for each op. */
  newId: () => string;
  /** Hands an exported file to the person, and says how it went. */
  handOver: (file: ExportFile) => Promise<"shared" | "offered" | "downloaded" | "dismissed">;
};

/** How long the first read may take before the list says it couldn't be read, in place of its bones. */
export const READ_GRACE_MS = 10_000;
/** How long an op may go unanswered on an open connection before its row says it is still waiting. */
export const SLOW_MS = 20_000;
/** How long an act asked while nothing could carry it (no connection, or the list not read yet) waits for a way before its row says it didn't go. */
export const HELD_ACT_MS = 120_000;
/**
 * The most ops filing (and an import's parts) sends in any minute: your Sylo takes sixty a minute from all of a person's devices (rule
 * 150), and this leaves room for whatever else is asked meanwhile.
 */
export const FILE_PACE = 40;
/** How long filing waits after your Sylo says it is busy before it sends the same correction again, and how many times it does. */
export const FILE_BUSY_WAIT_MS = 60_000;
export const FILE_BUSY_TRIES = 2;
const MINUTE_MS = 60_000;

/** An import's source, as the wire names it, in the words the list uses (./source). A source this app doesn't know is named nothing. */
const SOURCES: Readonly<Record<string, string>> = NOTED_SOURCES;

/** What your Sylo's answer to an op means for the person, where it wasn't done. */
export function whyOf(event: Extract<NoteEvent, { kind: "note_result" }>): NotedWhy | undefined {
  if (event.outcome === "done") return undefined;
  if (event.outcome === "offline" || event.outcome === "unknown") return event.outcome;
  switch (event.code) {
    case "no_keys":
      return "locked";
    case "busy":
      return "busy";
    case "stale":
      return "reread";
    case "full":
      return "full";
    case "gone":
      return "gone";
    case "changed":
      return "changed";
    case "unavailable":
      return "unreadable";
    // the subjects named, as your Sylo would keep none of them (client protocol, rule 183)
    case "about_name_empty":
    case "about_you":
    case "about_twice":
      return event.code;
    default:
      return "refused";
  }
}

/** A filing as the screen reads it. */
function labelsOf(labels: NonNullable<Run["labels"]>): NotedLabels {
  if (labels.state === "filing") return { kind: "filing" };
  if (labels.state === "failed") return { kind: "failed", why: labels.why };
  const { count, subjects, inUse, missed } = labels;
  return { kind: "done", count, subjects, inUse, missed };
}

/** Whether two notes read the same in every member a person can see or an op depends on. */
function sameNote(a: Listed, b: Listed): boolean {
  return (
    a.note === b.note &&
    a.version === b.version &&
    a.at === b.at &&
    a.by === b.by &&
    a.text === b.text &&
    a.changed === b.changed &&
    a.topic === b.topic &&
    a.from === b.from &&
    a.batch === b.batch &&
    sameSubjects(a.about, b.about)
  );
}

/** Whether two notes are about the same subjects, in the same order, each spelled and of the kind the same. */
function sameSubjects(a: readonly NoteSubject[] | undefined, b: readonly NoteSubject[] | undefined): boolean {
  return sameAbout(a, b);
}

/** A note's subjects as a line or a put-back keeps them: a copy of each name and kind, or nothing for none. */
function subjectsOf(about: readonly NoteSubject[] | undefined): { about?: readonly NoteSubject[] } {
  return about === undefined || about.length === 0 ? {} : { about: about.map(({ name, kind }) => ({ name, kind })) };
}

function lineOf(note: Listed): NotedLine {
  const from = note.from === undefined ? undefined : SOURCES[note.from];
  return {
    id: String(note.note),
    text: note.text,
    at: note.at,
    by: note.by,
    ...(note.changed === undefined ? {} : { changed: note.changed }),
    ...(from === undefined ? {} : { from }),
    ...(note.batch === undefined ? {} : { batch: note.batch }),
    ...(note.topic === undefined ? {} : { topic: note.topic }),
    ...subjectsOf(note.about),
    ...(note.sources === undefined ? {} : { sources: note.sources.map(({ source, quote }) => (quote === undefined ? { source } : { source, quote })) }),
    ...(note.sensitive === undefined ? {} : { sensitive: note.sensitive }),
    ...(note.importance === undefined ? {} : { importance: note.importance }),
    ...(note.confidence === undefined ? {} : { confidence: note.confidence }),
    ...(note.importanceBy === undefined ? {} : { importanceBy: note.importanceBy }),
    ...(note.seen === undefined ? {} : { seen: note.seen, lastSeen: note.lastSeen ?? note.at }),
    ...(note.faded === undefined ? {} : { faded: note.faded }),
    ...(note.until === undefined ? {} : { until: note.until }),
    ...(note.claim === undefined ? {} : { claim: note.claim }),
    ...(note.day === undefined ? {} : { day: note.day }),
    ...(note.replacedBy === undefined ? {} : { replacedBy: String(note.replacedBy) }),
    ...(note.key === undefined || note.value === undefined ? {} : { key: note.key, value: note.value }),
  };
}

/** Lost, and not just between a restart's quick reconnects: the rule the chat's own presence goes by (features/chat/thread-map.ts). */
function isOffline(snapshot: Pick<ChatSnapshot, "isOpen" | "status">): boolean {
  if (snapshot.isOpen) return false;
  const status = snapshot.status;
  switch (status.kind) {
    case "no_credentials":
    case "wrong_protocol":
      return true;
    case "retrying":
      return status.attempt >= 2;
    case "connecting":
      return status.attempt >= 3;
    default:
      return false;
  }
}

type Waiting = { line: NotedLine; since: number; forget: boolean; change: NotedWeight };

type Op =
  | { kind: "forget"; id: string; kept: Listed; store: string; sentAt: number }
  | { kind: "weigh"; id: string; sentAt: number; faded?: true }
  /** Many notes forgotten in one removal (`forgetMany`), each with its line as drawn; `again`: the second removal after a `changed`. */
  | { kind: "forgetMany"; items: readonly ForgetItem[]; store: string; sentAt: number; again: boolean; run: ForgetRun }
  | { kind: "restore"; note: number; store: string; sentAt: number }
  | { kind: "forgetAll"; sentAt: number }
  | { kind: "import"; sentAt: number }
  | { kind: "removeImport"; sentAt: number }
  /** An import pasted in Chat taken out again (`undoImport`): `done` is told whether it went. */
  | { kind: "undoImport"; batch: string; sentAt: number; done: (went: boolean) => void }
  | { kind: "file"; item: Filing; sentAt: number }
  | { kind: "label"; run: Run; sentAt: number };

/** One note of a removal of many: its line as drawn, and the note it was drawn from. */
type ForgetItem = { readonly line: NotedLine; readonly kept: Listed };

/** One forgetting of many, across its removals: how many are still unanswered, and what the answered ones came to, said once at the end. */
type ForgetRun = { left: number; shelved: number; late: number };

/** One imported note's filing: the correction that gives it its subjects, made once, so one sent again is the same op (rule 148). */
type Filing = {
  readonly opId: string;
  readonly note: number;
  /** The version the note was at when it came in: your Sylo checks it. */
  readonly version: number;
  readonly store: string;
  readonly about: readonly NoteSubject[];
  readonly of: Run;
  tries: number;
};

/** An import as it goes: its chunks, the op each one is sent as, and what your Sylo has answered so far. */
type Run = {
  batch: string;
  from: NotedFrom;
  read: NotedImport["read"];
  lines: number;
  /** The lines still to be answered for, in the chunks they go in; emptied once the import has ended. */
  chunks: readonly (readonly string[])[];
  /** Who or what each of those lines is about, chunk for chunk, where the file said so: filed once the line is in. */
  aboutOf: readonly (readonly (readonly NoteSubject[] | undefined)[])[];
  /** The notes that came in with subjects, and how their filing stands. */
  about: { count: number; filed: number; failed: number };
  /** The op each chunk goes as: made once, so a chunk sent again is the same op. */
  opIds: readonly string[];
  /** The chunk on its way, or the next to go. */
  at: number;
  answered: number;
  came: number;
  same: number;
  leftOut: number;
  state: "sending" | "paused" | "done";
  why: NotedWhy | "stopped" | undefined;
  /** The marker of the store its first part was answered under, and whether the session has held another since. */
  store: string | undefined;
  moved: boolean;
  /** Sent as a task (rule 297): the lines in all, and your Sylo files them itself, so this device sends no `notes_label` for it. */
  task?: { total: number };
  /** Taken out again from Chat while it went: nothing more of it is sent, and nothing is filed. */
  undone?: true;
  /** Your Sylo filing what came in, once the import has ended: the op on its way, or what it came to. */
  labels?:
    | { state: "filing"; opId: string }
    | { state: "done"; count: number; subjects: number; inUse: number; missed: number }
    | { state: "failed"; why: NotedWhy };
};

/** A forgotten note's words, and the subjects it was about, kept for its put-back and no longer. */
type Shelved = { note: number; store: string; text: string; topic?: string; about?: readonly NoteSubject[]; until: number };

/** A note's words as they are held for its put-back: until when by this device's clock, and whether a put-back is on its way. */
export type HeldPutBack = {
  readonly text: string;
  readonly topic?: string;
  readonly about?: readonly NoteSubject[];
  readonly until: number;
  readonly putting: boolean;
};

/** What became of one note's put-back: back (no `why`), or why not. */
export type PutBackAnswer = { readonly note: number; readonly store: string; readonly why: NotedWhy | undefined };

/**
 * The put-back, for whoever else on this device offers one (Chat's receipts). A note is named by its id and the marker of the store
 * it was removed under, always both.
 */
export interface NotePutBacks {
  /**
   * Holds a removed note's words for its put-back. `since` is when its removal was sent, or heard of, by this device's clock: the
   * ten minutes count from there. False, holding nothing, when that time is already up, no chat is linked, or `store` isn't the
   * marker the session holds.
   */
  hold(
    note: { readonly note: number; readonly text: string; readonly topic?: string; readonly about?: readonly NoteSubject[] },
    store: string,
    since: number,
  ): boolean;
  /** What is held for that note now, if anything. */
  of(note: number, store: string): HeldPutBack | undefined;
  /** Puts that one note back, if its words are held and no put-back is on its way. */
  putBack(note: number, store: string): void;
  /**
   * Lets go of the words held for that note: it was heard to be kept again (put back from another device, which was sent the same
   * words), so nothing here is left to put back.
   */
  letGo(note: number, store: string): void;
  /**
   * Hears every change in what is held, and each put-back's answer as it comes (`answered`). Listening asks for no list and shows
   * nothing: it is not a screen.
   */
  listen(listener: (answered?: PutBackAnswer) => void): () => void;
}

/** The note a line was drawn from, and the marker of the store it was read under: what an op on that line names. */
type Drawn = { readonly note: Listed; readonly store: string };

const NO_NOTES: readonly Listed[] = [];
const NO_LINES: readonly NotedLine[] = [];

export class LiveNoted implements NotedSource {
  /** Set by a list that draws kept lines before the live ones come (./cached-noted): acts on a kept line wait for its live counterpart. */
  protected drawsKept = false;
  readonly #now: () => number;
  readonly #newId: () => string;
  readonly #handOver: LiveOptions["handOver"];
  readonly #listeners = new Set<() => void>();
  #chat: NotesLink | undefined;
  #unhear: (() => void) | undefined;
  /** A screen shows the list: it is asked for, and kept current. */
  #watched = false;
  /** The notes the session held when last read, and the lines drawn from them. */
  #notes: readonly Listed[] = NO_NOTES;
  #lines: readonly NotedLine[] = NO_LINES;
  /** Each line with the note it was drawn from, so a line is the same object for as long as its note reads the same. */
  readonly #drawn = new Map<number, { note: Listed; line: NotedLine }>();
  #from = new WeakMap<NotedLine, Drawn>();
  /** The marker of the store the lines drawn were read under; undefined until your Sylo names one. */
  #store: string | undefined;
  readonly #ops = new Map<string, Op>();
  readonly #doing = new Map<string, NotedDoing>();
  /**
   * What the person asked of a note while it couldn't go: kept here, in memory only, by the note's id, and sent by `#flush` once the
   * connection is open and the list is read. A later ask of the same note joins it (the last word of each member wins); a forget ends it.
   */
  readonly #waiting = new Map<string, Waiting>();
  #flushing = false;
  /** Your Sylo took the sensitive mark, importance and fade on this link's connection at some point: still offered while the connection is down. */
  #weighs = false;
  #shelf: Shelved[] = [];
  readonly #putBackHeard = new Set<(answered?: PutBackAnswer) => void>();
  #putting = 0;
  #putBackFailed: NotedPutBack["failed"];
  #putBackCount = 0;
  /** A press of Put back that has more to send than one minute's worth: when its last forty went, and the timer for the next. */
  #putRun: { sentAt: number } | undefined;
  #putTimer: ReturnType<typeof setTimeout> | undefined;
  #wantAll = false;
  #asking = false;
  #forgetAll: NotedForgetAll | undefined;
  #exporting: NotedExport | undefined;
  #run: Run | undefined;
  #removing: NotedRemoveImport | undefined;
  /** Filing an import's notes: the corrections waiting to go, the one on its way, and when the last ones went (for the pace). */
  #queue: Filing[] = [];
  #onWay: Filing | undefined;
  #paced: number[] = [];
  #waitUntil: number | undefined;
  #fileTimer: ReturnType<typeof setTimeout> | undefined;
  /** An import's next chunk, waiting for the pace (or a busy minute) to let it go. */
  #importTimer: ReturnType<typeof setTimeout> | undefined;
  #said: NotedSaid | undefined;
  /** When the read now on its way began, and whether it has outrun its grace. */
  #readingSince: number | undefined;
  /**
   * Reading every older note: the notes held when the older page on its way was asked for, and when the next may be asked after your
   * Sylo answered one with no notes (it was busy: rule 150's minute). The session drops such an answer without a word, so without this
   * every page would be asked for again at once, and again, for as long as your Sylo stayed busy.
   */
  #moreAsked: number | undefined;
  #moreAgainAt: number | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #state: NotedState = { status: "loading", lines: NO_LINES, more: false };

  constructor(options: LiveOptions) {
    this.#now = options.now ?? Date.now;
    this.#newId = options.newId;
    this.#handOver = options.handOver;
  }

  /** Reads `chat`'s notes from now on, in place of any linked before. */
  link(chat: NotesLink): void {
    if (this.#chat === chat) return;
    this.unlink();
    // whatever was asked while no session was linked is not this session's to see or to send: the person signing in may be another
    this.#letGo();
    this.#chat = chat;
    const unhear = chat.onNotes((event) => this.#heard(event));
    // the connection coming and going changes what the list says, and no notes event says so while it is only retrying
    const unwatch = chat.subscribe(() => this.#connectionMoved());
    this.#unhear = () => {
      unhear();
      unwatch();
    };
    this.#offline = isOffline(chat.getSnapshot());
    if (this.#watched) chat.listNotes();
    this.#read();
  }

  /** Lets go of the chat linked, or of `chat` if it is the one: its notes, and every word held here, go with it. */
  unlink(chat?: NotesLink): void {
    if (this.#chat === undefined || (chat !== undefined && chat !== this.#chat)) return;
    const linked = this.#chat;
    this.#unhear?.();
    this.#unhear = undefined;
    this.#chat = undefined;
    linked.forgetNotes();
    this.#letGo();
    this.#publish();
  }

  /**
   * Lets go of everything held: the notes and the lines drawn from them, every op and what was said of it, and every word (the ones
   * kept for a put-back, an import's lines). A line drawn before this names no note afterwards.
   */
  #letGo(): void {
    this.#notes = NO_NOTES;
    this.#lines = NO_LINES;
    this.#drawn.clear();
    this.#from = new WeakMap();
    this.#store = undefined;
    this.#ops.clear();
    this.#doing.clear();
    this.#waiting.clear();
    this.#weighs = false;
    this.#shelf = [];
    this.#putting = 0;
    this.#putBackFailed = undefined;
    this.#endPutRun();
    this.#wantAll = false;
    this.#moreAsked = undefined;
    this.#moreAgainAt = undefined;
    this.#forgetAll = undefined;
    this.#exporting = undefined;
    this.#run = undefined;
    this.#removing = undefined;
    this.#queue = [];
    this.#onWay = undefined;
    this.#paced = [];
    this.#waitUntil = undefined;
    clearTimeout(this.#fileTimer);
    this.#fileTimer = undefined;
    clearTimeout(this.#importTimer);
    this.#importTimer = undefined;
    this.#said = undefined;
    this.#readingSince = undefined;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    if (!this.#watched) {
      this.#watched = true;
      // the first read starts now: the time the list sat unasked (the session began long before anything looked, as when a subject is
      // opened from Chat) is no wait for an answer, so it is its bones, not "couldn't be read"
      this.#readingSince = undefined;
      this.#chat?.listNotes();
      this.#publish();
    }
    return () => this.#listeners.delete(listener);
  };

  readonly getState = (): NotedState => this.#state;

  readonly loadMore = (): void => {
    this.#chat?.moreNotes();
  };

  /**
   * Asks for the list again where the last ask didn't land (turned down for now, or not answered in time). A list that is held is kept
   * current by the session without being asked: reading it again from the top would only let go of what a put-back needs.
   */
  readonly refresh = (): Promise<void> => {
    const chat = this.#chat;
    if (chat !== undefined) {
      const status = chat.notes.status;
      if (status === "idle" || status === "busy" || this.#state.status === "unreachable") {
        this.#readingSince = undefined;
        chat.listNotes();
        this.#publish();
      }
    }
    return Promise.resolve();
  };

  readonly does: NotedDoes = {
    weigh: (line, change) => this.#weigh(line, change),
    forget: (line) => this.#forget(line),
    forgetMany: (lines) => this.#forgetMany(lines),
    settle: (id) => {
      if (this.#doing.get(id)?.kind !== "failed") return;
      this.#doing.delete(id);
      this.#publish();
    },
    putBack: () => this.#putBack(),
    dropPutBack: () => {
      this.#dropShelf();
      this.#publish();
    },
    readAll: () => {
      this.#wantAll = true;
      this.#pump();
      this.#publish();
    },
    forgetAll: (seen) => this.#forgetEverything(seen),
    settleForgetAll: () => {
      if (this.#forgetAll === undefined || this.#forgetAll.kind === "forgetting") return;
      this.#forgetAll = undefined;
      this.#publish();
    },
    exportAll: (format) => this.#export(format),
    settleExport: () => {
      if (this.#exporting === undefined || this.#exporting.kind === "reading" || this.#exporting.kind === "sharing") return;
      this.#exporting = undefined;
      this.#publish();
    },
    removes: true,
    bringIn: (reading, from) => void this.#bringIn(reading, from, false),
    resumeImport: () => {
      const run = this.#run;
      if (run?.state !== "paused") return;
      run.state = "sending";
      run.why = undefined;
      this.#sendChunk(run);
      this.#publish();
    },
    stopImport: () => {
      const run = this.#run;
      if (run?.state !== "paused") return;
      // why it had stopped stays where that says something of the lines: no room for them, or a part that may or may not be in
      this.#endRun(run, run.why === "full" || run.why === "unknown" ? run.why : "stopped");
      this.#publish();
    },
    settleImport: () => {
      if (this.#run?.state !== "done") return;
      this.#run = undefined;
      this.#publish();
    },
    fileImport: () => {
      const run = this.#run;
      const labels = run?.labels;
      // again only where the last didn't land, or left lines unread: a filing that went whole has nothing left to do
      if (run === undefined || labels === undefined || labels.state === "filing" || (labels.state === "done" && labels.missed === 0)) return;
      this.#label(run);
      this.#publish();
    },
    removeImport: (seen) => this.#removeImport(seen),
    settleRemoveImport: () => {
      if (this.#removing === undefined || this.#removing.kind === "removing") return;
      this.#removing = undefined;
      this.#publish();
    },
  };

  // ───────────────────────────────────────── what your Sylo says

  #offline = false;

  #connectionMoved(): void {
    const chat = this.#chat;
    if (chat === undefined) return;
    // a connection that has come back sends what waited for it, once the list is read
    this.#flush();
    const offline = isOffline(chat.getSnapshot());
    if (offline === this.#offline) return;
    this.#offline = offline;
    this.#publish();
  }

  #heard(event: NoteEvent): void {
    // a change's words reach the list through the session, with the `notes` that follows; the words before it are not read here
    if (event.kind === "note") return;
    if (event.kind === "note_result") {
      this.#answered(event);
      return;
    }
    this.#read();
  }

  /** Reads the session's notes again: the lines, what a put-back may still name, and what was waiting on the list. */
  #read(): void {
    const chat = this.#chat;
    const view = chat?.notes;
    const next = view === undefined ? NO_NOTES : view.notes;
    const store = view?.store;
    // another store's notes: every line is drawn anew under its own marker, so no line ever carries a marker it wasn't read under
    if (store !== this.#store) {
      this.#drawn.clear();
      this.#store = store;
    }
    // an import's numbers are your Sylo's answers under the store it held then. Its ops name no note, so they go on into another
    // store (the lines are still the person's to keep), but what was counted before may be of notes no longer kept: the screen says so.
    const run = this.#run;
    if (run !== undefined && run.store !== undefined && store !== undefined && store !== run.store) run.moved = true;
    // a note forgotten under another store can't be put back: its id names another note in this one. The offer ends, and says why.
    if (store !== undefined) {
      const lost = this.#shelf.filter((each) => each.store !== store).length;
      if (lost > 0) {
        this.#shelf = this.#shelf.filter((each) => each.store === store);
        this.#putBackFailed = { why: "reread", count: lost };
      }
    }
    this.#notes = next;
    // a marker the session doesn't hold names no store: an op under it is refused, which is what a note with no store should get
    const under = store ?? "";
    const lines = next.map((note) => {
      const drawn = this.#drawn.get(note.note);
      if (drawn !== undefined && sameNote(drawn.note, note)) {
        drawn.note = note;
        this.#from.set(drawn.line, { note, store: under });
        return drawn.line;
      }
      const line = lineOf(note);
      this.#drawn.set(note.note, { note, line });
      this.#from.set(line, { note, store: under });
      return line;
    });
    const held = new Set(next.map((note) => note.note));
    for (const id of this.#drawn.keys()) if (!held.has(id)) this.#drawn.delete(id);
    if (lines.length !== this.#lines.length || lines.some((line, i) => line !== this.#lines[i])) this.#lines = lines;
    // only a list that is held says a line has left it: while the session is between lists (another store's on its way) none has
    if (view?.status === "ready" || view?.status === "stale") this.#prune(held);
    this.#moreAnswered(view);
    this.#pump();
    this.#exportWhenRead();
    this.#flush();
    this.#publish();
  }

  /** A line that left the list takes what was said of it with it. */
  #prune(held: ReadonlySet<number>): void {
    for (const [id, doing] of this.#doing) {
      if (held.has(Number(id))) continue;
      // an op still on its way is answered whether or not its line is listed: its row is gone, its answer still counts
      if (doing.kind !== "failed") continue;
      this.#doing.delete(id);
    }
  }

  #answered(event: Extract<NoteEvent, { kind: "note_result" }>): void {
    const op = this.#ops.get(event.opId);
    if (op === undefined) return;
    this.#ops.delete(event.opId);
    const why = whyOf(event);
    switch (op.kind) {
      case "forget":
        if (why === undefined || why === "gone") {
          this.#doing.delete(op.id);
          // only a note this op removed can be put back from here: one already gone when it arrived was someone else's to put back
          // and only while its words were kept is a put-back said to be there: an answer that came after their time says none is
          if (why === undefined && event.notes?.includes(op.kept.note)) {
            this.#say(this.#shelve(op.kept, op.store, op.sentAt) ? "forgotten" : "forgotten_late", 1);
          }
        } else this.#doing.set(op.id, { kind: "failed", what: "forget", why });
        break;
      case "weigh":
        // a note gone meanwhile has no row to say this on
        if (why === undefined || why === "gone") this.#doing.delete(op.id);
        else this.#doing.set(op.id, { kind: "failed", what: "weigh", why });
        if (why === undefined && op.faded === true) this.#say("faded", 1, op.id);
        break;
      case "forgetMany":
        this.#forgotMany(op, why, event.notes);
        break;
      case "restore":
        this.#restored(op.note, op.store, why);
        break;
      case "forgetAll":
        if (why === undefined) {
          this.#forgetAll = { kind: "done", count: event.count ?? 0 };
          // everything is forgotten: the words kept for a put-back go too
          this.#dropShelf();
        } else this.#forgetAll = { kind: "failed", why };
        break;
      case "import":
        this.#imported(event, why);
        break;
      case "label":
        this.#labelled(op.run, event, why);
        break;
      case "file":
        this.#filedAnswer(op.item, why);
        break;
      case "undoImport":
        if (why === undefined && this.#run?.batch === op.batch) this.#run = undefined;
        op.done(why === undefined);
        break;
      case "removeImport": {
        const removing = this.#removing;
        if (removing?.kind !== "removing") break;
        if (why === undefined) {
          this.#removing = { batch: removing.batch, kind: "done", count: event.count ?? 0 };
          // what the import screen still said of that import is no longer so
          if (this.#run?.state === "done" && this.#run.batch === removing.batch) this.#run = undefined;
        } else this.#removing = { batch: removing.batch, kind: "failed", why };
        break;
      }
    }
    this.#publish();
  }

  // ───────────────────────────────────────── what the person asks

  /**
   * The note an op on `line` names, with the marker the line was drawn under; or why none is asked: the note reads otherwise by now, or
   * is no longer listed. A line drawn under another store than the one held now is handed on as drawn: its marker is the session's to
   * judge, and the session sends nothing under one it no longer holds.
   */
  #holds(line: NotedLine): Drawn | "changed" | "gone" {
    const drawn = this.#from.get(line);
    if (drawn === undefined) return "gone";
    if (drawn.store !== this.#store) return drawn;
    const now = this.#notes.find((note) => note.note === drawn.note.note);
    if (now === undefined) return "gone";
    return sameNote(drawn.note, now) ? { note: now, store: drawn.store } : "changed";
  }

  /**
   * The line as the list holds it now: the line itself where it was drawn from the session's notes, or the live line a kept one stands for
   * (the same id and the same words, since an id names a note only in its store). None where the live list holds no such note.
   */
  #live(line: NotedLine): NotedLine | undefined {
    if (this.#from.has(line)) return line;
    // only a list that stands in kept lines (./cached-noted) has any: another session's line names nothing of this one's, whatever its id and words
    if (!this.drawsKept) return undefined;
    const drawn = this.#drawn.get(Number(line.id));
    return drawn !== undefined && drawn.note.text === line.text ? drawn.line : undefined;
  }

  /** Whether an op could go now: the connection is open and the list is read. */
  #canSend(): boolean {
    const chat = this.#chat;
    // a list read again over the facts shown (`stale`) still takes a change: your Sylo checks it against what it holds
    return chat !== undefined && chat.getSnapshot().isOpen && (chat.notes.status === "ready" || chat.notes.status === "stale");
  }

  /** The note an act on `line` names, `"gone"` where the whole list is read and doesn't hold it, or `"wait"` while the list can't say yet. */
  #target(line: NotedLine): Drawn | "changed" | "gone" | "wait" {
    const live = this.#live(line);
    if (live !== undefined) return this.#holds(live);
    const view = this.#chat?.notes;
    return view?.status === "ready" && !view.more ? "gone" : "wait";
  }

  /**
   * An act the person asked while nothing could carry it, kept to go the moment something can: the row shows it as done and "waiting", and
   * a connection that is down is started now, so the act itself wakes your Sylo.
   */
  #hold(line: NotedLine, act: { forget?: true; change?: NotedWeight }): void {
    const kept = this.#waiting.get(line.id);
    const forget = act.forget === true || kept?.forget === true;
    const change = { ...kept?.change, ...act.change };
    this.#waiting.set(line.id, { line: kept?.line ?? line, since: kept?.since ?? this.#now(), forget, change });
    this.#doing.set(line.id, forget ? { kind: "forgetting" } : { kind: "weighing", pending: change });
    this.#chat?.start();
    this.#wake(this.#now());
    this.#publish();
  }

  /** Sends what was asked while it couldn't go, once it can; an act that never found a way is told after `HELD_ACT_MS`. */
  #flush(): void {
    if (this.#waiting.size === 0 || this.#flushing || this.#chat === undefined) return;
    this.#flushing = true;
    try {
      const ready = this.#canSend();
      const now = this.#now();
      for (const [id, waiting] of [...this.#waiting]) {
        if (ready) {
          const target = this.#live(waiting.line);
          if (target !== undefined) {
            this.#waiting.delete(id);
            this.#doing.delete(id);
            if (waiting.forget) this.#forget(target);
            else this.#weigh(target, waiting.change);
            continue;
          }
          if (this.#target(waiting.line) === "gone") {
            // the whole list is read and the note isn't in it: nothing left to do
            this.#waiting.delete(id);
            this.#doing.delete(id);
            continue;
          }
        }
        if (now - waiting.since >= HELD_ACT_MS) {
          this.#waiting.delete(id);
          this.#doing.set(id, { kind: "failed", what: waiting.forget ? "forget" : "weigh", why: "offline" });
        }
      }
    } finally {
      this.#flushing = false;
    }
  }

  #forget(line: NotedLine): void {
    const chat = this.#chat;
    const busy = this.#doing.get(line.id);
    if (busy !== undefined && busy.kind !== "failed" && !this.#waiting.has(line.id)) return;
    if (chat === undefined) {
      this.#doing.set(line.id, { kind: "failed", what: "forget", why: "offline" });
      this.#publish();
      return;
    }
    const held = this.#target(line);
    if (held === "gone") {
      this.#waiting.delete(line.id);
      this.#doing.delete(line.id);
      this.#publish();
      return;
    }
    if (held === "changed") {
      this.#waiting.delete(line.id);
      this.#doing.set(line.id, { kind: "failed", what: "forget", why: "changed" });
      this.#publish();
      return;
    }
    if (held === "wait" || !this.#canSend()) {
      this.#hold(line, { forget: true });
      return;
    }
    this.#waiting.delete(line.id);
    const { note, store } = held;
    const opId = this.#newId();
    this.#ops.set(opId, { kind: "forget", id: line.id, kept: note, store, sentAt: this.#now() });
    this.#doing.set(line.id, { kind: "forgetting" });
    if (!chat.removeNotes(opId, store, { notes: [{ note: note.note, version: note.version }] })) this.#notTaken(opId);
    this.#publish();
  }

  /** Marks a fact sensitive or not, sets how much it matters, brings it back from Faded or gives it new words: asked from the version the line was drawn at. */
  #weigh(line: NotedLine, change: NotedWeight): void {
    const chat = this.#chat;
    const busy = this.#doing.get(line.id);
    if (chat === undefined || (busy !== undefined && busy.kind !== "failed" && !this.#waiting.has(line.id))) return;
    if (change.sensitive === undefined && change.importance === undefined && change.faded === undefined && change.text === undefined) return;
    if (change.text !== undefined && (change.text.trim() === "" || change.text === line.text)) return;
    const held = this.#target(line);
    if (held === "gone") {
      this.#waiting.delete(line.id);
      this.#doing.delete(line.id);
      this.#publish();
      return;
    }
    if (held === "changed") {
      this.#waiting.delete(line.id);
      this.#doing.set(line.id, { kind: "failed", what: "weigh", why: "changed" });
      this.#publish();
      return;
    }
    if (held === "wait" || !this.#canSend()) {
      this.#hold(line, { change });
      return;
    }
    this.#waiting.delete(line.id);
    const { note, store } = held;
    const opId = this.#newId();
    this.#ops.set(opId, { kind: "weigh", id: line.id, sentAt: this.#now(), ...(change.faded === true ? { faded: true as const } : {}) });
    this.#doing.set(line.id, { kind: "weighing", pending: change });
    if (!chat.editNote(opId, store, note.note, note.version, change)) this.#notTaken(opId);
    this.#publish();
  }

  /**
   * Forgets `lines`, as drawn: each that still reads as drawn goes in removals by id of at most `MAX_REMOVE_NOTES`, so each keeps its
   * put-back. A line already on its way is left to it; one no longer listed goes quietly; one that reads otherwise says so on its row.
   */
  #forgetMany(lines: readonly NotedLine[]): void {
    const chat = this.#chat;
    const going = new Map<string, ForgetItem[]>();
    for (const line of lines) {
      const busy = this.#doing.get(line.id);
      if (busy !== undefined && busy.kind !== "failed") continue;
      const held = this.#holds(line);
      if (held === "gone") {
        this.#doing.delete(line.id);
        continue;
      }
      if (held === "changed" || chat === undefined) {
        this.#doing.set(line.id, { kind: "failed", what: "forget", why: held === "changed" ? "changed" : "offline" });
        continue;
      }
      const under = going.get(held.store) ?? [];
      under.push({ line, kept: held.note });
      going.set(held.store, under);
    }
    const run: ForgetRun = { left: 0, shelved: 0, late: 0 };
    if (chat !== undefined) for (const [store, items] of going) this.#removeMany(chat, store, items, false, run);
    this.#publish();
  }

  /** Sends `items` in removals of at most `MAX_REMOVE_NOTES` notes, ids rising (the frame's own order), each row on its way. */
  #removeMany(chat: NotesLink, store: string, items: readonly ForgetItem[], again: boolean, run: ForgetRun): void {
    const rising = [...items].sort((a, b) => a.kept.note - b.kept.note);
    const parts: ForgetItem[][] = [];
    for (let at = 0; at < rising.length; at += MAX_REMOVE_NOTES) parts.push(rising.slice(at, at + MAX_REMOVE_NOTES));
    // every removal counted before any is sent: an answer may come before the next one goes
    run.left += parts.length;
    for (const part of parts) {
      const opId = this.#newId();
      this.#ops.set(opId, { kind: "forgetMany", items: part, store, sentAt: this.#now(), again, run });
      for (const { line } of part) this.#doing.set(line.id, { kind: "forgetting" });
      const notes = part.map(({ kept }) => ({ note: kept.note, version: kept.version }));
      if (!chat.removeNotes(opId, store, { notes })) this.#notTaken(opId);
    }
  }

  /**
   * A removal of many's answer: each note it removed is shelved for its put-back; a note already gone goes quietly. Refused as changed,
   * nothing of it was removed (rule 144): the lines that still read as drawn are sent once more, and the rest say why on their rows.
   */
  #forgotMany(op: Extract<Op, { kind: "forgetMany" }>, why: NotedWhy | undefined, notes: readonly number[] | undefined): void {
    const { run } = op;
    run.left -= 1;
    if (why === undefined || why === "gone") {
      // only a note this removal took can be put back from here: one already gone was someone else's to put back
      const removed = new Set(notes);
      for (const { line, kept } of op.items) {
        this.#doing.delete(line.id);
        if (why !== undefined || !removed.has(kept.note)) continue;
        if (this.#shelve(kept, op.store, op.sentAt)) run.shelved += 1;
        else run.late += 1;
      }
    } else if (why === "changed" && !op.again && this.#chat !== undefined) {
      const still: ForgetItem[] = [];
      for (const item of op.items) {
        const held = this.#holds(item.line);
        if (held === "gone") this.#doing.delete(item.line.id);
        else if (held === "changed") this.#doing.set(item.line.id, { kind: "failed", what: "forget", why: "changed" });
        else still.push({ line: item.line, kept: held.note });
      }
      if (still.length > 0) this.#removeMany(this.#chat, op.store, still, true, run);
    } else for (const { line } of op.items) this.#doing.set(line.id, { kind: "failed", what: "forget", why });
    // said once, when the last of its removals is answered: how many went with a put-back, or that the answers came too late for one
    if (run.left > 0) return;
    if (run.shelved > 0) this.#say("forgotten", run.shelved);
    else if (run.late > 0) this.#say("forgotten_late", run.late);
  }

  #forgetEverything(seen: { count: number; newest: NotedLine }): void {
    const chat = this.#chat;
    if (this.#forgetAll?.kind === "forgetting") return;
    const view = chat?.notes;
    if (chat === undefined || view === undefined || view.status === "offline") {
      this.#forgetAll = { kind: "failed", why: "offline" };
      this.#publish();
      return;
    }
    const newest = this.#notes[0];
    const drawn = this.#from.get(seen.newest);
    // whole, current, and exactly what the screen showed: the same store's notes, as many of them, the same newest one. Anything
    // else forgets nothing.
    const asShown =
      view.status === "ready" &&
      !view.more &&
      newest !== undefined &&
      drawn !== undefined &&
      drawn.store === view.store &&
      sameNote(drawn.note, newest) &&
      this.#notes.length === seen.count &&
      // and as many as your Sylo says it keeps: fewer listed than kept would forget notes this device never showed
      (view.count === undefined || view.count === this.#notes.length);
    if (!asShown) {
      this.#forgetAll = { kind: "failed", why: view.status === "locked" ? "locked" : view.status === "busy" ? "busy" : "changed" };
      this.#publish();
      return;
    }
    const opId = this.#newId();
    this.#ops.set(opId, { kind: "forgetAll", sentAt: this.#now() });
    this.#forgetAll = { kind: "forgetting", count: seen.count };
    // under the marker the screen's newest line was drawn under: the one just checked against the session's
    if (!chat.removeNotes(opId, drawn.store, { through: newest.note })) this.#notTaken(opId);
    this.#publish();
  }

  /** The session took nothing for an op (its words or id can't go in a frame): it ends here, in words, as if your Sylo had turned it down. */
  #notTaken(opId: string): void {
    this.#answered({ kind: "note_result", opId, outcome: "refused", code: "refused" });
  }

  // ───────────────────────────────────────── an import

  /**
   * What the person pasted in Chat, brought in as a task where the connection takes tasks (rule 297): it shows in Tasks and your Sylo files
   * it itself. The batch it comes in as, to take it out again with `undoImport`; undefined when nothing was started (another import is
   * going, the connection is down, or there is nothing to bring in).
   */
  bringInPasted(reading: ImportReading, from: NotedFrom): string | undefined {
    // with no connection an import would only pause with its lines held here, which Chat has no screen to resume: it is not started, and the words stay with the person
    if (this.#chat === undefined || !this.#chat.getSnapshot().isOpen) return undefined;
    return this.#bringIn(reading, from, true);
  }

  /**
   * Takes the import `batch` out again, as Chat's "Not facts?" does: nothing more of it is sent, and every note of it your Sylo kept is
   * removed. `done` is told whether it went; false leaves the notes as they are, and the import as it was.
   */
  undoImport(batch: string, done: (went: boolean) => void): void {
    const chat = this.#chat;
    const run = this.#run?.batch === batch ? this.#run : undefined;
    const store = run?.store ?? chat?.notes.store;
    if (chat === undefined || store === undefined) {
      done(false);
      return;
    }
    if (run !== undefined && run.state !== "done") {
      // the part on its way is answered before the removal is (one connection, in order); the rest is never sent
      clearTimeout(this.#importTimer);
      this.#importTimer = undefined;
      run.undone = true;
      this.#endRun(run, "stopped");
      if (run.task !== undefined) chat.stopRun(`import-${batch}`);
    }
    const opId = this.#newId();
    this.#ops.set(opId, { kind: "undoImport", batch, sentAt: this.#now(), done });
    if (!chat.removeNotes(opId, store, { batch })) this.#notTaken(opId);
    this.#publish();
  }

  #bringIn(reading: ImportReading, from: NotedFrom, asTask: boolean): string | undefined {
    if (this.#run !== undefined && this.#run.state !== "done") return undefined;
    const lines = reading.lines.map((line) => line.trim());
    if (lines.length === 0) return undefined;
    const { skipped, split, over, own } = reading;
    // who or what each line is about, where the file said so: held to the protocol's checks again here, whatever handed it over. A list
    // refused here is left out and counted with the ones the reading left out, so the import says how many came in about nothing.
    const about = lines.map((_, i) => readSubjects(reading.about?.[i]));
    const unread = (reading.aboutUnread ?? 0) + about.filter((each, i) => each === undefined && (reading.about?.[i]?.length ?? 0) > 0).length;
    const run: Run = {
      batch: this.#newId(),
      from,
      read: { skipped, split, over, ...(own === undefined ? {} : { own }), ...(unread > 0 ? { aboutUnread: unread } : {}) },
      lines: lines.length,
      chunks: [],
      aboutOf: [],
      about: { count: 0, filed: 0, failed: 0 },
      opIds: [],
      at: 0,
      answered: 0,
      came: 0,
      same: 0,
      leftOut: 0,
      state: "sending",
      why: undefined,
      store: undefined,
      moved: false,
      ...(asTask && this.#chat?.takesImportTasks === true ? { task: { total: lines.length } } : {}),
    };
    this.#run = run;
    // more lines than an import takes, or a line a note can't hold: the screen's reading never gives either, and nothing of such a
    // list is sent, so no part of it is cut or dropped on the way
    if (lines.length > IMPORT_LINES || lines.some((line) => noteTextProblem(line) !== undefined) || !(from in NOTED_SOURCES)) {
      this.#endRun(run, "refused");
      this.#publish();
      return undefined;
    }
    // with no session there is nobody to send to and nobody to hold lines for: they are let go here, so none is left waiting for
    // whichever session is linked next (which may be another person's)
    if (this.#chat === undefined) {
      this.#endRun(run, "offline");
      this.#publish();
      return undefined;
    }
    run.chunks = importChunks(lines);
    let at = 0;
    run.aboutOf = run.chunks.map((chunk) => {
      const of = about.slice(at, at + chunk.length);
      at += chunk.length;
      return of;
    });
    run.opIds = run.chunks.map(() => this.#newId());
    this.#sendChunk(run);
    this.#publish();
    return run.batch;
  }

  /**
   * Sends the chunk the import stands at, as the op that chunk always goes as: at once, or once the pace lets it (no more than
   * `FILE_PACE` ops in any minute, filing's included). A long import is many chunks, and this keeps them within your Sylo's sixty a
   * minute (rule 150) so none is turned down for going too fast.
   */
  #sendChunk(run: Run): void {
    const chat = this.#chat;
    const lines = run.chunks[run.at];
    const opId = run.opIds[run.at];
    // an import is held only while the session it was handed over under is linked, so there is always a chat here
    if (chat === undefined || run !== this.#run || run.state !== "sending") return;
    if (lines === undefined || opId === undefined) {
      this.#endRun(run);
      return;
    }
    const now = this.#now();
    this.#paced = this.#paced.filter((at) => now - at < MINUTE_MS);
    const oldest = this.#paced[0];
    const at = this.#paced.length < FILE_PACE || oldest === undefined ? now : oldest + MINUTE_MS;
    if (at > now) {
      clearTimeout(this.#importTimer);
      this.#importTimer = setTimeout(() => {
        this.#importTimer = undefined;
        this.#sendChunk(run);
        this.#publish();
      }, at - now);
      return;
    }
    this.#ops.set(opId, { kind: "import", sentAt: now });
    this.#paced.push(now);
    // an answer may come before this returns (offline: at once), and is taken then
    if (!chat.importNotes(opId, run.batch, run.from, lines, run.task === undefined ? {} : { task: run.task })) this.#notTaken(opId);
  }

  /** A chunk's answer: counted and followed by the next chunk, or the import stops there with why. */
  #imported(event: Extract<NoteEvent, { kind: "note_result" }>, why: NotedWhy | undefined): void {
    const run = this.#run;
    if (run === undefined || run.state !== "sending" || run.opIds[run.at] !== event.opId) return;
    if (why !== undefined) {
      run.state = "paused";
      run.why = why;
      return;
    }
    this.#fileImported(run, run.chunks[run.at] ?? [], run.aboutOf[run.at] ?? [], event.notes ?? []);
    run.answered += run.chunks[run.at]?.length ?? 0;
    run.came += event.notes?.length ?? 0;
    run.same += event.same ?? 0;
    run.leftOut += event.leftOut ?? 0;
    // what was just counted is of the store the session holds now
    run.store ??= this.#chat?.notes.store;
    run.at += 1;
    if (run.at >= run.chunks.length) {
      this.#endRun(run);
      return;
    }
    // the next chunk goes after the chat's own step has ended, never from inside it
    queueMicrotask(() => {
      if (run !== this.#run || run.state !== "sending") return;
      this.#sendChunk(run);
      this.#publish();
    });
  }

  /** The import has ended: its numbers stay to be read, and the lines it held are let go. What came in is filed next. */
  #endRun(run: Run, why?: NotedWhy | "stopped"): void {
    run.state = "done";
    run.why = why;
    run.chunks = [];
    run.aboutOf = [];
    run.opIds = [];
    this.#labelSoon(run);
  }

  /**
   * Has your Sylo file what an import brought in, once it has ended, something came in, and the notes the file itself said were about
   * someone are filed: the filing passes over a note that names a subject, and changes none that changed since it read it, so it goes
   * after those corrections and never races them. Only on a Sylo that files imports, under the store the import was answered under.
   * Sent after the chat's own step, never from inside it.
   */
  #labelSoon(run: Run): void {
    // a task files itself (rule 299), and an import taken out again files nothing
    if (run.task !== undefined || run.undone || run.labels !== undefined || run.came === 0 || run.about.filed + run.about.failed < run.about.count) return;
    queueMicrotask(() => {
      const chat = this.#chat;
      if (run !== this.#run || run.labels !== undefined || chat === undefined || !chat.takesLabels || run.store === undefined || run.moved) return;
      this.#label(run);
      this.#publish();
    });
  }

  #label(run: Run): void {
    const chat = this.#chat;
    const store = run.store;
    if (chat === undefined || store === undefined) return;
    const opId = this.#newId();
    this.#ops.set(opId, { kind: "label", run, sentAt: this.#now() });
    run.labels = { state: "filing", opId };
    if (!chat.labelNotes(opId, store, run.batch)) this.#notTaken(opId);
  }

  /** What the filing came to, said with the import it filed. */
  #labelled(run: Run, event: Extract<NoteEvent, { kind: "note_result" }>, why: NotedWhy | undefined): void {
    if (run.labels?.state !== "filing" || run.labels.opId !== event.opId) return;
    run.labels =
      why === undefined
        ? { state: "done", count: event.count ?? 0, subjects: event.subjects ?? 0, inUse: event.inUse ?? 0, missed: event.missed ?? 0 }
        : { state: "failed", why };
  }

  /**
   * Files the notes a part of an import brought in whose lines said who or what they were about. `ids` are the notes kept, in the lines'
   * order (rule 146): with as many as the lines, each is its line; with fewer (a line skipped or held back), each is matched to its line by
   * its words, as listed. A note that can't be matched so is left unfiled.
   */
  #fileImported(run: Run, lines: readonly string[], about: readonly (readonly NoteSubject[] | undefined)[], ids: readonly number[]): void {
    if (!about.some((each) => each !== undefined) || ids.length === 0) return;
    const chat = this.#chat;
    const pairs: { note: number; about: readonly NoteSubject[] }[] = [];
    const used = new Set<number>();
    for (const [i, id] of ids.entries()) {
      const listed = this.#notes.find((note) => note.note === id);
      const at = ids.length === lines.length ? i : listed === undefined ? -1 : lines.findIndex((line, j) => !used.has(j) && line === listed.text);
      if (at < 0) continue;
      used.add(at);
      const subjects = about[at];
      if (subjects !== undefined) pairs.push({ note: id, about: subjects });
    }
    if (pairs.length === 0) return;
    run.about.count += pairs.length;
    // a Sylo that takes no subjects on this connection keeps none: the notes stay in, unfiled
    if (chat === undefined || !chat.takesSubjects) {
      run.about.failed += pairs.length;
      return;
    }
    const store = chat.notes.store ?? "";
    for (const pair of pairs) {
      // a note just brought in is at its first version, unless the list already shows it otherwise
      const version = this.#notes.find((note) => note.note === pair.note)?.version ?? 1;
      this.#queue.push({ opId: this.#newId(), note: pair.note, version, store, about: pair.about, of: run, tries: 0 });
    }
    queueMicrotask(() => {
      this.#fileNext();
      this.#publish();
    });
  }

  /** Sends the next correction waiting, if none is on its way and the pace allows; else wakes when it does. */
  #fileNext(): void {
    const chat = this.#chat;
    const next = this.#queue[0];
    if (chat === undefined || this.#onWay !== undefined || next === undefined) return;
    const now = this.#now();
    this.#paced = this.#paced.filter((at) => now - at < MINUTE_MS);
    const oldest = this.#paced[0];
    const free = this.#paced.length < FILE_PACE || oldest === undefined ? now : oldest + MINUTE_MS;
    const at = Math.max(free, this.#waitUntil ?? 0);
    if (at > now) {
      clearTimeout(this.#fileTimer);
      this.#fileTimer = setTimeout(() => {
        this.#fileTimer = undefined;
        this.#fileNext();
        this.#publish();
      }, at - now);
      return;
    }
    this.#waitUntil = undefined;
    this.#queue.shift();
    this.#onWay = next;
    this.#paced.push(now);
    this.#ops.set(next.opId, { kind: "file", item: next, sentAt: now });
    // from the version the note came in at, under the marker it was read under: a note that changed since is refused `changed`
    if (!chat.editNote(next.opId, next.store, next.note, next.version, { about: next.about })) this.#notTaken(next.opId);
  }

  /** One correction's answer: filed, failed for that note alone, sent again after a busy minute, or the end of everything still waiting. */
  #filedAnswer(item: Filing, why: NotedWhy | undefined): void {
    if (this.#onWay === item) this.#onWay = undefined;
    if (why === "busy" && item.tries < FILE_BUSY_TRIES) {
      item.tries += 1;
      this.#queue.unshift(item);
      this.#waitUntil = this.#now() + FILE_BUSY_WAIT_MS;
    } else if (why === "offline" || why === "locked" || why === "busy" || why === "reread") {
      // nothing more can land now: this one and every one still waiting stay unfiled
      for (const each of [item, ...this.#queue]) this.#unsent(each);
      this.#queue = [];
    } else this.#counted(item, why);
    queueMicrotask(() => {
      this.#fileNext();
      this.#publish();
    });
  }

  /** What one note's answer counts for: filed, or not filed. */
  #counted(item: Filing, why: NotedWhy | undefined): void {
    const run = item.of;
    if (why === undefined) run.about.filed += 1;
    else run.about.failed += 1;
    if (run.state === "done") this.#labelSoon(run);
  }

  /** A note's filing that was never sent, or sent and stopped with the rest: unfiled. */
  #unsent(item: Filing): void {
    const run = item.of;
    run.about.failed += 1;
    if (run.state === "done") this.#labelSoon(run);
  }

  #removeImport(seen: { batch: string; count: number; newest: NotedLine }): void {
    const chat = this.#chat;
    if (this.#removing?.kind === "removing") return;
    const view = chat?.notes;
    if (chat === undefined || view === undefined || view.status === "offline") {
      this.#removing = { batch: seen.batch, kind: "failed", why: "offline" };
      this.#publish();
      return;
    }
    const of = this.#notes.filter((note) => note.batch === seen.batch);
    const newest = of[0];
    const drawn = this.#from.get(seen.newest);
    // whole, current, and exactly what the screen showed: the same store's notes, as many of that import, the same newest one, and
    // no part of it still on its way. Anything else forgets nothing.
    const asShown =
      view.status === "ready" &&
      !view.more &&
      newest !== undefined &&
      drawn !== undefined &&
      drawn.store === view.store &&
      drawn.note.batch === seen.batch &&
      sameNote(drawn.note, newest) &&
      of.length === seen.count &&
      // and as many notes listed as your Sylo says it keeps: with fewer, one of this import's may be a note this device never showed
      (view.count === undefined || view.count === this.#notes.length) &&
      !(this.#run?.batch === seen.batch && this.#run.state !== "done");
    if (!asShown) {
      this.#removing = { batch: seen.batch, kind: "failed", why: view.status === "locked" ? "locked" : view.status === "busy" ? "busy" : "changed" };
      this.#publish();
      return;
    }
    const opId = this.#newId();
    this.#ops.set(opId, { kind: "removeImport", sentAt: this.#now() });
    this.#removing = { batch: seen.batch, kind: "removing", count: seen.count };
    // under the marker the screen's line was drawn under: the one just checked against the session's
    if (!chat.removeNotes(opId, drawn.store, { batch: seen.batch })) this.#notTaken(opId);
    this.#publish();
  }

  // ───────────────────────────────────────── the put-back

  /**
   * Keeps a forgotten note's words for its put-back, with the marker of the store it was forgotten under; false, keeping nothing, when
   * the answer came after the words' time was up.
   */
  #shelve(note: Listed, store: string, sentAt: number): boolean {
    const until = sentAt + PUT_BACK_MS - PUT_BACK_MARGIN_MS;
    if (until <= this.#now()) return false;
    this.#shelf = [
      ...this.#shelf.filter((each) => each.note !== note.note || each.store !== store),
      { note: note.note, store, text: note.text, ...(note.topic === undefined ? {} : { topic: note.topic }), ...subjectsOf(note.about), until },
    ];
    this.#putBackFailed = undefined;
    return true;
  }

  /** Lets go of every word kept for a put-back. */
  #dropShelf(): void {
    this.#shelf = [];
    this.#putBackFailed = undefined;
    // a put-back waiting for its next minute goes no further: what is on its way is still answered
    this.#endPutRun();
  }

  /**
   * Lets go of the words whose time has passed, and of a failed put-back's words about them once none is left to try again. What is
   * said of a put-back that was sent and never answered stays: it is given up at the very time its words go (rule 174), and that it
   * couldn't be confirmed is still so, and still news, once they have.
   */
  #sweep(): void {
    const now = this.#now();
    if (!this.#shelf.some((each) => each.until <= now)) return;
    this.#shelf = this.#shelf.filter((each) => each.until > now);
    if (this.#shelf.length === 0 && this.#putBackFailed?.why !== "unknown") this.#putBackFailed = undefined;
  }

  #putBack(): void {
    this.#sweep();
    if (this.#putting > 0 || this.#putRun !== undefined) return;
    if (this.#shelf.length === 0) {
      // the words' time ran out before the timer that sweeps them did (an app back from the background): the offer goes now
      this.#publish();
      return;
    }
    if (this.#chat === undefined) {
      this.#putBackFailed = { why: "offline", count: this.#shelf.length };
      this.#publish();
      return;
    }
    this.#putBackFailed = undefined;
    this.#putBackCount = 0;
    this.#putRun = { sentAt: this.#now() };
    this.#putNext();
  }

  /** The next minute's worth of a press of Put back: the soonest to run out first. Ends it where nothing is left, or nothing can go. */
  #putNext(): void {
    const run = this.#putRun;
    if (run === undefined) return;
    this.#sweep();
    const chat = this.#chat;
    if (this.#shelf.length === 0 || chat === undefined) {
      if (chat === undefined && this.#shelf.length > 0) this.#putBackFailed = { why: "offline", count: this.#shelf.length };
      this.#putDone();
      this.#publish();
      return;
    }
    run.sentAt = this.#now();
    const going = [...this.#shelf].sort((a, b) => a.until - b.until).slice(0, PUT_BACK_AT_ONCE);
    this.#putting = going.length;
    for (const each of going) this.#restore(chat, each);
    this.#publish();
  }

  /**
   * Every put-back on its way is answered. A press of Put back with more held and nothing refused but one note's own (too late, read
   * again) sends the next forty a minute after the last; otherwise it ends: said once, with how many came back, and where it stopped
   * part-way, the bar says how many came back beside why the rest didn't.
   */
  #putAnswered(): void {
    const run = this.#putRun;
    const failed = this.#putBackFailed;
    const stopped = failed !== undefined && failed.why !== "gone" && failed.why !== "reread";
    if (run !== undefined && !stopped && this.#chat !== undefined && this.#shelf.length > 0) {
      clearTimeout(this.#putTimer);
      this.#putTimer = setTimeout(
        () => {
          this.#putTimer = undefined;
          this.#putNext();
        },
        Math.max(0, run.sentAt + MINUTE_MS - this.#now()),
      );
      return;
    }
    this.#putDone();
  }

  /** A put-back ends: how many came back is said once, and kept beside why the rest didn't. */
  #putDone(): void {
    this.#endPutRun();
    const back = this.#putBackCount;
    if (back === 0) return;
    if (this.#putBackFailed !== undefined) this.#putBackFailed = { ...this.#putBackFailed, back };
    this.#say("put_back", back);
  }

  #endPutRun(): void {
    clearTimeout(this.#putTimer);
    this.#putTimer = undefined;
    this.#putRun = undefined;
  }

  /** Sends one held note's put-back, under the marker kept with its words: the store it was forgotten in, whatever the session holds by now. */
  #restore(chat: NotesLink, each: Shelved): void {
    const opId = this.#newId();
    this.#ops.set(opId, { kind: "restore", note: each.note, store: each.store, sentAt: this.#now() });
    // the subjects go back with the words, where your Sylo takes them (client protocol, rule 182)
    const words = { text: each.text, ...(each.topic === undefined ? {} : { topic: each.topic }), ...subjectsOf(each.about) };
    // given up when the shelf lets go of these words, connected or not: the session holds them no longer than this does (rule 174)
    if (chat.restoreNote(opId, each.store, each.note, words, { giveUpAt: each.until })) return;
    if (each.until > this.#now()) {
      this.#notTaken(opId);
      return;
    }
    // the words' time came as it was asked: nothing was sent, so nothing is said of your Sylo, and the shelf lets go as it does on time
    this.#ops.delete(opId);
    this.#putting = Math.max(0, this.#putting - 1);
    this.#sweep();
    if (this.#putting === 0) this.#putAnswered();
  }

  /** One put-back's answer: back (its words are let go), too late or no longer nameable (let go too), or not done (kept, to try again). */
  #restored(note: number, store: string, why: NotedWhy | undefined): void {
    this.#putting = Math.max(0, this.#putting - 1);
    if (why === undefined || why === "gone" || why === "reread") {
      this.#shelf = this.#shelf.filter((each) => each.note !== note || each.store !== store);
    }
    if (why === undefined) this.#putBackCount += 1;
    else this.#putBackFailed = { why, count: (this.#putBackFailed?.count ?? 0) + 1 };
    if (this.#putting === 0) this.#putAnswered();
    for (const heard of [...this.#putBackHeard]) heard({ note, store, why });
  }

  /**
   * The same shelf, for Chat's receipts: its words are held here and nowhere else, so the bar and a receipt can never offer
   * different notes, or the same note until different moments.
   */
  readonly putBacks: NotePutBacks = {
    hold: (note, store, since) => {
      const until = since + PUT_BACK_MS - PUT_BACK_MARGIN_MS;
      // a marker the session doesn't hold names no store this device can put a note back into
      if (this.#chat === undefined || this.#chat.notes.store !== store || until <= this.#now()) return false;
      this.#shelf = [
        ...this.#shelf.filter((each) => each.note !== note.note || each.store !== store),
        { note: note.note, store, text: note.text, ...(note.topic === undefined ? {} : { topic: note.topic }), ...subjectsOf(note.about), until },
      ];
      this.#putBackFailed = undefined;
      this.#publish();
      return true;
    },
    of: (note, store) => {
      const now = this.#now();
      const held = this.#shelf.find((each) => each.note === note && each.store === store && each.until > now);
      if (held === undefined) return undefined;
      let putting = false;
      for (const op of this.#ops.values()) putting ||= op.kind === "restore" && op.note === note && op.store === store;
      return { text: held.text, ...(held.topic === undefined ? {} : { topic: held.topic }), ...subjectsOf(held.about), until: held.until, putting };
    },
    putBack: (note, store) => {
      const chat = this.#chat;
      this.#sweep();
      const held = this.#shelf.find((each) => each.note === note && each.store === store);
      // one put-back at a time, the bar's or a receipt's: a second press, from either, asks for nothing more
      if (chat !== undefined && held !== undefined && this.#putting === 0 && this.#putRun === undefined) {
        this.#putBackFailed = undefined;
        this.#putBackCount = 0;
        this.#putting = 1;
        this.#restore(chat, held);
      }
      this.#publish();
    },
    letGo: (note, store) => {
      if (!this.#shelf.some((each) => each.note === note && each.store === store)) return;
      this.#shelf = this.#shelf.filter((each) => each.note !== note || each.store !== store);
      // what was said of a put-back that didn't land was about words no longer held
      if (this.#shelf.length === 0) this.#putBackFailed = undefined;
      this.#publish();
    },
    listen: (listener) => {
      this.#putBackHeard.add(listener);
      return () => this.#putBackHeard.delete(listener);
    },
  };

  // ───────────────────────────────────────── every line, and the export

  /** Asks for the next older page while every line is wanted, one at a time, never from inside the chat's own step. */
  #pump(): void {
    const chat = this.#chat;
    const view = chat?.notes;
    if (!this.#wantAll || chat === undefined || view === undefined) return;
    if (!view.more || (view.status !== "ready" && view.status !== "stale")) {
      this.#wantAll = false;
      return;
    }
    if (view.status !== "ready" || view.loadingMore || this.#asking || this.#moreHeld()) return;
    this.#asking = true;
    queueMicrotask(() => {
      this.#asking = false;
      const now = chat.notes;
      // your Sylo gave no notes for the last page asked: the next waits out its minute (the timer asks then)
      if (!this.#wantAll || this.#chat !== chat || this.#moreHeld() || now.status !== "ready" || now.loadingMore || !now.more) return;
      const before = now.notes.length;
      chat.moreNotes();
      // on its way: its answer is judged as it comes (#moreAnswered); answered as it was asked, judged now
      if (chat.notes.loadingMore) this.#moreAsked = before;
      else {
        this.#judgeMore(chat.notes, before);
        this.#publish();
      }
    });
  }

  /** Whether the next older page waits, after your Sylo gave no notes for the last one asked. */
  #moreHeld(): boolean {
    return this.#moreAgainAt !== undefined && this.#now() < this.#moreAgainAt;
  }

  /** The older page on its way, once the session holds no ask on its way any more: judged (#judgeMore). */
  #moreAnswered(view: NotesView | undefined): void {
    const asked = this.#moreAsked;
    if (asked === undefined || view === undefined || view.loadingMore) return;
    this.#moreAsked = undefined;
    this.#judgeMore(view, asked);
  }

  /** Notes came, and the next may be asked; or none while more are left (turned down: busy, or sealed), and the next waits a minute. */
  #judgeMore(view: NotesView, before: number): void {
    const refused = view.status === "ready" && view.more && view.notes.length <= before;
    this.#moreAgainAt = refused ? this.#now() + MINUTE_MS : undefined;
  }

  #export(format: NotedFormat): void {
    if (this.#exporting?.kind === "reading" || this.#exporting?.kind === "sharing") return;
    this.#exporting = { kind: "reading", format };
    this.#wantAll = true;
    this.#pump();
    this.#exportWhenRead();
    this.#publish();
  }

  /** Makes the file once every line is in and the list is current; a list that can't get there ends the export in words. */
  #exportWhenRead(): void {
    const exporting = this.#exporting;
    if (exporting?.kind !== "reading") return;
    const view = this.#chat?.notes;
    const status = view?.status ?? "offline";
    if (status === "stale" || status === "loading" || (status === "ready" && (view?.more || view?.loadingMore))) return;
    const { format } = exporting;
    if (status !== "ready") {
      this.#wantAll = false;
      this.#exporting = { kind: "failed", format, why: status === "locked" ? "locked" : status === "busy" ? "busy" : "offline" };
      return;
    }
    // a note being forgotten (by itself, with everything, or with its import) is still listed with the words it had,
    // and a file made now would hold words the person has just asked to be rid of. No file is made, and the panel says to export
    // again once the change has landed.
    for (const op of this.#ops.values()) {
      if (op.kind !== "forget" && op.kind !== "forgetMany" && op.kind !== "forgetAll" && op.kind !== "removeImport") continue;
      this.#wantAll = false;
      this.#exporting = { kind: "failed", format, why: "changing" };
      return;
    }
    // a sensitive fact stays out of what leaves the device (rule 372)
    const lines = this.#lines.filter((line) => line.sensitive !== true);
    const count = lines.length;
    const leftOut = this.#lines.length - count;
    const left = leftOut > 0 ? { leftOut } : {};
    const mine: NotedExport = { kind: "sharing", format, count, ...left };
    this.#exporting = mine;
    const settle = (next: NotedExport) => {
      // an export let go of meanwhile (the session ended, and another may have begun in the next one) says nothing
      if (this.#exporting !== mine) return;
      this.#exporting = next;
      this.#publish();
    };
    let handing: Promise<"shared" | "offered" | "downloaded" | "dismissed">;
    try {
      handing = this.#handOver(exportFile(lines, format, this.#now()));
    } catch {
      handing = Promise.reject(new Error("no file"));
    }
    handing.then(
      (how) => settle({ kind: "done", format, count, how, ...left }),
      () => settle({ kind: "failed", format, why: "file" }),
    );
  }

  // ───────────────────────────────────────── what the screen reads

  #say(kind: NotedSaid["kind"], count: number, line?: string): void {
    this.#said = { seq: (this.#said?.seq ?? 0) + 1, kind, count, ...(line === undefined ? {} : { line }) };
  }

  /** Why an op on its way hasn't landed, if there is a reason to give. */
  #heldOf(opId: string, op: Op, view: NotesView | undefined, isOpen: boolean): NotedHeld | undefined {
    if (!isOpen) return "offline";
    if (view?.ops.get(opId)?.waiting === "keys") return "locked";
    return this.#now() - op.sentAt >= SLOW_MS ? "slow" : undefined;
  }

  #status(view: NotesView | undefined, now: number): NotedStatus {
    const reading = (): NotedStatus => {
      this.#readingSince ??= now;
      return now - this.#readingSince >= READ_GRACE_MS ? "unreachable" : "loading";
    };
    const status = view?.status ?? "offline";
    if (status === "ready" || status === "unavailable" || status === "locked" || status === "busy") this.#readingSince = undefined;
    switch (status) {
      case "ready":
        return view?.loadingMore ? "loadingMore" : "ready";
      case "unavailable":
      case "locked":
      case "busy":
        return status;
      case "offline":
        if (this.#chat !== undefined && this.#offline) {
          this.#readingSince = undefined;
          return "offline";
        }
        // between connections, or not linked yet: a read on its way for a while, then words
        return this.#lines.length > 0 ? (this.#chat === undefined ? "offline" : "loading") : reading();
      case "stale":
        return "checking";
      default:
        // idle, or the first page on its way
        return reading();
    }
  }

  /** The import as the screen reads it. */
  #importing(): NotedImport | undefined {
    const run = this.#run;
    if (run === undefined) return undefined;
    const { batch, from, lines, answered, came, same, leftOut, read } = run;
    const base = {
      batch,
      from,
      lines,
      answered,
      came,
      same,
      leftOut,
      read,
      ...(run.moved ? { moved: true as const } : {}),
      ...(run.about.count > 0 ? { about: { ...run.about } } : {}),
      ...(run.labels === undefined ? {} : { labels: labelsOf(run.labels) }),
    };
    if (run.state === "sending") return { ...base, kind: "sending" };
    if (run.state === "paused") return { ...base, kind: "paused", why: run.why === undefined || run.why === "stopped" ? "refused" : run.why };
    return { ...base, kind: "done", rest: lines - answered, ...(run.why === undefined ? {} : { why: run.why }) };
  }

  #publish(): void {
    const chat = this.#chat;
    const view = chat?.notes;
    const now = this.#now();
    // the session's own word for it, which is current inside the very step that closed the connection (the chat's snapshot follows)
    const isOpen = view !== undefined && view.status !== "offline" && view.status !== "idle";
    this.#sweep();
    const doing = new Map(this.#doing);
    let forgetAll = this.#forgetAll;
    let importing = this.#importing();
    let removingImport = this.#removing;
    let puttingHeld: NotedHeld | undefined;
    for (const [opId, op] of this.#ops) {
      const held = this.#heldOf(opId, op, view, isOpen);
      if (held === undefined) continue;
      if (op.kind === "forgetAll" && forgetAll?.kind === "forgetting") forgetAll = { ...forgetAll, held };
      else if (op.kind === "import" && importing?.kind === "sending") importing = { ...importing, held };
      else if (op.kind === "removeImport" && removingImport?.kind === "removing") removingImport = { ...removingImport, held };
      else if (op.kind === "restore") puttingHeld = held;
      else if (op.kind === "forgetMany") {
        for (const { line } of op.items) {
          const row = doing.get(line.id);
          if (row?.kind === "forgetting") doing.set(line.id, { ...row, held });
        }
      } else if (op.kind === "forget" || op.kind === "weigh") {
        const row = doing.get(op.id);
        if (row !== undefined && row.kind !== "failed") doing.set(op.id, { ...row, held });
      }
    }
    // what waits for a way to go says so while the connection is down, so the row can say it is kept
    for (const id of this.#waiting.keys()) {
      const row = doing.get(id);
      if (row !== undefined && row.kind !== "failed") doing.set(id, isOpen ? row : { ...row, held: "offline" });
    }
    if (chat?.takesSources === true) this.#weighs = true;
    const putBack: NotedPutBack | undefined =
      this.#shelf.length > 0 || this.#putting > 0 || this.#putRun !== undefined || this.#putBackFailed !== undefined
        ? {
            count: this.#shelf.length,
            until: Math.max(0, ...this.#shelf.map((each) => each.until)),
            putting: this.#putting > 0 || this.#putRun !== undefined,
            ...(this.#putRun !== undefined && this.#putBackCount > 0 ? { back: this.#putBackCount } : {}),
            ...(this.#putting > 0 && puttingHeld !== undefined ? { held: puttingHeld } : {}),
            ...(this.#putBackFailed === undefined ? {} : { failed: this.#putBackFailed }),
          }
        : undefined;
    const next: NotedState = {
      status: this.#status(view, now),
      lines: this.#lines,
      more: view?.more ?? false,
      ...(view?.count === undefined ? {} : { total: view.count }),
      doing,
      ...(putBack === undefined ? {} : { putBack }),
      ...(this.#wantAll && view?.more ? { readingAll: true } : {}),
      ...(this.#wantAll && view?.more && this.#moreAgainAt !== undefined && this.#moreAgainAt > now ? { moreHeld: true as const } : {}),
      ...(forgetAll === undefined ? {} : { forgetAll }),
      ...(this.#exporting === undefined ? {} : { exporting: this.#exporting }),
      ...(importing === undefined ? {} : { importing }),
      ...(removingImport === undefined ? {} : { removingImport }),
      ...(this.#said === undefined ? {} : { said: this.#said }),
      // offered while the connection is down too: an act asked then is kept and goes when it is back
      ...(this.#weighs || (chat !== undefined && !isOpen) ? { weighs: true as const } : {}),
    };
    // a state that says what the last said is the last one: the screens drawing 2,000 lines are told nothing, and keep what they worked out
    const moved = !sameState(this.#state, next);
    if (moved) this.#state = next;
    this.#wake(now);
    if (moved) for (const listener of [...this.#listeners]) listener();
    // the put-backs' own listeners see each publish, and look for themselves at what moved
    for (const heard of [...this.#putBackHeard]) heard();
  }

  /** Wakes when the next thing time changes is due: a read outrunning its grace, an op turning slow, a put-back's words running out. */
  #wake(now: number): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    const due: number[] = this.#shelf.map((each) => each.until);
    if (this.#readingSince !== undefined && now - this.#readingSince < READ_GRACE_MS) due.push(this.#readingSince + READ_GRACE_MS);
    for (const op of this.#ops.values()) if (now - op.sentAt < SLOW_MS) due.push(op.sentAt + SLOW_MS);
    for (const waiting of this.#waiting.values()) if (now - waiting.since < HELD_ACT_MS) due.push(waiting.since + HELD_ACT_MS);
    if (this.#wantAll && this.#moreAgainAt !== undefined && this.#moreAgainAt > now) due.push(this.#moreAgainAt);
    if (due.length === 0) return;
    this.#timer = setTimeout(
      () => {
        // the next older page, where its minute is up
        this.#pump();
        this.#flush();
        this.#publish();
      },
      Math.max(0, Math.min(...due) - now) + 20,
    );
  }
}

/** Whether two states say the same: the same lines (the one list, never read through), and every other part equal. */
function sameState(a: NotedState, b: NotedState): boolean {
  const keys = Object.keys(a) as (keyof NotedState)[];
  return keys.length === Object.keys(b).length && keys.every((key) => (key === "lines" ? a.lines === b.lines : sameValue(a[key], b[key])));
}

/** Equality for the plain values a state holds: words, numbers, plain objects, lists and maps. */
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map && b instanceof Map) || a.size !== b.size) return false;
    for (const [key, value] of a) if (!b.has(key) || !sameValue(value, b.get(key))) return false;
    return true;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}
