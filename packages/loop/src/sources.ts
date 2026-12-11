// Where a fact was learned. A source is one record per origin: an import's batch, a message of the person's, a conversation (a run's or a stretch
// of a thread), a file, a mail, or a fact the person typed. A fact (a note) carries one to eight refs to sources, the first being where it
// was first learned; a source outlives what it points at, and says it was deleted when the words behind it are erased.
//
// Pure and portable: the model, the checks, the merge of refs, what an erasure leaves, the backfill plan and the contract of a source store,
// whose two implementations (plain and sealed) live in the edge Worker. A source's id is random, made from a source of randomness the caller
// passes, and never derived from anything it points at.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { importStatus } from "./import-status.ts";
import type { ReciteDone, RecitePlan } from "./recite.ts";

// ── The protocol owns these numbers and words. They are here until `@sylo/protocol/client/frames` exports them: swap this block for imports. ──
export const MAX_SOURCE_REFS = 8;
export const MAX_QUOTE = 200;
export const MAX_SOURCES = 4000;
export const MAX_SOURCE_KEY = 48;
export const MAX_SOURCE_VALUE = 200;
export const MAX_SOURCE_MIME = 100;
export const MAX_SOURCE_TITLE = 120;
export const knownSourceKinds = ["import", "message", "conversation", "file", "email", "entry", "document", "photo", "audio", "link", "calendar"] as const;
export const sourceStates = ["kept", "deleted", "forgotten"] as const;
export const sourceOrigins = ["chatgpt", "claude", "gemini", "meta", "muse", "file", "unknown"] as const;
export const sourceRecognitions = ["sure", "asked"] as const;
// ── End of the protocol's block. ──

/**
 * What a source is, as a lower-case token: open-ended, so a kind a later version adds is kept, listed and planned over like any other, and no
 * check refuses or drops one it does not know. `knownSourceKinds` are the ones this version names.
 */
export type SourceKind = string;
export type KnownSourceKind = (typeof knownSourceKinds)[number];
export type SourceState = (typeof sourceStates)[number];
export type ImportOrigin = (typeof sourceOrigins)[number];
export type ImportRecognition = (typeof sourceRecognitions)[number];

/** A source kind's shape: a lower-case word of at most 24 characters. `attachment` is reserved and not modelled here. */
const SOURCE_KIND = /^[a-z][a-z0-9_]{0,23}$/;

/** Whether `kind` is shaped as a source kind. A kind that is not one of `knownSourceKinds` is still a kind. */
export function isSourceKind(kind: string): boolean {
  return SOURCE_KIND.test(kind);
}

/** A source's id: sixteen random bytes in base64url. */
const SOURCE_ID = /^[A-Za-z0-9_-]{22}$/;
/** An import's batch, as a note carries it: an id the device made. */
const BATCH = /^[A-Za-z0-9_-]{1,64}$/;
/** What a quote never holds: a line break of any kind or any other control character. A quote is one line of the person's words. */
const NOT_ONE_LINE = /[\p{Cc}\u2028\u2029]/u;

/** Whether `id` is shaped as a source's id: what a store looks for, never content. */
export function isSourceId(id: string): boolean {
  return SOURCE_ID.test(id);
}

/** A source of randomness: `length` random bytes. A caller passes one (`crypto.getRandomValues` on a Worker); a test passes a counter. */
export type RandomBytes = (length: number) => Uint8Array;

/** A new source's id: 22 characters of base64url from sixteen random bytes, never from content. */
export function newSourceId(random: RandomBytes): string {
  return encodeBase64url(random(16));
}

/**
 * Where a source can be opened to: a message, a stretch of a thread, a thread alone (a conversation made before its stretch is known: an
 * addition to the protocol's two variants), a file or a mail. Numbers and ids only, never words.
 */
export type SourceAnchor =
  | { readonly thread?: string; readonly seq: number }
  | { readonly thread: string; readonly from: number; readonly to: number }
  | { readonly thread: string }
  | { readonly file: string }
  | { readonly connection: string; readonly mail: string };

/**
 * One source as a store keeps it, without its count of facts, which is never kept: the caller counts the kept notes that cite it. In the
 * clear at the store: `source`, `at`, `version`, `state` and `deletedAt`, and nothing else. Sealed: `kind`, `anchor`, `from`, `recognised`,
 * `batch`, `key`, `mime`, `title` and a body. Content: `title`.
 */
export interface Source {
  /** 22 random base64url characters. */
  readonly source: string;
  readonly kind: SourceKind;
  /** When it was made: the first fact that cited it, or the import's own time. */
  readonly at: number;
  /** 1 when made, and one more with each change: what a write is asked to match. */
  readonly version: number;
  readonly state: SourceState;
  /** When it was deleted or forgotten; only on a deleted or forgotten source. */
  readonly deletedAt?: number;
  readonly anchor?: SourceAnchor;
  /** An import's origin, which may be unknown. */
  readonly from?: ImportOrigin;
  /** How the app classified an import's paste. */
  readonly recognised?: ImportRecognition;
  /** The id the device gave the import, so the notes of one batch brought in by several calls share one source. Only on an import. */
  readonly batch?: string;
  /** The id a kind other than an import has for what it points at (a document's, a link's), so a second fact citing it finds this source. */
  readonly key?: string;
  /** What a file-like source is, as a media type: one line of at most `MAX_SOURCE_MIME` code points. */
  readonly mime?: string;
  /** What the person or the source calls it: one line of at most `MAX_SOURCE_TITLE` code points. */
  readonly title?: string;
  /** An import that keeps its pasted words (client protocol, rule 461); the words themselves are the store's, apart from the record. */
  readonly hasBody?: true;
  /** How far the server's reading of an import has come (rule 459): counts and a state, never a word. */
  readonly extraction?: SourceExtraction;
  /**
   * How an import stands, as the server says it once (client protocol, change `import_status`): written only by the edge's `ImportStatusDesk`, in the same step as the
   * reading it follows, and read by every screen, the Journal's line and Sylo's end message. Only on an import. Fixed copy made from counts, days and the origin.
   */
  readonly status?: SourceStatus;
}

export const importStatusPhases = [
  "reading",
  "paused",
  "stopped",
  "failed",
  "forgetting",
  "brought",
  "nothing_new",
  "in_forgotten",
  "none_kept",
  "already_there",
  "not_about_you",
  "forgotten",
] as const;

/** The wire's `importStatusSchema`, as a source keeps it: the same members, so a source's status is sent as it is. */
export interface SourceStatus {
  readonly phase: (typeof importStatusPhases)[number];
  readonly title: string;
  readonly line?: string;
  readonly detail?: string;
  readonly later?: string;
  readonly quiet?: true;
  readonly counts?: {
    readonly facts?: number;
    readonly again?: number;
    readonly messages?: number;
    readonly read?: number;
    readonly fresh?: number;
    readonly known?: number;
    readonly knownGone?: number;
  };
  readonly reading?: { readonly began: number; readonly ended?: number };
  readonly carryOn?: true;
}

export const extractionStates = ["reading", "done", "stopped"] as const;
export const extractionCuts = ["spend", "calls", "person", "keys", "failed"] as const;

/** The reading of an import as its source carries it (client protocol, rule 459): the wire's `extraction`. */
export interface SourceExtraction {
  readonly state: (typeof extractionStates)[number];
  readonly chunks: number;
  readonly done: number;
  readonly facts: number;
  readonly same: number;
  readonly leftOut: number;
  readonly dropped: number;
  readonly skipped: { readonly not_about_you: number; readonly instruction: number; readonly question: number; readonly chatter: number };
  readonly cut?: (typeof extractionCuts)[number];
  /** A deep import's own progress (client protocol, change `history_import`): the day it has reached, the pages it writes, why it waits. Counts and days only. */
  readonly history?: HistoryExtraction;
}

/** Where a deep import's reading is: the wire's `extraction.history`. */
export interface HistoryExtraction {
  readonly phase: "reading" | "merging" | "pages" | "paused" | "done";
  readonly from: string;
  readonly to: string;
  readonly day?: string;
  readonly messages: number;
  readonly read: number;
  /** Capability `import_known`: how many of the messages an earlier import had already read (they count in `read`), and the earliest time one was brought in; `knownAt` exactly when `known > 0`. */
  readonly known?: number;
  readonly knownAt?: number;
  /**
   * Capability `import_forgotten`: how many of the `known` lines rested only on imports since forgotten (`0 < knownGone <= known`); absent when none. Written by the store
   * when it forgets an import, never by the reading.
   */
  readonly knownGone?: number;
  readonly pages?: { readonly done: number; readonly of: number };
  readonly paused?: "keys" | "provider" | "sparks";
}

/** A source with the count of kept notes that cite it, which the caller computes from the notes each time. */
export interface CountedSource extends Source {
  readonly facts: number;
}

/** A source with `facts` kept notes citing it. */
export function countedSource(source: Source, facts: number): CountedSource {
  return { ...source, facts };
}

/** A fact's reference to a source: which, and the exact words it rests on when it has them. Content: `quote`. */
export interface SourceRef {
  readonly source: string;
  /** The person's own words, at most `MAX_QUOTE` code points, one line. Stripped when the source is deleted. */
  readonly quote?: string;
}

/** Why a ref, or the refs of a fact, are refused: a fixed word for each limit. */
export const sourceRefusals = [
  "sources_malformed",
  "sources_empty",
  "sources_too_many",
  "sources_twice",
  "source_id",
  "quote_too_long",
  "quote_not_one_line",
  "quote_not_text",
] as const;
export type SourceRefusal = (typeof sourceRefusals)[number];

/** What was handed in is outside what refs hold. Its words are the code alone: nothing of a quote is in them. */
export class SourceRefused extends Error {
  readonly code: SourceRefusal;

  constructor(code: SourceRefusal) {
    super(`a source ref was refused: ${code}`);
    this.name = "SourceRefused";
    this.code = code;
  }
}

function codePoints(text: string): number {
  let length = 0;
  for (const _ of text) {
    length += 1;
  }
  return length;
}

/** What a check keeps of a value, or the fixed word for the limit it breaks: a check that never throws, for a caller with its own errors. */
export type Inspected<T> = { readonly kept: T } | { readonly refused: SourceRefusal };

/**
 * A text without the format characters (Unicode category `Cf`: a bidi control, a zero-width space, a soft hyphen, a byte order mark, a language
 * tag) a quote, a title or a value may not hold, but for the joiners U+200C and U+200D that emoji and some scripts need (rule 361).
 */
export function withoutFormatCharacters(text: string): string {
  return text.replace(/(?![\u200C\u200D])\p{Cf}/gu, "");
}

function inspectQuote(quote: string): Inspected<string> {
  const trimmed = withoutFormatCharacters(quote).trim();
  if (codePoints(trimmed) > MAX_QUOTE) {
    return { refused: "quote_too_long" };
  }
  if (NOT_ONE_LINE.test(trimmed)) {
    return { refused: "quote_not_one_line" };
  }
  return trimmed.isWellFormed() ? { kept: trimmed } : { refused: "quote_not_text" };
}

/**
 * One ref as a store keeps it: a source id of the right shape, and a quote trimmed, of at most `MAX_QUOTE` code points, one line without a
 * control character, and text throughout; an empty quote is none. Members other than these two are dropped.
 */
export function inspectRef(ref: unknown): Inspected<SourceRef> {
  const { source, quote } = (typeof ref === "object" && ref !== null ? ref : {}) as { readonly source?: unknown; readonly quote?: unknown };
  if (typeof source !== "string") {
    return { refused: "sources_malformed" };
  }
  if (!SOURCE_ID.test(source)) {
    return { refused: "source_id" };
  }
  if (quote === undefined) {
    return { kept: { source } };
  }
  if (typeof quote !== "string") {
    return { refused: "sources_malformed" };
  }
  const checked = inspectQuote(quote);
  if ("refused" in checked) {
    return checked;
  }
  return { kept: checked.kept === "" ? { source } : { source, quote: checked.kept } };
}

/**
 * A fact's refs as a store keeps them: 1 to `MAX_SOURCE_REFS`, each as `inspectRef` keeps it, none twice by source, in the order given, so
 * the first stays first. A value that isn't a list of refs, or has a hole, is refused as malformed.
 */
export function inspectRefs(refs: unknown): Inspected<SourceRef[]> {
  if (!Array.isArray(refs)) {
    return { refused: "sources_malformed" };
  }
  if (refs.length === 0) {
    return { refused: "sources_empty" };
  }
  if (refs.length > MAX_SOURCE_REFS) {
    return { refused: "sources_too_many" };
  }
  const seen = new Set<string>();
  const kept: SourceRef[] = [];
  // Every place by its index, a hole's too: a hole would seal as `null`, and an iterator could hand this check other refs than the list holds.
  for (let index = 0; index < refs.length; index++) {
    const checked = inspectRef(refs[index]);
    if ("refused" in checked) {
      return checked;
    }
    if (seen.has(checked.kept.source)) {
      return { refused: "sources_twice" };
    }
    seen.add(checked.kept.source);
    kept.push(checked.kept);
  }
  return { kept };
}

/** `inspectRef`, throwing `SourceRefused` for a ref outside the limits. */
export function checkedRef(ref: unknown): SourceRef {
  const checked = inspectRef(ref);
  if ("refused" in checked) {
    throw new SourceRefused(checked.refused);
  }
  return checked.kept;
}

/** `inspectRefs`, throwing `SourceRefused` for refs outside the limits. */
export function checkedRefs(refs: unknown): SourceRef[] {
  const checked = inspectRefs(refs);
  if ("refused" in checked) {
    throw new SourceRefused(checked.refused);
  }
  return checked.kept;
}

/** What a kept payload says a fact's refs are: exactly what `checkedRefs` would keep, or undefined for none or for a value it would refuse. */
export function readRefs(value: unknown): SourceRef[] | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  const checked = inspectRefs(value);
  return "kept" in checked ? checked.kept : undefined;
}

/**
 * A fact's refs once another is added: a ref to a source it has already keeps its place (and takes the added quote when it had none); a
 * ref to a new source goes last. Past `MAX_SOURCE_REFS` the oldest after the first are dropped, since the first is where it was first learned.
 * `existing` is a fact's kept refs and `added` has been through `checkedRefs`.
 */
export function mergeRefs(existing: readonly SourceRef[] | undefined, added: readonly SourceRef[]): SourceRef[] {
  const merged = [...(existing ?? [])];
  for (const ref of added) {
    const at = merged.findIndex((each) => each.source === ref.source);
    if (at < 0) {
      merged.push(ref);
    } else if (ref.quote !== undefined && merged[at]?.quote === undefined) {
      merged[at] = ref;
    }
  }
  if (merged.length <= MAX_SOURCE_REFS) {
    return merged;
  }
  const [first, ...rest] = merged;
  return first === undefined ? [] : [first, ...rest.slice(rest.length - (MAX_SOURCE_REFS - 1))];
}

/**
 * Refs once the sources in `deleted` are gone: each ref to one keeps its source and loses its `quote`, which is the person's words from the
 * messages that were erased. Undefined `refs` stay undefined; the same list comes back when nothing was stripped.
 */
export function refsAfterTombstone(refs: readonly SourceRef[] | undefined, deleted: ReadonlySet<string> | readonly string[]): readonly SourceRef[] | undefined {
  if (refs === undefined) {
    return undefined;
  }
  const gone = deleted instanceof Set ? deleted : new Set(deleted);
  if (!refs.some((ref) => ref.quote !== undefined && gone.has(ref.source))) {
    return refs;
  }
  return refs.map((ref) => (gone.has(ref.source) ? { source: ref.source } : ref));
}

/**
 * What forgetting everything from `source` does to facts: those whose only ref it is are removed, and a fact with another ref only loses
 * this one, except a `combined` fact (its words say what each of its parents said): it is removed whole, never trimmed, for words that rest on a
 * forgotten source are left in no fact. Pure: the store removes and rewrites the notes this names, in the one step that forgets the source.
 */
export function planForget(
  notes: readonly { readonly id: number; readonly sources?: readonly SourceRef[]; readonly combined?: boolean }[],
  source: string,
): { readonly remove: readonly number[]; readonly trim: readonly { readonly id: number; readonly sources: readonly SourceRef[] }[] } {
  const remove: number[] = [];
  const trim: { id: number; sources: readonly SourceRef[] }[] = [];
  for (const { id, sources, combined } of notes) {
    if (sources === undefined || !sources.some((ref) => ref.source === source)) {
      continue;
    }
    const others = sources.filter((ref) => ref.source !== source);
    if (others.length === 0 || combined === true) {
      remove.push(id);
    } else {
      trim.push({ id, sources: others });
    }
  }
  return { remove, trim };
}

/**
 * The refs of a fact written from several (a combined fact): every source of each list once, in the order given, the first quote kept for a source. Undefined when
 * the lists hold no ref at all or more than `MAX_SOURCE_REFS` distinct sources: a combined fact never rests on fewer sources than its parents (that would let
 * an erasure miss it) and a list is never cut.
 */
export function unionRefs(lists: readonly (readonly SourceRef[] | undefined)[]): SourceRef[] | undefined {
  const union: SourceRef[] = [];
  for (const refs of lists) {
    for (const ref of refs ?? []) {
      const at = union.findIndex((each) => each.source === ref.source);
      if (at < 0) {
        union.push(ref);
      } else if (ref.quote !== undefined && union[at]?.quote === undefined) {
        union[at] = ref;
      }
    }
  }
  return union.length === 0 || union.length > MAX_SOURCE_REFS ? undefined : union;
}

// ── The store ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What any origin may say of the source it makes: a media type and a title. */
export interface OriginLooks {
  readonly mime?: string;
  readonly title?: string;
  /**
   * When what the source stands for happened, in ms, where that is earlier than the first fact that cites it: when a message was sent, or, for a
   * task's conversation, when the message that started it was. It dates the source in place of the fact's time (rule 359 `at`); a `sent` that is
   * not a time, or is later than the fact, is left out rather than refusing the fact.
   */
  readonly sent?: number;
}

/**
 * Where a source is made from: an import's batch, a message, a conversation, a fact typed in Mepedia, or any other kind by the id it has
 * (`key`; without one the source is its own). A thread absent is the main one.
 */
export type SourceOrigin = TypedOrigin | OtherOrigin;

export type TypedOrigin =
  | (OriginLooks & { readonly kind: "import"; readonly batch?: string; readonly from?: ImportOrigin; readonly recognised?: ImportRecognition })
  | (OriginLooks & { readonly kind: "message"; readonly thread?: string; readonly seq: number })
  | (OriginLooks & { readonly kind: "conversation"; readonly thread?: string; readonly seq?: number; readonly key?: string })
  | (OriginLooks & { readonly kind: "entry" });

/** Any other kind: a document, a photo, a link, or one a later version adds. Its `kind` is a token (`isSourceKind`), never refused for being new. */
export interface OtherOrigin extends OriginLooks {
  readonly kind: string;
  /** The id it has for what it points at, `[A-Za-z0-9_-]` of 1 to 64; a second origin with the same kind and key is the same source. */
  readonly key?: string;
}

const TYPED_KINDS: ReadonlySet<string> = new Set(["import", "message", "conversation", "entry"]);

/** The four kinds this version gives their own fields, or undefined for any other. */
function typedOrigin(origin: SourceOrigin): TypedOrigin | undefined {
  return TYPED_KINDS.has(origin.kind) ? (origin as TypedOrigin) : undefined;
}

/** Why a store takes nothing of an origin: a fixed word for each limit. */
export const sourceOriginRefusals = ["bad_batch", "bad_seq", "bad_thread", "bad_origin", "bad_key", "bad_mime", "bad_title"] as const;
export type SourceOriginRefusal = (typeof sourceOriginRefusals)[number];

/** An origin outside what a source is made from. Its words are the code alone. */
export class SourceOriginRefused extends Error {
  readonly code: SourceOriginRefusal;

  constructor(code: SourceOriginRefusal) {
    super(`a source origin was refused: ${code}`);
    this.name = "SourceOriginRefused";
    this.code = code;
  }
}

/** The store holds `MAX_SOURCES` sources and keeps no more. Its words are fixed. */
export class SourcesFull extends Error {
  constructor() {
    super("the store holds as many sources as it keeps");
    this.name = "SourcesFull";
  }
}

/** A thread's id, as the transcript names it. */
const THREAD = /^[A-Za-z0-9_-]{1,64}$/;

/** A source's id for what it points at, outside an import: an id the device or the server made. */
const KEY = /^[A-Za-z0-9_-]{1,64}$/;

/** A media type or a title as a source keeps it: trimmed, one line of text, at most `max` code points; undefined for none. */
function checkedLine(value: string | undefined, max: number, code: "bad_mime" | "bad_title"): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = typeof value === "string" ? withoutFormatCharacters(value).trim() : "";
  if (typeof value !== "string" || codePoints(trimmed) > max || NOT_ONE_LINE.test(trimmed) || !trimmed.isWellFormed()) {
    throw new SourceOriginRefused(code);
  }
  return trimmed === "" ? undefined : trimmed;
}

function checkedLooks(origin: OriginLooks): OriginLooks {
  const mime = checkedLine(origin.mime, MAX_SOURCE_MIME, "bad_mime");
  const title = checkedLine(origin.title, MAX_SOURCE_TITLE, "bad_title");
  const { sent: time } = origin;
  const sent = time !== undefined && Number.isSafeInteger(time) && time >= 0 ? { sent: time } : {};
  return { ...(mime === undefined ? {} : { mime }), ...(title === undefined ? {} : { title }), ...sent };
}

/**
 * An origin as a store takes it: a kind that is a token (`isSourceKind`) and need not be one this version names, an import's batch an id, a
 * seq a positive integer, a thread an id, a media type and a title one line. Throws `SourceOriginRefused`.
 */
export function checkedOrigin(origin: SourceOrigin): SourceOrigin {
  const kind = (origin as { readonly kind?: unknown } | null)?.kind;
  if (typeof kind !== "string" || !SOURCE_KIND.test(kind)) {
    throw new SourceOriginRefused("bad_origin");
  }
  const looks = checkedLooks(origin);
  const typed = typedOrigin(origin);
  if (typed === undefined) {
    const { key } = origin as OtherOrigin;
    if (key !== undefined && (typeof key !== "string" || !KEY.test(key))) {
      throw new SourceOriginRefused("bad_key");
    }
    return { kind, ...(key === undefined ? {} : { key }), ...looks };
  }
  return { ...checkedTyped(typed), ...looks } as TypedOrigin;
}

/**
 * The id a run's conversation is found by (`occasionOrigin`): the run's id and its start, so a run id drawn again after an ended run was pruned
 * never finds that run's conversation (rule 787). One formula for the facts a task keeps and for the outcome it leaves.
 */
export function runOccasionId(runId: string, startedAt: number | undefined): string {
  return startedAt === undefined ? runId : `${runId}_${startedAt.toString(36)}`;
}

/**
 * The conversation source of one occasion: a run, a turn with no message of the person's, an approved action. `id` is the occasion's own id, made
 * into a key (a source's key is `[A-Za-z0-9_-]` of 1 to 64); `seq` is the message that started it, where there is one; `title` is what it is called,
 * cut to one line of at most `MAX_SOURCE_TITLE` code points so that a long or odd one never makes a fact refused for its source.
 */
export function occasionOrigin(occasion: {
  readonly id: string;
  readonly thread?: string;
  readonly seq?: number;
  readonly title?: string;
  readonly sent?: number;
}): SourceOrigin {
  const key = occasion.id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
  if (key === "") {
    // an occasion with no id would fall onto the one source every fact of a thread shared: the bug these sources exist to end
    throw new SourceOriginRefused("bad_key");
  }
  const line = withoutFormatCharacters(occasion.title ?? "")
    .replace(/[\p{Cc}\p{Cs}\u2028\u2029]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const title = Array.from(line).slice(0, MAX_SOURCE_TITLE).join("").trim().toWellFormed();
  const seq = occasion.seq !== undefined && Number.isSafeInteger(occasion.seq) && occasion.seq >= 1 ? { seq: occasion.seq } : {};
  return {
    kind: "conversation",
    ...(occasion.thread === undefined ? {} : { thread: occasion.thread }),
    ...seq,
    key,
    ...(title === "" ? {} : { title }),
    ...(seq.seq !== undefined && occasion.sent !== undefined ? { sent: occasion.sent } : {}),
  };
}

/** The members of one of the four kinds with their own fields, checked. */
function checkedTyped(origin: TypedOrigin): TypedOrigin {
  switch (origin.kind) {
    case "import": {
      const { batch, from, recognised } = origin;
      if (batch !== undefined && !BATCH.test(batch)) {
        throw new SourceOriginRefused("bad_batch");
      }
      return {
        kind: "import",
        ...(batch === undefined ? {} : { batch }),
        ...(from === undefined ? {} : { from: importOrigin(from) }),
        ...(recognised === undefined || !sourceRecognitions.includes(recognised) ? {} : { recognised }),
      };
    }
    case "message":
      if (!Number.isSafeInteger(origin.seq) || origin.seq < 1) {
        throw new SourceOriginRefused("bad_seq");
      }
      return { kind: "message", ...checkedThread(origin.thread), seq: origin.seq };
    case "conversation":
      return checkedConversation(origin);
    case "entry":
      return { kind: "entry" };
  }
}

/** A conversation's members: a thread an id, the message that started it a positive integer, its key an id. */
function checkedConversation(origin: Extract<TypedOrigin, { readonly kind: "conversation" }>): TypedOrigin {
  const { seq, key } = origin;
  if (seq !== undefined && (!Number.isSafeInteger(seq) || seq < 1)) {
    throw new SourceOriginRefused("bad_seq");
  }
  if (key !== undefined && (typeof key !== "string" || !KEY.test(key))) {
    throw new SourceOriginRefused("bad_key");
  }
  return { kind: "conversation", ...checkedThread(origin.thread), ...(seq === undefined ? {} : { seq }), ...(key === undefined ? {} : { key }) };
}

function checkedThread(thread: string | undefined): { readonly thread?: string } {
  if (thread === undefined) {
    return {};
  }
  if (typeof thread !== "string" || !THREAD.test(thread)) {
    throw new SourceOriginRefused("bad_thread");
  }
  return { thread };
}

/** The closed set an import's `from` word falls in: the four apps by their names, `file`, and `unknown` for anything else (`paste`, a new app). */
export function importOrigin(word: string | undefined): ImportOrigin {
  const folded = word?.toLowerCase();
  return sourceOrigins.find((each) => each === folded) ?? "unknown";
}

/** Where a listing goes on from: the last source seen's `at` and `source`. */
export interface SourceCursor {
  readonly at: number;
  readonly source: string;
}

export type SourceForget = { readonly outcome: "done"; readonly source: Source } | { readonly outcome: "gone" };

/**
 * The person's sources. Every source's id is random and made by the store, never from what it points at. Each is made lazily, by the first
 * fact that cites it, and found again by its origin: an import by its batch, a message by its thread and seq, a conversation by its thread and
 * its key (a run's, a turn's: one for each occasion; with no key it is the one shared by the facts kept before keys, in a thread or outside
 * one), a typed fact never, since each is its own.
 * A source keeps nothing of the person's words; an import's body, when it has one, is kept beside it by a later change. How many facts cite a
 * source is not stored: the caller counts the kept notes. Rejects with `SourceOriginRefused` for an origin outside the limits, and with
 * `SourcesFull` at `MAX_SOURCES`.
 */
export interface SourceStore {
  /** The source for `origin`, made at `at` when none is kept. A deleted source is found as well and stays deleted. */
  sourceFor(origin: SourceOrigin, at: number): Promise<Source>;
  /** The source already kept for `origin`, deleted or not; undefined for none, and nothing is made. */
  find(origin: SourceOrigin): Promise<Source | undefined>;
  /** A source by its id, deleted or not; undefined for none. */
  get(source: string): Promise<Source | undefined>;
  /** Newest first by `at` then `source`, both descending: those after `before` when given, of one `kind` when given, at most `limit`. */
  list(page: { readonly limit: number; readonly before?: SourceCursor; readonly kind?: SourceKind }): Promise<readonly Source[]>;
  /** How many sources are kept, deleted ones included; a forgotten import (a tombstone of numbers) holds no place and is not counted. */
  count(): Promise<number>;
  /**
   * Keeps these sources as they are, for the backfill: one with an id already kept is left as it is. All of them or, past `MAX_SOURCES`,
   * none (`SourcesFull`). Returns how many were new.
   */
  adopt(sources: readonly Source[]): Promise<number>;
  /**
   * Marks a source deleted at `at`: its kind, time, anchor and ids stay, and anything sealed that holds words goes. One already deleted
   * answers as it is. `gone` for an id never kept. The facts that cite it are the caller's to cut (`planForget`).
   */
  forget(source: string, at: number): Promise<SourceForget>;
  /**
   * Marks deleted at `at` every message and conversation source anchored in `thread`, in one step, and answers the ids of all that are
   * deleted in it now, the ones deleted before as well, so the caller strips their quotes (`refsAfterTombstone`) even after a restart.
   */
  tombstoneThread(thread: string, at: number): Promise<readonly string[]>;
  /**
   * How many kept facts cite each of `sources` (0 for one nothing cites, or that is not kept): counted from the notes on every call, since a
   * count is never stored.
   */
  facts(sources: readonly string[]): Promise<ReadonlyMap<string, number>>;
  /**
   * Forgets everything from `source` in one step: the facts that cite only it are removed for good (through the notes' own removal, so the
   * pages that cited them are cut and they cannot be put back), the others lose the ref, and the source is removed with anything of it
   * sealed. `gone` for an id not kept. With `expected`, the facts citing the source are counted in the same step first, and a different count
   * answers `changed` with the count and forgets nothing. Ids and counts come back, and no word. With `remember`, it is called inside that
   * step with what was forgotten, once, so a record the caller writes in it is committed or lost with the forgetting, never alone.
   * An import is not removed: it stays as a tombstone of numbers (state `forgotten`: no body, no reads, no quote), never swept, pruned or counted for room, and it
   * goes with its thread's erasure; and the imports whose known lines rested on it have their `knownGone` raised in the same step (`moved` says which).
   */
  forgetFacts(source: string, at: number, expected?: number, remember?: (done: DoneForgetting) => void): Promise<ForgottenFacts>;
  /** How many sources the store removed for good to make room since this was last asked, then 0: sources no kept fact cited, oldest first. */
  pruned(): number;
  /**
   * Changes a kept source as the caller says, in one step: where it is anchored, whether it keeps a body, and its reading. Its version is one
   * more. The source as it is now, or undefined for an id not kept. A deleted source is changed as well.
   */
  amend(source: string, change: SourceAmend): Promise<Source | undefined>;
  /**
   * Deletes the pasted words of an import in one step (client protocol, rule 463): the body goes at once, in both stores, with anything else
   * sealed of it that holds words; the source turns deleted, keeping its kind, time, anchor, origin and reading; and the quote goes from every
   * ref to it on every kept note. `gone` for a source that keeps no words. Ids and counts come back, and no word.
   */
  deleteWords(source: string, at: number): Promise<DeletedWords>;
  /** The pasted words, held sealed in parts: an import's parts waiting to be whole, and the body of its source. */
  readonly bodies: SourceBodies;
  /** What each import has already read of the history it was given: digests, kept sealed and never sent anywhere. */
  readonly read: ReadLedger;
  /**
   * The ids of the sources the store removed for good on its own since this was last asked, then none: pruned to make room, or swept once no
   * kept fact and no put-back cited them. A source forgotten on request is not among them. Ids alone.
   */
  swept(): readonly string[];
  /**
   * Gives the notes written before sources their refs, importance and confidence (`planBackfill`), in chunks of `chunk` notes, each in a
   * transaction of its own; a second call finds nothing to do. Answers how many notes it filled and how many sources it made, and no word.
   */
  backfill(at: number, chunk?: number): Promise<BackfillDone>;
  /**
   * Applies a recitation (`planRecitation`, ./recite) in one step: the plan's new sources are kept, each note's refs are set as the plan says (a
   * version more, `by` and `changed` as they were), and the shared sources the plan leaves are removed for good once no kept note or put-back names
   * them. Answers counts alone. The caller tells the devices to list again.
   */
  recite(plan: RecitePlan, at: number): Promise<ReciteDone>;
}

/** What `SourceStore.amend` may change. `anchor` replaces the anchor; `extraction` replaces the reading; `hasBody` false takes the flag off. */
export interface SourceAmend {
  readonly anchor?: SourceAnchor;
  readonly hasBody?: boolean;
  readonly extraction?: SourceExtraction;
  /** An import's status; always given with an `extraction` (a store refuses an import's reading without the status that tells it). */
  readonly status?: SourceStatus;
}

/** What `deleteWords` did: the source as it is now, and whether any note lost a quote. */
export type DeletedWords = { readonly outcome: "done"; readonly source: Source; readonly notesChanged: boolean } | { readonly outcome: "gone" };

/** The bytes of one message's digest in the read ledger. */
export const READ_DIGEST_BYTES = 16;

/** A run of line numbers (from 0) of a history body that an earlier import had read: numbers only, no content. */
export interface KnownRange {
  readonly start: number;
  readonly count: number;
}

/** Which lines of a history an earlier import had read, and when the earliest of those imports was made. */
export interface ReadKnown {
  readonly ranges: readonly KnownRange[];
  /** How many lines the ranges hold. */
  readonly known: number;
  /** The earliest `Source.at` among the imports that had read any of them; undefined when none. */
  readonly at: number | undefined;
  /** Which import's rows held which lines (a line two imports read is in both): ids and numbers only. Sorted by source id. */
  readonly from: readonly KnownFrom[];
}

/** The lines of a body that one import's rows held. */
export interface KnownFrom {
  readonly source: string;
  readonly ranges: readonly KnownRange[];
}

/** An import whose known lines rested on a forgotten import, and how many of them no kept import holds now. */
export interface KnownGone {
  readonly source: string;
  readonly gone: number;
}

/**
 * The messages the store's imports have read (a deep import's history, rule 452 and on): per source, the digests of the lines it sent to the model, so a later
 * import of the same words reads none of them again. Digests are packed, `READ_DIGEST_BYTES` each, in line order. The sealed store keeps them inside its seal and
 * never sends them (kind `import-read`); a source's rows go with `forget` and `forgetFacts` of it, not with `deleteWords` (the facts stay, so do the reads). Throws the
 * sealed store's `SealedStoreLocked` without keys. Synchronous, inside the caller's step.
 */
export interface ReadLedger {
  /** Which of `digests` (the lines of a body, packed) the rows of any source but `source` hold. */
  known(source: string, digests: Uint8Array): ReadKnown;
  /**
   * Keeps these ranges as the lines of `source`'s body that were known when it began, replacing any: numbers only, so a re-index finds the same lines. With `from`
   * (what `known` answered), it keeps as well which import held which of them, so forgetting one of those imports can say how many lines are no longer held.
   */
  keep(source: string, ranges: readonly KnownRange[], from?: readonly KnownFrom[]): void;
  /**
   * `forgotten` is being forgotten, inside the caller's step and after its record says so: for each import `kept` still names, whose known lines rested on it, how many of
   * them no import `kept` names holds now. An import begun before the ledger kept which import held a line is not among them: it never claims a forgotten one.
   */
  rested(forgotten: string, kept: (source: string) => boolean): readonly KnownGone[];
  /** The ranges kept for `source`, in order; none when none were kept. */
  ranges(source: string): readonly KnownRange[];
  /** Holds the digests of one batch of `source` under `seq` (the first line's number); the same `seq` again replaces it, never adds a row. */
  add(source: string, seq: number, digests: Uint8Array): void;
}

/** The most code points of one part of a body, as a part is read back (client protocol, rule 462). */
export const BODY_PART_POINTS = 16_000;
/** The most UTF-8 bytes of pasted words a person keeps in all (client protocol, rule 461). */
export const BODIES_MAX_BYTES = 50 * 1024 * 1024;

/**
 * The words a person pasted, sealed and kept in parts. Synchronous, inside the caller's step, so the parts and the source they make change
 * together. Throws the sealed store's `SealedStoreLocked` without keys.
 */
export interface SourceBodies {
  /** Holds part `part` of the import `importId` sealed; a part already held is left as it is. */
  stage(importId: string, part: number, text: string, at: number): void;
  /** The parts held of an import, by number, opened. */
  staged(importId: string): readonly { readonly part: number; readonly text: string }[];
  /** How many different parts are held, and their UTF-8 bytes, without opening any. */
  stagedCount(importId: string): { readonly parts: number; readonly bytes: number };
  /** Drops every part of the import. */
  unstage(importId: string): void;
  /** Keeps `body` as the words of `source`, cut at code points into parts of at most `BODY_PART_POINTS`. Says how many parts. */
  keep(source: string, body: string, at: number): number;
  /** Part `part` (from 1) of the body of `source` and how many parts there are; undefined for none. */
  part(source: string, part: number): { readonly part: number; readonly parts: number; readonly text: string } | undefined;
  /** The whole body, or undefined for a source that keeps none. */
  body(source: string): string | undefined;
  /** Whether a source keeps a body, from the clear columns: nothing is opened. */
  has(source: string): boolean;
  /** Removes the body of `source`, at once, everywhere it is held. Says whether any was. */
  remove(source: string): boolean;
  /** The UTF-8 bytes of all the bodies kept. */
  bytes(): number;
}
/** A `forgetFacts` that forgot: the ids of the facts removed for good and of those that only lost the ref. */
export type DoneForgetting = {
  readonly outcome: "done";
  readonly removed: readonly number[];
  readonly trimmed: readonly number[];
  /** How many of `removed` were told notes (`Note.told`), which are no facts: the count a device is answered leaves them out. Absent for none. */
  readonly told?: number;
  /** The imports whose `knownGone` the forgetting moved (ids alone); absent when none. */
  readonly moved?: readonly string[];
};

/** What `forgetFacts` did: the ids of the facts removed for good and of those that only lost the ref, `changed` for a count that was not the expected one, or `gone` for a source not kept. */
export type ForgottenFacts = DoneForgetting | { readonly outcome: "changed"; readonly facts: number } | { readonly outcome: "gone" };

/** What a backfill did, in counts. */
export interface BackfillDone {
  readonly notes: number;
  readonly sources: number;
}

/** A new source of `origin`, made at `at` with id `source`. Nothing is kept: a store keeps the record this returns. */
export function madeSource(origin: SourceOrigin, source: string, at: number): Source {
  const looks = { ...(origin.mime === undefined ? {} : { mime: origin.mime }), ...(origin.title === undefined ? {} : { title: origin.title }) };
  // a source is dated by what it stands for, never later than the fact that first cites it
  const happened = origin.sent !== undefined && Number.isSafeInteger(origin.sent) && origin.sent >= 0 && origin.sent <= at ? origin.sent : at;
  const base = { source, kind: origin.kind, at: happened, version: 1, state: "kept", ...looks } as const;
  const typed = typedOrigin(origin);
  if (typed === undefined) {
    const { key } = origin as OtherOrigin;
    return { ...base, ...(key === undefined ? {} : { key }) };
  }
  switch (typed.kind) {
    case "import":
      return {
        ...base,
        ...(typed.batch === undefined ? {} : { batch: typed.batch }),
        from: typed.from ?? "unknown",
        ...(typed.recognised === undefined ? {} : { recognised: typed.recognised }),
      };
    case "message":
      return { ...base, anchor: { ...(typed.thread === undefined ? {} : { thread: typed.thread }), seq: typed.seq } };
    case "conversation":
      return { ...base, ...conversationParts(typed) };
    case "entry":
      return base;
  }
}

/** What a conversation source holds beyond any: where a tap goes (the message that started the work; else its thread; else nothing) and its key. */
function conversationParts(origin: Extract<TypedOrigin, { readonly kind: "conversation" }>): Pick<Source, "anchor" | "key"> {
  const key = origin.key === undefined ? {} : { key: origin.key };
  if (origin.seq !== undefined) {
    return { anchor: { ...(origin.thread === undefined ? {} : { thread: origin.thread }), seq: origin.seq }, ...key };
  }
  return { ...(origin.thread === undefined ? {} : { anchor: { thread: origin.thread } }), ...key };
}

/**
 * What finds the source of an origin again, or undefined for one that is always its own (an entry, or another kind with no key). Made in
 * memory from fields that are sealed at the store: it is a lookup, never a column, and never leaves the opened store.
 */
export function originKey(origin: SourceOrigin): string | undefined {
  const typed = typedOrigin(origin);
  if (typed === undefined) {
    const { key } = origin as OtherOrigin;
    return key === undefined ? undefined : `${origin.kind}:${key}`;
  }
  switch (typed.kind) {
    case "import":
      return `import:${typed.batch ?? ""}`;
    case "message":
      return `message:${typed.thread ?? ""}:${typed.seq}`;
    case "conversation":
      // a conversation made for one occasion (a run, a turn) is its own; only the one made before there were any is shared by its thread
      return conversationKey(typed.thread, typed.key);
    case "entry":
      return undefined;
  }
}

function conversationKey(thread: string | undefined, key: string | undefined): string {
  return key === undefined ? `conversation:${thread ?? ""}` : `conversation:${thread ?? ""}:${key}`;
}

/** The key `originKey` gives the origin `source` was made from, so a store finds it again; undefined for one that is its own. */
export function sourceKey(source: Source): string | undefined {
  const anchor = source.anchor;
  const thread = anchor !== undefined && "thread" in anchor ? anchor.thread : undefined;
  switch (source.kind) {
    case "import":
      return originKey({ kind: "import", ...(source.batch === undefined ? {} : { batch: source.batch }) });
    case "message":
      return anchor !== undefined && "seq" in anchor ? originKey({ kind: "message", ...(thread === undefined ? {} : { thread }), seq: anchor.seq }) : undefined;
    case "conversation":
      return conversationKey(thread, source.key);
    case "entry":
      return undefined;
    default:
      return source.key === undefined ? undefined : originKey({ kind: source.kind, key: source.key });
  }
}

/** The thread a source is anchored in, for a message or a conversation; undefined for any other, and for the main thread. */
export function threadOf(source: Source): string | undefined {
  if (source.kind !== "message" && source.kind !== "conversation") {
    return undefined;
  }
  return source.anchor !== undefined && "thread" in source.anchor ? source.anchor.thread : undefined;
}

/** The only parts of a source a store keeps outside the seal: its id, time, version, state and deletion time. Never its kind, title or anything else. */
export interface SourceInTheClear {
  readonly source: string;
  readonly at: number;
  readonly version: number;
  readonly state: SourceState;
  readonly deletedAt?: number;
}

/**
 * What a store writes in the clear for `source`; the rest is sealed with it. A forgotten import is written deleted: the tables a store keeps sources in were made when a
 * source was kept or deleted and hold no other state, so the word that it was forgotten is sealed with the source (`sealedParts`), and a store reads it from there.
 */
export function inTheClear(source: Source): SourceInTheClear {
  const { source: id, at, version, deletedAt } = source;
  const state = source.state === "forgotten" ? "deleted" : source.state;
  return { source: id, at, version, state, ...(deletedAt === undefined ? {} : { deletedAt }) };
}

/**
 * `source` once its words are deleted at `at`: deleted and one version on. A source holds no words, so everything else stays; an import's body goes in the
 * store. A deleted or forgotten source is left as it is.
 */
export function forgottenSource(source: Source, at: number): Source {
  return source.state === "kept" ? { ...source, state: "deleted", deletedAt: at, version: source.version + 1 } : source;
}

/**
 * What stays of an import whose facts were forgotten at `at` (client protocol, change `import_forgotten`): its record as a tombstone, so every screen can say it was
 * forgotten and its numbers (the reading, the day it was brought in) stay. No body, title, key or media type, and no fact, ledger row or quote cites or belongs to
 * it. The anchor stays (the message the import came in, a number), so its card finds it. One version on.
 */
export function tombstonedSource(source: Source, at: number): Source {
  const { source: id, kind, at: made, version, anchor, from, batch, extraction } = source;
  // The status a forgotten import carries is the tombstone's, made in the same step: its fixed words, and the span of its reading; no count, no detail.
  const status = kind === "import" ? forgottenStatus(source) : undefined;
  return {
    source: id,
    kind,
    at: made,
    version: version + 1,
    state: "forgotten",
    deletedAt: at,
    ...(anchor === undefined ? {} : { anchor }),
    ...(from === undefined ? {} : { from }),
    ...(batch === undefined ? {} : { batch }),
    ...(extraction === undefined ? {} : { extraction }),
    ...(status === undefined ? {} : { status }),
  };
}

/**
 * The status of a forgotten import (client protocol, change `import_status`): phase `forgotten`, its title, the fixed forgotten line, "Forgotten later" and the span of
 * its reading when it had one; `quiet`, so a screen draws these words and no count. Nothing derived from what the import held.
 */
export function forgottenStatus(
  source: Pick<Source, "from" | "extraction"> & { readonly status?: Pick<SourceStatus, "reading"> },
  language?: string,
): SourceStatus {
  const said = importStatus({
    state: "forgotten",
    language,
    ...(source.from === undefined ? {} : { from: source.from }),
    ...(source.extraction === undefined ? {} : { extraction: source.extraction }),
    thisYear: 0,
  });
  return {
    phase: "forgotten",
    title: said.title,
    ...(said.line === undefined ? {} : { line: said.line }),
    ...(said.later === undefined ? {} : { later: said.later }),
    quiet: true,
    ...(source.status?.reading === undefined ? {} : { reading: source.status.reading }),
  };
}

/** `source` with its reading's `knownGone` set to `gone` (a version on), or undefined when it has no deep reading or already says so. */
export function withKnownGone(source: Source, gone: number): Source | undefined {
  const history = source.extraction?.history;
  if (source.extraction === undefined || history === undefined || history.known === undefined || gone <= 0) {
    return undefined;
  }
  const next = Math.min(gone, history.known);
  if (history.knownGone === next) {
    return undefined;
  }
  return { ...source, version: source.version + 1, extraction: { ...source.extraction, history: { ...history, knownGone: next } } };
}

/**
 * `extraction` as it is kept in the place of `was`'s: the reading never writes `knownGone` (the store does, when an import is forgotten), so the one the source has
 * stays on a new reading of it, as long as the reading still has known lines for it to be about.
 */
export function readingKeeping(was: Source, extraction: SourceExtraction): SourceExtraction {
  const history = extraction.history;
  const gone = was.extraction?.history?.knownGone;
  if (history === undefined || gone === undefined || history.knownGone !== undefined || history.known === undefined) {
    return extraction;
  }
  return { ...extraction, history: { ...history, knownGone: Math.min(gone, history.known) } };
}

/** One page of `sources` as a store lists them: newest first by `at` then `source` descending, after `before`, of `kind`, at most `limit`. */
export function listedSources(
  sources: Iterable<Source>,
  page: { readonly limit: number; readonly before?: SourceCursor; readonly kind?: SourceKind },
): Source[] {
  const { before, kind } = page;
  return [...sources]
    .filter(
      (each) =>
        (kind === undefined || each.kind === kind) && (before === undefined || each.at < before.at || (each.at === before.at && each.source < before.source)),
    )
    .sort((one, other) => other.at - one.at || (other.source < one.source ? -1 : Number(other.source > one.source)))
    .slice(0, Math.max(0, page.limit));
}

// ── The backfill ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Of a note, all the backfill reads. Nothing of its words. */
export interface BackfillNote {
  readonly id: number;
  readonly at: number;
  readonly by: "sylo" | "you" | "import";
  readonly from?: string;
  readonly batch?: string;
  readonly seq?: number;
  /** A note that has refs already is left alone: running the backfill again changes nothing. */
  readonly sources?: readonly SourceRef[];
}

/**
 * Where a message sits: `{}` for the main thread, `{ thread }` for a side one, or undefined for a message that is gone (erased, or no
 * longer in the transcript), whose source is made deleted.
 */
export type ThreadOfSeq = (seq: number) => { readonly thread?: string } | undefined;

/** What the backfill makes: the sources to keep, and the refs each note gets, in order of the note's id. */
export interface BackfillPlan {
  readonly sources: readonly Source[];
  readonly refs: readonly { readonly id: number; readonly sources: readonly SourceRef[] }[];
}

/**
 * The sources the notes written before sources need, and the refs each note gets; deterministic for the same notes, `makeId` and `now`, and
 * reading nothing of a note's words. Each import batch is one import source (its `from` word mapped to the closed set), each distinct seq one
 * message source in the thread `threadOfSeq` says, each note of the person's with no seq its own entry source, and all of your Sylo's notes
 * with no seq one shared conversation source with no anchor. A note that has refs is skipped, so a second run over the same notes makes
 * nothing. `existing`, the sources already kept, are found again by origin rather than made twice, so the plan can run in chunks of notes
 * and resume after a restart. A source is made at its earliest note's time.
 */
export function planBackfill(
  notes: readonly BackfillNote[],
  threadOfSeq: ThreadOfSeq,
  makeId: () => string,
  now: number,
  existing: Iterable<Source> = [],
): BackfillPlan {
  const state: PlanState = { known: new Map(), made: new Map(), makeId, now };
  for (const each of existing) {
    const key = sourceKey(each);
    if (key !== undefined) {
      state.known.set(key, each.source);
    }
  }
  const refs: { id: number; sources: SourceRef[] }[] = [];
  for (const note of notes.toSorted((one, other) => one.id - other.id)) {
    if (note.sources === undefined || note.sources.length === 0) {
      refs.push({ id: note.id, sources: [{ source: sourceOfNote(state, note, threadOfSeq) }] });
    }
  }
  return { sources: [...state.made.values()], refs };
}

interface PlanState {
  /** Origin key to the id of the source already made or kept. */
  readonly known: Map<string, string>;
  /** The sources this plan makes, by id. */
  readonly made: Map<string, Source>;
  readonly makeId: () => string;
  readonly now: number;
}

/** The id of the source `note` cites: the one its origin already has, or a new one made at the note's time. A made one takes its earliest note's time. */
function sourceOfNote(state: PlanState, note: BackfillNote, threadOfSeq: ThreadOfSeq): string {
  const { origin, gone } = originOf(note, threadOfSeq);
  const key = originKey(origin);
  const found = key === undefined ? undefined : state.known.get(key);
  if (found !== undefined) {
    const source = state.made.get(found);
    if (source !== undefined && note.at < source.at) {
      state.made.set(found, { ...source, at: note.at });
    }
    return found;
  }
  const id = state.makeId();
  const source = madeSource(origin, id, note.at);
  state.made.set(id, gone ? forgottenSource(source, state.now) : source);
  if (key !== undefined) {
    state.known.set(key, id);
  }
  return id;
}

/** Where a note was learned, by what it carries; an entry for a note of the person's own. `gone` when its message is no more. */
function originOf(note: BackfillNote, threadOfSeq: ThreadOfSeq): { readonly origin: SourceOrigin; readonly gone: boolean } {
  if (note.batch !== undefined) {
    return { origin: { kind: "import", batch: note.batch, from: importOrigin(note.from) }, gone: false };
  }
  if (note.seq !== undefined) {
    const place = threadOfSeq(note.seq);
    return { origin: { kind: "message", ...(place?.thread === undefined ? {} : { thread: place.thread }), seq: note.seq }, gone: place === undefined };
  }
  if (note.by === "you") {
    return { origin: { kind: "entry" }, gone: false };
  }
  if (note.by === "import") {
    return { origin: { kind: "import", from: importOrigin(note.from) }, gone: false };
  }
  return { origin: { kind: "conversation" }, gone: false };
}

/** A body cut at code point boundaries into parts of at most `BODY_PART_POINTS` (client protocol, rule 462). Joined, the parts make the body exactly. */
export function bodyParts(body: string): string[] {
  const points = Array.from(body);
  const parts: string[] = [];
  for (let from = 0; from < points.length; from += BODY_PART_POINTS) {
    parts.push(points.slice(from, from + BODY_PART_POINTS).join(""));
  }
  return parts;
}

/** The UTF-8 bytes of `text`. */
export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}
