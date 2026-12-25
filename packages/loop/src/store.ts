// What your Sylo's loop keeps between frames, turns and restarts: the transcript and the reactions on it, the person's and its own, side
// threads' titles, pins and archives, the queue of the person's messages waiting for a turn, runs and their mail, notes, pages, the person's
// setting for what is kept and their brief, and checkpoints. A
// plaintext store serves test data; a sealed store serves real data, sealing each record's content (what the person wrote or reads, named on
// each type below) and keeping only content-free metadata in the clear. Every method is async, so callers can't tell the two apart.

import type { BookFor, Detail, Gone } from "@sylo/protocol/client/details";
import {
  type AutonomyActs,
  type AutonomyLevel,
  autonomyActsAt,
  autonomyLevels,
  MAX_NOTE_SUBJECTS,
  MAX_SUBJECT_NAME,
  type NoteSubjectKind,
  noteSubjectKinds,
  type TaskRecord,
} from "@sylo/protocol/client/frames";
import { type KeepingProblem, type KeepingSetting, keepingProblem, sameKeeping, subjectKey } from "@sylo/protocol/client/keeping";
import type { CustomWord } from "@sylo/protocol/client/voice";
import { readWorkSource, type WorkSource } from "@sylo/protocol/client/work-source";
import type { BriefStore } from "./brief.ts";
import { DOMAINS, type Domain } from "./domains.ts";
import type { Kept } from "./keep.ts";
import { chatWords, importLine, isTheirs, type Origin, originOf, ownWords, type PersonMessage, type PersonRecord, theirWords, viaOf } from "./person-record.ts";
import { reinforce } from "./salience.ts";
import { sensitiveBackstop, sensitiveFloor } from "./sensitive.ts";
import {
  checkedOrigin as checkedSourceOrigin,
  inspectRef,
  inspectRefs,
  MAX_SOURCE_KEY,
  MAX_SOURCE_REFS,
  MAX_SOURCE_VALUE,
  mergeRefs,
  readRefs,
  refsAfterTombstone,
  type SourceOrigin,
  type SourceRef,
  type SourceStore,
  sourceRefusals,
  unionRefs,
  withoutFormatCharacters,
} from "./sources.ts";
import type { StepKind } from "./steps.ts";

// What a subject is, which the wire and the command line must agree on with the store: one list of kinds and one key, kept in the
// protocol, which both can import, and handed on from here.
// A person's message has two shapes: the `PersonRecord` a writer hands a store and a store keeps (its words and where they came from), and the `PersonMessage` every reader holds, which has
// neither, so that "what the person said" has one door (`theirWords`, `isTheirs`, `originOf`; `person-record.ts`).
export {
  chatWords,
  importLine,
  isTheirs,
  MAX_NOTE_SUBJECTS,
  MAX_SUBJECT_NAME,
  type NoteSubjectKind,
  noteSubjectKinds,
  type Origin,
  originOf,
  ownWords,
  type PersonMessage,
  type PersonRecord,
  subjectKey,
  theirWords,
  viaOf,
};

/** One thing the person sent, as the work that took it heard it: its words and how they came. */
export interface Heard {
  readonly text: string;
  readonly origin: Origin;
  /** The message's place in the transcript, set only where the delivery ledger of `sylo remote` reads it (`Turns.heardWithSeqs`, a task's kept words); `Said.heard` has none. */
  readonly seq?: number;
}

/**
 * Whether what was heard holds anything the person said or chose, for the one question of whether a send, a share, an invitation or a call needs its card (commands
 * spec, rule 37): words they typed or dictated, a tap on a quick reply that work clear of outside content offered, or the answer to a card such work asked, as a person's
 * own tap on "Send it to Ana" is their yes. Never an import, and never words from Slack (`Origin` `slack`: no device key stands behind them, so the card stays). A tap on an offer of work that had read outside content is never among what a turn hears (`PersonMessage.tapped`
 * is `outside`, and limits the work instead). It names no one: the people they named are `wordsOfTheirOwn`'s alone.
 */
export const statesTheirOwn = (heard: readonly Heard[]): boolean => heard.some((each) => each.origin !== "imported" && each.origin !== "slack");

/** The words among what was heard that are the person's own: what they typed or dictated, never the label of an option they tapped. */
export function wordsOfTheirOwn(heard: readonly Heard[]): string[] {
  return heard.filter((each) => ownWords(each.origin)).map((each) => each.text);
}

/** `wordsOfTheirOwn` with each message's `seq`, where it is known: what `sylo remote` keeps a ledger of (a message reaches a session once). */
export function messagesOfTheirOwn(heard: readonly Heard[]): { readonly seq?: number; readonly text: string }[] {
  return heard.filter((each) => ownWords(each.origin)).map((each) => ({ ...(each.seq === undefined ? {} : { seq: each.seq }), text: each.text }));
}

const SPOKEN_DIGITS: Readonly<Record<string, string>> = {
  zero: "0",
  oh: "0",
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
};

/** One spoken word: as said, bare of the punctuation around it (lower case), and the punctuation that follows it (`stop`: where a spoken number ends, as a typed one does). */
interface Spoken {
  readonly raw: string;
  readonly key: string;
  readonly stop: string;
}
function spokenWord(raw: string): Spoken {
  const key = raw.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  return { raw, key, stop: raw.slice(raw.replace(/[^\p{L}\p{N}]+$/u, "").length) };
}
/** A digit said as a word ("seven") or written alone ("7"). */
const digitOf = (word: Spoken | undefined): string | undefined =>
  word === undefined ? undefined : (SPOKEN_DIGITS[word.key] ?? (/^\d$/u.test(word.key) ? word.key : undefined));

/** One spoken word as it is written: a digit, a `+`, or the word as said. `ends`: the punctuation after it ends a number. */
interface Piece {
  text: string;
  raw: string;
  kind: "digit" | "sign" | "word";
  oh: boolean;
  ends: boolean;
}

/**
 * A message of speech as a value is written, for the one thing code can read without a model: digits. "zero four one two three four five" is 0412345 and "plus six one" is
 * +61. Nothing else is read, so a spoken address, a dash or any other way speech writes a value is left as said and is checked as a shown value is (`SHOWN_RULE`), never
 * trusted here. A spoken number ends where a typed one does, at a comma, a stop, a question or exclamation mark, a semicolon or a colon ("five, four one two" is the
 * numbers 5 and 412, never 5412), and it takes two or more digits to be a number: a lone "one" or "oh" stays the word ("no one", "oh, I see"). "Plus" is a sign only in front
 * of a number.
 */
export function spokenForm(text: string): string {
  const words = text
    .normalize("NFKC")
    .split(/\s+/u)
    .filter((word) => word !== "")
    .map(spokenWord);
  const pieces = words.map((word, at): Piece => {
    const digit = digitOf(word);
    if (digit !== undefined) {
      return { text: `${digit}${word.stop}`, raw: word.raw, kind: "digit", oh: word.key === "oh", ends: word.stop !== "" };
    }
    const sign = word.key === "plus" && word.raw.toLowerCase() === "plus" && digitOf(words[at + 1]) !== undefined;
    return { text: sign ? "+" : word.raw, raw: word.raw, kind: sign ? "sign" : "word", oh: false, ends: word.stop !== "" };
  });
  // A run of digits with nothing between them is one number; a run of one digit, or of "oh" alone, is no number and stays as it was said.
  for (let at = 0; at < pieces.length; ) {
    let end = at;
    while (pieces[end]?.kind === "digit" && !pieces[end]?.ends && pieces[end + 1]?.kind === "digit") {
      end += 1;
    }
    const run = pieces.slice(at, end + 1);
    if (run[0]?.kind === "digit" && (run.length === 1 || run.every((piece) => piece.oh))) {
      for (const piece of run) {
        [piece.text, piece.kind] = [piece.raw, "word"];
      }
    }
    at = end + 1;
  }
  // A plus whose digits stayed words is the word.
  for (const [at, piece] of pieces.entries()) {
    if (piece.kind === "sign" && pieces[at + 1]?.kind !== "digit") {
      [piece.text, piece.kind] = [piece.raw, "word"];
    }
  }
  return pieces.reduce((made, piece, at) => {
    const before = pieces[at - 1];
    const close = before === undefined || before.kind === "sign" || (before.kind === "digit" && piece.kind === "digit" && !before.ends);
    return made === "" || close ? `${made}${piece.text}` : `${made} ${piece.text}`;
  }, "");
}

/** One of the person's own messages: its words, how they came, and, for speech, the same words as a value is written (`spokenForm`) when that differs. */
export interface OwnWords {
  readonly text: string;
  readonly origin: "typed" | "dictated";
  readonly spoken?: string;
}

/**
 * The person's own messages (what they typed or dictated, never a tapped option's label), each with the way speech writes it beside it: a value they said aloud is in their
 * own words, and no model is asked whether it is. The spoken version belongs to its message, so a reader that takes one message (the newest) or checks a value and its label
 * as spans of one message gets the message's own.
 */
export function ownMessages(heard: readonly Heard[]): OwnWords[] {
  return heard.flatMap((each): OwnWords[] => {
    if (each.origin !== "typed" && each.origin !== "dictated") {
      return [];
    }
    const spoken = each.origin === "dictated" ? spokenForm(each.text) : each.text;
    return [{ text: each.text, origin: each.origin, ...(spoken === each.text ? {} : { spoken }) }];
  });
}

/** What your Sylo wrote, committed once complete. Content: `text`. */
export interface SyloMessage {
  readonly from: "sylo";
  readonly text: string;
  readonly messageId: string;
  readonly runId?: string;
  /** The side thread it answers in; absent for the main thread. */
  readonly thread?: string;
  /** The import this message ends (the source's id, nothing else): Sylo's end message of an import, so a screen never reads which import a message is from its id. */
  readonly source?: string;
}

export type Message = PersonMessage | SyloMessage;

/** A message with its place in the transcript, from 1, and the time it was committed. Seqs have gaps only where a thread was erased. */
export type Committed<M extends Message = Message> = M & { readonly seq: number; readonly at: number };

/** A message as a store holds it: the person's with its words and where they came from, which a reader is never handed (`Committed`). */
export type CommittedRecord = Committed<PersonRecord | SyloMessage>;

/**
 * A committed message without its words: its seq, who wrote it, its thread, whether it is a run's (`run`) and whether it is a card's answer (`card`). All a store keeps in the clear
 * beside it, and so all a head can say. It is NOT a reading of whose words a message holds: a tap on a quick reply and a paste look like typed words here, because a sealed store keeps
 * where words came from only inside the sealed message (a column in the clear would be a change of the storage layout, and `STORAGE_VERSION` for a count). A head is for choosing which
 * messages to open, and a message opened is read through `theirWords`, which has the last say; a head-level reader never decides that words are the person's.
 */
export interface MessageHead {
  readonly seq: number;
  readonly from: Message["from"];
  readonly thread?: string;
  readonly run?: true;
  readonly card?: true;
}

/** A message's head, as `TranscriptStore.heads` answers it. */
export function headOf(message: Committed): MessageHead {
  return {
    seq: message.seq,
    from: message.from,
    ...(message.thread === undefined ? {} : { thread: message.thread }),
    ...(message.runId === undefined ? {} : { run: true as const }),
    ...(message.from === "person" && originOf(message) === "card" ? { card: true as const } : {}),
  };
}

/** A committed message, and whether this call stored it or found it stored by an earlier call with the same id. */
export interface Stored<M extends Message> {
  readonly message: Committed<M>;
  readonly created: boolean;
  /** A repeat of a message deleted since (client protocol, rule 18): the deletion that took it, and `message` is the resend at the seq it had. */
  readonly deleted?: MessageDeletion;
}

/**
 * The messages of one thread around one `seq` (client protocol, rule 389): what `TranscriptStore.around` reads. `held` says whether the thread
 * holds a message at that `seq`; when it doesn't, there are no messages. `messages` are the thread's alone, oldest first: up to the number asked
 * for before it, the message itself unless it is still waiting to be sealed, and up to the number asked for after it.
 */
export interface Around {
  readonly held: boolean;
  readonly messages: readonly Committed[];
  /** Whether the thread holds messages below the earliest of `messages` (or below `seq`, when none is before it), and above the latest. */
  readonly moreBefore: boolean;
  readonly moreAfter: boolean;
}

/**
 * A stretch of the transcript read newest first (client protocol, rule 511): what `TranscriptStore.older` reads. `looked` counts every message
 * of the stretch, one still waiting to be sealed included, and `lowest` is the lowest `seq` among them; `messages` are those that can be read.
 */
export interface Older {
  readonly messages: readonly Committed[];
  readonly looked: number;
  /** The lowest `seq` looked at; absent when the stretch held no message. */
  readonly lowest?: number;
  /** Whether the transcript holds messages below `lowest`. */
  readonly more: boolean;
}

/** A side thread taken out of the transcript (the client protocol, rules 61 to 65): the seq it took after what it erased, and when. */
export interface Erasure {
  readonly seq: number;
  readonly at: number;
  /** An id the client made: no content. */
  readonly thread: string;
}

/**
 * A deleted message is kept as an erasure whose "thread" is `~` and the message's seq: no thread id has a `~` (the protocol's ids are letters,
 * digits, `_` and `-`), so the two never meet, the erasures keep their one record kind at the backend, and no storage made before needs a migration.
 */
export function deletedThread(message: number): string {
  return `~${message}`;
}

/** The seq of the message an erasure row records the deletion of, or undefined when it erased a thread. */
export function deletedMessage(erasure: { readonly thread: string }): number | undefined {
  const seq = erasure.thread.startsWith("~") ? erasure.thread.slice(1) : "";
  return /^[1-9][0-9]{0,14}$/.test(seq) ? Number(seq) : undefined;
}

/** One message deleted for good (the client protocol, rules 643 to 648): the seq the deletion took, when, and the seq of the message that is gone. */
export interface MessageDeletion {
  readonly seq: number;
  readonly at: number;
  readonly message: number;
}

/** What deleting one message did: the deletion, and whether it is new. */
export interface MessageDeleted {
  readonly deletion: MessageDeletion;
  readonly created: boolean;
  /** The thread the message was in; absent for the main thread. Only when the deletion is new. */
  readonly thread?: string;
  /**
   * The days whose Journal items rested on the message: they went in the same step as the message, with the summaries over them, and the work that remains is owed
   * (rebuild rows) to the desk, which is told these days. Only when the deletion is new.
   */
  readonly journalDays?: readonly string[];
}

/** What erasing a side thread did: the erasure, whether it is new, and (when it is) the sources it turned deleted and whether a note lost a quote. */
export interface ThreadErased {
  readonly erasure: Erasure;
  readonly created: boolean;
  readonly sources?: readonly string[];
  readonly notesChanged?: boolean;
  /** The ids of the documents written in the thread, which went with it (client protocol, rule 443). */
  readonly artifacts?: readonly string[];
  /** The days whose Journal items rested on the thread: the items went in the same step as the thread, and the day's pass reads what is left again. */
  readonly journalDays?: readonly string[];
}

export interface TranscriptStore {
  /**
   * Commits the person's message once per `clientMessageId` and, in the same step, queues it for the turns, or with `toRun` posts it to that
   * background run's mail instead. A repeat returns what was stored and goes nowhere again; so does one of a message deleted since, with its deletion.
   */
  admit(message: PersonRecord, at: number, toRun?: string): Promise<Stored<PersonMessage>>;
  /**
   * Commits a message of the person's that no device sent as a message, once per `clientMessageId`, and queues it nowhere: no turn answers it
   * and no run is mailed it (the import message, rule 453). A repeat returns what was stored.
   */
  record(message: PersonRecord, at: number): Promise<Stored<PersonMessage>>;
  /** Commits your Sylo's message once per `messageId`; a repeat, such as a retry after a restart, returns what was stored. */
  commit(message: SyloMessage, at: number): Promise<Stored<SyloMessage>>;
  /**
   * Where the person's message of this `clientMessageId` was committed, without opening it: for one deleted since, its seq and the deletion's `at`; undefined
   * when none is kept (one erased with its thread is not).
   */
  acked(clientMessageId: string): Promise<{ readonly seq: number; readonly at: number } | undefined>;
  /** The highest `seq`, a message's or an erasure's, or 0. A seq is never given twice, erased or not. */
  latestSeq(): Promise<number>;
  /** Which of these seqs are messages still kept (one erased with its thread is not). */
  exists(seqs: readonly number[]): Promise<ReadonlySet<number>>;
  /** The latest `limit` messages after `afterSeq`, oldest first. */
  latest(afterSeq: number, limit: number): Promise<readonly Committed[]>;
  /**
   * What `latest` would answer, without a word: each message's `MessageHead`, from what a store keeps in the clear, so a sealed store opens
   * none. A message still waiting to be sealed is left out, as `latest` leaves it out.
   */
  heads(afterSeq: number, limit: number): Promise<readonly MessageHead[]>;
  /**
   * The heads of the messages whose `at` is from `fromAt` up to, not including, `beforeAt`: the newest `limit` of them, oldest first. Like `heads`, from
   * what a store keeps in the clear, so a sealed store opens none; a message still waiting to be sealed is left out.
   */
  between(fromAt: number, beforeAt: number, limit: number): Promise<readonly MessageHead[]>;
  /** The messages kept at `seqs`, oldest first, as `latest` reads them; a seq of none, or of one still waiting to be sealed, is left out. */
  bySeqs(seqs: readonly number[]): Promise<readonly Committed[]>;
  /**
   * The message with this id, the person's `clientMessageId` or your Sylo's `messageId`, as `latest` reads it; undefined for an id no kept message
   * has, an erased one's included, and for one still waiting to be sealed.
   */
  byId(id: string): Promise<Committed | undefined>;
  /**
   * The messages of one thread (a side thread's id, or the main thread without one) around `seq`: up to `before` earlier ones, the message at
   * `seq`, and up to `after` later ones, oldest first. A message of another thread is never among them, and `held` is false when `seq` is not
   * one of this thread's, erased or never given included.
   */
  around(seq: number, thread: string | undefined, before: number, after: number): Promise<Around>;
  /**
   * The newest `count` kept messages of one thread (a side thread's id, or the main thread without one), oldest first (client protocol, rule 1074): a
   * read that needs no `seq`. `held` is true only when the thread holds at least one message (false for a thread never written in, erased or
   * unknown), `moreBefore` says whether it holds older ones than the earliest of `messages`, and `moreAfter` is always false. A message of another
   * thread is never among them.
   */
  newest(thread: string | undefined, count: number): Promise<Around>;
  /**
   * Up to `limit` messages of every thread, newest first, below `beforeSeq` or from the newest without it (client protocol, rule 511). One still
   * waiting to be sealed is looked at and not read; an erased one is never among them.
   */
  older(beforeSeq: number | undefined, limit: number): Promise<Older>;
  /**
   * Erases a side thread in one step: every message in it, wherever it waits (the queue, a run's mail), with the reactions on them, the
   * person's and your Sylo's, the thread's title, pin and archive, and each run started there that has ended, with its mail; a run still
   * going is left to its caller to stop first. The erasure takes the next seq. A thread that holds no message and was erased before gets that
   * erasure back, and nothing changes. In the same step the sources anchored in the thread turn deleted and every note loses the quote of a
   * ref to one (`tombstonedNote`): `sources` are the ids of those deleted sources and `notesChanged` is whether a note lost a quote, both only
   * when the erasure is new.
   */
  erase(thread: string, at: number): Promise<ThreadErased>;
  /** The erasures after `afterSeq`, oldest first. */
  erasures(afterSeq: number): Promise<readonly Erasure[]>;
  /**
   * Deletes one message in one step (client protocol, rules 643 to 648): the message wherever it waits (the queue, a run's mail), the reactions on it, the
   * person's and your Sylo's, and the pictures, files and voice clip it named. The deletion takes the
   * next seq, and keeps the person's message's `clientMessageId` for as long as it is kept, so a resend is a repeat. A message that is not kept, or is a
   * card's answer, gets undefined, unless it was deleted before: that deletion comes back, and nothing changes.
   * The sources and the facts that rest on the message are the caller's, before this.
   */
  deleteMessage(seq: number, at: number): Promise<MessageDeleted | undefined>;
  /** The deletions after `afterSeq`, oldest first. */
  deletions(afterSeq: number): Promise<readonly MessageDeletion[]>;
}

/** The person's messages admitted and not yet taken by a turn. */
export interface QueueStore {
  /** Oldest first. */
  pending(): Promise<readonly Committed<PersonMessage>[]>;
  /** Takes messages off the queue once a turn has them. Consuming one twice, or one never queued, does nothing. */
  consume(seqs: readonly number[]): Promise<void>;
  /** Puts messages a turn took back on the queue, for a turn that could not answer them: the next turn takes them with what comes then. */
  requeue?(seqs: readonly number[]): Promise<void>;
}

export const runKinds = ["making", "working"] as const;
export type RunKind = (typeof runKinds)[number];
/** Running or waiting until the run ends done, failed or stopped. */
export const runStatuses = ["running", "waiting", "done", "failed", "stopped"] as const;
export type RunStatus = (typeof runStatuses)[number];

/** One line of what a run is doing or has done, as the person's devices see it (client protocol, rule 280). Content: `label`, `site`, `detail` and `words`. */
export interface RunStep {
  /** Unique within its run, never reused. */
  readonly stepId: string;
  readonly state: "running" | "done" | "failed";
  readonly label: string;
  /** When its article was last written or cut; a setting of its importance leaves it. */
  readonly at: number;
  /**
   * What kind of step a helper's command made it, and the site a `read` opened (client protocol, rule 635); absent for a step it wrote itself.
   * `steer` and `told` are the words that reached the run (rule 790): the label is the person's own message, or what was passed on for them. `wrote` is a message the task wrote to your Sylo (rule 849): the label is its first line, `words` the whole.
   */
  readonly kind?: StepKind | "steer" | "told" | "wrote";
  readonly site?: string;
  /** The step's second line, one more plain line about it (client protocol, rule 849). Content. */
  readonly detail?: string;
  /**
   * For a `steer` or `told` step whose `label` cut the words, the whole of them, up to `MAX_STEP_WORDS` (client protocol, rules 790 and 849): the step is the
   * one place the words are kept, so a screen that tells the run's thread reads them here and builds nothing of its own. Content; none when the label is the whole.
   */
  readonly words?: string;
  /**
   * What the step was given and what came back, each on one line (client protocol, rule 849), for a step the run took: the command line the model wrote
   * or the box's account of a browser call, and the answer it got, cut. Sealed with the run like the label. Content; none on words that reached the run.
   */
  readonly call?: string;
  readonly result?: string;
  /**
   * Server only, never on the wire: the piece of mail a `steer` or `told` step copies, so it is written once; and for a `steer` the message of
   * the person's it copies and that message's thread, so deleting the message or erasing its thread forgets the words (rule 644).
   */
  readonly mail?: number;
  readonly seq?: number;
  readonly thread?: string;
}

/** What a `steer` step says once the message it copied has been deleted (client protocol, rule 790). */
export const FORGOTTEN_STEER = "Deleted message";

/** Which `steer` steps to forget: the ones that copy these messages, or any message of this thread. */
export interface SteerMatch {
  readonly seqs?: readonly number[];
  readonly thread?: string;
}

/**
 * The run with the `steer` and `told` steps `match` names reworded to `FORGOTTEN_STEER` and stripped of what linked them to the message, or undefined when
 * it has none. The step stays where it was, so a screen that holds it shows the same step with other words.
 */
export function withoutSteers(run: Run, match: SteerMatch): Run | undefined {
  const named = (step: RunStep): boolean =>
    (step.kind === "steer" || step.kind === "told") &&
    ((step.seq !== undefined && match.seqs?.includes(step.seq) === true) || (match.thread !== undefined && step.thread === match.thread));
  if (run.steps?.some(named) !== true) {
    return undefined;
  }
  return {
    ...run,
    steps: run.steps.map((step): RunStep => {
      if (!named(step)) {
        return step;
      }
      const { mail: _, seq: __, thread: ___, words: ____, ...rest } = step;
      return { ...rest, label: FORGOTTEN_STEER };
    }),
  };
}

/**
 * Work your Sylo does beside the conversation. Content: `title`, `emoji`, `label`, `brief`, `summary`, `debrief` and the steps' labels and sites. A run that hasn't ended may carry a
 * progress (0 to 100, never lowered), the brief it was started with, shortened for the person's screens, and its latest steps. An ended run
 * keeps its brief and its steps, which `run_detail` reads (rule 322), and no progress; the sync sends nothing of them for it (rule 281).
 */
export interface Run {
  readonly runId: string;
  readonly kind: RunKind;
  readonly status: RunStatus;
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly title: string;
  /** The one emoji your Sylo picked for it when it started the task (client protocol, rule 692). Content, sealed with the title. */
  readonly emoji?: string;
  readonly label?: string;
  /** The side thread of the turn that started it, where its messages go; absent for the main thread. */
  readonly thread?: string;
  /** The turn that started it, when a turn did (client protocol, rule 172): what it commits in the chat names that turn, so a client draws the task's words in the reply that began it. */
  readonly turn?: string;
  /**
   * The `messageId` of the message that opened the reply it was started in (client protocol, rule 172, capability `reply_opener`), fixed when it starts: the one
   * row a client joins its words to. Absent when the turn had written no words since the person's newest message, and for work no turn started.
   */
  readonly opener?: string;
  /**
   * The id of the document a lab page job owns (client protocol, rule 172, capability `run_page`), fixed when it starts: its `run_start` names it, so a client draws
   * the page's card on the task's chip while no message carries it, and the task is told it in its instructions. Absent for any other work.
   */
  readonly page?: string;
  /**
   * Where the work came from (client protocol, rule 1029): the conversation, a routine, an import, a call, a Remote session or a hub app, and whose
   * words started it. Content, sealed with the title. The work's own source, not how the words that asked for it were entered. Absent on a run kept
   * before sources: it reads as the conversation, by the person (`sourceOrLegacy`).
   */
  readonly source?: WorkSource;
  /**
   * The work that started it said it had nothing from outside, and nor had what started that (the commands spec, rule 280): fixed when it starts, and carried to
   * the task Try again starts. Absent where that is not known, which the one question that reads it takes for a start from outside. No other check reads it.
   */
  readonly cleanStart?: true;
  readonly progress?: number;
  readonly brief?: string;
  /** Oldest first, at most `MAX_RUN_HISTORY_STEPS`; the sync sends the latest `MAX_RUN_STEPS` and a `run_detail` a page of `MAX_RUN_DETAIL_STEPS` (client protocol, rules 281, 322 and 849). */
  readonly steps?: readonly RunStep[];
  /** One line of what a helper found (rule 634): the line its end was written from its closing words, else the first sentence of its result. Content. Kept with the ended run, for `run_detail`. */
  readonly summary?: string;
  /** A done task's own account under its line (rule 874): up to `MAX_DEBRIEF` code points of plain text, written at its end. Content, sealed like `summary`. Kept with the ended run, for `run_detail`. */
  readonly debrief?: string;
  /** The Sparks a helper used, its own cost alone, as each helper it starts reports its own (rule 634). Kept with the ended run. */
  readonly sparks?: number;
  /**
   * What the run took, made once at its end from the result that fills the account's `run.end` line (client protocol, rule 322, capability `task_record`): counts alone.
   * Absent for a run that made no model call, and until it ends. Kept with the ended run.
   */
  readonly record?: TaskRecord;
  /**
   * What a task kept for the person at its end with `sylo task finish` (client protocol, rule 634): things they could do next, things they should know, and
   * what stopped part of the work. Plain text lines, each list within the protocol's bounds (`keptTaskEnd`), any outcome. Content, sealed with the run; absent when it kept none.
   */
  readonly next?: readonly string[];
  readonly notes?: readonly string[];
  readonly blockers?: readonly string[];
  /** The helper this one works for (rule 633), and the helpers it started. Absent until a helper starts helpers. */
  readonly parentRunId?: string;
  readonly helpers?: readonly string[];
  /**
   * Work the host does itself, which no agent carries: an import, which shows as that run kind on the wire (rule 297), or a phone call's run,
   * which shows as a task's (client protocol, rule 698). Nothing launches such a run; the host moves it. Kept with the detail of a run that
   * hasn't ended, and gone once it ends.
   */
  readonly external?: "import" | "call";
  /**
   * A browser task (the commands spec, rule 82), which works in the person's browser box with its own limits and prompt: kept with the
   * detail of a run that hasn't ended, so a resumed run is one still, and gone once it ends.
   */
  readonly browser?: true;
  /** An ended run that was a browser task (client protocol, rule 637): what `browser_tasks` lists. Only an ended run's record keeps it. */
  readonly browsed?: true;
  /** The sites a browser task's page reached while it lived, by host, in order, at most `MAX_BROWSED_SITES`. Only an ended run's record keeps them. */
  readonly sites?: readonly string[];
  /** When a browser task that waited for the browser got it; absent for one that never queued. The sites it reached are dated from here, not from its start. */
  readonly browserAt?: number;
}

/** How many sites an ended browser task keeps (the wire's `browserTaskSchema` allows 8). */
export const MAX_BROWSED_SITES = 8;

export interface RunStore {
  /** Stores a run, replacing the one with its `runId`. */
  put(run: Run): Promise<void>;
  get(runId: string): Promise<Run | undefined>;
  /** The runs still running or waiting, oldest first. */
  unfinished(): Promise<readonly Run[]>;
  /**
   * The runs that ended from `from` to `to` (milliseconds, both inclusive), oldest first by when they ended: what a restart reads back of the tasks that ended a
   * moment ago, so the turn is still told they ended (`Runs.load`). A store without it forgets them with the restart.
   */
  endedBetween?(from: number, to: number): Promise<readonly { readonly runId: string; readonly endedAt: number }[]>;
}

/**
 * What reaches a background run from the conversation while it works or waits: one of the person's messages aimed at it or answering it, or
 * what your Sylo passes on from them. Content: `text`.
 */
export interface RunMail {
  /** From 1, across every run. */
  readonly id: number;
  readonly runId: string;
  readonly at: number;
  /**
   * `person`: their own message, whose `seq` it carries. `relay`: your Sylo passed it on from the conversation. `outcome`: an approval card's
   * outcome for the run that opened it, which the run reads as it is.
   */
  readonly from: "person" | "relay" | "outcome";
  readonly seq?: number;
  readonly text: string;
}

export interface RunMailStore {
  /** Posts what your Sylo passes on to a run, or with `from` an outcome. The person's own messages reach a run through `TranscriptStore.admit` or `claim`. */
  relay(runId: string, text: string, at: number, from?: "relay" | "outcome"): Promise<RunMail>;
  /** A run's mail it hasn't taken, oldest first. */
  pending(runId: string): Promise<readonly RunMail[]>;
  /** Takes mail away once its run has it. Consuming a piece twice, or one never posted, does nothing. */
  consume(ids: readonly number[]): Promise<void>;
  /**
   * Ends a run's mail, in one step: the person's messages it never took go back to the queue for the turns, and what was relayed to it goes.
   * Returns the `seq`s queued again, oldest first, and the relayed letters it dropped, read in the same step so none written meanwhile is lost
   * unheard (`Runs.#returnMail` says them in the thread).
   */
  release(runId: string): Promise<{ readonly queued: readonly number[]; readonly relayed: readonly RunMail[] }>;
  /**
   * Moves one of the person's messages off the queue for the turns and into `runId`'s mail, in one step, as `TranscriptStore.admit` posts one
   * with `toRun`: a message admitted while no run could be told apart (a sealed Sylo without keys) reaches the run it was for once they come.
   * The message itself is not written again. False, and nothing changes, when it isn't queued: a turn took it, it moved already, or it went.
   */
  claim(runId: string, seq: number): Promise<boolean>;
}

/** Who wrote the words a note holds now: your Sylo, the person, or an import the person brought in. */
export const noteAuthors = ["sylo", "you", "import"] as const;
export type NoteAuthor = (typeof noteAuthors)[number];

/**
 * The most notes a store holds at once, whatever its age: adding past it is refused, and nothing is dropped to make room. Every reader that
 * wants all the notes asks for this many, so it is also how far a read goes; a store is far from it before it is slow (`notesAllowed`).
 */
export const MAX_NOTES = 20_000;
/** The notes any store may hold on its first day: what an import of a person's whole history or a long first conversation needs. */
export const NOTES_BASE = 2000;
/** The notes a store may hold more of for each day since its first note: a person who keeps their Sylo's memory for years keeps adding, a loop that adds without end is stopped. */
export const NOTES_PER_DAY = 20;
/** How many notes a store whose first note was kept at `firstAt` may hold at `now` (both in milliseconds): `NOTES_BASE`, and `NOTES_PER_DAY` more for each whole day since, up to `MAX_NOTES`. */
export function notesAllowed(firstAt: number | undefined, now: number): number {
  if (firstAt === undefined || !Number.isFinite(firstAt) || !Number.isFinite(now) || now <= firstAt) {
    return NOTES_BASE;
  }
  return Math.min(MAX_NOTES, NOTES_BASE + NOTES_PER_DAY * Math.floor((now - firstAt) / 86_400_000));
}
/** The key a store keeps the time of its first note in, beside its records. */
export const NOTES_FIRST_KEY = "notes.first";
/**
 * The time a store's first note was kept, which `notesAllowed` counts its age from: what the store recorded when it kept that note, else (a store
 * from before it was recorded) the oldest note row still there, else `at`, the note about to be kept. `record` says the answer is not the stored one
 * and is to be stored, once, and then never lowered: a store does not become younger when its oldest notes are removed, or the limit would fall
 * below what the store holds and refuse every note until it caught up. Undefined when nothing is stored, no note is there and no `at` is given.
 */
export function firstKept(stored: unknown, oldest: () => unknown, at?: number): { readonly first: number; readonly record: boolean } | undefined {
  if (typeof stored === "number" && Number.isFinite(stored)) {
    return { first: stored, record: false };
  }
  // read only when nothing is recorded: it is a scan of the notes, and a recorded time makes it needless
  const first = [oldest(), at].find((each): each is number => typeof each === "number" && Number.isFinite(each));
  return first === undefined ? undefined : { first, record: true };
}
/** How long a note removed by its id can be put back, in milliseconds: ten minutes from its removal. */
export const NOTE_PUT_BACK_MS = 600_000;
/** The most a note's words hold, in Unicode code points, once trimmed; a note holds one at least. */
export const MAX_NOTE_TEXT = 2000;
/** The most a note's topic holds, in Unicode code points, once trimmed. */
export const MAX_NOTE_TOPIC = 48;
/** The most lines one call of `importLines` takes; an import of more comes in several calls under one batch. */
export const MAX_IMPORT_LINES = 50;
/** Who or what a note is about, and what kind of thing that is. Content: `name` and `kind`, both. */
export interface NoteSubject {
  /** One line, trimmed, of 1 to `MAX_SUBJECT_NAME` code points: as the first kept note to name the subject spelled it. */
  readonly name: string;
  readonly kind: NoteSubjectKind;
}

/** Which notes a read leaves out, before it counts: the faded ones, the sensitive ones, or both. None when absent. */
export interface NoteFilter {
  readonly leaveOutFaded?: boolean;
  readonly leaveOutSensitive?: boolean;
  /** With `leaveOutFaded`: a fact archived because a newer one replaced it (`Note.replacedBy`) is still kept, for it is history and not the person's archive. */
  readonly keepReplaced?: boolean;
  /** Told notes (`Note.told`) are kept: without it every read leaves them out, for they are what your Sylo said and never a fact about the person. */
  readonly withTold?: boolean;
}

/** Whether `filter` keeps `note`. A told note only when the filter asks for told notes, whatever else it asks: what your Sylo said is never a fact about the person. */
export function filterKeeps(filter: NoteFilter | undefined, note: Pick<Note, "faded" | "sensitive" | "replacedBy" | "told">): boolean {
  if (note.told !== undefined && filter?.withTold !== true) {
    return false;
  }
  const archived = note.faded === true && !(filter?.keepReplaced === true && note.replacedBy !== undefined);
  return !(filter?.leaveOutFaded === true && archived) && !(filter?.leaveOutSensitive === true && note.sensitive === true);
}

/** A subject the notes kept now name: its one spelling and kind, and how many of them name it. Content, as a subject is. */
export interface SubjectInUse extends NoteSubject {
  readonly notes: number;
}

/** An import's batch, which is kept in the clear beside its notes: an id the device made, never anything the person wrote. */
const NOTE_BATCH = /^[A-Za-z0-9_-]{1,64}$/;
/** An import's source, which a removed note's content-free remains keep: a fixed word such as `paste` or `file`. */
const NOTE_SOURCE = /^[a-z0-9_-]{1,32}$/;

/**
 * What a topic never holds: a line break of any kind (LF, CR, VT, FF, U+0085, U+2028, U+2029) or any other control character. A topic is one
 * line: it is shown as a label, and to the model in quotes, where a second line could pass for something else.
 */
const TOPIC_NOT_ONE_LINE = /[\p{Cc}\u2028\u2029]/u;

/** Something the person asked their Sylo to keep, or it kept for them. Content: `text` and `topic`. */
export interface Note {
  /**
   * The store's own number for it: from 1, never given twice, removed or not, and the same after a history is read back from the backend. A
   * caller names a note by this alone, and never needs to know which store it is in.
   */
  readonly id: number;
  /** When it was first kept. */
  readonly at: number;
  /** Who wrote the words it holds now. */
  readonly by: NoteAuthor;
  /**
   * Where the work that wrote the words it holds now came from (client protocol, rule 1032): the conversation, a task, a routine, a Remote session or a
   * hub app, and whose words started it. Sealed with the note. Not where the fact was learned (`sources`). Absent on a note kept before sources, and on one
   * the person wrote themselves on a device: those read as the conversation, by the person.
   */
  readonly source?: WorkSource;
  /** Trimmed, and 1 to `MAX_NOTE_TEXT` code points. */
  readonly text: string;
  /** When its words last changed; absent until they do. */
  readonly changed?: number;
  /** A short label the person or your Sylo gave it: one line, trimmed and at most `MAX_NOTE_TOPIC` code points; absent for none. */
  readonly topic?: string;
  /**
   * Who or what it is about: 1 to `MAX_NOTE_SUBJECTS` subjects, the main one first, none twice; absent for none, never empty. Each is
   * spelled, and of the kind, that every kept note naming that subject has it.
   */
  readonly about?: readonly NoteSubject[];
  /** An import's source, as a fixed word; only on a note an import brought in. */
  readonly from?: string;
  /** The import that brought it in, by the id the device gave it. */
  readonly batch?: string;
  /** The seq of the person's message the turn that kept it was answering. */
  readonly seq?: number;
  /**
   * Where it was learned: 1 to `MAX_SOURCE_REFS` refs, the first being where it was first learned and none to the same source twice. On every
   * note a store lists once the backfill has reached it; absent only on a note it has not. Content: each ref's `quote`.
   */
  readonly sources?: readonly SourceRef[];
  /**
   * Present (and true) for a note that is hidden until the person shows it, and that no reader outside their own turns and tasks sees. Set by
   * the person, by a caller, or by the floor (`sensitiveOf`) when it is added or its words change; only a change by the person unsets it.
   */
  readonly sensitive?: true;
  /**
   * True when the person took the mark off this note: then no pass of the server marks it again (not the floor on new words, not a model's
   * verdict on a repeat), whoever wrote the note. Only a mark by the person or by a command your Sylo was given (`change.sensitive` true) sets it
   * again, and the mark then takes this off. Kept sealed, told to no client.
   */
  readonly unmarked?: true;
  /**
   * True when the person, or a command your Sylo was given (`sylo note add --sensitive`), set the mark: it is theirs, and no pass of the server lets it go
   * (the one-time re-judge, `rejudge.ts`, looks only at a mark with this absent). Set by a mark on a new note that no model judged, or by a change with
   * `sensitive` true that no model judged; a model's verdict (`judged`) and the floor never set it. Taking the mark off ends it. Kept sealed, told to no
   * client. Absent on a note marked before it was recorded.
   */
  readonly chosen?: true;
  /**
   * True when words from outside the person (a page, a mail, a download, what a program printed) were in view of the work that wrote or last
   * changed the words, or the note came in with an import: then it may hold, however it is worded now, what someone else wrote, and reading it is a
   * read of outside content (`itemOutside`, the commands spec, rule 37). Sealed with the note in the step that writes it, so the mark and the words
   * are one record. Never lifted. Absent on a note written before it was recorded: those are read from where they were learned (`Note.sources`).
   */
  readonly outside?: true;
  /** A typed fact's key from the template vocabulary, in snake case and at most `MAX_SOURCE_KEY` characters; only when the note states one. */
  readonly key?: string;
  /** The value in the key's format: one line, trimmed, at most `MAX_SOURCE_VALUE` code points. Content. */
  readonly value?: string;
  /** How much it matters, 0 to 1 in hundredths: set by whoever wrote it, and by the person's own word (`importanceBy`). Absent counts as 0.5. */
  readonly importance?: number;
  /** `you` when the person set `importance` themselves: no other author changes it after. */
  readonly importanceBy?: "you";
  /** How sure the note is of what it states, 0 to 1 in hundredths. */
  readonly confidence?: number;
  /** How many times it was said, from 1; absent for once. */
  readonly seen?: number;
  /** When it was last said again; absent until then. */
  readonly lastSeen?: number;
  /** Present (and true) for a fact archived out of the readers' sight: only a change sets or unsets it. */
  readonly faded?: true;
  /**
   * The id of the note that replaced this fact: set with `faded` and `until` when a newer statement of the person's own contradicted it, so the fact is
   * history and not an archive the person made. A replaced fact stays in recall and search, ranked lower, and its line says it is no longer current.
   */
  readonly replacedBy?: number;
  /**
   * Why `replacedBy` took this fact's place (`noteMergeKinds`): `same` when the two say the very same thing (the replacing fact is the one that says more),
   * `newer` when the replacing fact says this one is no longer so, `changed` when a fact of another import changed or ended it (kept exactly as it was). Only with `replacedBy`. Absent on an archive written before it was kept, and on one
   * whose replacing fact was removed. Kept sealed, told to no client: it decides what removing the replacing fact does (`goneReplacement`).
   */
  readonly merged?: NoteMergeKind;
  /**
   * True on a fact a merge wrote from several others (`combinedOf`): its words say what each of them said, so it rests on every one of their sources
   * and an erasure of any of them removes it whole, never trims it (`planForget`). A change of its words by the person takes it off (`changedNote`): the
   * words are theirs then. Kept sealed, told to no client.
   */
  readonly combined?: true;
  /** The local day the fact was said, `YYYY-MM-DD`: kept sealed, told to no client yet. Absent on a fact no pass dated. */
  readonly day?: string;
  /** What kind of claim it is (`CLAIM_TYPES`): kept sealed, told to no client yet. Absent on a fact no pass typed. */
  readonly claim?: ClaimType;
  /**
   * Lab: what kind of taste a preference is and the domain it is about (`NoteTrait`), set by a writer that read the person's words. Kept sealed, told
   * to no client. Absent on a note no lab writer typed, and on every note kept before it, which read as they did.
   */
  readonly trait?: NoteTrait;
  /**
   * How long the fact is worth keeping in view (`HORIZONS`): `short` for what is true of a few days or weeks (a trip, a wait), `long` once the
   * person or a repeat confirmed it. Absent counts as long. Kept sealed, told to no client yet.
   */
  readonly horizon?: Horizon;
  /** The local day a short fact stops being true, `YYYY-MM-DD`: after it (and a week's grace) the server fades it. Kept sealed, told to no client yet. */
  readonly until?: string;
  /**
   * True when the words are the person's: said by them in a message the sweep read, kept from that message, or kept by their own turn with nothing
   * outside in view and saying only what the message it answers said (`holdsOnlyWhatSaid`). A change of the words by anyone but the person, or by a
   * pass that did not read them in a message, takes it off. Only what is said stands in Lately. Kept sealed, told to no client.
   */
  readonly said?: true;
  /**
   * What your Sylo, or the assistant the person used before, told them, when that is what the note holds (`TOLD_KINDS`): something it suggested, a link,
   * a number, a list or a plan. Never a fact about the person: every read leaves it out unless it asks (`NoteFilter.withTold`). Kept sealed, told to no client yet.
   */
  readonly told?: ToldKind;
  /** 1 when first kept, and one more with each change, removal and put-back: what `edit` is asked to match. */
  readonly version: number;
}

/** Where a new note comes from. Absent members: your Sylo wrote it, with no topic, about no subject, from no import and no message. */
export interface NoteOrigin {
  /** Lab: the fact `keepFact` kept, which the notes desk requires of a model's or code's add; the desk never stores it. */
  readonly kept?: Kept;
  /**
   * Lab: the words as kept when they hold the person's name as a token (`{user}`), of which the `text` given is the reading with the name held now. A store that keeps the token reads
   * every note with the name held at the time (`@sylo/mepedia/names`), so a rename changes the note at once; a store that keeps none ignores it and keeps `text`.
   */
  readonly stored?: string;
  readonly by?: NoteAuthor;
  /** Where the work that writes it came from (`Note.source`): said by the work's desk, never by a command. */
  readonly source?: WorkSource;
  /** Empty is none. */
  readonly topic?: string;
  /** Empty is none. A subject a kept note already names is kept as that note has it, whatever spelling or kind is given here. */
  readonly about?: readonly NoteSubject[];
  readonly from?: string;
  readonly batch?: string;
  readonly seq?: number;
  /**
   * Where it was learned, as the caller knows it: a store makes (or finds) the source and cites it. Absent, the store works it out from
   * `by`, `batch` and `seq`: an import's batch, a message at `seq`, a fact the person wrote, else a conversation.
   */
  readonly sourceOrigin?: SourceOrigin;
  /** The exact words of the person's message it rests on (`MAX_QUOTE` code points, one line): its ref to the source carries it. */
  readonly quote?: string;
  /** Where it was learned, 1 to `MAX_SOURCE_REFS`. Absent for a caller that has no source to name yet. */
  readonly sources?: readonly SourceRef[];
  /** True marks it. A note the floor says is sensitive is marked whatever this says. */
  readonly sensitive?: boolean;
  /** True when a model has already judged this fact's sensitivity (an import's or a sweep's): then only the backstop of secrets can mark it besides `sensitive`. */
  readonly judged?: true;
  readonly key?: string;
  readonly value?: string;
  /** 0 to 1 in hundredths. An origin never sets `importanceBy`: only a change by the person does. */
  readonly importance?: number;
  readonly confidence?: number;
  /** From 1. */
  readonly seen?: number;
  readonly lastSeen?: number;
  /** The local day it was said, `YYYY-MM-DD`. */
  readonly day?: string;
  readonly claim?: ClaimType;
  /** Lab: the kind and domain of a preference (`Note.trait`). */
  readonly trait?: NoteTrait;
  /** `short` for a fact of a few days or weeks; a note with an `until` and no horizon is short. */
  readonly horizon?: Horizon;
  /** The local day a short fact stops being true, `YYYY-MM-DD`. */
  readonly until?: string;
  /** True when the words are the person's, kept by the sweep or their own turn from a message of theirs (`Note.said`). */
  readonly said?: true;
  /** What your Sylo told the person, when that is what the note holds (`Note.told`). */
  readonly told?: ToldKind;
  /**
   * Whether outside words were in view of the work that writes it (`Note.outside`): required, so every direct writer says. A host's own desk adds what
   * its work had in view to it, and an import's note is outside whatever this says.
   */
  readonly outside: boolean;
}

/**
 * What to change of a note: each member named replaces the one kept, an empty `topic` takes the topic away, and an empty `about` every
 * subject. `about` replaces the subjects whole; one that another kept note names is kept as that note has it. `sources` are added to the
 * refs it has (`mergeRefs`), never replacing them. An empty `key` or `value` takes it away. `sensitive` true marks the note and false
 * unmarks it, which only a change `by` `you` (the person, on a device) may do: any other author's is refused.
 */
export interface NoteChange {
  /** With new words: where the work that writes them came from (`Note.source`). Words that stay keep the source they had. */
  readonly source?: WorkSource;
  readonly text?: string;
  /** Lab, with `text`: the new words as kept when they hold the person's name as a token (`NoteOrigin.stored`): code's own correction of a note kept so. A store that keeps no token ignores it. */
  readonly stored?: string;
  readonly topic?: string;
  readonly about?: readonly NoteSubject[];
  readonly sources?: readonly SourceRef[];
  readonly sensitive?: boolean;
  readonly key?: string;
  readonly value?: string;
  /**
   * A new importance, 0 to 1 in hundredths. By the person (`by` `you`) it also pins the importance (`importanceBy`); by any other author it is
   * ignored on a note the person pinned, and sets the importance alone on any other.
   */
  readonly importance?: number;
  /** How sure the fact is now, 0 to 1 in hundredths: a change by any author but the person only raises it (a plain saying of what was a guess); the person's own new words make it 1. */
  readonly confidence?: number;
  /** True archives the fact, false brings it back (which also takes `replacedBy` away). */
  readonly faded?: boolean;
  /** The note that replaces this fact: archives it as history (`Note.replacedBy`), with `faded`. */
  readonly replacedBy?: number;
  /** With `replacedBy`: why it took the fact's place (`Note.merged`). A `replacedBy` without it leaves the fact with no reason. */
  readonly merged?: NoteMergeKind;
  /** The day and the kind of claim of the words this change gives, from a pass that read them again. */
  readonly day?: string;
  readonly claim?: ClaimType;
  /** Lab: the kind and domain of a preference (`Note.trait`); a change that names none leaves the note's as it is. */
  readonly trait?: NoteTrait;
  /** A new horizon, and the day a short fact stops being true. A change by the person, or a repeat of a fact with no `until`, makes a short fact long. */
  readonly horizon?: Horizon;
  readonly until?: string;
  /** True when the words this change gives are the person's, from a message the sweep read (`Note.said`); any other change of the words takes it off. */
  readonly said?: true;
  /** True says the fact was said again (`reinforce`): seen one more, last seen `at`, importance a step up unless pinned. Nothing else of the words changes. */
  readonly reinforce?: true;
  /**
   * True when a model gave a verdict on the words this change gives (a sweep's correction): then, besides `sensitive`, only the backstop of secrets marks the
   * note for them, as `NoteOrigin.judged` does for a new note. Never from a device or a command: nothing on the wire sets it. The backstop reads the
   * words and the typed value, not the note's topic or key (a topic a person filed it under is the model's call too).
   */
  readonly judged?: true;
  /**
   * True takes off the mark of a note nobody chose (`Note.chosen`), when the model judged it not sensitive: only the one-time re-judge sets it. It leaves
   * no memory of an unmark, so a later verdict of a model, or the floor on new words, may mark the note again; on a note whose mark was chosen, or that is
   * not marked, it changes nothing.
   */
  readonly released?: true;
  /**
   * True when outside words were in view of the work that gives the new words (`Note.outside`): it marks the note only when `text` changes, since
   * a topic, a subject, a fading or a source added leave the words as they were. A change never lifts the mark.
   */
  readonly outside?: boolean;
}

/** What a put-back gives a removed note, since none of it was kept: its words, and its topic and subjects when it had them. */
export interface NoteWords {
  readonly text: string;
  readonly topic?: string;
  /** As `NoteOrigin`'s: a subject a kept note names by now is kept as that note has it. */
  readonly about?: readonly NoteSubject[];
  /** What a removal does not keep, handed back by the device that held the note: its refs, with their quotes, its mark, and its key and value. */
  readonly sources?: readonly SourceRef[];
  readonly sensitive?: boolean;
  readonly key?: string;
  readonly value?: string;
  readonly importance?: number;
  readonly importanceBy?: "you";
  readonly confidence?: number;
  readonly seen?: number;
  readonly lastSeen?: number;
  readonly faded?: boolean;
}

/**
 * What became of an edit. `done`: the note as it is now, with `was`, the note before, unless nothing differed and nothing changed. `changed`:
 * its version wasn't the one expected, so nothing changed, and `note` is the note as it is. `gone`: it was removed, or never was.
 */
export type NoteEdit =
  | { readonly outcome: "done"; readonly note: Note; readonly was?: Note }
  | { readonly outcome: "changed"; readonly note: Note }
  | { readonly outcome: "gone" };

/** Which notes to remove: those with these ids; every note of one import; or every note up to and including the id `through`. */
export type NoteTarget = { readonly ids: readonly number[] } | { readonly batch: string } | { readonly through: number };

/**
 * Why one fact took another's place in a merge of the facts about one subject: the same thing said again (`same`), a change over time (`newer`), the
 * fact is one of the parents a combined fact was written from (`into`: the combined fact says every detail of each of its parents), or a fact of another
 * import changed or ended it (`changed`: archived exactly as it was, with no `until`, and brought back current when the fact that changed it goes).
 */
export const noteMergeKinds = ["same", "newer", "into", "changed"] as const;
export type NoteMergeKind = (typeof noteMergeKinds)[number];

/** A note named with the version of the copy someone saw of it. */
export interface SeenNote {
  readonly id: number;
  readonly version: number;
}

/**
 * What became of a removal of notes as they were seen. `done`: each one kept was at the version named and is removed, in order of id.
 * `changed`: one or more were kept at another version, so none was removed, and `notes` are those, as they are.
 */
export type NoteRemoval =
  | {
      readonly outcome: "done";
      readonly removed: readonly RemovedNote[];
      /**
       * Set by the edge where a removal on the person's word also kept the turns the notes were said in (`RemovedNotes`): from then on those messages, and the
       * replies to them, come up in no search of the chats, no read of the Journal and no sweep. Absent where nothing of that was kept: a store's own answer.
       */
      readonly unsaid?: true;
    }
  | { readonly outcome: "changed"; readonly notes: readonly Note[] };

/** A note that was removed: its id, the version its removal took, and for one removed by id the note as it was. */
export interface RemovedNote {
  readonly id: number;
  readonly version: number;
  /** Only for a removal by id: handed to the caller once, and kept nowhere. */
  readonly was?: Note;
}

/** What became of a put-back. `gone`: its ten minutes passed, it was removed with an import or with everything, or it never was. */
export type NoteRestore = { readonly outcome: "done"; readonly note: Note } | { readonly outcome: "gone" } | { readonly outcome: "full" };

/** What an import's lines became: the notes kept, in the lines' order, and how many lines were skipped as already there. */
export type NoteImport = { readonly outcome: "done"; readonly notes: readonly Note[]; readonly same: number } | { readonly outcome: "full" };

/** Why a store takes nothing of what it was handed: a fixed word for each limit of the contract. */
export const noteRefusals = [
  "text_empty",
  "unkept",
  "unvoiced",
  "text_too_long",
  "topic_too_long",
  "topic_not_one_line",
  "bad_author",
  "bad_source",
  "bad_batch",
  "bad_seq",
  "no_lines",
  "too_many_lines",
  "about_malformed",
  "about_too_many",
  "about_kind",
  "about_name_empty",
  "about_name_too_long",
  "about_name_not_one_line",
  "about_name_not_text",
  "about_you",
  "about_twice",
  ...sourceRefusals,
  "sensitive_malformed",
  "importance_malformed",
  "confidence_malformed",
  "seen_malformed",
  "last_seen_malformed",
  "day_malformed",
  "claim_malformed",
  "trait_malformed",
  "horizon_malformed",
  "until_malformed",
  "told_malformed",
  "faded_malformed",
  "replaced_by_malformed",
  "merged_malformed",
  "merge_malformed",
  "merge_not_allowed",
  "key_malformed",
  "value_too_long",
  "value_not_one_line",
  "value_not_text",
  "sensitive_not_yours",
  "not_its_fact",
  "not_yours",
] as const;
export type NoteRefusal = (typeof noteRefusals)[number];

/**
 * What a store was handed is outside what a note holds: its words empty or too long, its topic too long, where it came from not a fixed word
 * or an id, lines too many for one call, or subjects that aren't 1 to 3 names of a kind each. Nothing was kept or changed. Its words are
 * the code alone: nothing of the note is in them, and nothing of a subject's name or kind.
 */
export class NoteRefused extends Error {
  readonly code: NoteRefusal;

  constructor(code: NoteRefusal) {
    super(`a note was refused: ${code}`);
    this.name = "NoteRefused";
    this.code = code;
  }
}

/** The store holds as many notes as `notesAllowed` says now and keeps no more. Its words are fixed: nothing of a note is in them. */
export class NotesFull extends Error {
  constructor() {
    super("the store holds as many notes as it keeps");
    this.name = "NotesFull";
  }
}

/**
 * What one night's merge of the facts about one subject asks of the store: ids and the reasons, never a word. `shown` is every fact the merge was shown,
 * at the version it was shown. Each list of `same` is `[keep, a, b, ...]`: the others say what the first says, and are archived behind it. Each list of
 * `newer` is `[new, old1, old2, ...]`: the first says the others are no longer so, and they are archived behind it as history. An id is in one list at
 * most, once, and every id is one of `shown`.
 */
export interface FactMerge {
  readonly shown: readonly SeenNote[];
  readonly same: readonly (readonly number[])[];
  readonly newer: readonly (readonly number[])[];
  /**
   * Each `into` writes one new fact, `text`, that says every detail of its `from` facts (2 or more, shown, archivable), and archives each of them behind it
   * (`merged: "into"`). The text was checked by a second model; the store holds the structural lines (`checkedMerge`, `combinedOf`).
   */
  readonly into?: readonly { readonly from: readonly number[]; readonly text: string }[];
}

/**
 * What became of a merge. `done`: every fact the merge was shown was kept at the version it was shown, and `archived` facts are archived behind the ones
 * that took their place (`archived` counts every fact archived, a parent of a combined fact among them), and `combined` facts were written, one for each `into`.
 * `changed`: one of them was removed, or at another version, or archived since, and nothing was written.
 */
export type NoteMerge = { readonly outcome: "done"; readonly archived: number; readonly combined: number } | { readonly outcome: "changed" };

/** The most facts one merge is shown: a group is cut well below it, so only a broken caller reaches it. */
export const MAX_MERGE_SHOWN = 500;

/** One fact a merge archives, the fact behind which it is archived and why. */
export interface MergeArchive {
  readonly id: number;
  readonly by: number;
  readonly how: NoteMergeKind;
}

/** What `checkedMerge` reads of a plan: the facts a `same` or `newer` archives, and each `into` (the facts it folds, in the order the plan gave them, and its words). */
export interface CheckedMerge {
  readonly archives: MergeArchive[];
  readonly combines: readonly { readonly from: readonly number[]; readonly text: string }[];
}

/**
 * What `plan` asks, after it is read for what it must be: 1 to `MAX_MERGE_SHOWN` shown facts, each at one version once; each list of 2 or more ids; every id
 * shown; no id in two lists or twice in one, an `into`'s `from` among them (so no fact is archived behind a fact that is itself archived, nor folded into two).
 * `archives` are the facts a `same` or `newer` archives, in order of id. Throws `NoteRefused` (`merge_malformed`) for any other. It reads no note: the stores read the shown ones next.
 */
export function checkedMerge(plan: FactMerge): CheckedMerge {
  const shown = checkedShown(plan.shown);
  const used = new Set<number>();
  const archives: MergeArchive[] = [];
  let listed = 0;
  for (const [how, lists] of [
    ["same", plan.same],
    ["newer", plan.newer],
  ] as const) {
    for (const list of lists) {
      const [keeper = 0, ...others] = list;
      if (others.length === 0 || !list.every((id) => shown.has(id) && !used.has(id))) {
        throw new NoteRefused("merge_malformed");
      }
      for (const id of list) {
        used.add(id);
      }
      listed += list.length;
      archives.push(...others.map((id) => ({ id, by: keeper, how })));
    }
  }
  const combines = (plan.into ?? []).map(({ from, text }) => {
    if (from.length < 2 || !from.every((id) => shown.has(id) && !used.has(id))) {
      throw new NoteRefused("merge_malformed");
    }
    for (const id of from) {
      used.add(id);
    }
    listed += from.length;
    return { from: [...from], text };
  });
  if (used.size !== listed) {
    throw new NoteRefused("merge_malformed");
  }
  return { archives: archives.sort((one, other) => one.id - other.id), combines };
}

/** The ids of the facts a merge was shown: 1 to `MAX_MERGE_SHOWN`, each once, at a version from 1. Throws `NoteRefused` (`merge_malformed`). */
function checkedShown(seen: readonly SeenNote[]): Set<number> {
  const shown = new Set(seen.map((each) => each.id));
  const sound = (each: SeenNote) => Number.isSafeInteger(each.id) && each.id >= 1 && Number.isSafeInteger(each.version) && each.version >= 1;
  if (shown.size !== seen.length || shown.size === 0 || shown.size > MAX_MERGE_SHOWN || !seen.every(sound)) {
    throw new NoteRefused("merge_malformed");
  }
  return shown;
}

/**
 * Whether `replacing` may take `was`'s place: what the person said is never archived behind what they did not (a model's inference does not retire a
 * stated fact), and a `newer` replacing fact is newer: a later day, or the same day (or no day) and kept later. The store holds the line whoever builds a plan.
 */
function mayTakePlace(was: Note, replacing: Note, how: NoteMergeKind): boolean {
  if (was.said === true && replacing.said !== true && replacing.by !== "you") {
    return false;
  }
  if (how !== "newer") {
    return true;
  }
  const byDay = was.day !== undefined && replacing.day !== undefined ? replacing.day.localeCompare(was.day) : 0;
  return byDay === 0 ? replacing.at > was.at : byDay > 0;
}

/**
 * Why `replacing` takes `was`'s place, given the reason the plan or the writer asked for (`how`): a `newer` replacing fact that an import wrote, and whose writer
 * (its first citation) is not the writer of the fact it ends, is `changed`, so forgetting that import brings the fact back exactly as it was. Any other reason
 * stands. The one function for the merge and for the import writers (`replacement`).
 */
export function archiveKindOf(was: Pick<Note, "sources">, replacing: Pick<Note, "by" | "sources">, how: NoteMergeKind): NoteMergeKind {
  if (how !== "newer" || replacing.by !== "import") {
    return how;
  }
  const writer = replacing.sources?.[0]?.source;
  return writer !== undefined && was.sources?.[0]?.source === writer ? how : "changed";
}

/** A fact a merge archives, as it is after: archived behind the fact that took its place (`how` says why), and for `newer` ended on the day that one was said. */
function archivedBehind(archive: MergeArchive, notes: ReadonlyMap<number, Note>, at: number): Note {
  const [was, replacing] = [notes.get(archive.id), notes.get(archive.by)];
  if (was === undefined || replacing === undefined) {
    throw new NoteRefused("merge_malformed");
  }
  if (!foldable(was) || replacing.faded === true || replacing.sensitive === true || !mayTakePlace(was, replacing, archive.how)) {
    throw new NoteRefused("merge_not_allowed");
  }
  const merged = archiveKindOf(was, replacing, archive.how);
  const until = merged === "newer" && replacing.day !== undefined ? { until: replacing.day } : {};
  const next = changedNote(was, { faded: true, replacedBy: archive.by, merged, ...until }, at, "sylo");
  if (next === undefined) {
    throw new NoteRefused("merge_malformed");
  }
  return next;
}

/**
 * The facts that took the place of `same` copies, as they are after: seen once more for each copy (a copy not counted before is one said), last seen the
 * latest the copies were (when each was last said again, else when its words last changed, else when it was kept). Numbers only.
 */
function absorbed(archives: readonly MergeArchive[], notes: ReadonlyMap<number, Note>): Note[] {
  const gains = new Map<number, { seen: number; lastSeen: number }>();
  for (const { id, by, how } of archives) {
    const [was, replacing] = [notes.get(id), notes.get(by)];
    if (how === "same" && was !== undefined && replacing !== undefined) {
      const held = gains.get(by) ?? { seen: replacing.seen ?? 1, lastSeen: replacing.lastSeen ?? 0 };
      gains.set(by, { seen: held.seen + (was.seen ?? 1), lastSeen: Math.max(held.lastSeen, was.lastSeen ?? was.changed ?? was.at) });
    }
  }
  return [...gains].map(([id, { seen, lastSeen }]) => {
    const replacing = notes.get(id) as Note;
    return { ...replacing, seen, lastSeen, version: replacing.version + 1 };
  });
}

/**
 * A copy archived `same` behind a fact that a `same` archives now, as it is after: behind that fact's keeper, and nothing else changed (its reason, its own
 * `until` and its words stay). A copy behind a fact archived `newer` stays where it is: the chain copy, `same`, fact, `newer`, replacing fact is what a
 * merge means, and the copy comes back current if the fact it was folded behind is erased.
 */
function movedBehind(copy: Note, keeper: number): Note {
  return { ...copy, replacedBy: keeper, version: copy.version + 1 };
}

/**
 * The notes a merge writes, as they are after it, at `at`: each archived fact (`faded`, `replacedBy`, `merged`, and for `newer` `until` the day of the fact that
 * replaced it), the fact that took its place when it is a `same` (its `seen` gains each archived one's, its `lastSeen` is the latest of the two's), and each fact
 * already archived `same` behind a fact a `same` archives now (`dependents`, found by the store), moved to that fact's keeper with its own reason and `until`: a `same`
 * chain is one deep. A copy behind a fact archived `newer` stays behind it. Nothing else of any note changes: no word, subject, source or mark, and each is one version on. `notes` holds the shown facts the
 * store found, all at the version shown. Throws `NoteRefused` (`merge_not_allowed`) for an archived fact that is archived already, the person's own
 * words, pinned or sensitive, for a replacing fact that is archived or sensitive, for a said fact behind one not said, or a `newer` that is not newer: a pass that reads facts never builds such a plan.
 */
export function mergedNotes(archives: readonly MergeArchive[], notes: ReadonlyMap<number, Note>, dependents: readonly Note[], at: number): Note[] {
  const written = new Map<number, Note>();
  for (const archive of archives) {
    written.set(archive.id, archivedBehind(archive, notes, at));
  }
  for (const keeper of absorbed(archives, notes)) {
    written.set(keeper.id, keeper);
  }
  const places = new Map(archives.map((archive) => [archive.id, archive]));
  for (const copy of dependents) {
    const target = copy.merged === "same" && copy.faded === true && copy.replacedBy !== undefined ? places.get(copy.replacedBy) : undefined;
    if (target?.how === "same" && !written.has(copy.id)) {
      written.set(copy.id, movedBehind(copy, target.by));
    }
  }
  return [...written.values()].sort((one, other) => one.id - other.id);
}

/** Whether a fact may be folded into a combined fact: live, not the person's words, not pinned, not sensitive. `mergedInto` and `combinedOf` hold this line. */
function foldable(note: Note): boolean {
  return note.faded !== true && note.by !== "you" && note.importanceBy !== "you" && note.sensitive !== true;
}

/**
 * The fact a merge writes from `parents` (2 or more, in the order the plan gave them) whose words are `text`, as the origin a store keeps it by, with its words
 * checked (`checkedText`). Everything but the words is the parents': subjects the union (the first parent's first, at most `MAX_NOTE_SUBJECTS`, none twice), the first
 * parent's topic, the latest day, said again as many times as all of them (an absent count is once), last said the latest, the highest importance, the claim all
 * agree on, the day the last of them lasts until when every one has one, and the sources exactly the union of theirs (`unionRefs`). `by` is `sylo` and `judged`: a
 * model wrote the words, so only the backstop of secrets marks them. It is `said` only when every parent is, and `outside` when they are (a said or a not-outside parent is never
 * archived behind a fact that is not as sure or as plain as it). Throws `NoteRefused`: `merge_not_allowed` for fewer than two distinct parents, a parent that may not
 * be folded (archived, the person's words, pinned, sensitive), parents that differ in `said` or in `outside`, sources that are none or past `MAX_SOURCE_REFS`, or words the
 * backstop marks sensitive; `text_empty` and `text_too_long` for words a note may not have. A parent's key and value are not carried: the typed value is the parent's.
 */
export function combinedOf(parents: readonly Note[], text: string): { readonly text: string; readonly origin: NoteOrigin } {
  const words = checkedText(text);
  const [first] = parents;
  const marks = foldedMarks(parents);
  const sources = unionRefs(parents.map((parent) => parent.sources));
  if (first === undefined || marks === undefined || sources === undefined || sensitiveOf(words, first.topic, undefined, undefined, true) === true) {
    throw new NoteRefused("merge_not_allowed");
  }
  const weights = parents.flatMap((parent) => (parent.importance === undefined ? [] : [parent.importance]));
  const claim = first.claim !== undefined && parents.every((parent) => parent.claim === first.claim) ? first.claim : undefined;
  const [day, until] = [
    latestDay(parents.map((parent) => parent.day)),
    parents.every((parent) => parent.until !== undefined) ? latestDay(parents.map((parent) => parent.until)) : undefined,
  ];
  const about = combinedAbout(parents);
  return {
    text: words,
    origin: {
      by: "sylo",
      judged: true,
      outside: marks.outside,
      sources,
      ...(first.topic === undefined ? {} : { topic: first.topic }),
      ...(about.length === 0 ? {} : { about }),
      seen: parents.reduce((sum, parent) => sum + (parent.seen ?? 1), 0),
      lastSeen: Math.max(...parents.map((parent) => parent.lastSeen ?? parent.changed ?? parent.at)),
      ...(weights.length === 0 ? {} : { importance: Math.max(...weights) }),
      ...(day === undefined ? {} : { day }),
      ...(until === undefined ? {} : { until }),
      ...(claim === undefined ? {} : { claim }),
      ...(marks.said ? { said: true as const } : {}),
    },
  };
}

/** What `parents` agree on, or undefined when they may not be folded together: 2 or more distinct ones, each foldable, all said or none, all outside or none. */
function foldedMarks(parents: readonly Note[]): { readonly said: boolean; readonly outside: boolean } | undefined {
  const [said, outside] = [parents.every((parent) => parent.said === true), parents.every((parent) => parent.outside === true)];
  const agree = parents.every((parent) => (parent.said === true) === said && (parent.outside === true) === outside);
  return new Set(parents.map((parent) => parent.id)).size >= 2 && parents.every(foldable) && agree ? { said, outside } : undefined;
}

/** The subjects the parents name together, the first parent's first, none twice, at most `MAX_NOTE_SUBJECTS`. */
function combinedAbout(parents: readonly Note[]): NoteSubject[] {
  const about = new Map<string, NoteSubject>();
  for (const subject of parents.flatMap((parent) => parent.about ?? [])) {
    if (about.size < MAX_NOTE_SUBJECTS && !about.has(subjectKey(subject.name))) {
      about.set(subjectKey(subject.name), subject);
    }
  }
  return [...about.values()];
}

/** The latest of the days given (`YYYY-MM-DD`, so in order as text); undefined when there are none. */
function latestDay(days: readonly (string | undefined)[]): string | undefined {
  return days.reduce<string | undefined>(
    (latest, day) => (day !== undefined && (latest === undefined || day.localeCompare(latest) > 0) ? day : latest),
    undefined,
  );
}

/**
 * The parents of a combined fact, as they are after it is written (`combined`, kept under its own id): each archived behind it as `into`, by `sylo`, one version on,
 * and nothing else of them changed. Throws `NoteRefused` (`merge_not_allowed`) for a parent that may not be folded, or a said one behind a fact not said.
 */
export function mergedInto(parents: readonly Note[], combined: Note, at: number): Note[] {
  const notes = new Map([...parents, combined].map((note) => [note.id, note]));
  return parents.map((parent) => archivedBehind({ id: parent.id, by: combined.id, how: "into" }, notes, at));
}

/**
 * What a fact archived behind another becomes when the fact that took its place is removed (its `replacedBy` names a note no longer kept), as the removal's
 * own step writes it: one version on, and nothing of its words, subjects, sources or marks changed. A fact archived `same` is a copy that still rests on its
 * own sources: it comes back current (`again`: the next merge looks at it once more), and so does a parent of a combined fact (`into`) that was not removed with it,
 * and so does a fact another import changed (`changed`: it was archived exactly as it was, so it is the same fact again), unless the fact that went was itself
 * changed by a kept fact (`behind`, from `keptBehind`): then it moves behind that one, still history. Any other, `newer` or an archive written before the reason was kept,
 * stays history: it loses only the name of the fact that is gone, and never comes back as current, for the person's later statement, even erased, is no
 * evidence the earlier one is true again. A fact that is not archived behind another is answered as it is, and `undefined` says nothing changes.
 */
export function goneReplacement(note: Note, behind?: number): { readonly note: Note; readonly again: boolean } | undefined {
  if (note.faded !== true || note.replacedBy === undefined) {
    return undefined;
  }
  if (note.merged === "changed" && behind !== undefined) {
    // The fact that changed it was itself changed by a kept fact: this one stays archived, now behind that one, and is not current beside it.
    return { note: { ...note, replacedBy: behind, version: note.version + 1 }, again: false };
  }
  if (note.merged === "same" || note.merged === "into" || note.merged === "changed") {
    return { note: { ...dropped(note, ["faded", "replacedBy", "merged"]), version: note.version + 1 }, again: true };
  }
  return { note: { ...dropped(note, ["replacedBy", "merged"]), version: note.version + 1 }, again: false };
}

/**
 * The kept fact a removed fact `gone` was archived behind, following the chain through other removed facts, or undefined when it was behind none that is kept
 * (`behind` holds, for each fact archived before the removal, the fact it was archived behind; `removed` the facts the removal took). The stores hand it to
 * `goneReplacement` as the place a `changed` archive moves to.
 */
export function keptBehind(gone: number, removed: ReadonlySet<number>, behind: ReadonlyMap<number, number>): number | undefined {
  let at: number | undefined = behind.get(gone);
  for (let steps = 0; at !== undefined && removed.has(at) && steps <= behind.size; steps += 1) {
    at = behind.get(at);
  }
  return at === undefined || removed.has(at) ? undefined : at;
}

/**
 * The parents (`merged: "into"`) of the combined facts in `removed`, and their parents in turn, from `archived` (the kept facts archived behind another): the facts a person's
 * removal of a fact by its id takes with it, for good, since what the fact said must not stay in the facts it was written from. Pure; the stores remove what it names in the step.
 */
export function intoParents(archived: readonly Note[], removed: ReadonlySet<number>): Note[] {
  const taken = new Set(removed);
  const parents: Note[] = [];
  for (let found = true; found; ) {
    found = false;
    for (const note of archived) {
      if (!taken.has(note.id) && note.faded === true && note.merged === "into" && note.replacedBy !== undefined && taken.has(note.replacedBy)) {
        taken.add(note.id);
        parents.push(note);
        found = true;
      }
    }
  }
  return parents.sort((one, other) => one.id - other.id);
}

/** The key, in a store's key-value storage, of the ids of the facts the next night's merge must look at again, a list of whole numbers. */
export const MERGE_AGAIN_KEY = "mepedia.merge-again";

/** `held`, what the key holds, with `ids` added: whole numbers, once each, in the order they came. */
export function withMergeAgain(held: unknown, ids: readonly number[]): number[] {
  const list = Array.isArray(held) ? held.filter((id): id is number => typeof id === "number" && Number.isSafeInteger(id) && id >= 1) : [];
  return [...new Set([...list, ...ids])];
}

/**
 * A note a store step wrote or removed: the source ids it cited before the step and after it (none before for a note made, none after for one removed), and whether the
 * step's caller tells it (`target`: what it was asked to make, change, remove or put back) or nothing does (`side`). Ids only: no word, subject, quote or mark of a fact.
 */
export interface ChangedNote {
  readonly id: number;
  readonly before: readonly string[];
  readonly after: readonly string[];
  readonly how: "target" | "side";
}

/** The sources a note cites, as ids or as the references that name them. */
type Cited = readonly (string | { readonly source: string })[] | undefined;

function citedIds(cited: Cited): readonly string[] {
  return [...new Set((cited ?? []).map((each) => (typeof each === "string" ? each : each.source)))];
}

/**
 * What a notes store keeps of the writes it makes between two tellings (`NoteStore.changes`): one entry for each note written or removed, in memory and nowhere else.
 * A store holds one in a field of its own, never in module scope and never persisted: the links from a note to its sources are sealed in the sealed store, and must not land
 * in clear storage. Ids only.
 */
export class NoteChangeLog {
  #changes = new Map<number, ChangedNote>();
  /** For each step running (the innermost last): what each note it recorded stood at before it, to put back if it throws. Only the notes a step touched are copied. */
  readonly #undo: Map<number, ChangedNote | undefined>[] = [];

  /** Notes a write made, changed or removed: what it cited before (none for a note made) and after (none for one removed). An entry already held keeps its `before`. */
  record(id: number, before: Cited, after: Cited, how: ChangedNote["how"]): void {
    const held = this.#changes.get(id);
    const undo = this.#undo.at(-1);
    if (undo !== undefined && !undo.has(id)) {
      undo.set(id, held);
    }
    this.#changes.set(id, {
      id,
      before: held?.before ?? citedIds(before),
      after: citedIds(after),
      how: held?.how === "side" || how === "side" ? "side" : "target",
    });
  }

  /** A write that moves the note's version and nothing it cites (a fade, an archive behind a newer fact, a quote cut). */
  moved(note: { readonly id: number; readonly sources?: Cited }, how: ChangedNote["how"]): void {
    this.record(note.id, note.sources, note.sources, how);
  }

  /** Runs one store step; if it throws, the entries it made go with it, as its writes do. */
  step<T>(run: () => T): T {
    const undo = new Map<number, ChangedNote | undefined>();
    this.#undo.push(undo);
    try {
      const done = run();
      this.#undo.pop();
      // A step inside another goes back with it if the outer one throws.
      const outer = this.#undo.at(-1);
      for (const [id, was] of undo) {
        if (outer !== undefined && !outer.has(id)) {
          outer.set(id, was);
        }
      }
      return done;
    } catch (error) {
      this.#undo.pop();
      for (const [id, was] of undo) {
        if (was === undefined) {
          this.#changes.delete(id);
        } else {
          this.#changes.set(id, was);
        }
      }
      throw error;
    }
  }

  /** Every entry, in order of id, and then none. */
  drain(): readonly ChangedNote[] {
    const all = [...this.#changes.values()].sort((one, other) => one.id - other.id);
    this.#changes = new Map();
    return all;
  }
}

/**
 * The person's notes. Every change checks what it is handed against the limits above, whoever calls: words of 1 to `MAX_NOTE_TEXT` code
 * points once trimmed, a topic of one line of at most `MAX_NOTE_TOPIC`, an import's source a fixed word and its batch an id, at most
 * `MAX_IMPORT_LINES` lines a call, and subjects as `checkedAbout` takes them. Outside them it rejects with `NoteRefused` and keeps
 * nothing. Words, topics and subjects' names are kept trimmed.
 *
 * A subject has one spelling and one kind in a store. Which subject a name is, is its `subjectKey`. While any kept note names a subject,
 * every note that names it (added, edited or put back, whatever spelling or kind it was handed) is kept with that spelling and kind, in
 * the step that keeps it, and the note answered carries them: a caller compares it with what it handed in. That holds for an edit of the
 * very note that named it first, so no edit that still names a subject changes how it is spelled or what kind it is. Once no kept note
 * names a subject it is free, and the next note to name it sets both anew.
 *
 * Where a note was learned, and whether it is sensitive. `origin.sources` are checked as `checkedRefs` takes them; a note a store lists once
 * the backfill has reached it has 1 to `MAX_SOURCE_REFS`. A note is kept sensitive when its caller says so or the floor does (`sensitiveOf`),
 * on add and again whenever an edit changes its words or topic, whoever wrote them; only an edit `by` `you` unsets it (`changedNote`
 * refuses any other). Erasing a thread cuts the `quote` from every ref to its sources (`tombstonedNote`) in the step that erases it.
 *
 * How much a fact weighs. `importance` and `confidence` are hundredths (the wire's percent over 100, `fromPercent`); the person's own change of
 * importance pins it (`importanceBy`) and no other author changes it after. `reinforce` (in `@sylo/loop/salience`) says a fact was said again;
 * `faded` archives one, and only a change sets or unsets it. Every `list` and `search` answers faded facts too, unless its caller passes a
 * `NoteFilter`: the readers that must not show them (the subject index, the commands) leave them out, and a store asked to leaves them out
 * before it counts the limit, so it can stop at the limit (a sealed store opens each note it looks at).
 */
export interface NoteStore {
  /** Keeps a note under the next id, from 1, at version 1. Throws `NotesFull` once `notesAllowed` are kept. */
  add(text: string, at: number, origin: NoteOrigin): Promise<Note>;
  /**
   * Newest first: the notes below the id `before` when given, then past `offset` of them (0 when absent), at most `limit`. The notes the
   * filter leaves out are left out first: the offset and the limit count only those it keeps.
   */
  list(page: { readonly limit: number; readonly offset?: number; readonly before?: number } & NoteFilter): Promise<readonly Note[]>;
  /**
   * At most `limit` notes of those `filter` keeps whose text, or the name of one of whose subjects, holds a word of `query`: the words apart,
   * folded for case and accents, little words left out (`@sylo/cli/note-search`). The notes holding most words come first, then those with
   * more importance, then the more recent.
   */
  search(query: string, limit: number, filter?: NoteFilter): Promise<readonly Note[]>;
  /** How many notes are kept now: removed ones aren't, and told ones (`Note.told`) aren't, for the count is the person's notes a device lists. */
  count(): Promise<number>;
  /** How many of the notes `ids` name are kept now, in one read (a caller with many ids never lists once per id). */
  keptAmong(ids: readonly number[]): Promise<number>;
  /**
   * The subjects the notes kept now name, each once, with how many of them name it: those most named first, then in order of their
   * `subjectKey`. Counted from the kept notes each time it is asked, so it is never behind them. A sensitive note names no subject here, so a
   * subject that exists only because of a sensitive fact is not listed and no count includes it (client protocol, rule 372): only a caller
   * that passes `withSensitive` (the person's own Mepedia, the spelling the store keeps) sees them.
   */
  subjects(options?: { readonly withSensitive?: boolean } & Pick<NoteFilter, "leaveOutFaded">): Promise<readonly SubjectInUse[]>;
  /**
   * Changes a note's words, topic, subjects or any of them when its version is `expectedVersion`, in one step, so of two edits made from one
   * version the first is done and the second answers `changed`. New words are `by`'s from `at`; a topic or subjects alone leave who wrote
   * the words, and when, and take the next version all the same. The words, topic and subjects replaced are kept nowhere.
   */
  edit(id: number, expectedVersion: number, change: NoteChange, at: number, by: NoteAuthor): Promise<NoteEdit>;
  /**
   * Removes the notes `target` names that are kept now, and answers them in order of id: one already removed, or never kept, is left out. Their
   * words go at once. One removed by id can be put back for `NOTE_PUT_BACK_MS`; one removed with its import or with everything can't.
   */
  remove(target: NoteTarget, at: number): Promise<readonly RemovedNote[]>;
  /**
   * Archives the facts a night's merge of one subject folds into others (`FactMerge`), in one step: every fact the merge was shown must be kept now at the version it
   * was shown (a change, an archive or a removal since all move it), or `changed` is answered and nothing is written. Each archived fact is `faded`, with `replacedBy` and `merged`, by `sylo`; it is
   * history, never removed. A `same` or `newer` writes no word, subject, source or mark (`mergedNotes`), and sources are never moved to the fact that took a place. An `into` writes one
   * new fact (`combinedOf`, kept `combined`, at `at`) and archives its parents behind it (`mergedInto`) in the same step; its sources are exactly its parents', so an erasure of any
   * of them removes it whole (`planForget`). Throws `NoteRefused` for a plan that is not one (`merge_malformed`) or that reaches a fact no merge may, or whose words a note may not have
   * (`merge_not_allowed`, `text_empty`, `text_too_long`).
   */
  merge(plan: FactMerge, at: number): Promise<NoteMerge>;
  /**
   * Removes the notes `seen` names, as `remove` does by id, when every one of them that is kept is at the version named for it: all of them
   * or, when one is at another version, none, in one step. One already removed, or never kept, is left out. So a note that changed since
   * someone saw it, or that isn't the note they saw, is never removed on their word.
   */
  removeSeen(seen: readonly SeenNote[], at: number): Promise<NoteRemoval>;
  /**
   * Puts back a note removed by its id less than `NOTE_PUT_BACK_MS` before `at`: under the same id, with who wrote it, when, and where it
   * came from as they were, and the words, topic and subjects given here, since none were kept. A note that is kept answers as it is, unchanged.
   */
  restore(id: number, words: NoteWords, at: number): Promise<NoteRestore>;
  /**
   * Each of `notes` as it is said to the person themselves, in the order given: undefined where that is the note's own words. Only a store that keeps the person's name as a token
   * has other words to give, and only while no name is held ("Your locker is A4." for a note that reads "The person's locker is A4."); read from the token, never guessed from the
   * words. For a message code writes to the person: never for what a model reads. Absent: every note is said as it reads.
   */
  ownerWords?(notes: readonly Note[]): readonly (string | undefined)[];
  /**
   * Keeps each of `lines`, 1 to `MAX_IMPORT_LINES` of them, as a note `by` `import`, from `from`, in `batch`, all at `at`: all of them or, past `notesAllowed`, none (`full`). A
   * line already kept, or the same as an earlier line, is skipped and counted in `same`: the same once trimmed, its runs of white space made
   * one space, and lower-cased. So a batch's lines sent again add nothing. An imported line is about no subject.
   */
  importLines(batch: string, from: string, lines: readonly string[], at: number): Promise<NoteImport>;
  /**
   * Every note written or removed since this was last asked, then none: one entry per id (the first `before`, the last `after`, `side` if any write of it was). Drained by
   * the notes desk's telling alone. In memory, in this object's store instance, never kept. A step that is rolled back takes its entries with it; a step of the sources store
   * that is rolled back (it runs these writes in its own transaction) leaves its entries, which only over-tells: one more list and one more settle, content-free.
   */
  changes(): readonly ChangedNote[];
}

function codePoints(text: string): number {
  let length = 0;
  for (const _ of text) {
    length += 1;
  }
  return length;
}

/** A note's words as a store keeps them: trimmed, and 1 to `MAX_NOTE_TEXT` code points. Throws `NoteRefused` for any other. */
export function checkedText(text: string): string {
  const trimmed = text.trim();
  if (trimmed === "") {
    throw new NoteRefused("text_empty");
  }
  if (codePoints(trimmed) > MAX_NOTE_TEXT) {
    throw new NoteRefused("text_too_long");
  }
  return trimmed;
}

/**
 * A note's topic as a store keeps it: trimmed, one line of at most `MAX_NOTE_TOPIC` code points, and undefined for none. Throws
 * `NoteRefused` for a longer one, or one that holds a line break or another control character.
 */
export function checkedTopic(topic: string | undefined): string | undefined {
  const trimmed = topic?.trim() ?? "";
  if (codePoints(trimmed) > MAX_NOTE_TOPIC) {
    throw new NoteRefused("topic_too_long");
  }
  if (TOPIC_NOT_ONE_LINE.test(trimmed)) {
    throw new NoteRefused("topic_not_one_line");
  }
  return trimmed === "" ? undefined : trimmed;
}

/** The names no subject has: the person themselves, who every note is about already. Compared as `subjectKey` writes a name. */
const NOT_A_SUBJECT: readonly string[] = ["you", "me"];

/**
 * One subject as a store keeps it: a known kind, and a name held to a topic's rule that names something, is text throughout (no half of a
 * surrogate pair alone), and is not the person.
 */
function checkedSubject(subject: unknown): NoteSubject {
  const { name, kind } = (typeof subject === "object" && subject !== null ? subject : {}) as { readonly name?: unknown; readonly kind?: unknown };
  if (typeof name !== "string") {
    throw new NoteRefused("about_malformed");
  }
  const known = noteSubjectKinds.find((each) => each === kind);
  if (known === undefined) {
    throw new NoteRefused("about_kind");
  }
  const trimmed = name.trim();
  const key = subjectKey(trimmed);
  if (key === "") {
    throw new NoteRefused("about_name_empty");
  }
  if (codePoints(trimmed) > MAX_SUBJECT_NAME) {
    throw new NoteRefused("about_name_too_long");
  }
  if (TOPIC_NOT_ONE_LINE.test(trimmed)) {
    throw new NoteRefused("about_name_not_one_line");
  }
  // Half a surrogate pair alone is no character: no screen draws it, and a frame sends it well formed, as another name.
  if (!trimmed.isWellFormed()) {
    throw new NoteRefused("about_name_not_text");
  }
  if (NOT_A_SUBJECT.includes(key)) {
    throw new NoteRefused("about_you");
  }
  return { name: trimmed, kind: known };
}

/**
 * A note's subjects as a store keeps them, before it looks at what other notes name: at most `MAX_NOTE_SUBJECTS`, in the order given, each
 * one of `noteSubjectKinds` and a name held to a topic's rule (trimmed, one line, at most `MAX_SUBJECT_NAME` code points), which is not
 * empty once compared, is not the person ("you", "me") and is no other entry's subject. Undefined for none, absent or empty. Throws
 * `NoteRefused` for any other, a value that isn't a list of names and kinds among them.
 */
export function checkedAbout(about: readonly NoteSubject[] | undefined): NoteSubject[] | undefined {
  if (about === undefined) {
    return undefined;
  }
  if (!Array.isArray(about)) {
    throw new NoteRefused("about_malformed");
  }
  if (about.length > MAX_NOTE_SUBJECTS) {
    throw new NoteRefused("about_too_many");
  }
  const keys = new Set<string>();
  // Every place read by its index, a hole's too: `map` skips a hole and keeps it, so a list with one would be kept with a hole that seals as
  // `null`; and an iterator could hand this check other subjects than the places the command store holds to Leave out.
  const checked = Array.from({ length: about.length }, (_, index): NoteSubject => {
    const subject = checkedSubject(about[index]);
    const key = subjectKey(subject.name);
    if (keys.has(key)) {
      throw new NoteRefused("about_twice");
    }
    keys.add(key);
    return subject;
  });
  return checked.length === 0 ? undefined : checked;
}

/**
 * What a kept payload says a note is about, or undefined for none: exactly what `checkedAbout` would keep of it, and nothing of a value it
 * would refuse, so a note is never read with half of what it was sealed with. Both stores read through it. A payload from before notes
 * had subjects holds none.
 */
export function readAbout(value: unknown): NoteSubject[] | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  try {
    return checkedAbout(value as readonly NoteSubject[]);
  } catch (error) {
    if (error instanceof NoteRefused) {
      return undefined;
    }
    throw error;
  }
}

/**
 * The subjects `notes` name, by `subjectKey`: each with how many of them name it, and the spelling and kind of the one with the lowest id
 * that does. Every kept note that names a subject has it the same, since a store keeps it so; the lowest id decides only for notes that
 * came from elsewhere and differ. Both stores count through it, over the notes kept at that moment.
 */
export function subjectsNamed(notes: Iterable<Pick<Note, "id" | "about">>): Map<string, SubjectInUse> {
  const named = new Map<string, SubjectInUse & { readonly first: number }>();
  for (const { id, about } of notes) {
    for (const { name, kind } of about ?? []) {
      const key = subjectKey(name);
      const held = named.get(key);
      const first = held === undefined || id < held.first ? { name, kind, first: id } : { name: held.name, kind: held.kind, first: held.first };
      named.set(key, { ...first, notes: (held?.notes ?? 0) + 1 });
    }
  }
  return new Map([...named].map(([key, { name, kind, notes: count }]) => [key, { name, kind, notes: count }]));
}

/** `about` as a store keeps it beside the subjects the kept notes name (`held`): each one of those takes the spelling and kind it has there. */
export function keptAbout(about: readonly NoteSubject[], held: ReadonlyMap<string, NoteSubject>): NoteSubject[] {
  return about.map((subject) => {
    const kept = held.get(subjectKey(subject.name));
    return kept === undefined ? subject : { name: kept.name, kind: kept.kind };
  });
}

/** The subjects in use as `NoteStore.subjects` lists them: those most notes name first, then in order of their key's code units. */
export function subjectsInUse(named: ReadonlyMap<string, SubjectInUse>): SubjectInUse[] {
  return [...named]
    .sort(([oneKey, one], [otherKey, other]) => other.notes - one.notes || (oneKey < otherKey ? -1 : Number(oneKey > otherKey)))
    .map(([, subject]) => subject);
}

/**
 * What `change` holds once checked: the words, topic and subjects as a store keeps them, an empty topic still saying none and an empty
 * list of subjects still saying none.
 */
export function checkedChange(change: NoteChange): NoteChange {
  return {
    ...(change.text === undefined ? {} : { text: checkedText(change.text) }),
    ...(change.topic === undefined ? {} : { topic: checkedTopic(change.topic) ?? "" }),
    ...(change.about === undefined ? {} : { about: checkedAbout(change.about) ?? [] }),
    ...(change.sources === undefined ? {} : { sources: checkedSources(change.sources) }),
    ...checkedSource(change.source),
    ...(change.sensitive === undefined ? {} : { sensitive: checkedSensitive(change.sensitive) }),
    ...(change.importance === undefined ? {} : { importance: checkedUnit(change.importance, "importance_malformed") }),
    ...(change.confidence === undefined ? {} : { confidence: checkedUnit(change.confidence, "confidence_malformed") }),
    ...(change.faded === undefined ? {} : { faded: checkedFlag(change.faded, "faded_malformed") }),
    ...checkedReplacement(change),
    ...checkedTags(change),
    ...checkedModes(change),
    ...(change.key === undefined ? {} : { key: checkedKey(change.key) ?? "" }),
    ...(change.value === undefined ? {} : { value: checkedValue(change.value) ?? "" }),
  };
}

/** The source a change names, when it is one: the work's desk says it, so anything else is left out. */
function checkedSource(value: unknown): Pick<NoteChange, "source"> {
  const source = readWorkSource(value);
  return source === undefined ? {} : { source };
}

/** The flags of a change that say what kind of change it is: said again, judged by a model, released by the re-judge. Each is true or absent. */
function checkedModes(change: NoteChange): Pick<NoteChange, "reinforce" | "judged" | "released" | "outside"> {
  return {
    ...(change.outside === true ? { outside: true } : {}),
    ...(change.reinforce === true ? { reinforce: true as const } : {}),
    ...(change.judged === true ? { judged: true as const } : {}),
    ...(change.released === true ? { released: true as const } : {}),
  };
}

/** A note's refs as a store keeps them: 1 to `MAX_SOURCE_REFS`, checked as `checkedRefs` takes them. Throws `NoteRefused`. */
export function checkedSources(sources: readonly SourceRef[]): SourceRef[] {
  const checked = inspectRefs(sources);
  if ("refused" in checked) {
    throw new NoteRefused(checked.refused);
  }
  return checked.kept;
}

/** What a kept payload says a note's refs are: exactly what `checkedSources` would keep of it, and nothing of a value it would refuse. */
export function readSources(value: unknown): SourceRef[] | undefined {
  return readRefs(value);
}

/** The id of the note that replaced a fact: a positive whole number. Throws `NoteRefused`. */
export function checkedReplacedBy(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new NoteRefused("replaced_by_malformed");
  }
  return value;
}

/** The fact that replaced a note and why, as a change names them, each checked. Throws `NoteRefused`. */
function checkedReplacement(change: NoteChange): Pick<NoteChange, "replacedBy" | "merged"> {
  return {
    ...(change.replacedBy === undefined ? {} : { replacedBy: checkedReplacedBy(change.replacedBy) }),
    ...(change.merged === undefined ? {} : { merged: checkedMerged(change.merged) }),
  };
}

/** Why a fact was replaced: one of `noteMergeKinds`. Throws `NoteRefused`. */
export function checkedMerged(value: unknown): NoteMergeKind {
  const known = noteMergeKinds.find((kind) => kind === value);
  if (known === undefined) {
    throw new NoteRefused("merged_malformed");
  }
  return known;
}

/** A flag that is a boolean and nothing else. Throws `NoteRefused` with `code`. */
function checkedFlag(flag: unknown, code: NoteRefusal): boolean {
  if (typeof flag !== "boolean") {
    throw new NoteRefused(code);
  }
  return flag;
}

function checkedSensitive(sensitive: unknown): boolean {
  return checkedFlag(sensitive, "sensitive_malformed");
}

/** A number from 0 to 1 in hundredths (importance, confidence): the wire's whole percent over 100. Throws `NoteRefused` with `code`. */
export function checkedUnit(value: unknown, code: NoteRefusal): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1 || Math.round(value * 100) / 100 !== value) {
    throw new NoteRefused(code);
  }
  return value;
}

/** How many times a note was said: a whole number from 1. Throws `NoteRefused`. */
export function checkedSeen(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new NoteRefused("seen_malformed");
  }
  return value;
}

/** When a note was last said again: a whole number of milliseconds from 0. Throws `NoteRefused`. */
export function checkedLastSeen(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new NoteRefused("last_seen_malformed");
  }
  return value;
}

/** The kinds of claim a pass types a fact by. */
export const CLAIM_TYPES = ["preference", "plan", "event", "person", "project", "state"] as const;
export type ClaimType = (typeof CLAIM_TYPES)[number];

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Whether `value` is a calendar day as `YYYY-MM-DD`. */
export function isDay(value: unknown): value is string {
  if (typeof value !== "string" || !DAY.test(value)) {
    return false;
  }
  const [year, month, date] = value.split("-").map(Number) as [number, number, number];
  const made = new Date(Date.UTC(year, month - 1, date));
  return year >= 1 && made.getUTCFullYear() === year && made.getUTCMonth() === month - 1 && made.getUTCDate() === date;
}

/** Whether `value` is one of the kinds of claim. */
export function isClaim(value: unknown): value is ClaimType {
  return typeof value === "string" && (CLAIM_TYPES as readonly string[]).includes(value);
}

/** The local day a fact was said: `YYYY-MM-DD`. Throws `NoteRefused`. */
export function checkedDay(value: unknown): string {
  if (!isDay(value)) {
    throw new NoteRefused("day_malformed");
  }
  return value;
}

/** The kind of a claim. Throws `NoteRefused`. */
export function checkedClaim(value: unknown): ClaimType {
  if (!isClaim(value)) {
    throw new NoteRefused("claim_malformed");
  }
  return value;
}

/**
 * The kinds of taste a preference is (lab): a like, a dislike, a constraint (a rule they keep for themselves: vegetarian, no flights before 9,
 * a budget cap, winding down by 9:30) or a habit. Each describes the person, never an order to their Sylo.
 */
export const TRAIT_KINDS = ["like", "dislike", "constraint", "habit"] as const;
export type TraitKind = (typeof TRAIT_KINDS)[number];

/** What kind of taste a preference is, and the domain (`DOMAINS`) it is about when one was given. Fixed words only: nothing of the person's is in it. */
export interface NoteTrait {
  readonly kind: TraitKind;
  readonly domain?: Domain;
}

/** Whether `value` is a trait as a store keeps it: a kind of `TRAIT_KINDS`, and a domain of `DOMAINS` or none, and no other member. */
export function isTrait(value: unknown): value is NoteTrait {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const { kind, domain, ...rest } = value as Record<string, unknown>;
  return (
    Object.keys(rest).length === 0 &&
    typeof kind === "string" &&
    (TRAIT_KINDS as readonly string[]).includes(kind) &&
    (domain === undefined || (typeof domain === "string" && (DOMAINS as readonly string[]).includes(domain)))
  );
}

/** A trait as a writer proposed it, read leniently: a kind of the list, and its domain only when it is one of `DOMAINS`; undefined for anything else. */
export function readTrait(value: unknown): NoteTrait | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const { kind, domain } = value as Record<string, unknown>;
  if (typeof kind !== "string" || !(TRAIT_KINDS as readonly string[]).includes(kind)) {
    return undefined;
  }
  const known = typeof domain === "string" ? DOMAINS.find((each) => each === domain) : undefined;
  return { kind: kind as TraitKind, ...(known === undefined ? {} : { domain: known }) };
}

/** A trait as a store keeps it: a copy of exactly its two members. Throws `NoteRefused`. */
export function checkedTrait(value: unknown): NoteTrait {
  if (!isTrait(value)) {
    throw new NoteRefused("trait_malformed");
  }
  return { kind: value.kind, ...(value.domain === undefined ? {} : { domain: value.domain }) };
}

/** A note's trait after `change`: the change's, else the note's own; nothing for none. */
function traitAfter(note: Pick<Note, "trait">, change: Pick<NoteChange, "trait">): Pick<Note, "trait"> {
  const trait = change.trait === undefined ? note.trait : checkedTrait(change.trait);
  return trait === undefined ? {} : { trait };
}

/** Whether two traits say the same (both none included). */
function sameTrait(one: NoteTrait | undefined, other: NoteTrait | undefined): boolean {
  return one?.kind === other?.kind && one?.domain === other?.domain;
}

/** How long a fact stays in view: short while it is about what is going on now, long once it is confirmed. */
export const HORIZONS = ["short", "long"] as const;
export type Horizon = (typeof HORIZONS)[number];

/** Whether `value` is a horizon. */
export function isHorizon(value: unknown): value is Horizon {
  return typeof value === "string" && (HORIZONS as readonly string[]).includes(value);
}

/** The horizon of a fact. Throws `NoteRefused`. */
export function checkedHorizon(value: unknown): Horizon {
  if (!isHorizon(value)) {
    throw new NoteRefused("horizon_malformed");
  }
  return value;
}

/** The day a short fact stops being true: a calendar day. Throws `NoteRefused`. */
export function checkedUntil(value: unknown): string {
  if (!isDay(value)) {
    throw new NoteRefused("until_malformed");
  }
  return value;
}

/** The day, the kind of claim, the horizon and the day it lasts until, which a change or a new note gives, each only when given. Throws `NoteRefused`. */
function checkedTags(given: {
  readonly day?: string;
  readonly claim?: ClaimType;
  readonly trait?: NoteTrait;
  readonly horizon?: Horizon;
  readonly until?: string;
  readonly said?: true;
}): Pick<Note, "day" | "claim" | "trait" | "horizon" | "until" | "said"> {
  return {
    ...(given.day === undefined ? {} : { day: checkedDay(given.day) }),
    ...(given.claim === undefined ? {} : { claim: checkedClaim(given.claim) }),
    ...(given.trait === undefined ? {} : { trait: checkedTrait(given.trait) }),
    ...(given.horizon === undefined ? {} : { horizon: checkedHorizon(given.horizon) }),
    ...(given.until === undefined ? {} : { until: checkedUntil(given.until) }),
    ...(given.said === true ? { said: true as const } : {}),
  };
}

/** Under this a note weighs "a little" (the app's first step, 35 of 100): a one-off ask, a how-to, a passing remark. It fades unless said again and is no page's prose. */
export const LITTLE_BELOW = 0.35;

/**
 * What a rubric rates "a little" is 0.2 or less. Notes kept before it gave a taste 0.3, so until the pass that rates them again has run (the `weighed`
 * of an election) a note counts as "a little" only under this; it is also what makes a new note short, and lets a rating change make an old one short.
 */
export const LITTLE_BEFORE_RATED = 0.25;

/** Whether a note weighs "a little" (under `below`). A note with no importance counts as 0.5, so it does not. */
export function isLittle(note: Pick<Note, "importance">, below: number = LITTLE_BELOW): boolean {
  return note.importance !== undefined && note.importance < below;
}

/**
 * The horizon a new note is stored with: the one given, `short` for a day it lasts until, and `short` for what a rubric rates a little (0.2 or less) and
 * was not written by the person, so the daily pass fades it 21 days after it was last touched and a saying again (which makes a short fact long) keeps it.
 */
function horizonOf(origin: NoteOrigin): Horizon | undefined {
  if (origin.horizon !== undefined) {
    return origin.horizon;
  }
  if (origin.until !== undefined) {
    return "short";
  }
  return origin.importance !== undefined && origin.importance < LITTLE_BEFORE_RATED && origin.by !== "you" ? "short" : undefined;
}

/** What a new note keeps of its weight: importance, confidence, how often it was said and when last, its day and the kind of claim, each only when given. */
function checkedWeights(
  origin: NoteOrigin,
): Pick<Note, "importance" | "confidence" | "seen" | "lastSeen" | "day" | "claim" | "trait" | "horizon" | "until" | "said"> {
  const { importance, confidence, seen, lastSeen } = origin;
  const horizon = horizonOf(origin);
  return {
    // A day it lasts until says the fact is short, whether or not the caller said so.
    ...checkedTags(horizon === undefined ? origin : { ...origin, horizon }),
    ...(importance === undefined ? {} : { importance: checkedUnit(importance, "importance_malformed") }),
    ...(confidence === undefined ? {} : { confidence: checkedUnit(confidence, "confidence_malformed") }),
    ...(seen === undefined ? {} : { seen: checkedSeen(seen) }),
    ...(lastSeen === undefined ? {} : { lastSeen: checkedLastSeen(lastSeen) }),
  };
}

/** A fact's key in snake case (`birth_date`) of 1 to `MAX_SOURCE_KEY` characters, or undefined for none (absent or empty). Throws `NoteRefused`. */
export function checkedKey(key: string | undefined): string | undefined {
  if (key === undefined || key === "") {
    return undefined;
  }
  if (typeof key !== "string" || key.length > MAX_SOURCE_KEY || !/^[a-z]+(?:_[a-z]+)*$/.test(key)) {
    throw new NoteRefused("key_malformed");
  }
  return key;
}

/** A fact's value as a topic is kept: trimmed, one line, text throughout, at most `MAX_SOURCE_VALUE` code points; undefined for none. */
export function checkedValue(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new NoteRefused("value_not_one_line");
  }
  const trimmed = withoutFormatCharacters(value).trim();
  if (codePoints(trimmed) > MAX_SOURCE_VALUE) {
    throw new NoteRefused("value_too_long");
  }
  if (TOPIC_NOT_ONE_LINE.test(trimmed)) {
    throw new NoteRefused("value_not_one_line");
  }
  if (!trimmed.isWellFormed()) {
    throw new NoteRefused("value_not_text");
  }
  return trimmed === "" ? undefined : trimmed;
}

/**
 * Whether a note with these kept words, topic and typed value is sensitive: the caller said so, or the floor does. `judged` means a model already
 * judged the fact (`extract.ts`): then only the backstop of secrets can mark it besides the caller, so a word list does not hide "Christian Dior".
 * With nothing judged (a typed note, a line import, a put-back, your Sylo's own note) the wide list reads it. True for sensitive, undefined for not.
 */
export function sensitiveOf(text: string, topic: string | undefined, asked: boolean | undefined, value?: string, judged?: true): true | undefined {
  if (asked === true) {
    return true;
  }
  return (judged === true ? sensitiveBackstop(text, value) : sensitiveFloor(text, topic, value)) ? true : undefined;
}

/**
 * Whether a new note's mark is the person's or a command's (`Note.chosen`): the origin says `sensitive` and no model judged the fact. A model's verdict
 * (`judged`) and the floor never choose.
 */
export function chosenOf(origin: Pick<NoteOrigin, "sensitive" | "judged">): true | undefined {
  return origin.sensitive === true && origin.judged !== true ? true : undefined;
}

/**
 * Whether a new note is marked outside (`Note.outside`): the work that writes it had outside words in view, or it comes in with an import (`from` or
 * `batch`, or `by` `import`), whose lines are someone else's words however they were pasted.
 */
export function outsideOf(origin: {
  readonly outside?: boolean | undefined;
  readonly from?: string | undefined;
  readonly batch?: string | undefined;
  readonly by?: NoteAuthor | undefined;
}): true | undefined {
  return origin.outside === true || origin.from !== undefined || origin.batch !== undefined || origin.by === "import" ? true : undefined;
}

/**
 * `note` once the sources in `deleted` are gone: every ref to one loses its `quote`, one version on, `by` and `changed` as they were, as a
 * correction is (client protocol, rule 369): its words didn't change, so the fact isn't new again, in Mepedia's New or in Lately. Clients list
 * again from the `notes` the erasure sends. Undefined when no quote of its refs was to go. Both stores apply it to every note, in the step that
 * erases the thread.
 */
export function tombstonedNote(note: Note, deleted: ReadonlySet<string> | readonly string[]): Note | undefined {
  const sources = refsAfterTombstone(note.sources, deleted);
  return sources === note.sources ? undefined : { ...note, ...(sources === undefined ? {} : { sources }), version: note.version + 1 };
}

/** An import's lines as a store keeps them: 1 to `MAX_IMPORT_LINES` of them, each a note's words. Throws `NoteRefused` for any other. */
export function checkedLines(lines: readonly string[]): string[] {
  if (lines.length === 0) {
    throw new NoteRefused("no_lines");
  }
  if (lines.length > MAX_IMPORT_LINES) {
    throw new NoteRefused("too_many_lines");
  }
  return lines.map(checkedText);
}

/** A note's origin as a store keeps it: checked, so nothing but fixed words and ids rides where content never should. Throws `NoteRefused` on any other. */
export function checkedOrigin(origin: NoteOrigin): {
  readonly by: NoteAuthor;
  readonly topic?: string;
  readonly about?: readonly NoteSubject[];
  readonly from?: string;
  readonly batch?: string;
  readonly seq?: number;
  readonly sources?: readonly SourceRef[];
  readonly sourceOrigin?: SourceOrigin;
  readonly quote?: string;
  readonly sensitive?: true;
  readonly judged?: true;
  readonly key?: string;
  readonly value?: string;
  readonly importance?: number;
  readonly confidence?: number;
  readonly seen?: number;
  readonly lastSeen?: number;
  readonly day?: string;
  readonly claim?: ClaimType;
  readonly trait?: NoteTrait;
  readonly horizon?: Horizon;
  readonly until?: string;
  readonly said?: true;
  readonly outside?: true;
  readonly source?: WorkSource;
  readonly told?: ToldKind;
} {
  const { by = "sylo", from, batch, seq } = origin;
  const source = readWorkSource(origin.source);
  const topic = checkedTopic(origin.topic);
  const about = checkedAbout(origin.about);
  const kept = checkedKept(origin);
  if (!noteAuthors.includes(by)) {
    throw new NoteRefused("bad_author");
  }
  if (from !== undefined && !NOTE_SOURCE.test(from)) {
    throw new NoteRefused("bad_source");
  }
  if (batch !== undefined && !NOTE_BATCH.test(batch)) {
    throw new NoteRefused("bad_batch");
  }
  if (seq !== undefined && (!Number.isSafeInteger(seq) || seq < 1)) {
    throw new NoteRefused("bad_seq");
  }
  return {
    by,
    ...(topic === undefined ? {} : { topic }),
    ...(about === undefined ? {} : { about }),
    ...(from === undefined ? {} : { from }),
    ...(batch === undefined ? {} : { batch }),
    ...(seq === undefined ? {} : { seq }),
    ...(source === undefined ? {} : { source }),
    ...kept,
    ...(outsideOf({ outside: origin.outside, from, batch, by }) === true ? { outside: true as const } : {}),
    ...toldOf(origin.told),
  };
}

/**
 * The most told notes a store keeps (`Note.told`). They have this room of their own and take none of the person's room for facts (`notesAllowed`): an import's
 * told notes never crowd out a fact said after them. Past it a told note is refused as full, and only told notes stop.
 */
export const MAX_TOLD_NOTES = 2000;

/** What a told note holds (`Note.told`, `@sylo/loop/told`): something your Sylo suggested, a link, a number, a list or a plan. */
export const TOLD_KINDS = ["suggested", "link", "number", "list", "plan"] as const;
export type ToldKind = (typeof TOLD_KINDS)[number];

/** A new note's told kind, checked, as members to spread: none when not given. Throws `NoteRefused`. */
function toldOf(value: ToldKind | undefined): { readonly told?: ToldKind } {
  return value === undefined ? {} : { told: checkedTold(value) };
}

/** The kind of a told note. Throws `NoteRefused`. */
function checkedTold(value: unknown): ToldKind {
  const kind = TOLD_KINDS.find((each) => each === value);
  if (kind === undefined) {
    throw new NoteRefused("told_malformed");
  }
  return kind;
}

/** A quote as a ref keeps it: trimmed, one line of at most `MAX_QUOTE` code points; undefined for none. Throws `NoteRefused`. */
export function checkedQuote(quote: string | undefined): string | undefined {
  if (quote === undefined) {
    return undefined;
  }
  const checked = inspectRef({ source: "A".repeat(22), quote });
  if ("refused" in checked) {
    throw new NoteRefused(checked.refused);
  }
  return checked.kept.quote;
}

/** What a new note keeps of where it was learned and what is known of it: its refs, its mark, its key and its value, each only when given. */
function checkedKept(origin: NoteOrigin): Pick<
  Note,
  "sources" | "sensitive" | "key" | "value" | "importance" | "confidence" | "seen" | "lastSeen" | "day" | "claim" | "trait" | "horizon" | "until" | "said"
> & {
  judged?: true;
  sourceOrigin?: SourceOrigin;
  quote?: string;
} {
  const sources = origin.sources === undefined ? undefined : checkedSources(origin.sources);
  const quote = checkedQuote(origin.quote);
  const sourceOrigin = origin.sourceOrigin === undefined ? undefined : checkedSourceOrigin(origin.sourceOrigin);
  // A new note is marked or it isn't: `false` here is no unmarking, since there is nothing to unmark.
  const sensitive = origin.sensitive === undefined ? false : checkedSensitive(origin.sensitive);
  const key = checkedKey(origin.key);
  const value = checkedValue(origin.value);
  return {
    ...(sources === undefined ? {} : { sources }),
    ...(sourceOrigin === undefined ? {} : { sourceOrigin }),
    ...(quote === undefined ? {} : { quote }),
    ...(sensitive ? { sensitive: true as const } : {}),
    ...(origin.judged === true ? { judged: true as const } : {}),
    ...(key === undefined ? {} : { key }),
    ...(value === undefined ? {} : { value }),
    ...checkedWeights(origin),
  };
}

/** Whether `batch` is an id an import could carry: what a store looks for, never content. */
export function isNoteBatch(batch: string): boolean {
  return NOTE_BATCH.test(batch);
}

/** Whether `from` is a fixed word an import's source could be. */
export function isNoteSource(from: string): boolean {
  return NOTE_SOURCE.test(from);
}

/** A line as imports compare it: trimmed, its runs of white space one space, lower-cased. */
export function comparedLine(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

function sameAbout(one: readonly NoteSubject[] | undefined, other: readonly NoteSubject[] | undefined): boolean {
  return one?.length === other?.length && (one ?? []).every((subject, index) => subject.name === other?.[index]?.name && subject.kind === other?.[index]?.kind);
}

/** What else `changedNote` does. */
export interface ChangedNoteOptions {
  /**
   * Marks the note sensitive when the wide floor reads its new words or topic, or, for a change that is `judged`, when the backstop of secrets reads
   * its new words. A store that keeps real notes passes it on every edit.
   */
  readonly floor?: boolean;
}

/** Whether a note is outside after a change: once set it stays; new words written with outside words in view, or by an import, set it. */
function outsideNow(note: Pick<Note, "outside" | "text">, change: Pick<NoteChange, "outside">, text: string, by: NoteAuthor): boolean {
  return note.outside === true || (text !== note.text && (change.outside === true || by === "import"));
}

// Whether a note is archived once `change` is made, the fact that took its place, and why. Bringing a fact back takes the replacement off it: it is the
// person's again. The person archiving a fact that a newer one replaced takes it off too: it is then one they archived, and recall leaves it out. The
// reason belongs to the replacement: a change that names a new `replacedBy` gives its own (or none), and one that names none leaves the fact's as it was.
function fadedAfter(note: Note, change: NoteChange, by: NoteAuthor): { readonly faded?: true; readonly replacedBy?: number; readonly merged?: NoteMergeKind } {
  if (!(change.faded ?? note.faded === true)) {
    return {};
  }
  const replacedBy = change.replacedBy ?? (change.faded === true && by === "you" ? undefined : note.replacedBy);
  if (replacedBy === undefined) {
    return { faded: true };
  }
  const merged = change.replacedBy === undefined ? note.merged : change.merged;
  return { faded: true, replacedBy, ...(merged === undefined ? {} : { merged }) };
}

/**
 * A combined fact rests on the sources of all its parents and `mergeRefs` past `MAX_SOURCE_REFS` drops the middle ones, so an add that would drop a source it has
 * is not made: the change keeps its numbers (seen, importance and the like) but neither its words nor its sources. Erasing any source it rests on still reaches it.
 * The person's own edit is theirs (it clears `combined`).
 */
function keepsParents(note: Note, change: NoteChange, by: NoteAuthor): NoteChange {
  if (note.combined !== true || by === "you" || change.sources === undefined) {
    return change;
  }
  const distinct = new Set([...(note.sources ?? []), ...change.sources].map((each) => each.source)).size;
  if (distinct <= MAX_SOURCE_REFS) {
    return change;
  }
  const { text: _text, sources: _sources, ...rest } = change;
  return rest;
}

/**
 * What `change` makes of `note` at `at`, or undefined when nothing would differ. Its version is one more. Only new words are `by`'s from
 * `at`: a topic, subjects, refs, key, value, the mark, importance or fading alone leave who wrote the words, and when they last changed.
 * `change.about` is taken as it is: a store hands it in as kept (`keptAbout`), so subjects that come to the same as the note's are no change.
 * `change.sources` are added to the note's refs (`mergeRefs`).
 *
 * The mark stays once set; with `options.floor` the floor sets it when the words or topic change (a store of real notes passes it on every
 * edit, but not for a note the person unmarked, unless the person is the one changing its words: `unmarked`); `change.sensitive` true sets it and false takes it off, which only `by` `you` may do (`sensitive_not_yours` otherwise, and the
 * person's word wins over the floor in that same change). `change.importance` by `you` sets it and pins it (`importanceBy`); by anyone else
 * it sets it unless the person pinned it, in which case it is ignored. `change.faded` sets or unsets `faded`, by anyone.
 */
export function changedNote(note: Note, asked: NoteChange, at: number, by: NoteAuthor, options: ChangedNoteOptions = {}): Note | undefined {
  const change = keepsParents(note, asked, by);
  const { text, topic, about } = changedWords(note, change);
  const value = keptOptional(change.value, note.value);
  const worded = text !== note.text || topic !== note.topic || value !== note.value;
  const read = change.judged === true ? sensitiveBackstop(text, value) : sensitiveFloor(text, topic, value);
  const marks = markAfter(note, change, by, options.floor === true && worded && read);
  const sources = change.sources === undefined ? note.sources : mergeRefs(note.sources, change.sources);
  const key = keptOptional(change.key, note.key);
  const weight = changedWeight(note, change, by);
  const words = text === note.text ? {} : { by, changed: at };
  const next: Note = {
    ...dropped(note, [
      "topic",
      "about",
      "sources",
      "sensitive",
      "unmarked",
      "chosen",
      "key",
      "value",
      "importance",
      "importanceBy",
      "confidence",
      "faded",
      "replacedBy",
      "merged",
      "day",
      "claim",
      "trait",
      "horizon",
      "until",
      "said",
      "combined",
    ]),
    ...words,
    // New words are the work's that wrote them; words that stay keep the source they had.
    ...(text !== note.text && change.source !== undefined ? { source: change.source } : {}),
    text,
    ...(topic === undefined ? {} : { topic }),
    ...(about === undefined ? {} : { about }),
    ...(sources === undefined ? {} : { sources }),
    ...marks,
    ...(key === undefined ? {} : { key }),
    ...(value === undefined ? {} : { value }),
    ...weight,
    ...changedConfidence(note, change, by, text !== note.text),
    ...fadedAfter(note, change, by),
    ...tagsAfter(note, change, by),
    ...broughtBack(note, change, at, by),
    // The mark stays once set (it is among the members `dropped` keeps); new words written with outside words in view, or by an import, set it.
    ...(outsideNow(note, change, text, by) ? { outside: true as const } : {}),
    // A fact a merge wrote stays one until the person words it themselves; then it is theirs and rests on what they said, not on its parents.
    ...stillCombined(note, text, by),
    version: note.version + 1,
  };
  // Said again: `reinforce` takes the version on from the note's own, so a repeat is one version, not two.
  refuseOthersWords(note, change, next, by);
  const settled = change.reinforce === true ? reinforce({ ...next, version: note.version }, at) : next;
  return sameNote(settled, note) ? undefined : settled;
}

/** An import changes the words of the facts it wrote, and no other's (`not_its_fact`): to say otherwise it keeps its own fact (`importMove` in the edge's `fact-writer`). */
function refuseOthersWords(note: Note, change: NoteChange, next: Note, by: NoteAuthor): void {
  if (by === "import" && namesOtherWriter(note, change) && rewords(note, next)) {
    throw new NoteRefused("not_its_fact");
  }
}

/** Whether `change` cites a source that is not the writer of `note` (its first citation); a note with no citation has no writer. */
function namesOtherWriter(note: Pick<Note, "sources">, change: Pick<NoteChange, "sources">): boolean {
  const writer = note.sources?.[0]?.source;
  return change.sources?.some((ref) => ref.source !== writer) === true;
}

/** Whether `next` has other words or claims than `note`: its text, topic, subjects, key, value, day, last day, claim, horizon, importance or confidence. */
function rewords(note: Note, next: Note): boolean {
  return (
    next.text !== note.text ||
    next.topic !== note.topic ||
    !sameAbout(next.about, note.about) ||
    next.key !== note.key ||
    next.value !== note.value ||
    next.day !== note.day ||
    next.until !== note.until ||
    next.claim !== note.claim ||
    !sameTrait(next.trait, note.trait) ||
    next.horizon !== note.horizon ||
    next.importance !== note.importance ||
    next.confidence !== note.confidence
  );
}

/** Whether a fact a merge wrote is still one after a change to `text` by `by`: until the person words it themselves. */
function stillCombined(note: Note, text: string, by: NoteAuthor): Pick<Note, "combined"> {
  return note.combined === true && !(by === "you" && text !== note.text) ? { combined: true } : {};
}

/** A fact the person brings back is touched as of now, so the pass that archives facts whose salience has gone does not archive it again the day after. */
function broughtBack(note: Note, change: NoteChange, at: number, by: NoteAuthor): Pick<Note, "lastSeen"> | Record<string, never> {
  return by === "you" && change.faded === false && note.faded === true ? { lastSeen: Math.max(note.lastSeen ?? 0, at) } : {};
}

/**
 * The day, the kind of claim, the horizon and the day it lasts until, which a note has after `change`: the change's, else the note's own. A
 * short fact the person changes or brings back becomes long, and so does one said again that names no day it lasts until (`confirmed`).
 */
function tagsAfter(note: Note, change: NoteChange, by: NoteAuthor): Pick<Note, "day" | "claim" | "trait" | "horizon" | "until" | "said"> {
  // A fact that is not short stays so: only the person makes it short, or a change that rates it "a little" (the pass that rates old notes again).
  const refused =
    change.horizon === "short" && note.horizon !== "short" && by !== "you" && !(change.importance !== undefined && change.importance < LITTLE_BEFORE_RATED);
  const [day, claim, until] = [change.day ?? note.day, change.claim ?? note.claim, (refused ? undefined : change.until) ?? note.until];
  const asked = refused ? undefined : change.horizon;
  const horizon = asked ?? (confirmed(note, change, by) ? "long" : note.horizon);
  return {
    ...(day === undefined ? {} : { day }),
    ...(claim === undefined ? {} : { claim }),
    ...traitAfter(note, change),
    ...(horizon === undefined ? {} : { horizon }),
    ...(until === undefined ? {} : { until }),
    ...(saidAfter(note, change, by) ? { said: true as const } : {}),
  };
}

/** Whether the words a note has after `change` are the person's: when the change says so (the sweep, from a message), when the person gave them, or when they are not changed. */
function saidAfter(note: Note, change: NoteChange, by: NoteAuthor): boolean {
  return change.said === true || (note.said === true && (change.text === undefined || change.text === note.text || by === "you"));
}

/** Whether `change` confirms a short fact: the person's own change that doesn't archive it, or a repeat of one that names no day it lasts until. */
function confirmed(note: Note, change: NoteChange, by: NoteAuthor): boolean {
  if (note.horizon !== "short") {
    return false;
  }
  if (change.reinforce === true) {
    // A paste that says it again is no one confirming it: only the person's own saying (a message the sweep read) does.
    return by !== "import" && note.until === undefined && change.until === undefined;
  }
  return by === "you" && change.faded !== true;
}

/** Whether two notes say the same in everything a change can alter. */
function sameNote(one: Note, other: Note): boolean {
  return (
    one.text === other.text &&
    one.topic === other.topic &&
    sameAbout(one.about, other.about) &&
    sameSources(one.sources, other.sources) &&
    one.sensitive === other.sensitive &&
    one.unmarked === other.unmarked &&
    one.chosen === other.chosen &&
    one.outside === other.outside &&
    one.key === other.key &&
    one.value === other.value &&
    one.importance === other.importance &&
    one.importanceBy === other.importanceBy &&
    one.confidence === other.confidence &&
    one.seen === other.seen &&
    one.lastSeen === other.lastSeen &&
    one.day === other.day &&
    one.claim === other.claim &&
    sameTrait(one.trait, other.trait) &&
    one.horizon === other.horizon &&
    one.said === other.said &&
    one.until === other.until &&
    one.faded === other.faded &&
    one.replacedBy === other.replacedBy &&
    one.merged === other.merged &&
    one.combined === other.combined
  );
}

/** `note` without the members named, for a change that sets them anew. */
function dropped<K extends keyof Note>(note: Note, keys: readonly K[]): Omit<Note, K> {
  const copy: { -readonly [P in keyof Note]?: Note[P] } = { ...note };
  for (const key of keys) {
    delete copy[key];
  }
  return copy as Omit<Note, K>;
}

/** A note's importance after `change` by `by`: the person's word pins it, and once pinned nobody else's changes it (theirs is ignored). */
function changedWeight(note: Note, change: NoteChange, by: NoteAuthor): { readonly importance?: number; readonly importanceBy?: "you" } {
  const pinned = note.importanceBy === "you";
  const given = change.importance;
  if (given !== undefined && by === "you") {
    return { importance: given, importanceBy: "you" };
  }
  if (given !== undefined && !pinned) {
    return { importance: given };
  }
  return { ...(note.importance === undefined ? {} : { importance: note.importance }), ...(pinned ? { importanceBy: "you" as const } : {}) };
}

/**
 * A note's confidence after `change` by `by`: the person's own new words are sure (1), as a note they wrote is; any other author's change only raises it, so
 * a plain saying of what was a guess makes it a stated fact and nothing lowers what is stated.
 */
function changedConfidence(note: Note, change: NoteChange, by: NoteAuthor, worded: boolean): { readonly confidence?: number } {
  // A note that holds none is told as sure when the person wrote it and 0.7 otherwise (rule 380): another author only raises over that.
  const held = note.confidence ?? (note.by === "you" ? 1 : 0.7);
  if (by === "you" && worded && note.confidence !== undefined && note.confidence < 1) {
    return { confidence: 1 };
  }
  const given = change.confidence;
  if (given !== undefined && given > held) {
    return { confidence: given };
  }
  return note.confidence === undefined ? {} : { confidence: note.confidence };
}

/** The words, topic and subjects a note has after `change`: each as given, an empty topic or list of subjects meaning none. */
function changedWords(note: Note, change: NoteChange): Pick<Note, "text" | "topic" | "about"> {
  const named = change.topic === "" ? undefined : change.topic;
  const topic = change.topic === undefined ? note.topic : named;
  const given = change.about?.length === 0 ? undefined : change.about;
  const about = change.about === undefined ? note.about : given;
  return { text: change.text ?? note.text, ...(topic === undefined ? {} : { topic }), ...(about === undefined ? {} : { about }) };
}

/**
 * The mark a note has after `change`: sensitive as the change says; else as it was, or as the floor says of new words. The floor does not mark a
 * note the person took the mark off (`unmarked`) when a pass changes its words, but it reads the person's own new words as it reads any, and
 * a note it marks that way ends the memory. Only `you` may unmark, and the person's unmark is remembered, of a marked note or of one the floor
 * would mark in that same change. A mark set by `change.sensitive` true that no model judged is the person's or a command's (`chosen`), and a change that
 * is `released` takes a mark off that nobody chose, leaving no memory of it.
 */
function markAfter(note: Note, change: NoteChange, by: NoteAuthor, floor: boolean): Pick<Note, "sensitive" | "unmarked" | "chosen"> {
  if (change.sensitive === false && by !== "you") {
    throw new NoteRefused("sensitive_not_yours");
  }
  if (change.released === true && change.sensitive === undefined && note.sensitive === true && note.chosen !== true) {
    // The one-time re-judge: the mark nobody chose goes, and nothing is remembered, so the words stay open to a later verdict like any unmarked fact.
    return {};
  }
  if (change.sensitive ?? (note.sensitive === true || (floor && (note.unmarked !== true || by === "you")))) {
    return { sensitive: true, ...(chosenAfter(note, change) ? { chosen: true as const } : {}) };
  }
  const taken = by === "you" && change.sensitive === false && (note.sensitive === true || floor);
  return note.unmarked === true || taken ? { unmarked: true } : {};
}

/** Whether a mark is the person's or a command's after `change`: it was, or `change` sets it and no model judged (the floor's and a model's verdict never choose). */
function chosenAfter(note: Note, change: NoteChange): boolean {
  return note.chosen === true || (change.sensitive === true && change.judged !== true);
}

/** A key or value a change gives replaces the kept one, and an empty one takes it away; absent leaves it. */
function keptOptional(given: string | undefined, kept: string | undefined): string | undefined {
  if (given === undefined) {
    return kept;
  }
  return given === "" ? undefined : given;
}

function sameSources(one: readonly SourceRef[] | undefined, other: readonly SourceRef[] | undefined): boolean {
  return one?.length === other?.length && (one ?? []).every((ref, index) => ref.source === other?.[index]?.source && ref.quote === other?.[index]?.quote);
}

/** The most pages a store holds at once: a page past it is refused, and nothing is dropped to make room. */
export const MAX_PAGES = 2000;
/** The most pin keys one page holds: a write of the person's that would pin more is refused. */
export const MAX_PAGE_PINS = 200;
/** The address and title of the person's own page: the one page with no note's subject, and no subject's page has that address. */
export const YOU_PAGE_ADDRESS = "person/you";
export const YOU_PAGE_TITLE = "You";
/** A page's id: sixteen random bytes in base64url, made by the store, never from a name. */
const PAGE_ID = /^[A-Za-z0-9_-]{22}$/;

/** Whether `id` is shaped as a page's id: what a store looks for, never content. */
export function isPageId(id: string): boolean {
  return PAGE_ID.test(id);
}

/** Who a page is about: a subject a kept note names, or `you`, the person themselves. Content, as a note's subject is. */
export type PageSubject = NoteSubject | "you";

/**
 * One page of Mepedia: one subject's article. The article is the only thing anyone writes; its facts, links, infobox, sections and summary
 * are read from it (`deriveArticle` in `@sylo/mepedia/article`) and never kept. Content: `address`, `title`, `article` and `pins`.
 */
export interface Page {
  /** The store's own random id for it, never given twice and never made from a name. */
  readonly id: string;
  /** `type/slug`: the subject's kind and its spelling folded, with `-2`, `-3` and on when another page holds it; `person/you` for the person's. */
  readonly address: string;
  /** The subject's spelling as the kept notes have it when the page is made; `You` for the person's. */
  readonly title: string;
  /** Canonical Markdown in the grammar of `@sylo/mepedia`: it parses, and is at most `ARTICLE_MAX_BYTES` UTF-8 bytes. */
  readonly article: string;
  /** 1 when made, one more with each change: what a write and a removal are asked to match. */
  readonly version: number;
  /** Who wrote it last: the person, your Sylo, or an import's article pass. A forgotten note's cut leaves it as it was. */
  readonly by: NoteAuthor;
  /** When its article was last written or cut; a setting of its importance leaves it. */
  readonly at: number;
  /**
   * What the person's own edits hold against later writes: `fact:<predicate>`, `link:<relation> <type/slug>`, `lead`, `section:<title>`
   * (lower-cased). What a key holds is what the article says for it now, or that it says nothing there. No word of anything else is kept.
   */
  readonly pins: readonly string[];
  /** How many times a write was held to a pin: a count, and nothing of what was proposed. */
  readonly conflicts: number;
  /**
   * How much the page matters, a whole percent: the person's own setting (`importanceBy`), else worked out from the facts it cites when a
   * store reads it (`derivedImportance`). Only a store's reads carry it.
   */
  readonly importance?: number;
  /** `you` when the person set `importance`: the only value stored with the page, sealed with it. */
  readonly importanceBy?: "you";
  /**
   * True when outside words were in view of a work that wrote the article (`PageWriter.outside`), or it cites a note that holds some (`Note.outside`):
   * reading the page is a read of outside content, as reading that note is. Set in the step that writes the article, from the writer and the notes it
   * cites, and sealed with it; never lifted by a later write. Absent on a page written before it was recorded: those are read from the notes they cite.
   */
  readonly outside?: true;
}

/**
 * Who writes. `ownersTurn` is your Sylo's write in the person's own live conversation turn (not a routine, a task, a reaction turn or a
 * run): it is theirs, as their edit is (ADR-344), so it changes what is pinned and pins what it changes. Any other write of your Sylo's,
 * and an import's, is held to the pins.
 */
export interface PageWriter {
  readonly by: NoteAuthor;
  /**
   * Whether outside words (a page, a mail, a download, what a program printed) were in view of the work that writes: required, so every writer says.
   * A page written so is marked outside (`Page.outside`) however it is worded, and so is one that cites a note marked outside.
   */
  readonly outside: boolean;
  /**
   * The seed's own write, made by the host and never from a frame: the only writer that may rewrite a system page (`@sylo/mepedia/seed-guide`
   * `isLockedAddress`). Every other writer, an import and the article pass included, is held to the page's canonical text (`./page-lock`).
   */
  readonly system?: true;
  /**
   * With `system`, or the article pass's write of the person's own page in lab: the article as the same template with the names as the tokens `{user}` and `{sylo}` (`@sylo/mepedia/names`), so
   * the store can keep the tokens and read the names held now. Used only when it reads as exactly the words written; otherwise the words are kept.
   */
  readonly template?: string;
  readonly ownersTurn?: boolean;
  /**
   * The address of the page whose About the person asked for: your Sylo's write to that page alone may cite the web, as the person's own turn
   * may. It pins nothing, so the notes' writer goes on writing the page. Absent, a write of its own that cites the web is refused.
   */
  readonly aboutAsked?: string;
  /**
   * The web addresses your Sylo read for this write (an asked About): the only sources what it adds may cite, as the gate holds
   * it. Absent, it adds nothing that leans on the web. Never kept.
   */
  readonly web?: readonly string[];
  /**
   * What the person is called, as the host holds it: the words their own page may name them by (an article about them says "Jack", not "you").
   * Read by the gate for the person's own page only; it names no one else. Never kept.
   */
  readonly names?: readonly string[];
  /**
   * The notes a pass of your Sylo's wrote the article from, each with when its words last changed as the pass read them (absent for words never
   * changed): a write one of whose notes is gone, sensitive now or worded otherwise since is refused as `citation_unknown`, naming it, so a
   * correction made while the article was being written is never undone. Never kept.
   */
  readonly writtenFrom?: readonly { readonly id: number; readonly changed?: number }[];
}

/** Which page a write is for: one by its id, or a subject's, which is made when it has none. */
export type PageTarget = { readonly id: string } | { readonly subject: PageSubject };

/**
 * A place a write was held to a pin, handed to the caller once and kept nowhere: `key` is the predicate, `relation type/slug`, or the
 * section's title (empty for the lead). The words the write proposed there are the caller's own; the page kept what it said.
 */
export interface PageConflict {
  readonly kind: "fact" | "link" | "section";
  readonly key: string;
}

/**
 * What became of a write. `done`: the page as it is now; `held`, where the pins kept what it said; `long`, at or over the notice size.
 * A write that comes to what the page says already answers `done` with the page unchanged. `changed`: its version wasn't the one expected,
 * nothing changed, and `page` is the page as it is. `gone`: no page by that id, or a subject's page that was expected and is no more.
 */
export type PageWrite =
  | { readonly outcome: "done"; readonly page: Page; readonly held: readonly PageConflict[]; readonly long: boolean }
  | { readonly outcome: "changed"; readonly page: Page }
  | { readonly outcome: "gone" };

/** What became of the person's setting of a page's importance. */
export type PageImportance =
  | { readonly outcome: "done"; readonly page: Page }
  | { readonly outcome: "changed"; readonly page: Page }
  | { readonly outcome: "gone" };

/** What became of a removal: the page's id and the version its removal took; `changed` as a write's; `gone`, no such page. */
export type PageRemoval =
  | { readonly outcome: "done"; readonly id: string; readonly version: number }
  | { readonly outcome: "changed"; readonly page: Page }
  | { readonly outcome: "gone" };

/** Where a listing goes on from: the last page seen's `at` and `id`. */
export interface PageCursor {
  readonly at: number;
  readonly id: string;
}

/** Why a store takes nothing of a write: a fixed word for each rule of the gate. */
export const pageRefusals = [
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
export type PageRefusal = (typeof pageRefusals)[number];

/**
 * A write or a removal the gate refuses: nothing was kept or changed. Its words are the code alone. `line` is the article's line the
 * refusal is about, from 1, and `ref` the citation it is about, as `n<id>` or `t<seq>`: numbers and ids, never a word of the page.
 */
export class PageRefused extends Error {
  readonly code: PageRefusal;
  readonly line?: number;
  readonly ref?: string;

  constructor(code: PageRefusal, detail: { readonly line?: number; readonly ref?: string } = {}) {
    super(`a page was refused: ${code}`);
    this.name = "PageRefused";
    this.code = code;
    if (detail.line !== undefined) {
      this.line = detail.line;
    }
    if (detail.ref !== undefined) {
      this.ref = detail.ref;
    }
  }
}

/**
 * The person's pages: one per subject a kept note names, and the person's own. Every write and removal goes through one gate
 * (`@sylo/loop/page-gate`), in the step that keeps it: the article parses and fits the limits; every citation is `[^n<id>]` for a kept note
 * or `[^t<seq>]` for one of the person's messages in the main thread, and a note a write newly cites names the page's subject (on the
 * person's page: names none, or is theirs); what your Sylo or an import adds is cited and about the page's subject; the person's pins hold;
 * the person's setting for what your Sylo keeps applies to your Sylo's and an import's words. Removing a note cuts what cites it from every
 * page, in the step that removes it, and a page left with nothing and no pin goes.
 */
export interface PageStore {
  /** A page kept now, by its id or its address; undefined for none. */
  get(which: { readonly id: string } | { readonly address: string }): Promise<Page | undefined>;
  /** The pages most recently changed first, those after `before` when given, at most `limit`. */
  list(page: { readonly limit: number; readonly before?: PageCursor }): Promise<readonly Page[]>;
  /** How many pages are kept. */
  count(): Promise<number>;
  /**
   * Writes `article` as the page's whole article, when the page is at `expectedVersion` (0 for a subject's page not made yet), through the
   * gate. Throws `PageRefused` for what it refuses, and `SealedStoreLocked` without keys.
   */
  write(target: PageTarget, article: string, expectedVersion: number, writer: PageWriter, at: number): Promise<PageWrite>;
  /** Removes a page at `expectedVersion`, its words at once. A page with pins is removed only by the person or in their own turn. */
  remove(id: string, expectedVersion: number, writer: PageWriter, at: number): Promise<PageRemoval>;
  /**
   * Sets how much the page matters (a whole percent, 0 to 100) when the page is at `expectedVersion`: its version is one more and
   * `importanceBy` is `you`; its article, `by` and `at` stay, as the person has not written it. Setting the value it shows still makes the
   * setting and a version. `changed` answers the page as it is.
   */
  setImportance(id: string, expectedVersion: number, importance: number): Promise<PageImportance>;
}

/** Where a turn or a run resumes after a restart: bytes the loop writes and reads back whole. Content: all of it. */
export interface CheckpointStore {
  /** Stores a checkpoint under `key` (a turn's or a run's id), replacing the one there. */
  put(key: string, checkpoint: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | undefined>;
  delete(key: string): Promise<void>;
}

/**
 * Who your Sylo is to the person: the name they gave it and the character they picked, what they'd like to be called when they said, and
 * when the profile last changed. Content: `name`, `character`, `personName`, `words` and `personality`.
 */
export interface SyloProfile {
  readonly name: string;
  readonly character: string;
  /** What the person would like to be called (the client protocol, rule 234); absent until they say, or once they took it away. */
  readonly personName?: string;
  /** The person's custom words (the client protocol, rule 538): sealed with the profile, absent until they add one. Content. */
  readonly words?: readonly CustomWord[];
  /** The personality the person wrote for it (the client protocol, rule 615): sealed with the profile, absent while it holds the default. Content. */
  readonly personality?: string;
  /**
   * The person's details (the client protocol, rules 827 to 835): emails, phone numbers, addresses, names, a birthday and ids, sealed with the
   * profile, absent until one is kept. Content. Your Sylo reads them only through `sylo details`; no prompt carries them.
   */
  readonly details?: readonly Detail[];
  /**
   * The people the person books for (the client protocol, rule 1017): up to 12, each with a name, a relation and a link to their Mepedia page; a detail's
   * `for` names one. Sealed with the profile, absent until one is kept. Content.
   */
  readonly people?: readonly BookFor[];
  /**
   * What the person took away in Personal Info (a person, or one detail), kept so a later write of the same thing is told it was taken away and
   * needs their new ask. Sealed with the profile, absent until one is. Content; no client is sent it.
   */
  readonly gone?: readonly Gone[];
  readonly at: number;
}

export interface ProfileStore {
  /** The profile last set, if any. */
  get(): Promise<SyloProfile | undefined>;
  /** Keeps `profile` in place of the one before. */
  set(profile: SyloProfile): Promise<void>;
}

/**
 * The person's setting for what their Sylo keeps (the client protocol, rules 155 to 165), as it is kept: the setting, when it was set, and
 * its version, one more with each change. Content: the topics, and what the switches say.
 */
export interface Keeping extends KeepingSetting {
  readonly at: number;
  /** 1 when first set: what `set` is asked to match. */
  readonly version: number;
}

/**
 * What a store holds of the setting. `default`: never set, so the protocol's own holds. `set`: the setting. `unavailable`: something is kept
 * and can't be read as a setting (it doesn't open, isn't this version's, or breaks its limits); `version` is what the next `set` names. A
 * store never answers a guess: what can't be read is never read as the default.
 */
export type KeepingRead =
  | { readonly state: "default" }
  | { readonly state: "set"; readonly keeping: Keeping }
  | { readonly state: "unavailable"; readonly version: number };

/** The version a `set` names to change what `read` holds. */
export function keepingVersion(read: KeepingRead): number {
  if (read.state === "default") {
    return 0;
  }
  return read.state === "set" ? read.keeping.version : read.version;
}

/**
 * What became of a `set`. `done`: the setting as it is now; `changed` says whether this call changed it, or found it already so. `changed`
 * (the outcome): the version named isn't the setting's and the setting differs, so nothing changed, and `read` is what is kept.
 */
export type KeepingSet =
  | { readonly outcome: "done"; readonly keeping: Keeping; readonly changed: boolean }
  | { readonly outcome: "changed"; readonly read: KeepingRead };

/** A setting outside what one holds: its topics break the protocol's rule 156. Nothing was kept. Its words are the code alone. */
export class KeepingRefused extends Error {
  readonly code: KeepingProblem;

  constructor(code: KeepingProblem) {
    super(`a setting was refused: ${code}`);
    this.name = "KeepingRefused";
    this.code = code;
  }
}

/** A setting as a store keeps it: exactly its three members, the topics within the protocol's limits. Throws `KeepingRefused` for any other. */
export function checkedKeeping(setting: KeepingSetting): KeepingSetting {
  const problem = keepingProblem(setting);
  if (problem !== undefined) {
    throw new KeepingRefused(problem);
  }
  return { remember: setting.remember === true, say: setting.say === true, leaveOut: [...setting.leaveOut] };
}

/**
 * What a kept payload says the setting is, or undefined when it isn't one of this version: `v` 1, two booleans, topics within the limits, a
 * time and a version. Both stores read through it, so neither takes for a setting what the other would refuse.
 */
export function readKeeping(payload: Record<string, unknown>, version: number): Keeping | undefined {
  const { v, remember, say, leaveOut, at } = payload;
  if (v !== 1 || typeof remember !== "boolean" || typeof say !== "boolean" || !Array.isArray(leaveOut)) {
    return undefined;
  }
  const topics = leaveOut.filter((topic): topic is string => typeof topic === "string");
  if (topics.length !== leaveOut.length || keepingProblem({ remember, say, leaveOut: topics }) !== undefined) {
    return undefined;
  }
  if (typeof at !== "number" || !Number.isSafeInteger(at) || at < 0 || !Number.isSafeInteger(version) || version < 1) {
    return undefined;
  }
  return { remember, say, leaveOut: topics, at, version };
}

/** What `set` answers for a setting asked at `expectedVersion` over what is kept, before anything is written: undefined when it is to be written. */
export function settledKeeping(read: KeepingRead, setting: KeepingSetting, expectedVersion: number): KeepingSet | undefined {
  if (read.state === "set" && sameKeeping(read.keeping, setting)) {
    return { outcome: "done", keeping: read.keeping, changed: false };
  }
  return keepingVersion(read) === expectedVersion ? undefined : { outcome: "changed", read };
}

/** The person's setting for what their Sylo keeps: one, versioned as it changes. */
export interface KeepingStore {
  /** What is kept of the setting now. */
  get(): Promise<KeepingRead>;
  /**
   * Keeps `setting` in place of the one kept, at the next version, when `expectedVersion` is the version of what is kept (0 while nothing
   * is), in one step: of two sets made from one version, the first is done and the second answers `changed`. A setting that is already the
   * one kept is `done` whatever version is named, and nothing is written. Throws `KeepingRefused` for a setting outside the limits.
   */
  set(setting: KeepingSetting, expectedVersion: number, at: number): Promise<KeepingSet>;
}

/**
 * The person's autonomy level (the client protocol, rules 222 to 233), as it is kept: the level, when it was set, and its version, one more
 * with each change.
 */
export interface Autonomy {
  readonly level: AutonomyLevel;
  readonly at: number;
  /** 1 when first set: what `set` is asked to match. */
  readonly version: number;
}

/**
 * What a store holds of the level, as `KeepingRead` says of the setting: `default`, never set, so `proactive` holds; `set`; or `unavailable`,
 * something kept that can't be read as a level, which is acted on as `conservative` (rule 227) and never read as the default.
 */
export type AutonomyRead =
  | { readonly state: "default" }
  | { readonly state: "set"; readonly autonomy: Autonomy }
  | { readonly state: "unavailable"; readonly version: number };

/** The version a `set` names to change what `read` holds. */
export function autonomyVersion(read: AutonomyRead): number {
  if (read.state === "default") {
    return 0;
  }
  return read.state === "set" ? read.autonomy.version : read.version;
}

/**
 * The level the server acts at for what is kept (rules 224 and 227): `proactive` until a level is set and for `proactive` and
 * `transcendence`; `conservative` for `conservative` and for a level that can't be read.
 */
export function autonomyActs(read: AutonomyRead): AutonomyActs {
  if (read.state === "default") {
    return "proactive";
  }
  return read.state === "set" ? autonomyActsAt(read.autonomy.level) : "conservative";
}

/** What became of a `set`, as `KeepingSet` says of the setting. */
export type AutonomySet =
  | { readonly outcome: "done"; readonly autonomy: Autonomy; readonly changed: boolean }
  | { readonly outcome: "changed"; readonly read: AutonomyRead };

/** A level that is none of this version's: nothing was kept. */
export class AutonomyRefused extends Error {
  constructor() {
    super("a level was refused");
    this.name = "AutonomyRefused";
  }
}

/** Whether `level` is one of this version's levels. */
export function isAutonomyLevel(level: unknown): level is AutonomyLevel {
  return typeof level === "string" && (autonomyLevels as readonly string[]).includes(level);
}

/**
 * What a kept payload says the level is, or undefined when it isn't one of this version: `v` 1, a level, a time and a version. Both stores
 * read through it, so neither takes for a level what the other would refuse.
 */
export function readAutonomy(payload: Record<string, unknown>, version: number): Autonomy | undefined {
  const { v, level, at } = payload;
  if (v !== 1 || !isAutonomyLevel(level) || typeof at !== "number" || !Number.isSafeInteger(at) || at < 0) {
    return undefined;
  }
  return Number.isSafeInteger(version) && version >= 1 ? { level, at, version } : undefined;
}

/** What `set` answers for a level asked at `expectedVersion` over what is kept, before anything is written: undefined when it is to be written. */
export function settledAutonomy(read: AutonomyRead, level: AutonomyLevel, expectedVersion: number): AutonomySet | undefined {
  if (read.state === "set" && read.autonomy.level === level) {
    return { outcome: "done", autonomy: read.autonomy, changed: false };
  }
  return autonomyVersion(read) === expectedVersion ? undefined : { outcome: "changed", read };
}

/** The person's autonomy level: one, versioned as it changes. Only a device sets it: no command reaches this store. */
export interface AutonomyStore {
  /** What is kept of the level now. */
  get(): Promise<AutonomyRead>;
  /**
   * Keeps `level` in place of the one kept, at the next version, when `expectedVersion` is the version of what is kept (0 while nothing is),
   * in one step; a level already kept is `done` whatever version is named, and nothing is written. Throws `AutonomyRefused` for a level
   * that isn't one.
   */
  set(level: AutonomyLevel, expectedVersion: number, at: number): Promise<AutonomySet>;
  /**
   * The level the server acts at, read with no key, for a check made before any is held (a routine's occurrence, before its release:
   * commands spec, rule 75): `proactive` while nothing is kept; what was written in the clear beside the record when it was last set, or
   * last read with a key; and `conservative` for a record that hasn't been read with a key since it was read back. A store that keeps
   * nothing sealed answers what `get` would.
   */
  actsWithoutKeys(): AutonomyActs;
}

/** Whose a reaction is: the person's, or your Sylo's own on one of the person's messages (the client protocol, rule 121). */
export const reactionAuthors = ["person", "sylo"] as const;
export type ReactionAuthor = (typeof reactionAuthors)[number];

/**
 * A reaction on a message (the client protocol, rules 69 to 73 and 121 to 131), or that it was taken back. A message holds at most one from the
 * person and one from your Sylo, and neither replaces the other's. Content: `emoji`.
 */
export interface Reaction {
  readonly seq: number;
  /** When it was set or taken back. */
  readonly at: number;
  /** Whose it is, said by the code that sets it: never read from a frame. */
  readonly from: ReactionAuthor;
  readonly emoji?: string;
}

/** A reaction that is set now: one taken back is none. */
export type SetReaction = Reaction & { readonly emoji: string };

export function isSet(reaction: Reaction): reaction is SetReaction {
  return reaction.emoji !== undefined;
}

/** Reactions in the order every store gives them: by their message's seq, the person's before your Sylo's on one message. */
export function orderReactions<R extends Reaction>(reactions: readonly R[]): R[] {
  return [...reactions].sort((a, b) => a.seq - b.seq || reactionAuthors.indexOf(a.from) - reactionAuthors.indexOf(b.from));
}

export interface ReactionStore {
  /**
   * Keeps `reaction` as its message's from that author, in place of that author's one before; undefined, keeping nothing, when `seq` names no
   * message in the transcript, or when it is your Sylo's and the message isn't one the person wrote. Takes no seq.
   */
  set(reaction: Reaction): Promise<Reaction | undefined>;
  /** The reactions, set or taken back, on the latest `limit` messages, oldest message first, the person's before your Sylo's on one message. */
  latest(limit: number): Promise<readonly Reaction[]>;
  /**
   * The reactions set now on the messages from `fromSeq` to `toSeq`, both included, in the order `latest` gives: what a turn's or a run's
   * view of those messages holds. One taken back is absent, as if never set.
   */
  between(fromSeq: number, toSeq: number): Promise<readonly SetReaction[]>;
}

/** What the person set for a side thread (the client protocol, rules 89 to 93): no title until they give one. Content: `title`, `pinned`, `archived`. */
export interface SideThread {
  /** An id the client made: no content. */
  readonly thread: string;
  /** When its latest change was taken. */
  readonly at: number;
  readonly title?: string;
  readonly pinned: boolean;
  readonly archived: boolean;
}

/** A change to a side thread: each member it names replaces the one kept, and each it leaves out stays. */
export interface SideThreadChange {
  readonly thread: string;
  readonly at: number;
  readonly title?: string;
  readonly pinned?: boolean;
  readonly archived?: boolean;
}

/** What a side thread keeps once `change` is taken over `kept`: no title, unpinned and unarchived until a change says otherwise. */
export function changedThread(kept: SideThread | undefined, change: SideThreadChange): SideThread {
  const title = change.title ?? kept?.title;
  return {
    thread: change.thread,
    at: change.at,
    ...(title === undefined ? {} : { title }),
    pinned: change.pinned ?? kept?.pinned ?? false,
    archived: change.archived ?? kept?.archived ?? false,
  };
}

/**
 * `unlessTitled`: the change is kept only when no title is kept for its thread yet, decided in the same step as the write, so a name the person gave
 * a moment ago is never replaced by one made for them. When a title is kept already, nothing is written and what is kept comes back as it was.
 */
export interface SideThreadSetOptions {
  readonly unlessTitled?: true;
}

export interface SideThreadStore {
  /**
   * Applies `change` over what was kept for its thread, the last applied winning, and returns all that is kept now; undefined, keeping nothing,
   * when the thread was erased and holds no message written since. Takes no seq.
   */
  set(change: SideThreadChange, options?: SideThreadSetOptions): Promise<SideThread | undefined>;
  /** What is kept for one thread, or undefined when nothing is. */
  get(thread: string): Promise<SideThread | undefined>;
  /** The `limit` side threads changed most recently, oldest change first. */
  latest(limit: number): Promise<readonly SideThread[]>;
}

export interface Store {
  readonly transcript: TranscriptStore;
  readonly reactions: ReactionStore;
  readonly sideThreads: SideThreadStore;
  readonly queue: QueueStore;
  readonly runs: RunStore;
  readonly mail: RunMailStore;
  readonly notes: NoteStore;
  readonly pages: PageStore;
  readonly checkpoints: CheckpointStore;
  readonly profile: ProfileStore;
  readonly keeping: KeepingStore;
  readonly brief: BriefStore;
  readonly autonomy: AutonomyStore;
  readonly sources: SourceStore;
}
