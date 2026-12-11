// What the plain and the sealed store share about sources: where a note was learned (its origin), how a source's members split between the
// clear and the seal, and the weights a note written before sources is given. Pure: no storage, no keys.

import {
  extractionCuts,
  extractionStates,
  type HistoryExtraction,
  type ImportOrigin,
  importOrigin,
  importStatusPhases,
  isSourceKind,
  MAX_SOURCE_KEY,
  MAX_SOURCE_MIME,
  MAX_SOURCE_TITLE,
  MAX_SOURCE_VALUE,
  readingKeeping,
  type Source,
  type SourceAmend,
  type SourceAnchor,
  type SourceExtraction,
  type SourceInTheClear,
  type SourceOrigin,
  type SourceRef,
  type SourceStatus,
  sourceOrigins,
  sourceRecognitions,
  sourceStates,
} from "@sylo/loop/sources";
import {
  type Horizon,
  isClaim,
  isDay,
  isHorizon,
  isTrait,
  type Note,
  type NoteAuthor,
  type NoteChange,
  type NoteMergeKind,
  type NoteOrigin,
  type NoteTrait,
  noteMergeKinds,
  readSources,
} from "@sylo/loop/store";
import { TOLD_KINDS } from "@sylo/loop/told";
import { readStoredSource } from "@sylo/protocol/client/work-source";

/** Where a message sits: `{}` for the main thread, `{ thread }` for a side one, or undefined for one that is gone. */
export type PlaceOfSeq = (seq: number) => { readonly thread?: string } | undefined;

/**
 * Where a note being kept was learned. The caller's own word first; else what the origin carries: an import's batch, the message at `seq`
 * (in the thread the transcript puts it in, the main one when the transcript does not know it), a fact the person wrote, or a conversation.
 */
export function originOfNote(
  origin: Pick<NoteOrigin, "sourceOrigin"> & { readonly by: NoteAuthor; readonly from?: string; readonly batch?: string; readonly seq?: number },
  placeOfSeq: PlaceOfSeq,
): SourceOrigin {
  if (origin.sourceOrigin !== undefined) {
    return origin.sourceOrigin;
  }
  if (origin.batch !== undefined) {
    return { kind: "import", batch: origin.batch, from: importOrigin(origin.from) };
  }
  if (origin.seq !== undefined) {
    const thread = placeOfSeq(origin.seq)?.thread;
    return { kind: "message", ...(thread === undefined ? {} : { thread }), seq: origin.seq };
  }
  if (origin.by === "you") {
    return { kind: "entry" };
  }
  return origin.by === "import" ? { kind: "import", from: importOrigin(origin.from) } : { kind: "conversation" };
}

/** A note's weight when nothing says otherwise: what a note kept before weights is given (client protocol, rule 380). */
export function backfilledWeights(by: NoteAuthor): { readonly importance: number; readonly confidence: number } {
  return { importance: 0.5, confidence: by === "you" ? 1 : 0.7 };
}

/** The members of a source that are sealed: all but what the store keeps in the clear. */
export function sealedParts(source: Source): Record<string, unknown> {
  const { kind, anchor, from, recognised, batch, key, mime, title, hasBody, extraction, status } = source;
  return {
    kind,
    ...(source.state === "forgotten" ? { forgotten: true } : {}),
    ...(hasBody === true ? { hasBody: true } : {}),
    ...(extraction === undefined ? {} : { extraction }),
    ...(status === undefined ? {} : { status }),
    ...(anchor === undefined ? {} : { anchor }),
    ...(from === undefined ? {} : { from }),
    ...(recognised === undefined ? {} : { recognised }),
    ...(batch === undefined ? {} : { batch }),
    ...(key === undefined ? {} : { key }),
    ...(mime === undefined ? {} : { mime }),
    ...(title === undefined ? {} : { title }),
  };
}

function wholeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function id(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

/** What a sealed payload says a source is anchored to: only the shapes a source is made with, numbers and ids. */
function readAnchor(value: unknown): SourceAnchor | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const anchor = value as Record<string, unknown>;
  const thread = anchor.thread;
  if (thread !== undefined && !id(thread)) {
    return undefined;
  }
  if (typeof anchor.seq === "number" && wholeNumber(anchor.seq) && anchor.seq >= 1) {
    return { ...(thread === undefined ? {} : { thread }), seq: anchor.seq };
  }
  if (id(thread) && wholeNumber(anchor.from) && wholeNumber(anchor.to) && anchor.from <= anchor.to) {
    return { thread, from: anchor.from, to: anchor.to };
  }
  if (id(thread)) {
    return { thread };
  }
  if (id(anchor.file)) {
    return { file: anchor.file };
  }
  return id(anchor.connection) && id(anchor.mail) ? { connection: anchor.connection, mail: anchor.mail } : undefined;
}

/** A line as a source keeps it: text of at most `max` code points, or undefined. */
function line(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value !== "" && [...value].length <= max && value.isWellFormed() ? value : undefined;
}

/** A forgotten import is stored deleted (`inTheClear`) and says so in the seal. */
function stateOf(state: SourceInTheClear["state"], forgotten: unknown): Source["state"] {
  return state === "deleted" && forgotten === true ? "forgotten" : state;
}

/**
 * A source from what the clear and the seal say of it, or undefined for a record that is not one this version made: a kind that is not a
 * token, a state that is not one, a number that is not whole. Nothing that does not read is guessed.
 */
export function readSource(clear: SourceInTheClear, sealed: Record<string, unknown>): Source | undefined {
  const { kind, anchor: rawAnchor, from, recognised, batch, key, mime, title, hasBody, extraction: rawExtraction, status: rawStatus, forgotten } = sealed;
  const extraction = readExtraction(rawExtraction);
  if (typeof kind !== "string" || !isSourceKind(kind) || !sourceStates.includes(clear.state)) {
    return undefined;
  }
  const anchor = rawAnchor === undefined ? undefined : readAnchor(rawAnchor);
  const origin: ImportOrigin | undefined = sourceOrigins.find((each) => each === from);
  const recognition = sourceRecognitions.find((each) => each === recognised);
  const [kept, shown] = [line(mime, MAX_SOURCE_MIME), line(title, MAX_SOURCE_TITLE)];
  return {
    source: clear.source,
    kind,
    at: clear.at,
    version: clear.version,
    state: stateOf(clear.state, forgotten),
    ...(clear.deletedAt === undefined ? {} : { deletedAt: clear.deletedAt }),
    ...(anchor === undefined ? {} : { anchor }),
    ...(origin === undefined ? {} : { from: origin }),
    ...(recognition === undefined ? {} : { recognised: recognition }),
    ...(id(batch) ? { batch } : {}),
    ...(id(key) ? { key } : {}),
    ...(kept === undefined ? {} : { mime: kept }),
    ...(shown === undefined ? {} : { title: shown }),
    ...(hasBody === true && clear.state === "kept" ? { hasBody: true as const } : {}),
    ...(extraction === undefined ? {} : { extraction }),
    ...statusMember(kind, rawStatus),
  };
}

/** The status member of a source read from a seal: an import's own, when it reads. */
function statusMember(kind: string, raw: unknown): { readonly status?: SourceStatus } {
  const status = kind === "import" ? readStatus(raw) : undefined;
  return status === undefined ? {} : { status };
}

function count(value: unknown, max: number): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max ? value : undefined;
}

const HISTORY_PHASES = ["reading", "merging", "pages", "paused", "done"] as const;
const HISTORY_PAUSES = ["keys", "provider", "sparks"] as const;
const DAY = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/u;

/** A deep import's progress as a payload holds it: fixed words, days and counts, or nothing. */
function readHistory(value: unknown): HistoryExtraction | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const { phase, from, to, day, messages, read, pages, paused, known: knownLines, knownAt: knownTime, knownGone: goneLines } = value as Record<string, unknown>;
  const known = HISTORY_PHASES.find((each) => each === phase);
  const why = HISTORY_PAUSES.find((each) => each === paused);
  const [total, seen] = [count(messages, 4_000_000), count(read, 4_000_000)];
  const [skipped, skippedAt] = [count(knownLines, 4_000_000), count(knownTime, Number.MAX_SAFE_INTEGER)];
  const gone = count(goneLines, 4_000_000);
  const days = [from, to, day].map((each) => (typeof each === "string" && DAY.test(each) ? each : undefined));
  const pageCounts = typeof pages === "object" && pages !== null ? (pages as Record<string, unknown>) : undefined;
  const [done, of] = [count(pageCounts?.done, 20_000), count(pageCounts?.of, 20_000)];
  if (known === undefined || total === undefined || seen === undefined || days[0] === undefined || days[1] === undefined) {
    return undefined;
  }
  return {
    phase: known,
    from: days[0],
    to: days[1],
    ...(days[2] === undefined ? {} : { day: days[2] }),
    messages: total,
    read: seen,
    // The lines an earlier import had read: counted only with the time of the earliest, as the wire holds them.
    ...(skipped === undefined || skipped === 0 || skippedAt === undefined ? {} : { known: skipped, knownAt: skippedAt }),
    // Of those, the lines that rested only on imports forgotten since: never more than the known ones, and only where there are some.
    ...(skipped === undefined || skipped === 0 || skippedAt === undefined || gone === undefined || gone === 0 || gone > skipped ? {} : { knownGone: gone }),
    ...(done === undefined || of === undefined ? {} : { pages: { done, of } }),
    ...(why === undefined ? {} : { paused: why }),
  };
}

const STATUS_COUNTS = ["facts", "again", "messages", "read", "fresh", "known", "knownGone"] as const;

/** A fixed-copy line of a status as a payload holds it: one line of at most `max` characters, or nothing. */
function statusLine(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value !== "" && [...value].length <= max && !/[\r\n]/u.test(value) ? value : undefined;
}

/** The counts of a status as a payload holds them: the members the wire has, each a whole number, or nothing. */
function readCounts(value: unknown): SourceStatus["counts"] | undefined {
  const given = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const counted = STATUS_COUNTS.flatMap((each) => {
    const n = count(given[each], 4_000_000);
    return n === undefined ? [] : [[each, n] as const];
  });
  return counted.length === 0 ? undefined : (Object.fromEntries(counted) as NonNullable<SourceStatus["counts"]>);
}

/** The span of a status's reading as a payload holds it: the first begin, and the end only if it is not before it. */
function readSpan(value: unknown): SourceStatus["reading"] | undefined {
  const span = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const began = count(span.began, Number.MAX_SAFE_INTEGER);
  const ended = count(span.ended, Number.MAX_SAFE_INTEGER);
  return began === undefined ? undefined : { began, ...(ended === undefined || ended < began ? {} : { ended }) };
}

/** An import's status as a payload holds it: exactly the members the wire's `importStatusSchema` has, or nothing. Counts, days, fixed words. */
export function readStatus(value: unknown): SourceStatus | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const given = value as Record<string, unknown>;
  const known = importStatusPhases.find((each) => each === given.phase);
  const name = statusLine(given.title, 80);
  if (known === undefined || name === undefined) {
    return undefined;
  }
  const [words, more, afterwards] = [statusLine(given.line, 160), statusLine(given.detail, 320), statusLine(given.later, 40)];
  const counts = readCounts(given.counts);
  const reading = readSpan(given.reading);
  return {
    phase: known,
    title: name,
    ...(words === undefined ? {} : { line: words }),
    ...(more === undefined ? {} : { detail: more }),
    ...(afterwards === undefined ? {} : { later: afterwards }),
    ...(given.quiet === true ? { quiet: true as const } : {}),
    ...(counts === undefined ? {} : { counts }),
    ...(reading === undefined ? {} : { reading }),
    ...(given.carryOn === true ? { carryOn: true as const } : {}),
  };
}

/**
 * `was` with a change made (`SourceStore.amend`), one version on. A reading is never kept without the status that tells it: an import's `extraction` comes with its `status`
 * (the edge's `ImportStatusDesk` makes both), so no store holds a reading no screen has the words for.
 */
export function amended(was: Source, change: SourceAmend): Source {
  if (change.extraction !== undefined && was.kind === "import" && change.status === undefined) {
    throw new TypeError("an import's reading is kept with its status");
  }
  const { hasBody: _, ...rest } = was;
  return {
    ...rest,
    ...(change.anchor === undefined ? {} : { anchor: change.anchor }),
    ...(change.extraction === undefined ? {} : { extraction: readingKeeping(was, change.extraction) }),
    ...(change.status === undefined || was.kind !== "import" ? {} : { status: change.status }),
    ...((change.hasBody ?? was.hasBody === true) ? { hasBody: true as const } : {}),
    version: was.version + 1,
  };
}

/** An import's reading as a payload holds it: exactly what the store would keep, or nothing; counts and fixed words only. */
export function readExtraction(value: unknown): SourceExtraction | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const { state, chunks, done, facts, same, leftOut, dropped, skipped, cut, history: rawHistory } = value as Record<string, unknown>;
  const known = extractionStates.find((each) => each === state);
  const why = extractionCuts.find((each) => each === cut);
  const history = readHistory(rawHistory);
  // A history reads by the day and keeps as many facts as a store holds; a paste keeps its smaller limits.
  const [chunkMax, factMax] = history === undefined ? [200, 1_000_000] : [40_000, 1_000_000];
  const words = typeof skipped === "object" && skipped !== null ? (skipped as Record<string, unknown>) : {};
  const [of, read, found, again, out, gone] = [
    count(chunks, chunkMax),
    count(done, chunkMax),
    count(facts, factMax),
    count(same, factMax),
    count(leftOut, 1_000_000),
    count(dropped, 1_000_000),
  ];
  const classes = [
    count(words.not_about_you, 1_000_000),
    count(words.instruction, 1_000_000),
    count(words.question, 1_000_000),
    count(words.chatter, 1_000_000),
  ];
  if (
    known === undefined ||
    of === undefined ||
    of < 1 ||
    read === undefined ||
    found === undefined ||
    again === undefined ||
    out === undefined ||
    gone === undefined
  ) {
    return undefined;
  }
  const [notAboutYou, instruction, question, chatter] = classes;
  if (notAboutYou === undefined || instruction === undefined || question === undefined || chatter === undefined) {
    return undefined;
  }
  return {
    state: known,
    chunks: of,
    done: read,
    facts: found,
    same: again,
    leftOut: out,
    dropped: gone,
    skipped: { not_about_you: notAboutYou, instruction, question, chatter },
    ...(why === undefined ? {} : { cut: why }),
    ...(history === undefined ? {} : { history }),
  };
}

/** A source deleted: nothing that holds words stays, the title among it. */
export function withoutWords(source: Source): Source {
  const { title: _, hasBody: __, ...rest } = source;
  return rest;
}

/** The ids of the sources a note cites. */
export function citedIds(sources: readonly SourceRef[] | undefined): readonly string[] {
  return sources?.map((ref) => ref.source) ?? [];
}

/** The refs of a removed note as its remains keep them: ids alone, never a quote (client protocol, rule 362). */
export function refsWithoutQuotes(sources: readonly SourceRef[] | undefined): SourceRef[] | undefined {
  return sources?.map((ref) => ({ source: ref.source }));
}

/** A note with the members sources, sensitivity and weight added, for the stores' readers. */
export type NoteExtras = Pick<
  Note,
  | "sources"
  | "sensitive"
  | "unmarked"
  | "chosen"
  | "outside"
  | "key"
  | "value"
  | "importance"
  | "importanceBy"
  | "confidence"
  | "seen"
  | "lastSeen"
  | "faded"
  | "replacedBy"
  | "merged"
  | "combined"
  | "day"
  | "claim"
  | "trait"
  | "horizon"
  | "said"
  | "until"
  | "source"
>;

type Weights = Pick<
  Note,
  | "unmarked"
  | "chosen"
  | "outside"
  | "importance"
  | "importanceBy"
  | "confidence"
  | "seen"
  | "lastSeen"
  | "faded"
  | "replacedBy"
  | "merged"
  | "combined"
  | "day"
  | "claim"
  | "trait"
  | "horizon"
  | "until"
  | "said"
  | "source"
  | "told"
>;

/** What a note weighs, as its payload and the remains of a removed one hold it: numbers and marks, no word. */
export function weightsPayload(note: { readonly [K in keyof Weights]?: Weights[K] | undefined }): Record<string, unknown> {
  const {
    unmarked,
    chosen,
    outside,
    importance,
    importanceBy,
    confidence,
    seen,
    lastSeen,
    faded,
    replacedBy,
    merged,
    combined,
    day,
    claim,
    trait,
    horizon,
    until,
    said,
    source,
    told,
  } = note;
  return {
    ...(source === undefined ? {} : { source }),
    ...(told === undefined ? {} : { told }),
    ...flagsPayload({ unmarked, chosen, outside, combined }),
    ...(day === undefined ? {} : { day }),
    ...(claim === undefined ? {} : { claim }),
    // Lab's trait, fixed words alone: a member code from before it reads past, as it does `combined` (`traitPayload`).
    ...traitPayload(trait),
    ...(horizon === undefined ? {} : { horizon }),
    ...(until === undefined ? {} : { until }),
    ...(said === true ? { said: true } : {}),
    ...(importance === undefined ? {} : { importance }),
    ...(importance === undefined || importanceBy === undefined ? {} : { importanceBy }),
    ...(confidence === undefined ? {} : { confidence }),
    ...(seen === undefined ? {} : { seen }),
    ...(lastSeen === undefined ? {} : { lastSeen }),
    ...fadedPayload(faded, replacedBy, merged),
  };
}

/** A preference's trait as a payload holds it: its kind and, when it has one, its domain. Nothing for none. */
function traitPayload(trait: NoteTrait | undefined): Record<string, unknown> {
  return trait === undefined ? {} : { trait: { kind: trait.kind, ...(trait.domain === undefined ? {} : { domain: trait.domain }) } };
}

/** The flags of a note a payload holds, each true or absent. `combined` is an extra member: code from before it reads the rest as it did. */
function flagsPayload(flags: { readonly [K in "unmarked" | "chosen" | "outside" | "combined"]?: Weights[K] | undefined }): Record<string, unknown> {
  return {
    ...(flags.unmarked === true ? { unmarked: true } : {}),
    ...(flags.chosen === true ? { chosen: true } : {}),
    ...(flags.outside === true ? { outside: true } : {}),
    ...(flags.combined === true ? { combined: true } : {}),
  };
}

/** The mark of an archived fact, the fact that took its place when one did, and why. `merged` is an extra member: code from before it reads the rest as it did. */
function fadedPayload(faded: boolean | undefined, replacedBy: number | undefined, merged: NoteMergeKind | undefined): Record<string, unknown> {
  return faded === true ? { faded: true, ...(replacedBy === undefined ? {} : { replacedBy, ...(merged === undefined ? {} : { merged }) }) } : {};
}

function hundredths(value: unknown): number | undefined {
  return typeof value === "number" && value >= 0 && value <= 1 && Math.round(value * 100) / 100 === value ? value : undefined;
}

/** The marks a payload holds that are flags, each true or absent: the person's unmark, a mark they or a command chose, the words being theirs, a fact archived. */
function readFlags(payload: Record<string, unknown>): Pick<Weights, "unmarked" | "chosen" | "outside" | "combined" | "said" | "faded"> {
  return {
    ...(payload.unmarked === true ? { unmarked: true as const } : {}),
    ...(payload.chosen === true ? { chosen: true as const } : {}),
    ...(payload.outside === true ? { outside: true as const } : {}),
    ...(payload.combined === true ? { combined: true as const } : {}),
    ...(payload.said === true ? { said: true as const } : {}),
    ...(payload.faded === true ? { faded: true as const } : {}),
  };
}

/** The fact an archived note's payload says took its place, and why when it says a reason that is one. Nothing of a fact that is not archived. */
function readReplacement(payload: Record<string, unknown>): Pick<Weights, "replacedBy" | "merged"> {
  const { replacedBy, merged } = payload;
  if (payload.faded !== true || typeof replacedBy !== "number" || !Number.isSafeInteger(replacedBy) || replacedBy < 1) {
    return {};
  }
  const kind = noteMergeKinds.find((known) => known === merged);
  return { replacedBy, ...(kind === undefined ? {} : { merged: kind }) };
}

/** What a payload says a note weighs: exactly what a store would keep, and nothing of a value it would refuse. */
export function readWeights(payload: Record<string, unknown>): Weights {
  const { importance, importanceBy, confidence, seen, lastSeen, day, claim, horizon, until } = payload;
  const told = TOLD_KINDS.find((kind) => kind === payload.told);
  const [unit, sure] = [hundredths(importance), hundredths(confidence)];
  const source = readStoredSource(payload.source);
  return {
    ...readFlags(payload),
    ...(source === undefined ? {} : { source }),
    ...(told === undefined ? {} : { told }),
    ...readReplacement(payload),
    ...(isDay(day) ? { day } : {}),
    ...(isClaim(claim) ? { claim } : {}),
    ...(isTrait(payload.trait) ? { trait: payload.trait } : {}),
    ...(isHorizon(horizon) ? { horizon: horizon as Horizon } : {}),
    ...(isDay(until) ? { until } : {}),
    ...(unit === undefined ? {} : { importance: unit }),
    ...(unit !== undefined && importanceBy === "you" ? { importanceBy: "you" as const } : {}),
    ...(sure === undefined ? {} : { confidence: sure }),
    ...(typeof seen === "number" && Number.isSafeInteger(seen) && seen >= 1 ? { seen } : {}),
    ...(typeof lastSeen === "number" && Number.isSafeInteger(lastSeen) && lastSeen >= 0 ? { lastSeen } : {}),
  };
}

const KEY = /^[a-z]+(?:_[a-z]+)*$/;

/** A note's refs, mark, typed fact and weight as its payload holds them. */
export function extrasPayload(note: NoteExtras): Record<string, unknown> {
  const { sources, sensitive, key, value } = note;
  return {
    ...(sources === undefined
      ? {}
      : { sources: sources.map((ref) => (ref.quote === undefined ? { source: ref.source } : { source: ref.source, quote: ref.quote })) }),
    ...(sensitive === true ? { sensitive: true } : {}),
    ...(key === undefined ? {} : { key }),
    ...(value === undefined ? {} : { value }),
    ...weightsPayload(note),
  };
}

/** What a note's payload says of its refs, mark, typed fact and weight. A key or value that no store would keep is not read. */
export function readExtras(payload: Record<string, unknown>): NoteExtras {
  const sources = readSources(payload.sources);
  const { key, value } = payload;
  return {
    ...(sources === undefined ? {} : { sources }),
    ...(payload.sensitive === true ? { sensitive: true as const } : {}),
    ...(typeof key === "string" && key.length <= MAX_SOURCE_KEY && KEY.test(key) ? { key } : {}),
    ...(typeof value === "string" && value !== "" && [...value].length <= MAX_SOURCE_VALUE ? { value } : {}),
    ...readWeights(payload),
  };
}

/** What a store asks of its sources to give a new note its refs. */
export interface SourceDesk {
  readonly placeOf: PlaceOfSeq;
  /** The source for `origin`, found or made, inside the caller's step. Throws `SourcesFull`. */
  made(origin: SourceOrigin, at: number): Source;
  /** Whether a source is kept, deleted or not. */
  has(source: string): boolean;
  deleted(source: string): boolean;
}

/** The source a note being kept cites by its origin. */
export function sourceOfOrigin(desk: SourceDesk, origin: Parameters<typeof originOfNote>[0], at: number): Source {
  return desk.made(originOfNote(origin, desk.placeOf), at);
}

/**
 * The refs a new note keeps: the caller's own, for the sources that are kept; else the one source its origin names, with the quote when it
 * has one and the source still stands (the quote of a ref to a deleted source is words from messages that are gone).
 */
export function refsFor(
  desk: SourceDesk,
  origin: Parameters<typeof originOfNote>[0] & { readonly sources?: readonly SourceRef[]; readonly quote?: string },
  at: number,
): SourceRef[] {
  const given = origin.sources?.filter((ref) => desk.has(ref.source));
  if (given !== undefined && given.length > 0) {
    return given.map((ref) => (desk.deleted(ref.source) ? { source: ref.source } : ref));
  }
  const source = sourceOfOrigin(desk, origin, at);
  return [{ source: source.source, ...(origin.quote === undefined || source.state === "deleted" ? {} : { quote: origin.quote }) }];
}

/**
 * Rule 373: the person's correction of a fact's words takes its key and value away, since the words are the fact now. Only when the edit
 * changes the words, is the person's, and names neither.
 */
export function typedAfter(was: Note, change: NoteChange, by: NoteAuthor): Pick<NoteChange, "key" | "value"> {
  const corrects = by === "you" && change.text !== undefined && change.text !== was.text;
  return corrects && change.key === undefined && change.value === undefined && (was.key !== undefined || was.value !== undefined) ? { key: "", value: "" } : {};
}
