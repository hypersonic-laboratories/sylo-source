// The write step of the night pass, shared by every reader of the person's words: one batch of messages, the model's call (with the one retry for an
// answer that does not read), the second look at guesses, the checks of `@sylo/loop/sweep`, and the writes of what passed, under a **write policy**.
// The sweep (`sweep-desk.ts`) calls it with the transcript's messages and the policy of the person's own chat; a deep import's replay
// (`history-replay.ts`) calls it with an export's messages, dated by the day each was said, and the import's policy. Nothing else writes a deep
// import's facts. Nothing here keeps or logs a message, a quote, a fact's words or a subject's name: the logs hold counts.

import { askReadable, type ResponseSchema } from "@sylo/loop/ask-readable";
import { emptyDrops, type KnownFact } from "@sylo/loop/extract";
import { forgottenIn, holdsForgotten } from "@sylo/loop/forgotten";
import { type Kept, keepFact } from "@sylo/loop/keep";
import { bodyOf } from "@sylo/loop/quote";
import { salience } from "@sylo/loop/salience";
import type { SourceOrigin } from "@sylo/loop/sources";
import { type ClaimType, MAX_NOTES, type Note, NoteRefused, type NoteStore, NotesFull, type NoteTrait, subjectsInUse, subjectsNamed } from "@sylo/loop/store";
import {
  CORROBORATE_GAP_MS,
  checkSweep,
  holdsOnlyWhatSaid,
  isGuess,
  isGuessOp,
  latestDetails,
  quoteHolder,
  readSweepAnswer,
  type SweepAnswer,
  type SweepChanges,
  type SweepDrops,
  type SweepMemory,
  type SweepMessage,
  type SweepRequest,
  type SweepRule,
  type SweptDetail,
  type SweptFact,
  surerWith,
} from "@sylo/loop/sweep";
import { judgeRequest, readJudgement } from "@sylo/loop/sweep-judge";
import type { Detail, DetailChange, WriteOrigin } from "@sylo/protocol/client/details";
import { archivedBehind, correction, importMove, othersIn, ownDetail, restatesHeld } from "./fact-writer.ts";
import type { Log } from "./log.ts";
import type { RemovedValues } from "./removed-values.ts";

/** The notes as a batch is written: the store's own, each change told as the policy's author's. */
export type SweepNotes = Pick<NoteStore, "add" | "edit">;

/** What the write step needs of its host: the sources, the clock, the person's name and details. */
export interface StepHost {
  readonly sources: { readonly sourceFor: (origin: SourceOrigin, at: number) => Promise<{ readonly source: string }> };
  readonly now: () => number;
  readonly personName: () => string | undefined;
  readonly ownNames?: () => Promise<readonly string[]>;
  readonly gluedCodes?: () => boolean;
  readonly storedVoice?: () => boolean;
  readonly standingTastes?: () => boolean;
  /** Keeps a detail the person said, as `sylo details add` would; none where the details can't be kept. */
  readonly keepDetail?: (change: DetailChange, origin?: WriteOrigin) => Promise<{ readonly ok: true } | { readonly ok: false; readonly code: string }>;
  /** The details Personal Info holds now, none while they can't be read: a fact that states one is no note (rule 832). */
  readonly ownDetails?: () => Promise<readonly Detail[] | undefined>;
  /** The values the person took out of Personal Info: a fact that holds one is no note (`RemovedValues`). Absent: none. */
  readonly removed?: () => Promise<RemovedValues>;
}

/** A batch: the request the model was given, and the version of each fact it showed, to refuse a change of one that moved meanwhile. */
export interface Batch {
  readonly request: SweepRequest;
  readonly versions: ReadonlyMap<number, number>;
}

/**
 * What differs between the readers that write through this step. The rule they share, that a fact is written only when the model quoted it from a
 * message of the batch and the loop's checks left it standing, is not a policy.
 */
export interface WritePolicy {
  /** Who the notes are written as: `sylo` for the person's own chat, `import` for an export. */
  readonly by: "sylo" | "import";
  /** Whether the words came from outside the person's own typing (`Note.outside`): an export's do. */
  readonly outside: boolean;
  /** Whether the words are the person's, said to Sylo (`Note.said`): the chat's are, an export's are not. */
  readonly said: boolean;
  /**
   * Whether a fact said again only counts: an import's restatement adds a saying and a count (and the model's mark of a sensitive one) and never moves a fact's day,
   * confidence or words, nor says it was said; and a guess it backs again is changed only where `targetable` lets it be (as `ImportReading` reinforces). The sweep's
   * own repeats move all of these.
   */
  readonly counts: boolean;
  /** The import's origin (`Note.from`) on a note it writes. */
  readonly from?: string;
  /** Which of the person's own details a fact may be kept as in Personal Info instead of a note (rule 832); all when absent. */
  readonly detailTypes?: readonly ("birthday" | "name")[];
  /** Whether the details the person said (`SweptDetail`: a phone, an address) are kept in Personal Info. */
  readonly keepsDetails: boolean;
  /**
   * An export's: a quote not in the message its op names is kept when exactly one other person message of the batch holds it, and that message is the fact's
   * seq (`SweepRule.findsQuote`). Absent: the quote must be in the message named, as the chat sweep's must.
   */
  readonly findsQuote?: true;
  /**
   * An export's: an `update` said on a later day than the fact it names keeps that fact as it was, archived behind the new one with the day it ended (as a supersede
   * does), so the value it replaced stays as dated history ("6 ounces" before "5 ounces", the day a book was begun before the day it was finished). An update on the
   * fact's own day still corrects its words. Absent: an update corrects the words of the fact, whatever day it was said.
   */
  readonly keepsPast?: true;
  /** Where the message `seq` was learned: its message source for the chat, the import's source for a history. */
  originOf(seq: number): SourceOrigin;
  /** The local day the message `seq` was said, when known. */
  dayOf(seq: number): string | undefined;
  /** Whether a fact the request showed may be updated or superseded by a fact said on `factDay`, while it is as it was shown (`shownVersion`). */
  targetable(note: Note, shownVersion: number | undefined, factDay: string | undefined): boolean;
  /** Whether `note` already rests on the very saying `quote` of `source`, which is no second saying. */
  alreadyCites(note: Note, source: string, quote: string): boolean;
}

/** What a batch's write did, in counts. */
export interface Wrote {
  added: number;
  reinforced: number;
  updated: number;
  superseded: number;
  /** Guesses a message on another day backed again, and the ones that mention made a stated fact. */
  corroborated: number;
  promoted: number;
  /** Guesses the second look was asked about, and the ones it refused. */
  judged: number;
  refusedGuess: number;
  stale: number;
  refused: number;
  full: number;
  dropped: SweepDrops;
  /** Details the person said, kept in their details, the ones their details could not keep now, and the ones they had taken out of Personal Info (their decision: dropped). */
  details: number;
  detailsFailed: number;
  detailsHeld: number;
  /** Facts dropped as they hold a value the person took out of Personal Info. */
  removed: number;
  none: number;
  untyped: number;
  malformed: number;
  /** 1 when the answer was not in the shape asked and its ops were read out of it all the same (`SweepAnswer.read`), and of those, 1 when it was lifted out of text that was not JSON all the way. */
  repaired: number;
  salvaged: number;
  /** 1 when the answer broke off (`SweepAnswer.cut`): the messages after its last whole op were left for the next sweep. */
  cut: number;
  /** Messages given up after a cut answer, because a batch of one still filled the answer: their facts are lost. */
  lost: number;
}

/** One call of the model: the text it answered, if it did, whether it was cut off, and whether the batch was abandoned (a turn started, other work came due). */
export interface StepCall {
  readonly text: string | undefined;
  readonly cut: string | undefined;
  readonly aborted: boolean;
  readonly provider: string | undefined;
}

/** Makes the reader's call of the model and counts its cost where the reader keeps its books. */
export type StepCaller = (request: {
  readonly system: string;
  readonly user: string;
  readonly maxTokens: number;
  readonly schema?: ResponseSchema;
}) => Promise<StepCall>;

/**
 * The model's answer to a batch: one call, and one more when the answer does not read (`askReadable`, the one retry rule). A call that failed outright,
 * or was cut by a turn, is not asked again. `may` is whether the reader's allowance covers one more call.
 */
export async function askBatch(call: StepCaller, may: () => boolean, request: SweepRequest, log: Log): Promise<SweepAnswer | "aborted" | "failed"> {
  let aborted = false;
  const run = await askReadable({
    call: async () => {
      const made = await call(request);
      aborted = made.aborted;
      // A reply cut at its limit is read as far as it is whole (`readCall`), so it is an answer that reads, not one to ask for again.
      return made.aborted ? undefined : { text: made.text, answered: made.cut !== undefined, partial: made.cut, costUsd: 0, provider: made.provider };
    },
    read: (answer) => readCall({ text: answer.text, cut: answer.partial }),
    may,
  });
  if (aborted) {
    return "aborted";
  }
  if (run.refused) {
    log("model.unreadable", { kind: "sweep", provider: run.answer?.provider, retried: run.calls > 1, recovered: run.value !== undefined });
  }
  return run.value ?? "failed";
}

/**
 * The second look at the guesses the answer holds, and only at those: a small call asks of each whether the person's words support it, and a guess
 * answered no is taken out of the answer. A call that fails or answers badly judges nothing and every guess stays; a plain fact is never in it. Each guess
 * is shown the message the check will cite: under `rule.findsQuote` (a deep import) the one that holds its quote (`quoteHolder`), so a guess the model put
 * on another message, or on one the batch does not hold, is judged against the words it rests on.
 */
export async function judgeGuesses(
  call: StepCaller,
  may: () => boolean,
  batch: Batch,
  answer: SweepAnswer,
  wrote: Wrote,
  rule: SweepRule = {},
): Promise<SweepAnswer | "aborted"> {
  const included = batch.request.included;
  const guesses = answer.ops.flatMap((op, index) => {
    if (op.op !== "add" || !isGuessOp(op)) {
      return [];
    }
    const seq = rule.findsQuote === true ? quoteHolder(op.seq, op.fact.quote, included) : op.seq;
    const message = included.find((each) => each.seq === seq);
    return message === undefined ? [] : [{ index, message: message.text, quote: op.fact.quote, text: op.fact.text }];
  });
  const request = judgeRequest(guesses);
  if (request === undefined || !may()) {
    return answer;
  }
  const made = await call(request);
  if (made.aborted) {
    return "aborted";
  }
  const verdicts = made.text === undefined ? undefined : readJudgement(made.text, request.judged);
  wrote.judged = verdicts === undefined ? 0 : request.judged;
  if (verdicts === undefined) {
    return answer;
  }
  const refused = new Set(
    guesses
      .slice(0, request.judged)
      .filter((_, at) => verdicts[at] === false)
      .map((each) => each.index),
  );
  wrote.refusedGuess = refused.size;
  return refused.size === 0 ? answer : { ...answer, ops: answer.ops.filter((_, index) => !refused.has(index)) };
}

/** What the checks and the writes of one answer need besides the answer: the store as it is now, and the person's setting. */
export interface WriteInput {
  readonly notes: SweepNotes;
  readonly host: StepHost;
  readonly batch: Batch;
  /** The messages of the batch as they are now. */
  readonly included: readonly SweepMessage[];
  /** The person's own words around the batch, which ground a subject its quote does not write (never a fact's source). */
  readonly conversation: readonly SweepMessage[];
  /** Every note as the store holds it now. */
  readonly view: readonly Note[];
  readonly leaveOut: readonly string[];
  readonly policy: WritePolicy;
  readonly wrote: Wrote;
}

/** The answer checked against the batch and the store, and what passed written under the policy; the counts moved into `wrote`. */
export async function writeAnswer(input: WriteInput, answer: SweepAnswer): Promise<void> {
  const { host, batch, view, wrote, policy } = input;
  const checked = checkSweep(
    answer.ops,
    input.included,
    { shown: batch.request.shown, near: batch.request.near, all: view.map(knownOf) },
    // `names` is what the request showed, so the check and the instruction agree on the subjects the call was told of
    {
      leaveOut: input.leaveOut,
      names: batch.request.names,
      held: view.flatMap((note) => note.about ?? []),
      typed: view.flatMap((note) => (note.sources ?? []).flatMap((source) => (source.quote === undefined ? [] : [source.quote]))),
      ...personOf(host.personName(), await host.ownNames?.()),
      // The chat sweep's words are checked as written, never turned into the third person by code (`keepFact` refuses a first person); an import's are not.
      ...(policy.by === "sylo" ? { gluedCodes: true as const, tokened: true as const } : {}),
      traits: true as const,
    },
    input.conversation,
    policy.findsQuote === true ? { findsQuote: true } : {},
  );
  wrote.dropped = checked.dropped;
  wrote.none = checked.none;
  wrote.untyped = checked.untyped;
  wrote.malformed = answer.malformed;
  noteRead(wrote, answer);
  // A number or code they asked to forget or take out in these messages is never written, as a note or a detail (`forgottenIn`): the local bench, 2026-11-23,
  // put a passport number in Personal Info after "take my passport number out of what you keep".
  const read = new Map([...input.conversation, ...input.batch.request.included].map((message) => [message.seq, message]));
  const forgotten = forgottenIn(
    [...read.values()]
      .filter((message) => message.from === "person")
      .sort((a, b) => a.seq - b.seq)
      .map((message) => message.text),
  );
  await applyChanges(input, withoutForgotten(await withoutRemoved(checked.changes, host, wrote), forgotten, wrote));
  if (policy.keepsDetails) {
    // A detail a later one of the batch replaces ("the old one is dead") is not put back (`latestDetails`).
    const details = latestDetails(checked.details, (seq) => read.get(seq)?.text).filter((one) => {
      const out = holdsForgotten(one.detail.value, forgotten);
      wrote.removed += out ? 1 : 0;
      return !out;
    });
    await keepDetails(host, details, wrote);
  }
}

/**
 * The changes without a fact that holds a value the person took out of Personal Info, in its words, its quote or the value it types: their decision, as a detail
 * held back is (`detailsHeld`), so neither a note nor a source of one is made of it. Counted in `wrote.removed`.
 */
async function withoutRemoved(changes: SweepChanges, host: StepHost, wrote: Wrote): Promise<SweepChanges> {
  const removed = await host.removed?.();
  if (removed === undefined || removed.none) {
    return changes;
  }
  const holds = (fact: SweptFact): Promise<boolean> => removed.holdsAny([fact.text, fact.quote, fact.value]);
  const kept = async <T extends { readonly fact: SweptFact }>(each: readonly T[]): Promise<T[]> => {
    const out: T[] = [];
    for (const one of each) {
      if (await holds(one.fact)) {
        wrote.removed += 1;
      } else {
        out.push(one);
      }
    }
    return out;
  };
  return {
    added: (await kept(changes.added.map((fact) => ({ fact })))).map((one) => one.fact),
    reinforced: await kept(changes.reinforced),
    updated: await kept(changes.updated),
    superseded: await kept(changes.superseded),
    corroborated: await kept(changes.corroborated),
  };
}

/** The changes without a fact whose words, quote or value hold a value they asked to forget (`forgottenIn`). Counted in `wrote.removed`. */
function withoutForgotten(changes: SweepChanges, forgotten: readonly string[], wrote: Wrote): SweepChanges {
  if (forgotten.length === 0) {
    return changes;
  }
  const keeps = (fact: SweptFact): boolean => {
    const out = [fact.text, fact.quote, fact.value].some((text) => holdsForgotten(text, forgotten));
    wrote.removed += out ? 1 : 0;
    return !out;
  };
  return {
    added: changes.added.filter(keeps),
    reinforced: changes.reinforced.filter((one) => keeps(one.fact)),
    updated: changes.updated.filter((one) => keeps(one.fact)),
    superseded: changes.superseded.filter((one) => keeps(one.fact)),
    corroborated: changes.corroborated.filter((one) => keeps(one.fact)),
  };
}

/** The changes written through the notes' own gate, each citing the source of its seq with its quote. */
async function applyChanges(input: WriteInput, changes: SweepChanges): Promise<void> {
  const live = new Map(input.view.map((note) => [note.id, note]));
  const writer = new Writer(input.notes, input.host, input.batch, live, input.wrote, input.policy);
  for (const fact of changes.added) {
    await writer.add(fact);
  }
  for (const { id, fact } of changes.reinforced) {
    await writer.reinforce(id, fact);
  }
  for (const { id, fact } of changes.updated) {
    await writer.update(id, fact);
  }
  for (const { id, fact } of changes.superseded) {
    await writer.supersede(id, fact);
  }
  for (const { id, fact } of changes.corroborated) {
    await writer.corroborate(id, fact);
  }
}

/**
 * The details the person said in these messages, into their details as `sylo details add` would (a detail said again is the same one). A detail the
 * store can't keep now (no keys, or busy) is not retried: it is the person's to say again, and no note is made of it either way.
 */
async function keepDetails(host: StepHost, found: readonly SweptDetail[], wrote: Wrote): Promise<void> {
  for (const { detail, says, quote } of found) {
    const kept = await host.keepDetail?.({ op: "put", detail }, { says, quotes: [quote] });
    if (kept?.ok === true) {
      wrote.details += 1;
    } else if (kept?.code === "taken_out") {
      wrote.detailsHeld += 1;
    } else {
      wrote.detailsFailed += 1;
    }
  }
}

/** Whether `day` (a fact's) is known and before `factDay`, the day a change of it was said. */
function saidLater(day: string | undefined, factDay: string | undefined): boolean {
  return day !== undefined && factDay !== undefined && day < factDay;
}

/** The writes of one batch's changes, counted into `wrote`, under one policy. A store that refuses a write loses that write alone. */
/** How long after a turn kept or changed a note the sweep leaves it to that turn (`Writer.#inTurnsHands`). */
const TURN_HANDS_MS = 10 * 60_000;

export class Writer {
  readonly #notes: SweepNotes;
  readonly #host: StepHost;
  readonly #batch: Batch;
  /** The notes as the request found them, each replaced by what this writer made of it, so a second saying of a note in one batch is made on its latest version. A correction or a supersede of it still waits on the version the request showed (`#target`). */
  readonly #live: Map<number, Note>;
  readonly #wrote: Wrote;
  readonly #policy: WritePolicy;
  #full: boolean = false;

  constructor(notes: SweepNotes, host: StepHost, batch: Batch, live: Map<number, Note>, wrote: Wrote, policy: WritePolicy) {
    this.#notes = notes;
    this.#host = host;
    this.#batch = batch;
    this.#live = live;
    this.#wrote = wrote;
    this.#policy = policy;
  }

  /**
   * A note a turn kept or changed in the last ten minutes is the turn's to settle, so the sweep makes no write on it but the privacy mark (which only goes up): a second writer there
   * moves its version under the turn's own edit. What the sweep would have filed waits for a later pass.
   */
  #inTurnsHands(note: Note): boolean {
    return (
      this.#policy.by === "sylo" && note.by === "sylo" && note.seq !== undefined && this.#host.now() - Math.max(note.at, note.changed ?? 0) < TURN_HANDS_MS
    );
  }

  /** The privacy mark alone, when the sweep raised it (privacy only goes up); nothing else is written. */
  async #raiseOnly(note: Note, raise: { readonly sensitive?: true; readonly judged?: true }, fact: SweptFact): Promise<void> {
    if (raise.sensitive === true) {
      await this.#edit(note, raise, fact);
    }
  }

  /** A fact the request showed, only while the policy lets it be changed and it is as it was shown. */
  #target(id: number, factDay: string | undefined): Note | undefined {
    const note = this.#live.get(id);
    if (note === undefined) {
      return undefined;
    }
    return this.#policy.targetable(note, this.#batch.versions.get(id), factDay) ? note : undefined;
  }

  /**
   * What a fact the person stated of themselves came to as a detail (rule 832), the one gate every write of a fact meets, an add, an update and a supersede alike:
   * `kept` in Personal Info (or `held` already: a second copy is no note), `taken_out` (their decision, not a failure: neither a detail nor a note), `failed` (the
   * keys are away, the store won't take it: the fact stays a note, as a sweep never loses what the person said), or `none` when it is no such fact.
   */
  async #ownDetail(fact: SweptFact): Promise<"kept" | "held" | "taken_out" | "failed" | "none"> {
    if (this.#host.keepDetail === undefined) {
      return "none";
    }
    const others = othersIn(this.#live.values());
    const detail = ownDetail(fact, others, this.#policy.detailTypes);
    if (detail === undefined) {
      return restatesHeld(fact, (await this.#host.ownDetails?.()) ?? [], others) ? "held" : "none";
    }
    const kept = await this.#host.keepDetail({ op: "put", detail });
    if (kept.ok) {
      this.#wrote.details += 1;
      return "kept";
    }
    if (kept.code === "taken_out") {
      this.#wrote.detailsHeld += 1;
      return "taken_out";
    }
    this.#wrote.detailsFailed += 1;
    return "failed";
  }

  /** A new fact, citing the message source of its seq with its quote; whether it was kept. */
  async add(fact: SweptFact): Promise<boolean> {
    // The person's own birthday and name have one place, Personal Info (rule 832): said so, the fact is a detail and no note.
    const own = await this.#ownDetail(fact);
    if (this.#isDetail(own)) {
      return own !== "taken_out";
    }
    return (await this.#keep(fact)) !== undefined;
  }

  /**
   * The chat sweep's fact through the one writer (`keepFact`): the person's own message it quotes is its source, in the one voice. "refused" for a fact the writer refuses, one that only
   * repeats a note, or a sentence an active write already kept from this very message (never a second voice for it).
   */
  #kept(fact: SweptFact): Kept | "refused" {
    const message = this.#batch.request.included.find((each) => each.seq === fact.seq);
    if (message === undefined || this.#writtenAlready(fact)) {
      return "refused";
    }
    const result = keepFact(
      { text: fact.text, quote: fact.quote, sensitive: fact.sensitive, importance: fact.importance },
      [{ seq: fact.seq, words: message.text, theirs: message.from === "person" && message.kind === undefined }],
      {
        leaveOut: [],
        live: [],
        vouched: fact.about.map((subject) => subject.name),
        around: this.#batch.request.included
          .filter((each) => each.from === "person")
          .map((each) => each.text)
          .join("\n"),
        ...personOf(this.#host.personName()),
      },
    );
    return "refused" in result || result.reinforces !== undefined ? "refused" : result.kept;
  }

  /** Whether a live note kept from message `fact.seq` rests on words that hold, or are held by, the words of `fact`: the same saying, kept once (never a second voice of it). */
  #writtenAlready(fact: SweptFact): boolean {
    const fold = (words: string): string => words.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ");
    const quote = fold(fact.quote);
    return [...this.#live.values()].some(
      (note) =>
        note.seq === fact.seq &&
        note.sources?.some((ref) => ref.quote !== undefined && (fold(ref.quote).includes(quote) || quote.includes(fold(ref.quote)))) === true,
    );
  }

  /** The one writer's fact for the chat sweep, and none for an import's replay. */
  #keptFor(fact: SweptFact): Kept | "refused" | undefined {
    return this.#policy.by === "sylo" ? this.#kept(fact) : undefined;
  }

  /** A new fact as `add` makes it; the note kept, or undefined when the store would not take it. */
  async #keep(fact: SweptFact): Promise<Note | undefined> {
    if (this.#full) {
      return undefined;
    }
    const kept = this.#keptFor(fact);
    if (kept === "refused") {
      this.#wrote.refused += 1;
      return undefined;
    }
    try {
      // The words kept are the one writer's (`keepFact`): the same voice as every other writer's, with the person as the token.
      const added = await this.#notes.add(kept === undefined ? fact.text : kept.text, this.#host.now(), {
        ...(kept === undefined ? {} : { kept }),
        // Only facts quoted from the messages the batch holds: the person's own chat for the sweep, an export's for a history.
        outside: this.#policy.outside,
        by: this.#policy.by,
        ...(this.#policy.from === undefined ? {} : { from: this.#policy.from }),
        ...(fact.about.length === 0 ? {} : { about: fact.about }),
        ...(fact.key === undefined || fact.value === undefined ? {} : { key: fact.key, value: fact.value }),
        ...(fact.sensitive ? { sensitive: true } : {}),
        judged: true,
        importance: fact.importance,
        confidence: fact.confidence,
        ...this.#tags(fact),
        sourceOrigin: this.#policy.originOf(fact.seq),
        quote: fact.quote,
      });
      this.#wrote.added += 1;
      return added;
    } catch (error) {
      if (error instanceof NotesFull) {
        this.#full = true;
        this.#wrote.full += 1;
      } else if (error instanceof NoteRefused) {
        this.#wrote.refused += 1;
      } else {
        throw error;
      }
      return undefined;
    }
  }

  async reinforce(id: number, fact: SweptFact): Promise<void> {
    const note = this.#live.get(id);
    if (note === undefined || note.faded === true) {
      return;
    }
    // A fact that already cites this very message was kept from it (by a turn, or by a sweep cut short that runs again): the message saying it
    // is no second saying.
    const { source } = await this.#host.sources.sourceFor(this.#policy.originOf(fact.seq), this.#host.now());
    // What the sweep's model is sure is sensitive marks a note a turn kept unmarked, whether or not this message is a second saying; a note the person wrote, or took the mark off, stays as they left it.
    const raise =
      fact.sensitive && note.sensitive !== true && note.by !== "you" && note.unmarked !== true ? { sensitive: true as const, judged: true as const } : {};
    // A note a turn kept from this message that says nothing the message does not is the person's own words once the sweep has read them: the turn's
    // notes reach Lately, the brief and recall only so (`Note.said`).
    const claim = this.#policy.said && this.#saidIn(note, fact) ? { said: true as const } : {};
    const moves = this.#policy.counts ? {} : { confidence: fact.confidence, ...movedDay(note, fact) };
    if (this.#inTurnsHands(note)) {
      await this.#raiseOnly(note, raise, fact);
      return;
    }
    if (this.#policy.alreadyCites(note, source, fact.quote)) {
      // A chat turn's note already says it, grounded in the person's words by the one writer, so the sweep adds no claim of its own. Privacy only goes up.
      const claimed = this.#policy.by === "sylo" ? {} : claim;
      if (raise.sensitive === true || claimed.said === true) {
        await this.#edit(note, { ...raise, ...claimed }, fact);
      }
      return;
    }
    // A repeat that names a last day for a fact that has one moves its day: it never gives a lasting fact an end.
    if (await this.#edit(note, { reinforce: true, ...moves, ...raise, ...claim }, fact)) {
      this.#wrote.reinforced += 1;
    }
  }

  /** Whether `note`, kept by a turn answering a message and not yet the person's words, holds only what the message `fact` rests on says. */
  #saidIn(note: Note, fact: SweptFact): boolean {
    const message = this.#batch.request.included.find((each) => each.seq === fact.seq);
    return note.by === "sylo" && note.said !== true && note.seq !== undefined && message !== undefined && holdsOnlyWhatSaid(note.text, message.text);
  }

  /**
   * A mention that backs a kept guess again makes it surer, once for each other day's message and never for the same message twice. A guess with enough
   * mentions on other days becomes a stated fact in plain words (`corroborated`). A sensitive fact, a fact the person wrote and one that faded are left as they are.
   */
  async corroborate(id: number, fact: SweptFact): Promise<void> {
    const note = this.#policy.counts ? this.#target(id, this.#policy.dayOf(fact.seq)) : this.#live.get(id);
    const message = this.#batch.request.included.find((each) => each.seq === fact.seq);
    if (
      note === undefined ||
      note.faded === true ||
      note.sensitive === true ||
      note.by !== "sylo" ||
      note.confidence === undefined ||
      !isGuess(note) ||
      message?.at === undefined
    ) {
      return;
    }
    if (this.#inTurnsHands(note)) {
      return;
    }
    const { source } = await this.#host.sources.sourceFor(this.#policy.originOf(fact.seq), this.#host.now());
    if (this.#policy.alreadyCites(note, source, fact.quote) || message.at < (note.lastSeen ?? note.changed ?? note.at) + CORROBORATE_GAP_MS) {
      return;
    }
    const { change, promoted } = this.#backing(note, note.confidence, source);
    if (await this.#edit(note, change, fact)) {
      this.#wrote.corroborated += 1;
      this.#wrote.promoted += promoted ? 1 : 0;
    }
  }

  /**
   * What backing a guess again changes: its confidence, and its words made plain when enough days back it. An import backing another import's guess only adds its
   * citation: the guess's words and confidence are its writer's (`importMove`).
   */
  #backing(note: Note, confidence: number, source: string): { readonly change: Parameters<SweepNotes["edit"]>[2]; readonly promoted: boolean } {
    if (this.#policy.by === "import" && importMove("corroborate", note, source) === "cite") {
      return { change: { reinforce: true }, promoted: false };
    }
    const next = surerWith({ text: note.text, confidence, seen: note.seen ?? 1 });
    const change = {
      reinforce: true as const,
      confidence: next.confidence,
      ...(next.text === undefined ? {} : { text: next.text, judged: true as const, ...(this.#policy.said ? { said: true as const } : {}) }),
    };
    return { change, promoted: next.text !== undefined };
  }

  async update(id: number, fact: SweptFact): Promise<void> {
    const note = this.#target(id, this.#policy.dayOf(fact.seq));
    if (note === undefined) {
      this.#wrote.stale += 1;
      return;
    }
    // The person's own birthday and name are never written into a note, whether the fact is new or a correction of a kept one (rule 832).
    if (this.#isDetail(await this.#ownDetail(fact))) {
      return;
    }
    // An import corrects the words of the facts it wrote; of another's it keeps its own fact and archives that one behind it (`importMove`). A later day's
    // change keeps the fact it changes as dated history (`keepsPast`), even one that only adds a detail: what it was on its day stays as it was.
    if (
      (this.#policy.by === "import" && importMove("update", note, await this.#sourceOf(fact)) === "replace") ||
      (this.#policy.keepsPast === true && saidLater(note.day, this.#policy.dayOf(fact.seq)))
    ) {
      if (await this.#replace(note, fact)) {
        this.#wrote.updated += 1;
      }
      return;
    }
    // A note a turn kept from this very message, or kept or changed in the last ten minutes, is left as it is, apart from the privacy mark (privacy only goes up).
    if (this.#inTurnsHands(note) || (this.#policy.by === "sylo" && this.#policy.alreadyCites(note, await this.#sourceOf(fact), fact.quote))) {
      if (
        fact.sensitive &&
        note.sensitive !== true &&
        note.by !== "you" &&
        note.unmarked !== true &&
        (await this.#edit(note, { sensitive: true, judged: true }, fact))
      ) {
        this.#wrote.updated += 1;
      }
      return;
    }
    const change = correction(note, fact, this.#tags(fact));
    if (await this.#edit(note, change, fact)) {
      this.#wrote.updated += 1;
    }
  }

  async supersede(id: number, fact: SweptFact): Promise<void> {
    const note = this.#target(id, this.#policy.dayOf(fact.seq));
    if (note === undefined) {
      this.#wrote.stale += 1;
      return;
    }
    if (this.#isDetail(await this.#ownDetail(fact)) || this.#inTurnsHands(note)) {
      return;
    }
    if (await this.#replace(note, fact)) {
      this.#wrote.superseded += 1;
    }
  }

  /** The source the message of `fact` is learned from. */
  async #sourceOf(fact: SweptFact): Promise<string> {
    return (await this.#host.sources.sourceFor(this.#policy.originOf(fact.seq), this.#host.now())).source;
  }

  /**
   * The new fact first: a store that cannot take it leaves the old one standing. The old one is then archived, not removed: it names its replacement
   * and the day it was replaced as the last it was current, so recall keeps it as history below the current one (rule 472). Whether both were written.
   */
  async #replace(note: Note, fact: SweptFact): Promise<boolean> {
    const added = await this.#keep(fact);
    if (added === undefined) {
      return false;
    }
    return this.#archive(note, added, this.#policy.dayOf(fact.seq));
  }

  /** Whether `own` (what `#ownDetail` made of a fact) means the fact is a detail's and so no note's. */
  #isDetail(own: "kept" | "held" | "taken_out" | "failed" | "none"): boolean {
    return own === "kept" || own === "held" || own === "taken_out";
  }

  /** The fact a newer one replaced, archived behind the fact that replaced it and dated by the day of the message that did; whether it was. */
  async #archive(note: Note, added: Note, day: string | undefined): Promise<boolean> {
    try {
      const edit = await this.#notes.edit(note.id, note.version, archivedBehind(note, added, day), this.#host.now(), this.#policy.by);
      if (edit.outcome !== "done") {
        this.#wrote.stale += 1;
        return false;
      }
      this.#live.set(note.id, edit.note);
      return true;
    } catch (error) {
      if (!(error instanceof NoteRefused)) {
        throw error;
      }
      this.#wrote.refused += 1;
      return false;
    }
  }

  /** The day the message of `fact` was written, in the person's own days, the kind of claim the model gave and a preference's trait: sealed in the fact, told to no client. */
  #tags(fact: SweptFact): {
    readonly day?: string;
    readonly claim?: ClaimType;
    readonly trait?: NoteTrait;
    readonly until?: string;
    readonly said?: true;
  } {
    const day = this.#policy.dayOf(fact.seq);
    return {
      // The words are the person's: the sweep keeps them from a quote of their own message (rule 491). A history's are an export's, and are not.
      ...(this.#policy.said ? { said: true as const } : {}),
      ...(day === undefined ? {} : { day }),
      ...(fact.claim === undefined ? {} : { claim: fact.claim }),
      // Only the checks put a trait on a fact (`CheckContext.traits`, the standing tastes), and only on a preference.
      ...(fact.trait === undefined ? {} : { trait: fact.trait }),
      ...(fact.until === undefined ? {} : { until: fact.until }),
    };
  }

  /** One edit of a fact that cites `fact`'s message and quote; whether it was made. */
  async #edit(note: Note, change: Parameters<SweepNotes["edit"]>[2], fact: SweptFact): Promise<boolean> {
    try {
      const { source } = await this.#host.sources.sourceFor(this.#policy.originOf(fact.seq), this.#host.now());
      const edit = await this.#notes.edit(note.id, note.version, { ...change, sources: [{ source, quote: fact.quote }] }, this.#host.now(), this.#policy.by);
      if (edit.outcome !== "done") {
        this.#wrote.stale += 1;
        return false;
      }
      this.#live.set(note.id, edit.note);
      return true;
    } catch (error) {
      if (!(error instanceof NoteRefused)) {
        throw error;
      }
      this.#wrote.refused += 1;
      return false;
    }
  }
}

/** The last day the model named for a fact, when the fact already has one: a repeat or a correction moves a day, and never gives a lasting fact an end. */
function movedDay(note: Pick<Note, "until">, fact: Pick<SweptFact, "until">): { readonly until?: string } {
  return note.until === undefined || fact.until === undefined ? {} : { until: fact.until };
}

/** What an answer that broke off covered of its batch: the messages before its last whole op (`taken`), or nothing (`taken` 0, and the batch the next try takes: half of it), or a batch of one given up (`lost`). */
export interface Covered {
  readonly taken: number;
  readonly next?: number;
  readonly lost?: true;
}

/**
 * The sweep's rule for an answer that broke off (`#coveredBy` of the sweep desk) as a pure function of the batch and the answer: the ops after the last whole one are
 * lost and that message's own may be only partly there, so the batch is covered up to before its message. When none is covered the next try takes half the batch,
 * until a batch of one is all that is left; that one is let go, because asking again gives the same answer.
 */
export function coveredOf(included: readonly SweepMessage[], answer: SweepAnswer): Covered {
  if (answer.cut !== true) {
    return { taken: included.length };
  }
  const seqs = new Set(included.map((message) => message.seq));
  const last = answer.ops.findLast((op) => op.op !== "none" && seqs.has(op.seq));
  const lastSeq = last === undefined || last.op === "none" ? undefined : last.seq;
  const before = lastSeq === undefined ? 0 : included.filter((message) => message.seq < lastSeq).length;
  if (before > 0) {
    return { taken: before };
  }
  return included.length <= 1 ? { taken: included.length, lost: true } : { taken: 0, next: Math.floor(included.length / 2) };
}

export function emptyWrote(): Wrote {
  return {
    added: 0,
    reinforced: 0,
    updated: 0,
    superseded: 0,
    corroborated: 0,
    promoted: 0,
    judged: 0,
    refusedGuess: 0,
    stale: 0,
    refused: 0,
    full: 0,
    dropped: { ...emptyDrops(), no_target: 0, mismatch: 0, duplicate: 0 },
    details: 0,
    detailsFailed: 0,
    detailsHeld: 0,
    removed: 0,
    none: 0,
    untyped: 0,
    malformed: 0,
    repaired: 0,
    salvaged: 0,
    cut: 0,
    lost: 0,
  };
}

/** What a reply cut off at its token limit had written, or none for a reply that ended or failed. */
export function partialOf(answer: { readonly text?: string; readonly answered?: true; readonly partial?: string }): string | undefined {
  return answer.text === undefined && answer.answered === true ? (answer.partial ?? "") : undefined;
}

/** The answer a call came to: read whole when it ended as it should, read as far as it is whole when it was cut off, none when it failed. */
export function readCall(call: { readonly text: string | undefined; readonly cut: string | undefined }): SweepAnswer | undefined {
  if (call.text !== undefined) {
    return readSweepAnswer(call.text);
  }
  return call.cut === undefined ? undefined : readSweepAnswer(call.cut, true);
}

/** How an answer was read, in the counts of the sweep's log. */
function noteRead(wrote: Wrote, answer: SweepAnswer): void {
  wrote.repaired = answer.read === undefined ? 0 : 1;
  wrote.salvaged = answer.read === "salvaged" ? 1 : 0;
  wrote.cut = answer.cut === true ? 1 : 0;
}

export function knownOf(note: Note): KnownFact {
  return {
    id: note.id,
    text: note.text,
    ...(note.about === undefined ? {} : { about: note.about }),
    ...(note.key === undefined || note.value === undefined ? {} : { key: note.key, value: note.value }),
    ...(note.sensitive === true ? { sensitive: true } : {}),
    ...(note.seq === undefined ? {} : { seq: note.seq }),
    ...(note.confidence === undefined ? {} : { confidence: note.confidence }),
  };
}

function personOf(name: string | undefined, also: readonly string[] = []): { readonly personName?: string; readonly personAlso?: readonly string[] } {
  return {
    ...(name === undefined || name.trim() === "" ? {} : { personName: name }),
    ...(also.length === 0 ? {} : { personAlso: also }),
  };
}

/**
 * What a request is told of the memory: the names of the subjects of the facts that are not sensitive, and the facts the call may change,
 * most weighty first. Never a sensitive fact or the subject only one names, a faded fact, or one the person wrote last (rule 472); the loop
 * leaves out of the request whatever is sensitive again, and tells new facts apart from all of them. `now` is the time the facts weigh as of.
 */
export function memoryOf(notes: readonly Note[], now: number): { readonly memory: SweepMemory } {
  const visible = notes.filter((note) => note.sensitive !== true && note.faded !== true);
  const changeable = visible.filter((note) => note.by !== "you" && note.importanceBy !== "you").sort((a, b) => salience(b, now) - salience(a, now));
  return { memory: { subjects: subjectsInUse(subjectsNamed(visible)), facts: changeable.map(knownOf) } };
}

export { MAX_NOTES };

/** How many messages of a batch the index is asked about, the most code points of each, and the most facts told in all. */
const NEAR_ASKED = 8;
const NEAR_POINTS = 600;
const NEAR_IDS = 20;

/**
 * The facts nearest the first few messages of a batch by meaning, one question for each so a long batch of many things is not blurred into one, taken in
 * turn so each message has its share: at most `NEAR_ASKED` messages of `NEAR_POINTS` code points, and `NEAR_IDS` facts in all. A question that throws asks nothing.
 */
export async function nearOf(
  ask: ((text: string, limit: number) => Promise<readonly number[]>) | undefined,
  messages: readonly SweepMessage[],
): Promise<readonly number[]> {
  if (ask === undefined) {
    return [];
  }
  const texts = messages
    .slice(0, NEAR_ASKED)
    .map((message) => [...bodyOf(message.text)].slice(0, NEAR_POINTS).join("").trim())
    .filter((text) => text !== "");
  const lists = await Promise.all(texts.map((text) => ask(text, NEAR_IDS).catch((): readonly number[] => [])));
  const taken = new Set<number>();
  for (let at = 0; taken.size < NEAR_IDS && lists.some((list) => at < list.length); at += 1) {
    for (const list of lists) {
      const id = list[at];
      if (id !== undefined && taken.size < NEAR_IDS) {
        taken.add(id);
      }
    }
  }
  return [...taken];
}
