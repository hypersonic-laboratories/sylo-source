// The store on the Durable Object's SQLite for real data. What the person wrote or reads (messages, run titles, mail, notes, checkpoints) is
// sealed by the crypto core, through a `Sealer` the object holds; its tables and key-value storage keep only envelopes and content-free
// metadata: ids, numbers, times, kinds and statuses. Each envelope is a record of the backend API spec (its rule 32 context), so the ones the
// backend keeps go there as they are, through the outbox, and so do the deletes of the ones an erasure took back and of the notes the person
// removed. Reactions, the person's and your Sylo's own, and side threads' titles, pins and archives are sealed here too, and stay here.

import { foldForSearch, rankedByQuery, searchTerms } from "@sylo/cli/note-search";
import { ACTIVITY_AGE_MS, type ActivityStore, MAX_ACTIVITY_EVENTS } from "@sylo/loop/activity-store";
import {
  type ArtifactChange,
  type ArtifactPage,
  type ArtifactRef,
  ArtifactRefused,
  type ArtifactRow,
  type ArtifactStore,
  type ArtifactWords,
  checkedWrite,
  formatMarks,
  hasRoom,
  hasRoomFor,
  type LibraryTotals,
  type NewArtifact,
  outsideAfter,
  outsideMark,
  refOf,
  trashedMark,
} from "@sylo/loop/artifact-store";
import type { AttachmentRef, AttachmentStore } from "@sylo/loop/attachment-store";
import {
  type BriefAuthor,
  type BriefChange,
  type BriefRead,
  type BriefSection,
  type BriefStore,
  briefAdd,
  briefEdit,
  briefMend,
  briefPayload,
  briefRemove,
  briefToWrite,
  checkedAuthor,
  checkedBriefText,
  checkedSection,
  checkedTime,
  readBrief,
} from "@sylo/loop/brief";
import {
  CLIENT_LOG_AGE_MS,
  type ClientLogStore,
  clientLogBytes,
  clientLogRecordOf,
  type KeptClientLog,
  MAX_CLIENT_LOG_BYTES,
  MAX_CLIENT_LOG_ENTRIES,
} from "@sylo/loop/client-log-store";
import {
  backfilledPlaces,
  checkedMedia,
  checkedPost,
  checkedState,
  type FeedMedia,
  type FeedMove,
  type FeedPage,
  type FeedPost,
  FeedRefused,
  type FeedState,
  type FeedStore,
  freePlace,
  goneTime,
  newFeedState,
  plannedMove,
  postTime,
  releasedIds,
  releasedMedia,
} from "@sylo/loop/feed-store";
import {
  checkedIdea,
  checkedIdeaState,
  type Idea,
  type IdeaListing,
  IdeaRefused,
  type IdeaRoundState,
  type IdeaStore,
  newIdeaState,
  placeOf,
  releasedIdeas,
} from "@sylo/loop/idea-store";
import type { JournalItemStore } from "@sylo/loop/journal-items-store";
import {
  type Appended,
  dayHasRoom,
  entryPayload,
  fitPage,
  isJournalThread,
  type JournalCounts,
  type JournalDayLine,
  type JournalEntries,
  type JournalEntry,
  type JournalKind,
  type JournalStore,
  type JournalSummary,
  type NewJournalEntry,
  readEntry,
  retentionCutoff,
} from "@sylo/loop/journal-store";
import { checkedKnowHow, type KnowHowStore } from "@sylo/loop/know-how";
import {
  citedNotes,
  forgetNotes as cutFrom,
  forgetRefs,
  type GateNote,
  importanceSet,
  type PageRoom,
  pagePayload,
  pageRemains,
  pagesCorrected,
  planPageRemoval,
  planPageWrite,
  readPage,
  unsourcedRefs,
  withImportance,
} from "@sylo/loop/page-gate";
import { recordedWords, recordOf } from "@sylo/loop/person-record";
import { hasRoomForPicture, isPicture, type PagePicture, type PictureAdd, type PicturePut, type PictureRef, type PictureStore } from "@sylo/loop/picture-store";
import { type KeptReceipt, MAX_RECEIPTS_KEPT, MOVE_ON_LOOKS, RECEIPT_AGE_MS, type ReceiptStore, receiptOf } from "@sylo/loop/receipt-store";
import { type BackfillNote, isSourceId, type SourceRef, type SourceStore, SourcesFull } from "@sylo/loop/sources";
import {
  type Around,
  type Autonomy,
  type AutonomyRead,
  AutonomyRefused,
  type AutonomySet,
  type AutonomyStore,
  autonomyActs,
  type ChangedNote,
  type CheckedMerge,
  type CheckpointStore,
  type Committed,
  type CommittedRecord,
  changedNote,
  changedThread,
  checkedAbout,
  checkedChange,
  checkedKeeping,
  checkedKey,
  checkedLines,
  checkedMerge,
  checkedOrigin,
  checkedText,
  checkedTopic,
  checkedValue,
  chosenOf,
  combinedOf,
  comparedLine,
  deletedMessage,
  deletedThread,
  type Erasure,
  type FactMerge,
  filterKeeps,
  firstKept,
  goneReplacement,
  intoParents,
  isAutonomyLevel,
  isNoteBatch,
  isNoteSource,
  isSet,
  type Keeping,
  type KeepingRead,
  type KeepingSet,
  type KeepingStore,
  keptAbout,
  keptBehind,
  MAX_NOTES,
  MAX_TOLD_NOTES,
  MERGE_AGAIN_KEY,
  type MessageDeleted,
  type MessageDeletion,
  type MessageHead,
  mergedInto,
  mergedNotes,
  NOTE_PUT_BACK_MS,
  NOTES_FIRST_KEY,
  type Note,
  type NoteAuthor,
  type NoteChange,
  NoteChangeLog,
  type NoteEdit,
  type NoteFilter,
  type NoteImport,
  type NoteMerge,
  type NoteOrigin,
  NoteRefused,
  type NoteRemoval,
  type NoteRestore,
  type NoteStore,
  type NoteSubject,
  NotesFull,
  type NoteTarget,
  type NoteWords,
  noteAuthors,
  type Older,
  orderReactions,
  type Page,
  type PageCursor,
  type PageImportance,
  type PageRemoval,
  type PageStore,
  type PageTarget,
  type PageWrite,
  type PageWriter,
  type PersonMessage,
  type PersonRecord,
  type ProfileStore,
  type QueueStore,
  type Reaction,
  type ReactionAuthor,
  type ReactionStore,
  type RemovedNote,
  type Run,
  type RunMail,
  type RunMailStore,
  reactionAuthors,
  readAbout,
  readAutonomy,
  readKeeping,
  runKinds,
  runStatuses,
  type SeenNote,
  type SetReaction,
  type SideThread,
  type SideThreadChange,
  type SideThreadSetOptions,
  type SideThreadStore,
  type SteerMatch,
  type Store,
  type Stored,
  type SubjectInUse,
  type SyloMessage,
  type SyloProfile,
  sensitiveOf,
  settledAutonomy,
  settledKeeping,
  subjectsInUse,
  subjectsNamed,
  type ThreadErased,
  type TranscriptStore,
  tombstonedNote,
  withMergeAgain,
  withoutSteers,
  YOU_PAGE_ADDRESS,
} from "@sylo/loop/store";
import { KEPT_OUT } from "@sylo/loop/typed-secret";
import { fitsCaps, isClip, type VoiceClip, type VoiceStore } from "@sylo/loop/voice-store";
import { CLOSED_AGE_MS, LedgerRefused, MAX_CLOSED_ROWS, MAX_OPEN_ROWS, type SaidFrom, type WorkLedgerStore } from "@sylo/loop/work-ledger-store";
import { escapeLiterals, expandNames, hasNameToken, holdsTokens, type OwnNames, tokenizeNames, toOwner, USER_TOKEN } from "@sylo/mepedia/names";
import { withoutOwnNames } from "@sylo/mepedia/own-name";
import type { NameExpressions } from "@sylo/mepedia/person-voice";
import { personMarks } from "@sylo/mepedia/voice";
import { MAX_CHANGESET_BYTES } from "@sylo/protocol/api/routes";
import { isFillingRecord } from "@sylo/protocol/api/rules";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { MAX_MESSAGE_ARTIFACTS } from "@sylo/protocol/client/artifacts";
import { messageAttachmentsSchema } from "@sylo/protocol/client/attachments";
import { type ActivityEntry, type AuditEvent, auditEventSchema } from "@sylo/protocol/client/audit";
import type { ClientLogRecord } from "@sylo/protocol/client/client-log";
import { readDetailList, readGoneList, readPeopleList } from "@sylo/protocol/client/details";
import { feedPostSchema, feedStateSchema } from "@sylo/protocol/client/feed";
import { type AutonomyActs, type AutonomyLevel, replyToSchema } from "@sylo/protocol/client/frames";
import { ideaSchema, ideaStateSchema } from "@sylo/protocol/client/ideas";
import { isJournalDay, isNotable, journalEntrySchema, MAX_JOURNAL_PAGE_ENTRIES } from "@sylo/protocol/client/journal";
import type { KeepingSetting } from "@sylo/protocol/client/keeping";
import { type KnowHowRecord, knowHowRecordSchema, newKnowHow } from "@sylo/protocol/client/know-how";
import { type ThumbMime, thumbKindOf, thumbKinds, thumbMimes } from "@sylo/protocol/client/library-thumbs";
import { customWordsSchema } from "@sylo/protocol/client/voice";
import { isOpenRow, type LedgerRow, ledgerRowSchema, messagesOf, needsWordsFrom, seenOf, withoutMessages } from "@sylo/protocol/work-ledger";
import { type AppsRecordStore, checkedApps, type KeptApps, readKeptApps } from "./apps-record/record.ts";
import type { ArtifactThumbStore, HeldArtifactThumb, NewArtifactThumb } from "./artifact-thumbs.ts";
import { CHAT_SCHEMA, CHAT_TABLES, ChatEntries, type ChatEntryStore } from "./chat-entries.ts";
import { trimClientLog } from "./client-log-trim.ts";
import { browsedRuns, type EdgeRunStore, type EndedRun, endedRuns, endedRunsBetween, pruneEndedRuns, recentEndedRows } from "./ended-runs.ts";
import { DocTotals, settleCatalog } from "./files/doc-totals.ts";
import { type DocsState, type DocsStoreAccess, paddedLength } from "./files/docs-pad.ts";
import { addDriveColumns } from "./files/drive-rows.ts";
import { addAttachedMessage, addBeside, addTrashColumns, FILE_SCHEMA, FILE_TABLES, FileRows } from "./files/file-rows.ts";
import { drawId } from "./ids.ts";
import { keptNoteIds } from "./kept-note-ids.ts";
import { keptSylo } from "./literal-lines.ts";
import { type Log, logEvent } from "./log.ts";
import { SealedMemoryIndex } from "./memory-index-store.ts";
import { migrateOnce } from "./migrate-once.ts";
import { extrasPayload, readExtras, readWeights, refsFor, sourceOfOrigin, typedAfter, weightsPayload } from "./note-sources.ts";
import type { PageWatch } from "./page-watch.ts";
import { detailMembers, readDetail } from "./run-detail.ts";
import { ATTACHMENT_KIND, ATTACHMENT_SCHEMA, ATTACHMENT_TABLES, SealedAttachments } from "./sealed-attachments.ts";
import {
  addProvenanceColumns,
  addProvenanceIndexes,
  JOURNAL_ITEM_KIND,
  JOURNAL_ITEM_TABLES,
  JOURNAL_ITEMS_SCHEMA,
  JOURNAL_PERIOD_KIND,
  journalItemContext,
  journalPeriodContext,
  type RestoredItem,
  type RestoredPeriod,
  SealedJournalItems,
} from "./sealed-journal-items.ts";
import { BODY_KIND, type RestoredBody } from "./sealed-source-body.ts";
import { type NotesOfSources, type RestoredSource, SealedSources, SOURCE_KIND, SOURCE_ROOM } from "./sealed-sources.ts";
import { KEPT_TOTALS, type KeptTotals, type Service, whenOffered } from "./services/services.ts";
import {
  emptyBook,
  grown,
  type KeptCounts,
  paddedPayload,
  readBook,
  type StickerBook,
  type StickerRead,
  type StickerStore,
  StickersRefused,
  type StickerUpdate,
  stickersPayload,
  unitedBook,
  withBooks,
} from "./sticker-book.ts";
import {
  emptyList,
  grown as grownList,
  paddedPayload as paddedList,
  readList,
  type TodoList,
  type TodoRead,
  type TodoStore,
  TodosRefused,
  type TodoUpdate,
  withLists,
} from "./todo-list.ts";
import { addSentColumn, type SentStore, TranscriptSent } from "./transcript-sent.ts";

/**
 * The scopes your Sylo seals to: the conversation, `core` for what the person asked their Sylo to keep, `connectors` for their accounts'
 * tokens, `profile` for their browser's logins, and `files` for their Files.
 */
/** The Drive's room question: whether a save that grows the storage by `total` bytes, `backend` of them in the backend's own count, may be kept. */
export type DriveRoom = (total: number, backend: number) => Promise<"ok" | "full" | "unreachable">;

/**
 * A document, a picture or a thumbnail refused because the Drive could not be counted (its room question answered "unreachable"), not because it is full. It is an
 * `ArtifactRefused` (code `full`, the one a caller that does not know it already reads as a refusal) so nothing that catches the refusal lets it through as a fault; the tool
 * words say the Drive cannot be reached (`artifacts.ts`).
 */
export class ArtifactUnreachable extends ArtifactRefused {
  constructor() {
    super("full");
    this.message = "the documents refused the write: unreachable";
  }
}

/**
 * What the documents' tables ask of the move into `core` blobs (`files/docs-move.ts`), bound once the desk that makes it is built: where the move stands, a blob's
 * plaintext read from the backend, and a nudge that a version waits to be put. Until it is bound the move is `none` and nothing here reads a blob.
 */
export interface DocsBinding {
  state(): DocsState;
  read(blob: string): Promise<Uint8Array | undefined>;
  changed(): void;
}

const NO_DOCS: DocsBinding = Object.freeze({ state: () => "none", read: async () => undefined, changed: () => undefined });

/** The blob a document's body or thumbnail row names, or none for no row or a version not put yet. */
function blobOf(row: Row | undefined): string | null {
  return typeof row?.blob === "string" ? row.blob : null;
}

/** Notes blobs of `core` to be deleted by the sweep (`docs-move.ts`): a document's replaced or deleted body or thumbnail. */
function noteDocsOrphans(sql: SqlStorage, blobs: readonly (string | null)[], at: number): void {
  for (const named of blobs) {
    if (named !== null) {
      sql.exec("INSERT INTO file_orphans (blob, at, pending, scope) VALUES (?, ?, 0, 'core') ON CONFLICT (blob) DO UPDATE SET pending = 0", named, at);
    }
  }
}

export type SealedScope = "conversation" | "core" | "connectors" | "profile" | "files";

/** A record's context (backend API spec, rule 32), which every envelope here is sealed under. */
export interface RecordContext {
  readonly use: "record";
  readonly scope: SealedScope;
  readonly kind: string;
  readonly id: string;
  readonly version: number;
}

/** What a flow connecting an account keeps sealed in this object's storage only, never a record: its PKCE verifier, or the code (connectors spec, rules 14 and 18). */
export interface FlowContext {
  readonly use: "connect-flow";
  readonly scope: "connectors";
  readonly nonce: string;
  readonly part: "verifier" | "code";
}

/**
 * A blob's context (backend API spec, rule 47): the browser's logins, sealed to `profile` as one blob; a piece of a file or its words, to
 * `files`; a call's recording part, to `conversation`; or a document's body or thumbnail, to `core` (`files/docs-move.ts`).
 */
export interface BlobContext {
  readonly use: "blob";
  readonly scope: "profile" | "files" | "conversation" | "core";
  readonly id: string;
}

/** Every context your Sylo's keys seal under. */
export type SealingContext = RecordContext | FlowContext | BlobContext;

/** The crypto core's sealing and opening, as your Sylo's keys allow them now. */
export interface Sealer {
  /** Whether released keys can seal and open this store's scopes now. */
  readonly unlocked: boolean;
  /** Seals authenticated with a released key; throws `SealedStoreLocked` without one. */
  seal(ctx: RecordContext, plaintext: Uint8Array): Uint8Array;
  /**
   * Seals unauthenticated to the scope's public key, for what arrives before keys do: it waits here, never reaching the backend, until it is
   * sealed again with a key (backend API spec, rule 34). Throws `SealedStoreUnavailable` while the account's chain isn't known.
   */
  sealToWait(ctx: RecordContext, plaintext: Uint8Array): Uint8Array;
  /**
   * Seals what waited again, authenticated to the scope's current epoch, inside the crypto core, so its words never reach JavaScript (rule 34).
   * Refused, it keeps waiting: `wrong_recipient` or `scope_not_granted` until a session names the epochs it needs.
   */
  sealWaiting(ctx: RecordContext, envelope: Uint8Array): Resealed;
  /** Opens an authenticated envelope; throws `SealedStoreLocked` without a key for it. */
  open(ctx: RecordContext, envelope: Uint8Array): Uint8Array;
  /**
   * An authenticated envelope of this same record and version, sealed again to its scope's current epoch inside one call. Refused `current` when it already is, and with the
   * crypto core's code when no key held opens it; throws `SealedStoreLocked` without a key that seals to that epoch. A test's sealer has one epoch and none of this.
   */
  reseal?(ctx: RecordContext, envelope: Uint8Array): Resealed;
  /**
   * Calls `listener` whenever keys come or go, whichever way (a session, a release, an idle tail, a removed device, an expiry forgotten): what
   * the store holds in memory of what it opened goes with the keys it was opened under.
   */
  onKeysChanged?(listener: () => void): void;
}

/** What waited, sealed again, or the crypto core's code for why it wasn't. */
export type Resealed = { readonly ok: true; readonly envelope: Uint8Array } | { readonly ok: false; readonly code: string };

/** A page the seed wrote, with the words it wrote as a template of the names' tokens (`@sylo/mepedia/names`): what the names migration moves. */
export interface SeededTemplate {
  readonly id: string;
  /** The version the page must still be at: a page the person or a pass wrote since is not moved. */
  readonly version: number;
  readonly template: string;
}

/** No released key: what's sealed can't be read, and only the person's messages can be stored, waiting. */
export class SealedStoreLocked extends Error {
  constructor() {
    super("your Sylo holds no keys for this");
    this.name = "SealedStoreLocked";
  }
}

/** Nothing can be sealed at all: the account's key bundle isn't known yet. */
export class SealedStoreUnavailable extends Error {
  constructor(options?: ErrorOptions) {
    super("the account's key bundle isn't known yet", options);
    this.name = "SealedStoreUnavailable";
  }
}

/**
 * The outbox's lanes: the scopes one intent names together, which one changeset may carry (backend API spec, rule 62). The conversation and `core` go under the
 * session's intent; every other scope goes alone, under a live intent that names it. Every sealed scope has one, so no kind a desk copies can be queued where nothing sends it.
 */
const LANE_OF = {
  conversation: "session",
  core: "session",
  files: "files",
  connectors: "connectors",
  profile: "profile",
} as const satisfies Record<SealedScope, "session" | SealedScope>;
export type OutboxLane = (typeof LANE_OF)[SealedScope];

/** Every lane, the session's first: what the person says and takes back goes before a song's copy. */
export function outboxLanes(): OutboxLane[] {
  return [...new Set(Object.values(LANE_OF))];
}

/** The rows of a lane, as a condition on `outbox`: the words are the code's own, never a row's. */
function inLane(lane: OutboxLane): string {
  const scopes = Object.entries(LANE_OF).flatMap(([scope, of]) => (of === lane ? [`'${scope}'`] : []));
  return `scope IN (${scopes.join(", ")})`;
}

/**
 * A change set aside: out of the queue, kept in the outbox and never dropped. The two marks stand in `parked_at`, past any time `unpark` offers a parked change
 * at. `UNREADABLE` is a row this version can't read as a change, looked at again when the store is next opened, so a version that can read it sends it. `OUT_OF_REACH` is a
 * put sealed to an epoch that takes no more writes, which no key held here opens to seal it again: tried again with the keys that come (`Outbox.reach`).
 */
const UNREADABLE = Number.MAX_SAFE_INTEGER;
const OUT_OF_REACH = Number.MAX_SAFE_INTEGER - 1;

/** The rows of a lane that can be sent. A record's later version waits behind its earlier one parked for room: sent ahead of it, the backend would refuse it for its version. */
function sendable(lane: OutboxLane): string {
  const parked = `SELECT scope, kind, record FROM outbox WHERE parked_at < ${OUT_OF_REACH}`;
  return `parked_at IS NULL AND ${inLane(lane)} AND (scope, kind, record) NOT IN (${parked})`;
}

/** How long what the backend didn't take waits after each try in a row, the last repeated: a lane, or one desk's change refused on its own. All within the idle tail. */
export const OUTBOX_RETRY_MS: readonly number[] = Object.freeze([15_000, 30_000, 60_000, 120_000]);

/** The wait after the `tries`th try in a row, from 1. */
export function outboxRetryMs(tries: number): number {
  return OUTBOX_RETRY_MS[Math.min(tries, OUTBOX_RETRY_MS.length) - 1] ?? 0;
}

/** A record change the backend hasn't taken yet: an envelope the outbox sends as a put, or the delete of one an erasure or a removal took back. */
export interface OutboxChange {
  readonly id: number;
  readonly op: "put" | "delete";
  readonly scope: SealedScope;
  readonly kind: string;
  readonly record: string;
  readonly version: number;
  /** Empty for a delete. */
  readonly envelope: Uint8Array;
}

/**
 * A changeset made from the outbox and not yet answered: its idempotency key and body, kept so a retry sends them byte for byte. The body is
 * made again under the same key only when words it carries are taken back before the backend answers, so they are neither kept here nor
 * posted again (backend API spec, rule 16): a note corrected, removed or put back, which takes its put's place as it is now, or a message
 * whose thread is erased, whose put leaves the changeset.
 */
export interface OutboxBatch {
  readonly id: string;
  readonly body: Uint8Array;
  /** Its changes' ids, in the order the changeset lists them. */
  readonly changes: readonly number[];
}

/** A changeset's body as it is posted (backend API spec, rule 37): its idempotency key and its changes, in their order. */
export function changesetBody(id: string, changes: readonly OutboxChange[]): Uint8Array {
  return encoder.encode(JSON.stringify({ id, changes: changes.map(changeOf) }));
}

function changeOf(change: OutboxChange): Record<string, unknown> {
  const address = { scope: change.scope, kind: change.kind, id: change.record, version: change.version };
  return change.op === "delete" ? { op: "delete", ...address } : { op: "put", ...address, envelope: encodeBase64url(change.envelope) };
}

/**
 * The way a desk that seals and keeps its own records reaches the backend (backend API spec, rules 37 to 40): `put` queues a record sealed
 * under `ctx` for the outbox, in the caller's transaction; `drop` takes it back there, as an erasure takes back a message: unsent, it never goes;
 * sent, its delete follows.
 */
export interface RecordCopies {
  put(ctx: RecordContext, envelope: Uint8Array): void;
  drop(ctx: RecordContext): void;
  /**
   * Has `again` make a put of this kind again when the backend refused it for its version: it seals the record `id` as the desk keeps it now under the version after `held`, the
   * one the backend holds, and answers that version's envelope; undefined when the desk keeps no such record. Without one, such a put is dropped.
   */
  remakes?(scope: string, kind: string, again: PutAgain): void;
}

export type PutAgain = (id: string, held: number) => { readonly ctx: RecordContext; readonly envelope: Uint8Array } | undefined;

/** The kinds of the records this store writes. Fixed words, never content (backend API spec, rule 30). */
export const recordKinds = {
  message: "message",
  erasure: "erasure",
  note: "note",
  page: "page",
  source: SOURCE_KIND,
  sourceBody: BODY_KIND,
  run: "run",
  mail: "mail",
  checkpoint: "checkpoint",
  profile: "profile",
  keeping: "keeping",
  brief: "brief",
  autonomy: "autonomy",
  stickers: "stickers",
  todos: "todos",
  feedPost: "feed-post",
  feedState: "feed-state",
  journalEntry: "journal-entry",
  journalDay: "journal-day",
  journalItem: JOURNAL_ITEM_KIND,
  journalPeriod: JOURNAL_PERIOD_KIND,
  feedMedia: "feed-media",
  idea: "idea",
  ideaState: "idea-state",
  knowHow: "know-how",
  appsRecord: "apps",
  voiceClip: "voice-clip",
  activityEvent: "activity-event",
  workRow: "work-row",
  clientLog: "client-log",
  receipt: "receipt",
  pagePicture: "page-picture",
  artifact: "artifact",
  artifactBody: "artifact-body",
  attachment: ATTACHMENT_KIND,
  reaction: "reaction",
  syloReaction: "sylo-reaction",
  thread: "thread",
  file: "file",
} as const;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS transcript (
    seq INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    author TEXT NOT NULL CHECK (author IN ('person', 'sylo')),
    client_message_id TEXT UNIQUE,
    message_id TEXT UNIQUE,
    run_id TEXT,
    card_id TEXT,
    record TEXT NOT NULL UNIQUE,
    sealed BLOB NOT NULL,
    waiting INTEGER NOT NULL CHECK (waiting IN (0, 1)),
    thread TEXT
  );
  CREATE TABLE IF NOT EXISTS queue (seq INTEGER PRIMARY KEY REFERENCES transcript (seq));
  CREATE TABLE IF NOT EXISTS runs (
    run_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('making', 'working')),
    status TEXT NOT NULL CHECK (status IN ('running', 'waiting', 'done', 'failed', 'stopped')),
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS notes (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    record TEXT NOT NULL UNIQUE,
    sealed BLOB NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    rev INTEGER NOT NULL DEFAULT 1,
    gone INTEGER,
    op TEXT NOT NULL DEFAULT 'put' CHECK (op IN ('put', 'delete', 'none')),
    batch TEXT
  );
  CREATE TABLE IF NOT EXISTS checkpoints (key TEXT PRIMARY KEY, record TEXT NOT NULL, version INTEGER NOT NULL, sealed BLOB NOT NULL);
  CREATE TABLE IF NOT EXISTS run_mail (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    seq INTEGER REFERENCES transcript (seq),
    record TEXT,
    sealed BLOB,
    CHECK ((seq IS NULL) = (sealed IS NOT NULL))
  );
  CREATE INDEX IF NOT EXISTS run_mail_by_run ON run_mail (run_id, id);
  CREATE TABLE IF NOT EXISTS outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    op TEXT NOT NULL DEFAULT 'put' CHECK (op IN ('put', 'delete')),
    scope TEXT NOT NULL,
    kind TEXT NOT NULL,
    record TEXT NOT NULL,
    version INTEGER NOT NULL,
    envelope BLOB NOT NULL,
    batch TEXT,
    apart INTEGER NOT NULL DEFAULT 0 CHECK (apart IN (0, 1)),
    retaken INTEGER NOT NULL DEFAULT 0 CHECK (retaken IN (0, 1)),
    together INTEGER NOT NULL DEFAULT 0 CHECK (together IN (0, 1)),
    parked_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS outbox_batches (id TEXT PRIMARY KEY, body BLOB NOT NULL, remade INTEGER NOT NULL DEFAULT 0 CHECK (remade IN (0, 1)));
  CREATE TABLE IF NOT EXISTS profile (id INTEGER PRIMARY KEY CHECK (id = 1), record TEXT NOT NULL, version INTEGER NOT NULL, sealed BLOB NOT NULL);
  CREATE TABLE IF NOT EXISTS keeping (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    record TEXT NOT NULL,
    version INTEGER NOT NULL,
    rev INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS brief (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    record TEXT NOT NULL,
    version INTEGER NOT NULL,
    rev INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS autonomy (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    record TEXT NOT NULL,
    version INTEGER NOT NULL,
    rev INTEGER NOT NULL,
    sealed BLOB NOT NULL,
    asks INTEGER CHECK (asks IN (0, 1))
  );
  CREATE TABLE IF NOT EXISTS stickers (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    record TEXT NOT NULL,
    version INTEGER NOT NULL,
    rev INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS todos (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    record TEXT NOT NULL,
    version INTEGER NOT NULL,
    rev INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS erasures (seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, thread TEXT NOT NULL, record TEXT NOT NULL UNIQUE, client_message_id TEXT);
  CREATE TABLE IF NOT EXISTS reactions (
    seq INTEGER PRIMARY KEY REFERENCES transcript (seq),
    at INTEGER NOT NULL,
    record TEXT NOT NULL UNIQUE,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sylo_reactions (
    seq INTEGER PRIMARY KEY REFERENCES transcript (seq) ON DELETE CASCADE,
    at INTEGER NOT NULL,
    record TEXT NOT NULL UNIQUE,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS threads (
    thread TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    record TEXT NOT NULL UNIQUE,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS pages (
    id TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    record TEXT NOT NULL UNIQUE,
    sealed BLOB NOT NULL,
    version INTEGER NOT NULL,
    rev INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sources (
    id TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    record TEXT NOT NULL UNIQUE,
    sealed BLOB NOT NULL,
    version INTEGER NOT NULL,
    rev INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('kept', 'deleted')),
    deleted_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS sources_by_time ON sources (at, id);
  CREATE TABLE IF NOT EXISTS feed_posts (
    id TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    gone INTEGER,
    place INTEGER,
    record TEXT NOT NULL UNIQUE,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS feed_posts_by_time ON feed_posts (at, id);
  CREATE TABLE IF NOT EXISTS feed_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    record TEXT NOT NULL,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS journal (
    seq INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    day TEXT NOT NULL,
    thread TEXT,
    notable INTEGER NOT NULL CHECK (notable IN (0, 1)),
    record TEXT NOT NULL UNIQUE,
    version INTEGER NOT NULL,
    waiting INTEGER NOT NULL CHECK (waiting IN (0, 1)),
    sealed BLOB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS journal_by_day ON journal (day, seq);
  CREATE TABLE IF NOT EXISTS journal_days (
    day TEXT PRIMARY KEY,
    summarized_seq INTEGER NOT NULL,
    summarized_at INTEGER NOT NULL,
    record TEXT NOT NULL,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  ${JOURNAL_ITEMS_SCHEMA}
  CREATE TABLE IF NOT EXISTS feed_media (
    id TEXT PRIMARY KEY,
    post TEXT NOT NULL,
    at INTEGER NOT NULL,
    record TEXT NOT NULL UNIQUE,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS feed_media_by_post ON feed_media (post, at);
  CREATE INDEX IF NOT EXISTS feed_media_by_time ON feed_media (at);
  CREATE TABLE IF NOT EXISTS voice_clips (
    id TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    thread TEXT,
    bytes INTEGER NOT NULL,
    record TEXT NOT NULL UNIQUE,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS voice_clips_by_thread ON voice_clips (thread);
  CREATE TABLE IF NOT EXISTS activity (
    seq INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    record TEXT NOT NULL UNIQUE,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS activity_by_time ON activity (at);
  CREATE TABLE IF NOT EXISTS work_ledger (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('ask', 'lane', 'hold', 'question')),
    open INTEGER NOT NULL CHECK (open IN (0, 1)),
    thread TEXT,
    froms TEXT NOT NULL,
    seen TEXT,
    at INTEGER NOT NULL,
    updated INTEGER NOT NULL,
    record TEXT NOT NULL UNIQUE,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS work_ledger_by_open ON work_ledger (open, at);
  CREATE INDEX IF NOT EXISTS work_ledger_by_thread ON work_ledger (thread);
  CREATE TABLE IF NOT EXISTS client_logs (
    seq INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    record TEXT NOT NULL UNIQUE,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS client_logs_by_time ON client_logs (at);
  CREATE TABLE IF NOT EXISTS receipts (
    seq INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    record TEXT NOT NULL UNIQUE,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS page_pictures (
    key TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    record TEXT NOT NULL UNIQUE,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS artifacts (
    id TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    changed INTEGER NOT NULL,
    version INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('writing', 'ready', 'failed')),
    kept INTEGER NOT NULL CHECK (kept IN (0, 1)),
    bytes INTEGER NOT NULL,
    seq INTEGER,
    run_id TEXT,
    thread TEXT,
    record TEXT NOT NULL UNIQUE,
    rev INTEGER NOT NULL,
    sealed BLOB NOT NULL,
    picture INTEGER CHECK (picture IN (0, 1)),
    app TEXT,
    copied INTEGER
  );
  CREATE INDEX IF NOT EXISTS artifacts_by_change ON artifacts (changed, id);
  CREATE INDEX IF NOT EXISTS artifacts_by_seq ON artifacts (seq);
  CREATE INDEX IF NOT EXISTS artifacts_by_thread ON artifacts (thread);
  CREATE TABLE IF NOT EXISTS artifact_bodies (
    id TEXT PRIMARY KEY,
    record TEXT NOT NULL UNIQUE,
    rev INTEGER NOT NULL,
    sealed BLOB NOT NULL,
    blob TEXT,
    blob_ok INTEGER NOT NULL DEFAULT 0 CHECK (blob_ok IN (0, 1))
  );
  CREATE TABLE IF NOT EXISTS ideas (
    id TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    expires INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('open', 'chatted', 'dismissed')),
    record TEXT NOT NULL UNIQUE,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ideas_by_time ON ideas (at, id);
  CREATE TABLE IF NOT EXISTS idea_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    record TEXT NOT NULL,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS know_how (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    record TEXT NOT NULL,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS apps_record (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    record TEXT NOT NULL,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  ${ATTACHMENT_SCHEMA}
  ${FILE_SCHEMA}
  ${CHAT_SCHEMA}
`;

/** Every table this store writes, for checks that read all of it. */
export const SEALED_TABLES = [
  "transcript",
  "queue",
  "runs",
  "notes",
  "checkpoints",
  "run_mail",
  "outbox",
  "outbox_batches",
  "profile",
  "keeping",
  "brief",
  "autonomy",
  "autonomy",
  "stickers",
  "todos",
  "erasures",
  "reactions",
  "sylo_reactions",
  "threads",
  "pages",
  "sources",
  "feed_posts",
  "feed_state",
  "journal",
  "journal_days",
  ...JOURNAL_ITEM_TABLES,
  "feed_media",
  "voice_clips",
  "activity",
  "work_ledger",
  "client_logs",
  "receipts",
  "page_pictures",
  "artifacts",
  "artifact_bodies",
  "ideas",
  "idea_state",
  "know_how",
  "apps_record",
  "memory_messages",
  "memory_notes",
  "memory_journal",
  ...ATTACHMENT_TABLES,
  ...FILE_TABLES,
  ...CHAT_TABLES,
] as const;

/**
 * The tables the plaintext store names too, those that refer to others first. Staging once gave accounts that store, so an account's storage
 * there can still hold its tables: their words are in the clear and their columns aren't this store's, so they go before this store's are made.
 */
const PLAIN_TABLES = [
  "queue",
  "run_mail",
  "reactions",
  "sylo_reactions",
  "transcript",
  "runs",
  "notes",
  "checkpoints",
  "profile",
  "keeping",
  "brief",
  "autonomy",
  "stickers",
  "todos",
  "erasures",
  "threads",
  "pages",
  "sources",
  "feed_posts",
  "feed_state",
  "journal",
  "journal_days",
  "work_ledger",
  ...JOURNAL_ITEM_TABLES,
  "feed_media",
  "artifacts",
  ...CHAT_TABLES,
] as const;

const STORE_ID_KEY = "storeId";
/** The highest note id a history read back showed given, when it is above every note that came back: a number, kept so no id is given twice. */
const NOTES_GIVEN_KEY = "notesGiven";
/** A number: the one-time move of notes kept with the name in them to the name as a token has run to the end. */
const NOTES_TOKENISED_KEY = "notes.tokenized";
const NOTES_TOKENISED_DONE = 2;
/** The id the move reached, so a pass a crash cut off carries on from it. */
const NOTES_TOKENISED_AT_KEY = "notes.tokenized.at";
const NOTES_TOKENISE_BATCH = 200;
/** A number: the clips kept beside messages a password was cut out of, from before such a message kept none, are gone. */
const SPOKEN_SECRETS_KEY = "voice.secrets";
/** The seq that pass reached, so one a restart cut off carries on from it. */
const SPOKEN_SECRETS_AT_KEY = "voice.secrets.at";
const SPOKEN_SECRETS_BATCH = 200;
/**
 * The erasures of this store a history read back listed and couldn't read: each one's record id and the seq it names, ids and numbers
 * only. Kept so no seq at or below one is ever given again, and so a later read can find them.
 */
const ERASURES_UNREAD_KEY = "erasuresUnread";
const POST_COLUMNS = "id, at, gone, place, record, version, sealed";
const IDEA_COLUMNS = "id, at, expires, state, record, version, sealed";
/** A kept place in the transcript: a row that holds a message's spot with no words in it, so there is nothing to seal and nothing to send. */
const KEPT_PLACE = "waiting = 1 AND length(sealed) = 0";

const MESSAGE_COLUMNS = "seq, at, author, client_message_id, message_id, run_id, card_id, record, sealed, waiting, thread";
const encoder = new TextEncoder();

type Row = Record<string, SqlStorageValue>;

/**
 * The sealed store. Writing needs a released key, except for the person's messages, which wait sealed to the scope's public key until one
 * comes; reading what's sealed needs one too. Its outbox holds the authenticated records the backend keeps (messages, erasures, notes, the
 * profile, the person's setting for what their Sylo keeps, their brief and their sticker book), the deletes of the messages an erasure took back, and those of the notes the person removed. Reactions, the person's and your
 * Sylo's own, and side threads' titles, pins and archives are sealed in this storage only, never in the outbox.
 */
export class SealedStore implements Store {
  readonly transcript: TranscriptStore;
  readonly reactions: ReactionStore;
  readonly sideThreads: SideThreadStore;
  /** The chats list (client protocol, rules 1105 to 1107): each entry sealed under `conversation` in this storage only, never in the outbox. */
  readonly chats: ChatEntryStore;
  readonly queue: QueueStore;
  readonly runs: EdgeRunStore;
  readonly mail: RunMailStore;
  readonly notes: NoteStore;
  readonly pages: PageStore;
  readonly checkpoints: CheckpointStore & { keys(prefix: string): string[] };
  readonly profile: ProfileStore;
  readonly keeping: KeepingStore;
  readonly brief: BriefStore;
  readonly autonomy: AutonomyStore;
  readonly stickers: StickerStore;
  readonly todos: TodoStore;
  readonly feed: FeedStore;
  readonly ideas: IdeaStore;
  /** What your Sylo learned about working with the person: one sealed record of `core`, kept in this object's storage alone. */
  readonly knowHow: KnowHowStore;
  /** The person's apps, saved skills and soul in use: one sealed record of `core`, kept in this object's storage alone. */
  readonly appsRecord: AppsRecordStore;
  readonly sources: SourceStore;
  readonly journal: JournalStore;
  readonly journalItems: JournalItemStore;
  readonly artifacts: ArtifactStore;
  /** The thumbnails kept beside the documents (client protocol, rules 1002 to 1009): sealed to `core`, in this object's storage alone. */
  readonly artifactThumbs: ArtifactThumbStore;
  readonly attachments: AttachmentStore;
  /** The working copy of the person's Files and their staging area (client protocol, rules 771 to 773). */
  readonly files: FileRows;
  readonly voice: VoiceStore;
  /** Where each message was written, on the message's own row, in the clear and content-free (`transcript-sent.ts`). */
  readonly sent: SentStore;
  readonly activity: ActivityStore;
  readonly workLedger: WorkLedgerStore;
  /** The devices' own diagnostic log (client protocol, rules 809 to 814): sealed in this storage only, never in the outbox. */
  readonly clientLog: ClientLogStore;
  /** The receipts your Sylo left under its replies (client protocol, rules 860 to 866): pointers, sealed in this storage only, never in the outbox. */
  readonly receipts: ReceiptStore;
  readonly pictures: PictureStore;
  readonly outbox: Outbox;
  /** Records a desk of its own seals and keeps in its own tables (a kept phone call), copied to the backend through the outbox. */
  readonly copies: RecordCopies;
  /** The sealed index search by meaning reads: derived, kept in this storage only, never in the outbox. */
  readonly memoryIndex: SealedMemoryIndex;
  readonly #sources: SealedSources;
  readonly #transcript: SealedTranscript;
  readonly #erased: ErasedRecords;
  readonly #notes: SealedNotes;
  readonly #profile: SealedProfile;
  readonly #pages: SealedPages;
  readonly #keeping: SealedKeeping;
  readonly #brief: SealedBrief;
  readonly #autonomy: SealedAutonomy;
  readonly #stickers: SealedStickers;
  readonly #todos: SealedTodos;
  readonly #journal: SealedJournal;
  readonly #journalItems: SealedJournalItems;
  readonly #artifacts: SealedArtifacts;
  readonly #attachments: SealedAttachments;
  readonly #records: Records;
  #driveRoom: DriveRoom = async () => "ok";
  #docs: DocsBinding = NO_DOCS;

  /**
   * Gives the documents, pictures and their thumbnails the Drive's one room question (`FilesDesk.growthRoom`), which is built after this store. Until it is
   * bound they ask nothing beyond their own caps.
   */
  bindDriveRoom(room: DriveRoom): void {
    this.#driveRoom = room;
  }

  /** Binds the move of the documents into `core` blobs (`files/docs-move.ts`), which is built after this store. */
  bindDocs(binding: DocsBinding): void {
    this.#docs = binding;
  }

  /** What the move reads and writes of the documents: the object copy opened, and the catalog record queued for the backend. */
  readonly docsAccess: DocsStoreAccess = {
    openObject: (record, rev, sealed) => this.#artifacts.openObject(record, rev, sealed),
    sealObject: (record, rev, payload) => this.#artifacts.sealObject(record, rev, payload),
    wordsToCopy: (limit) => this.#artifacts.wordsToCopy(limit),
    copyWords: (id) => this.#artifacts.copyWords(id),
  };

  /** Marks the documents kept before the Drive's bar that are pictures, up to `limit` of them, reading each sealed record once (needs the key). */
  settlePictures(limit: number): number {
    return this.#artifacts.settlePictures(limit);
  }

  /**
   * `log` takes the events of reads that fail, for Workers Logs and your Sylo's record (client protocol, rule 166). `totals` are what the person may keep in
   * all, from the place it runs in: none where that place's disk is the limit.
   */
  constructor(storage: DurableObjectStorage, sealer: Sealer, log: Log = logEvent, totals: Service<KeptTotals> = KEPT_TOTALS) {
    dropPlainTables(storage);
    migrateOnce(storage, SCHEMA, [
      addProvenanceColumns,
      addProvenanceIndexes,
      addReadIndexes,
      addThreadColumn,
      addSentColumn,
      addThreadIndex,
      addAttachedMessage,
      addDriveColumns,
      addTrashColumns,
      addBeside,
      addArtifactTrash,
      addOutboxOp,
      addOutboxApart,
      addOutboxRetaken,
      addOutboxTogether,
      addOutboxParked,
      addBatchRemade,
      addNoteColumns,
      addDeletedSends,
    ]);
    addFeedPlaces(storage);
    const records = new Records(storage, sealer, log);
    this.#records = records;
    this.#erased = new ErasedRecords(records);
    this.#transcript = new SealedTranscript(records, this.#erased);
    this.transcript = this.#transcript;
    this.reactions = new SealedReactions(records);
    this.sideThreads = new SealedSideThreads(records);
    this.chats = new ChatEntries(storage, records, log);
    this.#transcript.chats = this.chats;
    this.queue = new SealedQueue(records, this.#transcript);
    this.runs = new SealedRuns(records);
    this.mail = new SealedMail(records, this.#transcript);
    this.#keeping = new SealedKeeping(records);
    this.keeping = this.#keeping;
    this.#autonomy = new SealedAutonomy(records);
    this.autonomy = this.#autonomy;
    // Pages read the notes for the gate: each read waits for the call that needs it, so the notes are made after.
    this.#pages = new SealedPages(records, {
      note: (id) => this.#notes.live(id),
      named: () => this.#notes.named(),
      keeping: () => this.#keeping.read(),
    });
    this.pages = this.#pages;
    this.#sources = new SealedSources(records);
    this.sources = this.#sources;
    this.#profile = new SealedProfile(records, () => {
      this.#notes.forget();
      this.#pages.forget();
    });
    this.#notes = new SealedNotes(
      records,
      this.#pages,
      this.#sources,
      () => this.#profile.personNameNow(),
      () => this.#profile.namesNow(),
    );
    this.#pages.namesFrom(() => this.#profile.namesNow());
    // What the notes and pages hold in memory goes the moment the keys change, used or not: none of it outlives the keys it was read with.
    // The notes' record of changes is not dropped here: it holds ids only, in memory only, the same ids `SourcesDesk` keeps across a key change, and a long writer (a
    // merge at an import's end, a dreaming pass) records before its one telling: dropping it would leave the Sources rows and import counts it names stale.
    sealer.onKeysChanged?.(() => {
      this.#notes.forget();
      this.#pages.forget();
      this.#profile.forget();
    });
    this.#sources.bind(this.#notes);
    this.#transcript.onErase = (thread, at) => this.#sources.erased(thread, at);
    this.notes = this.#notes;
    this.checkpoints = new SealedCheckpoints(records);
    this.profile = this.#profile;
    this.#brief = new SealedBrief(records);
    this.brief = this.#brief;
    this.#stickers = new SealedStickers(records);
    this.stickers = this.#stickers;
    this.#todos = new SealedTodos(records);
    this.todos = this.#todos;
    this.feed = new SealedFeed(records);
    this.ideas = new SealedIdeas(records);
    this.knowHow = new SealedKnowHow(records);
    this.appsRecord = new SealedAppsRecord(records);
    this.#journal = new SealedJournal(records);
    this.journal = this.#journal;
    this.#journalItems = new SealedJournalItems(records);
    this.journalItems = this.#journalItems;
    this.#transcript.items = this.#journalItems;
    const kept = whenOffered(totals);
    const room: DriveRoom = (total, backend) => this.#driveRoom(total, backend);
    const docs = () => this.#docs;
    this.#artifacts = new SealedArtifacts(records, kept?.library, room, docs, () => this.copies);
    this.artifacts = this.#artifacts;
    this.artifactThumbs = new SealedArtifactThumbs(records, room, docs);
    this.#attachments = new SealedAttachments(records, kept?.attachmentBytes);
    this.attachments = this.#attachments;
    this.files = new FileRows(storage);
    this.#transcript.onForget = (clientMessageIds) => this.#attachments.forgetOf(clientMessageIds);
    this.voice = new SealedVoice(records);
    this.sent = new TranscriptSent(storage.sql);
    this.activity = new SealedActivity(records);
    this.workLedger = new SealedWorkLedger(records);
    this.clientLog = new SealedClientLog(records);
    this.receipts = new SealedReceipts(records);
    this.pictures = new SealedPictures(records);
    this.memoryIndex = new SealedMemoryIndex(
      storage,
      sealer,
      (local) => records.recordId(local),
      () => new SealedStoreLocked(),
    );
    this.outbox = new Outbox(
      storage,
      { notes: this.#notes, pages: this.#pages, sources: this.#sources, bodies: this.#sources.bodyKeeper },
      { keeping: this.#keeping, autonomy: this.#autonomy },
      this.#erased,
      this.#brief,
      this.#stickers,
      this.#todos,
      this.#journal.summaries,
      this.#journalItems,
      records,
    );
    this.copies = {
      put: (ctx, envelope) => {
        records.send(ctx, envelope);
      },
      drop: (ctx) => records.dropCopy(ctx),
      remakes: (scope, kind, again) => {
        records.remakers.set(`${scope}/${kind}`, again);
      },
    };
    this.outbox.opened(sealer);
  }

  /**
   * Tells `watch` of each page this store keeps, changes or removes from now on, whichever way (a write, a removal, the forget cascade, a
   * correction's cut, a read-back's repair), from inside the step that does it: ids and versions, no word. One watcher; a second replaces it.
   */
  watchPages(watch: PageWatch): void {
    this.#pages.watch = watch;
  }

  /**
   * The names at rest (`@sylo/mepedia/names`): the pages the generator wrote keep the main user's name and their primary Sylo's as tokens and are read
   * with the names held now. `tokenisePages` is the one-time move of the generator's own pages that were kept with the names themselves (`apply` false
   * only counts); `renamed` is a rename's, one version more for each page that keeps a token so that a device reads it again.
   */
  readonly names = {
    tokenisePages: (apply: boolean, wanted: readonly SeededTemplate[]): number => this.#pages.tokenise(apply, wanted),
    renamed: () => this.#pages.renamed(),
    tokeniseNotes: () => this.#notes.tokeniseKept(),
  };

  /** The clips of the messages a password was cut out of go, once for a store, a batch a call (`SealedTranscript.dropSpokenSecrets`). */
  dropSpokenSecrets(): { readonly done: boolean; readonly dropped: number; readonly skipped: number } {
    return this.#transcript.dropSpokenSecrets();
  }

  /**
   * Seals again, authenticated, each message that waits: the person's that arrived before keys, and your Sylo's from a routine that ran
   * without the conversation's, whether before a restart or since, and hands them to the outbox. Returns how many still wait: none, unless the
   * keys held don't open the epoch one waits under. The first wake with keys also gives the notes written before sources theirs (once; a
   * crash leaves the rest to the next wake).
   */
  sealWaiting(): number {
    try {
      this.#sources.backfillNow(Date.now());
    } catch (error) {
      if (!(error instanceof SealedStoreLocked || error instanceof SourcesFull)) {
        throw error;
      }
    }
    return this.#transcript.sealWaiting() + this.#journal.sealWaiting();
  }

  /**
   * Commits your Sylo's message from work that runs without the conversation's keys, such as a routine while every device sleeps: sealed to
   * the conversation's public key, it waits as the person's messages do before keys come, and reaches the backend once a session seals it
   * again (backend API spec, rule 34). A repeat of a message id answers with what was stored.
   */
  commitWaiting(message: SyloMessage, at: number): Stored<SyloMessage> {
    return this.#transcript.commitWaiting(message, at);
  }

  /**
   * Keeps the main thread's place for your Sylo's message `messageId` at `at`, before any key can seal its words: a row with no words in it, sent
   * nowhere, that a later `transcript.commit` of the same id fills in place. Takes no text and calls no sealer. False when a message already has the id.
   */
  keepPlace(messageId: string, at: number): boolean {
    return this.#transcript.keepPlace(messageId, at);
  }

  /**
   * Commits your Sylo's message as `transcript.commit` does, its words what `words` gives for the time it is written at: its kept place's when the
   * place is filled where it is, else `at`. Decided in the step that writes it, so the words always match where the message landed.
   */
  commitWords(message: Omit<SyloMessage, "text">, words: (at: number) => string, at: number): Promise<Stored<SyloMessage>> {
    return this.#transcript.commitWords(message, words, at);
  }

  /** Lets go of the place kept for `messageId`, if any. */
  dropPlace(messageId: string): void {
    this.#transcript.dropPlace(messageId);
  }

  /** Lets go of every place kept. */
  dropPlaces(): void {
    this.#transcript.dropPlaces();
  }

  /** Whether anything read from the notes is held in memory now: content-free, for checks that it goes with the keys and with a read-back. */
  holdsNotes(): boolean {
    return this.#notes.holds();
  }

  /**
   * Whether this storage has given a note an id, kept or removed since: it isn't empty then, though its transcript may be, and a history put
   * back into it would give that id to another note.
   */
  hasNotes(): boolean {
    return this.#records.sql.exec("SELECT 1 FROM notes LIMIT 1").toArray().length > 0;
  }

  /**
   * Puts back a history the backend kept, into empty storage: each message, erasure and note with the record and envelope it was read from, and
   * the profile and each note with its version too, which are already the backend's, so none goes to the outbox. New records carry on the store
   * id they were made under, new seqs on from the highest restored, an erasure's included, so no seq is given twice, and the profile's and each
   * note's next version follows; says whether the profile went back. Of a removed note only what the backend kept comes back: nothing, or for
   * the newest id ever given what is left of it, which holds none of its words, so that id is never given again. `notesGiven` is the highest
   * note id the backend listed for the store, whether or not its record could be opened: new notes take ids after it. `erased` names the
   * message records the backend still holds though an erasure it also holds took them out (their deletes never arrived): none of them is
   * among `messages`, and each one's delete is queued again here, in the same step, under the version after the one named. `unread` names
   * the erasures of the store the backend listed that couldn't be read. The caller has left out of `messages` whatever one of them may
   * have taken; they are kept here by record id and seq (`unreadErasures`), and new seqs carry on above the highest of them too, so
   * neither such an erasure's seq nor one of a message left out for it is given twice.
   */
  restore(
    storeId: string,
    messages: readonly Restored<Committed>[],
    notes: readonly RestoredNote[],
    erasures: readonly Restored<Erasure>[] = [],
    profile?: RestoredProfile,
    notesGiven = 0,
    erased: readonly { readonly record: string; readonly version: number }[] = [],
    unread: readonly UnreadErasure[] = [],
  ): boolean {
    return this.#records.storage.transactionSync(() => {
      const { sql } = this.#records;
      if (unread.length > 0) {
        this.#records.storage.kv.put(
          ERASURES_UNREAD_KEY,
          unread.map(({ record, seq }) => ({ record, seq })),
        );
      }
      for (const { value: message, record, envelope } of messages) {
        const { clientMessageId, messageId, cardId } = idsOf(message);
        sql.exec(
          "INSERT INTO transcript (seq, at, author, client_message_id, message_id, run_id, card_id, record, sealed, waiting, thread) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)",
          message.seq,
          message.at,
          message.from,
          clientMessageId,
          messageId,
          message.runId ?? null,
          cardId,
          record,
          buffer(envelope),
          message.thread ?? null,
        );
      }
      // the profile was read back with them: the name the notes are read by is read again
      this.#profile.forget();
      this.#notes.readBack(notes, notesGiven);
      for (const { value: erasure, record } of erasures) {
        sql.exec("INSERT INTO erasures (seq, at, thread, record) VALUES (?, ?, ?, ?)", erasure.seq, erasure.at, erasure.thread, record);
      }
      for (const { record, version } of erased) {
        this.#records.takeBack({ ...messageContext(record), version });
      }
      // A name given here after a restore failed is newer than the one the backend kept: it stays, and is written on under its own record.
      const named =
        profile !== undefined &&
        sql
          .exec(
            "INSERT INTO profile (id, record, version, sealed) VALUES (1, ?, ?, ?) ON CONFLICT (id) DO NOTHING RETURNING id",
            profile.record,
            profile.version,
            buffer(profile.envelope),
          )
          .toArray().length > 0;
      this.#records.adopt(storeId);
      return named;
    });
  }

  /**
   * The erasures of this store a history read back couldn't read, by record id and seq: the side-thread messages older than one were
   * left out of this storage for it and are still at the backend, neither deleted nor shown. Empty when every erasure was read.
   */
  unreadErasures(): readonly UnreadErasure[] {
    return unreadErasures(this.#records.storage);
  }

  /** Whether this storage keeps a page: a history put back into it would give another page that page's subject. */
  hasPages(): boolean {
    return this.#records.sql.exec("SELECT 1 FROM pages LIMIT 1").toArray().length > 0;
  }

  /**
   * Puts back the pages a history read from the backend holds, each with the record, version and envelope it was read from, which are the
   * backend's already, so none goes to the outbox; and queues the delete of each record `stale` names, under the version after the one
   * named: what is left of a removed page whose delete was lost with the storage, or a second page for a subject that already has one.
   * Called in the same step as `restore`.
   */
  restorePages(pages: readonly RestoredPage[], stale: readonly { readonly record: string; readonly version: number }[] = []): void {
    this.#records.storage.transactionSync(() => this.#pages.readBack(pages, stale));
  }

  /**
   * Puts back the sources a history read from the backend holds, as they are there, and what the threads erased there left behind: the
   * sources anchored in each `erasures` thread turn deleted and drop their words, and every note loses the quote of a ref to a deleted
   * source, sealed again and queued, so the backend that held the quote is told. A history never brings back a quote or a word of a
   * deleted source. Called in the same step as `restorePages`; the caller then runs the backfill.
   */
  restoreSources(
    sources: readonly RestoredSource[],
    erasures: readonly { readonly thread: string; readonly at: number }[],
    bodies: readonly RestoredBody[] = [],
  ): void {
    this.#records.storage.transactionSync(() => {
      this.#sources.readBack(sources);
      for (const erasure of erasures) {
        this.#sources.tombstone(erasure.thread, erasure.at);
      }
      this.#notes.stripQuotes(this.#sources.deletedIds());
      this.#sources.readBackBodies(bodies);
    });
  }

  /**
   * Whether this storage holds a setting for what your Sylo keeps, readable or not: one set here is newer than any the backend kept.
   */
  hasKeeping(): boolean {
    return this.#records.sql.exec("SELECT 1 FROM keeping LIMIT 1").toArray().length > 0;
  }

  /**
   * Puts back the setting a history read from the backend holds, with the record and version it holds it at, so the next change follows it
   * and nothing goes to the outbox. One set in this storage meanwhile stays: it is the person's later word. Says whether it went back.
   * What the backend holds goes back as it is, whether or not it reads as a setting: one that doesn't is read as unavailable from then
   * on (`get`), at the version given, until the person sets it again, and never as the setting that holds before any is set.
   */
  restoreKeeping(keeping: RestoredKeeping): boolean {
    return this.#keeping.readBack(keeping);
  }

  /** Whether this storage holds a brief, readable or not: one written here is newer than any the backend kept. */
  hasBrief(): boolean {
    return this.#records.sql.exec("SELECT 1 FROM brief LIMIT 1").toArray().length > 0;
  }

  /**
   * Puts back the brief a history read from the backend holds, with the record and version it holds it at, so the next change follows it
   * and nothing goes to the outbox. One written in this storage meanwhile stays: it is the later word. Says whether it went back. What the
   * backend holds goes back as it is: one that doesn't read as a brief is read as unavailable from then on, never as an empty one.
   */
  restoreBrief(brief: RestoredKeeping): boolean {
    return this.#brief.readBack(brief);
  }

  /** Whether this storage holds an autonomy level, readable or not, as `hasKeeping` says of the setting. */
  hasAutonomy(): boolean {
    return this.#records.sql.exec("SELECT 1 FROM autonomy LIMIT 1").toArray().length > 0;
  }

  /**
   * Puts back the level a history read from the backend holds, as `restoreKeeping` puts back the setting: one set in this storage meanwhile
   * stays, and what the backend holds goes back as it is, read as unavailable (acted on as conservative) when it isn't a level.
   */
  restoreAutonomy(autonomy: RestoredSetting): boolean {
    return this.#autonomy.readBack(autonomy);
  }

  /**
   * Puts back the journal a history read from the backend holds, in the caller's step: its entries and day summaries, each as the backend holds
   * it, so none goes to the outbox, and new entries carry on above the highest the backend lists (`listed`), the entries it lists but are not among `entries` included. `erased` names the entry records the backend still
   * holds though an erasure it also holds took their thread (their deletes never arrived): none of them is among `entries`, and each one's
   * delete is queued again, under the version after the one named. `erasedDays` names summary records of a day that has a newer one among `days`, which the
   * backend still holds: their deletes are queued the same way.
   */
  restoreJournal(
    entries: readonly RestoredJournalEntry[],
    days: readonly RestoredJournalDay[],
    erased: readonly { readonly record: string; readonly version: number }[] = [],
    listed = 0,
    erasedDays: readonly { readonly record: string; readonly version: number }[] = [],
  ): void {
    this.#records.storage.transactionSync(() => {
      this.#journal.readBack(entries, days, listed);
      for (const { record, version } of erased) {
        this.#records.takeBack({ ...journalEntryContext(record), version });
      }
      // Summaries a newer one of the same day replaces, read back from the backend, which still holds them.
      for (const { record, version } of erasedDays) {
        this.#records.takeBack(journalDayContext(record, version));
      }
    });
  }

  /**
   * Puts back the Journal's items and period summaries a history read from the backend holds, in the caller's step, each as the backend holds it,
   * so none goes to the outbox; new items carry on above the highest the backend lists (`listed`). `erased` names records the backend still holds
   * though they are not kept (an item of an erased thread, a summary a newer version of its period replaces): each one's delete is queued again,
   * under the version after the one named.
   */
  restoreJournalItems(
    items: readonly RestoredItem[],
    periods: readonly RestoredPeriod[],
    erased: readonly { readonly kind: string; readonly record: string; readonly version: number }[] = [],
    listed = 0,
  ): void {
    this.#records.storage.transactionSync(() => {
      this.#journalItems.readBack(items, periods, listed);
      for (const { kind, record, version } of erased) {
        this.#records.takeBack(kind === recordKinds.journalPeriod ? journalPeriodContext(record, version) : journalItemContext(record, version));
      }
    });
  }

  /**
   * Puts back the sticker books a history read from the backend holds, every store's: the book is the person's, and a sticker once earned
   * is never taken back, so none is left behind for being another store's. A book this storage made meanwhile stays and takes what the
   * others add; a single book goes back as it is; several become one, sent as one. Says whether the book changed. Needs a key when books
   * are brought together, which a read-back holds.
   */
  restoreStickers(listed: readonly RestoredStickers[]): boolean {
    return this.#records.storage.transactionSync(() => this.#stickers.readBack(listed));
  }

  /**
   * Puts back the to-do lists a history read from the backend holds, every store's: the list is the person's, and what they made of it is
   * never dropped, so none is left behind for being another store's. A list this storage made meanwhile stays and takes what the others
   * add; a single list goes back as it is; several become one, sent as one. Says whether the list changed. Needs a key when lists are brought
   * together, which a read-back holds.
   */
  restoreTodos(listed: readonly RestoredTodos[]): boolean {
    return this.#records.storage.transactionSync(() => this.#todos.readBack(listed));
  }
}

/**
 * Drops the plaintext store's tables when the transcript is one of them (its words in a `text` column). This store writes only once keys came
 * and its transcript was read, which those columns made fail, so nothing of its own sits beside them.
 */
function dropPlainTables(storage: DurableObjectStorage): void {
  const columns = storage.sql.exec("PRAGMA table_info(transcript)").toArray();
  if (!columns.some((column) => column.name === "text")) {
    return;
  }
  storage.transactionSync(() => {
    for (const table of PLAIN_TABLES) {
      storage.sql.exec(`DROP TABLE IF EXISTS ${table}`);
    }
  });
}

/** An erasure's record a history read back listed and couldn't read: its id, and the seq the id names. */
export interface UnreadErasure {
  readonly record: string;
  readonly seq: number;
}

function unreadErasures(storage: DurableObjectStorage): UnreadErasure[] {
  const kept: unknown = storage.kv.get(ERASURES_UNREAD_KEY);
  if (!Array.isArray(kept)) {
    return [];
  }
  return kept.flatMap((each: unknown) => {
    const { record, seq } = (typeof each === "object" && each !== null ? each : {}) as { record?: unknown; seq?: unknown };
    return typeof record === "string" && typeof seq === "number" && Number.isSafeInteger(seq) && seq > 0 ? [{ record, seq }] : [];
  });
}

/** A message or note read back from the backend: what it holds, and the record and envelope it came in. */
export interface Restored<T> {
  readonly value: T;
  readonly record: string;
  readonly envelope: Uint8Array;
}

/**
 * A note's record read back from the backend, at the version it holds: the note, or with `gone` what was left of one removed, which holds
 * none of its words. Beside the envelope is what the store keeps in the clear: ids, numbers and times.
 */
export interface RestoredNote {
  readonly id: number;
  readonly at: number;
  readonly record: string;
  /** The record's version at the backend, which `envelope` is sealed under. */
  readonly version: number;
  /** The note's own version, which goes up with each change of it. */
  readonly rev: number;
  readonly envelope: Uint8Array;
  readonly batch?: string;
  /** When it was removed: present exactly for what is left of a removed note. */
  readonly gone?: number;
}

/** A page's record read back from the backend, at the version it holds: what the store keeps in the clear beside the envelope. */
export interface RestoredPage {
  readonly id: string;
  readonly at: number;
  readonly record: string;
  /** The record's version at the backend, which `envelope` is sealed under. */
  readonly version: number;
  /** The page's own version. */
  readonly rev: number;
  readonly envelope: Uint8Array;
}

/** The profile read back from the backend: its record, the version the backend holds, and the envelope sealed under both. */
export interface RestoredProfile {
  readonly record: string;
  readonly version: number;
  readonly envelope: Uint8Array;
}

/**
 * The setting read back from the backend: its record, the version the backend holds, the setting's own version, and the envelope; for one
 * that can't be read as a setting, the version a set names to write it anew.
 */
export interface RestoredKeeping {
  readonly record: string;
  readonly version: number;
  readonly rev: number;
  readonly envelope: Uint8Array;
}

/** The autonomy level read back from the backend, as `RestoredKeeping` is the setting: the same four things. */
export type RestoredSetting = RestoredKeeping;

/** A sticker book read back from the backend, as the setting is, and the book it reads as at its own version; none when it can't be read. */
export interface RestoredStickers extends RestoredKeeping {
  readonly book?: StickerBook;
}

/** A to-do list read back from the backend, as the sticker book is: with the list its payload reads as at its own version; none when it can't be read. */
export interface RestoredTodos extends RestoredKeeping {
  readonly list?: TodoList;
}

/** The SQLite tables, the store's id and the sealer, shared by the parts of the store. */
class Records {
  readonly storage: DurableObjectStorage;
  readonly sql: SqlStorage;
  readonly sealer: Sealer;
  readonly log: Log;
  /** What makes a refused put of a desk's own kind again (`RecordCopies.remakes`), by scope and kind. */
  readonly remakers = new Map<string, PutAgain>();
  #storeId: string;

  constructor(storage: DurableObjectStorage, sealer: Sealer, log: Log) {
    this.storage = storage;
    this.sql = storage.sql;
    this.sealer = sealer;
    this.log = log;
    const stored: unknown = storage.kv.get(STORE_ID_KEY);
    if (typeof stored === "string") {
      this.#storeId = stored;
    } else {
      this.#storeId = encodeBase64url(crypto.getRandomValues(new Uint8Array(16)));
      storage.kv.put(STORE_ID_KEY, this.#storeId);
    }
  }

  /** Made once per storage: record ids carry it, so a storage started over never reuses one the backend holds. */
  get storeId(): string {
    return this.#storeId;
  }

  /** Carries on a history restored from the backend under its own store id, so new records follow on from its ids. */
  adopt(storeId: string): void {
    this.#storeId = storeId;
    this.storage.kv.put(STORE_ID_KEY, storeId);
  }

  recordId(local: string | number): string {
    return `${this.storeId}-${local}`;
  }

  /** Throws `SealedStoreLocked` without a key for the scopes this store seals to. */
  needKey(): void {
    if (!this.sealer.unlocked) {
      throw new SealedStoreLocked();
    }
  }

  /**
   * Puts `envelope` in the place of the put a changeset already made carries, and makes the changeset's body again under its key: the
   * backend applies that body or the one before, never both (backend API spec, rules 16 and 39).
   */
  retake(carried: { readonly id: number; readonly batch: string }, envelope: Uint8Array): void {
    this.sql.exec("UPDATE outbox SET envelope = ?, retaken = 1 WHERE id = ?", buffer(envelope), carried.id);
    const changes = this.sql.exec(`SELECT ${OUTBOX_COLUMNS} FROM outbox WHERE batch = ? ORDER BY id`, carried.batch).toArray().map(outboxChange);
    this.sql.exec("UPDATE outbox_batches SET body = ? WHERE id = ?", buffer(changesetBody(carried.batch, changes)), carried.batch);
  }

  sealJson(ctx: RecordContext, value: unknown): Uint8Array {
    return this.sealer.seal(ctx, encoder.encode(JSON.stringify(value)));
  }

  openJson(ctx: RecordContext, envelope: SqlStorageValue | Uint8Array | undefined): Record<string, unknown> {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(this.sealer.open(ctx, envelope instanceof Uint8Array ? envelope : blob(envelope))));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new TypeError("expected a sealed object");
    }
    return parsed as Record<string, unknown>;
  }

  /** Queues an authenticated envelope for the backend, in the same transaction that stored it. Answers the change's id in the outbox. */
  send(ctx: RecordContext, envelope: Uint8Array): number {
    const queued = this.sql.exec(
      "INSERT INTO outbox (op, scope, kind, record, version, envelope) VALUES ('put', ?, ?, ?, ?, ?) RETURNING id",
      ctx.scope,
      ctx.kind,
      ctx.id,
      ctx.version,
      buffer(envelope),
    );
    return integer(queued.one().id);
  }

  /**
   * Takes back from the backend a record `ctx` sent, in the transaction that erased it. A put still waiting unsent goes: the backend never
   * saw it, and the delete is of the version before it, when there was one. A put in a changeset already made and not yet answered goes too, so
   * its words leave this storage at once; that changeset's body is then made again without it (`remake`), and since the body before may have
   * been applied, the record's delete is queued after it, and made again after the version before when it was not (`Outbox.conflicted`).
   * Otherwise the backend may hold the record, and its delete is queued (backend API spec, rule 38). Answers the changeset a put was taken
   * out of, if one was.
   */
  forget(ctx: RecordContext): string | undefined {
    const put = "op = 'put' AND scope = ? AND kind = ? AND record = ?";
    const carried = this.sql.exec(`DELETE FROM outbox WHERE ${put} AND batch IS NOT NULL RETURNING batch`, ctx.scope, ctx.kind, ctx.id).toArray();
    const unsent = this.sql.exec(`DELETE FROM outbox WHERE ${put} AND batch IS NULL RETURNING version`, ctx.scope, ctx.kind, ctx.id).toArray();
    // The backend holds the version before the oldest put that never went; none, where that was the record's first.
    const held = unsent.length === 0 ? ctx.version : Math.min(...unsent.map((row) => integer(row.version))) - 1;
    if (held > 0) {
      this.takeBack({ ...ctx, version: held });
    }
    return carried[0] === undefined ? undefined : string(carried[0].batch);
  }

  /** `RecordCopies.drop`: takes back a record a desk copied, and remakes the body of a changeset that carried it. */
  dropCopy(ctx: RecordContext): void {
    // A put already in a changeset that went out unanswered is taken out of its body too, the delete after it standing in when none is left.
    const batch = this.forget(ctx);
    const filler = this.sql
      .exec("SELECT max(id) AS id FROM outbox WHERE op = 'delete' AND scope = ? AND kind = ? AND record = ? AND batch IS NULL", ctx.scope, ctx.kind, ctx.id)
      .one().id;
    if (batch !== undefined && typeof filler === "number") {
      this.remake(batch, filler);
    }
  }

  /** Queues the delete of the record `ctx` names at the backend, which holds it at `ctx.version` as far as this store knows. */
  takeBack(ctx: RecordContext): void {
    this.sql.exec(
      "INSERT INTO outbox (op, scope, kind, record, version, envelope) VALUES ('delete', ?, ?, ?, ?, X'')",
      ctx.scope,
      ctx.kind,
      ctx.id,
      ctx.version + 1,
    );
  }

  /**
   * Makes a changeset's body again under its key, from the changes it still carries, once `forget` took an erased message's put out of it:
   * the backend applies that body or the one before, never both (backend API spec, rules 16 and 39), so the erased words are not posted
   * again. A changeset left with no change takes `filler`, a put still waiting unsent (the erasure's own record), in their place rather
   * than be given up: its key is then still answered for, and the body before, should it arrive late, is refused for the key. `retaken`
   * marks the filler as no part of the body before.
   */
  remake(batch: string, filler: number): void {
    const { sql } = this;
    if (sql.exec("SELECT 1 FROM outbox WHERE batch = ? LIMIT 1", batch).toArray().length === 0) {
      sql.exec("UPDATE outbox SET batch = ?, retaken = 1 WHERE id = ? AND batch IS NULL", batch, filler);
    }
    const changes = sql.exec(`SELECT ${OUTBOX_COLUMNS} FROM outbox WHERE batch = ? ORDER BY id`, batch).toArray().map(outboxChange);
    if (changes.length === 0) {
      sql.exec("DELETE FROM outbox_batches WHERE id = ?", batch);
      return;
    }
    sql.exec("UPDATE outbox_batches SET body = ?, remade = 1 WHERE id = ?", buffer(changesetBody(batch, changes)), batch);
  }
}

export function messageContext(record: string): RecordContext {
  return { use: "record", scope: "conversation", kind: recordKinds.message, id: record, version: 1 };
}

/** An erasure's record is written once, at its first version, unless the backend held something under its id: then it is written after that. */
export function erasureContext(record: string, version = 1): RecordContext {
  return { use: "record", scope: "conversation", kind: recordKinds.erasure, id: record, version };
}

/** What a message record holds: the message as committed, and the store it was committed in. */
function messagePayload(storeId: string, message: Committed): Record<string, unknown> {
  return { v: 1, store: storeId, ...message };
}

/**
 * What an erasure tells the backend, and how each is made right there after a refusal (`Outbox`): the erasure's own record, and the delete
 * of each message it took out. Neither is ever dropped: a delete that never arrived would leave the backend the words the person erased,
 * and an erasure's record that never arrived would let a storage lost and read back hold the erased thread again.
 */
class ErasedRecords {
  readonly #records: Records;
  /** For the erasure's own record. */
  readonly erasures: Resettler = { resettle: (record, held, how) => this.#erasure(record, held, how) };
  /** For the delete of an erased message's record. */
  readonly deletes: Resettler = { resettle: (record, held, how, kind) => this.#delete(record, held, how, kind) };

  constructor(records: Records) {
    this.#records = records;
  }

  /**
   * An erasure's envelope under `ctx`: its seq, when, and the thread, with the store its record id names. All of it is in the clear in the
   * `erasures` table too (ids, numbers and a time), so it is sealed again from there, whatever the version, with nothing opened.
   */
  seal(ctx: RecordContext, erasure: Erasure): Uint8Array {
    const local = `-e${erasure.seq}`;
    const store = ctx.id.endsWith(local) ? ctx.id.slice(0, -local.length) : this.#records.storeId;
    return this.#records.sealJson(ctx, { v: 1, store, seq: erasure.seq, at: erasure.at, thread: erasure.thread });
  }

  /**
   * Makes the backend hold an erasure's record, when it holds `held` as the newest version under that id instead of what the put sent
   * expected (backend API spec, rule 40), or refused the put. The put leaves the outbox, and the erasure is sealed again from its row, under
   * the version after `held` and the epoch that is current, and queued; `apart` sends it in a changeset of its own. Says whether
   * something was queued: nothing is when this store keeps no such erasure. Runs in the caller's transaction; throws without a key for
   * `conversation`, changing nothing, so the put it stands for is never let go.
   */
  #erasure(record: string, held: number, how: { readonly apart: boolean }): boolean {
    const { sql } = this.#records;
    const row = sql.exec("SELECT seq, at, thread FROM erasures WHERE record = ?", record).toArray()[0];
    if (row === undefined) {
      sql.exec("DELETE FROM outbox WHERE scope = 'conversation' AND kind = ? AND record = ?", recordKinds.erasure, record);
      return false;
    }
    const ctx = erasureContext(record, held + 1);
    const sealed = this.seal(ctx, { seq: integer(row.seq), at: integer(row.at), thread: string(row.thread) });
    sql.exec("DELETE FROM outbox WHERE scope = 'conversation' AND kind = ? AND record = ?", recordKinds.erasure, record);
    this.#queue("put", ctx, sealed, how.apart);
    return true;
  }

  /**
   * Makes the backend delete an erased message's record, when it holds `held` as the record's newest version instead of what the delete
   * sent expected, or refused the delete. The delete is queued again under the version after `held`; `apart` sends it after everything
   * else: in a changeset of its own, or, with `together`, in one it shares with the other deletes set apart that way and with nothing
   * else (`Outbox.next`). Nothing is queued when nothing is left there to delete: a record never written (the put the delete followed
   * never arrived), or, with `ended`, a version that did follow and is a deletion already (rule 38). Says whether something was queued. A
   * delete holds no envelope, so it needs no key.
   */
  #delete(record: string, held: number, how: { readonly apart: boolean; readonly ended: boolean; readonly together?: boolean }, kind?: string): boolean {
    const { sql } = this.#records;
    // A journal entry of an erased thread, or one past its retention, is deleted the same way a message is: never dropped.
    const entry = kind === recordKinds.journalEntry;
    const ctx = entry ? journalEntryContext(record, held + 1) : { ...messageContext(record), version: held + 1 };
    sql.exec("DELETE FROM outbox WHERE op = 'delete' AND scope = ? AND kind = ? AND record = ?", ctx.scope, ctx.kind, record);
    if (held === 0 || how.ended) {
      return false;
    }
    this.#queue("delete", ctx, undefined, how.apart, how.apart && how.together === true);
    return true;
  }

  #queue(op: "put" | "delete", ctx: RecordContext, envelope?: Uint8Array, apart = false, together = false): void {
    this.#records.sql.exec(
      "INSERT INTO outbox (op, scope, kind, record, version, envelope, apart, together) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      op,
      ctx.scope,
      ctx.kind,
      ctx.id,
      ctx.version,
      buffer(envelope ?? new Uint8Array()),
      apart ? 1 : 0,
      together ? 1 : 0,
    );
  }
}

class SealedTranscript implements TranscriptStore {
  readonly #records: Records;
  readonly #erased: ErasedRecords;
  /** What else an erasure of a side thread does in its step: the sources it turns deleted and the quotes it strips. Set once by the store. */
  onErase: ((thread: string, at: number) => { readonly sources: string[]; readonly notesChanged: boolean }) | undefined;
  /** What else taking messages out does in the same step: the attachments they named go with them (rule 555). Set once by the store. */
  onForget: ((clientMessageIds: readonly string[]) => number) | undefined;
  /** The Journal's items, which an erasure takes with the thread they were made in. Set once by the store. */
  items: SealedJournalItems | undefined;
  /** The chats list, whose entry a deleted message's thread is fitted to in the same step (client protocol, rule 1105). Set once by the store. */
  chats: Pick<ChatEntryStore, "refit"> | undefined;

  constructor(records: Records, erased: ErasedRecords) {
    this.#records = records;
    this.#erased = erased;
  }

  async admit(message: PersonRecord, at: number, toRun?: string): Promise<Stored<PersonMessage>> {
    const { storage, sql } = this.#records;
    // One transaction, so a message is never committed without being queued or mailed, and seq has no gaps.
    return storage.transactionSync(() => {
      const stored = this.#find("client_message_id", message.clientMessageId);
      if (stored !== undefined) {
        return { message: this.#repeat(stored, message), created: false };
      }
      const gone = this.#deletedRepeat(message);
      if (gone !== undefined) {
        return gone;
      }
      const seq = this.#nextSeq();
      const committed: Committed<PersonRecord> = { ...message, seq, at };
      const record = this.#records.recordId(seq);
      const ctx = messageContext(record);
      const plaintext = encoder.encode(JSON.stringify(messagePayload(this.#records.storeId, committed)));
      const waiting = !this.#records.sealer.unlocked;
      const sealed = waiting ? this.#records.sealer.sealToWait(ctx, plaintext) : this.#records.sealer.seal(ctx, plaintext);
      sql.exec(
        `INSERT INTO transcript (seq, at, author, client_message_id, run_id, card_id, record, sealed, waiting, thread) VALUES (?, ?, 'person', ?, ?, ?, ?, ?, ?, ?)`,
        seq,
        at,
        message.clientMessageId,
        message.runId ?? null,
        message.cardId ?? null,
        record,
        buffer(sealed),
        waiting ? 1 : 0,
        message.thread ?? null,
      );
      if (toRun === undefined) {
        sql.exec("INSERT INTO queue (seq) VALUES (?)", seq);
      } else {
        sql.exec("INSERT INTO run_mail (run_id, at, seq) VALUES (?, ?, ?)", toRun, at, seq);
      }
      if (!waiting) {
        this.#records.send(ctx, sealed);
      }
      return { message: committed, created: true };
    });
  }

  async record(message: PersonRecord, at: number): Promise<Stored<PersonMessage>> {
    const { storage, sql } = this.#records;
    return storage.transactionSync(() => {
      this.#records.needKey();
      const stored = this.#find("client_message_id", message.clientMessageId);
      if (stored !== undefined) {
        return { message: this.#repeat(stored, message), created: false };
      }
      const gone = this.#deletedRepeat(message);
      if (gone !== undefined) {
        return gone;
      }
      const seq = this.#nextSeq();
      const committed: Committed<PersonRecord> = { ...message, seq, at };
      const record = this.#records.recordId(seq);
      const ctx = messageContext(record);
      const sealed = this.#records.sealJson(ctx, messagePayload(this.#records.storeId, committed));
      sql.exec(
        `INSERT INTO transcript (seq, at, author, client_message_id, run_id, card_id, record, sealed, waiting, thread) VALUES (?, ?, 'person', ?, ?, ?, ?, ?, 0, ?)`,
        seq,
        at,
        message.clientMessageId,
        message.runId ?? null,
        message.cardId ?? null,
        record,
        buffer(sealed),
        message.thread ?? null,
      );
      this.#records.send(ctx, sealed);
      return { message: committed, created: true };
    });
  }

  /**
   * A repeat answers with what was stored. While its words wait, or no key is held, they stay sealed: the repeat's own stand in, since only
   * `seq` and `at` answer a repeat (client protocol, rule 18).
   */
  #repeat(row: Row, message: PersonRecord): Committed<PersonMessage> {
    if (row.waiting === 1 || !this.#records.sealer.unlocked) {
      return { ...message, seq: integer(row.seq), at: integer(row.at) };
    }
    return asPerson(this.read(row));
  }

  /** A resend of a message deleted since is a repeat too (rule 18): its own stand-in at the seq the message had, with the deletion that took it. */
  #deletedRepeat(message: PersonRecord): Stored<PersonMessage> | undefined {
    const deletion = deletionOfSend(this.#records.sql, message.clientMessageId);
    return deletion === undefined ? undefined : { message: { ...message, seq: deletion.message, at: deletion.at }, created: false, deleted: deletion };
  }

  async commit(given: SyloMessage, at: number): Promise<Stored<SyloMessage>> {
    return this.commitWords(given, () => given.text, at);
  }

  /** `commit`, with the words for the time the message is written at (`SealedStore.commitWords`). */
  async commitWords(given: Omit<SyloMessage, "text">, words: (at: number) => string, at: number): Promise<Stored<SyloMessage>> {
    // A leading literal-line separator is the edge's own alone (rule 982).
    const messageAt = (when: number): SyloMessage => keptSylo({ ...given, text: words(when) });
    const { storage, sql } = this.#records;
    return storage.transactionSync(() => {
      const stored = this.#find("message_id", given.messageId);
      if (stored !== undefined && !isPlace(stored)) {
        const seq = integer(stored.seq);
        const storedAt = integer(stored.at);
        return { message: stored.waiting === 1 ? { ...messageAt(storedAt), seq, at: storedAt } : asSylo(this.read(stored)), created: false };
      }
      if (stored !== undefined) {
        // A kept place is filled where it is while it is still the thread's end and the message is the main thread's; otherwise it is let go and the message appended.
        if (this.#standsRow(stored) && given.thread === undefined) {
          const filled: Committed<SyloMessage> = { ...messageAt(integer(stored.at)), seq: integer(stored.seq), at: integer(stored.at) };
          const ctx = messageContext(string(stored.record));
          // Locked, this throws and the place stays: a fill never settles without its words sealed.
          const sealed = this.#records.sealJson(ctx, messagePayload(this.#records.storeId, filled));
          sql.exec("UPDATE transcript SET sealed = ?, waiting = 0, run_id = ? WHERE seq = ?", buffer(sealed), given.runId ?? null, filled.seq);
          this.#records.send(ctx, sealed);
          return { message: filled, created: true };
        }
        this.#dropPlaceRows("seq = ?", integer(stored.seq));
      }
      const seq = this.#nextSeq();
      const committed: Committed<SyloMessage> = { ...messageAt(at), seq, at };
      const record = this.#records.recordId(seq);
      const ctx = messageContext(record);
      const sealed = this.#records.sealJson(ctx, messagePayload(this.#records.storeId, committed));
      sql.exec(
        "INSERT INTO transcript (seq, at, author, message_id, run_id, record, sealed, waiting, thread) VALUES (?, ?, 'sylo', ?, ?, ?, ?, 0, ?)",
        seq,
        at,
        committed.messageId,
        committed.runId ?? null,
        record,
        buffer(sealed),
        committed.thread ?? null,
      );
      this.#records.send(ctx, sealed);
      return { message: committed, created: true };
    });
  }

  commitWaiting(given: SyloMessage, at: number): Stored<SyloMessage> {
    const message = keptSylo(given);
    const { storage, sql } = this.#records;
    return storage.transactionSync(() => {
      const stored = this.#find("message_id", message.messageId);
      if (stored !== undefined) {
        return { message: { ...message, seq: integer(stored.seq), at: integer(stored.at) }, created: false };
      }
      const seq = this.#nextSeq();
      const committed: Committed<SyloMessage> = { ...message, seq, at };
      const record = this.#records.recordId(seq);
      const plaintext = encoder.encode(JSON.stringify(messagePayload(this.#records.storeId, committed)));
      const sealed = this.#records.sealer.sealToWait(messageContext(record), plaintext);
      sql.exec(
        "INSERT INTO transcript (seq, at, author, message_id, run_id, record, sealed, waiting, thread) VALUES (?, ?, 'sylo', ?, ?, ?, ?, 1, ?)",
        seq,
        at,
        message.messageId,
        message.runId ?? null,
        record,
        buffer(sealed),
        message.thread ?? null,
      );
      return { message: committed, created: true };
    });
  }

  keepPlace(messageId: string, at: number): boolean {
    const { storage, sql } = this.#records;
    return storage.transactionSync(() => {
      const stored = this.#find("message_id", messageId);
      if (stored !== undefined) {
        return isPlace(stored);
      }
      const seq = this.#nextSeq();
      // No words and no sealer: the row is what a waiting row keeps in the clear, with an empty envelope, and nothing is sent.
      sql.exec(
        "INSERT INTO transcript (seq, at, author, message_id, record, sealed, waiting) VALUES (?, ?, 'sylo', ?, ?, ?, 1)",
        seq,
        at,
        messageId,
        this.#records.recordId(seq),
        buffer(new Uint8Array(0)),
      );
      return true;
    });
  }

  dropPlace(messageId: string): void {
    this.#dropPlaceRows("message_id = ?", messageId);
  }

  dropPlaces(): void {
    this.#dropPlaceRows("1");
  }

  /** The places `where` names go, with any reaction kept on their seqs, as a message's go with it (`#dropMessages`): a seq given again starts bare. */
  #dropPlaceRows(where: string, ...bindings: SqlStorageValue[]): void {
    const { sql } = this.#records;
    const places = `SELECT seq FROM transcript WHERE ${where} AND ${KEPT_PLACE}`;
    sql.exec(`DELETE FROM reactions WHERE seq IN (${places})`, ...bindings);
    sql.exec(`DELETE FROM sylo_reactions WHERE seq IN (${places})`, ...bindings);
    sql.exec(`DELETE FROM transcript WHERE ${where} AND ${KEPT_PLACE}`, ...bindings);
  }

  // A client drops a message at or below the highest seq it holds, so a fill below anything a device may hold would be lost to it.
  #standsRow(place: Row): boolean {
    const { sql } = this.#records;
    const seq = integer(place.seq);
    const above = sql.exec(`SELECT 1 FROM transcript WHERE seq > ? AND NOT (${KEPT_PLACE}) LIMIT 1`, seq).toArray().length > 0;
    if (above) {
      return false;
    }
    const erased = sql.exec("SELECT 1 FROM erasures WHERE seq > ? LIMIT 1", seq).toArray().length > 0;
    return !erased && unreadErasures(this.#records.storage).every((erasure) => erasure.seq < seq);
  }

  async acked(clientMessageId: string): Promise<{ readonly seq: number; readonly at: number } | undefined> {
    const row = this.#find("client_message_id", clientMessageId);
    if (row !== undefined) {
      return { seq: integer(row.seq), at: integer(row.at) };
    }
    const deletion = deletionOfSend(this.#records.sql, clientMessageId);
    return deletion === undefined ? undefined : { seq: deletion.message, at: deletion.at };
  }

  // A kept place is no message: a mark taken at its seq would pass over the message that fills it later. No other row takes its seq while it is kept.
  async latestSeq(): Promise<number> {
    return this.#highestSeq(`NOT (${KEPT_PLACE})`);
  }

  async exists(seqs: readonly number[]): Promise<ReadonlySet<number>> {
    return new Set(seqs.filter((seq) => this.#records.sql.exec(`SELECT 1 FROM transcript WHERE seq = ? AND NOT (${KEPT_PLACE})`, seq).toArray().length > 0));
  }

  async latest(afterSeq: number, limit: number): Promise<readonly Committed[]> {
    const rows = this.#records.sql
      .exec(
        `SELECT ${MESSAGE_COLUMNS} FROM (SELECT * FROM transcript WHERE seq > ? AND NOT (${KEPT_PLACE}) ORDER BY seq DESC LIMIT ?) ORDER BY seq`,
        afterSeq,
        limit,
      )
      .toArray();
    return this.readable(rows);
  }

  async heads(afterSeq: number, limit: number): Promise<readonly MessageHead[]> {
    // The same rows `latest` reads, from the columns in the clear: nothing is opened.
    return this.#records.sql
      .exec(
        `SELECT seq, author, run_id, card_id, thread, waiting FROM (SELECT * FROM transcript WHERE seq > ? AND NOT (${KEPT_PLACE}) ORDER BY seq DESC LIMIT ?) ORDER BY seq`,
        afterSeq,
        limit,
      )
      .toArray()
      .flatMap((row) => (row.waiting === 1 ? [] : [messageHead(row)]));
  }

  async between(fromAt: number, beforeAt: number, limit: number): Promise<readonly MessageHead[]> {
    // The columns in the clear, as `heads` reads them: nothing is opened.
    return this.#records.sql
      .exec(
        `SELECT seq, author, run_id, card_id, thread, waiting FROM (SELECT * FROM transcript WHERE at >= ? AND at < ? AND NOT (${KEPT_PLACE}) ORDER BY seq DESC LIMIT ?) ORDER BY seq`,
        fromAt,
        beforeAt,
        limit,
      )
      .toArray()
      .flatMap((row) => (row.waiting === 1 ? [] : [messageHead(row)]));
  }

  async byId(id: string): Promise<Committed | undefined> {
    const row = this.#find("client_message_id", id) ?? this.#find("message_id", id);
    return row === undefined ? undefined : this.readable([row])[0];
  }

  async bySeqs(seqs: readonly number[]): Promise<readonly Committed[]> {
    if (seqs.length === 0) {
      return [];
    }
    const rows = this.#records.sql
      .exec(`SELECT ${MESSAGE_COLUMNS} FROM transcript WHERE seq IN (SELECT value FROM json_each(?)) ORDER BY seq`, JSON.stringify(seqs))
      .toArray();
    return this.readable(rows);
  }

  async around(seq: number, thread: string | undefined, before: number, after: number): Promise<Around> {
    const { sql } = this.#records;
    const kept = thread ?? null;
    const at = sql.exec(`SELECT ${MESSAGE_COLUMNS} FROM transcript WHERE seq = ? AND thread IS ?`, seq, kept).toArray();
    if (at.length === 0) {
      return { held: false, messages: [], moreBefore: false, moreAfter: false };
    }
    // One more than asked for each side says whether the thread goes on. A message still waiting for a key can't be read and is left out.
    const earlier = sql
      .exec(`SELECT ${MESSAGE_COLUMNS} FROM transcript WHERE seq < ? AND thread IS ? ORDER BY seq DESC LIMIT ?`, seq, kept, before + 1)
      .toArray();
    const later = sql.exec(`SELECT ${MESSAGE_COLUMNS} FROM transcript WHERE seq > ? AND thread IS ? ORDER BY seq LIMIT ?`, seq, kept, after + 1).toArray();
    return {
      held: true,
      messages: this.readable([...earlier.slice(0, before).reverse(), ...at, ...later.slice(0, after)]),
      moreBefore: earlier.length > before,
      moreAfter: later.length > after,
    };
  }

  async newest(thread: string | undefined, count: number): Promise<Around> {
    const { sql } = this.#records;
    const kept = thread ?? null;
    // One more than asked for says whether the thread goes on below. A message still waiting for a key can't be read: it is passed over, so the
    // newest readable ones are found however many wait above them (a page of waiting messages must not look like a thread with none).
    const rows = sql.exec(`SELECT ${MESSAGE_COLUMNS} FROM transcript WHERE thread IS ? AND waiting = 0 ORDER BY seq DESC LIMIT ?`, kept, count + 1).toArray();
    const held = rows.length > 0 || sql.exec("SELECT 1 FROM transcript WHERE thread IS ? LIMIT 1", kept).toArray().length > 0;
    return {
      held,
      messages: this.readable(rows.slice(0, count).reverse()),
      moreBefore: rows.length > count,
      moreAfter: false,
    };
  }

  async older(beforeSeq: number | undefined, limit: number): Promise<Older> {
    // One more than asked for says whether the transcript goes on below. A message still waiting for a key can't be read and is left out.
    const rows = this.#records.sql
      .exec(`SELECT ${MESSAGE_COLUMNS} FROM transcript WHERE seq < ? ORDER BY seq DESC LIMIT ?`, beforeSeq ?? Number.MAX_SAFE_INTEGER, limit + 1)
      .toArray();
    const looked = rows.slice(0, limit);
    const lowest = looked.at(-1)?.seq;
    return {
      messages: this.readable(looked),
      looked: looked.length,
      ...(lowest === undefined ? {} : { lowest: integer(lowest) }),
      more: rows.length > limit,
    };
  }

  async erase(thread: string, at: number): Promise<ThreadErased> {
    const { storage, sql, sealer } = this.#records;
    // The runs started in the thread are found by opening them, and the erasure is sealed with a key.
    if (!sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    // One transaction, so no message outlives its thread's erasure, and none goes without its delete queued for the backend.
    return storage.transactionSync(() => {
      const rows = sql.exec("SELECT seq, record, waiting FROM transcript WHERE thread = ? ORDER BY seq", thread).toArray();
      const entries = sql.exec("SELECT seq, record, version, waiting, day, notable FROM journal WHERE thread = ?", thread).toArray();
      const documents = sql.exec("SELECT id FROM artifacts WHERE thread = ?", thread).toArray();
      sql.exec("DELETE FROM voice_clips WHERE thread = ?", thread);
      const before = sql.exec("SELECT seq, at FROM erasures WHERE thread = ? ORDER BY seq DESC LIMIT 1", thread).toArray()[0];
      const items = this.items?.holdsThread(thread) === true;
      if (rows.length === 0 && entries.length === 0 && documents.length === 0 && !items && before !== undefined) {
        return { erasure: { seq: integer(before.seq), at: integer(before.at), thread }, created: false };
      }
      // Taken before the messages go, so it's above theirs: no seq is ever given twice.
      const seq = this.#nextSeq();
      for (const runId of this.#endedRunsIn(thread)) {
        sql.exec("DELETE FROM run_mail WHERE run_id = ?", runId);
        sql.exec("DELETE FROM runs WHERE run_id = ?", runId);
      }
      // The erasure's record is queued before the deletes, so the backend holds it no later than the first of them: a thread of more
      // messages than one changeset carries is then never half deleted there with nothing to say it was erased, and a storage lost
      // meanwhile reads the erasure back and leaves the rest of the thread out (`History`).
      const record = this.#records.recordId(`e${seq}`);
      const ctx = erasureContext(record);
      const sealed = this.#erased.seal(ctx, { seq, at, thread });
      sql.exec("INSERT INTO erasures (seq, at, thread, record) VALUES (?, ?, ?, ?)", seq, at, thread, record);
      const erasurePut = this.#records.send(ctx, sealed);
      const unloaded = new Set<string>();
      // The pictures and files the thread's messages named go with them (rule 555).
      this.onForget?.(
        sql
          .exec("SELECT client_message_id FROM transcript WHERE thread = ? AND client_message_id IS NOT NULL", thread)
          .toArray()
          .map((row) => string(row.client_message_id)),
      );
      this.#dropMessages(rows, unloaded);
      this.#dropJournal(entries, unloaded);
      // The Journal's items that rest on the thread go in this step, with the summaries over them; the work that remains is owed in the same step.
      const journalDays = this.items?.withdrawNow({ kind: "thread", thread }, unloaded, true).days ?? [];
      const erasedDocuments = documents.map((row) => string(row.id));
      for (const id of erasedDocuments) {
        eraseDocument(this.#records, id, unloaded);
      }
      // A changeset already made carried some of them: it is not sent again as it was, with words the person has now erased.
      for (const batch of unloaded) {
        this.#records.remake(batch, erasurePut);
      }
      sql.exec("DELETE FROM threads WHERE thread = ?", thread);
      // Its chat entry goes with it (client protocol, rule 1105).
      sql.exec("DELETE FROM chats WHERE kind = 'side' AND id = ?", thread);
      // The words that rest on the thread go in the same step: its sources turn deleted and the notes lose the quotes.
      return {
        erasure: { seq, at, thread },
        created: true,
        ...this.#erasedWords(thread, at),
        ...(erasedDocuments.length === 0 ? {} : { artifacts: erasedDocuments }),
        ...(journalDays.length === 0 ? {} : { journalDays }),
      };
    });
  }

  /**
   * Once for a store: the clip of each message a password was cut out of goes, as its audio still says the password (rule 536; a message made now keeps
   * none). One batch of messages a call, `done` once there are no more. Code's own mark in the text tells such a message, and a message that doesn't
   * open is counted and left. A locked store throws and keeps its place.
   */
  dropSpokenSecrets(): { readonly done: boolean; readonly dropped: number; readonly skipped: number } {
    const { storage, sql } = this.#records;
    const { kv } = storage;
    if (kv.get(SPOKEN_SECRETS_KEY) !== undefined) {
      return { done: true, dropped: 0, skipped: 0 };
    }
    this.#records.needKey();
    return storage.transactionSync(() => {
      const from = kv.get(SPOKEN_SECRETS_AT_KEY);
      // One still waiting for a key was never given a clip.
      const rows = sql
        .exec(
          `SELECT ${MESSAGE_COLUMNS} FROM transcript WHERE author = 'person' AND waiting = 0 AND seq > ? AND EXISTS (SELECT 1 FROM voice_clips) ORDER BY seq LIMIT ?`,
          typeof from === "number" ? from : 0,
          SPOKEN_SECRETS_BATCH,
        )
        .toArray();
      const each = rows.map((row) => this.#dropSpokenSecret(row));
      const dropped = each.filter((what) => what === "dropped").length;
      const skipped = each.filter((what) => what === "unread").length;
      const last = rows.at(-1);
      if (last !== undefined && rows.length === SPOKEN_SECRETS_BATCH) {
        kv.put(SPOKEN_SECRETS_AT_KEY, integer(last.seq));
        return { done: false, dropped, skipped };
      }
      kv.delete(SPOKEN_SECRETS_AT_KEY);
      kv.put(SPOKEN_SECRETS_KEY, 1);
      return { done: true, dropped, skipped };
    });
  }

  #dropSpokenSecret(row: Row): "dropped" | "left" | "unread" {
    let message: Committed;
    try {
      message = this.read(row);
    } catch (error) {
      if (wantsKey(error)) {
        throw error;
      }
      return "unread";
    }
    const said = message.from === "person" ? recordOf(message) : undefined;
    const clip = said?.text.includes(KEPT_OUT) === true ? said.voice?.clip : undefined;
    return clip !== undefined && this.#records.sql.exec("DELETE FROM voice_clips WHERE id = ? RETURNING id", clip).toArray().length > 0 ? "dropped" : "left";
  }

  /** The pictures and files a message named, and its voice clip, go with it (rule 555). */
  #dropExtras(row: Row): void {
    if (typeof row.client_message_id === "string") {
      this.onForget?.([row.client_message_id]);
    }
    if (row.waiting !== 0) {
      return;
    }
    const message = this.read(row);
    const clip = message.from === "person" ? recordOf(message).voice?.clip : undefined;
    if (clip !== undefined) {
      this.#records.sql.exec("DELETE FROM voice_clips WHERE id = ?", clip);
    }
  }

  /** The thread's messages go with what hangs on them, their deletes queued; `unloaded` gets the changesets already made that carried them. */
  #dropMessages(rows: readonly Record<string, SqlStorageValue>[], unloaded: Set<string>): void {
    const { sql } = this.#records;
    for (const row of rows) {
      const gone = integer(row.seq);
      sql.exec("DELETE FROM run_mail WHERE seq = ?", gone);
      sql.exec("DELETE FROM queue WHERE seq = ?", gone);
      sql.exec("DELETE FROM reactions WHERE seq = ?", gone);
      sql.exec("DELETE FROM sylo_reactions WHERE seq = ?", gone);
      sql.exec("DELETE FROM memory_messages WHERE seq = ?", gone);
      sql.exec("DELETE FROM transcript WHERE seq = ?", gone);
      // One still waiting was never sealed with a key, so it was never sent.
      const carriedBy = row.waiting === 0 ? this.#records.forget(messageContext(string(row.record))) : undefined;
      if (carriedBy !== undefined) {
        unloaded.add(carriedBy);
      }
    }
  }

  /** The thread's journal entries go in the same step, with their deletes queued as the messages' are: none outlives its thread. */
  #dropJournal(entries: readonly Record<string, SqlStorageValue>[], unloaded: Set<string>): void {
    const { sql } = this.#records;
    for (const row of entries) {
      // A day's summary made from an entry that goes is made of what the person erased: it goes too, and the desk writes the day's again.
      const summary = row.notable === 1 ? sql.exec("SELECT summarized_seq FROM journal_days WHERE day = ?", string(row.day)).toArray()[0] : undefined;
      if (summary !== undefined && integer(summary.summarized_seq) >= integer(row.seq)) {
        forgetDaySummary(this.#records, string(row.day), unloaded);
      }
      sql.exec("DELETE FROM journal WHERE seq = ?", integer(row.seq));
      const carriedBy = row.waiting === 0 ? this.#records.forget(journalEntryContext(string(row.record), integer(row.version))) : undefined;
      if (carriedBy !== undefined) {
        unloaded.add(carriedBy);
      }
    }
  }

  async erasures(afterSeq: number): Promise<readonly Erasure[]> {
    const rows = this.#records.sql.exec("SELECT seq, at, thread FROM erasures WHERE seq > ? ORDER BY seq", afterSeq).toArray();
    return rows
      .map((row) => ({ seq: integer(row.seq), at: integer(row.at), thread: string(row.thread) }))
      .filter((erasure) => deletedMessage(erasure) === undefined);
  }

  async deletions(afterSeq: number): Promise<readonly MessageDeletion[]> {
    const rows = this.#records.sql.exec("SELECT seq, at, thread FROM erasures WHERE seq > ? ORDER BY seq", afterSeq).toArray();
    return rows.flatMap((row) => {
      const message = deletedMessage({ thread: string(row.thread) });
      return message === undefined ? [] : [{ seq: integer(row.seq), at: integer(row.at), message }];
    });
  }

  async deleteMessage(seq: number, at: number): Promise<MessageDeleted | undefined> {
    const { storage, sql, sealer } = this.#records;
    // The deletion's record is sealed with a key, and the message's voice clip is found by opening it.
    if (!sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    // One transaction, so no message outlives its deletion, and none goes without its delete queued for the backend.
    return storage.transactionSync(() => {
      const marker = deletedThread(seq);
      // A kept place is no message: one named is answered as a seq that holds none.
      const row = sql.exec(`SELECT ${MESSAGE_COLUMNS} FROM transcript WHERE seq = ? AND NOT (${KEPT_PLACE})`, seq).toArray()[0];
      const before = sql.exec("SELECT seq, at FROM erasures WHERE thread = ? ORDER BY seq DESC LIMIT 1", marker).toArray()[0];
      if (row === undefined || (row.author === "person" && row.card_id !== null)) {
        return before === undefined ? undefined : { deletion: { seq: integer(before.seq), at: integer(before.at), message: seq }, created: false };
      }
      // Taken before the message goes, so it's above its seq: no seq is ever given twice.
      const next = this.#nextSeq();
      const record = this.#records.recordId(`e${next}`);
      const ctx = erasureContext(record);
      const sealed = this.#erased.seal(ctx, { seq: next, at, thread: marker });
      // The person's id stays with the tombstone, so a resend of the message is answered as a repeat and never stored again (rule 18). An id an
      // earlier tombstone holds (its message stored again, from the history read back) moves to this one, so a resend answers with the latest deletion.
      sql.exec("UPDATE erasures SET client_message_id = NULL WHERE client_message_id = ?", row.client_message_id);
      sql.exec("INSERT INTO erasures (seq, at, thread, record, client_message_id) VALUES (?, ?, ?, ?, ?)", next, at, marker, record, row.client_message_id);
      const erasurePut = this.#records.send(ctx, sealed);
      const unloaded = new Set<string>();
      this.#dropExtras(row);
      sql.exec("DELETE FROM queue WHERE seq = ?", seq);
      this.#dropMessages([row], unloaded);
      // The Journal's items made from the message go in this step, with the summaries over them; the work that remains is owed in the same step.
      const thread = row.thread === null ? undefined : string(row.thread);
      // Its thread's chat entry is fitted to the messages left, so the deleted one's time doesn't stay beside the thread's id.
      if (thread !== undefined) {
        this.chats?.refit(thread, at);
      }
      const journalDays = this.items?.withdrawNow({ kind: "message", thread, seq, at: integer(row.at) }, unloaded, true).days ?? [];
      for (const batch of unloaded) {
        this.#records.remake(batch, erasurePut);
      }
      return deletedResult({ seq: next, at, message: seq }, thread, journalDays);
    });
  }

  /** What else the erasure of `thread` did, for the one who asked: the sources it turned deleted and whether a note lost a quote. */
  #erasedWords(thread: string, at: number): { readonly sources?: string[]; readonly notesChanged?: boolean } {
    const { sources, notesChanged } = this.onErase?.(thread, at) ?? { sources: [], notesChanged: false };
    return sources.length === 0 ? {} : { sources, notesChanged };
  }

  /** The runs started in `thread` that have ended. Their thread is sealed with them, so each is opened; one that doesn't open stays. */
  #endedRunsIn(thread: string): string[] {
    const found: string[] = [];
    for (const row of this.#records.sql.exec("SELECT run_id, version, sealed FROM runs WHERE status NOT IN ('running', 'waiting')")) {
      const runId = string(row.run_id);
      try {
        if (this.#records.openJson(runContext(runId, integer(row.version)), row.sealed).thread === thread) {
          found.push(runId);
        }
      } catch (error) {
        if (error instanceof SealedStoreLocked) {
          throw error;
        }
        this.#records.log("thread.run_unread", {});
      }
    }
    return found;
  }

  /** The messages of `rows` that can be read: one still waiting can't be until it is sealed again, and is left out. */
  readable(rows: readonly Row[]): Committed[] {
    return rows.flatMap((row) => (row.waiting === 1 ? [] : [this.read(row)]));
  }

  /** A row's message, opened from its envelope. */
  read(row: Row): Committed {
    const payload = this.#records.openJson(messageContext(string(row.record)), row.sealed);
    // The envelope's context names this row's record, so its words are this row's; its metadata comes from the row.
    return readMessage(row, String(payload.text), payload);
  }

  sealWaiting(): number {
    const { storage, sql, sealer } = this.#records;
    if (!sealer.unlocked) {
      return this.#countWaiting();
    }
    // Only envelopes this storage holds are sealed again: the core can't tell one this object sealed from one anyone with the bundle sealed.
    for (const row of sql.exec("SELECT seq, record, sealed FROM transcript WHERE waiting = 1 AND length(sealed) > 0 ORDER BY seq").toArray()) {
      const ctx = messageContext(string(row.record));
      const resealed = sealer.sealWaiting(ctx, blob(row.sealed));
      if (!resealed.ok) {
        this.#records.log("message.waiting", { code: resealed.code });
        continue;
      }
      storage.transactionSync(() => {
        sql.exec("UPDATE transcript SET sealed = ?, waiting = 0 WHERE seq = ? AND waiting = 1", buffer(resealed.envelope), integer(row.seq));
        this.#records.send(ctx, resealed.envelope);
      });
    }
    return this.#countWaiting();
  }

  #countWaiting(): number {
    return integer(this.#records.sql.exec("SELECT count(*) AS waiting FROM transcript WHERE waiting = 1 AND length(sealed) > 0").one().waiting);
  }

  // An erasure takes a seq too, so an erased message's seq is never given again. Nor is that of an erasure a history read back couldn't
  // read, or of a message left out for it: the backend holds a record under each.
  #nextSeq(): number {
    return this.#highestSeq("1") + 1;
  }

  /** The highest seq of the transcript's rows `rows` names, an erasure's or an unread erasure's, or 0. */
  #highestSeq(rows: string): number {
    const latest = this.#records.sql
      .exec(`SELECT max(coalesce((SELECT max(seq) FROM transcript WHERE ${rows}), 0), coalesce((SELECT max(seq) FROM erasures), 0)) AS seq`)
      .one().seq;
    const unread = unreadErasures(this.#records.storage).reduce((highest, erasure) => Math.max(highest, erasure.seq), 0);
    return Math.max(typeof latest === "number" ? latest : 0, unread);
  }

  #find(column: "client_message_id" | "message_id", id: string): Row | undefined {
    return this.#records.sql.exec(`SELECT ${MESSAGE_COLUMNS} FROM transcript WHERE ${column} = ?`, id).toArray()[0];
  }
}

/**
 * How each author's reactions are kept. The person's keep the table, the record ids and the kind they always had, so what was sealed before
 * your Sylo had reactions reads as theirs; your Sylo's own have each of the three to themselves. An envelope is sealed under its kind and its
 * record, so one author's never opens as the other's, wherever its row is put. Your Sylo's row goes when its message's row does (the schema's
 * ON DELETE CASCADE): an edge rolled back to code that names no such table still erases a thread, and leaves none of them behind.
 */
const REACTION_KEEPING = {
  person: { table: "reactions", kind: recordKinds.reaction, local: "r" },
  sylo: { table: "sylo_reactions", kind: recordKinds.syloReaction, local: "y" },
} as const satisfies Record<ReactionAuthor, { readonly table: string; readonly kind: string; readonly local: string }>;

function reactionContext(from: ReactionAuthor, record: string, version: number): RecordContext {
  return { use: "record", scope: "conversation", kind: REACTION_KEEPING[from].kind, id: record, version };
}

// One record per message and author, versioned as it changes, kept only in this object's storage: never in the outbox, so the backend holds none.
class SealedReactions implements ReactionStore {
  readonly #records: Records;

  constructor(records: Records) {
    this.#records = records;
  }

  async set(reaction: Reaction): Promise<Reaction | undefined> {
    const { storage, sql } = this.#records;
    const { from } = reaction;
    const { table, local } = REACTION_KEEPING[from];
    // Sealing throws without a key, which rolls the transaction back: nothing is kept.
    return storage.transactionSync(() => {
      // A kept place is no message, so nothing is kept on its seq.
      const message = sql.exec(`SELECT author FROM transcript WHERE seq = ? AND NOT (${KEPT_PLACE})`, reaction.seq).toArray()[0];
      // Your Sylo reacts to the person's messages only (the client protocol, rule 121).
      if (message === undefined || (from === "sylo" && message.author !== "person")) {
        return undefined;
      }
      const before = sql.exec(`SELECT record, version FROM ${table} WHERE seq = ?`, reaction.seq).toArray()[0];
      const record = before === undefined ? this.#records.recordId(`${local}${reaction.seq}`) : string(before.record);
      const ctx = reactionContext(from, record, before === undefined ? 1 : integer(before.version) + 1);
      const emoji = reaction.emoji === undefined ? {} : { emoji: reaction.emoji };
      // The person's payload names no author, as it never did; your Sylo's names itself, and is read back only if it does.
      const sealed = this.#records.sealJson(ctx, { v: 1, seq: reaction.seq, ...(from === "sylo" ? { from } : {}), ...emoji });
      sql.exec(
        `INSERT OR REPLACE INTO ${table} (seq, at, record, version, sealed) VALUES (?, ?, ?, ?, ?)`,
        reaction.seq,
        reaction.at,
        record,
        ctx.version,
        buffer(sealed),
      );
      return { seq: reaction.seq, at: reaction.at, from, ...emoji };
    });
  }

  async latest(limit: number): Promise<readonly Reaction[]> {
    return this.#read("seq IN (SELECT seq FROM transcript ORDER BY seq DESC LIMIT ?)", limit);
  }

  async between(fromSeq: number, toSeq: number): Promise<readonly SetReaction[]> {
    return this.#read("seq BETWEEN ? AND ?", fromSeq, toSeq).flatMap((reaction) => (isSet(reaction) ? [reaction] : []));
  }

  /** Both authors' reactions on the messages `where` names, each opened under its own author's context, in the order every store gives them. */
  #read(where: string, ...bindings: number[]): Reaction[] {
    return orderReactions(
      reactionAuthors.flatMap((from) =>
        this.#records.sql
          .exec(`SELECT seq, at, record, version, sealed FROM ${REACTION_KEEPING[from].table} WHERE ${where}`, ...bindings)
          .toArray()
          .flatMap((row) => this.#open(from, row)),
      ),
    );
  }

  /** A row's reaction, or none, with a log, for one whose sealed payload is another message's or another author's. */
  #open(from: ReactionAuthor, row: Row): Reaction[] {
    const seq = integer(row.seq);
    const payload = this.#records.openJson(reactionContext(from, string(row.record), integer(row.version)), row.sealed);
    // The context names the record, not the message: a payload for another seq is no reaction on this one, and nor is another author's.
    if (payload.seq !== seq || payload.from !== (from === "sylo" ? "sylo" : undefined)) {
      this.#records.log("reaction.unread", { from });
      return [];
    }
    return [{ seq, at: integer(row.at), from, ...(typeof payload.emoji === "string" ? { emoji: payload.emoji } : {}) }];
  }
}

function threadContext(record: string, version: number): RecordContext {
  return { use: "record", scope: "conversation", kind: recordKinds.thread, id: record, version };
}

// One record per side thread, versioned as it changes, kept only in this object's storage: never in the outbox, so the backend holds none.
class SealedSideThreads implements SideThreadStore {
  readonly #records: Records;

  constructor(records: Records) {
    this.#records = records;
  }

  async set(change: SideThreadChange, options?: SideThreadSetOptions): Promise<SideThread | undefined> {
    const { storage, sql } = this.#records;
    // Opening and sealing throw without a key, which rolls the transaction back: nothing is kept.
    return storage.transactionSync(() => {
      // An erased thread written in since is the person's again; one that isn't is gone, and so is what a change names.
      const erased = sql.exec("SELECT 1 FROM erasures WHERE thread = ?", change.thread).toArray().length > 0;
      if (erased && sql.exec("SELECT 1 FROM transcript WHERE thread = ?", change.thread).toArray().length === 0) {
        return undefined;
      }
      const before = sql.exec("SELECT thread, at, record, version, sealed FROM threads WHERE thread = ?", change.thread).toArray()[0];
      const was = before === undefined ? undefined : this.#read(before);
      if (options?.unlessTitled === true && was?.title !== undefined) {
        return was;
      }
      const kept = changedThread(was, change);
      // The record's id is random, never the thread's: a thread erased and written in again starts a record of its own.
      const record = before === undefined ? encodeBase64url(crypto.getRandomValues(new Uint8Array(16))) : string(before.record);
      const ctx = threadContext(record, before === undefined ? 1 : integer(before.version) + 1);
      const title = kept.title === undefined ? {} : { title: kept.title };
      const sealed = this.#records.sealJson(ctx, { v: 1, thread: kept.thread, ...title, pinned: kept.pinned, archived: kept.archived });
      sql.exec(
        "INSERT OR REPLACE INTO threads (thread, at, record, version, sealed) VALUES (?, ?, ?, ?, ?)",
        kept.thread,
        kept.at,
        record,
        ctx.version,
        buffer(sealed),
      );
      return kept;
    });
  }

  async get(thread: string): Promise<SideThread | undefined> {
    const row = this.#records.sql.exec("SELECT thread, at, record, version, sealed FROM threads WHERE thread = ?", thread).toArray()[0];
    return row === undefined ? undefined : this.#read(row);
  }

  async latest(limit: number): Promise<readonly SideThread[]> {
    // A replaced row takes a new rowid, so it orders changes taken in the same millisecond.
    const rows = this.#records.sql
      .exec("SELECT thread, at, record, version, sealed FROM (SELECT *, rowid FROM threads ORDER BY at DESC, rowid DESC LIMIT ?) ORDER BY at, rowid", limit)
      .toArray();
    return rows.flatMap((row) => {
      const read = this.#read(row);
      return read === undefined ? [] : [read];
    });
  }

  /** A row's side thread, or undefined, with a log, for one whose sealed payload names another thread. */
  #read(row: Row): SideThread | undefined {
    const thread = string(row.thread);
    const payload = this.#records.openJson(threadContext(string(row.record), integer(row.version)), row.sealed);
    // The context names the record, not the thread: a payload for another thread is nothing of this one's.
    if (payload.thread !== thread) {
      this.#records.log("thread.unread", {});
      return undefined;
    }
    return {
      thread,
      at: integer(row.at),
      ...(typeof payload.title === "string" ? { title: payload.title } : {}),
      pinned: payload.pinned === true,
      archived: payload.archived === true,
    };
  }
}

class SealedQueue implements QueueStore {
  readonly #records: Records;
  readonly #transcript: SealedTranscript;

  constructor(records: Records, transcript: SealedTranscript) {
    this.#records = records;
    this.#transcript = transcript;
  }

  async pending(): Promise<readonly Committed<PersonMessage>[]> {
    const rows = this.#records.sql.exec(`SELECT ${MESSAGE_COLUMNS} FROM transcript WHERE seq IN (SELECT seq FROM queue) ORDER BY seq`).toArray();
    return this.#transcript.readable(rows).map(asPerson);
  }

  async consume(seqs: readonly number[]): Promise<void> {
    for (const seq of seqs) {
      this.#records.sql.exec("DELETE FROM queue WHERE seq = ?", seq);
    }
  }

  async requeue(seqs: readonly number[]): Promise<void> {
    for (const seq of seqs) {
      // Only a message still in the transcript: one erased while the turn ran has nothing to answer, and its seq is no key to put back.
      this.#records.sql.exec("INSERT OR IGNORE INTO queue (seq) SELECT seq FROM transcript WHERE seq = ?", seq);
    }
  }
}

function runContext(runId: string, version: number): RecordContext {
  return { use: "record", scope: "conversation", kind: recordKinds.run, id: runId, version };
}

class SealedRuns implements EdgeRunStore {
  readonly #records: Records;

  constructor(records: Records) {
    this.#records = records;
  }

  async put(run: Run): Promise<void> {
    const { storage, sql } = this.#records;
    storage.transactionSync(() => {
      const before = sql.exec("SELECT version FROM runs WHERE run_id = ?", run.runId).toArray()[0];
      const version = before === undefined ? 1 : integer(before.version) + 1;
      // The thread rides in the sealed payload: runs sealed before threads read back in the main thread, with no new column.
      const sealed = this.#records.sealJson(runContext(run.runId, version), {
        title: run.title,
        ...(run.label === undefined ? {} : { label: run.label }),
        ...(run.thread === undefined ? {} : { thread: run.thread }),
        ...detailMembers(run),
      });
      sql.exec(
        "INSERT OR REPLACE INTO runs (run_id, kind, status, started_at, ended_at, version, sealed) VALUES (?, ?, ?, ?, ?, ?, ?)",
        run.runId,
        run.kind,
        run.status,
        run.startedAt,
        run.endedAt ?? null,
        version,
        buffer(sealed),
      );
    });
  }

  async get(runId: string): Promise<Run | undefined> {
    const row = this.#records.sql.exec("SELECT * FROM runs WHERE run_id = ?", runId).toArray()[0];
    return row === undefined ? undefined : this.#read(row);
  }

  async unfinished(): Promise<readonly Run[]> {
    const rows = this.#records.sql.exec("SELECT * FROM runs WHERE status IN ('running', 'waiting') ORDER BY started_at, run_id").toArray();
    return rows.map((row) => this.#read(row));
  }

  /** Reads only the plaintext columns: nothing is opened, so it needs no key. */
  ended(limit: number): Promise<readonly EndedRun[]> {
    return Promise.resolve(endedRuns(this.#records.sql, limit));
  }

  endedBetween(from: number, to: number): Promise<readonly EndedRun[]> {
    return Promise.resolve(endedRunsBetween(this.#records.sql, from, to));
  }

  /**
   * Opens each of the runs that ended most recently, so it needs the key and throws as `get` does without it. A row that won't open or
   * isn't a run this version knows (a kind or status from another version, an envelope that fails) is left out, so one bad record never
   * blanks the person's list.
   */
  async browserTasks(limit: number): Promise<readonly Run[]> {
    const opened: Run[] = [];
    for (const row of recentEndedRows(this.#records.sql)) {
      try {
        opened.push(this.#read(row));
      } catch (error) {
        if (error instanceof SealedStoreLocked || error instanceof SealedStoreUnavailable) {
          throw error;
        }
      }
    }
    return browsedRuns(opened, limit);
  }

  pruneEnded(before: number): Promise<void> {
    pruneEndedRuns(this.#records.sql, before);
    return Promise.resolve();
  }

  /** Every run's record is opened, since which one copied a message's words is itself sealed; a deletion is rare and a person's runs are few. */
  async scrubSteers(match: SteerMatch): Promise<void> {
    const { storage, sql, sealer } = this.#records;
    if (!sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    const rows = sql.exec("SELECT * FROM runs").toArray();
    for (const row of storage.transactionSync(() => rows)) {
      let run: Run;
      try {
        run = this.#read(row);
      } catch (error) {
        if (error instanceof SealedStoreLocked || error instanceof SealedStoreUnavailable) {
          throw error;
        }
        // A record from another version that won't open is left as it is.
        continue;
      }
      const scrubbed = withoutSteers(run, match);
      if (scrubbed !== undefined) {
        await this.put(scrubbed);
      }
    }
  }

  #read(row: Row): Run {
    const runId = string(row.run_id);
    const payload = this.#records.openJson(runContext(runId, integer(row.version)), row.sealed);
    const endedAt = row.ended_at === null ? undefined : integer(row.ended_at);
    const label = payload.label === undefined ? undefined : String(payload.label);
    const thread = payload.thread === undefined ? undefined : String(payload.thread);
    return {
      runId,
      kind: oneOf(row.kind, runKinds),
      status: oneOf(row.status, runStatuses),
      startedAt: integer(row.started_at),
      ...(endedAt === undefined ? {} : { endedAt }),
      title: String(payload.title),
      ...(label === undefined ? {} : { label }),
      ...(thread === undefined ? {} : { thread }),
      ...readDetail(payload),
    };
  }
}

function mailContext(record: string): RecordContext {
  return { use: "record", scope: "conversation", kind: recordKinds.mail, id: record, version: 1 };
}

// Mail ids are never reused (AUTOINCREMENT), since a run's checkpoint names the mail it took by id. The person's own messages in a run's mail
// are their transcript rows, sealed once; what your Sylo relays is sealed in its own row.
class SealedMail implements RunMailStore {
  readonly #records: Records;
  readonly #transcript: SealedTranscript;

  constructor(records: Records, transcript: SealedTranscript) {
    this.#records = records;
    this.#transcript = transcript;
  }

  async relay(runId: string, text: string, at: number, from: "relay" | "outcome" = "relay"): Promise<RunMail> {
    const { storage, sql } = this.#records;
    return storage.transactionSync(() => {
      const id = integer(sql.exec("INSERT INTO run_mail (run_id, at, sealed) VALUES (?, ?, X'00') RETURNING id", runId, at).one().id);
      const record = this.#records.recordId(`m${id}`);
      // What kind of mail it is rides in the sealed payload, so mail sealed before outcomes reads back as relayed, with no new column.
      const sealed = this.#records.sealJson(mailContext(record), from === "outcome" ? { text, outcome: true } : { text });
      sql.exec("UPDATE run_mail SET record = ?, sealed = ? WHERE id = ?", record, buffer(sealed), id);
      return { id, runId, at, from, text };
    });
  }

  async pending(runId: string): Promise<readonly RunMail[]> {
    const rows = this.#records.sql.exec("SELECT id, run_id, at, seq, record, sealed FROM run_mail WHERE run_id = ? ORDER BY id", runId).toArray();
    return rows.flatMap((row) => this.#read(row));
  }

  #read(row: Row): RunMail[] {
    const base = { id: integer(row.id), runId: string(row.run_id), at: integer(row.at) };
    if (row.seq === null) {
      const payload = this.#records.openJson(mailContext(string(row.record)), row.sealed);
      return [{ ...base, from: payload.outcome === true ? "outcome" : "relay", text: String(payload.text) }];
    }
    const seq = integer(row.seq);
    const message = this.#records.sql.exec(`SELECT ${MESSAGE_COLUMNS} FROM transcript WHERE seq = ?`, seq).toArray();
    return this.#transcript.readable(message).map((read) => ({ ...base, from: "person", seq, text: recordedWords(read) }));
  }

  async consume(ids: readonly number[]): Promise<void> {
    for (const id of ids) {
      this.#records.sql.exec("DELETE FROM run_mail WHERE id = ?", id);
    }
  }

  async release(runId: string): Promise<{ readonly queued: readonly number[]; readonly relayed: readonly RunMail[] }> {
    // One transaction, so each of the person's messages is in the queue or a run's mail, never neither, and the words relayed to the run that it
    // never read are the ones dropped, none written between a read and the drop.
    const { storage, sql } = this.#records;
    return storage.transactionSync(() => {
      const relayed = sql
        .exec("SELECT id, run_id, at, seq, record, sealed FROM run_mail WHERE run_id = ? AND seq IS NULL ORDER BY id", runId)
        .toArray()
        .flatMap((row) => this.#read(row))
        .filter((letter) => letter.from === "relay");
      const seqs = sql
        .exec("SELECT seq FROM run_mail WHERE run_id = ? AND seq IS NOT NULL ORDER BY seq", runId)
        .toArray()
        .map((row) => integer(row.seq));
      for (const seq of seqs) {
        sql.exec("INSERT OR IGNORE INTO queue (seq) VALUES (?)", seq);
      }
      sql.exec("DELETE FROM run_mail WHERE run_id = ?", runId);
      return { queued: seqs, relayed };
    });
  }

  async claim(runId: string, seq: number): Promise<boolean> {
    // One transaction, so the message is in the queue or the run's mail, never both or neither. Its transcript row, sealed once, is what the
    // mail reads: nothing is sealed again, nothing new goes to the outbox, and the history the backend holds of it is as it was.
    const { storage, sql } = this.#records;
    return storage.transactionSync(() => {
      const queued = sql.exec("SELECT t.at FROM queue q JOIN transcript t ON t.seq = q.seq WHERE q.seq = ?", seq).toArray()[0];
      if (queued === undefined) {
        return false;
      }
      sql.exec("DELETE FROM queue WHERE seq = ?", seq);
      sql.exec("INSERT INTO run_mail (run_id, at, seq) VALUES (?, ?, ?)", runId, integer(queued.at), seq);
      return true;
    });
  }
}

export function noteContext(record: string, version = 1): RecordContext {
  return { use: "record", scope: "core", kind: recordKinds.note, id: record, version };
}

const NOTE_COLUMNS = "id, at, record, sealed, version, rev, gone, op, batch";
/**
 * More bytes than any note's envelope holds, or what is left of one, whatever its words (a test seals the largest). A changeset leaves each
 * put of a note this much room, so what the note becomes before the backend answers always fits in its place.
 */
export const NOTE_ROOM = 16_384;

/**
 * A note's row. `version` is its record's version at the backend once the outbox has drained, which `sealed` is sealed under; `rev` is the
 * note's own version, which callers see. `op` says what that record version is there: `put`, an envelope (the note, or what is left of a
 * removed one); `delete`, a deletion; `none`, nothing yet, so the version is still to be written.
 */
interface NoteRow {
  readonly id: number;
  readonly at: number;
  readonly record: string;
  readonly sealed: Uint8Array;
  readonly version: number;
  readonly rev: number;
  /** When it was removed; undefined for a note that is kept. */
  readonly gone: number | undefined;
  readonly op: "put" | "delete" | "none";
}

function noteRow(row: Row): NoteRow {
  return {
    id: integer(row.id),
    at: integer(row.at),
    record: string(row.record),
    sealed: blob(row.sealed),
    version: integer(row.version),
    rev: integer(row.rev),
    gone: row.gone === null ? undefined : integer(row.gone),
    op: oneOf(row.op, ["put", "delete", "none"] as const),
  };
}

/** Where a change of a note's record goes: the version it takes, whether it is sent apart, and the put it replaces in a changeset already made. */
interface NotePlace {
  readonly version: number;
  readonly apart: boolean;
  readonly carried?: { readonly id: number; readonly batch: string };
}

/**
 * Where a note came from, which what is left of a removed one keeps for its put-back: times, fixed words and ids, never its words, its
 * topic, or the name or kind of a subject it was about.
 */
type NoteRemains = Pick<
  Note,
  | "at"
  | "by"
  | "changed"
  | "from"
  | "batch"
  | "seq"
  | "importance"
  | "importanceBy"
  | "confidence"
  | "seen"
  | "lastSeen"
  | "faded"
  | "replacedBy"
  | "merged"
  | "sensitive"
  | "unmarked"
  | "chosen"
  | "outside"
  | "combined"
  | "day"
  | "claim"
  | "trait"
  | "horizon"
  | "until"
  | "said"
  | "told"
> & {
  /** The sources it cited, by id alone: a quote is words, and is not kept. */
  readonly refs?: readonly string[];
};

/**
 * What a note's record holds (payload 2): the note, the store it was kept in, and `rev`, its own version. A payload 1 note is your Sylo's.
 * `about`, the subjects it names, is a member added to payload 2 since: one sealed before has none and reads as about no subject, and code
 * from before reads a note that has it as one without, so it seals the note again without it when it changes it.
 */
function notePayload(storeId: string, note: Note, stored?: string): Record<string, unknown> {
  const { id, at, by, text, changed, topic, about, from, batch, seq, version } = note;
  return {
    v: 2,
    store: storeId,
    id,
    at,
    by,
    // `stored` is the words with the person's name as a token, marked (`tk`) so only a note kept so is read for tokens (`NAME_TOKENS`).
    text: stored ?? text,
    ...(stored === undefined ? {} : { tk: NAME_TOKENS }),
    ...(changed === undefined ? {} : { changed }),
    ...(topic === undefined ? {} : { topic }),
    ...(about === undefined ? {} : { about: about.map(({ name, kind }) => ({ name, kind })) }),
    ...remainsOf({ from, batch, seq }),
    ...extrasPayload(note),
    rev: version,
  };
}

function remainsOf(remains: { readonly [K in keyof NoteRemains]?: NoteRemains[K] | undefined }): Partial<NoteRemains> {
  const { at, by, changed, from, batch, seq, refs, sensitive } = remains;
  return {
    ...weightsPayload(remains),
    // The mark is kept with the weights: a put-back through a client that sends none must not unmark a fact the person or the floor marked.
    ...(sensitive === true ? { sensitive: true as const } : {}),
    ...(refs === undefined ? {} : { refs: [...refs] }),
    ...(at === undefined ? {} : { at }),
    ...(by === undefined ? {} : { by }),
    ...(changed === undefined ? {} : { changed }),
    ...(from === undefined ? {} : { from }),
    ...(batch === undefined ? {} : { batch }),
    ...(seq === undefined ? {} : { seq }),
  };
}

function countOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function author(value: unknown): NoteAuthor | undefined {
  return noteAuthors.find((known) => known === value);
}

/** What a payload says of where its note came from; only fixed words, ids and numbers are read from it. */
function readRemains(payload: Record<string, unknown>): Partial<NoteRemains> {
  const checked = (value: unknown, allowed: (text: string) => boolean) => (typeof value === "string" && allowed(value) ? value : undefined);
  return remainsOf({
    at: countOf(payload.at),
    by: author(payload.by),
    changed: countOf(payload.changed),
    from: checked(payload.from, isNoteSource),
    batch: checked(payload.batch, isNoteBatch),
    seq: countOf(payload.seq),
    sensitive: payload.sensitive === true ? true : undefined,
    ...readWeights(payload),
    refs: Array.isArray(payload.refs) ? payload.refs.filter((ref): ref is string => typeof ref === "string" && isSourceId(ref)) : undefined,
  });
}

/**
 * The person's notes, each a record of `core` the backend keeps a copy of. A change seals the note again under its record's next version; a
 * removal seals what is left of it, which holds none of its words, and takes its record back from the backend: a deletion, except for the
 * newest id ever given, whose record is overwritten with those remains, because a listing leaves deletions out (backend API spec, rule 45)
 * and a history read back from one must still know the id was given. The note that follows takes that record back too.
 *
 * One of a note's changes waits unsent at most: a newer one takes its place and its version, so words the person replaced or removed leave
 * this storage at once. A changeset already made and not yet answered is no exception: the note as it is now takes its put's place there,
 * under the same version, and the changeset's body is made again under its key, so the backend applies that body or the one before, never
 * both (backend API spec, rules 16 and 39), and `Outbox.overtaken` writes the note again when it was the one before.
 *
 * The subjects notes name are sealed inside each note and held at rest nowhere else: no table, column or key-value entry says a name, a
 * kind or which notes share one. Which spelling and kind a subject is kept under is read from the kept notes each time a note comes to name
 * one, in the transaction that writes it. Opening every kept note for that cost a third of a second of CPU at 2,000 notes (an open is about
 * 150 µs), so filing an import's lines one by one ran past a call's limit; so what each kept note names is held in this object's memory
 * (`#held`), read from its envelope once, with its words as a paste's lines are compared with them (each batch of 50 opened every note too). An entry stands for exactly the envelope it was read from (its mark: the row's versions and the
 * envelope's last bytes, which no other seal repeats), and before it is used every kept row's mark is read in the clear: a note changed,
 * added or removed since, whatever changed it (a write here, another store on this storage, a change rolled back with its transaction, code
 * from before subjects), is opened again or let go. That stays exact, and a write opens only the notes that changed since the last. The
 * memory is never written anywhere, is dropped whole when the keys change (`Sealer.onKeysChanged`) and when a history is read back, and is
 * never answered from without keys: a locked store drops it and opens as it did.
 *
 * Removing notes, by id, as seen, with their import or up to an id, cuts what cites them from every page in the same transaction
 * (`SealedPages.forgetNotes`): the words a forgotten note gave a page leave with it, or nothing does.
 */
class SealedNotes implements NoteStore, NotesOfSources {
  readonly #records: Records;
  readonly #pages: SealedPages;
  readonly #sources: SealedSources;
  /** What each kept note names, by its id, read from the envelope its mark names: in memory only, while keys are held (see above). */
  readonly #held = new Map<number, HeldNote>();
  /** The expressions made for the person's name, to read each note by: this store's own, in memory only, dropped with the keys like `#held`. */
  readonly #names: NameExpressions = new Map();
  /** For each note read, the words as kept when they hold the person's name as a token, by the envelope's mark: in memory only, dropped with the keys like `#held`. */
  readonly #stored = new Map<number, { readonly mark: string; readonly tokens: string | undefined }>();
  /**
   * The expired put-back of the newest id, which `#purge` keeps to say the id was given, once its refs were swept: by its row's versions and
   * envelope, so a later removal of that id is swept again. Ids alone, in memory; after a restart it is swept once more.
   */
  #sweptNewest: string | undefined;
  /** What each step wrote or removed (`changes`): ids alone, in memory in this instance, drained by the telling. */
  readonly #log = new NoteChangeLog();

  readonly #personName: () => string | undefined;
  readonly #ownNames: () => OwnNames;

  /** `sources` make (or find) the source a new note cites; `personName` is the name the person gave, which facts say them by, and `ownNames` the names a note is read with. */
  constructor(records: Records, pages: SealedPages, sources: SealedSources, personName: () => string | undefined, ownNames: () => OwnNames) {
    this.#records = records;
    this.#pages = pages;
    this.#sources = sources;
    this.#personName = personName;
    this.#ownNames = ownNames;
  }

  /** One store step: its writes in one transaction, and the changes it recorded go with it if it throws. */
  #step<T>(run: () => T): T {
    return this.#log.step(() => this.#records.storage.transactionSync(run));
  }

  changes(): readonly ChangedNote[] {
    return this.#log.drain();
  }

  async add(text: string, at: number, origin: NoteOrigin): Promise<Note> {
    const [words, from] = [checkedText(text), checkedOrigin(origin)];
    // Only words that read as `text` with the names held now are kept as tokens: the store never keeps a token for words it was not given.
    const stored =
      origin.stored !== undefined && holdsTokens(origin.stored) && expandNames(origin.stored, this.#ownNames()) === words ? origin.stored : undefined;
    return this.#step(() => {
      this.#purge(at);
      // A told note is held to its own room; a fact to the person's.
      if (from.told === undefined ? !this.#room(1, at) : this.#toldKept() >= MAX_TOLD_NOTES) {
        throw new NotesFull();
      }
      return this.#keep(words, at, { ...from, ...this.#about(from.about) }, false, stored);
    });
  }

  async list(page: { readonly limit: number; readonly offset?: number; readonly before?: number } & NoteFilter): Promise<readonly Note[]> {
    // Told notes are sealed like every other mark, so a read that leaves them out (every read but one that asks) opens what it passes over.
    if (page.leaveOutFaded === true || page.leaveOutSensitive === true || page.withTold !== true) {
      return this.#filtered(page.limit, page, () => true, page.offset ?? 0, page.before);
    }
    const rows = this.#records.sql
      .exec(
        `SELECT ${NOTE_COLUMNS} FROM notes WHERE gone IS NULL AND (? IS NULL OR id < ?) ORDER BY id DESC LIMIT ? OFFSET ?`,
        page.before ?? null,
        page.before ?? null,
        page.limit,
        page.offset ?? 0,
      )
      .toArray();
    return rows.map((row) => this.#full(noteRow(row)));
  }

  async search(query: string, limit: number, filter?: NoteFilter): Promise<readonly Note[]> {
    const terms = searchTerms(query);
    if (terms.length === 0 || limit <= 0) {
      return [];
    }
    // Ranked by what is held of every kept note, which opens only those changed since the last read; then only the best are opened to answer.
    const kept = this.#heldNotes()
      .filter((held) => filterKeeps(filter, held))
      .map((held) => ({
        id: held.id,
        at: held.at,
        text: held.searchLine,
        ...(held.importance === undefined ? {} : { importance: held.importance }),
        ...(held.changed === undefined ? {} : { changed: held.changed }),
        ...(held.lastSeen === undefined ? {} : { lastSeen: held.lastSeen }),
      }));
    return rankedByQuery(kept, query, limit).map((best) => this.#full(this.#row(best.id) as NoteRow));
  }

  /**
   * The kept notes `filter` keeps and `matches` takes, newest first, below the id `before`, past `offset` of them, until `limit` are found: a
   * note the filter leaves out is passed over unopened when what is held of it stands for its envelope, and each note opened is held anew.
   */
  #filtered(limit: number, filter: NoteFilter | undefined, matches: (note: Note) => boolean, offset = 0, before?: number): Note[] {
    const found: Note[] = [];
    if (limit <= 0) {
      return found;
    }
    if (!this.#records.sealer.unlocked) {
      this.forget();
    }
    let skipped = 0;
    const rows = this.#records.sql.exec(
      `SELECT ${NOTE_COLUMNS} FROM notes WHERE gone IS NULL AND (? IS NULL OR id < ?) ORDER BY id DESC`,
      before ?? null,
      before ?? null,
    );
    for (const each of rows) {
      const row = noteRow(each);
      const mark = noteMark(row.rev, row.version, tailOf(row.sealed));
      const held = this.#held.get(row.id);
      if (held?.mark === mark && !filterKeeps(filter, held)) {
        continue;
      }
      const note = this.#full(row);
      if (!filterKeeps(filter, note) || !matches(note)) {
        continue;
      }
      if (skipped < offset) {
        skipped += 1;
        continue;
      }
      found.push(note);
      if (found.length >= limit) {
        break;
      }
    }
    return found;
  }

  async count(): Promise<number> {
    // A told note's mark is sealed: with a key the count of the person's notes reads what is held of each, opening those changed since the last read; without
    // one (no list can be read then either) it is every kept row, as before told notes, so a sync is still answered.
    if (!this.#records.sealer.unlocked) {
      return this.#kept();
    }
    // Every kept row less the told ones: a note that won't open counts, as before told notes, and never makes the count throw.
    return this.#kept() - this.#toldKept();
  }

  async keptAmong(ids: readonly number[]): Promise<number> {
    return keptNoteIds(this.#records.sql, ids);
  }

  /** The subjects the kept notes name, with how many name each: read from the notes themselves, those changed since the last read opened. */
  async subjects(options?: { readonly withSensitive?: boolean } & Pick<NoteFilter, "leaveOutFaded">): Promise<readonly SubjectInUse[]> {
    return subjectsInUse(this.#named(options?.withSensitive === true, options?.leaveOutFaded === true));
  }

  /**
   * A note kept now, by its id, opened: who wrote it, who it is about and when its words last changed, for the page gate; undefined for one
   * removed or never kept.
   */
  live(id: number): GateNote | undefined {
    if (!this.#records.sealer.unlocked) {
      this.forget();
    }
    const row = this.#row(id);
    if (row === undefined || row.gone !== undefined) {
      return undefined;
    }
    // From what is held of it while that stands for its envelope: a pages listing asks this of every note each page cites.
    const mark = noteMark(row.rev, row.version, tailOf(row.sealed));
    const held = this.#held.get(id);
    const { by, about, changed, sensitive, importance, faded, outside, ofPerson, tiedToPerson } =
      held?.mark === mark ? held : this.#hold(this.#read(row), mark, true);
    return {
      by,
      ...(ofPerson === true ? { ofPerson } : {}),
      ...(tiedToPerson === true ? { tiedToPerson } : {}),
      ...(about === undefined ? {} : { about }),
      ...(changed === undefined ? {} : { changed }),
      ...(sensitive === undefined ? {} : { sensitive }),
      ...(importance === undefined ? {} : { importance }),
      ...(faded === undefined ? {} : { faded }),
      ...(outside === true ? { outside } : {}),
    };
  }

  /** The subjects the kept notes name, by their key, in the caller's step. */
  named(): Map<string, SubjectInUse> {
    return this.#named();
  }

  /** Drops everything held of the notes: the keys changed, or a history was read back. */
  forget(): void {
    this.#held.clear();
    this.#names.clear();
    this.#stored.clear();
  }

  /** Whether anything read from the notes is held now: what each names, or the expressions made for the person's name. */
  holds(): boolean {
    return this.#held.size > 0 || this.#names.size > 0;
  }

  async edit(id: number, expectedVersion: number, change: NoteChange, at: number, by: NoteAuthor): Promise<NoteEdit> {
    const [writer, checked] = [checkedOrigin({ by, outside: false }).by, checkedChange(change)];
    return this.#step((): NoteEdit => {
      this.#purge(at);
      const row = this.#row(id);
      if (row === undefined || row.gone !== undefined) {
        return { outcome: "gone" };
      }
      const was = this.#full(row);
      if (was.version !== expectedVersion) {
        return { outcome: "changed", note: was };
      }
      // Held to what the kept notes name, this one among them: an edit that still names a subject changes neither its spelling nor its kind.
      const note = changedNote(was, { ...checked, ...typedAfter(was, checked, writer), ...this.#about(checked.about) }, at, writer, { floor: true });
      if (note === undefined) {
        return { outcome: "done", note: was };
      }
      // New words, or a subject taken off, cut the note from the pages that cite it for them, in this step and queued before the note's
      // own change: a page is never left holding words written from the note's old ones (`pagesCorrected`).
      const corrected = pagesCorrected(was, note);
      if (corrected !== undefined) {
        this.#pages.forgetNotes(new Set([id]), at, corrected);
      }
      // What was embedded from the old words goes now, as a forgotten note's does; the pass makes it again from the new ones.
      this.#records.sql.exec("DELETE FROM memory_notes WHERE id = ?", id);
      this.#reseal(row, note, change.stored);
      this.#log.record(id, was.sources, note.sources, "target");
      return { outcome: "done", note, was };
    });
  }

  async remove(target: NoteTarget, at: number): Promise<readonly RemovedNote[]> {
    // One removed with its import or with everything is never opened, so the key every other change needs is asked for here.
    if (!this.#records.sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    return this.#step(() => {
      this.#purge(at);
      const newest = this.#newest()?.id;
      const dropped: string[] = [];
      const behind = this.#archivedBehindNow();
      const removed = this.#targets(target).map((row) => this.#remove(row, at, { newest: row.id === newest, putBack: "ids" in target, dropped }));
      this.#afterRemoval(new Set(removed.map((note) => note.id)), at, "ids" in target ? "by id" : "with a step", behind);
      this.#sweep(dropped, at);
      return removed;
    });
  }

  async merge(plan: FactMerge, at: number): Promise<NoteMerge> {
    const { archives, combines } = checkedMerge(plan);
    // Every shown fact is opened, and so is any copy folded behind one: nothing here is read without the keys.
    if (!this.#records.sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    return this.#step((): NoteMerge => {
      this.#purge(at);
      // A note's own version is in the clear beside it, so none is opened to find a change; every fact the merge was shown counts, not only the ones it names.
      const rows = plan.shown.map((seen) => ({ seen, row: this.#row(seen.id) }));
      if (rows.some(({ seen, row }) => row === undefined || row.gone !== undefined || row.rev !== seen.version)) {
        return { outcome: "changed" };
      }
      const shown = new Map(rows.map(({ seen, row }) => [seen.id, this.#full(row as NoteRow)]));
      const behind = new Set(archives.map((archive) => archive.id));
      const dependents = this.#heldNotes(true)
        .filter((held) => held.faded === true && held.replacedBy !== undefined && behind.has(held.replacedBy))
        .map((held) => this.#full(this.#row(held.id) as NoteRow))
        .filter((note) => note.merged === "same");
      for (const note of mergedNotes(archives, shown, dependents, at)) {
        this.#reseal(this.#row(note.id) as NoteRow, note);
        this.#log.moved(note, "side");
      }
      this.#combine(combines, shown, at);
      return { outcome: "done", archived: archives.length + combines.reduce((sum, each) => sum + each.from.length, 0), combined: combines.length };
    });
  }

  /**
   * Keeps each combined fact new beside its parents and archives them behind it, in the caller's step. A store with no room, or a fact whose sources are not exactly
   * its parents' union, refuses the plan: nothing is half done.
   */
  #combine(combines: CheckedMerge["combines"], shown: ReadonlyMap<number, Note>, at: number): void {
    if (combines.length > 0 && !this.#room(combines.length, at)) {
      throw new NoteRefused("merge_not_allowed");
    }
    for (const { from, text } of combines) {
      const parents = from.map((id) => shown.get(id) as Note);
      const { text: words, origin } = combinedOf(parents, text);
      const checked = checkedOrigin(origin);
      const combined = this.#keep(words, at, { ...checked, ...this.#about(checked.about) }, true);
      if (combined.sources?.length !== origin.sources?.length || combined.sensitive === true) {
        throw new NoteRefused("merge_not_allowed");
      }
      for (const parent of mergedInto(parents, combined, at)) {
        this.#reseal(this.#row(parent.id) as NoteRow, parent);
        this.#log.moved(parent, "side");
      }
    }
  }

  async removeSeen(seen: readonly SeenNote[], at: number): Promise<NoteRemoval> {
    if (!this.#records.sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    return this.#step((): NoteRemoval => {
      this.#purge(at);
      const kept = this.#targets({ ids: seen.map((note) => note.id) });
      // A note's own version is in the clear beside it, so none is opened to compare. Named twice at two versions, a note is at another
      // version than one of them.
      const moved = kept.filter((row) => seen.some((named) => named.id === row.id && named.version !== row.rev));
      if (moved.length > 0) {
        return { outcome: "changed", notes: moved.map((row) => this.#full(row)) };
      }
      const newest = this.#newest()?.id;
      const behind = this.#archivedBehindNow();
      const removed = kept.map((row) => this.#remove(row, at, { newest: row.id === newest, putBack: true }));
      this.#afterRemoval(new Set(removed.map((note) => note.id)), at, "by id", behind);
      return { outcome: "done", removed };
    });
  }

  async restore(id: number, words: NoteWords, at: number): Promise<NoteRestore> {
    const [text, label, subjects] = [checkedText(words.text), checkedTopic(words.topic), checkedAbout(words.about)];
    const [key, value] = [checkedKey(words.key), checkedValue(words.value)];
    return this.#step((): NoteRestore => {
      this.#purge(at);
      const row = this.#row(id);
      if (row === undefined) {
        return { outcome: "gone" };
      }
      if (row.gone === undefined) {
        return { outcome: "done", note: this.#full(row) };
      }
      if (at - row.gone >= NOTE_PUT_BACK_MS) {
        return { outcome: "gone" };
      }
      const remains = readRemains(this.#records.openJson(noteContext(row.record, row.version), row.sealed));
      // One removed with its import or with everything left no word of where it came from: it has no put-back.
      // A told note (what your Sylo said) is never put back: no device lists one, and a put-back would show it there as one of the person's facts.
      if (remains.by === undefined || remains.at === undefined || remains.told !== undefined) {
        return { outcome: "gone" };
      }
      // It cites again the sources it cited that are still kept, without their quotes; a fact none of whose sources is left stays removed.
      const cited = this.#citedAgain(words.sources, remains, at);
      if (cited === "full") {
        return { outcome: "full" };
      }
      if (cited.length === 0) {
        return { outcome: "gone" };
      }
      if (!this.#room(1, at)) {
        return { outcome: "full" };
      }
      // The row is not a kept note until it is written below, so a subject another note has claimed since is taken as that note has it.
      const note = putBackNote(row, remains, {
        text,
        topic: label,
        ...this.#about(subjects),
        sources: cited,
        sensitive: sensitiveOf(text, label, words.sensitive, value),
        asked: words.sensitive === true,
        key,
        value,
      });
      const place = this.#place(row);
      const ctx = noteContext(row.record, place.version);
      const sealed = this.#records.sealJson(ctx, notePayload(this.#records.storeId, note));
      this.#records.sql.exec(
        "UPDATE notes SET sealed = ?, version = ?, rev = ?, gone = NULL, op = 'put' WHERE id = ?",
        buffer(sealed),
        ctx.version,
        note.version,
        id,
      );
      this.#put(ctx, sealed, place);
      this.#hold(note, noteMark(note.version, ctx.version, tailOf(sealed)));
      this.#log.record(id, undefined, note.sources, "target");
      return { outcome: "done", note: this.#unorphaned(note) };
    });
  }

  /**
   * The sources a put-back cites: the caller's, else the ones the note cited, those still kept; a note removed before sources has none to
   * cite again, so its origin names the one it is given now.
   */
  #citedAgain(given: readonly SourceRef[] | undefined, remains: Partial<NoteRemains>, at: number): string[] | "full" {
    const known = given?.map((ref) => ref.source) ?? remains.refs;
    if (known !== undefined) {
      return known.filter((source) => this.#sources.has(source));
    }
    try {
      const origin = {
        by: remains.by ?? "sylo",
        ...(remains.from === undefined ? {} : { from: remains.from }),
        ...(remains.batch === undefined ? {} : { batch: remains.batch }),
        ...(remains.seq === undefined ? {} : { seq: remains.seq }),
      };
      return [sourceOfOrigin(this.#sources, origin, at).source];
    } catch (error) {
      if (error instanceof SourcesFull) {
        return "full";
      }
      throw error;
    }
  }

  async importLines(batch: string, from: string, lines: readonly string[], at: number): Promise<NoteImport> {
    const [origin, checked] = [checkedOrigin({ by: "import", from, batch, outside: true }), checkedLines(lines)];
    return this.#step((): NoteImport => {
      this.#purge(at);
      // Only opened words can be compared: each kept note's compared line is held from when it was last read or written (`#heldNotes`), so a
      // paste's batches open only what changed since the last.
      // A told note (what your Sylo said) is no line of the person's: a pasted line that says the same is still theirs to keep.
      const seen = new Set(
        this.#heldNotes()
          .filter((note) => note.told === undefined)
          .map((note) => note.compared),
      );
      const fresh = checked.filter((line) => {
        const compared = comparedLine(line);
        const known = seen.has(compared);
        seen.add(compared);
        return !known;
      });
      if (fresh.length > 0 && !this.#room(fresh.length, at)) {
        return { outcome: "full" };
      }
      try {
        // The batch's one source is found or made first, so a store at its limit of sources refuses before it keeps a line.
        if (fresh.length > 0) {
          sourceOfOrigin(this.#sources, origin, at);
        }
      } catch (error) {
        if (error instanceof SourcesFull) {
          return { outcome: "full" };
        }
        throw error;
      }
      return { outcome: "done", notes: fresh.map((line) => this.#keep(line, at, origin)), same: lines.length - fresh.length };
    });
  }

  /**
   * Puts back the notes a history read from the backend holds, with the versions it holds them at. What is left of a removed note comes back
   * only for the newest id, so that id is never given again; an older one's is a record no note took back, and its delete is queued.
   */
  readBack(notes: readonly RestoredNote[], given: number): void {
    const { sql, storage } = this.#records;
    // Whatever was held stood for notes this read-back now replaces: all of it is read again from what comes back.
    this.forget();
    const newest = notes.reduce((highest, note) => Math.max(highest, note.id), 0);
    // A record listed that didn't open, as one sealed to an epoch the session doesn't name, still holds its id: no new note may take it.
    if (given > newest) {
      storage.kv.put(NOTES_GIVEN_KEY, given);
    }
    for (const note of notes) {
      if (note.gone !== undefined && note.id !== newest) {
        this.#queue("delete", noteContext(note.record, note.version + 1));
        continue;
      }
      sql.exec(
        "INSERT INTO notes (id, at, record, sealed, version, rev, gone, op, batch) VALUES (?, ?, ?, ?, ?, ?, ?, 'put', ?)",
        note.id,
        note.at,
        note.record,
        buffer(note.envelope),
        note.version,
        note.rev,
        note.gone ?? null,
        note.batch ?? null,
      );
    }
  }

  /**
   * Makes the backend hold a note's record as this store does, when it holds `held` as the record's newest version instead of what a change
   * sent expected (backend API spec, rule 40), or refused the change. Every change of the record leaves the outbox, and what the note is now
   * is sealed again under the version after `held` and queued: the note, what is left of the newest id's, or a delete. Nothing is queued
   * when nothing is left there to delete: `ended`, or a record never written. `apart` sends it in a changeset of its own. Says whether
   * something was queued. Runs in the caller's transaction; throws without a key for `core`, changing nothing.
   */
  resettle(record: string, held: number, how: { readonly apart: boolean; readonly ended: boolean }): boolean {
    const { sql } = this.#records;
    sql.exec("DELETE FROM outbox WHERE scope = 'core' AND kind = ? AND record = ?", recordKinds.note, record);
    const found = sql.exec(`SELECT ${NOTE_COLUMNS} FROM notes WHERE record = ?`, record).toArray()[0];
    const row = found === undefined ? undefined : noteRow(found);
    const ctx = noteContext(record, held + 1);
    if (row !== undefined && (row.gone === undefined || row.id === this.#newest()?.id)) {
      // Sealed anew even at the version it had: an envelope refused for its epoch goes again under the current one.
      this.#queue("put", ctx, this.#move(row, ctx.version, "put", { anew: true }), how.apart);
      return true;
    }
    const left = held > 0 && !how.ended;
    if (left) {
      this.#queue("delete", ctx, undefined, how.apart);
    }
    if (row !== undefined) {
      // The record's next change follows what the backend holds: the delete just queued, a deletion at `held`, or nothing at all.
      if (left) {
        this.#move(row, ctx.version, "delete");
      } else {
        this.#move(row, Math.max(held, 1), held === 0 ? "none" : "delete");
      }
    }
    return left;
  }

  /**
   * What the removal of notes does besides cutting what the pages cite from them, in the step that removes them: a kept fact archived behind a removed
   * fact is read again (`goneReplacement`). A copy folded `same` behind it, or a parent of a combined fact (`into`), comes back current and its id waits for the next
   * merge; any other stays history, with no name of the fact that is gone. The one place a removal is finished, so no path can leave a folded copy lost or a name dangling.
   * Except that a person's removal of a fact by its id (`by id`) takes the parents of a combined fact with it, for good: what the fact said is gone, not left to come back as
   * current words in its parents (the put-back brings the combined fact alone, whose words say it all). The parents' own parents go too.
   * A fact another import changed (`changed`) comes back current too, unless the fact that went was itself changed by a kept fact: `behind` (`#archivedBehindNow`,
   * read before the removal) says where it moves to instead.
   */
  #afterRemoval(ids: ReadonlySet<number>, at: number, how: "by id" | "with a step", behind: ReadonlyMap<number, number> = new Map()): void {
    const removed = new Set(ids);
    if (ids.size > 0 && how === "by id") {
      this.#removeParents(removed, at);
    }
    this.#pages.forgetNotes(removed, at);
    if (ids.size === 0) {
      return;
    }
    const again: number[] = [];
    for (const held of this.#heldNotes(true)) {
      if (
        held.faded === true &&
        held.replacedBy !== undefined &&
        removed.has(held.replacedBy) &&
        this.#cameBack(this.#row(held.id) as NoteRow, removed, behind)
      ) {
        again.push(held.id);
      }
    }
    this.#mergeAgain(again);
  }

  /** Reads a fact archived behind a removed one as `goneReplacement` reads it, writes it so; says whether its id waits for the next merge. */
  #cameBack(row: NoteRow, removed: ReadonlySet<number>, behind: ReadonlyMap<number, number>): boolean {
    const note = this.#full(row);
    const gone = goneReplacement(note, note.replacedBy === undefined ? undefined : keptBehind(note.replacedBy, removed, behind));
    if (gone === undefined) {
      return false;
    }
    this.#reseal(row, gone.note);
    this.#log.record(row.id, note.sources, gone.note.sources, "side");
    return gone.again;
  }

  /** For each kept fact that is archived behind another, the fact it is archived behind: read before a removal, for the chain a `changed` archive follows (`keptBehind`). */
  #archivedBehindNow(): ReadonlyMap<number, number> {
    return new Map(
      this.#heldNotes(true).flatMap((held) => (held.faded === true && held.replacedBy !== undefined ? [[held.id, held.replacedBy] as const] : [])),
    );
  }

  /** Removes for good the parents of the combined facts in `removed` (and theirs in turn), and adds their ids to it. Only the archived facts that lead to a removed one are opened. */
  #removeParents(removed: Set<number>, at: number): void {
    const archived = this.#heldNotes(true).filter((held) => held.faded === true && held.replacedBy !== undefined);
    const leading = new Set(removed);
    for (let found = true; found; ) {
      found = false;
      for (const held of archived) {
        if (!leading.has(held.id) && held.replacedBy !== undefined && leading.has(held.replacedBy)) {
          leading.add(held.id);
          found = true;
        }
      }
    }
    const candidates = archived.filter((held) => leading.has(held.id)).map((held) => this.#full(this.#row(held.id) as NoteRow));
    const parents = intoParents(candidates, removed);
    const newest = this.#newest()?.id;
    for (const parent of parents) {
      this.#remove(this.#row(parent.id) as NoteRow, at, { newest: parent.id === newest, putBack: false, side: true });
      removed.add(parent.id);
    }
  }

  /** A note put back that is archived behind a fact no longer kept (removed while it was away): read as `goneReplacement` reads it, and answered so. */
  #unorphaned(note: Note): Note {
    const target = note.replacedBy === undefined ? undefined : this.#row(note.replacedBy);
    if (note.replacedBy === undefined || (target !== undefined && target.gone === undefined)) {
      return note;
    }
    const gone = goneReplacement(note);
    if (gone === undefined) {
      return note;
    }
    this.#reseal(this.#row(note.id) as NoteRow, gone.note);
    this.#log.record(note.id, note.sources, gone.note.sources, "target");
    this.#mergeAgain(gone.again ? [note.id] : []);
    return gone.note;
  }

  /** Adds ids to the facts the next merge looks at again, in the caller's step. */
  #mergeAgain(ids: readonly number[]): void {
    if (ids.length > 0) {
      const { kv } = this.#records.storage;
      kv.put(MERGE_AGAIN_KEY, withMergeAgain(kv.get(MERGE_AGAIN_KEY), ids));
    }
  }

  /**
   * `NoteStore.ownerWords`: a note kept with the person's token read with `expandNames`' `owner`, while no name is held. The token is the store's own, so words that only say
   * "the person's" stay as they are.
   */
  ownerWords(notes: readonly Note[]): (string | undefined)[] {
    // Callers pass live notes as `list` just gave them: each is read against its own row, and one whose row is gone is said as it reads.
    const names = this.#ownNames();
    if ((names.person ?? "").trim() !== "") {
      return notes.map(() => undefined);
    }
    return notes.map((note) => {
      const row = this.#row(note.id);
      if (row === undefined) {
        return undefined;
      }
      const stored = this.#storedWords(row, note);
      if (stored !== undefined) {
        const said = expandNames(stored, names, { owner: true });
        return said === note.text ? undefined : said;
      }
      // Kept before the owner was written as the token, and not sealed again yet (`tokeniseKept` waits for a name): no token to read, so `toOwner`'s narrow guess, for any note the person did not write themselves.
      const guessed = note.by === "you" ? note.text : toOwner(note.text, names);
      return guessed === note.text ? undefined : guessed;
    });
  }

  /**
   * The words a note kept with the person's name as a token are sealed again as: its own, while `note` still reads as they do; a code or model edit of them (the person's own edit
   * comes back as plain words) is put back in the token form, so a correction keeps following a rename. None for a note kept as plain words.
   */
  #storedWords(row: NoteRow, note: Note): string | undefined {
    // Read from the envelope when the note was opened (`#read`) or by its own mark; opened again only for a row not read since.
    const mark = noteMark(row.rev, row.version, tailOf(row.sealed));
    const known = this.#stored.get(row.id);
    const stored =
      known?.mark === mark
        ? known.tokens
        : (() => {
            const payload = this.#records.openJson(noteContext(row.record, row.version), row.sealed);
            return payload.tk === NAME_TOKENS && typeof payload.text === "string" ? payload.text : undefined;
          })();
    if (stored === undefined) {
      return undefined;
    }
    const names = this.#ownNames();
    if (expandNames(stored, names) === note.text) {
      return stored;
    }
    const tokens = note.by === "you" ? note.text : tokenizeNames(escapeLiterals(note.text), names);
    return note.by !== "you" && holdsTokens(tokens) && expandNames(tokens, names) === note.text ? tokens : undefined;
  }

  /**
   * Lab's one-time move of the notes kept before names were tokens: a note the Sylo wrote with the person's name in its words is sealed again with the token in its place, when the token
   * reads back as exactly the words it had (so no one sees a change, and a rename then reaches it). The person's own words stay as typed. Batches of 200 by id; done once the mark is set,
   * which waits until a name is held. Counts only; no word reaches the log.
   */
  tokeniseKept(): { readonly done: boolean; readonly resealed: number; readonly skipped: number } {
    const { kv } = this.#records.storage;
    if (kv.get(NOTES_TOKENISED_KEY) === NOTES_TOKENISED_DONE) {
      return { done: true, resealed: 0, skipped: 0 };
    }
    // A store that ran the first pass (mark 1) runs once more for the notes kept as "The person's ..." from the start.
    if (kv.get(NOTES_TOKENISED_KEY) === 1) {
      kv.delete(NOTES_TOKENISED_KEY);
      kv.put(NOTES_TOKENISED_AT_KEY, 0);
    }
    // A locked store reads nothing: the pass stops here with no cursor and no mark, and the next keyed wake runs it.
    this.#records.needKey();
    const names = this.#ownNames();
    if ((names.person ?? "").trim() === "") {
      return { done: false, resealed: 0, skipped: 0 };
    }
    let resealed = 0;
    let skipped = 0;
    let after = typeof kv.get(NOTES_TOKENISED_AT_KEY) === "number" ? (kv.get(NOTES_TOKENISED_AT_KEY) as number) : 0;
    for (;;) {
      const rows = this.#records.sql
        .exec(`SELECT ${NOTE_COLUMNS} FROM notes WHERE gone IS NULL AND id > ? ORDER BY id LIMIT ?`, after, NOTES_TOKENISE_BATCH)
        .toArray()
        .map(noteRow);
      if (rows.length === 0) {
        break;
      }
      let movedHere = 0;
      let skippedHere = 0;
      try {
        this.#records.storage.transactionSync(() => {
          for (const row of rows) {
            const moved = this.#tokeniseOne(row, names);
            movedHere += moved === "moved" ? 1 : 0;
            skippedHere += moved === "skipped" ? 1 : 0;
          }
          kv.put(NOTES_TOKENISED_AT_KEY, rows[rows.length - 1]?.id ?? after);
        });
      } catch (error) {
        // The batch rolled back whole (rows, outbox, cursor): what is held in memory of its notes must not claim a reseal that storage lost.
        for (const row of rows) {
          this.#held.delete(row.id);
          this.#stored.delete(row.id);
        }
        throw error;
      }
      resealed += movedHere;
      skipped += skippedHere;
      after = rows[rows.length - 1]?.id ?? after;
    }
    kv.put(NOTES_TOKENISED_KEY, NOTES_TOKENISED_DONE);
    return { done: true, resealed, skipped };
  }

  /**
   * One note of the move to the token: moved, left as it is, or skipped. Only opening the note may be skipped (a note that will not decrypt or parse is counted and never rewritten);
   * a locked store, and any failure in or after the reseal, propagate so that the batch rolls back whole.
   */
  #tokeniseOne(row: NoteRow, names: OwnNames): "moved" | "left" | "skipped" {
    let note: Note;
    try {
      note = this.#full(row);
      if (note.by === "you" || this.#storedWords(row, note) !== undefined) {
        return "left";
      }
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        throw error;
      }
      return "skipped";
    }
    const tokens = tokenizeNames(escapeLiterals(note.text), names);
    if (!holdsTokens(tokens) || expandNames(tokens, names) !== note.text) {
      return "left";
    }
    this.#reseal(row, note, tokens);
    return "moved";
  }

  /** Seals a kept note again under its record's next version, in the place `#place` finds, and queues it. Its own version is `note.version`. */
  #reseal(row: NoteRow, note: Note, given?: string): void {
    const place = this.#place(row);
    const ctx = noteContext(row.record, place.version);
    // `given` is code's own correction in token form: kept as given only for a note kept so, and only when it reads back as the words now.
    const stored = given !== undefined && holdsTokens(given) && expandNames(given, this.#ownNames()) === note.text ? given : this.#storedWords(row, note);
    const sealed = this.#records.sealJson(ctx, notePayload(this.#records.storeId, note, stored));
    this.#records.sql.exec("UPDATE notes SET sealed = ?, version = ?, rev = ?, op = 'put' WHERE id = ?", buffer(sealed), ctx.version, note.version, row.id);
    this.#put(ctx, sealed, place);
    this.#hold(note, noteMark(note.version, ctx.version, tailOf(sealed)));
  }

  /** Every kept note's citations, in order of id: from what is held of each note, which opens only those changed since the last read. */
  refs(): { readonly id: number; readonly sources?: readonly SourceRef[]; readonly combined?: boolean; readonly told?: boolean }[] {
    return this.#fullNotes().map(({ id, sources, combined, told }) => ({
      id,
      ...(sources === undefined ? {} : { sources }),
      ...(combined === true ? { combined } : {}),
      ...(told === undefined ? {} : { told: true }),
    }));
  }

  /** Every source id a note row still names, a note removed within its put-back among them: none of those is free to be pruned. */
  namedSources(at: number): Set<string> {
    const named = new Set<string>();
    // A removal past its put-back needs none of its sources, and is not opened to say so.
    for (const found of this.#records.sql.exec(`SELECT ${NOTE_COLUMNS} FROM notes WHERE gone IS NULL OR gone > ?`, at - NOTE_PUT_BACK_MS)) {
      const row = noteRow(found);
      const ids =
        row.gone === undefined
          ? (this.#full(row).sources ?? []).map((ref) => ref.source)
          : (readRemains(this.#records.openJson(noteContext(row.record, row.version), row.sealed)).refs ?? []);
      for (const id of ids) {
        named.add(id);
      }
    }
    return named;
  }

  removeForGood(ids: readonly number[], at: number, citingOthers: readonly number[] = []): void {
    if (ids.length === 0) {
      return;
    }
    // A device that holds one of these cites another source too, and trims the source forgotten instead of dropping the fact (`NotesHeld.remove`): it is a side, so it lists again.
    const others = new Set(citingOthers);
    const newest = this.#newest()?.id;
    const behind = this.#archivedBehindNow();
    for (const id of ids) {
      const row = this.#row(id);
      if (row !== undefined && row.gone === undefined) {
        this.#remove(row, at, { newest: row.id === newest, putBack: false, ...(others.has(id) ? { side: true as const } : {}) });
      }
    }
    this.#afterRemoval(new Set(ids), at, "with a step", behind);
  }

  trim(id: number, sources: readonly SourceRef[]): void {
    const row = this.#row(id);
    if (row !== undefined && row.gone === undefined) {
      // A cut citation is a write to the fact (rule 367): one version more, `by` and `changed` as they were.
      const note = this.#full(row);
      this.#reseal(row, { ...note, sources, version: note.version + 1 });
      this.#log.record(id, note.sources, sources, "target");
    }
  }

  noPutBack(source: string): void {
    for (const found of this.#records.sql.exec(`SELECT ${NOTE_COLUMNS} FROM notes WHERE gone IS NOT NULL`).toArray()) {
      const row = noteRow(found);
      const payload = this.#records.openJson(noteContext(row.record, row.version), row.sealed);
      const remains = readRemains(payload);
      const refs = remains.refs ?? [];
      if (!refs.includes(source)) {
        continue;
      }
      // A combined fact's words rest on every source it cites: put back without one, it would hold the words of what was forgotten.
      const others = remains.combined === true ? [] : refs.filter((ref) => ref !== source);
      // With no source left it cites nothing a put-back could return: it has no word of where it came from.
      const { by: _by, at: _at, refs: _refs, ...rest } = payload;
      const left = others.length === 0 ? rest : { ...payload, refs: others };
      if (row.op === "put") {
        // The newest id's remains are at the backend too: they go there again, without the source.
        const place = this.#place(row);
        const ctx = noteContext(row.record, place.version);
        const sealed = this.#records.sealJson(ctx, left);
        this.#records.sql.exec("UPDATE notes SET sealed = ?, version = ? WHERE id = ?", buffer(sealed), ctx.version, row.id);
        this.#put(ctx, sealed, place);
      } else {
        const sealed = this.#records.sealJson(noteContext(row.record, row.version), left);
        this.#records.sql.exec("UPDATE notes SET sealed = ? WHERE id = ?", buffer(sealed), row.id);
      }
    }
  }

  stripQuotes(deleted: readonly string[]): boolean {
    let stripped = false;
    for (const found of this.#records.sql.exec(`SELECT ${NOTE_COLUMNS} FROM notes WHERE gone IS NULL ORDER BY id`).toArray()) {
      const row = noteRow(found);
      const was = this.#full(row);
      const next = tombstonedNote(was, deleted);
      if (next !== undefined) {
        this.#reseal(row, next);
        this.#log.record(next.id, was.sources, next.sources, "side");
        stripped = true;
      }
    }
    return stripped;
  }

  unsourcedIds(): number[] {
    return this.refs()
      .filter((note) => note.sources === undefined || note.sources.length === 0)
      .map((note) => note.id);
  }

  unsourced(ids: readonly number[]): BackfillNote[] {
    return ids.flatMap((id) => {
      const row = this.#row(id);
      if (row === undefined || row.gone !== undefined) {
        return [];
      }
      const note = this.#full(row);
      if (note.sources !== undefined && note.sources.length > 0) {
        return [];
      }
      const { at, by, from, batch, seq } = note;
      return [{ id, at, by, ...(from === undefined ? {} : { from }), ...(batch === undefined ? {} : { batch }), ...(seq === undefined ? {} : { seq }) }];
    });
  }

  give(id: number, sources: readonly SourceRef[], weights: { readonly importance: number; readonly confidence: number }, at: number): void {
    const row = this.#row(id);
    if (row !== undefined && row.gone === undefined) {
      const note = this.#full(row);
      // A note the person took the mark off stays so: the floor does not read it again.
      const sensitive = note.unmarked === true ? note.sensitive : sensitiveOf(note.text, note.topic, note.sensitive, note.value);
      this.#reseal(row, {
        ...note,
        sources,
        importance: note.importance ?? weights.importance,
        confidence: note.confidence ?? weights.confidence,
        ...(sensitive === true ? { sensitive } : {}),
      });
      this.#log.record(id, note.sources, sources, "side");
      // Newly marked: the pages that already cite it lose it, as a mark set by an edit does.
      if (sensitive === true && note.sensitive !== true) {
        this.#pages.forgetNotes(new Set([id]), at);
      }
    }
  }

  /** Keeps a new note under the next id, and takes back from the backend what was left of a removed note it follows. */
  #keep(text: string, at: number, origin: ReturnType<typeof checkedOrigin>, combined = false, stored?: string): Note {
    const before = this.#newest();
    const given: unknown = this.#records.storage.kv.get(NOTES_GIVEN_KEY);
    const id = Math.max(before?.id ?? 0, typeof given === "number" ? given : 0) + 1;
    const { sourceOrigin: _origin, quote: _quote, sources: _given, sensitive: _asked, judged: _judged, ...members } = origin;
    const sensitive = sensitiveOf(text, origin.topic, origin.sensitive, origin.value, origin.judged);
    const note: Note = {
      id,
      at,
      ...members,
      text,
      sources: refsFor(this.#sources, origin, at),
      ...(sensitive === true ? { sensitive } : {}),
      ...(chosenOf(origin) === true ? { chosen: true as const } : {}),
      ...(combined ? { combined: true as const } : {}),
      version: 1,
    };
    const ctx = noteContext(this.#records.recordId(`n${id}`));
    const sealed = this.#records.sealJson(ctx, notePayload(this.#records.storeId, note, stored));
    this.#records.sql.exec(
      "INSERT INTO notes (id, at, record, sealed, version, rev, op, batch) VALUES (?, ?, ?, ?, 1, 1, 'put', ?)",
      id,
      at,
      ctx.id,
      buffer(sealed),
      note.batch ?? null,
    );
    this.#queue("put", ctx, sealed);
    this.#hold(note, noteMark(note.version, ctx.version, tailOf(sealed)));
    if (before?.gone !== undefined && before.op === "put") {
      this.#unkeep(before, at);
    }
    return this.#made(note, combined);
  }

  /** Records a note kept: a combined fact is written beside its parents by a merge, which tells nothing of it. */
  #made(note: Note, combined: boolean): Note {
    this.#log.record(note.id, undefined, note.sources, combined ? "side" : "target");
    return note;
  }

  /**
   * Removes one note: its words go from this storage now, and its record from the backend. With `putBack`, what is left says where it came
   * from, for ten minutes; without, only the newest id keeps a row, and it says nothing but that the id was given.
   */
  #remove(
    row: NoteRow,
    at: number,
    how: { readonly newest: boolean; readonly putBack: boolean; readonly dropped?: string[]; readonly side?: true },
  ): RemovedNote {
    // Before the row goes: the first note's time is recorded while some row still shows it.
    this.#anchor();
    const { sql, storeId } = this.#records;
    // Before what is held of it goes: a removal is a side when nothing that tells it names this note.
    const cited = this.#citedBy(row);
    this.#log.record(row.id, cited, undefined, how.side === true ? "side" : "target");
    // Its vector goes at once; a note put back is indexed again from its words.
    sql.exec("DELETE FROM memory_notes WHERE id = ?", row.id);
    // What was held of it goes with it, in memory as in the storage: the words and subjects of a note forgotten stay nowhere.
    this.#held.delete(row.id);
    const was = how.putBack ? this.#full(row) : undefined;
    if (!how.putBack) {
      how.dropped?.push(...cited);
    }
    // What was held of it goes with it, in memory as in the storage: the words and subjects of a note forgotten stay nowhere.
    this.#held.delete(row.id);
    const place = this.#place(row);
    const rev = row.rev + 1;
    const left = {
      v: 2,
      store: storeId,
      id: row.id,
      gone: at,
      rev,
      ...(was === undefined ? {} : remainsOf({ ...was, refs: was.sources?.map((ref) => ref.source) })),
    };
    const removed = { id: row.id, version: rev, ...(was === undefined ? {} : { was }) };
    if (how.newest) {
      const ctx = noteContext(row.record, place.version);
      const sealed = this.#records.sealJson(ctx, left);
      sql.exec("UPDATE notes SET sealed = ?, version = ?, rev = ?, gone = ?, op = 'put' WHERE id = ?", buffer(sealed), ctx.version, rev, at, row.id);
      this.#put(ctx, sealed, place);
      return removed;
    }
    // A changeset made earlier may have written the note there, or may yet: what is left takes its words' place in it, and the delete follows.
    // Otherwise a record never sent has nothing to delete: its first version is still to be written.
    const ctx = noteContext(row.record, place.carried === undefined ? place.version : place.version + 1);
    if (place.carried !== undefined) {
      this.#put(noteContext(row.record, place.version), this.#records.sealJson(noteContext(row.record, place.version), left), place);
    }
    const op = place.carried !== undefined || ctx.version > 1 ? "delete" : "none";
    if (op === "delete") {
      this.#queue("delete", ctx, undefined, place.apart);
    }
    if (how.putBack) {
      const sealed = this.#records.sealJson(ctx, left);
      sql.exec("UPDATE notes SET sealed = ?, version = ?, rev = ?, gone = ?, op = ? WHERE id = ?", buffer(sealed), ctx.version, rev, at, op, row.id);
    } else {
      sql.exec("DELETE FROM notes WHERE id = ?", row.id);
    }
    return removed;
  }

  /** A note followed what was left of a removed one, whose id is no longer the newest: the backend's copy of it goes, and past its ten minutes its row. */
  #unkeep(row: NoteRow, at: number): void {
    const { version, apart } = this.#next(row);
    if (version > 1) {
      this.#queue("delete", noteContext(row.record, version), undefined, apart);
    }
    if (row.gone !== undefined && at - row.gone >= NOTE_PUT_BACK_MS) {
      this.#records.sql.exec("DELETE FROM notes WHERE id = ?", row.id);
    } else {
      this.#move(row, version, version > 1 ? "delete" : "none");
    }
  }

  /**
   * Says a row's record is at `version` and what it is there, sealing what the row holds again under that version when it differs, or when
   * asked `anew`. Answers the envelope the row holds after.
   */
  #move(row: NoteRow, version: number, op: NoteRow["op"], how: { readonly anew: boolean } = { anew: false }): Uint8Array {
    const { sql, sealer } = this.#records;
    if (version === row.version && !how.anew) {
      sql.exec("UPDATE notes SET op = ? WHERE id = ?", op, row.id);
      return row.sealed;
    }
    const sealed = sealer.seal(noteContext(row.record, version), sealer.open(noteContext(row.record, row.version), row.sealed));
    sql.exec("UPDATE notes SET sealed = ?, version = ?, op = ? WHERE id = ?", buffer(sealed), version, op, row.id);
    return sealed;
  }

  /**
   * The version a note's next change takes, and whether it is sent apart. A change of it still waiting unsent goes, and the new one takes its
   * version and stays apart if that one was: the backend never saw it. Otherwise it follows the version the row is at, or takes it when
   * nothing of it was ever sent.
   */
  #next(row: NoteRow): { readonly version: number; readonly apart: boolean } {
    const waiting = this.#records.sql
      .exec("DELETE FROM outbox WHERE scope = 'core' AND kind = ? AND record = ? AND batch IS NULL RETURNING version, apart", recordKinds.note, row.record)
      .toArray();
    if (waiting.length > 0) {
      return { version: Math.min(...waiting.map((change) => integer(change.version))), apart: waiting.some((change) => change.apart === 1) };
    }
    return { version: row.op === "none" ? row.version : row.version + 1, apart: false };
  }

  /**
   * Where what a note becomes goes. When a changeset made earlier and not yet answered carries a put of its record, there, at that put's
   * version: what that put held, the note's words before, is neither kept nor posted again. Otherwise as `#next` says. Either way no other
   * change of the note waits unsent after.
   */
  #place(row: NoteRow): NotePlace {
    const { sql } = this.#records;
    const next = this.#next(row);
    const put = sql
      .exec(
        "SELECT id, version, batch, length(envelope) AS size FROM outbox WHERE scope = 'core' AND kind = ? AND record = ? AND batch IS NOT NULL AND op = 'put'",
        recordKinds.note,
        row.record,
      )
      .toArray()[0];
    if (put === undefined) {
      return next;
    }
    const batch = string(put.batch);
    // A changeset this store made leaves the room (`Outbox.next`); one made before it did may not, and is then sent as it was.
    const held = integer(sql.exec("SELECT coalesce(sum(length(envelope)), 0) AS bytes FROM outbox WHERE batch = ?", batch).one().bytes);
    if (held - integer(put.size) + NOTE_ROOM > MAX_CHANGESET_BYTES) {
      return next;
    }
    return { version: integer(put.version), apart: next.apart, carried: { id: integer(put.id), batch } };
  }

  /** Sends what a note's record holds now: in the place `#place` found in a changeset already made, whose body is made again, or queued. */
  #put(ctx: RecordContext, envelope: Uint8Array, place: NotePlace): void {
    if (place.carried === undefined) {
      this.#queue("put", ctx, envelope, place.apart);
      return;
    }
    const { sql } = this.#records;
    sql.exec("UPDATE outbox SET envelope = ?, retaken = 1 WHERE id = ?", buffer(envelope), place.carried.id);
    const changes = sql.exec(`SELECT ${OUTBOX_COLUMNS} FROM outbox WHERE batch = ? ORDER BY id`, place.carried.batch).toArray().map(outboxChange);
    sql.exec("UPDATE outbox_batches SET body = ? WHERE id = ?", buffer(changesetBody(place.carried.batch, changes)), place.carried.batch);
  }

  /** Queues a change of a note's record for the backend, in the transaction that made it: a put with its envelope, a delete with none. */
  #queue(op: "put" | "delete", ctx: RecordContext, envelope?: Uint8Array, apart = false): void {
    this.#records.sql.exec(
      "INSERT INTO outbox (op, scope, kind, record, version, envelope, apart) VALUES (?, ?, ?, ?, ?, ?, ?)",
      op,
      ctx.scope,
      ctx.kind,
      ctx.id,
      ctx.version,
      buffer(envelope ?? new Uint8Array()),
      apart ? 1 : 0,
    );
  }

  /** Drops what is left of the notes removed ten minutes or more before `at`, all but the newest id's, which says the id was given. */
  #purge(at: number): void {
    // Before any row goes: the first note's time is recorded while some row still shows it.
    this.#anchor();
    const cutoff = at - NOTE_PUT_BACK_MS;
    // What the expired put-backs cited no longer needs the sources, unless a note still names them. Opened only when a source is still there
    // to go, and not at all without a key: the next change with one finds them. The newest id's row, which stays, is swept once (`#sweptNewest`).
    const expired = this.#records.sql
      .exec(`SELECT ${NOTE_COLUMNS} FROM notes WHERE gone IS NOT NULL AND gone <= ?`, cutoff)
      .toArray()
      .map(noteRow)
      .filter((row) => this.#sweptNewest !== sweptMark(row));
    this.#records.sql.exec("DELETE FROM notes WHERE gone IS NOT NULL AND gone <= ? AND id < (SELECT max(id) FROM notes)", cutoff);
    if (expired.length > 0 && this.#records.sealer.unlocked) {
      this.#sweep(
        expired.flatMap((row) => readRemains(this.#records.openJson(noteContext(row.record, row.version), row.sealed)).refs ?? []),
        at,
      );
      const newest = this.#newest();
      if (newest !== undefined && expired.some((row) => row.id === newest.id)) {
        this.#sweptNewest = sweptMark(newest);
      }
    }
  }

  /**
   * The ids of the sources a kept note cites. One removed for good keeps no put-back, so what it cited may be left with no citation. A note
   * that won't open is removed all the same, and names none.
   */
  #citedBy(row: NoteRow): string[] {
    try {
      return (this.#full(row).sources ?? []).map((ref) => ref.source);
    } catch {
      return [];
    }
  }

  /** Deletes the sources among `candidates` that nothing cites any more. */
  #sweep(candidates: readonly string[], at: number): void {
    if (candidates.length > 0) {
      this.#sources.sweep(candidates, at);
    }
  }

  #kept(): number {
    return integer(this.#records.sql.exec("SELECT count(*) AS kept FROM notes WHERE gone IS NULL").one().kept);
  }

  /** Whether `adding` more notes fit: the store holds `MAX_NOTES` facts, whatever its age. */
  /**
   * How many told notes are kept (`Note.told`), read from what is held of each (the mark is sealed); none without a key, when nothing can be added either. A
   * note that won't open is passed over and so counts as a fact: a count never throws for it, and the person's room is the side it errs on.
   */
  #toldKept(): number {
    return this.#records.sealer.unlocked ? this.#heldNotes(true).filter((held) => held.told !== undefined).length : 0;
  }

  #room(adding: number, at: number): boolean {
    this.#anchor(at);
    // The person's facts alone: told notes have a room of their own (`MAX_TOLD_NOTES`); the room is the store's size.
    const kept = this.#kept() - this.#toldKept();
    return kept + adding <= MAX_NOTES;
  }

  /**
   * The time the first note was kept, recorded the first time it is known and read back after: from the oldest note row there is when the store
   * is older than the record, else from `at` when it is the first note. Without an `at` (a removal about to take notes away) it only records what
   * rows show.
   */
  #anchor(at?: number): number | undefined {
    const found = firstKept(this.#records.storage.kv.get(NOTES_FIRST_KEY), () => this.#records.sql.exec("SELECT min(at) AS first FROM notes").one().first, at);
    if (found?.record === true) {
      this.#records.storage.kv.put(NOTES_FIRST_KEY, found.first);
    }
    return found?.first;
  }

  /** The row of the highest id ever given, kept or removed. */
  #newest(): NoteRow | undefined {
    const row = this.#records.sql.exec(`SELECT ${NOTE_COLUMNS} FROM notes ORDER BY id DESC LIMIT 1`).toArray()[0];
    return row === undefined ? undefined : noteRow(row);
  }

  #row(id: number): NoteRow | undefined {
    const row = this.#records.sql.exec(`SELECT ${NOTE_COLUMNS} FROM notes WHERE id = ?`, id).toArray()[0];
    return row === undefined ? undefined : noteRow(row);
  }

  /** The notes kept now that `target` names, in order of id. */
  #targets(target: NoteTarget): NoteRow[] {
    const { sql } = this.#records;
    const kept = `SELECT ${NOTE_COLUMNS} FROM notes WHERE gone IS NULL AND`;
    if ("ids" in target) {
      const ids = [...new Set(target.ids)].sort((a, b) => a - b);
      return ids.flatMap((id) => sql.exec(`${kept} id = ?`, id).toArray()).map(noteRow);
    }
    if ("batch" in target) {
      return isNoteBatch(target.batch) ? sql.exec(`${kept} batch = ? ORDER BY id`, target.batch).toArray().map(noteRow) : [];
    }
    return sql.exec(`${kept} id <= ? ORDER BY id`, target.through).toArray().map(noteRow);
  }

  /**
   * The subjects the kept notes name, by their key, from what is held of each (`#heldNotes`), in the caller's transaction when it is about to
   * write, so nothing comes between what is read here and what is then kept.
   */
  #named(withSensitive = true, leaveOutFaded = false): Map<string, SubjectInUse> {
    return subjectsNamed(
      this.#heldNotes().filter((note) => note.about !== undefined && filterKeeps({ leaveOutSensitive: !withSensitive, leaveOutFaded }, note)),
    );
  }

  /**
   * What is held of every kept note, in order of id, made current first: each kept row's mark is read in the clear, a note whose entry doesn't
   * stand for the envelope kept now is opened and held again, and the entry of a note no longer kept goes. Without keys nothing held is used:
   * it goes, and every kept note is opened, which throws `SealedStoreLocked` as an open always did. With `skipUnopenable`, a note that won't open for another
   * reason (sealed to an epoch this session doesn't name) is left out instead of holding the rest back: what a removal reads can never stop it.
   */
  #heldNotes(skipUnopenable = false): HeldNote[] {
    if (!this.#records.sealer.unlocked) {
      this.forget();
    }
    const marks = this.#records.sql.exec("SELECT id, rev, version, hex(substr(sealed, -16)) AS tail FROM notes WHERE gone IS NULL ORDER BY id").toArray();
    const kept = new Set<number>();
    const held = marks.flatMap((found) => {
      const id = integer(found.id);
      kept.add(id);
      const mark = noteMark(integer(found.rev), integer(found.version), string(found.tail));
      const known = this.#held.get(id);
      if (known?.mark === mark) {
        return [known];
      }
      try {
        return [this.#hold(this.#read(this.#row(id) as NoteRow), mark, true)];
      } catch (error) {
        if (!skipUnopenable || error instanceof SealedStoreLocked) {
          throw error;
        }
        return [];
      }
    });
    for (const id of this.#held.keys()) {
      if (!kept.has(id)) {
        this.#held.delete(id);
      }
    }
    return held;
  }

  /**
   * Holds what `note` names, as read from (or just sealed into) the envelope `mark` names; the whole note too when it was `opened` from that
   * envelope, so a later read of every note opens only those changed since. A note just sealed is held without it and opened once when read.
   */
  #hold(note: Note, mark: string, opened = false): HeldNote {
    const held: HeldNote = {
      id: note.id,
      at: note.at,
      by: note.by,
      mark,
      ...personMarks(note.text, note.about, note.importance, this.#personName(), this.#names, note.key, note.value),
      searchLine: foldForSearch([note.text, ...(note.about ?? []).map((subject) => subject.name)].join("\n")),
      ...(note.lastSeen === undefined ? {} : { lastSeen: note.lastSeen }),
      ...(note.changed === undefined ? {} : { changed: note.changed }),
      ...(note.importance === undefined ? {} : { importance: note.importance }),
      compared: comparedLine(note.text),
      ...(note.about === undefined ? {} : { about: note.about }),
      ...(note.sensitive === true ? { sensitive: true as const } : {}),
      ...(note.faded === true ? { faded: true as const } : {}),
      ...(note.replacedBy === undefined ? {} : { replacedBy: note.replacedBy }),
      ...(note.outside === true ? { outside: true as const } : {}),
      ...(note.told === undefined ? {} : { told: note.told }),
      ...(opened ? { note } : {}),
    };
    this.#held.set(note.id, held);
    return held;
  }

  /** A kept note's row as a note: from what is held of it while that stands for its envelope and holds the whole note, else opened and held. */
  #full(row: NoteRow): Note {
    if (!this.#records.sealer.unlocked) {
      this.forget();
    }
    const mark = noteMark(row.rev, row.version, tailOf(row.sealed));
    const held = this.#held.get(row.id);
    if (held?.mark === mark && held.note !== undefined) {
      return held.note;
    }
    const note = this.#read(row);
    this.#hold(note, mark, true);
    return note;
  }

  /** Every kept note, in order of id, as `#heldNotes` reads them: only those not held whole as their envelope stands now are opened. */
  #fullNotes(): Note[] {
    return this.#heldNotes().map((held) => held.note ?? this.#full(this.#row(held.id) as NoteRow));
  }

  /**
   * `about` as it is kept: each subject a kept note names takes that note's spelling and kind. Nothing is opened for a note about no
   * subject, and an empty list, an edit's way of taking the subjects away, stays one.
   */
  #about(about: readonly NoteSubject[] | undefined): { readonly about?: readonly NoteSubject[] } {
    if (about === undefined) {
      return {};
    }
    // The person is never a subject of their own note: the You page is their page, and no second page opens under their name.
    const others = withoutOwnNames(about, this.#personName()).filter((subject) => !holdsTokens(subject.name));
    return { about: others.length === 0 ? others : keptAbout(others, this.#named()) };
  }

  /**
   * A note's words as read: a token note reads with the names held now. A note code kept as "The person's Y is V." (before the owner was written as the token) reads as "{user}'s Y is V.",
   * so no one sees the literal while a name is held; `tokeniseKept` seals it again in token form.
   */
  #words(payload: Record<string, unknown>, by: string): string {
    const text = String(payload.text);
    if (payload.tk === NAME_TOKENS) {
      return expandNames(text, this.#ownNames());
    }
    if (by !== "you" && OWNER_LITERAL.test(text) && (this.#ownNames().person ?? "").trim() !== "") {
      return expandNames(`${USER_TOKEN}'s ${escapeLiterals(text.replace(OWNER_LITERAL, ""))}`, this.#ownNames());
    }
    return text;
  }

  #read(row: NoteRow): Note {
    const payload = this.#records.openJson(noteContext(row.record, row.version), row.sealed);
    const topic = typeof payload.topic === "string" && payload.topic !== "" ? { topic: payload.topic } : {};
    const about = readAbout(payload.about);
    // A note sealed before notes said who wrote them is your Sylo's: only it could keep one then.
    const { refs: _refs, ...remains } = readRemains(payload);
    this.#stored.set(row.id, {
      mark: noteMark(row.rev, row.version, tailOf(row.sealed)),
      tokens: payload.tk === NAME_TOKENS ? String(payload.text) : undefined,
    });
    return {
      ...remains,
      id: row.id,
      at: row.at,
      by: author(payload.by) ?? "sylo",
      // The one place a note's words are read: a note kept with the person's name as a token reads with the names held now (`NAME_TOKENS`).
      text: this.#words(payload, author(payload.by) ?? "sylo"),
      ...topic,
      ...(about === undefined ? {} : { about }),
      ...readExtras(payload),
      version: row.rev,
    };
  }
}

/** `read`, asked at most once for each key: what it answered the first time is answered again. */
function onceEach<K, V>(read: (key: K) => V): (key: K) => V {
  const answered = new Map<K, V>();
  return (key) => {
    if (!answered.has(key)) {
      answered.set(key, read(key));
    }
    return answered.get(key) as V;
  };
}

/**
 * What `SealedNotes` holds in memory of one kept note: what it names, whether it is sensitive or faded, who wrote it, when its words last
 * changed and what it weighs (what the page gate reads of it), and its words as an import compares them, for
 * exactly the envelope `mark` names. Never written anywhere.
 */
interface HeldNote
  extends Pick<Note, "id" | "at" | "by" | "about" | "changed" | "lastSeen" | "sensitive" | "importance" | "faded" | "replacedBy" | "outside" | "told"> {
  readonly mark: string;
  /** Whether its words state something of the person themselves, all of them or a part (`personMarks`), as the page gate reads it. */
  readonly ofPerson?: true;
  readonly tiedToPerson?: true;
  /** The whole note, when it was opened from the envelope `mark` names (a list, a search's answer, its citations): what a later read answers with. */
  readonly note?: Note;
  /** Its words and its subjects' names, folded as a search reads them (`foldForSearch`). */
  readonly searchLine: string;
  /** Its words as an import compares a line with them (`comparedLine`). */
  readonly compared: string;
}

/** What tells one expired put-back's row from another, for `#purge`'s one sweep of it. */
function sweptMark(row: NoteRow): string {
  return `${row.id}.${noteMark(row.rev, row.version, tailOf(row.sealed))}`;
}

/** What tells one envelope of a note's row from another: the note's version, its record's, and the envelope's last 16 bytes in hex. */
function noteMark(rev: number, version: number, tail: string): string {
  return `${rev}.${version}.${tail}`;
}

/** An envelope's last 16 bytes in upper-case hex, as SQLite's `hex(substr(sealed, -16))` reads them. */
function tailOf(sealed: Uint8Array): string {
  let hex = "";
  for (const byte of sealed.subarray(Math.max(0, sealed.length - 16))) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex.toUpperCase();
}

/** A removed note put back: what it kept of where it came from and what it weighed, with the words, refs (ids alone), mark, key and value given now. */
function putBackNote(
  row: NoteRow,
  remains: Partial<NoteRemains>,
  now: {
    readonly text: string;
    readonly topic: string | undefined;
    readonly about?: readonly NoteSubject[];
    readonly sources: readonly string[];
    readonly sensitive: true | undefined;
    /** True when the device's put-back marks it itself: a note the person had taken the mark off otherwise comes back unmarked, whatever words the floor reads. */
    readonly asked: boolean;
    readonly key: string | undefined;
    readonly value: string | undefined;
  },
): Note {
  const { refs: _refs, unmarked: _unmarked, chosen: _chosen, sensitive: was, ...kept } = remains;
  const unmarked = remains.unmarked === true && !now.asked;
  const marked = !unmarked && (now.sensitive === true || was === true);
  return {
    ...kept,
    // A mark the person or a command chose comes back chosen; a put-back by a device that marks it itself leaves it as it was.
    ...(marked && remains.chosen === true ? { chosen: true as const } : {}),
    id: row.id,
    at: row.at,
    by: remains.by ?? "sylo",
    text: now.text,
    ...(now.topic === undefined ? {} : { topic: now.topic }),
    ...(now.about === undefined ? {} : { about: now.about }),
    sources: now.sources.map((source) => ({ source })),
    ...(marked ? { sensitive: true as const } : {}),
    ...(unmarked ? { unmarked: true as const } : {}),
    ...(now.key === undefined ? {} : { key: now.key }),
    ...(now.value === undefined ? {} : { value: now.value }),
    version: row.rev + 1,
  };
}

/**
 * Whether an envelope didn't open for want of a key a later session may hold: none released (`SealedStoreLocked`), or none of the epoch it
 * was sealed under (the crypto core's `wrong_recipient`). Anything else is an envelope that will never open.
 */
export function wantsKey(error: unknown): boolean {
  return error instanceof SealedStoreLocked || (error instanceof Error && (error as { readonly code?: unknown }).code === "wrong_recipient");
}

export function pageContext(record: string, version = 1): RecordContext {
  return { use: "record", scope: "core", kind: recordKinds.page, id: record, version };
}

const PAGE_COLUMNS = "id, at, record, sealed, version, rev";
/**
 * More bytes than any page's envelope holds (a test seals the largest): an article of `ARTICLE_MAX_BYTES`, each byte of which JSON may
 * write as two (a quote, a backslash, a tab, a line end), a title of four-byte characters, and `MAX_PAGE_PINS` pin keys of 160 four-byte
 * characters each: about 391 KB. A changeset leaves each put of a page this much room, so what the page becomes before the backend answers
 * always fits in its place; ten pages' puts fit one changeset.
 */
export const PAGE_ROOM = 409_600;

/** A page's row. `version` is its record's version at the backend once the outbox has drained, which `sealed` is sealed under; `rev` is the page's own. */
interface PageRow {
  readonly id: string;
  readonly at: number;
  readonly record: string;
  readonly sealed: Uint8Array;
  readonly version: number;
  readonly rev: number;
}

function pageRow(row: Row): PageRow {
  return {
    id: string(row.id),
    at: integer(row.at),
    record: string(row.record),
    sealed: blob(row.sealed),
    version: integer(row.version),
    rev: integer(row.rev),
  };
}

/** What the page gate reads of the rest of the store, in the step that writes. */
interface PageReads {
  readonly note: PageRoom["note"];
  readonly named: PageRoom["named"];
  readonly keeping: PageRoom["keeping"];
}

/** The template a write may seal its words with: the seed's own, or the model's for the person's own page (kept only when it reads back as the words, `#kept`). */
function templateOf(page: Page, writer: PageWriter): string | undefined {
  return writer.system === true || (writer.by === "sylo" && page.address === YOU_PAGE_ADDRESS) ? writer.template : undefined;
}

/** The mark of a page payload whose words are kept with the names as tokens (`tk`): one without it is read as the words it holds, a `{user}` in it a `{user}`. */
const NAME_TOKENS = 1;
/** The owner as code once wrote it into a kept note, for a person with a name held. */
const OWNER_LITERAL = /^The person['\u2019]s /u;

/**
 * The person's pages, each a record of `core` the backend keeps a copy of, under a random id the store makes (`<store>-p<id>`), never one
 * made from a name. In the clear beside each: its id, when its article last changed, and its versions. Its address, title, article and pins are
 * sealed. Every write and removal is planned by the one gate (`@sylo/loop/page-gate`) in the transaction that keeps it.
 *
 * A change seals the page again under its record's next version. A removal takes the row and its words out of the storage at once, and
 * the record from the backend: a deletion, which no listing holds. What is left of a removed page, its id, when it went and its version,
 * is sealed only to take a put's place in a changeset already made (as a note's is), so no word of it is posted after it went.
 *
 * One change of a page waits unsent at most, and a changeset already made and not yet answered is no exception: the page as it is now
 * takes its put's place there under the same version, and the changeset's body is made again under its key, as for a note.
 */
class SealedPages implements PageStore {
  readonly #records: Records;
  readonly #reads: PageReads;
  /**
   * Which notes each page cites, by the page's id, in this object's memory only and never at rest: ids, no word. It spares the forget
   * cascade opening every page at each removal. An entry stands for exactly the envelope it was read from (`#mark`: the row's versions and
   * the envelope's last bytes, which no other seal repeats), so a page changed since, by a write, a cut, a read-back or a change rolled back
   * with its transaction, is read again; `unread` for one that couldn't be opened or read.
   */
  readonly #cites = new Map<string, { readonly mark: string; readonly notes: ReadonlySet<number> | "unread" }>();
  /**
   * Each page's id, address and title, by its id, in this object's memory only and never at rest: what finding a subject's page and a free
   * address needs, which opened every page at each write to a subject's page. An entry stands for exactly the envelope it was read from (its
   * mark, as `#cites`'), so a page changed since is opened again; undefined for one that doesn't read as a page. Dropped whole when the keys
   * change, and never answered from without keys.
   */
  readonly #identities = new Map<string, { readonly mark: string; readonly identity: Pick<Page, "id" | "address" | "title"> | undefined }>();
  /**
   * What each page opened last keeps of its article, in this object's memory only: whether it keeps it as tokens, and then the article as kept, for
   * exactly the envelope `mark` names (as `#cites`'). Dropped whole when the keys change.
   */
  readonly #kepts = new Map<string, { readonly mark: string; readonly tokens: boolean; readonly article: string }>();
  /** Told of each page kept, changed or removed, as it is (`SealedStore.watchPages`): ids and versions. */
  watch: PageWatch | undefined;

  #ownNames: () => OwnNames = () => ({});

  constructor(records: Records, reads: PageReads) {
    this.#records = records;
    this.#reads = reads;
  }

  /** The names an article is read with and kept by: the tokens `{user}` and `{sylo}` at rest, the names held now when read (`@sylo/mepedia/names`). */
  namesFrom(names: () => OwnNames): void {
    this.#ownNames = names;
  }

  /** What a page is sealed as, with `article` its words as kept (tokens and all), marked as kept so when `tokens` says they hold some. */
  #payload(page: Page, article: string, tokens: boolean): Record<string, unknown> {
    return { ...pagePayload(this.#records.storeId, { ...page, article }), ...(tokens ? { tk: NAME_TOKENS } : {}) };
  }

  /**
   * The article a page is sealed as, and whether it holds tokens. Names become tokens in one case only: the generator wrote this page and handed
   * over its own template with the names as tokens (`PageWriter.template`), and that template reads as exactly the words being written. Never
   * from searching words for a name. Otherwise a page that keeps tokens and is sealed again with the words it reads as now (a pin, an importance,
   * a version) keeps what it has; any other words are kept as written.
   */
  #kept(row: PageRow | undefined, page: Page, template?: string): readonly [string, boolean] {
    const names = this.#ownNames();
    if (template !== undefined && holdsTokens(template) && expandNames(template, names) === page.article) {
      return [template, true];
    }
    const was = row === undefined ? undefined : this.#wasKept(row);
    if (was?.tokens === true && expandNames(was.article, names) === page.article) {
      return [was.article, true];
    }
    return [page.article, false];
  }

  /** The article a row keeps, with its tokens, and whether it keeps it as tokens: from what was held when it was last opened, else opened. */
  #wasKept(row: PageRow): { readonly tokens: boolean; readonly article: string } | undefined {
    const held = this.#kepts.get(row.id);
    if (held?.mark === `${row.rev}.${row.version}.${tailOf(row.sealed)}`) {
      return held;
    }
    const read = this.#readKept(row)[0];
    return read === undefined ? undefined : { tokens: read.tokens, article: read.page.article };
  }

  /**
   * The generator's own pages moved to tokens: for each of `wanted` (a page the seed wrote and that still reads as the words it wrote, with the same
   * words as a template of tokens), counts those kept as words, and with `apply` seals them again as tokens. What is read of a page is the same, so its
   * version and time stay and no device is told of it. No other page is read or touched.
   */
  tokenise(apply: boolean, wanted: readonly SeededTemplate[]): number {
    return this.#records.storage.transactionSync((): number => {
      let changed = 0;
      for (const each of wanted) {
        const row = this.#row(each.id);
        const page = row === undefined ? undefined : this.#movable(row, each);
        if (row !== undefined && page !== undefined) {
          changed += 1;
          if (apply) {
            this.#change(row, page, { tell: false, template: each.template });
          }
        }
      }
      return changed;
    });
  }

  /** The page of `row` when `seeded` moves it: kept as words, at the version the seed wrote, and reading as exactly what the template reads as now. */
  #movable(row: PageRow, seeded: SeededTemplate): Page | undefined {
    const read = this.#readKept(row)[0];
    if (read === undefined || read.tokens || read.page.version !== seeded.version) {
      return undefined;
    }
    return holdsTokens(seeded.template) && expandNames(seeded.template, this.#ownNames()) === read.page.article ? read.page : undefined;
  }

  /**
   * After a rename: one version more for each page that keeps a name as a token, so a device that holds its article reads it again with the names
   * held now (the article read changed, though what is kept did not). Returns the pages moved, with the version each had and has.
   */
  renamed(): { readonly id: string; readonly was: number; readonly now: number }[] {
    return this.#records.storage.transactionSync(() => {
      const moved: { id: string; was: number; now: number }[] = [];
      const rows = this.#records.sql.exec(`SELECT ${PAGE_COLUMNS} FROM pages ORDER BY id`).toArray().map(pageRow);
      for (const row of rows) {
        const raw = this.#readKept(row)[0];
        if (raw?.tokens === true && hasNameToken(raw.page.article)) {
          this.#change(row, { ...raw.page, version: raw.page.version + 1 }, { stored: raw.page.article });
          moved.push({ id: row.id, was: raw.page.version, now: raw.page.version + 1 });
        }
      }
      return moved;
    });
  }

  async get(which: { readonly id: string } | { readonly address: string }): Promise<Page | undefined> {
    const id = "id" in which ? which.id : this.#identified().find((each) => each.address === which.address)?.id;
    const page = id === undefined ? undefined : this.#page(id);
    return page === undefined ? undefined : this.#weighed(page);
  }

  /** Drops what is held of the pages' addresses and titles: the keys changed. */
  forget(): void {
    this.#identities.clear();
    this.#kepts.clear();
  }

  async list(page: { readonly limit: number; readonly before?: PageCursor }): Promise<readonly Page[]> {
    const { before } = page;
    const rows = this.#records.sql
      .exec(
        `SELECT ${PAGE_COLUMNS} FROM pages WHERE (? IS NULL OR at < ? OR (at = ? AND id < ?)) ORDER BY at DESC, id DESC LIMIT ?`,
        before?.at ?? null,
        before?.at ?? null,
        before?.at ?? null,
        before?.id ?? null,
        page.limit,
      )
      .toArray();
    // Each note weighed once for the whole listing, however many of its pages cite it.
    const note = onceEach(this.#reads.note);
    return rows.flatMap((row) => this.#read(pageRow(row))).map((each) => this.#weighed(each, note));
  }

  async count(): Promise<number> {
    return this.#count();
  }

  /** `page` with the importance it shows: the person's setting, else worked out from the facts it cites now (`note` reads each). */
  #weighed(page: Page, note: PageRoom["note"] = this.#reads.note): Page {
    return withImportance(page, note);
  }

  async setImportance(id: string, expectedVersion: number, importance: number): Promise<PageImportance> {
    if (!this.#records.sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    return this.#records.storage.transactionSync((): PageImportance => {
      const row = this.#row(id);
      const page = row === undefined ? undefined : this.#read(row)[0];
      if (row === undefined || page === undefined) {
        return { outcome: "gone" };
      }
      if (page.version !== expectedVersion) {
        return { outcome: "changed", page: this.#weighed(page) };
      }
      const set = importanceSet(page, importance);
      this.#change(row, set);
      return { outcome: "done", page: set };
    });
  }

  async write(target: PageTarget, article: string, expectedVersion: number, writer: PageWriter, at: number): Promise<PageWrite> {
    // Pages are opened to be found and the write sealed: both need a key, asked for before anything is read.
    if (!this.#records.sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    return this.#records.storage.transactionSync((): PageWrite => {
      const plan = planPageWrite(this.#room(), target, article, expectedVersion, writer, at);
      if (plan.outcome === "write") {
        const row = this.#row(plan.page.id);
        // the generator's own template of tokens counts for the seed's write; the model's own page for the person may hand one too, which the page keeps only when it reads back as exactly the words
        // (`#kept`). For any other writer or page the words are kept as written.
        const template = templateOf(plan.page, writer);
        if (row === undefined) {
          this.#make(plan.page, template);
        } else {
          this.#change(row, plan.page, { ...(template === undefined ? {} : { template }) });
        }
      }
      return "page" in plan.answer ? { ...plan.answer, page: this.#weighed(plan.answer.page) } : plan.answer;
    });
  }

  async remove(id: string, expectedVersion: number, writer: PageWriter, at: number): Promise<PageRemoval> {
    if (!this.#records.sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    return this.#records.storage.transactionSync((): PageRemoval => {
      const plan = planPageRemoval(this.#room(), id, expectedVersion, writer);
      const row = this.#row(id);
      if (plan.outcome === "answer" || row === undefined) {
        if (plan.outcome !== "answer") {
          return { outcome: "gone" };
        }
        return plan.answer.outcome === "changed" ? { ...plan.answer, page: this.#weighed(plan.answer.page) } : plan.answer;
      }
      this.#remove(row, at);
      return { outcome: "done", id, version: row.rev + 1 };
    });
  }

  /**
   * Makes the backend hold a page's record as this store does, when it holds `held` as the record's newest version instead of what a change
   * sent expected (backend API spec, rule 40), or refused the change. Every change of the record leaves the outbox, and what the page is now
   * is sealed again under the version after `held` and the epoch that is current, and queued; a removed page's delete is queued instead,
   * unless nothing is left there to delete: `ended`, or a record never written. `apart` sends it in a changeset of its own. Says whether
   * something was queued. Runs in the caller's transaction; throws without a key for `core`, changing nothing.
   */
  resettle(record: string, held: number, how: { readonly apart: boolean; readonly ended: boolean }): boolean {
    const { sql } = this.#records;
    sql.exec("DELETE FROM outbox WHERE scope = 'core' AND kind = ? AND record = ?", recordKinds.page, record);
    const found = sql.exec(`SELECT ${PAGE_COLUMNS} FROM pages WHERE record = ?`, record).toArray()[0];
    const ctx = pageContext(record, held + 1);
    if (found !== undefined) {
      this.#queue("put", ctx, this.#move(pageRow(found), ctx.version), how.apart);
      return true;
    }
    const left = held > 0 && !how.ended;
    if (left) {
      this.#queue("delete", ctx, undefined, how.apart);
    }
    return left;
  }

  /** Seals what a row holds again under `version`, always, so an envelope refused for its epoch goes under the current one. */
  #move(row: PageRow, version: number): Uint8Array {
    const { sql, sealer } = this.#records;
    const sealed = sealer.seal(pageContext(row.record, version), sealer.open(pageContext(row.record, row.version), row.sealed));
    sql.exec("UPDATE pages SET sealed = ?, version = ? WHERE id = ?", buffer(sealed), version, row.id);
    return sealed;
  }

  /**
   * Cuts what cites one of `ids` from every page `which` chooses (all of them, for a removal of notes; for a note's correction, those
   * `pagesCorrected` names), in the caller's transaction: each page is opened, and one that cites such a note is sealed again under its
   * record's next version, or removed when it is left with nothing and no pin. A page that can't be opened for want of a key throws, so
   * what it is part of keeps nothing, and can be done again once the key is there. A page that can't be opened otherwise, or doesn't read as
   * a page, can be neither read nor cut, and may hold the note's words: it goes whole, so a note's words never outlive it for want of a
   * readable page, and no word of it is left. No screen and no write could reach it.
   */
  forgetNotes(ids: ReadonlySet<number>, at: number, which: (page: Page) => boolean = () => true): void {
    if (ids.size === 0) {
      return;
    }
    for (const { id, opened } of this.#citing(ids)) {
      const row = this.#row(id) as PageRow;
      const page = opened ?? this.#readable(row);
      if (page === undefined) {
        this.#remove(row, at);
        continue;
      }
      const forgot = which(page) ? cutFrom(page, ids, at) : undefined;
      if (forgot?.outcome === "gone") {
        this.#remove(row, at);
      } else if (forgot !== undefined) {
        this.#change(row, forgot.page);
      }
    }
  }

  /**
   * The pages that may cite one of `ids`, by what `#cites` holds of each, read again where its entry doesn't stand for the envelope kept
   * now: each with the page when it was opened to be known, and undefined for one that can't be read (`unread`, which goes whole).
   */
  #citing(ids: ReadonlySet<number>): { readonly id: string; readonly opened: Page | undefined }[] {
    const marks = this.#records.sql.exec("SELECT id, rev, version, hex(substr(sealed, -16)) AS tail FROM pages ORDER BY id").toArray();
    const kept = new Set(marks.map((mark) => string(mark.id)));
    for (const id of this.#cites.keys()) {
      if (!kept.has(id)) {
        this.#cites.delete(id);
      }
    }
    return marks.flatMap((found) => {
      const id = string(found.id);
      const mark = `${integer(found.rev)}.${integer(found.version)}.${string(found.tail)}`;
      const known = this.#cites.get(id);
      let opened: Page | undefined;
      let notes = known?.mark === mark ? known.notes : undefined;
      if (notes === undefined) {
        opened = this.#readable(this.#row(id) as PageRow);
        notes = opened === undefined ? "unread" : citedNotes(opened.article);
        this.#cites.set(id, { mark, notes });
      }
      return notes === "unread" || [...notes].some((note) => ids.has(note)) ? [{ id, opened }] : [];
    });
  }

  /**
   * Puts back the pages a history read back holds, as they are at the backend, and queues the deletes of the records `stale` names. Then cuts
   * from each what leans on nothing kept now (`unsourcedRefs`: a note forgotten, corrected or taken off the page's subject whose page change
   * was lost with the storage), sealed again under its record's next version and queued, or removed when it is left with nothing and no
   * pin; its time stays. Runs after the notes and the transcript are back.
   */
  readBack(pages: readonly RestoredPage[], stale: readonly { readonly record: string; readonly version: number }[]): void {
    for (const page of pages) {
      this.#records.sql.exec(
        "INSERT INTO pages (id, at, record, sealed, version, rev) VALUES (?, ?, ?, ?, ?, ?)",
        page.id,
        page.at,
        page.record,
        buffer(page.envelope),
        page.version,
        page.rev,
      );
    }
    for (const { record, version } of stale) {
      this.#queue("delete", pageContext(record, version + 1));
    }
    const room = this.#room();
    for (const { id } of pages) {
      const row = this.#row(id);
      const page = row === undefined ? undefined : this.#read(row)[0];
      const cut = row === undefined || page === undefined ? undefined : forgetRefs(page, unsourcedRefs(page, room.note, room.message), page.at);
      if (row !== undefined && cut?.outcome === "gone") {
        this.#remove(row, page?.at ?? row.at);
      } else if (row !== undefined && cut !== undefined) {
        this.#change(row, cut.page);
      }
    }
  }

  /** Keeps a new page at its record's first version, and queues it. */
  #make(page: Page, template?: string): void {
    const ctx = pageContext(this.#records.recordId(`p${page.id}`));
    const sealed = this.#records.sealJson(ctx, this.#payload(page, ...this.#kept(undefined, page, template)));
    this.#records.sql.exec(
      "INSERT INTO pages (id, at, record, sealed, version, rev) VALUES (?, ?, ?, ?, 1, ?)",
      page.id,
      page.at,
      ctx.id,
      buffer(sealed),
      page.version,
    );
    this.#queue("put", ctx, sealed);
    this.watch?.(page.id);
  }

  /** Seals what a kept page becomes under its record's next version, in the place `#place` finds. */
  #change(row: PageRow, page: Page, how: { readonly tell?: boolean; readonly template?: string; readonly stored?: string } = {}): void {
    const place = this.#place(row);
    const ctx = pageContext(row.record, place.version);
    const kept = how.stored === undefined ? this.#kept(row, page, how.template) : ([how.stored, true] as const);
    const sealed = this.#records.sealJson(ctx, this.#payload(page, ...kept));
    this.#records.sql.exec(
      "UPDATE pages SET at = ?, sealed = ?, version = ?, rev = ? WHERE id = ?",
      page.at,
      buffer(sealed),
      ctx.version,
      page.version,
      row.id,
    );
    this.#put(ctx, sealed, place);
    if (how.tell !== false) {
      this.watch?.(row.id);
    }
  }

  /**
   * Removes a page: its row goes, and its record from the backend. A changeset made earlier may have written the page there, or may yet:
   * what is left of it (no word) takes its put's place, and the delete follows. Otherwise a record never sent has nothing to delete.
   */
  #remove(row: PageRow, at: number): void {
    const place = this.#place(row);
    if (place.carried !== undefined) {
      const left = pageContext(row.record, place.version);
      this.#put(left, this.#records.sealJson(left, pageRemains(this.#records.storeId, row.id, at, row.rev + 1)), place);
    }
    const ctx = pageContext(row.record, place.carried === undefined ? place.version : place.version + 1);
    if (place.carried !== undefined || ctx.version > 1) {
      this.#queue("delete", ctx, undefined, place.apart);
    }
    this.#records.sql.exec("DELETE FROM pages WHERE id = ?", row.id);
    this.#kepts.delete(row.id);
    this.watch?.(row.id, row.rev + 1);
  }

  /**
   * The version a page's next change takes, and whether it is sent apart. A change of it still waiting unsent goes, and the new one takes
   * its version and stays apart if that one was: the backend never saw it. Otherwise it follows the version the row is at.
   */
  #next(row: PageRow): { readonly version: number; readonly apart: boolean } {
    const waiting = this.#records.sql
      .exec("DELETE FROM outbox WHERE scope = 'core' AND kind = ? AND record = ? AND batch IS NULL RETURNING version, apart", recordKinds.page, row.record)
      .toArray();
    if (waiting.length > 0) {
      return { version: Math.min(...waiting.map((change) => integer(change.version))), apart: waiting.some((change) => change.apart === 1) };
    }
    return { version: row.version + 1, apart: false };
  }

  /**
   * Where what a page becomes goes: in a changeset made earlier and not yet answered that carries a put of its record, at that put's
   * version, so what that put held is neither kept nor posted again; otherwise as `#next` says.
   */
  #place(row: PageRow): NotePlace {
    const { sql } = this.#records;
    const next = this.#next(row);
    const put = sql
      .exec(
        "SELECT id, version, batch, length(envelope) AS size FROM outbox WHERE scope = 'core' AND kind = ? AND record = ? AND batch IS NOT NULL AND op = 'put'",
        recordKinds.page,
        row.record,
      )
      .toArray()[0];
    if (put === undefined) {
      return next;
    }
    const batch = string(put.batch);
    // A changeset this store made leaves the room (`Outbox.next`); one made before it did may not, and is then sent as it was.
    const held = integer(sql.exec("SELECT coalesce(sum(length(envelope)), 0) AS bytes FROM outbox WHERE batch = ?", batch).one().bytes);
    if (held - integer(put.size) + PAGE_ROOM > MAX_CHANGESET_BYTES) {
      return next;
    }
    return { version: integer(put.version), apart: next.apart, carried: { id: integer(put.id), batch } };
  }

  /** Sends what a page's record holds now: in the place `#place` found in a changeset already made, whose body is made again, or queued. */
  #put(ctx: RecordContext, envelope: Uint8Array, place: NotePlace): void {
    if (place.carried === undefined) {
      this.#queue("put", ctx, envelope, place.apart);
      return;
    }
    const { sql } = this.#records;
    sql.exec("UPDATE outbox SET envelope = ?, retaken = 1 WHERE id = ?", buffer(envelope), place.carried.id);
    const changes = sql.exec(`SELECT ${OUTBOX_COLUMNS} FROM outbox WHERE batch = ? ORDER BY id`, place.carried.batch).toArray().map(outboxChange);
    sql.exec("UPDATE outbox_batches SET body = ? WHERE id = ?", buffer(changesetBody(place.carried.batch, changes)), place.carried.batch);
  }

  #queue(op: "put" | "delete", ctx: RecordContext, envelope?: Uint8Array, apart = false): void {
    this.#records.sql.exec(
      "INSERT INTO outbox (op, scope, kind, record, version, envelope, apart) VALUES (?, ?, ?, ?, ?, ?, ?)",
      op,
      ctx.scope,
      ctx.kind,
      ctx.id,
      ctx.version,
      buffer(envelope ?? new Uint8Array()),
      apart ? 1 : 0,
    );
  }

  #room(): PageRoom {
    return {
      identities: () => this.#identified(),
      page: (id) => this.#page(id),
      count: () => this.#count(),
      named: this.#reads.named,
      note: this.#reads.note,
      // The person's own words in the main thread: a side thread can be erased, and with it what a page would lean on. All in the clear.
      message: (seq) => this.#records.sql.exec("SELECT 1 FROM transcript WHERE seq = ? AND author = 'person' AND thread IS NULL", seq).toArray().length > 0,
      keeping: this.#reads.keeping,
      newId: () => drawId(),
    };
  }

  #count(): number {
    return integer(this.#records.sql.exec("SELECT count(*) AS kept FROM pages").one().kept);
  }

  #row(id: string): PageRow | undefined {
    const row = this.#records.sql.exec(`SELECT ${PAGE_COLUMNS} FROM pages WHERE id = ?`, id).toArray()[0];
    return row === undefined ? undefined : pageRow(row);
  }

  #page(id: string): Page | undefined {
    const row = this.#row(id);
    return row === undefined ? undefined : this.#read(row)[0];
  }

  /** Every page kept by its id, address and title, from what is held of each while its mark stands, opening only the pages changed since. */
  #identified(): Pick<Page, "id" | "address" | "title">[] {
    if (!this.#records.sealer.unlocked) {
      this.#identities.clear();
    }
    const marks = this.#records.sql.exec("SELECT id, rev, version, hex(substr(sealed, -16)) AS tail FROM pages ORDER BY id").toArray();
    const kept = new Set(marks.map((mark) => string(mark.id)));
    for (const id of this.#identities.keys()) {
      if (!kept.has(id)) {
        this.#identities.delete(id);
      }
    }
    return marks.flatMap((found) => {
      const id = string(found.id);
      const mark = `${integer(found.rev)}.${integer(found.version)}.${string(found.tail)}`;
      const known = this.#identities.get(id);
      let identity = known?.mark === mark ? known.identity : undefined;
      if (known?.mark !== mark) {
        const [page] = this.#read(this.#row(id) as PageRow);
        identity = page === undefined ? undefined : { id: page.id, address: page.address, title: page.title };
        this.#identities.set(id, { mark, identity });
      }
      return identity === undefined ? [] : [identity];
    });
  }

  /** A row's page, opened; undefined, with a log, for one that can't be opened but for want of a key, or doesn't read as a page. */
  #readable(row: PageRow): Page | undefined {
    try {
      return this.#read(row)[0];
    } catch (error) {
      if (wantsKey(error)) {
        throw error;
      }
      this.#records.log("page.unread", {});
      return undefined;
    }
  }

  /**
   * A row's page, opened, its article as it is kept (the names tokens still), and whether it is kept as tokens (`NAME_TOKENS`); none, with a log, for a
   * payload that names another page or that no store would keep.
   */
  #readKept(row: PageRow): { readonly page: Page; readonly tokens: boolean }[] {
    const payload = this.#records.openJson(pageContext(row.record, row.version), row.sealed);
    const page = payload.id === row.id && payload.rev === row.rev ? readPage(payload, row.id, row.rev) : undefined;
    if (page === undefined) {
      this.#records.log("page.unread", {});
      return [];
    }
    const tokens = payload.tk === NAME_TOKENS;
    // held for the next change of this envelope, which would otherwise open it again: the article itself only where it keeps tokens
    this.#kepts.set(row.id, { mark: `${row.rev}.${row.version}.${tailOf(row.sealed)}`, tokens, article: tokens ? page.article : "" });
    return [{ page, tokens }];
  }

  /** A row's page, opened, its article read with the names held now. */
  #read(row: PageRow): Page[] {
    return this.#readKept(row).map(({ page, tokens }) => (tokens ? { ...page, article: expandNames(page.article, this.#ownNames()) } : page));
  }
}

function checkpointContext(record: string, version: number): RecordContext {
  return { use: "record", scope: "conversation", kind: recordKinds.checkpoint, id: record, version };
}

class SealedCheckpoints implements CheckpointStore {
  readonly #records: Records;

  constructor(records: Records) {
    this.#records = records;
  }

  async put(key: string, checkpoint: Uint8Array): Promise<void> {
    const { storage, sql } = this.#records;
    storage.transactionSync(() => {
      const before = sql.exec("SELECT record, version FROM checkpoints WHERE key = ?", key).toArray()[0];
      const record = before === undefined ? encodeBase64url(crypto.getRandomValues(new Uint8Array(16))) : string(before.record);
      const version = before === undefined ? 1 : integer(before.version) + 1;
      const sealed = this.#records.sealer.seal(checkpointContext(record, version), checkpoint);
      sql.exec("INSERT OR REPLACE INTO checkpoints (key, record, version, sealed) VALUES (?, ?, ?, ?)", key, record, version, buffer(sealed));
    });
  }

  async get(key: string): Promise<Uint8Array | undefined> {
    const row = this.#records.sql.exec("SELECT record, version, sealed FROM checkpoints WHERE key = ?", key).toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    return this.#records.sealer.open(checkpointContext(string(row.record), integer(row.version)), blob(row.sealed));
  }

  async delete(key: string): Promise<void> {
    this.#records.sql.exec("DELETE FROM checkpoints WHERE key = ?", key);
  }

  /** The keys that start with `prefix` (ids alone, never what is sealed under them). */
  keys(prefix: string): string[] {
    return this.#records.sql
      .exec("SELECT key FROM checkpoints WHERE substr(key, 1, ?) = ?", prefix.length, prefix)
      .toArray()
      .map((row) => string(row.key));
  }
}

export function profileContext(record: string, version: number): RecordContext {
  return { use: "record", scope: "core", kind: recordKinds.profile, id: record, version };
}

// One record, versioned as it changes: what your Sylo is called, and what it calls the person when they said, which the backend keeps with the person's notes in `core`.
class SealedProfile implements ProfileStore {
  readonly #records: Records;
  readonly #renamed: () => void;
  /** The name the person gave, once read: in memory only, while keys are held (`forget`), as the notes are. */
  #personName: { readonly name: string | undefined; readonly sylo?: string | undefined } | undefined;

  /** `renamed` is told when the person's name changes, so what was read of the notes by the old one is read again. */
  constructor(records: Records, renamed: () => void) {
    this.#records = records;
    this.#renamed = renamed;
  }

  /**
   * The name the person gave, read in the caller's step; undefined while they have given none or no profile is kept. A profile that doesn't
   * open reads as no name until it is written or the keys change: the notes are then read as a fact said to the person is, and nothing that
   * reads them fails.
   */
  personNameNow(): string | undefined {
    if (this.#personName === undefined) {
      const row = this.#records.sql.exec("SELECT record, version, sealed FROM profile WHERE id = 1").toArray()[0];
      let payload: { readonly personName?: unknown; readonly name?: unknown } | undefined;
      try {
        payload = row === undefined ? undefined : this.#records.openJson(profileContext(string(row.record), integer(row.version)), row.sealed);
      } catch (error) {
        if (error instanceof SealedStoreLocked) {
          throw error;
        }
        // held as no name until the profile is written or the keys change, so the marks the notes are held with and this one agree, and a
        // profile that will not open is not opened again for every note
        this.#personName = { name: undefined };
        return undefined;
      }
      this.#personName = {
        name: typeof payload?.personName === "string" ? payload.personName : undefined,
        sylo: typeof payload?.name === "string" ? payload.name : undefined,
      };
    }
    return this.#personName.name;
  }

  /** The person's name and their Sylo's, as `personNameNow` reads them: what a generated page is read with. */
  namesNow(): OwnNames {
    const person = this.personNameNow();
    return { person, sylo: this.#personName?.sylo };
  }

  forget(): void {
    this.#personName = undefined;
  }

  async get(): Promise<SyloProfile | undefined> {
    const row = this.#records.sql.exec("SELECT record, version, sealed FROM profile WHERE id = 1").toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    const payload = this.#records.openJson(profileContext(string(row.record), integer(row.version)), row.sealed);
    // Sealed before the person could say what they'd like to be called, a profile holds none.
    const personName = typeof payload.personName === "string" ? payload.personName : undefined;
    // Sealed before custom words, a profile holds none; a list that isn't the schema's is none, never a throw at the person's profile.
    const words = customWordsSchema.safeParse(payload.words);
    // Sealed before the person could write a personality, a profile holds none and its Sylo keeps the default.
    const personality = typeof payload.personality === "string" && payload.personality !== "" ? payload.personality : undefined;
    // Sealed before the person's details, a profile holds none; a detail that isn't one is left out alone, never a throw at the profile.
    // Sealed before the people a person books for, a profile holds none; a detail for a person the list lacks is left out with them.
    const people = readPeopleList(payload.people);
    const details = readDetailList(payload.details, people);
    // Sealed before the person could take things away, a profile holds no marks of it.
    const gone = readGoneList(payload.gone);
    return {
      name: String(payload.name),
      character: String(payload.character),
      ...(personName === undefined ? {} : { personName }),
      ...(words.success ? { words: words.data } : {}),
      ...(personality === undefined ? {} : { personality }),
      ...(details.length > 0 ? { details } : {}),
      ...(people.length > 0 ? { people } : {}),
      ...(gone.length > 0 ? { gone } : {}),
      at: Number(payload.at),
    };
  }

  async set(profile: SyloProfile): Promise<void> {
    const { storage, sql } = this.#records;
    storage.transactionSync(() => {
      const before = sql.exec("SELECT record, version FROM profile WHERE id = 1").toArray()[0];
      const record = before === undefined ? this.#records.recordId("profile") : string(before.record);
      const ctx = profileContext(record, before === undefined ? 1 : integer(before.version) + 1);
      const sealed = this.#records.sealJson(ctx, profilePayload(profile));
      sql.exec("INSERT OR REPLACE INTO profile (id, record, version, sealed) VALUES (1, ?, ?, ?)", record, ctx.version, buffer(sealed));
      this.#records.send(ctx, sealed);
    });
    // the notes were held by the name read before (none, for a profile that would not open): a different one reads them again
    if (this.#personName !== undefined && (this.#personName.name !== profile.personName || this.#personName.sylo !== profile.name)) {
      this.#renamed();
    }
    this.#personName = { name: profile.personName, sylo: profile.name };
  }
}

export function keepingContext(record: string, version: number): RecordContext {
  return { use: "record", scope: "core", kind: recordKinds.keeping, id: record, version };
}

/**
 * The person's setting for what their Sylo keeps: one record of `core`, which the backend keeps a copy of. `version` is its record's version
 * at the backend once the outbox has drained, which `sealed` is sealed under; `rev` is the setting's own version, which callers see, and is
 * sealed with it so a history read back knows it. One change of it waits unsent at most: a newer one takes its place and its version.
 */
class SealedKeeping implements KeepingStore {
  readonly #records: Records;

  constructor(records: Records) {
    this.#records = records;
  }

  async get(): Promise<KeepingRead> {
    return this.#read(this.#row());
  }

  /** What is kept of the setting, read in the caller's step. */
  read(): KeepingRead {
    return this.#read(this.#row());
  }

  async set(setting: KeepingSetting, expectedVersion: number, at: number): Promise<KeepingSet> {
    const checked = checkedKeeping(setting);
    const { storage, sql, sealer } = this.#records;
    // What is kept is opened to be compared, and the new one sealed: both need a key, asked for before anything is read.
    if (!sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    return storage.transactionSync((): KeepingSet => {
      const row = this.#row();
      const settled = settledKeeping(this.#read(row), checked, expectedVersion);
      if (settled !== undefined) {
        return settled;
      }
      const keeping: Keeping = { ...checked, at, version: expectedVersion + 1 };
      const record = row === undefined ? this.#records.recordId("keeping") : string(row.record);
      const place = this.#next(record, row === undefined ? undefined : integer(row.version));
      const ctx = keepingContext(record, place.version);
      const sealed = this.#records.sealJson(ctx, keepingPayload(keeping));
      sql.exec(
        "INSERT OR REPLACE INTO keeping (id, record, version, rev, sealed) VALUES (1, ?, ?, ?, ?)",
        record,
        ctx.version,
        keeping.version,
        buffer(sealed),
      );
      this.#queue(ctx, sealed, place.apart);
      return { outcome: "done", keeping, changed: true };
    });
  }

  readBack(keeping: RestoredKeeping): boolean {
    return (
      this.#records.sql
        .exec(
          "INSERT INTO keeping (id, record, version, rev, sealed) VALUES (1, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING RETURNING id",
          keeping.record,
          keeping.version,
          keeping.rev,
          buffer(keeping.envelope),
        )
        .toArray().length > 0
    );
  }

  /**
   * Makes the backend hold the setting as this store does, when it holds `held` as the record's newest version instead of what a change
   * sent expected (backend API spec, rule 40), or refused the change. Every change of the record leaves the outbox, and the setting as it
   * is now is sealed again, under the version after `held` and the epoch that is current, and queued; `apart` sends it in a changeset of
   * its own. Says whether something was queued: nothing is when this store keeps no setting under that record. Runs in the caller's
   * transaction; throws without a key for `core`, changing nothing, so the change it stands for is never let go.
   *
   * What is kept may not open though a key is held: damaged where it lies, or read back that way. Then there is nothing to seal again,
   * and throwing would leave the changeset as it was at every try, with every other record's change behind it: a removed note's delete
   * among them. So the newest change of the record stays in the outbox as it is, set apart, where it is tried alone and after everything
   * else, once a try. It is still never dropped: it is the person's change as they made it, and the backend may yet take it. The store
   * reads such a setting as unavailable, and the set that mends it takes that change's place.
   */
  resettle(record: string, held: number, how: { readonly apart: boolean }): boolean {
    const { sql, sealer } = this.#records;
    const changes = "scope = 'core' AND kind = ? AND record = ?";
    const row = this.#row();
    if (row === undefined || row.record !== record) {
      sql.exec(`DELETE FROM outbox WHERE ${changes}`, recordKinds.keeping, record);
      return false;
    }
    let kept: Uint8Array;
    try {
      // What is sealed is taken as it is, opened or not as a setting: the backend is to hold what this store holds.
      kept = sealer.open(keepingContext(record, integer(row.version)), blob(row.sealed));
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        throw error;
      }
      sql.exec(
        `DELETE FROM outbox WHERE ${changes} AND id < (SELECT max(id) FROM outbox WHERE ${changes})`,
        recordKinds.keeping,
        record,
        recordKinds.keeping,
        record,
      );
      sql.exec(`UPDATE outbox SET batch = NULL, retaken = 0, apart = 1 WHERE ${changes}`, recordKinds.keeping, record);
      this.#records.log("keeping.unread", {});
      return true;
    }
    const ctx = keepingContext(record, held + 1);
    const sealed = sealer.seal(ctx, kept);
    sql.exec(`DELETE FROM outbox WHERE ${changes}`, recordKinds.keeping, record);
    sql.exec("UPDATE keeping SET sealed = ?, version = ? WHERE id = 1", buffer(sealed), ctx.version);
    this.#queue(ctx, sealed, how.apart);
    return true;
  }

  #row(): Row | undefined {
    return this.#records.sql.exec("SELECT record, version, rev, sealed FROM keeping WHERE id = 1").toArray()[0];
  }

  /**
   * What a row holds. Without a key nothing is read, and the caller is told so. A row that doesn't open with the keys held, or opens as
   * anything but a setting of this version at its own version, is unavailable: never the setting before it, and never the default.
   */
  #read(row: Row | undefined): KeepingRead {
    if (row === undefined) {
      return { state: "default" };
    }
    const rev = integer(row.rev);
    try {
      const payload = this.#records.openJson(keepingContext(string(row.record), integer(row.version)), row.sealed);
      const keeping = payload.rev === rev ? readKeeping(payload, rev) : undefined;
      if (keeping !== undefined) {
        return { state: "set", keeping };
      }
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        throw error;
      }
    }
    this.#records.log("keeping.unread", {});
    return { state: "unavailable", version: rev };
  }

  /**
   * The version the record's next change takes, and whether it is sent apart. A change of it still waiting unsent goes, and the new one
   * takes its version and stays apart if that one was: the backend never saw it. Otherwise it follows the version the row is at.
   */
  #next(record: string, version: number | undefined): { readonly version: number; readonly apart: boolean } {
    const waiting = this.#records.sql
      .exec("DELETE FROM outbox WHERE scope = 'core' AND kind = ? AND record = ? AND batch IS NULL RETURNING version, apart", recordKinds.keeping, record)
      .toArray();
    if (waiting.length > 0) {
      return { version: Math.min(...waiting.map((change) => integer(change.version))), apart: waiting.some((change) => change.apart === 1) };
    }
    return { version: version === undefined ? 1 : version + 1, apart: false };
  }

  #queue(ctx: RecordContext, envelope: Uint8Array, apart: boolean): void {
    this.#records.sql.exec(
      "INSERT INTO outbox (op, scope, kind, record, version, envelope, apart) VALUES ('put', ?, ?, ?, ?, ?, ?)",
      ctx.scope,
      ctx.kind,
      ctx.id,
      ctx.version,
      buffer(envelope),
      apart ? 1 : 0,
    );
  }
}

/** What the setting's record holds: the setting, when it was set, and `rev`, its own version. It names no store: its record id does. */
function keepingPayload(keeping: Keeping): Record<string, unknown> {
  return { v: 1, remember: keeping.remember, say: keeping.say, leaveOut: keeping.leaveOut, at: keeping.at, rev: keeping.version };
}

/** What the autonomy table's `asks` holds for the level acted at: 1 for `conservative`, 0 for `proactive`. */
function asksOf(acts: AutonomyActs): 0 | 1 {
  return acts === "conservative" ? 1 : 0;
}

export function autonomyContext(record: string, version: number): RecordContext {
  return { use: "record", scope: "core", kind: recordKinds.autonomy, id: record, version };
}

/**
 * The person's autonomy level (client protocol, rules 222 to 233): one record of `core`, kept as the setting for what your Sylo keeps is
 * (`SealedKeeping`), with the same versions, the same one change waiting unsent at most, and the same way back after a refusal. What
 * can't be read is unavailable, which the gate acts on as conservative, never as the default.
 *
 * Beside the envelope, in the clear, `asks`: whether the server acts at `conservative` (1) or `proactive` (0), never the level, written
 * with each change and each read with a key, and none for a record read back until one reads it. A routine's occurrence is checked
 * before its keys are released, while no session's keys are held: without it a level the person set to `proactive` or `transcendence`
 * would be read as unknown, acted on as conservative, and every occurrence would wait on a card nobody was there to answer.
 */
class SealedAutonomy implements AutonomyStore {
  readonly #records: Records;

  constructor(records: Records) {
    this.#records = records;
  }

  async get(): Promise<AutonomyRead> {
    return this.#read(this.#row());
  }

  async set(level: AutonomyLevel, expectedVersion: number, at: number): Promise<AutonomySet> {
    if (!isAutonomyLevel(level)) {
      throw new AutonomyRefused();
    }
    const { storage, sql, sealer } = this.#records;
    // What is kept is opened to be compared, and the new one sealed: both need a key, asked for before anything is read.
    if (!sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    return storage.transactionSync((): AutonomySet => {
      const row = this.#row();
      const settled = settledAutonomy(this.#read(row), level, expectedVersion);
      if (settled !== undefined) {
        return settled;
      }
      const autonomy: Autonomy = { level, at, version: expectedVersion + 1 };
      const record = row === undefined ? this.#records.recordId("autonomy") : string(row.record);
      const place = this.#next(record, row === undefined ? undefined : integer(row.version));
      const ctx = autonomyContext(record, place.version);
      const sealed = this.#records.sealJson(ctx, { v: 1, level, at, rev: autonomy.version });
      sql.exec(
        "INSERT OR REPLACE INTO autonomy (id, record, version, rev, sealed, asks) VALUES (1, ?, ?, ?, ?, ?)",
        record,
        ctx.version,
        autonomy.version,
        buffer(sealed),
        asksOf(autonomyActs({ state: "set", autonomy })),
      );
      this.#queue(ctx, sealed, place.apart);
      return { outcome: "done", autonomy, changed: true };
    });
  }

  readBack(autonomy: RestoredSetting): boolean {
    return (
      this.#records.sql
        .exec(
          "INSERT INTO autonomy (id, record, version, rev, sealed) VALUES (1, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING RETURNING id",
          autonomy.record,
          autonomy.version,
          autonomy.rev,
          buffer(autonomy.envelope),
        )
        .toArray().length > 0
    );
  }

  /**
   * Makes the backend hold the level as this store does after a refusal, as `SealedKeeping.resettle` does for the setting: sealed again
   * under the version after `held` and queued, or, when what is kept doesn't open though a key is held, the newest change left in the
   * outbox as it is, set apart. Never dropped. Runs in the caller's transaction; throws without a key, changing nothing.
   */
  resettle(record: string, held: number, how: { readonly apart: boolean }): boolean {
    const { sql, sealer } = this.#records;
    const changes = "scope = 'core' AND kind = ? AND record = ?";
    const row = this.#row();
    if (row === undefined || row.record !== record) {
      sql.exec(`DELETE FROM outbox WHERE ${changes}`, recordKinds.autonomy, record);
      return false;
    }
    let kept: Uint8Array;
    try {
      kept = sealer.open(autonomyContext(record, integer(row.version)), blob(row.sealed));
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        throw error;
      }
      sql.exec(
        `DELETE FROM outbox WHERE ${changes} AND id < (SELECT max(id) FROM outbox WHERE ${changes})`,
        recordKinds.autonomy,
        record,
        recordKinds.autonomy,
        record,
      );
      sql.exec(`UPDATE outbox SET batch = NULL, retaken = 0, apart = 1 WHERE ${changes}`, recordKinds.autonomy, record);
      this.#records.log("autonomy.unread", {});
      return true;
    }
    const ctx = autonomyContext(record, held + 1);
    const sealed = sealer.seal(ctx, kept);
    sql.exec(`DELETE FROM outbox WHERE ${changes}`, recordKinds.autonomy, record);
    sql.exec("UPDATE autonomy SET sealed = ?, version = ? WHERE id = 1", buffer(sealed), ctx.version);
    this.#queue(ctx, sealed, how.apart);
    return true;
  }

  actsWithoutKeys(): AutonomyActs {
    const row = this.#row();
    if (row === undefined) {
      return "proactive";
    }
    // Only a 0 written with a key for this very row says proactive: none, a record read back and not read since, is conservative.
    return row.asks === 0 ? "proactive" : "conservative";
  }

  #row(): Row | undefined {
    return this.#records.sql.exec("SELECT record, version, rev, sealed, asks FROM autonomy WHERE id = 1").toArray()[0];
  }

  /**
   * What a row holds: without a key nothing is read; one that doesn't open, or opens as no level of this version at its own version, is
   * unavailable. What it is read as is written beside it in the clear as `asks`, for `actsWithoutKeys`.
   */
  #read(row: Row | undefined): AutonomyRead {
    if (row === undefined) {
      return { state: "default" };
    }
    const read = this.#opened(row);
    const asks = asksOf(autonomyActs(read));
    if (row.asks !== asks) {
      this.#records.sql.exec("UPDATE autonomy SET asks = ? WHERE id = 1 AND record = ? AND rev = ?", asks, string(row.record), integer(row.rev));
    }
    return read;
  }

  #opened(row: Row): AutonomyRead {
    const rev = integer(row.rev);
    try {
      const payload = this.#records.openJson(autonomyContext(string(row.record), integer(row.version)), row.sealed);
      const autonomy = payload.rev === rev ? readAutonomy(payload, rev) : undefined;
      if (autonomy !== undefined) {
        return { state: "set", autonomy };
      }
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        throw error;
      }
    }
    this.#records.log("autonomy.unread", {});
    return { state: "unavailable", version: rev };
  }

  /** The version the record's next change takes, and whether it is sent apart, as `SealedKeeping` decides it. */
  #next(record: string, version: number | undefined): { readonly version: number; readonly apart: boolean } {
    const waiting = this.#records.sql
      .exec("DELETE FROM outbox WHERE scope = 'core' AND kind = ? AND record = ? AND batch IS NULL RETURNING version, apart", recordKinds.autonomy, record)
      .toArray();
    if (waiting.length > 0) {
      return { version: Math.min(...waiting.map((change) => integer(change.version))), apart: waiting.some((change) => change.apart === 1) };
    }
    return { version: version === undefined ? 1 : version + 1, apart: false };
  }

  #queue(ctx: RecordContext, envelope: Uint8Array, apart: boolean): void {
    this.#records.sql.exec(
      "INSERT INTO outbox (op, scope, kind, record, version, envelope, apart) VALUES ('put', ?, ?, ?, ?, ?, ?)",
      ctx.scope,
      ctx.kind,
      ctx.id,
      ctx.version,
      buffer(envelope),
      apart ? 1 : 0,
    );
  }
}

export function briefContext(record: string, version: number): RecordContext {
  return { use: "record", scope: "core", kind: recordKinds.brief, id: record, version };
}

/**
 * The most a brief's envelope takes, which its put is counted at in a changeset (`Outbox.next`), so what it becomes always fits in its
 * put's place: 32 lines whose every byte JSON writes in two, 64 tombstones, every number as long as one may be, seal to about 21 KB.
 */
export const BRIEF_ROOM = 32_768;

/**
 * The person's brief: one record of `core`, which the backend keeps a copy of, held as the setting is. `version` is its record's version at
 * the backend once the outbox has drained, which `sealed` is sealed under; `rev` is the brief's own version, which callers see, and is
 * sealed with it so a history read back knows it. One change of it waits unsent at most: a newer one takes its place and its version; and
 * a changeset already made and not yet answered that carries its put gets the brief as it is now in that put's place, under the same
 * version, its body made again under the same key, as a note's does. So the words of a line removed or replaced leave this storage at
 * once and are never posted after.
 */
class SealedBrief implements BriefStore {
  readonly #records: Records;

  constructor(records: Records) {
    this.#records = records;
  }

  async get(): Promise<BriefRead> {
    return this.#read(this.#row());
  }

  async add(section: BriefSection, text: string, by: BriefAuthor, at: number): Promise<BriefChange> {
    const [place, words, writer, when] = [checkedSection(section), checkedBriefText(text), checkedAuthor(by), checkedTime(at)];
    return this.#change((read) => briefAdd(read, place, words, writer, when));
  }

  async edit(id: number, expectedVersion: number, text: string, by: BriefAuthor, at: number): Promise<BriefChange> {
    const [words, writer, when] = [checkedBriefText(text), checkedAuthor(by), checkedTime(at)];
    return this.#change((read) => briefEdit(read, id, expectedVersion, words, writer, when));
  }

  async remove(id: number, expectedVersion: number, by: BriefAuthor, at: number): Promise<BriefChange> {
    const [writer, when] = [checkedAuthor(by), checkedTime(at)];
    return this.#change((read) => briefRemove(read, id, expectedVersion, writer, when));
  }

  async mend(expectedVersion: number, at: number): Promise<BriefChange> {
    const when = checkedTime(at);
    return this.#change((read) => briefMend(read, expectedVersion, when));
  }

  readBack(brief: RestoredKeeping): boolean {
    return (
      this.#records.sql
        .exec(
          "INSERT INTO brief (id, record, version, rev, sealed) VALUES (1, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING RETURNING id",
          brief.record,
          brief.version,
          brief.rev,
          buffer(brief.envelope),
        )
        .toArray().length > 0
    );
  }

  /**
   * Makes the backend hold the brief as this store does, after a refusal: as the setting's `resettle` does, every change of the record
   * leaves the outbox and the brief as it is now is sealed again under the version after `held`, set apart when `apart`; one that can't
   * be opened stays as it was, apart, tried alone and after everything else. Throws without a key, changing nothing.
   */
  resettle(record: string, held: number, how: { readonly apart: boolean }): boolean {
    const { sql, sealer } = this.#records;
    const changes = "scope = 'core' AND kind = ? AND record = ?";
    const row = this.#row();
    if (row === undefined || row.record !== record) {
      sql.exec(`DELETE FROM outbox WHERE ${changes}`, recordKinds.brief, record);
      return false;
    }
    let kept: Uint8Array;
    try {
      // What is sealed is taken as it is, read as a brief or not: the backend is to hold what this store holds.
      kept = sealer.open(briefContext(record, integer(row.version)), blob(row.sealed));
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        throw error;
      }
      sql.exec(
        `DELETE FROM outbox WHERE ${changes} AND id < (SELECT max(id) FROM outbox WHERE ${changes})`,
        recordKinds.brief,
        record,
        recordKinds.brief,
        record,
      );
      sql.exec(`UPDATE outbox SET batch = NULL, retaken = 0, apart = 1 WHERE ${changes}`, recordKinds.brief, record);
      this.#records.log("brief.unread", {});
      return true;
    }
    const ctx = briefContext(record, held + 1);
    const sealed = sealer.seal(ctx, kept);
    sql.exec(`DELETE FROM outbox WHERE ${changes}`, recordKinds.brief, record);
    sql.exec("UPDATE brief SET sealed = ?, version = ? WHERE id = 1", buffer(sealed), ctx.version);
    this.#queue(ctx, sealed, how.apart);
    return true;
  }

  /** What is kept is opened, changed and sealed again in one transaction: of two changes from one version, the second sees the first. */
  #change(apply: (read: BriefRead) => BriefChange): BriefChange {
    const { storage, sql, sealer } = this.#records;
    // What is kept is opened to be changed, and the new brief sealed: both need a key, asked for before anything is read.
    if (!sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    return storage.transactionSync((): BriefChange => {
      const row = this.#row();
      const read = this.#read(row);
      const change = apply(read);
      const brief = briefToWrite(read, change);
      if (brief === undefined) {
        return change;
      }
      const record = row === undefined ? this.#records.recordId("brief") : string(row.record);
      const place = this.#place(record, row === undefined ? undefined : integer(row.version));
      const ctx = briefContext(record, place.version);
      const sealed = this.#records.sealJson(ctx, briefPayload(brief));
      sql.exec("INSERT OR REPLACE INTO brief (id, record, version, rev, sealed) VALUES (1, ?, ?, ?, ?)", record, ctx.version, brief.version, buffer(sealed));
      this.#put(ctx, sealed, place);
      return change;
    });
  }

  #row(): Row | undefined {
    return this.#records.sql.exec("SELECT record, version, rev, sealed FROM brief WHERE id = 1").toArray()[0];
  }

  /**
   * What a row holds. Without a key nothing is read, and the caller is told so. A row that doesn't open with the keys held, or opens as
   * anything but a brief of this version at its own version, is unavailable: never the brief before it, and never an empty one.
   */
  #read(row: Row | undefined): BriefRead {
    if (row === undefined) {
      return { state: "default" };
    }
    const rev = integer(row.rev);
    try {
      const brief = readBrief(this.#records.openJson(briefContext(string(row.record), integer(row.version)), row.sealed), rev);
      if (brief !== undefined) {
        return { state: "set", brief };
      }
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        throw error;
      }
    }
    this.#records.log("brief.unread", {});
    return { state: "unavailable", version: rev };
  }

  /**
   * The version the record's next change takes, and whether it is sent apart. A change of it still waiting unsent goes, and the new one
   * takes its version and stays apart if that one was: the backend never saw it. Otherwise it follows the version the row is at.
   */
  #next(record: string, version: number | undefined): { readonly version: number; readonly apart: boolean } {
    const waiting = this.#records.sql
      .exec("DELETE FROM outbox WHERE scope = 'core' AND kind = ? AND record = ? AND batch IS NULL RETURNING version, apart", recordKinds.brief, record)
      .toArray();
    if (waiting.length > 0) {
      return { version: Math.min(...waiting.map((change) => integer(change.version))), apart: waiting.some((change) => change.apart === 1) };
    }
    return { version: version === undefined ? 1 : version + 1, apart: false };
  }

  /**
   * Where what the brief becomes goes: in a changeset made earlier and not yet answered that carries a put of its record, at that put's
   * version, so what that put held (a line since removed, words since replaced) is neither kept nor posted again; otherwise as `#next`
   * says. Either way no other change of it waits unsent after.
   */
  #place(record: string, version: number | undefined): NotePlace {
    const { sql } = this.#records;
    const next = this.#next(record, version);
    const put = sql
      .exec(
        "SELECT id, version, batch, length(envelope) AS size FROM outbox WHERE scope = 'core' AND kind = ? AND record = ? AND batch IS NOT NULL AND op = 'put'",
        recordKinds.brief,
        record,
      )
      .toArray()[0];
    if (put === undefined) {
      return next;
    }
    const batch = string(put.batch);
    // A changeset this store made leaves the room (`Outbox.next`); one made before it did may not, and is then sent as it was.
    const held = integer(sql.exec("SELECT coalesce(sum(length(envelope)), 0) AS bytes FROM outbox WHERE batch = ?", batch).one().bytes);
    if (held - integer(put.size) + BRIEF_ROOM > MAX_CHANGESET_BYTES) {
      return next;
    }
    return { version: integer(put.version), apart: next.apart, carried: { id: integer(put.id), batch } };
  }

  /** Sends what the record holds now: in the place `#place` found in a changeset already made, whose body is made again, or queued. */
  #put(ctx: RecordContext, envelope: Uint8Array, place: NotePlace): void {
    if (place.carried === undefined) {
      this.#queue(ctx, envelope, place.apart);
      return;
    }
    const { sql } = this.#records;
    sql.exec("UPDATE outbox SET envelope = ?, retaken = 1 WHERE id = ?", buffer(envelope), place.carried.id);
    const changes = sql.exec(`SELECT ${OUTBOX_COLUMNS} FROM outbox WHERE batch = ? ORDER BY id`, place.carried.batch).toArray().map(outboxChange);
    sql.exec("UPDATE outbox_batches SET body = ? WHERE id = ?", buffer(changesetBody(place.carried.batch, changes)), place.carried.batch);
  }

  #queue(ctx: RecordContext, envelope: Uint8Array, apart: boolean): void {
    this.#records.sql.exec(
      "INSERT INTO outbox (op, scope, kind, record, version, envelope, apart) VALUES ('put', ?, ?, ?, ?, ?, ?)",
      ctx.scope,
      ctx.kind,
      ctx.id,
      ctx.version,
      buffer(envelope),
      apart ? 1 : 0,
    );
  }
}

export function stickersContext(record: string, version: number): RecordContext {
  return { use: "record", scope: "core", kind: recordKinds.stickers, id: record, version };
}

/**
 * The person's sticker book: one record of `core`, which the backend keeps a copy of, held as the setting is. `version` is its record's
 * version at the backend once the outbox has drained, which `sealed` is sealed under; `rev` is the book's own version, sealed with it so a
 * read checks it. Its plaintext is padded to whole 4 KiB steps (`paddedPayload`), so neither this storage nor the backend learns from its
 * size how many stickers it holds. One change of it waits unsent at most: a newer one takes its place and its version. The book holds no
 * words a person may take back, so a changeset already made keeps the put it carries as it was, and the next change follows it.
 */
class SealedStickers implements StickerStore {
  readonly #records: Records;

  constructor(records: Records) {
    this.#records = records;
  }

  async get(): Promise<StickerRead> {
    return this.#read(this.#row());
  }

  async update(apply: (book: StickerBook) => StickerBook | undefined): Promise<StickerUpdate> {
    const { storage, sealer } = this.#records;
    // What is kept is opened to be changed, and the new book sealed: both need a key, asked for before anything is read.
    if (!sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    return storage.transactionSync((): StickerUpdate => {
      const row = this.#row();
      const read = this.#read(row);
      if (read.state === "unavailable") {
        return { outcome: "unavailable", version: read.version };
      }
      const before = read.state === "set" ? read.book : emptyBook();
      const after = apply(before);
      if (after === undefined) {
        return { outcome: "done", book: before, changed: false };
      }
      const refusal = grown(before, after);
      if (refusal !== undefined) {
        throw new StickersRefused(refusal);
      }
      return { outcome: "done", book: this.#put(row, before, after), changed: true };
    });
  }

  /**
   * Puts back the books a history read from the backend holds, each with the record and version it holds it at, in the caller's step. A
   * book this storage made meanwhile stays, and takes from them what it doesn't hold (`withBooks`): nothing it holds is rewritten. Without
   * one, a single book goes back as it is, under its record and version, so nothing is sent; several become one (`unitedBook`), kept under
   * the record of the one that holds the most and sent as its next version. A book that can't be read goes back as it is only when none
   * can: the store then reads it as unavailable and never writes over it. Says whether the book changed.
   */
  readBack(listed: readonly RestoredStickers[]): boolean {
    const row = this.#row();
    const readable = listed.flatMap((each) => (each.book === undefined ? [] : [{ ...each, book: each.book }]));
    if (row !== undefined) {
      const read = this.#read(row);
      const merged =
        read.state === "set"
          ? withBooks(
              read.book,
              readable.map((each) => each.book),
            )
          : undefined;
      if (read.state !== "set" || merged === undefined) {
        return false;
      }
      this.#put(row, read.book, merged);
      return true;
    }
    // The one holding the most, then the one changed most often: the book the others are added to.
    const [base, ...others] = [...readable].sort((one, other) => other.book.earned.size - one.book.earned.size || other.rev - one.rev);
    const kept = base ?? listed.findLast((each) => each.book === undefined);
    if (kept === undefined) {
      return false;
    }
    this.#records.sql.exec(
      "INSERT INTO stickers (id, record, version, rev, sealed) VALUES (1, ?, ?, ?, ?)",
      kept.record,
      kept.version,
      kept.rev,
      buffer(kept.envelope),
    );
    if (base !== undefined && others.length > 0) {
      const united = unitedBook(
        base.book,
        others.map((each) => each.book),
      );
      if (JSON.stringify(stickersPayload(united)) !== JSON.stringify(stickersPayload(base.book))) {
        // Written over the base's own record: every sticker it holds is in the book that takes its place, if earlier.
        this.#put(this.#row(), base.book, united, { checked: false });
      }
    }
    return true;
  }

  /** Read from the columns in the clear: who wrote each message, and the import batch a note came in. No envelope is opened. */
  async counts(): Promise<KeptCounts> {
    const { sql } = this.#records;
    const spoke = sql.exec("SELECT 1 FROM transcript WHERE author = 'person' LIMIT 1").toArray().length > 0;
    const imported = integer(sql.exec("SELECT count(*) AS kept FROM notes WHERE gone IS NULL AND batch IS NOT NULL").one().kept);
    return { spoke, imported };
  }

  /**
   * Makes the backend hold the book as this store does, after a refusal: as the setting's `resettle` does, every change of the record
   * leaves the outbox and the book as it is now is sealed again, as it is, under the version after `held`, set apart when `apart`; one
   * that can't be opened stays as it was, apart, tried alone and after everything else. Throws without a key, changing nothing.
   */
  resettle(record: string, held: number, how: { readonly apart: boolean }): boolean {
    const { sql, sealer } = this.#records;
    const changes = "scope = 'core' AND kind = ? AND record = ?";
    const row = this.#row();
    if (row === undefined || row.record !== record) {
      sql.exec(`DELETE FROM outbox WHERE ${changes}`, recordKinds.stickers, record);
      return false;
    }
    let kept: Uint8Array;
    try {
      // What is sealed is taken as it is, padding and all, read as a book or not: the backend is to hold what this store holds.
      kept = sealer.open(stickersContext(record, integer(row.version)), blob(row.sealed));
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        throw error;
      }
      sql.exec(
        `DELETE FROM outbox WHERE ${changes} AND id < (SELECT max(id) FROM outbox WHERE ${changes})`,
        recordKinds.stickers,
        record,
        recordKinds.stickers,
        record,
      );
      sql.exec(`UPDATE outbox SET batch = NULL, retaken = 0, apart = 1 WHERE ${changes}`, recordKinds.stickers, record);
      this.#records.log("stickers.unread", {});
      return true;
    }
    const ctx = stickersContext(record, held + 1);
    const sealed = sealer.seal(ctx, kept);
    sql.exec(`DELETE FROM outbox WHERE ${changes}`, recordKinds.stickers, record);
    sql.exec("UPDATE stickers SET sealed = ?, version = ? WHERE id = 1", buffer(sealed), ctx.version);
    this.#queue(ctx, sealed, how.apart);
    return true;
  }

  #row(): Row | undefined {
    return this.#records.sql.exec("SELECT record, version, rev, sealed FROM stickers WHERE id = 1").toArray()[0];
  }

  /**
   * Writes `after` as the book's next version after `before`, sealed and padded, and queues it for the backend, in the caller's step.
   * Held to `grown` first, unless `checked` is false: only for a book read back being united with others, whose dates may move earlier.
   */
  #put(row: Row | undefined, before: StickerBook, after: StickerBook, how: { readonly checked: boolean } = { checked: true }): StickerBook {
    const refusal = how.checked ? grown(before, after) : undefined;
    if (refusal !== undefined) {
      throw new StickersRefused(refusal);
    }
    const book: StickerBook = { ...after, version: before.version + 1 };
    const record = row === undefined ? this.#records.recordId("stickers") : string(row.record);
    const place = this.#next(record, row === undefined ? undefined : integer(row.version));
    const ctx = stickersContext(record, place.version);
    const sealed = this.#records.sealer.seal(ctx, paddedPayload(book));
    this.#records.sql.exec(
      "INSERT OR REPLACE INTO stickers (id, record, version, rev, sealed) VALUES (1, ?, ?, ?, ?)",
      record,
      ctx.version,
      book.version,
      buffer(sealed),
    );
    this.#queue(ctx, sealed, place.apart);
    return book;
  }

  /**
   * What a row holds. Without a key nothing is read, and the caller is told so. A row that doesn't open with the keys held, or opens as
   * anything but a book of this version at its own version, is unavailable: never an empty book, so nothing earned is written over.
   */
  #read(row: Row | undefined): StickerRead {
    if (row === undefined) {
      return { state: "default" };
    }
    const rev = integer(row.rev);
    try {
      const book = readBook(this.#records.openJson(stickersContext(string(row.record), integer(row.version)), row.sealed), rev);
      if (book !== undefined) {
        return { state: "set", book };
      }
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        throw error;
      }
    }
    this.#records.log("stickers.unread", {});
    return { state: "unavailable", version: rev };
  }

  /**
   * The version the record's next change takes, and whether it is sent apart. A change of it still waiting unsent goes, and the new one
   * takes its version and stays apart if that one was: the backend never saw it. Otherwise it follows the version the row is at.
   */
  #next(record: string, version: number | undefined): { readonly version: number; readonly apart: boolean } {
    const waiting = this.#records.sql
      .exec("DELETE FROM outbox WHERE scope = 'core' AND kind = ? AND record = ? AND batch IS NULL RETURNING version, apart", recordKinds.stickers, record)
      .toArray();
    if (waiting.length > 0) {
      return { version: Math.min(...waiting.map((change) => integer(change.version))), apart: waiting.some((change) => change.apart === 1) };
    }
    return { version: version === undefined ? 1 : version + 1, apart: false };
  }

  #queue(ctx: RecordContext, envelope: Uint8Array, apart: boolean): void {
    this.#records.sql.exec(
      "INSERT INTO outbox (op, scope, kind, record, version, envelope, apart) VALUES ('put', ?, ?, ?, ?, ?, ?)",
      ctx.scope,
      ctx.kind,
      ctx.id,
      ctx.version,
      buffer(envelope),
      apart ? 1 : 0,
    );
  }
}

export function todosContext(record: string, version: number): RecordContext {
  return { use: "record", scope: "core", kind: recordKinds.todos, id: record, version };
}

/**
 * The person's to-do list: one record of `core`, which the backend keeps a copy of, held as the sticker book is. `version` is its record's
 * version at the backend once the outbox has drained, which `sealed` is sealed under; `rev` is the list's own version, sealed with it so a
 * read checks it. Its plaintext is padded to whole 4 KiB steps (`paddedList`), so neither this storage nor the backend learns from its
 * size how many items it holds. One change of it waits unsent at most: a newer one takes its place and its version. The list is the
 * person's own work, so a changeset already made keeps the put it carries as it was, and the next change follows it.
 */
class SealedTodos implements TodoStore {
  readonly #records: Records;

  constructor(records: Records) {
    this.#records = records;
  }

  async get(): Promise<TodoRead> {
    return this.#read(this.#row());
  }

  update(apply: (list: TodoList) => TodoList | undefined): TodoUpdate {
    const { storage, sealer } = this.#records;
    // What is kept is opened to be changed, and the new list sealed: both need a key, asked for before anything is read.
    if (!sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    return storage.transactionSync((): TodoUpdate => {
      const row = this.#row();
      const read = this.#read(row);
      if (read.state === "unavailable") {
        return { outcome: "unavailable", version: read.version };
      }
      const before = read.state === "set" ? read.list : emptyList();
      const after = apply(before);
      if (after === undefined) {
        return { outcome: "done", list: before, changed: false };
      }
      const refusal = grownList(before, after);
      if (refusal !== undefined) {
        throw new TodosRefused(refusal);
      }
      return { outcome: "done", list: this.#put(row, before, after), changed: true };
    });
  }

  /**
   * Puts back the lists a history read from the backend holds, each with the record and version it holds it at, in the caller's step. A
   * list this storage made meanwhile stays, and takes from them what it doesn't hold (`withLists`): nothing it holds is rewritten. Without
   * one, a single list goes back as it is, under its record and version, so nothing is sent; several become one, kept under the record of
   * the one that holds the most and sent as its next version. A list that can't be read goes back as it is only when none can: the store
   * then reads it as unavailable and never writes over it. Says whether the list changed.
   */
  readBack(listed: readonly RestoredTodos[]): boolean {
    const row = this.#row();
    const readable = listed.flatMap((each) => (each.list === undefined ? [] : [{ ...each, list: each.list }]));
    if (row !== undefined) {
      return this.#readBackInto(
        row,
        readable.map((each) => each.list),
      );
    }
    // The one holding the most, then the one changed most often: the list the others are added to.
    const [base, ...others] = [...readable].sort((one, other) => other.list.items.length - one.list.items.length || other.rev - one.rev);
    const kept = base ?? listed.findLast((each) => each.list === undefined);
    if (kept === undefined) {
      return false;
    }
    this.#records.sql.exec(
      "INSERT INTO todos (id, record, version, rev, sealed) VALUES (1, ?, ?, ?, ?)",
      kept.record,
      kept.version,
      kept.rev,
      buffer(kept.envelope),
    );
    if (base !== undefined && others.length > 0) {
      const united = withLists(
        base.list,
        others.map((each) => each.list),
      );
      if (united !== undefined) {
        this.#putOrDrop(this.#row(), base.list, united);
      }
    }
    return true;
  }

  /**
   * Makes the backend hold the list as this store does, after a refusal: as the sticker book's `resettle` does, every change of the record
   * leaves the outbox and the list as it is now is sealed again, as it is, under the version after `held`, set apart when `apart`; one that
   * can't be opened stays as it was, apart, tried alone and after everything else. Throws without a key, changing nothing.
   */
  resettle(record: string, held: number, how: { readonly apart: boolean }): boolean {
    const { sql, sealer } = this.#records;
    const changes = "scope = 'core' AND kind = ? AND record = ?";
    const row = this.#row();
    if (row === undefined || row.record !== record) {
      sql.exec(`DELETE FROM outbox WHERE ${changes}`, recordKinds.todos, record);
      return false;
    }
    let kept: Uint8Array;
    try {
      // What is sealed is taken as it is, padding and all, read as a list or not: the backend is to hold what this store holds.
      kept = sealer.open(todosContext(record, integer(row.version)), blob(row.sealed));
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        throw error;
      }
      sql.exec(
        `DELETE FROM outbox WHERE ${changes} AND id < (SELECT max(id) FROM outbox WHERE ${changes})`,
        recordKinds.todos,
        record,
        recordKinds.todos,
        record,
      );
      sql.exec(`UPDATE outbox SET batch = NULL, retaken = 0, apart = 1 WHERE ${changes}`, recordKinds.todos, record);
      this.#records.log("todos.unread", {});
      return true;
    }
    const ctx = todosContext(record, held + 1);
    const sealed = sealer.seal(ctx, kept);
    sql.exec(`DELETE FROM outbox WHERE ${changes}`, recordKinds.todos, record);
    sql.exec("UPDATE todos SET sealed = ?, version = ? WHERE id = 1", buffer(sealed), ctx.version);
    this.#queue(ctx, sealed, how.apart);
    return true;
  }

  /** The lists a history holds added to the one this storage kept: whether the list changed. */
  #readBackInto(row: Row, others: readonly TodoList[]): boolean {
    const read = this.#read(row);
    const merged = read.state === "set" ? withLists(read.list, others) : undefined;
    return read.state === "set" && merged !== undefined && this.#putOrDrop(row, read.list, merged);
  }

  /** `#put` for lists brought in by a history read: one that would not grow the list stays out (false), and the reading back goes on. */
  #putOrDrop(row: Row | undefined, before: TodoList, after: TodoList): boolean {
    try {
      this.#put(row, before, after);
      return true;
    } catch (error) {
      if (!(error instanceof TodosRefused)) {
        throw error;
      }
      this.#records.log("todos.dropped", {});
      return false;
    }
  }

  #row(): Row | undefined {
    return this.#records.sql.exec("SELECT record, version, rev, sealed FROM todos WHERE id = 1").toArray()[0];
  }

  /** Writes `after` as the list's next version after `before`, sealed and padded, and queues it for the backend, in the caller's step. Held to `grown` first. */
  #put(row: Row | undefined, before: TodoList, after: TodoList): TodoList {
    const refusal = grownList(before, after);
    if (refusal !== undefined) {
      throw new TodosRefused(refusal);
    }
    const list: TodoList = { ...after, version: before.version + 1 };
    const record = row === undefined ? this.#records.recordId("todos") : string(row.record);
    const place = this.#next(record, row === undefined ? undefined : integer(row.version));
    const ctx = todosContext(record, place.version);
    const sealed = this.#records.sealer.seal(ctx, paddedList(list));
    this.#records.sql.exec(
      "INSERT OR REPLACE INTO todos (id, record, version, rev, sealed) VALUES (1, ?, ?, ?, ?)",
      record,
      ctx.version,
      list.version,
      buffer(sealed),
    );
    this.#queue(ctx, sealed, place.apart);
    return list;
  }

  /**
   * What a row holds. Without a key nothing is read, and the caller is told so. A row that doesn't open with the keys held, or opens as
   * anything but a list of this version at its own version, is unavailable: never an empty list, so nothing the person made is written over.
   */
  #read(row: Row | undefined): TodoRead {
    if (row === undefined) {
      return { state: "default" };
    }
    const rev = integer(row.rev);
    try {
      const list = readList(this.#records.openJson(todosContext(string(row.record), integer(row.version)), row.sealed), rev);
      if (list !== undefined) {
        return { state: "set", list };
      }
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        throw error;
      }
    }
    this.#records.log("todos.unread", {});
    return { state: "unavailable", version: rev };
  }

  /**
   * The version the record's next change takes, and whether it is sent apart. A change of it still waiting unsent goes, and the new one
   * takes its version and stays apart if that one was: the backend never saw it. Otherwise it follows the version the row is at.
   */
  #next(record: string, version: number | undefined): { readonly version: number; readonly apart: boolean } {
    const waiting = this.#records.sql
      .exec("DELETE FROM outbox WHERE scope = 'core' AND kind = ? AND record = ? AND batch IS NULL RETURNING version, apart", recordKinds.todos, record)
      .toArray();
    if (waiting.length > 0) {
      return { version: Math.min(...waiting.map((change) => integer(change.version))), apart: waiting.some((change) => change.apart === 1) };
    }
    return { version: version === undefined ? 1 : version + 1, apart: false };
  }

  #queue(ctx: RecordContext, envelope: Uint8Array, apart: boolean): void {
    this.#records.sql.exec(
      "INSERT INTO outbox (op, scope, kind, record, version, envelope, apart) VALUES ('put', ?, ?, ?, ?, ?, ?)",
      ctx.scope,
      ctx.kind,
      ctx.id,
      ctx.version,
      buffer(envelope),
      apart ? 1 : 0,
    );
  }
}

/**
 * What became of a changeset the backend refused: how many of its changes left the outbox, how many of those never dropped (a note's, the
 * setting's, an erasure's) were queued again, and whether one sent apart had to be.
 */
export interface Refused {
  readonly dropped: number;
  readonly kept: number;
  /** A change already sent in a changeset of its own was refused again: sending on now would only repeat it. */
  readonly again: boolean;
  /** How many changes were parked, out of the send queue, for want of room (`Outbox.parked`); none was dropped. Absent for any other refusal. */
  readonly parked?: number;
}

/**
 * How a kind of record whose changes are never dropped is made right at the backend after a refusal: the notes' `resettle`, the pages',
 * the setting's, the brief's, and an erasure's two (`ErasedRecords`). A page's change that never arrived would leave the backend words a
 * forgotten note took out of it, as a note's would. A note's removal or correction that never arrived would leave the backend the words
 * the person took back, and so would an erased message's delete; a setting that never arrived would, after a storage is lost and read
 * back, turn remembering on again or take a topic out of what is left out; a brief that never arrived would bring back a line the
 * person removed, words and all, or lose one they wrote; a sticker book that never arrived would leave the backend a book without the
 * stickers earned since, which are never taken back; and an erasure's record that never arrived would let the erased thread come back
 * the same way.
 */
/**
 * The refusals for good that are about no change of a changeset that only deletes: `quota_exceeded`, which a delete never meets for the
 * records' quota and meets only when the caller's Unlock Log entries for the day are spent (backend API spec, rule 39, step 6, and rule
 * 80), and `not_in_intent`, which is about the scope and the caller's intent (step 3). Either lasts until the day turns or another
 * session comes, and is the same for every such changeset.
 */
const WHOLE: readonly string[] = Object.freeze(["quota_exceeded", "not_in_intent"]);

interface Resettler {
  /** `together` is for an erased message's delete alone: set apart, it may share its changeset with other such deletes (`Outbox.next`). */
  resettle(record: string, held: number, how: { readonly apart: boolean; readonly ended: boolean; readonly together?: boolean }, kind?: string): boolean;
}

function feedPostContext(record: string, version: number): RecordContext {
  return { use: "record", scope: "core", kind: recordKinds.feedPost, id: record, version };
}

function feedStateContext(record: string, version: number): RecordContext {
  return { use: "record", scope: "core", kind: recordKinds.feedState, id: record, version };
}

function feedMediaContext(record: string, version: number): RecordContext {
  return { use: "record", scope: "core", kind: recordKinds.feedMedia, id: record, version };
}

// What is sealed of a picture: one line of JSON naming it (so a row moved onto another's is found out), a newline, then the WebP's bytes as they
// are. The bytes are not wrapped in text: a picture is up to 160 KiB and base64 would add a third.
function mediaPayload(media: FeedMedia): Uint8Array {
  const head = encoder.encode(`${JSON.stringify({ v: media.v, id: media.id, post: media.post, type: media.type, at: media.at })}\n`);
  const payload = new Uint8Array(head.length + media.bytes.length);
  payload.set(head);
  payload.set(media.bytes, head.length);
  return payload;
}

function mediaOf(payload: Uint8Array): FeedMedia | undefined {
  const end = payload.indexOf(0x0a);
  if (end < 0) {
    return undefined;
  }
  const head: unknown = JSON.parse(new TextDecoder().decode(payload.subarray(0, end)));
  if (typeof head !== "object" || head === null) {
    return undefined;
  }
  const { v, id, post, type, at } = head as Record<string, unknown>;
  return v === 1 && typeof id === "string" && typeof post === "string" && type === "image/webp" && typeof at === "string"
    ? checkedMedia({ v, id, post, type, at, bytes: payload.slice(end + 1) })
    : undefined;
}

/**
 * The person's feed: a record of `core` for each post (`<store>-f<id>`, under the post's own id) and one for the feed's state, each
 * versioned as it changes and kept only in this object's storage, as reactions are: never in the outbox, so the backend holds none. A feed
 * lost with the storage is written again by the next edition, and the person's brief with it falls back to the starting one. In the clear
 * beside each post: its id, when it was written, whether it was deleted (and when, as a time), and its version; the post is sealed.
 */
class SealedFeed implements FeedStore {
  readonly #records: Records;

  constructor(records: Records) {
    this.#records = records;
  }

  async state(): Promise<FeedState | undefined> {
    return this.#state(this.#stateRow());
  }

  async updateState(apply: (state: FeedState) => FeedState | undefined, now: string): Promise<FeedState> {
    const { storage, sealer } = this.#records;
    // The state is opened to be changed and the new one sealed: both need a key, asked for before anything is read.
    if (!sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    return storage.transactionSync((): FeedState => {
      const row = this.#stateRow();
      const before = this.#state(row) ?? newFeedState(now);
      const after = apply(before);
      if (after === undefined) {
        return before;
      }
      const kept = checkedState(after);
      const record = row === undefined ? this.#records.recordId("feed") : string(row.record);
      const ctx = feedStateContext(record, row === undefined ? 1 : integer(row.version) + 1);
      this.#records.sql.exec(
        "INSERT OR REPLACE INTO feed_state (id, record, version, sealed) VALUES (1, ?, ?, ?)",
        record,
        ctx.version,
        buffer(this.#records.sealJson(ctx, kept)),
      );
      return kept;
    });
  }

  async put(post: FeedPost): Promise<void> {
    const kept = checkedPost(post);
    if (!this.#records.sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    this.#records.storage.transactionSync(() => this.#keep(kept));
  }

  async get(id: string): Promise<FeedPost | undefined> {
    const row = this.#records.sql.exec(`SELECT ${POST_COLUMNS} FROM feed_posts WHERE id = ?`, id).toArray()[0];
    return row === undefined ? undefined : this.#post(row);
  }

  async update(id: string, apply: (post: FeedPost) => FeedPost | undefined): Promise<FeedPost | undefined> {
    if (!this.#records.sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    return this.#records.storage.transactionSync(() => {
      const row = this.#records.sql.exec(`SELECT ${POST_COLUMNS} FROM feed_posts WHERE id = ?`, id).toArray()[0];
      const before = row === undefined ? undefined : this.#post(row);
      if (before === undefined) {
        return undefined;
      }
      const after = apply(before);
      if (after === undefined) {
        return before;
      }
      if (after.id !== before.id) {
        throw new FeedRefused("invalid_post");
      }
      const kept = checkedPost(after);
      this.#keep(kept);
      return kept;
    });
  }

  async list(page: FeedPage): Promise<readonly FeedPost[]> {
    const { before } = page;
    // Each post's own position when it is kept, so a cursor stays good after a move; the cursor's `at` only for a post that is gone.
    const key = page.order === "time" ? "at" : "COALESCE(place, at)";
    const held = before === undefined ? undefined : this.#records.sql.exec(`SELECT ${key} AS slot FROM feed_posts WHERE id = ?`, before.id).toArray()[0];
    const from = held === undefined ? before?.at : integer(held.slot);
    const rows = this.#records.sql
      .exec(
        `SELECT ${POST_COLUMNS} FROM feed_posts WHERE (gone IS NULL OR ?) AND (? IS NULL OR ${key} < ? OR (${key} = ? AND id < ?))
          ORDER BY ${key} DESC, id DESC LIMIT ?`,
        page.withDeleted === true ? 1 : 0,
        from ?? null,
        from ?? null,
        from ?? null,
        before?.id ?? null,
        page.limit,
      )
      .toArray();
    return rows.flatMap((row) => this.#post(row) ?? []);
  }

  async move(id: string, how: FeedMove): Promise<{ outcome: "missing" | "unchanged" } | { outcome: "moved"; posts: string[] }> {
    const { sql, storage } = this.#records;
    return storage.transactionSync(() => {
      const slots = sql
        .exec("SELECT id, COALESCE(place, at) AS place, gone FROM feed_posts")
        .toArray()
        .map((row) => ({ id: string(row.id), place: integer(row.place), gone: row.gone !== null }));
      const planned = plannedMove(slots, id, how);
      if (planned === undefined) {
        return { outcome: "missing" } as const;
      }
      for (const change of planned) {
        sql.exec("UPDATE feed_posts SET place = ? WHERE id = ?", change.place, change.id);
      }
      return planned.length === 0 ? ({ outcome: "unchanged" } as const) : { outcome: "moved", posts: planned.map((change) => change.id) };
    });
  }

  async count(): Promise<number> {
    return integer(this.#records.sql.exec("SELECT count(*) AS kept FROM feed_posts WHERE gone IS NULL").one().kept);
  }

  async prune(now: number): Promise<number> {
    const { sql, storage } = this.#records;
    return storage.transactionSync(() => {
      const places = sql
        .exec("SELECT id, at, gone FROM feed_posts")
        .toArray()
        .map((row) => ({ id: string(row.id), at: integer(row.at), gone: row.gone === null ? undefined : integer(row.gone) }));
      const released = releasedIds(places, now);
      for (const id of released) {
        sql.exec("DELETE FROM feed_posts WHERE id = ?", id);
      }
      // A picture goes with its post (trimmed, expired or deleted), when it has no post to belong to, and after its own days.
      const media = sql
        .exec("SELECT id, post, at FROM feed_media")
        .toArray()
        .map((row) => ({ id: string(row.id), post: string(row.post), at: integer(row.at) }));
      for (const id of releasedMedia(media, places, new Set(released), now)) {
        sql.exec("DELETE FROM feed_media WHERE id = ?", id);
      }
      return released.length;
    });
  }

  async putMedia(media: FeedMedia): Promise<void> {
    const kept = checkedMedia(media);
    if (!this.#records.sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    const { sql } = this.#records;
    this.#records.storage.transactionSync(() => {
      const row = sql.exec("SELECT record, version FROM feed_media WHERE id = ?", kept.id).toArray()[0];
      const record = row === undefined ? this.#records.recordId(`g${kept.id}`) : string(row.record);
      const ctx = feedMediaContext(record, row === undefined ? 1 : integer(row.version) + 1);
      sql.exec(
        "INSERT OR REPLACE INTO feed_media (id, post, at, record, version, sealed) VALUES (?, ?, ?, ?, ?, ?)",
        kept.id,
        kept.post,
        Date.parse(kept.at),
        record,
        ctx.version,
        buffer(this.#records.sealer.seal(ctx, mediaPayload(kept))),
      );
    });
  }

  async getMedia(id: string): Promise<FeedMedia | undefined> {
    const row = this.#records.sql.exec("SELECT id, post, record, version, sealed FROM feed_media WHERE id = ?", id).toArray()[0];
    return row === undefined ? undefined : this.#media(row);
  }

  async mediaPost(id: string): Promise<string | undefined> {
    const row = this.#records.sql.exec("SELECT post FROM feed_media WHERE id = ?", id).toArray()[0];
    return row === undefined ? undefined : string(row.post);
  }

  async listMedia(post: string): Promise<readonly FeedMedia[]> {
    return this.#records.sql
      .exec("SELECT id, post, record, version, sealed FROM feed_media WHERE post = ? ORDER BY at, id", post)
      .toArray()
      .flatMap((row) => this.#media(row) ?? []);
  }

  async removeMedia(post: string): Promise<number> {
    return this.#records.sql.exec("DELETE FROM feed_media WHERE post = ? RETURNING id", post).toArray().length;
  }

  async countMedia(since: number): Promise<number> {
    return integer(this.#records.sql.exec("SELECT count(*) AS kept FROM feed_media WHERE at >= ?", since).one().kept);
  }

  /** The picture a row holds, or none for one that doesn't read as the picture its id and post name (another's payload sealed under its record, or damage). */
  #media(row: Row): FeedMedia | undefined {
    try {
      const media = mediaOf(this.#records.sealer.open(feedMediaContext(string(row.record), integer(row.version)), blob(row.sealed)));
      if (media !== undefined && media.id === string(row.id) && media.post === string(row.post)) {
        return media;
      }
    } catch (error) {
      if (wantsKey(error)) {
        throw error;
      }
    }
    this.#records.log("feed.unread", { what: "media" });
    return undefined;
  }

  /** Seals a post under its record's next version and keeps it, in the caller's transaction. */
  #keep(post: FeedPost): void {
    const { sql } = this.#records;
    const row = sql.exec("SELECT record, version, COALESCE(place, at) AS place FROM feed_posts WHERE id = ?", post.id).toArray()[0];
    const record = row === undefined ? this.#records.recordId(`f${post.id}`) : string(row.record);
    const ctx = feedPostContext(record, row === undefined ? 1 : integer(row.version) + 1);
    const gone = goneTime(post);
    // A new post goes where it was written, and where no other post is; one kept again keeps its place. The place is a clear column and not part of the sealed record.
    const place =
      post.place ??
      (row === undefined
        ? freePlace(postTime(post), (taken) => sql.exec("SELECT 1 FROM feed_posts WHERE COALESCE(place, at) = ?", taken).toArray().length > 0)
        : integer(row.place));
    const { place: _place, ...sealed } = post;
    sql.exec(
      "INSERT OR REPLACE INTO feed_posts (id, at, gone, place, record, version, sealed) VALUES (?, ?, ?, ?, ?, ?, ?)",
      post.id,
      postTime(post),
      gone ?? null,
      place,
      record,
      ctx.version,
      buffer(this.#records.sealJson(ctx, sealed)),
    );
  }

  #stateRow(): Row | undefined {
    return this.#records.sql.exec("SELECT record, version, sealed FROM feed_state WHERE id = 1").toArray()[0];
  }

  /** The state a row holds, or none for a row that doesn't read as one: the next edition writes it again. A missing key is not that. */
  #state(row: Row | undefined): FeedState | undefined {
    if (row === undefined) {
      return undefined;
    }
    try {
      const read = feedStateSchema.safeParse(this.#records.openJson(feedStateContext(string(row.record), integer(row.version)), row.sealed));
      if (read.success) {
        return read.data;
      }
    } catch (error) {
      if (wantsKey(error)) {
        throw error;
      }
    }
    this.#records.log("feed.unread", { what: "state" });
    return undefined;
  }

  /** The post a row holds, or none for one that doesn't read as the post its id names (another's payload sealed under its record, or damage). */
  #post(row: Row): FeedPost | undefined {
    try {
      const read = feedPostSchema.safeParse(this.#records.openJson(feedPostContext(string(row.record), integer(row.version)), row.sealed));
      // The place is the clear column's, whatever the sealed record says.
      if (read.success && read.data.id === string(row.id)) {
        return { ...read.data, place: integer(row.place ?? row.at) };
      }
    } catch (error) {
      if (wantsKey(error)) {
        throw error;
      }
    }
    this.#records.log("feed.unread", { what: "post" });
    return undefined;
  }
}

function ideaContext(record: string, version: number): RecordContext {
  return { use: "record", scope: "core", kind: recordKinds.idea, id: record, version };
}

function knowHowContext(record: string, version: number): RecordContext {
  return { use: "record", scope: "core", kind: recordKinds.knowHow, id: record, version };
}

/**
 * What your Sylo learned about working with the person: one record of `core` with the lines, sealed and versioned as it changes, kept only in this
 * object's storage as the feed and the ideas are: never in the outbox, so the backend holds none. Lost with the storage, it is learned again from the
 * conversation. Nothing is in the clear beside it but its version.
 */
class SealedKnowHow implements KnowHowStore {
  readonly #records: Records;

  constructor(records: Records) {
    this.#records = records;
  }

  async get(): Promise<KnowHowRecord | undefined> {
    return this.#read(this.#row());
  }

  async update(apply: (record: KnowHowRecord) => KnowHowRecord | undefined): Promise<KnowHowRecord> {
    const { storage, sealer } = this.#records;
    // The record is opened to be changed and the new one sealed: both need a key, asked for before anything is read.
    if (!sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    return storage.transactionSync((): KnowHowRecord => {
      const row = this.#row();
      const before = this.#read(row) ?? newKnowHow();
      const after = apply(before);
      if (after === undefined) {
        return before;
      }
      const kept = checkedKnowHow(after);
      const record = row === undefined ? this.#records.recordId("kh") : string(row.record);
      const ctx = knowHowContext(record, row === undefined ? 1 : integer(row.version) + 1);
      this.#records.sql.exec(
        "INSERT OR REPLACE INTO know_how (id, record, version, sealed) VALUES (1, ?, ?, ?)",
        record,
        ctx.version,
        buffer(this.#records.sealJson(ctx, kept)),
      );
      return kept;
    });
  }

  #row(): Row | undefined {
    return this.#records.sql.exec("SELECT record, version, sealed FROM know_how WHERE id = 1").toArray()[0];
  }

  /** The record a row holds, or none for a row that doesn't read as one: the next reflection writes it again. A missing key is not that. */
  #read(row: Row | undefined): KnowHowRecord | undefined {
    if (row === undefined) {
      return undefined;
    }
    try {
      const read = knowHowRecordSchema.safeParse(this.#records.openJson(knowHowContext(string(row.record), integer(row.version)), row.sealed));
      if (read.success) {
        return read.data;
      }
    } catch (error) {
      if (wantsKey(error)) {
        throw error;
      }
    }
    this.#records.log("know_how.unread", {});
    return undefined;
  }
}

function appsRecordContext(record: string, version: number): RecordContext {
  return { use: "record", scope: "core", kind: recordKinds.appsRecord, id: record, version };
}

/**
 * The person's apps, saved skills and soul in use: one record of `core`, sealed and versioned as it changes, kept only in this object's storage as the
 * feed and the ideas are: never in the outbox, so the backend holds none. Nothing is in the clear beside its version.
 */
class SealedAppsRecord implements AppsRecordStore {
  readonly #records: Records;

  constructor(records: Records) {
    this.#records = records;
  }

  async get(): Promise<KeptApps | undefined> {
    return this.#read(this.#row());
  }

  async set(kept: KeptApps): Promise<void> {
    const { storage, sealer } = this.#records;
    // The record is sealed: it needs a key, asked for before anything is written.
    if (!sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    const checked = checkedApps(kept);
    storage.transactionSync(() => {
      const row = this.#row();
      const record = row === undefined ? this.#records.recordId("ap") : string(row.record);
      const ctx = appsRecordContext(record, row === undefined ? 1 : integer(row.version) + 1);
      this.#records.sql.exec(
        "INSERT OR REPLACE INTO apps_record (id, record, version, sealed) VALUES (1, ?, ?, ?)",
        record,
        ctx.version,
        buffer(this.#records.sealJson(ctx, checked)),
      );
    });
  }

  #row(): Row | undefined {
    return this.#records.sql.exec("SELECT record, version, sealed FROM apps_record WHERE id = 1").toArray()[0];
  }

  /** The record a row holds, or none for a row that doesn't read as one: the next change writes it again. A missing key is not that. */
  #read(row: Row | undefined): KeptApps | undefined {
    if (row === undefined) {
      return undefined;
    }
    try {
      const read = readKeptApps(this.#records.openJson(appsRecordContext(string(row.record), integer(row.version)), row.sealed));
      if (read !== undefined) {
        return read;
      }
    } catch (error) {
      if (wantsKey(error)) {
        throw error;
      }
    }
    this.#records.log("apps.unread", {});
    return undefined;
  }
}

function ideaStateContext(record: string, version: number): RecordContext {
  return { use: "record", scope: "core", kind: recordKinds.ideaState, id: record, version };
}

/**
 * The person's ideas: a record of `core` for each idea (`<store>-i<id>`, under the idea's own id) and one for the round's state, each versioned
 * as it changes and kept only in this object's storage, as the feed is: never in the outbox, so the backend holds none. Ideas lost with the
 * storage are written again by the next round. In the clear beside each idea: its id, when it was made and when it lapses, its state (all
 * content-free), and its version; the idea is sealed.
 */
function voiceClipContext(record: string, version: number): RecordContext {
  return { use: "record", scope: "core", kind: recordKinds.voiceClip, id: record, version };
}

// What is sealed of a clip: one line of JSON naming it (so a row moved onto another's is found out), a newline, then the audio as the recorder
// made it. The bytes are not wrapped in text: a take is up to 1.5 MiB and base64 would add a third, past what one row of the storage holds.
function clipPayload(clip: VoiceClip): Uint8Array {
  const head = encoder.encode(
    `${JSON.stringify({ v: 1, id: clip.id, format: clip.format, ms: clip.ms, at: clip.at, ...(clip.thread === undefined ? {} : { thread: clip.thread }) })}\n`,
  );
  const payload = new Uint8Array(head.length + clip.bytes.length);
  payload.set(head);
  payload.set(clip.bytes, head.length);
  return payload;
}

function clipOf(payload: Uint8Array): VoiceClip | undefined {
  const end = payload.indexOf(0x0a);
  if (end < 0) {
    return undefined;
  }
  const head: unknown = JSON.parse(new TextDecoder().decode(payload.subarray(0, end)));
  if (typeof head !== "object" || head === null) {
    return undefined;
  }
  const { v, id, format, ms, at, thread } = head as Record<string, unknown>;
  const clip = { id, format, ms, at, bytes: payload.slice(end + 1), ...(typeof thread === "string" ? { thread } : {}) } as VoiceClip;
  return v === 1 && typeof id === "string" && typeof at === "number" && isClip(clip) ? clip : undefined;
}

/** The clips of voice messages: sealed in this storage only, never in the outbox, as the feed's pictures are; a clip is a copy for playing a message back. */
class SealedVoice implements VoiceStore {
  readonly #records: Records;

  constructor(records: Records) {
    this.#records = records;
  }

  async put(clip: VoiceClip): Promise<boolean> {
    if (!isClip(clip)) {
      return false;
    }
    if (!this.#records.sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    const { sql } = this.#records;
    return this.#records.storage.transactionSync(() => {
      if (!fitsCaps(this.#usage(), clip.bytes.length)) {
        return false;
      }
      const row = sql.exec("SELECT record, version FROM voice_clips WHERE id = ?", clip.id).toArray()[0];
      const record = row === undefined ? this.#records.recordId(`v${clip.id}`) : string(row.record);
      const ctx = voiceClipContext(record, row === undefined ? 1 : integer(row.version) + 1);
      sql.exec(
        "INSERT OR REPLACE INTO voice_clips (id, at, thread, bytes, record, version, sealed) VALUES (?, ?, ?, ?, ?, ?, ?)",
        clip.id,
        clip.at,
        clip.thread ?? null,
        clip.bytes.length,
        record,
        ctx.version,
        buffer(this.#records.sealer.seal(ctx, clipPayload(clip))),
      );
      return true;
    });
  }

  async get(id: string): Promise<VoiceClip | undefined> {
    const row = this.#records.sql.exec("SELECT id, record, version, sealed FROM voice_clips WHERE id = ?", id).toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    try {
      const clip = clipOf(this.#records.sealer.open(voiceClipContext(string(row.record), integer(row.version)), blob(row.sealed)));
      if (clip !== undefined && clip.id === string(row.id)) {
        return clip;
      }
    } catch (error) {
      if (wantsKey(error)) {
        throw error;
      }
    }
    this.#records.log("voice.unread", {});
    return undefined;
  }

  async remove(id: string): Promise<boolean> {
    return this.#records.sql.exec("DELETE FROM voice_clips WHERE id = ? RETURNING id", id).toArray().length > 0;
  }

  async usage(): Promise<{ readonly count: number; readonly bytes: number }> {
    return this.#usage();
  }

  #usage(): { readonly count: number; readonly bytes: number } {
    const row = this.#records.sql.exec("SELECT count(*) AS count, coalesce(sum(bytes), 0) AS bytes FROM voice_clips").one();
    return { count: integer(row.count), bytes: integer(row.bytes) };
  }
}

const ACTIVITY_SEQ_KEY = "activity.next";

function activityContext(record: string): RecordContext {
  return { use: "record", scope: "core", kind: recordKinds.activityEvent, id: record, version: 1 };
}

// What is sealed of an event: its number and the event, so a row moved onto another number's is found out.
function activityPayload(seq: number, event: AuditEvent): Uint8Array {
  return encoder.encode(JSON.stringify({ v: 1, seq, event }));
}

function activityOf(payload: Uint8Array, seq: number): AuditEvent | undefined {
  const head: unknown = JSON.parse(new TextDecoder().decode(payload));
  if (typeof head !== "object" || head === null) {
    return undefined;
  }
  const { v, seq: held, event } = head as Record<string, unknown>;
  const parsed = auditEventSchema.safeParse(event);
  return v === 1 && held === seq && parsed.success ? parsed.data : undefined;
}

/** The person's own activity log: one sealed record for each event, in this storage only, never in the outbox (client protocol, rules 682 to 686). */
class SealedActivity implements ActivityStore {
  readonly #records: Records;

  constructor(records: Records) {
    this.#records = records;
  }

  async append(event: AuditEvent, now: number): Promise<number> {
    const { storage, sql, sealer } = this.#records;
    if (!sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    return storage.transactionSync(() => {
      const stored: unknown = storage.kv.get(ACTIVITY_SEQ_KEY);
      const seq = typeof stored === "number" && Number.isInteger(stored) && stored > 0 ? stored : 1;
      storage.kv.put(ACTIVITY_SEQ_KEY, seq + 1);
      const record = this.#records.recordId(`a${seq}`);
      sql.exec(
        "INSERT INTO activity (seq, at, record, version, sealed) VALUES (?, ?, ?, 1, ?)",
        seq,
        event.at,
        record,
        buffer(sealer.seal(activityContext(record), activityPayload(seq, event))),
      );
      // What is past its age goes, and what is past the cap: the oldest first.
      sql.exec("DELETE FROM activity WHERE at < ?", now - ACTIVITY_AGE_MS);
      sql.exec("DELETE FROM activity WHERE seq <= (SELECT seq FROM activity ORDER BY seq DESC LIMIT 1 OFFSET ?)", MAX_ACTIVITY_EVENTS);
      return seq;
    });
  }

  async page(before: number | undefined, limit: number, now: number): Promise<{ readonly entries: readonly ActivityEntry[]; readonly more: boolean }> {
    const rows = this.#records.sql
      .exec(
        "SELECT seq, record, sealed FROM activity WHERE seq < ? AND at >= ? ORDER BY seq DESC LIMIT ?",
        before ?? Number.MAX_SAFE_INTEGER,
        now - ACTIVITY_AGE_MS,
        limit + 1,
      )
      .toArray();
    const entries: ActivityEntry[] = [];
    for (const row of rows.slice(0, limit)) {
      const seq = integer(row.seq);
      try {
        const event = activityOf(this.#records.sealer.open(activityContext(string(row.record)), blob(row.sealed)), seq);
        if (event !== undefined) {
          entries.push({ seq, event });
          continue;
        }
      } catch (error) {
        if (wantsKey(error)) {
          throw error;
        }
      }
      this.#records.log("activity.unread", {});
    }
    return { entries, more: rows.length > limit };
  }

  async count(): Promise<number> {
    return integer(this.#records.sql.exec("SELECT count(*) AS n FROM activity").one().n);
  }
}

const WORK_LEDGER_KEYS = {
  ask: "work-ledger.next.ask",
  hold: "work-ledger.next.hold",
  question: "work-ledger.next.question",
  coding: "work-ledger.next.coding",
} as const;

function workRowContext(record: string): RecordContext {
  return { use: "record", scope: "core", kind: recordKinds.workRow, id: record, version: 1 };
}

// What is sealed of a row: the row, with its id, so a row moved onto another id's is found out.
function workRowPayload(row: LedgerRow): Uint8Array {
  return encoder.encode(JSON.stringify({ v: 1, id: row.id, row }));
}

function workRowOf(payload: Uint8Array, id: string): LedgerRow | undefined {
  const head: unknown = JSON.parse(new TextDecoder().decode(payload));
  if (typeof head !== "object" || head === null) {
    return undefined;
  }
  const { v, id: held, row } = head as Record<string, unknown>;
  const parsed = ledgerRowSchema.safeParse(row);
  return v === 1 && held === id && parsed.success && parsed.data.id === id ? parsed.data : undefined;
}

/** The stretches a row's words were written in, as the clear column keeps them: a JSON list, null when it holds none. */
const seenColumn = (row: LedgerRow): string | null => {
  const seen = seenOf(row);
  return seen === undefined ? null : JSON.stringify(seen);
};

/**
 * The ids of the rows whose words some messages may have fed, from the clear columns: the message numbers a row names (`messagesOf`) and the stretches of
 * the chat its words were written in (`seenOf`). Two bindings, both the JSON list of the messages' numbers.
 */
const WORK_LEDGER_NAMING =
  "SELECT id FROM work_ledger WHERE EXISTS (SELECT 1 FROM json_each(work_ledger.froms) AS f, json_each(?) AS g WHERE f.value = g.value) OR EXISTS (SELECT 1 FROM json_each(work_ledger.seen) AS r, json_each(?) AS g WHERE json_extract(r.value, '$.from') <= g.value AND json_extract(r.value, '$.to') >= g.value)";

/** The work ledger (client protocol, rules 1033 to 1035): one sealed record for each row, in this storage only, never in the outbox. */
class SealedWorkLedger implements WorkLedgerStore {
  readonly #records: Records;

  constructor(records: Records) {
    this.#records = records;
  }

  async put(row: LedgerRow, now: number): Promise<void> {
    const { storage, sql, sealer } = this.#records;
    if (!sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    const open = isOpenRow(row) ? 1 : 0;
    storage.transactionSync(() => {
      const held = sql.exec("SELECT open FROM work_ledger WHERE id = ?", row.id).toArray()[0];
      if (open === 1 && (held === undefined || held.open !== 1)) {
        const count = integer(sql.exec("SELECT count(*) AS n FROM work_ledger WHERE open = 1").one().n);
        if (count >= MAX_OPEN_ROWS) {
          throw new LedgerRefused(`The ledger already holds ${MAX_OPEN_ROWS} open rows. Close some with sylo ledger close first.`);
        }
      }
      const record = this.#records.recordId(`w${row.id}`);
      sql.exec(
        "INSERT INTO work_ledger (id, kind, open, thread, froms, seen, at, updated, record, version, sealed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?) ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, open = excluded.open, thread = excluded.thread, froms = excluded.froms, seen = excluded.seen, at = excluded.at, updated = excluded.updated, sealed = excluded.sealed",
        row.id,
        row.kind,
        open,
        row.thread ?? null,
        JSON.stringify(messagesOf(row)),
        seenColumn(row),
        row.at,
        row.updated,
        record,
        buffer(sealer.seal(workRowContext(record), workRowPayload(row))),
      );
      // What is past its age goes, and what is past the cap: the oldest closed first. An open row is never dropped.
      sql.exec("DELETE FROM work_ledger WHERE open = 0 AND updated < ?", now - CLOSED_AGE_MS);
      // The count first, so a write does not sort the closed rows to find none past the cap.
      if (integer(sql.exec("SELECT count(*) AS n FROM work_ledger WHERE open = 0").one().n) > MAX_CLOSED_ROWS) {
        sql.exec(
          "DELETE FROM work_ledger WHERE id IN (SELECT id FROM work_ledger WHERE open = 0 ORDER BY updated DESC, id DESC LIMIT -1 OFFSET ?)",
          MAX_CLOSED_ROWS,
        );
      }
    });
  }

  async get(id: string): Promise<LedgerRow | undefined> {
    const row = this.#records.sql.exec("SELECT id, record, sealed FROM work_ledger WHERE id = ?", id).toArray()[0];
    return row === undefined ? undefined : this.#open(row);
  }

  async open(): Promise<readonly LedgerRow[]> {
    return this.#read(this.#records.sql.exec("SELECT id, record, sealed FROM work_ledger WHERE open = 1 ORDER BY at, id").toArray());
  }

  async closed(limit: number, thread: string | undefined): Promise<readonly LedgerRow[]> {
    // `IS`, not `=`: the main chat's rows have no thread, and a chat's rows are cut here, before they are unsealed.
    return this.#read(
      this.#records.sql
        .exec("SELECT id, record, sealed FROM work_ledger WHERE open = 0 AND thread IS ? ORDER BY updated DESC, id DESC LIMIT ?", thread ?? null, limit)
        .toArray(),
    );
  }

  async nextId(kind: "ask" | "hold" | "question" | "coding"): Promise<string> {
    const { storage } = this.#records;
    const key = WORK_LEDGER_KEYS[kind];
    return storage.transactionSync(() => {
      const stored: unknown = storage.kv.get(key);
      const n = typeof stored === "number" && Number.isInteger(stored) && stored > 0 ? stored : 1;
      storage.kv.put(key, n + 1);
      return `${{ ask: "a", hold: "h", question: "q", coding: "c" }[kind]}${n}`;
    });
  }

  async eraseThread(thread: string, said: SaidFrom): Promise<number> {
    const { sql } = this.#records;
    const gone = sql
      .exec("SELECT seq FROM transcript WHERE thread = ?", thread)
      .toArray()
      .map((each) => integer(each.seq));
    const own = this.#deleted("WHERE thread = ?", thread);
    return own + (await this.eraseMessages(gone, said));
  }

  async eraseMessage(seq: number, said: SaidFrom): Promise<number> {
    return this.eraseMessages([seq], said);
  }

  /**
   * Every row that the messages `seqs` may have fed, found from the clear columns (the numbers a row names, the stretches its words were written in), loses
   * exactly those words (`withoutMessages`): an ask or a hold made from them goes, a line or an outcome written from them is cut out, an ask whose words only
   * may have been paraphrased from them is re-worded from `said`. Needs no key: a row it cannot open to cut, for want of the key or because it is unreadable,
   * goes whole, since an erasure that waits for a key is one that has not happened. What is said is read first, outside the transaction that changes the rows;
   * the desk runs no write meanwhile.
   */
  async eraseMessages(seqs: readonly number[], said: SaidFrom): Promise<number> {
    if (seqs.length === 0) {
      return 0;
    }
    const { storage, sql } = this.#records;
    const listed = JSON.stringify(seqs);
    const gone = new Set(seqs);
    const named = sql
      .exec(WORK_LEDGER_NAMING, listed, listed)
      .toArray()
      .map((each) => string(each.id));
    const words = new Map<string, string>();
    for (const id of named) {
      const opened = this.#readable(id);
      const text = opened?.kind === "ask" && needsWordsFrom(opened, seqs) ? await said(opened.seqs.filter((seq) => !gone.has(seq))) : undefined;
      if (text !== undefined) {
        words.set(id, text);
      }
    }
    return storage.transactionSync(() => {
      for (const id of named) {
        this.#cut(id, seqs, words.get(id));
      }
      return named.length;
    });
  }

  /** The row `id` as it opens, with the key, or undefined. */
  #readable(id: string): LedgerRow | undefined {
    const { sql, sealer } = this.#records;
    const found = sql.exec("SELECT id, record, sealed FROM work_ledger WHERE id = ?", id).toArray()[0];
    if (found === undefined || !sealer.unlocked) {
      return undefined;
    }
    try {
      return workRowOf(sealer.open(workRowContext(string(found.record)), blob(found.sealed)), id);
    } catch {
      return undefined;
    }
  }

  /** The row `id` without the words fed by the messages `seqs`: sealed again under its own record, or deleted when nothing of it is left or it cannot be opened. */
  #cut(id: string, seqs: readonly number[], said: string | undefined): void {
    const { sql, sealer } = this.#records;
    const found = sql.exec("SELECT id, record, sealed FROM work_ledger WHERE id = ?", id).toArray()[0];
    const opened = this.#readable(id);
    const kept = opened === undefined ? null : withoutMessages(opened, seqs, said);
    if (found === undefined || kept === null) {
      sql.exec("DELETE FROM work_ledger WHERE id = ?", id);
      return;
    }
    const record = string(found.record);
    sql.exec(
      "UPDATE work_ledger SET froms = ?, seen = ?, sealed = ? WHERE id = ?",
      JSON.stringify(messagesOf(kept)),
      seenColumn(kept),
      buffer(sealer.seal(workRowContext(record), workRowPayload(kept))),
      id,
    );
  }

  async clear(): Promise<number> {
    return this.#deleted("WHERE 1 = 1");
  }

  async remove(ids: readonly string[]): Promise<number> {
    return ids.length === 0 ? 0 : this.#deleted("WHERE id IN (SELECT value FROM json_each(?))", JSON.stringify(ids));
  }

  // Counted before it goes: a delete's own count includes the writes of the indexes it keeps.
  #deleted(where: string, ...bindings: (string | number)[]): number {
    const { storage, sql } = this.#records;
    return storage.transactionSync(() => {
      const n = integer(sql.exec(`SELECT count(*) AS n FROM work_ledger ${where}`, ...bindings).one().n);
      sql.exec(`DELETE FROM work_ledger ${where}`, ...bindings);
      return n;
    });
  }

  async counts(): Promise<{ readonly open: number; readonly closed: number }> {
    const row = this.#records.sql.exec("SELECT coalesce(sum(open), 0) AS open, count(*) AS total FROM work_ledger").one();
    return { open: integer(row.open), closed: integer(row.total) - integer(row.open) };
  }

  #read(rows: readonly Row[]): LedgerRow[] {
    return rows.flatMap((row): LedgerRow[] => {
      const opened = this.#open(row);
      return opened === undefined ? [] : [opened];
    });
  }

  #open(row: Row): LedgerRow | undefined {
    const id = string(row.id);
    try {
      const opened = workRowOf(this.#records.sealer.open(workRowContext(string(row.record)), blob(row.sealed)), id);
      if (opened !== undefined) {
        return opened;
      }
    } catch (error) {
      if (wantsKey(error)) {
        throw error;
      }
    }
    this.#records.log("work_ledger.unread", {});
    return undefined;
  }
}

const CLIENT_LOG_SEQ_KEY = "client-log.next";

function clientLogContext(record: string): RecordContext {
  return { use: "record", scope: "core", kind: recordKinds.clientLog, id: record, version: 1 };
}

// What is sealed of an entry: its number and the entry, so a row moved onto another number's is found out.
function clientLogPayload(seq: number, entry: KeptClientLog): Uint8Array {
  return encoder.encode(JSON.stringify({ v: 1, seq, entry }));
}

function clientLogOf(payload: Uint8Array, seq: number): ClientLogRecord | undefined {
  const head: unknown = JSON.parse(new TextDecoder().decode(payload));
  if (typeof head !== "object" || head === null) {
    return undefined;
  }
  const { v, seq: held, entry } = head as Record<string, unknown>;
  if (v !== 1 || held !== seq || typeof entry !== "object" || entry === null) {
    return undefined;
  }
  return clientLogRecordOf({ ...entry, seq });
}

/** The person's devices' own diagnostic log: one sealed record for each entry, in this storage only, never in the outbox (rules 809 to 814). */
class SealedClientLog implements ClientLogStore {
  readonly #records: Records;

  constructor(records: Records) {
    this.#records = records;
  }

  async append(entries: readonly KeptClientLog[], now: number): Promise<number> {
    const { storage, sql, sealer } = this.#records;
    if (!sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    if (entries.length === 0) {
      return 0;
    }
    return storage.transactionSync(() => {
      const stored: unknown = storage.kv.get(CLIENT_LOG_SEQ_KEY);
      let seq = typeof stored === "number" && Number.isInteger(stored) && stored > 0 ? stored : 1;
      const firstSeq = seq;
      for (const entry of entries) {
        const record = this.#records.recordId(`l${seq}`);
        sql.exec(
          "INSERT INTO client_logs (seq, at, bytes, record, version, sealed) VALUES (?, ?, ?, ?, 1, ?)",
          seq,
          entry.at,
          clientLogBytes(entry, seq),
          record,
          buffer(sealer.seal(clientLogContext(record), clientLogPayload(seq, entry))),
        );
        seq += 1;
      }
      storage.kv.put(CLIENT_LOG_SEQ_KEY, seq);
      trimClientLog(sql, now, { ageMs: CLIENT_LOG_AGE_MS, entries: MAX_CLIENT_LOG_ENTRIES, bytes: MAX_CLIENT_LOG_BYTES }, { firstSeq, nextSeq: seq });
      return entries.length;
    });
  }

  async page(
    before: number | undefined,
    since: number | undefined,
    limit: number,
    now: number,
  ): Promise<{ readonly entries: readonly ClientLogRecord[]; readonly more: boolean }> {
    const from = Math.max(since ?? 0, now - CLIENT_LOG_AGE_MS);
    const entries: ClientLogRecord[] = [];
    // A row that doesn't open is passed over and the read goes on below it, so a page is full while readable rows remain and a reader paging
    // by the oldest number it was given never stops early.
    let cursor = before ?? Number.MAX_SAFE_INTEGER;
    for (;;) {
      const want = limit - entries.length;
      const rows = this.#records.sql
        .exec("SELECT seq, record, sealed FROM client_logs WHERE seq < ? AND at >= ? ORDER BY seq DESC LIMIT ?", cursor, from, want)
        .toArray();
      for (const row of rows) {
        cursor = integer(row.seq);
        const entry = this.#open(row, cursor);
        if (entry !== undefined) {
          entries.push(entry);
        }
      }
      if (rows.length < want || entries.length >= limit) {
        break;
      }
    }
    const more = this.#records.sql.exec("SELECT 1 FROM client_logs WHERE seq < ? AND at >= ? LIMIT 1", cursor, from).toArray().length > 0;
    return { entries, more };
  }

  #open(row: Row, seq: number): ClientLogRecord | undefined {
    try {
      const entry = clientLogOf(this.#records.sealer.open(clientLogContext(string(row.record)), blob(row.sealed)), seq);
      if (entry !== undefined) {
        return entry;
      }
    } catch (error) {
      if (wantsKey(error)) {
        throw error;
      }
    }
    this.#records.log("client_log.unread", {});
    return undefined;
  }

  async usage(): Promise<{ readonly count: number; readonly bytes: number }> {
    const row = this.#records.sql.exec("SELECT count(*) AS count, coalesce(sum(bytes), 0) AS bytes FROM client_logs").one();
    return { count: integer(row.count), bytes: integer(row.bytes) };
  }
}

const RECEIPT_SEQ_KEY = "receipts.next";

function receiptContext(record: string, version: number): RecordContext {
  return { use: "record", scope: "conversation", kind: recordKinds.receipt, id: record, version };
}

// What is sealed of a receipt: its number and the receipt, so a row moved onto another number's is found out.
function receiptPayload(seq: number, receipt: KeptReceipt): Uint8Array {
  return encoder.encode(JSON.stringify({ v: 1, seq, receipt }));
}

function receiptRead(payload: Uint8Array, seq: number): KeptReceipt | undefined {
  const head: unknown = JSON.parse(new TextDecoder().decode(payload));
  if (typeof head !== "object" || head === null) {
    return undefined;
  }
  const { v, seq: held, receipt } = head as Record<string, unknown>;
  return v === 1 && held === seq ? receiptOf(receipt) : undefined;
}

/**
 * The receipts your Sylo left under its replies: one sealed record for each, a pointer and no word, in this storage only, never in the outbox
 * (client protocol, rules 860 to 866). Only the number and the time are in the clear.
 */
class SealedReceipts implements ReceiptStore {
  readonly #records: Records;

  constructor(records: Records) {
    this.#records = records;
  }

  async keep(receipt: KeptReceipt, now: number, how?: { readonly replacing: true }): Promise<void> {
    const { storage, sql, sealer } = this.#records;
    if (!sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    storage.transactionSync(() => {
      if (how?.replacing === true) {
        for (const row of sql.exec("SELECT seq, record, version, sealed FROM receipts ORDER BY seq DESC LIMIT ?", MOVE_ON_LOOKS).toArray()) {
          const seq = integer(row.seq);
          const held = this.#open(row, seq);
          if (held?.kind === receipt.kind && held.target === receipt.target && held.turn === receipt.turn && held.change === receipt.change) {
            sql.exec("DELETE FROM receipts WHERE seq = ?", seq);
          }
        }
      }
      const stored: unknown = storage.kv.get(RECEIPT_SEQ_KEY);
      const seq = typeof stored === "number" && Number.isInteger(stored) && stored > 0 ? stored : 1;
      storage.kv.put(RECEIPT_SEQ_KEY, seq + 1);
      const record = this.#records.recordId(`c${seq}`);
      sql.exec(
        "INSERT INTO receipts (seq, at, record, version, sealed) VALUES (?, ?, ?, 1, ?)",
        seq,
        receipt.at,
        record,
        buffer(sealer.seal(receiptContext(record, 1), receiptPayload(seq, receipt))),
      );
      sql.exec("DELETE FROM receipts WHERE at < ?", now - RECEIPT_AGE_MS);
      sql.exec("DELETE FROM receipts WHERE seq <= (SELECT seq FROM receipts ORDER BY seq DESC LIMIT 1 OFFSET ?)", MAX_RECEIPTS_KEPT);
    });
  }

  async moveOn(kind: string, target: string, turn: string, change: string, version: number): Promise<boolean> {
    const { storage, sql, sealer } = this.#records;
    if (!sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    return storage.transactionSync(() => {
      // The newest first; a receipt moves on only to a later version of its target.
      for (const row of sql.exec("SELECT seq, record, version, sealed FROM receipts ORDER BY seq DESC LIMIT ?", MOVE_ON_LOOKS).toArray()) {
        const seq = integer(row.seq);
        const held = this.#open(row, seq);
        if (held === undefined || held.kind !== kind || held.target !== target || held.turn !== turn || held.change !== change) {
          continue;
        }
        if (held.version === undefined || version <= held.version) {
          return false;
        }
        const next = integer(row.version) + 1;
        sql.exec(
          "UPDATE receipts SET version = ?, sealed = ? WHERE seq = ?",
          next,
          buffer(sealer.seal(receiptContext(string(row.record), next), receiptPayload(seq, { ...held, version }))),
          seq,
        );
        return true;
      }
      return false;
    });
  }

  async expire(before: number): Promise<void> {
    this.#records.sql.exec("DELETE FROM receipts WHERE at < ?", before);
  }

  async latest(limit: number, since: number): Promise<readonly KeptReceipt[]> {
    const rows = this.#records.sql.exec("SELECT seq, record, version, sealed FROM receipts WHERE at >= ? ORDER BY seq DESC LIMIT ?", since, limit).toArray();
    const kept: KeptReceipt[] = [];
    for (const row of rows) {
      const receipt = this.#open(row, integer(row.seq));
      if (receipt !== undefined) {
        kept.push(receipt);
      }
    }
    return kept.reverse();
  }

  async erasedThread(thread: string): Promise<void> {
    const { storage, sql, sealer } = this.#records;
    if (!sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    storage.transactionSync(() => {
      for (const row of sql.exec("SELECT seq, record, version, sealed FROM receipts").toArray()) {
        const seq = integer(row.seq);
        if (this.#open(row, seq)?.thread === thread) {
          sql.exec("DELETE FROM receipts WHERE seq = ?", seq);
        }
      }
    });
  }

  #open(row: Row, seq: number): KeptReceipt | undefined {
    try {
      const receipt = receiptRead(this.#records.sealer.open(receiptContext(string(row.record), integer(row.version)), blob(row.sealed)), seq);
      if (receipt !== undefined) {
        return receipt;
      }
    } catch (error) {
      if (wantsKey(error)) {
        throw error;
      }
    }
    this.#records.log("receipts.unread", {});
    return undefined;
  }

  async count(): Promise<number> {
    return integer(this.#records.sql.exec("SELECT count(*) AS n FROM receipts").one().n);
  }
}

function pagePictureContext(record: string, version: number): RecordContext {
  return { use: "record", scope: "core", kind: recordKinds.pagePicture, id: record, version };
}

// What is sealed of a page's picture: one line of JSON naming it (so a row moved onto another page's is found out), a newline, then the JPEG.
function picturePayload(picture: PagePicture): Uint8Array {
  const head = encoder.encode(
    `${JSON.stringify({ v: 1, key: picture.key, at: picture.at, ...(picture.credit === undefined ? {} : { credit: picture.credit }) })}\n`,
  );
  const payload = new Uint8Array(head.length + picture.bytes.length);
  payload.set(head);
  payload.set(picture.bytes, head.length);
  return payload;
}

function pictureOf(payload: Uint8Array): PagePicture | undefined {
  const end = payload.indexOf(0x0a);
  if (end < 0) {
    return undefined;
  }
  const head: unknown = JSON.parse(new TextDecoder().decode(payload.subarray(0, end)));
  if (typeof head !== "object" || head === null) {
    return undefined;
  }
  const { v, key, at, credit } = head as Record<string, unknown>;
  const picture = { key, at, ...(credit === undefined ? {} : { credit }), bytes: payload.slice(end + 1) } as PagePicture;
  return v === 1 && typeof key === "string" && typeof at === "number" && isPicture(picture) ? picture : undefined;
}

/** The pictures of the person's pages: sealed in this storage only, never in the outbox, as the feed's pictures are. */
class SealedPictures implements PictureStore {
  readonly #records: Records;

  constructor(records: Records) {
    this.#records = records;
  }

  async put(picture: PagePicture): Promise<PicturePut> {
    const kept = await this.#keep(picture, false);
    return kept.outcome === "present" ? { outcome: "invalid" } : kept;
  }

  async add(picture: PagePicture): Promise<PictureAdd> {
    return this.#keep(picture, true);
  }

  async #keep(picture: PagePicture, onlyIfAbsent: boolean): Promise<PictureAdd> {
    if (!isPicture(picture)) {
      return { outcome: "invalid" };
    }
    if (!this.#records.sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    const { sql } = this.#records;
    return this.#records.storage.transactionSync((): PictureAdd => {
      const row = sql.exec("SELECT record, version, at FROM page_pictures WHERE key = ?", picture.key).toArray()[0];
      if (row !== undefined && onlyIfAbsent) {
        return { outcome: "present" };
      }
      if (row === undefined && !hasRoomForPicture(integer(sql.exec("SELECT count(*) AS count FROM page_pictures").one().count))) {
        return { outcome: "full" };
      }
      // The record's own id, apart from every other kind's (a page's is `p` and its id): the picture of a page is never the page's record.
      const record = row === undefined ? this.#records.recordId(`q${picture.key}`) : string(row.record);
      const ctx = pagePictureContext(record, row === undefined ? 1 : integer(row.version) + 1);
      const kept = { ...picture, at: row === undefined ? picture.at : Math.max(picture.at, integer(row.at) + 1) };
      sql.exec(
        "INSERT OR REPLACE INTO page_pictures (key, at, bytes, record, version, sealed) VALUES (?, ?, ?, ?, ?, ?)",
        kept.key,
        kept.at,
        kept.bytes.length,
        record,
        ctx.version,
        buffer(this.#records.sealer.seal(ctx, picturePayload(kept))),
      );
      return { outcome: "kept", v: kept.at };
    });
  }

  async refs(): Promise<readonly PictureRef[]> {
    return this.#records.sql
      .exec("SELECT key, at FROM page_pictures ORDER BY at, key")
      .toArray()
      .map((row) => ({ key: string(row.key), v: integer(row.at) }));
  }

  async get(key: string): Promise<PagePicture | undefined> {
    const row = this.#records.sql.exec("SELECT key, at, record, version, sealed FROM page_pictures WHERE key = ?", key).toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    try {
      const picture = pictureOf(this.#records.sealer.open(pagePictureContext(string(row.record), integer(row.version)), blob(row.sealed)));
      // A row moved onto another page's, or whose time is not the one it was kept at, is not this page's picture.
      if (picture !== undefined && picture.key === string(row.key) && picture.at === integer(row.at)) {
        return picture;
      }
    } catch (error) {
      if (wantsKey(error)) {
        throw error;
      }
    }
    this.#records.log("picture.unread", {});
    return undefined;
  }

  async remove(key: string): Promise<boolean> {
    return this.#records.sql.exec("DELETE FROM page_pictures WHERE key = ? RETURNING key", key).toArray().length > 0;
  }
}

class SealedIdeas implements IdeaStore {
  readonly #records: Records;

  constructor(records: Records) {
    this.#records = records;
  }

  async state(): Promise<IdeaRoundState | undefined> {
    return this.#state(this.#stateRow());
  }

  async updateState(apply: (state: IdeaRoundState) => IdeaRoundState | undefined): Promise<IdeaRoundState> {
    const { storage, sealer } = this.#records;
    // The state is opened to be changed and the new one sealed: both need a key, asked for before anything is read.
    if (!sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    return storage.transactionSync((): IdeaRoundState => {
      const row = this.#stateRow();
      const before = this.#state(row) ?? newIdeaState();
      const after = apply(before);
      if (after === undefined) {
        return before;
      }
      const kept = checkedIdeaState(after);
      const record = row === undefined ? this.#records.recordId("idea") : string(row.record);
      const ctx = ideaStateContext(record, row === undefined ? 1 : integer(row.version) + 1);
      this.#records.sql.exec(
        "INSERT OR REPLACE INTO idea_state (id, record, version, sealed) VALUES (1, ?, ?, ?)",
        record,
        ctx.version,
        buffer(this.#records.sealJson(ctx, kept)),
      );
      return kept;
    });
  }

  async put(idea: Idea): Promise<void> {
    const kept = checkedIdea(idea);
    if (!this.#records.sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    this.#records.storage.transactionSync(() => this.#keep(kept));
  }

  async get(id: string): Promise<Idea | undefined> {
    const row = this.#records.sql.exec(`SELECT ${IDEA_COLUMNS} FROM ideas WHERE id = ?`, id).toArray()[0];
    return row === undefined ? undefined : this.#idea(row);
  }

  async update(id: string, apply: (idea: Idea) => Idea | undefined): Promise<Idea | undefined> {
    if (!this.#records.sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    return this.#records.storage.transactionSync(() => {
      const row = this.#records.sql.exec(`SELECT ${IDEA_COLUMNS} FROM ideas WHERE id = ?`, id).toArray()[0];
      const before = row === undefined ? undefined : this.#idea(row);
      if (before === undefined) {
        return undefined;
      }
      const after = apply(before);
      if (after === undefined) {
        return before;
      }
      if (after.id !== before.id) {
        throw new IdeaRefused("invalid_idea");
      }
      const kept = checkedIdea(after);
      this.#keep(kept);
      return kept;
    });
  }

  async list(listing: IdeaListing): Promise<readonly Idea[]> {
    const live = listing.liveAt;
    const rows = this.#records.sql
      .exec(
        `SELECT ${IDEA_COLUMNS} FROM ideas WHERE (? IS NULL OR (state = 'open' AND expires > ?)) ORDER BY at DESC, id DESC LIMIT ?`,
        live ?? null,
        live ?? null,
        listing.limit,
      )
      .toArray();
    return rows.flatMap((row) => this.#idea(row) ?? []);
  }

  async prune(now: number): Promise<number> {
    const { sql, storage } = this.#records;
    return storage.transactionSync(() => {
      const places = sql
        .exec("SELECT id, at, state FROM ideas")
        .toArray()
        .map((row) => ({ id: string(row.id), at: integer(row.at), ...(string(row.state) === "dismissed" ? { state: "dismissed" as const } : {}) }));
      const released = releasedIdeas(places, now);
      for (const id of released) {
        sql.exec("DELETE FROM ideas WHERE id = ?", id);
      }
      return released.length;
    });
  }

  async remove(ids: readonly string[]): Promise<number> {
    const { sql, storage } = this.#records;
    return storage.transactionSync(() => ids.reduce((removed, id) => removed + sql.exec("DELETE FROM ideas WHERE id = ?", id).rowsWritten, 0));
  }

  /** Seals an idea under its record's next version and keeps it, in the caller's transaction. */
  #keep(idea: Idea): void {
    const { sql } = this.#records;
    const row = sql.exec("SELECT record, version FROM ideas WHERE id = ?", idea.id).toArray()[0];
    const record = row === undefined ? this.#records.recordId(`i${idea.id}`) : string(row.record);
    const ctx = ideaContext(record, row === undefined ? 1 : integer(row.version) + 1);
    const place = placeOf(idea);
    sql.exec(
      "INSERT OR REPLACE INTO ideas (id, at, expires, state, record, version, sealed) VALUES (?, ?, ?, ?, ?, ?, ?)",
      idea.id,
      place.at,
      place.expires,
      place.state,
      record,
      ctx.version,
      buffer(this.#records.sealJson(ctx, idea)),
    );
  }

  #stateRow(): Row | undefined {
    return this.#records.sql.exec("SELECT record, version, sealed FROM idea_state WHERE id = 1").toArray()[0];
  }

  /** The state a row holds, or none for a row that doesn't read as one: the next round writes it again. A missing key is not that. */
  #state(row: Row | undefined): IdeaRoundState | undefined {
    if (row === undefined) {
      return undefined;
    }
    try {
      const read = ideaStateSchema.safeParse(this.#records.openJson(ideaStateContext(string(row.record), integer(row.version)), row.sealed));
      if (read.success) {
        return read.data;
      }
    } catch (error) {
      if (wantsKey(error)) {
        throw error;
      }
    }
    this.#records.log("ideas.unread", { what: "state" });
    return undefined;
  }

  /** The idea a row holds, or none for one that doesn't read as the idea its id names (another's payload sealed under its record, or damage). */
  #idea(row: Row): Idea | undefined {
    try {
      const read = ideaSchema.safeParse(this.#records.openJson(ideaContext(string(row.record), integer(row.version)), row.sealed));
      if (read.success && read.data.id === string(row.id)) {
        return read.data;
      }
    } catch (error) {
      if (wantsKey(error)) {
        throw error;
      }
    }
    this.#records.log("ideas.unread", { what: "idea" });
    return undefined;
  }
}

function artifactContext(record: string, rev: number): RecordContext {
  return { use: "record", scope: "core", kind: recordKinds.artifact, id: record, version: rev };
}

function artifactBodyContext(record: string, rev: number): RecordContext {
  return { use: "record", scope: "core", kind: recordKinds.artifactBody, id: record, version: rev };
}

// A thumbnail shares the body's kind: both are a document's sealed piece of `core`, never at the backend, and the record each is sealed under names it.
function artifactThumbContext(record: string, rev: number): RecordContext {
  return artifactBodyContext(record, rev);
}

/**
 * A document and everything kept of it, in the caller's transaction: its body and thumbnail rows, its words, the blobs they hold at the backend (noted for the same
 * sweep as a file's, so a crash leaves no counted orphan past it) and the catalog record copied to the backend (taken back, or its delete queued). `unloaded` collects
 * the changesets that carried that record, where a thread's erasure remakes them itself.
 */
function eraseDocument(records: Records, id: string, unloaded?: Set<string>): boolean {
  const { sql } = records;
  const body = sql.exec("SELECT blob FROM artifact_bodies WHERE id = ?", id).toArray()[0];
  const thumb = sql.exec("SELECT blob FROM artifact_thumbs WHERE id = ?", id).toArray()[0];
  const words = sql.exec("SELECT record, copied FROM artifacts WHERE id = ?", id).toArray()[0];
  noteDocsOrphans(sql, [blobOf(body), blobOf(thumb)], Date.now());
  if (words !== undefined && words.copied !== null) {
    const ctx = artifactContext(string(words.record), integer(words.copied));
    if (unloaded === undefined) {
      records.dropCopy(ctx);
    } else {
      const batch = records.forget(ctx);
      if (batch !== undefined) {
        unloaded.add(batch);
      }
    }
  }
  return new DocTotals(records.storage).around(id, () => {
    sql.exec("DELETE FROM artifact_bodies WHERE id = ?", id);
    sql.exec("DELETE FROM artifact_thumbs WHERE id = ?", id);
    return sql.exec("DELETE FROM artifacts WHERE id = ? RETURNING id", id).toArray().length > 0;
  });
}

/** The messages a read of their documents names at once: the object's storage takes at most 100 bound values in a statement. */
const SEQS_PER_READ = 90;

/** A document's title and excerpt are padded to a whole number of this many bytes, so their length shows less. */
const ARTIFACT_WORDS_PAD = 1024;

/**
 * The documents your Sylo writes: for each, a record of `core` for its title and excerpt (`<store>-x<id>`) and one for its body (`<store>-X<id>`),
 * the body as one line naming the document, a newline, then its text as it is. Kept only in this object's storage, as the feed is: never in the
 * outbox, so the backend holds none. In the clear beside a document: its id, when it was written and changed, its version, state and size, whether
 * it is kept, and the message, run and thread it hangs on, which are ids and numbers. A record is sealed again only when its words change; a change
 * of state, of the mark that keeps it or of the message it hangs under touches the columns alone.
 */
class SealedArtifacts implements ArtifactStore {
  readonly #records: Records;
  readonly #totals: LibraryTotals | undefined;
  /** What the documents add up to, kept as they are written so a count never walks them (`files/doc-totals.ts`). */
  readonly #kept: DocTotals;
  readonly #room: DriveRoom;
  readonly #docs: () => DocsBinding;
  readonly #copies: () => RecordCopies;

  constructor(records: Records, totals: LibraryTotals | undefined, room: DriveRoom, docs: () => DocsBinding, copies: () => RecordCopies) {
    this.#records = records;
    this.#totals = totals;
    this.#kept = new DocTotals(records.storage);
    // An object whose documents were kept before the totals were counts them once, here; one that has them reads them in one row.
    this.#kept.read();
    this.#room = room;
    this.#docs = docs;
    this.#copies = copies;
  }

  // The caps this account is held to now, asked at each write and never kept from construction: none once its documents are held in the Drive (`flipped`, as at a home),
  // where the Drive's one room question is the only limit, and the plan's own again the moment the state returns to `dual` (a rollback).
  #caps(): LibraryTotals | undefined {
    return this.#docs().state() === "flipped" ? undefined : this.#totals;
  }

  // What a write of `bytes` adds to the backend's own count: nothing while documents are kept in this object alone, and once the move into blobs has begun the blob it
  // will be put as, padded. The Drive's one room question asks both walls.
  #atBackend(bytes: number): number {
    return this.#docs().state() === "none" ? 0 : paddedLength(4 + bytes);
  }

  async create(input: NewArtifact): Promise<ArtifactRef> {
    const checked = checkedWrite(input.title, input.text, input.picture);
    this.#records.needKey();
    // The Drive's one room question (`FilesDesk.growthRoom`) comes before the write, beside the item caps below: the transaction is synchronous and cannot wait on it.
    this.#roomOrThrow(await this.#room(checked.bytes as number, this.#atBackend(checked.bytes as number)));
    const { sql, storage } = this.#records;
    const made = storage.transactionSync(() => {
      if (sql.exec("SELECT id FROM artifacts WHERE id = ?", input.id).toArray().length > 0) {
        throw new ArtifactRefused("invalid");
      }
      if (!hasRoom(this.#usage(), checked.bytes as number, true, this.#caps())) {
        throw new ArtifactRefused("full");
      }
      const record = this.#records.recordId(`x${input.id}`);
      const body = this.#records.recordId(`X${input.id}`);
      this.#kept.around(input.id, () => {
        sql.exec(
          "INSERT INTO artifacts (id, at, changed, version, state, kept, bytes, seq, run_id, thread, record, rev, sealed, picture, app) VALUES (?, ?, ?, 1, ?, 0, ?, NULL, ?, ?, ?, 1, ?, ?, ?)",
          input.id,
          input.now,
          input.now,
          input.state,
          checked.bytes as number,
          input.runId ?? null,
          input.thread ?? null,
          record,
          buffer(
            this.#sealWords(input.id, record, 1, {
              title: checked.title as string,
              excerpt: checked.excerpt as string,
              ...(input.picture === undefined ? {} : { picture: true as const }),
              ...(input.picture === undefined && input.html === true ? { html: true as const } : {}),
              outside: input.outside,
            }),
          ),
          input.picture === undefined ? 0 : 1,
          input.app ?? null,
        );
        sql.exec(
          "INSERT INTO artifact_bodies (id, record, rev, sealed) VALUES (?, ?, 1, ?)",
          input.id,
          body,
          buffer(this.#sealBody(input.id, body, 1, checked.text as string)),
        );
      });
      this.#followWords(input.id);
      return this.#ref(this.#row(input.id) as Row) as ArtifactRef;
    });
    this.#docs().changed();
    return made;
  }

  /**
   * Reads the words of up to `limit` documents kept before the Drive's bar, once each with a key, and marks the pictures among them, so a picture counts as
   * Photos and video and not as Files. One that cannot be read is marked a document, so it is not asked for again. Answers how many it marked.
   */
  settlePictures(limit: number): number {
    this.#records.needKey();
    const { sql, storage } = this.#records;
    return storage.transactionSync(() => {
      const rows = sql.exec("SELECT id, record, rev, sealed FROM artifacts WHERE picture IS NULL ORDER BY at, id LIMIT ?", limit).toArray();
      for (const row of rows) {
        const words = this.#words(row as Row);
        sql.exec("UPDATE artifacts SET picture = ? WHERE id = ? AND picture IS NULL", words?.picture === true ? 1 : 0, string(row.id));
      }
      return rows.length;
    });
  }

  async revise(id: string, change: ArtifactChange, expectedVersion: number, now: number): Promise<ArtifactRef | undefined> {
    const checked = checkedWrite(change.title, change.text);
    this.#records.needKey();
    // A revision asks the Drive for the bytes it adds over the body it replaces, and for nothing when it adds none; a missing or stale document is answered below.
    const before = this.#row(id);
    if (before !== undefined && integer(before.version) === expectedVersion && checked.bytes !== undefined) {
      const added = checked.bytes - integer(before.bytes);
      if (added > 0) {
        this.#roomOrThrow(await this.#room(added, this.#atBackend(added)));
      }
    }
    // The body a change names is read before the step, as a flipped document's comes from the backend, which a synchronous step cannot wait for.
    const current = checked.text === undefined || before === undefined ? undefined : await this.#bodyOf(id);
    const { sql, storage } = this.#records;
    const revised = storage.transactionSync(() => {
      const row = this.#row(id);
      if (row === undefined) {
        return undefined;
      }
      if (integer(row.version) !== expectedVersion) {
        throw new ArtifactRefused("stale");
      }
      const words = this.#words(row);
      if (words === undefined) {
        throw new ArtifactRefused("invalid");
      }
      const { text } = checked;
      if (this.#unchanged(row, change, checked, words, current)) {
        return this.#ref(row);
      }
      const bytes = checked.bytes ?? integer(row.bytes);
      this.#needRoom(row, bytes);
      const { rev, sealed } = this.#revisedWords(row, checked, words, outsideAfter(words.outside, change));
      this.#kept.around(id, () => {
        sql.exec(
          "UPDATE artifacts SET version = version + 1, state = ?, bytes = ?, changed = ?, rev = ?, sealed = ? WHERE id = ?",
          change.state ?? string(row.state),
          bytes,
          Math.max(now, integer(row.changed)),
          rev,
          buffer(sealed),
          id,
        );
        if (text !== undefined) {
          this.#replaceBody(id, text);
        }
      });
      if (rev !== integer(row.rev)) {
        this.#followWords(id);
      }
      return this.#ref(this.#row(id) as Row);
    });
    this.#docs().changed();
    return revised;
  }

  // The sealed words as a change leaves them: sealed again, a revision later, only when the title or the excerpt changed.
  #revisedWords(
    row: Row,
    checked: ReturnType<typeof checkedWrite>,
    words: ArtifactWords,
    outside: boolean | undefined,
  ): { readonly rev: number; readonly sealed: Uint8Array } {
    if (checked.title === undefined && checked.excerpt === undefined && outside === words.outside) {
      return { rev: integer(row.rev), sealed: blob(row.sealed) };
    }
    const rev = integer(row.rev) + 1;
    return {
      rev,
      sealed: this.#sealWords(string(row.id), string(row.record), rev, {
        title: checked.title ?? words.title,
        excerpt: checked.excerpt ?? words.excerpt,
        ...formatMarks(words),
        ...(outside === undefined ? {} : { outside }),
        ...(words.trashed === undefined ? {} : { trashed: words.trashed }),
      }),
    };
  }

  #replaceBody(id: string, text: string): void {
    const { sql } = this.#records;
    const stored = sql.exec("SELECT record, rev, blob FROM artifact_bodies WHERE id = ?", id).one();
    const next = integer(stored.rev) + 1;
    // The new version waits to be put as a blob of its own (`blob_ok = 0`, counted here again), and the blob of the one it replaces is deleted by the sweep.
    noteDocsOrphans(sql, [blobOf(stored)], Date.now());
    sql.exec(
      "UPDATE artifact_bodies SET rev = ?, sealed = ?, blob = NULL, blob_ok = 0 WHERE id = ?",
      next,
      buffer(this.#sealBody(id, string(stored.record), next, text)),
      id,
    );
  }

  /** Once the move into blobs has begun, the catalog record follows the words at every version (`docs-move.ts`). In the caller's transaction. */
  #followWords(id: string): void {
    if (this.#docs().state() !== "none") {
      this.#copyWords(id);
    }
  }

  /**
   * A document's words queued for the backend as a `core` record of kind `artifact` (so a restore from the backend has the catalog), sealed again under the
   * version the backend's copy takes next, which is not the object's own `rev`. In the caller's transaction.
   */
  #copyWords(id: string): void {
    const row = this.#row(id);
    const words = row === undefined ? undefined : this.#words(row);
    if (row === undefined || words === undefined) {
      return;
    }
    const version = (row.copied === null ? 0 : integer(row.copied)) + 1;
    const record = string(row.record);
    this.#copies().put(artifactContext(record, version), this.#sealWords(id, record, version, words));
    this.#kept.around(id, () => this.#records.sql.exec("UPDATE artifacts SET copied = ? WHERE id = ?", version, id));
  }

  /** The documents whose words the backend has no copy of yet, oldest first. */
  wordsToCopy(limit: number): string[] {
    // None waits once every document is copied, which the totals say in a row; only a move under way reads the table.
    if (this.#kept.read().uncopied === 0) {
      return [];
    }
    return this.#records.sql
      .exec("SELECT id FROM artifacts WHERE copied IS NULL ORDER BY at, id LIMIT ?", limit)
      .toArray()
      .map((row) => string(row.id));
  }

  /** Queues a document's words that were never copied (the move's backfill); nothing without the key. */
  copyWords(id: string): void {
    try {
      this.#records.storage.transactionSync(() => {
        const row = this.#row(id);
        if (row !== undefined && row.copied === null) {
          this.#copyWords(id);
        }
      });
    } catch (error) {
      if (!wantsKey(error)) {
        throw error;
      }
    }
  }

  /** A body's or thumbnail's object copy opened, as it was sealed (they share a context). */
  openObject(record: string, rev: number, sealed: Uint8Array): Uint8Array {
    return this.#records.sealer.open(artifactBodyContext(record, rev), sealed);
  }

  /** A body's or thumbnail's object copy made again from its plaintext, as the store sealed it (they share a context): what an export puts back before it is made. */
  sealObject(record: string, rev: number, payload: Uint8Array): Uint8Array {
    return this.#records.sealer.seal(artifactBodyContext(record, rev), payload);
  }

  // Whether a change asks for what the document already holds: the body is opened only when the change brings one.
  #unchanged(row: Row, change: ArtifactChange, checked: ReturnType<typeof checkedWrite>, words: ArtifactWords, body: string | undefined): boolean {
    return (
      (checked.title === undefined || checked.title === words.title) &&
      (checked.text === undefined || checked.text === body) &&
      (change.state === undefined || change.state === string(row.state))
    );
  }

  // The Drive's answer to a write that grows it: nothing for room, a refusal for a full Drive, and an unreachable one for a count that could not be taken.
  #roomOrThrow(room: Awaited<ReturnType<DriveRoom>>): void {
    if (room === "full") {
      throw new ArtifactRefused("full");
    }
    if (room === "unreachable") {
      throw new ArtifactUnreachable();
    }
  }

  // The caps count the body this one replaces as gone.
  #needRoom(row: Row, bytes: number): void {
    const held = this.#usage();
    if (!hasRoom({ count: held.count, bytes: held.bytes - integer(row.bytes) }, bytes, false, this.#caps())) {
      throw new ArtifactRefused("full");
    }
  }

  async get(id: string): Promise<{ readonly ref: ArtifactRef; readonly text: string } | undefined> {
    const row = this.#row(id);
    if (row === undefined) {
      return undefined;
    }
    const ref = this.#ref(row);
    const text = ref === undefined ? undefined : await this.#bodyOf(id);
    return ref === undefined || text === undefined ? undefined : { ref, text };
  }

  async outside(ids: readonly string[]): Promise<ReadonlyMap<string, boolean | undefined>> {
    this.#records.needKey();
    const marks = new Map<string, boolean | undefined>();
    for (const id of ids) {
      const row = this.#row(id);
      const words = row === undefined ? undefined : this.#words(row);
      // A document whose words do not read is left out here as it is from `refs`; the reader finds it gone.
      if (words !== undefined) {
        marks.set(id, words.outside);
      }
    }
    return marks;
  }

  async refs(ids: readonly string[]): Promise<readonly ArtifactRef[]> {
    return ids.flatMap((id) => {
      const row = this.#row(id);
      return row === undefined ? [] : (this.#ref(row) ?? []);
    });
  }

  async list(page: ArtifactPage): Promise<readonly ArtifactRef[]> {
    const { before } = page;
    // The page after `before` starts at its place in `artifacts_by_change` and reads from there; without a cursor it is the newest, so each page costs its own rows.
    const rows =
      before === undefined
        ? this.#records.sql.exec("SELECT * FROM artifacts WHERE trashed IS NULL ORDER BY changed DESC, id DESC LIMIT ?", page.limit)
        : this.#records.sql.exec(
            "SELECT * FROM artifacts WHERE trashed IS NULL AND (changed, id) < (?, ?) ORDER BY changed DESC, id DESC LIMIT ?",
            before.changedAt,
            before.id,
            page.limit,
          );
    return rows.toArray().flatMap((row) => outOfTrash(this.#ref(row)));
  }

  async writingSince(before: number, limit: number): Promise<readonly ArtifactRef[]> {
    return this.#records.sql
      .exec("SELECT * FROM artifacts WHERE state = 'writing' AND changed <= ? ORDER BY changed ASC, id ASC LIMIT ?", before, limit)
      .toArray()
      .flatMap((row) => this.#ref(row) ?? []);
  }

  // The documents hung on the messages asked, newest change first, at most `MAX_MESSAGE_ARTIFACTS` for each: read by `artifacts_by_seq`, so the rows read are those of the
  // messages asked and not of every document the person has (a window of messages is asked at each replay).
  async forMessages(seqs: readonly number[]): Promise<ReadonlyMap<number, readonly ArtifactRef[]>> {
    const found = new Map<number, ArtifactRef[]>();
    const wanted = [...new Set(seqs)];
    for (let from = 0; from < wanted.length; from += SEQS_PER_READ) {
      const chunk = wanted.slice(from, from + SEQS_PER_READ);
      const rows = this.#records.sql
        .exec(`SELECT * FROM artifacts WHERE trashed IS NULL AND seq IN (${chunk.map(() => "?").join(", ")}) ORDER BY changed DESC, id DESC`, ...chunk)
        .toArray();
      for (const row of rows) {
        const seq = row.seq as number;
        const held = found.get(seq) ?? [];
        const ref = held.length < MAX_MESSAGE_ARTIFACTS ? this.#ref(row) : undefined;
        if (ref !== undefined && ref.trashed === undefined) {
          held.push(ref);
          found.set(seq, held);
        }
      }
    }
    // In the order asked, as the per-message reads gave.
    return new Map(seqs.flatMap((seq) => (found.has(seq) ? [[seq, found.get(seq) as ArtifactRef[]] as const] : [])));
  }

  async attach(ids: readonly string[], seq: number): Promise<readonly ArtifactRef[]> {
    const { sql, storage } = this.#records;
    return storage.transactionSync(() => {
      const changed: ArtifactRef[] = [];
      for (const id of ids) {
        const row = this.#row(id);
        if (row !== undefined && row.seq === null) {
          sql.exec("UPDATE artifacts SET seq = ? WHERE id = ?", seq, id);
          const ref = this.#ref(this.#row(id) as Row);
          if (ref !== undefined) {
            changed.push(ref);
          }
        }
      }
      return changed;
    });
  }

  async keep(id: string, kept: boolean): Promise<ArtifactRef | undefined> {
    const row = this.#row(id);
    if (row === undefined) {
      return undefined;
    }
    this.#records.sql.exec("UPDATE artifacts SET kept = ? WHERE id = ?", kept ? 1 : 0, id);
    return this.#ref(this.#row(id) as Row);
  }

  async trash(id: string, at: number | undefined): Promise<ArtifactRef | undefined> {
    this.#records.needKey();
    const { sql, storage } = this.#records;
    return storage.transactionSync(() => {
      const row = this.#row(id);
      const words = row === undefined ? undefined : this.#words(row);
      if (row === undefined || words === undefined) {
        return undefined;
      }
      if (words.trashed !== at) {
        // Only the words change, at a new rev of their record (version 2 while in Trash, 1 again out of it): the body, its version and `changed` stay.
        const { trashed: _was, ...rest } = words;
        const rev = integer(row.rev) + 1;
        const sealed = this.#sealWords(id, string(row.record), rev, at === undefined ? rest : { ...rest, trashed: at });
        sql.exec("UPDATE artifacts SET rev = ?, sealed = ?, trashed = ? WHERE id = ?", rev, buffer(sealed), at ?? null, id);
        this.#followWords(id);
      }
      return this.#ref(this.#row(id) as Row);
    });
  }

  async inTrash(limit: number): Promise<readonly ArtifactRef[]> {
    return this.#records.sql
      .exec("SELECT * FROM artifacts WHERE trashed IS NOT NULL ORDER BY trashed DESC, id DESC LIMIT ?", limit)
      .toArray()
      .flatMap((row) => {
        const ref = this.#ref(row);
        return ref?.trashed === undefined ? [] : [ref];
      });
  }

  async trashedBy(before: number, limit: number): Promise<readonly string[]> {
    return this.#records.sql
      .exec("SELECT id FROM artifacts WHERE trashed IS NOT NULL AND trashed <= ? ORDER BY trashed ASC, id ASC LIMIT ?", before, limit)
      .toArray()
      .map((row) => string(row.id));
  }

  async trashHeld(): Promise<{ readonly count: number; readonly bytes: number; readonly first: number | undefined }> {
    const row = this.#records.sql
      .exec("SELECT count(*) AS count, coalesce(sum(bytes), 0) AS bytes, min(trashed) AS first FROM artifacts WHERE trashed IS NOT NULL")
      .one();
    return { count: integer(row.count), bytes: integer(row.bytes), first: row.first === null ? undefined : integer(row.first) };
  }

  async remove(id: string): Promise<boolean> {
    const removed = this.#records.storage.transactionSync(() => eraseDocument(this.#records, id));
    this.#docs().changed();
    return removed;
  }

  async room(bytes: number, items: number): Promise<boolean> {
    this.#records.needKey();
    // A picture is asked at its largest before it is made and paid (rule 913), so a full Drive refuses it before any Sparks are booked.
    if (!hasRoomFor(this.#usage(), bytes, items, this.#caps())) {
      return false;
    }
    const room = await this.#room(bytes, this.#atBackend(bytes));
    if (room === "unreachable") {
      throw new ArtifactUnreachable();
    }
    return room === "ok";
  }

  async usage(): Promise<{ readonly count: number; readonly bytes: number }> {
    return this.#usage();
  }

  // Where the caps hold (an account not yet moved to the Drive) the table has at most a few hundred rows, so it is counted and the totals take what it holds; where they do not
  // (a flipped account, a home) the documents are as many as the person has and the count is the totals kept, one row.
  #usage(): { readonly count: number; readonly bytes: number } {
    if (this.#caps() !== undefined) {
      const row = this.#records.sql.exec("SELECT count(*) AS count, coalesce(sum(bytes), 0) AS bytes FROM artifacts").one();
      const counted = { count: integer(row.count), bytes: integer(row.bytes) };
      this.#kept.settle(counted.count, counted.bytes);
      return counted;
    }
    const { count, bytes } = this.#kept.read();
    return { count, bytes };
  }

  /** Counts the documents again from the tables and keeps what they hold: the check the totals are held to, and what a seed made by rows alone asks for. */
  recount(): void {
    this.#kept.recount();
  }

  #row(id: string): Row | undefined {
    return this.#records.sql.exec("SELECT * FROM artifacts WHERE id = ?", id).toArray()[0];
  }

  #sealWords(id: string, record: string, rev: number, words: ArtifactWords): Uint8Array {
    return this.#records.sealer.seal(
      artifactContext(record, rev),
      paddedJson(
        words.trashed === undefined
          ? { v: 1, id, title: words.title, excerpt: words.excerpt, ...formatMarks(words), ...outsideMark(words) }
          : { v: 2, id, title: words.title, excerpt: words.excerpt, ...formatMarks(words), ...outsideMark(words), trashed: { at: words.trashed } },
        ARTIFACT_WORDS_PAD,
      ),
    );
  }

  #sealBody(id: string, record: string, rev: number, text: string): Uint8Array {
    const head = encoder.encode(`${JSON.stringify({ v: 1, id })}\n`);
    const bytes = encoder.encode(text);
    const payload = new Uint8Array(head.length + bytes.length);
    payload.set(head);
    payload.set(bytes, head.length);
    return this.#records.sealer.seal(artifactBodyContext(record, rev), payload);
  }

  /** The title and excerpt a row holds, or none for a row that doesn't read as the document its id names. A missing key is not that. */
  #words(row: Row): ArtifactWords | undefined {
    try {
      const read = this.#records.openJson(artifactContext(string(row.record), integer(row.rev)), row.sealed);
      // Version 2 is written exactly while the document is in Trash (`trashed: {at}`), version 1 out of it, so an older reader passes over what is in Trash.
      const trashed = read.v === 2 ? trashedMark({ trashed: (read.trashed as { at?: unknown } | undefined)?.at }).trashed : undefined;
      const known = read.v === 1 ? read.trashed === undefined : trashed !== undefined;
      if (known && read.id === string(row.id) && typeof read.title === "string" && typeof read.excerpt === "string") {
        return { title: read.title, excerpt: read.excerpt, ...formatMarks(read), ...outsideMark(read), ...(trashed === undefined ? {} : { trashed }) };
      }
    } catch (error) {
      if (wantsKey(error)) {
        throw error;
      }
    }
    this.#records.log("artifact.unread", { what: "words" });
    return undefined;
  }

  /**
   * A document's body as a read gets it: from the blob at the backend once the move has flipped and this row's blob was verified, and else, or when the blob
   * cannot be read now, from the object's own copy (which a flipped account keeps for 14 days).
   */
  async #bodyOf(id: string): Promise<string | undefined> {
    const row = this.#records.sql.exec("SELECT blob, blob_ok, sealed FROM artifact_bodies WHERE id = ?", id).toArray()[0];
    if (row !== undefined && typeof row.blob === "string" && row.blob_ok === 1 && this.#docs().state() === "flipped") {
      const payload = await this.#docs().read(row.blob);
      const text = payload === undefined ? undefined : this.#decodeBody(id, payload);
      if (text !== undefined) {
        return text;
      }
      this.#records.log("docs.read_fallback", { what: "body" });
    }
    return this.#body(id);
  }

  #body(id: string): string | undefined {
    const row = this.#records.sql.exec("SELECT record, rev, sealed FROM artifact_bodies WHERE id = ?", id).toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    try {
      const text = this.#decodeBody(id, this.#records.sealer.open(artifactBodyContext(string(row.record), integer(row.rev)), blob(row.sealed)));
      if (text !== undefined) {
        return text;
      }
    } catch (error) {
      if (wantsKey(error)) {
        throw error;
      }
    }
    this.#records.log("artifact.unread", { what: "body" });
    return undefined;
  }

  // The text of a body's plaintext: one line naming the document, a newline, then the text as it is; none for one that does not read as this document's.
  #decodeBody(id: string, payload: Uint8Array): string | undefined {
    try {
      const end = payload.indexOf(0x0a);
      const head: unknown = end < 0 ? undefined : JSON.parse(new TextDecoder().decode(payload.subarray(0, end)));
      if (typeof head === "object" && head !== null && (head as Record<string, unknown>).id === id) {
        // Keeps a byte order mark the body itself begins with, as the check allows a second one.
        // biome-ignore lint/style/useNamingConvention: the decoder's own option name
        return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(payload.subarray(end + 1));
      }
    } catch {
      return undefined;
    }
    return undefined;
  }

  #ref(row: Row): ArtifactRef | undefined {
    const words = this.#words(row);
    if (words === undefined) {
      return undefined;
    }
    // The clear mark is a cache of the sealed one, and documents have no rebuild from the backend: a read that finds them apart sets it to what the words say.
    const mark = row.trashed === null || row.trashed === undefined ? undefined : integer(row.trashed);
    if (mark !== words.trashed) {
      this.#records.sql.exec("UPDATE artifacts SET trashed = ? WHERE id = ?", words.trashed ?? null, string(row.id));
    }
    const ref = refOf(columnsOf(row), words);
    // The reference to the thumbnail kept beside it comes from clear columns, so a list never opens a thumbnail (rule 1002).
    const thumb = this.#records.sql.exec("SELECT made_of, r, kind, bytes FROM artifact_thumbs WHERE id = ?", string(row.id)).toArray()[0];
    return thumb === undefined
      ? ref
      : { ...ref, thumb: { of: string(thumb.made_of), r: integer(thumb.r), kind: oneOf(thumb.kind, thumbKinds), size: integer(thumb.bytes) } };
  }
}

/** A reference a list may carry: one not in Trash by its sealed words, whatever the clear mark said when the row was picked. */
function outOfTrash(ref: ArtifactRef | undefined): readonly ArtifactRef[] {
  return ref === undefined || ref.trashed !== undefined ? [] : [ref];
}

/**
 * The thumbnail of a document: a record of `core` beside its body (`<store>-T<id>`), one line naming the document and the picture (what it was made of, the
 * renderer, the type and its sides), a newline, then the bytes as they are. Kept only in this object's storage, as the body is: never in the outbox, so the
 * backend holds none. In the clear beside it: what it was made of, the renderer, its kind and its size, which the document's reference carries.
 */
class SealedArtifactThumbs implements ArtifactThumbStore {
  readonly #records: Records;
  readonly #kept: DocTotals;
  readonly #room: DriveRoom;
  readonly #docs: () => DocsBinding;

  constructor(records: Records, room: DriveRoom, docs: () => DocsBinding) {
    this.#records = records;
    this.#kept = new DocTotals(records.storage);
    this.#room = room;
    this.#docs = docs;
  }

  #atBackend(bytes: number): number {
    return this.#docs().state() === "none" ? 0 : paddedLength(4 + bytes);
  }

  async put(id: string, thumb: NewArtifactThumb): Promise<"stored" | "same" | "not_found" | "stale" | "full" | "unreachable"> {
    this.#records.needKey();
    const { sql, storage } = this.#records;
    // The Drive's one room question, for what the thumbnail adds over the one it replaces; a thumbnail of nothing, or of an older version, is answered below, not refused.
    const named = sql.exec("SELECT version FROM artifacts WHERE id = ?", id).toArray()[0];
    if (named !== undefined && String(integer(named.version)) === thumb.of) {
      const held = sql.exec("SELECT made_of, r, bytes FROM artifact_thumbs WHERE id = ?", id).toArray()[0];
      const same = held !== undefined && string(held.made_of) === thumb.of && thumb.r <= integer(held.r);
      const added = thumb.bytes.length - (held === undefined ? 0 : integer(held.bytes));
      if (!same && added > 0) {
        const room = await this.#room(added, this.#atBackend(added));
        if (room !== "ok") {
          return room;
        }
      }
    }
    const stored = storage.transactionSync(() => {
      const document = sql.exec("SELECT version FROM artifacts WHERE id = ?", id).toArray()[0];
      if (document === undefined) {
        return "not_found";
      }
      if (String(integer(document.version)) !== thumb.of) {
        return "stale";
      }
      const held = sql.exec("SELECT made_of, r, record, rev, blob FROM artifact_thumbs WHERE id = ?", id).toArray()[0];
      if (held !== undefined && string(held.made_of) === thumb.of && thumb.r <= integer(held.r)) {
        return "same";
      }
      const record = held === undefined ? this.#records.recordId(`T${id}`) : string(held.record);
      const rev = held === undefined ? 1 : integer(held.rev) + 1;
      const head = encoder.encode(`${JSON.stringify({ v: 1, id, of: thumb.of, r: thumb.r, mime: thumb.mime, w: thumb.w, h: thumb.h })}\n`);
      const payload = new Uint8Array(head.length + thumb.bytes.length);
      payload.set(head);
      payload.set(thumb.bytes, head.length);
      const sealed = buffer(this.#records.sealer.seal(artifactThumbContext(record, rev), payload));
      // A new picture waits to be put as a blob of its own (counted here again until it is), and the blob of the one it replaces is deleted by the sweep.
      noteDocsOrphans(sql, [blobOf(held)], Date.now());
      this.#kept.around(id, () =>
        sql.exec(
          "INSERT INTO artifact_thumbs (id, made_of, r, kind, bytes, record, rev, sealed) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET made_of = excluded.made_of, r = excluded.r, kind = excluded.kind, bytes = excluded.bytes, rev = excluded.rev, sealed = excluded.sealed, blob = NULL, blob_ok = 0",
          id,
          thumb.of,
          thumb.r,
          thumbKindOf(thumb.mime),
          thumb.bytes.length,
          record,
          rev,
          sealed,
        ),
      );
      return "stored";
    });
    if (stored === "stored") {
      this.#docs().changed();
    }
    return stored;
  }

  async get(id: string): Promise<HeldArtifactThumb | undefined> {
    this.#records.needKey();
    const row = this.#records.sql.exec("SELECT record, rev, sealed, blob, blob_ok FROM artifact_thumbs WHERE id = ?", id).toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    // From the blob once the move has flipped and this thumbnail's was verified, else (or when it cannot be read now) from the object's own copy.
    if (typeof row.blob === "string" && row.blob_ok === 1 && this.#docs().state() === "flipped") {
      const payload = await this.#docs().read(row.blob);
      const held = payload === undefined ? undefined : this.#decode(id, payload);
      if (held !== undefined) {
        return held;
      }
      this.#records.log("docs.read_fallback", { what: "thumb" });
    }
    try {
      const held = this.#decode(id, this.#records.sealer.open(artifactThumbContext(string(row.record), integer(row.rev)), blob(row.sealed)));
      if (held !== undefined) {
        return held;
      }
    } catch (error) {
      if (wantsKey(error)) {
        throw error;
      }
    }
    this.#records.log("artifact.unread", { what: "thumb" });
    return undefined;
  }

  // The picture of a thumbnail's plaintext: one line naming the document and the picture, a newline, then the bytes; none for one that is not this document's.
  #decode(id: string, payload: Uint8Array): HeldArtifactThumb | undefined {
    try {
      const end = payload.indexOf(0x0a);
      const head: unknown = end < 0 ? undefined : JSON.parse(new TextDecoder().decode(payload.subarray(0, end)));
      if (typeof head === "object" && head !== null) {
        const { v, id: named, of, r, mime } = head as Record<string, unknown>;
        if (v === 1 && named === id && typeof of === "string" && typeof r === "number" && (thumbMimes as readonly unknown[]).includes(mime)) {
          return { of, r, mime: mime as ThumbMime, bytes: payload.slice(end + 1) };
        }
      }
    } catch {
      return undefined;
    }
    return undefined;
  }
}

/** The clear columns of a stored document as the shared code reads them. */
function columnsOf(row: Row): ArtifactRow {
  return {
    id: string(row.id),
    at: integer(row.at),
    changed: integer(row.changed),
    version: integer(row.version),
    state: oneOf(row.state, ["writing", "ready", "failed"]),
    kept: row.kept === 1,
    bytes: integer(row.bytes),
    seq: row.seq === null ? undefined : integer(row.seq),
    runId: optionalString(row.run_id),
    thread: optionalString(row.thread),
  };
}

export function journalEntryContext(record: string, version = 1): RecordContext {
  return { use: "record", scope: "core", kind: recordKinds.journalEntry, id: record, version };
}

export function journalDayContext(record: string, version: number): RecordContext {
  return { use: "record", scope: "core", kind: recordKinds.journalDay, id: record, version };
}

/** An entry's plaintext is padded to a whole number of this many bytes, a summary's to a whole number of the second: lengths show less (rule 312). */
const JOURNAL_ENTRY_PAD = 512;
const JOURNAL_DAY_PAD = 1024;
/** A restored journal's next sequence number starts this far above the highest restored, so a record deleted at the backend is not met again. */
const JOURNAL_SEQ_MARGIN = 100;
const JOURNAL_SEQ_KEY = "journalSeq";

/** The JSON of `value`, then spaces up to the next whole `step` bytes (one step at the least): spaces after a JSON value are JSON's own white space. */
function paddedJson(value: unknown, step: number): Uint8Array {
  const json = encoder.encode(JSON.stringify(value));
  const padded = new Uint8Array(Math.max(1, Math.ceil(json.length / step)) * step).fill(0x20);
  padded.set(json);
  return padded;
}

/** A journal entry a history read from the backend holds, with the record, version and envelope it was read from. */
export interface RestoredJournalEntry {
  readonly seq: number;
  readonly record: string;
  readonly version: number;
  readonly envelope: Uint8Array;
  readonly at: number;
  readonly day: string;
  readonly kind: JournalKind;
  readonly thread?: string;
}

/** A day's summary a history read from the backend holds. */
export interface RestoredJournalDay {
  readonly day: string;
  readonly record: string;
  readonly version: number;
  readonly envelope: Uint8Array;
  readonly through: number;
  readonly at: number;
}

/** A random 16-hex-character id: a day's summary record says nothing of its day, and none is ever met twice. */
function randomId(): string {
  return [...crypto.getRandomValues(new Uint8Array(8))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Lets go of a day's summary in the caller's transaction: its row goes, a put still waiting unsent goes, and its delete is queued after the
 * version this store gave it, which the backend corrects if it holds another (`Outbox`). The changesets a put was taken out of, if any, are
 * added to `unloaded`, to be made again.
 */
function forgetDaySummary(records: Records, day: string, unloaded?: Set<string>): void {
  const row = records.sql.exec("SELECT record, version FROM journal_days WHERE day = ?", day).toArray()[0];
  if (row === undefined) {
    return;
  }
  const record = string(row.record);
  records.sql.exec("DELETE FROM journal_days WHERE day = ?", day);
  const carried = records.sql
    .exec(
      "DELETE FROM outbox WHERE op = 'put' AND scope = 'core' AND kind = ? AND record = ? AND batch IS NOT NULL RETURNING batch",
      recordKinds.journalDay,
      record,
    )
    .toArray();
  for (const change of carried) {
    unloaded?.add(string(change.batch));
  }
  records.sql.exec("DELETE FROM outbox WHERE scope = 'core' AND kind = ? AND record = ? AND batch IS NULL", recordKinds.journalDay, record);
  records.takeBack(journalDayContext(record, integer(row.version)));
}

/**
 * Your Sylo's journal (client protocol, rules 312 to 325): a record of `core` for each entry (`<store>-j<seq>`, written once) and one for each
 * day's summary (`<store>-s<random>`, a new version each time it changes; the record id says nothing of its day), both sent to the backend through the outbox. In the clear beside an
 * entry: its sequence number, time, local day, thread and whether it is notable, all content-free; the kind is sealed with the rest. Each is
 * sealed to `core`: with a key held, authenticated; without one, to the public key alone, where it waits, readable by no one and never sent,
 * until a session seals it again, so a run without the keys can still write (backend API spec, rule 34). Plaintext is padded.
 */
class SealedJournal implements JournalStore {
  readonly #records: Records;
  /** For a day's summary record, after a refusal (`Outbox`): the summary as this store holds it, or its delete. */
  readonly summaries: Resettler = { resettle: (record, held, how) => this.#resettleDay(record, held, how) };

  constructor(records: Records) {
    this.#records = records;
  }

  async append(entry: NewJournalEntry): Promise<Appended> {
    const { thread, ...bare } = entry;
    const checked = journalEntrySchema.safeParse({ id: "j1", ...bare });
    if (!checked.success || (thread !== undefined && !isJournalThread(thread))) {
      throw new TypeError("not an entry of the journal");
    }
    return this.#records.storage.transactionSync((): Appended => {
      const { sql, sealer } = this.#records;
      // Work that ends after its thread was erased writes nothing: the erasure took the thread's entries and is not undone by a late one.
      if (thread !== undefined && sql.exec("SELECT 1 FROM erasures WHERE thread = ? LIMIT 1", thread).toArray().length > 0) {
        return { outcome: "full" };
      }
      const held = integer(sql.exec("SELECT count(*) AS held FROM journal WHERE day = ?", entry.day).one().held);
      if (!dayHasRoom(held, entry.kind)) {
        return { outcome: "full" };
      }
      const seq = this.#nextSeq();
      const record = this.#records.recordId(`j${seq}`);
      const ctx = journalEntryContext(record);
      const plaintext = paddedJson({ v: 1, store: this.#records.storeId, ...entryPayload(entry) }, JOURNAL_ENTRY_PAD);
      const waiting = !sealer.unlocked;
      const sealed = waiting ? sealer.sealToWait(ctx, plaintext) : sealer.seal(ctx, plaintext);
      sql.exec(
        "INSERT INTO journal (seq, at, day, thread, notable, record, version, waiting, sealed) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)",
        seq,
        entry.at,
        entry.day,
        thread ?? null,
        isNotable(entry.kind) ? 1 : 0,
        record,
        waiting ? 1 : 0,
        buffer(sealed),
      );
      if (!waiting) {
        this.#records.send(ctx, sealed);
      }
      return { outcome: "written", entry: { ...checked.data, id: `j${seq}` }, waiting };
    });
  }

  async counts(today: string): Promise<JournalCounts> {
    const { sql } = this.#records;
    const row = sql.exec("SELECT count(*) AS held, coalesce(sum(notable), 0) AS notable, max(at) AS newest FROM journal WHERE day = ?", today).one();
    const summary = sql.exec("SELECT summarized_at FROM journal_days WHERE day = ?", today).toArray()[0];
    return {
      count: integer(row.held),
      notable: integer(row.notable),
      ...(row.newest === null ? {} : { newestAt: integer(row.newest) }),
      ...(summary === undefined ? {} : { summaryAt: integer(summary.summarized_at) }),
    };
  }

  async days(before: string | undefined, limit: number): Promise<readonly JournalDayLine[]> {
    const rows = this.#records.sql
      .exec(
        `SELECT j.day AS day, count(*) AS held, sum(j.notable) AS notable, max(CASE WHEN j.notable = 1 THEN j.seq END) AS newest,
                d.summarized_seq AS through, d.summarized_at AS made
           FROM journal j LEFT JOIN journal_days d ON d.day = j.day
          WHERE (? IS NULL OR j.day < ?) GROUP BY j.day ORDER BY j.day DESC LIMIT ?`,
        before ?? null,
        before ?? null,
        limit,
      )
      .toArray();
    return rows.map((row) => ({
      day: string(row.day),
      count: integer(row.held),
      notable: integer(row.notable),
      ...(row.newest === null ? {} : { newestNotable: integer(row.newest) }),
      ...(row.through === null ? {} : { summarizedSeq: integer(row.through), summarizedAt: integer(row.made) }),
    }));
  }

  async notableSince(day: string): Promise<number> {
    const row = this.#records.sql
      .exec(
        "SELECT count(*) AS held FROM journal WHERE day = ? AND notable = 1 AND seq > coalesce((SELECT summarized_seq FROM journal_days WHERE day = ?), 0)",
        day,
        day,
      )
      .one();
    return integer(row.held);
  }

  async summary(day: string): Promise<JournalSummary | undefined> {
    const row = this.#records.sql.exec("SELECT day, summarized_seq, summarized_at, record, version, sealed FROM journal_days WHERE day = ?", day).toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    if (!this.#records.sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    try {
      const { v, day: kept, summary } = this.#records.openJson(journalDayContext(string(row.record), integer(row.version)), row.sealed);
      if (v === 1 && kept === day && typeof summary === "string" && summary !== "") {
        return { day, summary, at: integer(row.summarized_at), through: integer(row.summarized_seq) };
      }
    } catch (error) {
      if (wantsKey(error)) {
        throw error;
      }
    }
    this.#records.log("journal.unread", { what: "day" });
    return undefined;
  }

  async setSummary(summary: JournalSummary, from?: readonly number[]): Promise<boolean> {
    const { sealer, storage, sql } = this.#records;
    if (!sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    if (!isJournalDay(summary.day)) {
      throw new TypeError("not a day of the journal");
    }
    return storage.transactionSync(() => {
      if (from?.some((seq) => sql.exec("SELECT 1 FROM journal WHERE seq = ? AND day = ?", seq, summary.day).toArray().length === 0)) {
        return false;
      }
      const row = sql.exec("SELECT record, version FROM journal_days WHERE day = ?", summary.day).toArray()[0];
      const record = row === undefined ? this.#records.recordId(`s${randomId()}`) : string(row.record);
      const place = this.#next(record, row === undefined ? undefined : integer(row.version));
      const ctx = journalDayContext(record, place.version);
      const sealed = sealer.seal(
        ctx,
        paddedJson({ v: 1, store: this.#records.storeId, day: summary.day, summary: summary.summary, at: summary.at }, JOURNAL_DAY_PAD),
      );
      sql.exec(
        "INSERT OR REPLACE INTO journal_days (day, summarized_seq, summarized_at, record, version, sealed) VALUES (?, ?, ?, ?, ?, ?)",
        summary.day,
        summary.through,
        summary.at,
        record,
        ctx.version,
        buffer(sealed),
      );
      this.#records.sql.exec(
        "INSERT INTO outbox (op, scope, kind, record, version, envelope, apart) VALUES ('put', ?, ?, ?, ?, ?, ?)",
        ctx.scope,
        ctx.kind,
        ctx.id,
        ctx.version,
        buffer(sealed),
        place.apart ? 1 : 0,
      );
      return true;
    });
  }

  async entries(day: string, before: number | undefined, limit: number = MAX_JOURNAL_PAGE_ENTRIES): Promise<JournalEntries> {
    if (!this.#records.sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    // One more than asked for says whether older ones remain. An entry still waiting for a key can't be read yet and is passed over.
    const rows = this.#records.sql
      .exec(
        "SELECT seq, at, day, record, version, sealed FROM journal WHERE day = ? AND waiting = 0 AND (? IS NULL OR seq < ?) ORDER BY seq DESC LIMIT ?",
        day,
        before ?? null,
        before ?? null,
        Math.min(limit, MAX_JOURNAL_PAGE_ENTRIES) + 1,
      )
      .toArray();
    const wanted = Math.min(limit, MAX_JOURNAL_PAGE_ENTRIES);
    const read = rows.slice(0, wanted).flatMap((row) => this.#entry(row) ?? []);
    const fit = fitPage(read, wanted);
    return { entries: fit.kept, more: fit.rest || rows.length > wanted };
  }

  async notableEntries(day: string, limit: number): Promise<readonly JournalEntry[]> {
    if (!this.#records.sealer.unlocked) {
      throw new SealedStoreLocked();
    }
    const rows = this.#records.sql
      .exec("SELECT seq, at, day, record, version, sealed FROM journal WHERE day = ? AND notable = 1 AND waiting = 0 ORDER BY seq LIMIT ?", day, limit)
      .toArray();
    return rows.flatMap((row) => this.#entry(row) ?? []);
  }

  async isEmpty(): Promise<boolean> {
    return this.#records.sql.exec("SELECT 1 FROM journal LIMIT 1").toArray().length === 0;
  }

  async prune(now: number): Promise<number> {
    const { sql, storage } = this.#records;
    const cutoff = retentionCutoff(now);
    return storage.transactionSync(() => {
      // A record whose put is in a changeset already made waits for the next pass: that body may be applied, and the delete would race it.
      const inFlight = (record: string) =>
        `NOT EXISTS (SELECT 1 FROM outbox WHERE op = 'put' AND scope = 'core' AND kind = ? AND record = ${record} AND batch IS NOT NULL)`;
      const gone = sql
        .exec(`SELECT seq, record, version, waiting FROM journal WHERE day < ? AND ${inFlight("journal.record")}`, cutoff, recordKinds.journalEntry)
        .toArray();
      for (const row of gone) {
        sql.exec("DELETE FROM journal WHERE seq = ?", integer(row.seq));
        if (row.waiting === 0) {
          this.#records.forget(journalEntryContext(string(row.record), integer(row.version)));
        }
      }
      // A day's summary goes with the last of its entries.
      const days = sql
        .exec(
          `SELECT day FROM journal_days WHERE (day < ? OR day NOT IN (SELECT day FROM journal)) AND ${inFlight("journal_days.record")}`,
          cutoff,
          recordKinds.journalDay,
        )
        .toArray();
      for (const row of days) {
        forgetDaySummary(this.#records, string(row.day));
      }
      return gone.length;
    });
  }

  /**
   * Makes the backend hold a day's summary as this store does, after a refusal: when the backend holds `held` as the record's newest version
   * instead of what a change sent expected, or refused the change. Every change of the record leaves the outbox. A summary this store keeps
   * is sealed again, as it is, under the version after `held`, and queued (set apart when `apart`); one it let go of is deleted there, unless
   * nothing is left to delete (`ended`, or a record never written). One that can't be opened stays as it was, apart. Runs in the caller's
   * transaction; throws without a key, changing nothing.
   */
  #resettleDay(record: string, held: number, how: { readonly apart: boolean; readonly ended: boolean }): boolean {
    const { sql, sealer } = this.#records;
    const changes = "scope = 'core' AND kind = ? AND record = ?";
    const row = sql.exec("SELECT version, sealed FROM journal_days WHERE record = ?", record).toArray()[0];
    if (row === undefined) {
      sql.exec(`DELETE FROM outbox WHERE ${changes}`, recordKinds.journalDay, record);
      if (held === 0 || how.ended) {
        return false;
      }
      this.#queueDay("delete", journalDayContext(record, held + 1), undefined, how.apart);
      return true;
    }
    let kept: Uint8Array;
    try {
      // What is sealed is taken as it is, padding and all: the backend is to hold what this store holds.
      kept = sealer.open(journalDayContext(record, integer(row.version)), blob(row.sealed));
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        throw error;
      }
      sql.exec(
        `DELETE FROM outbox WHERE ${changes} AND id < (SELECT max(id) FROM outbox WHERE ${changes})`,
        recordKinds.journalDay,
        record,
        recordKinds.journalDay,
        record,
      );
      sql.exec(`UPDATE outbox SET batch = NULL, retaken = 0, apart = 1 WHERE ${changes}`, recordKinds.journalDay, record);
      this.#records.log("journal.unread", { what: "day" });
      return true;
    }
    const ctx = journalDayContext(record, held + 1);
    const sealed = sealer.seal(ctx, kept);
    sql.exec(`DELETE FROM outbox WHERE ${changes}`, recordKinds.journalDay, record);
    sql.exec("UPDATE journal_days SET sealed = ?, version = ? WHERE record = ?", buffer(sealed), ctx.version, record);
    this.#queueDay("put", ctx, sealed, how.apart);
    return true;
  }

  #queueDay(op: "put" | "delete", ctx: RecordContext, envelope: Uint8Array | undefined, apart: boolean): void {
    this.#records.sql.exec(
      "INSERT INTO outbox (op, scope, kind, record, version, envelope, apart) VALUES (?, ?, ?, ?, ?, ?, ?)",
      op,
      ctx.scope,
      ctx.kind,
      ctx.id,
      ctx.version,
      buffer(envelope ?? new Uint8Array()),
      apart ? 1 : 0,
    );
  }

  /**
   * Seals again, authenticated, each entry that waits, and hands it to the outbox. Returns how many still wait: none, unless the keys held
   * don't open the epoch one waits under.
   */
  sealWaiting(): number {
    const { storage, sql, sealer } = this.#records;
    if (!sealer.unlocked) {
      return this.#countWaiting();
    }
    for (const row of sql.exec("SELECT seq, record, sealed FROM journal WHERE waiting = 1 ORDER BY seq").toArray()) {
      const ctx = journalEntryContext(string(row.record));
      const resealed = sealer.sealWaiting(ctx, blob(row.sealed));
      if (!resealed.ok) {
        this.#records.log("journal.waiting", { code: resealed.code });
        continue;
      }
      storage.transactionSync(() => {
        sql.exec("UPDATE journal SET sealed = ?, waiting = 0 WHERE seq = ? AND waiting = 1", buffer(resealed.envelope), integer(row.seq));
        this.#records.send(ctx, resealed.envelope);
      });
    }
    return this.#countWaiting();
  }

  /**
   * Puts back what a history read from the backend holds, into the caller's step: each entry and summary with the record, version and envelope
   * it was read from, which are the backend's already, so none goes to the outbox. New entries carry on from above the highest restored.
   */
  readBack(entries: readonly RestoredJournalEntry[], days: readonly RestoredJournalDay[], listed: number): void {
    const { sql, storage } = this.#records;
    let highest = Math.max(listed, 0);
    // Entries written here before the history came back (a run without keys, say) sit at numbers the restored entries hold: they move above
    // every number the backend lists, through the negatives so no two ever meet on the way.
    const written = sql.exec("SELECT coalesce(max(seq), 0) AS top FROM journal").one();
    if (integer(written.top) > 0 && (entries.length > 0 || listed > 0)) {
      const above = Math.max(listed, ...entries.map((entry) => entry.seq)) + JOURNAL_SEQ_MARGIN;
      sql.exec("UPDATE journal SET seq = -seq");
      sql.exec("UPDATE journal SET seq = ? - seq", above);
      highest = Math.max(highest, above + integer(written.top));
    }
    for (const entry of entries) {
      highest = Math.max(highest, entry.seq);
      sql.exec(
        "INSERT OR IGNORE INTO journal (seq, at, day, thread, notable, record, version, waiting, sealed) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)",
        entry.seq,
        entry.at,
        entry.day,
        entry.thread ?? null,
        isNotable(entry.kind) ? 1 : 0,
        entry.record,
        entry.version,
        buffer(entry.envelope),
      );
    }
    for (const day of days) {
      sql.exec(
        "INSERT OR IGNORE INTO journal_days (day, summarized_seq, summarized_at, record, version, sealed) VALUES (?, ?, ?, ?, ?, ?)",
        day.day,
        day.through,
        day.at,
        day.record,
        day.version,
        buffer(day.envelope),
      );
    }
    if (highest > 0) {
      const held = storage.kv.get(JOURNAL_SEQ_KEY);
      storage.kv.put(JOURNAL_SEQ_KEY, Math.max(typeof held === "number" ? held : 0, highest + JOURNAL_SEQ_MARGIN));
    }
  }

  /** Whether the journal holds anything: a history put back into it would give its entries' numbers to others. */
  holds(): boolean {
    return this.#records.sql.exec("SELECT 1 FROM journal LIMIT 1").toArray().length > 0;
  }

  #countWaiting(): number {
    return integer(this.#records.sql.exec("SELECT count(*) AS waiting FROM journal WHERE waiting = 1").one().waiting);
  }

  // Never given twice: the counter only goes up, and starts above any entry the table holds.
  #nextSeq(): number {
    const { storage, sql } = this.#records;
    const held = storage.kv.get(JOURNAL_SEQ_KEY);
    const latest = sql.exec("SELECT coalesce(max(seq), 0) AS seq FROM journal").one().seq;
    const seq = Math.max(typeof held === "number" ? held : 0, integer(latest)) + 1;
    storage.kv.put(JOURNAL_SEQ_KEY, seq);
    return seq;
  }

  /** The entry a row holds, or none for one that doesn't read as the entry its columns name (another's payload sealed under its record, or damage). */
  #entry(row: Row): JournalEntry | undefined {
    try {
      const entry = readEntry(integer(row.seq), this.#records.openJson(journalEntryContext(string(row.record), integer(row.version)), row.sealed));
      if (entry !== undefined && entry.day === string(row.day) && entry.at === integer(row.at)) {
        return entry;
      }
    } catch (error) {
      if (wantsKey(error)) {
        throw error;
      }
    }
    this.#records.log("journal.unread", { what: "entry" });
    return undefined;
  }

  /** The version a summary's next write takes: one still waiting unsent goes, and the new one takes its place; otherwise the version after. */
  #next(record: string, version: number | undefined): { readonly version: number; readonly apart: boolean } {
    const waiting = this.#records.sql
      .exec("DELETE FROM outbox WHERE scope = 'core' AND kind = ? AND record = ? AND batch IS NULL RETURNING version, apart", recordKinds.journalDay, record)
      .toArray();
    if (waiting.length > 0) {
      return { version: Math.min(...waiting.map((change) => integer(change.version))), apart: waiting.some((change) => change.apart === 1) };
    }
    return { version: version === undefined ? 1 : version + 1, apart: false };
  }
}

/**
 * The changes the backend hasn't taken yet, oldest first in each lane (`OutboxLane`), and the one changeset a lane made from them that waits for its answer. A lane waits
 * for its own intent and holds up no other; a row that can't be read is set aside and holds up nothing (`UNREADABLE`). A change set apart
 * (a note's, the setting's or an erasure's, after a refusal that wasn't about its version) goes in a changeset of its own, after everything
 * else, so whatever refused it can't hold up or take down another record's change. The deletes of erased messages are the one exception:
 * set apart by a refusal for good, they go after everything else too, but together, as many as a changeset carries and with nothing else,
 * so a long thread refused once costs a changeset a hundred messages and not one each (each is an entry in the person's Unlock Log, of
 * which a day has a cap: backend API spec, rule 80). A delete holds no envelope, so nothing of one delete but its version can refuse the
 * others, and the backend names that one (rule 40); a delete so named goes alone from then on, and so does each delete of a changeset of
 * them that is refused whole again.
 */
export class Outbox {
  readonly #storage: DurableObjectStorage;
  #sealer: Sealer | undefined;
  /** How many changes were set aside since `setAside` last said. */
  #aside = 0;
  /** How often keys came or went since the store was opened, and that count when each lane's `OUT_OF_REACH` puts were last tried. */
  #keysMoved = 0;
  readonly #reached = new Map<OutboxLane, number>();
  /**
   * The changes of desks' records refused for their version and made again since the store was opened, by id (never reused), the one refused last at the end. Refused once, a
   * change goes again where it stood. Refused again it is late: it goes alone, after everything else its lane holds, and from its third refusal not before `until`, which holds
   * up nothing but its own record. A late change is its record's oldest, so nothing of the record is to go ahead of it: a changeset takes the oldest, and a delete takes out
   * every put before it, sent or not (`Records.forget`).
   */
  readonly #madeAgain = new Map<number, { readonly refusals: number; readonly until: number }>();
  readonly #notes: Resettler;
  readonly #pages: Resettler;
  readonly #sources: Resettler;
  readonly #bodies: Resettler;
  readonly #keeping: Resettler;
  readonly #autonomy: Resettler;
  readonly #erased: { readonly erasures: Resettler; readonly deletes: Resettler };
  readonly #brief: Resettler;
  readonly #stickers: Resettler;
  readonly #todos: Resettler;
  readonly #journalDays: Resettler;
  readonly #journalItems: Resettler;
  readonly #records: Pick<Records, "remakers" | "send">;

  constructor(
    storage: DurableObjectStorage,
    kept: { readonly notes: Resettler; readonly pages: Resettler; readonly sources: Resettler; readonly bodies: Resettler },
    settings: { readonly keeping: Resettler; readonly autonomy: Resettler },
    erased: { readonly erasures: Resettler; readonly deletes: Resettler },
    brief: Resettler,
    stickers: Resettler,
    todos: Resettler,
    journalDays: Resettler,
    journalItems: Resettler,
    records: Pick<Records, "remakers" | "send">,
  ) {
    this.#storage = storage;
    this.#notes = kept.notes;
    this.#pages = kept.pages;
    this.#sources = kept.sources;
    this.#bodies = kept.bodies;
    this.#keeping = settings.keeping;
    this.#autonomy = settings.autonomy;
    this.#erased = erased;
    this.#brief = brief;
    this.#stickers = stickers;
    this.#todos = todos;
    this.#journalDays = journalDays;
    this.#journalItems = journalItems;
    this.#records = records;
  }

  /**
   * The store was opened, over `sealer`: what an earlier version couldn't read as a change and this one can waits again where it stood, and what waits under a scope no lane
   * here has (a row of a later version's, since none is queued by this one) is set aside.
   */
  opened(sealer: Sealer): void {
    this.#sealer = sealer;
    sealer.onKeysChanged?.(() => {
      this.#keysMoved += 1;
    });
    const { sql } = this.#storage;
    for (const row of sql.exec(`SELECT ${OUTBOX_COLUMNS} FROM outbox WHERE parked_at = ?`, UNREADABLE).toArray()) {
      if (readChange(row) !== undefined) {
        sql.exec("UPDATE outbox SET parked_at = NULL WHERE id = ?", integer(row.id));
      }
    }
    const known = outboxLanes().map(inLane).join(" OR ");
    this.#aside += sql.exec(`UPDATE outbox SET parked_at = ? WHERE parked_at IS NULL AND NOT (${known}) RETURNING id`, UNREADABLE).toArray().length;
  }

  /**
   * Seals again a lane's puts no key held opened (`OUT_OF_REACH`), as they are and at their versions, once for each time keys came: those that open now wait again where they
   * stood, and the others stay aside, not reported again.
   */
  reach(lane: OutboxLane): void {
    if (this.#reached.get(lane) === this.#keysMoved) {
      return;
    }
    this.#reached.set(lane, this.#keysMoved);
    const { sql } = this.#storage;
    for (const { id } of sql.exec(`SELECT id FROM outbox WHERE parked_at = ? AND ${inLane(lane)} ORDER BY id`, OUT_OF_REACH).toArray()) {
      const change = outboxChange(sql.exec(`SELECT ${OUTBOX_COLUMNS} FROM outbox WHERE id = ?`, id).one());
      const sealed = this.#resealedOrLocked(change);
      if (sealed.ok || sealed.code === "current") {
        sql.exec("UPDATE outbox SET envelope = ?, parked_at = NULL WHERE id = ?", buffer(sealed.ok ? sealed.envelope : change.envelope), id);
      }
    }
  }

  #resealedOrLocked(change: OutboxChange): Resealed {
    try {
      return this.#resealed(change);
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return { ok: false, code: "no_keys" };
      }
      throw error;
    }
  }

  /** A put sealed again to its scope's current epoch, or why not: `current` for one that is. Throws without a key that seals to that epoch. */
  #resealed({ scope, kind, record, version, envelope }: OutboxChange): Resealed {
    return this.#sealer?.reseal?.({ use: "record", scope, kind, id: record, version }, envelope) ?? { ok: false, code: "current" };
  }

  /**
   * What makes a change of this kind right again after a refusal, for the kinds whose changes are never dropped; undefined for any other.
   * `row` holds the change's `op`, `scope` and `kind`: of a message's changes only the delete is an erasure's, and its put may be dropped.
   */
  #keeper(row: Row): Resettler | undefined {
    if (isNote(row)) {
      return this.#notes;
    }
    if (isPage(row)) {
      return this.#pages;
    }
    if (isSource(row)) {
      return this.#sources;
    }
    // A deleted body's delete is never dropped: it would leave the backend the words the person deleted.
    if (isBody(row)) {
      return this.#bodies;
    }
    if (isKeeping(row)) {
      return this.#keeping;
    }
    if (isBrief(row)) {
      return this.#brief;
    }
    // The autonomy level, for the same reason as the setting: one that never arrived would, after a storage is lost and read back, loosen
    // a person's conservative to the level before it (client protocol, rule 233).
    if (isAutonomy(row)) {
      return this.#autonomy;
    }
    if (isStickers(row)) {
      return this.#stickers;
    }
    if (isTodos(row)) {
      return this.#todos;
    }
    // A day's summary of the journal is kept right the way the sticker book is: it holds the person's words, and is replaced and deleted.
    if (isJournalDayRecord(row)) {
      return this.#journalDays;
    }
    // The Journal's items and period summaries are replaced and deleted the same way, and hold the person's words, which an erasure takes back.
    if (isJournalItemRecord(row)) {
      return this.#journalItems;
    }
    if (isErasure(row)) {
      return this.#erased.erasures;
    }
    return isErasedMessage(row) ? this.#erased.deletes : undefined;
  }

  /** How many changes wait, in a batch or not, parked ones included: none is dropped for want of room, so this is what the backend still lacks. */
  size(): number {
    return integer(this.#storage.sql.exec("SELECT count(*) AS size FROM outbox").one().size);
  }

  /** How many changes of a lane can be sent once its intent is held: those not parked or set aside. */
  pending(lane: OutboxLane = "session"): number {
    return integer(this.#storage.sql.exec(`SELECT count(*) AS size FROM outbox WHERE ${sendable(lane)}`).one().size);
  }

  /**
   * Whether a move to another place needn't wait for the outbox: nothing waits in a lane that `sends` now. What waits for an intent, or is set aside, goes along in the
   * package and is sent from there.
   */
  emptyFor(sends: (lane: OutboxLane) => boolean): boolean {
    const waiting = (lane: OutboxLane) =>
      this.#storage.sql.exec(`SELECT 1 FROM outbox WHERE (parked_at IS NULL OR parked_at < ?) AND ${inLane(lane)} LIMIT 1`, OUT_OF_REACH).toArray().length > 0;
    return outboxLanes().every((lane) => !sends(lane) || !waiting(lane));
  }

  /** When the first of a lane's late changes (`#madeAgain`) may go again; undefined when none can be sent, one parked or set aside included. */
  due(lane: OutboxLane): number | undefined {
    const waits = (id: number) => this.#storage.sql.exec(`SELECT 1 FROM outbox WHERE id = ? AND ${sendable(lane)}`, id).toArray().length > 0;
    const times = [...this.#madeAgain].flatMap(([id, { refusals, until }]) => (refusals > 1 && waits(id) ? [until] : []));
    return times.length === 0 ? undefined : Math.min(...times);
  }

  /** How many changes are parked, out of the send queue until room is offered again (`unpark`). */
  parked(): number {
    return integer(this.#storage.sql.exec("SELECT count(*) AS size FROM outbox WHERE parked_at < ?", OUT_OF_REACH).one().size);
  }

  /** When the change parked longest ago was parked; undefined when none is. */
  parkedSince(): number | undefined {
    const { oldest } = this.#storage.sql.exec("SELECT min(parked_at) AS oldest FROM outbox WHERE parked_at < ?", OUT_OF_REACH).one();
    return oldest === null ? undefined : integer(oldest);
  }

  /** How many changes were set aside since it last said, for the one report each is given. */
  setAside(): number {
    const aside = this.#aside;
    this.#aside = 0;
    return aside;
  }

  #park(row: Row, mark: number): void {
    this.#storage.sql.exec("UPDATE outbox SET parked_at = ? WHERE id = ?", mark, integer(row.id));
    this.#aside += 1;
  }

  /**
   * Offers the parked changes to the send queue again: those parked at least `minAgeMs` ago, at `now`. Called when room may have returned (the daily look at the
   * storage, a delete or Clear, a balance that carries more), and it sends nothing itself. Answers how many were offered.
   */
  unpark(minAgeMs: number, now: number = Date.now()): number {
    const { sql } = this.#storage;
    const offered = integer(sql.exec("SELECT count(*) AS size FROM outbox WHERE parked_at IS NOT NULL AND parked_at <= ?", now - minAgeMs).one().size);
    if (offered > 0) {
      sql.exec("UPDATE outbox SET parked_at = NULL WHERE parked_at IS NOT NULL AND parked_at <= ?", now - minAgeMs);
    }
    return offered;
  }

  /** The changeset a lane made earlier and that is not yet answered, if one is. One left with no change of its own is the session's, as every one was before there were lanes. */
  batch(lane: OutboxLane = "session"): OutboxBatch | undefined {
    const carries = (condition: string) => `EXISTS (SELECT 1 FROM outbox WHERE batch = outbox_batches.id AND ${condition})`;
    const own = lane === "session" ? `NOT ${carries(`NOT (${inLane(lane)})`)}` : carries(inLane(lane));
    const row = this.#storage.sql.exec(`SELECT id, body FROM outbox_batches WHERE ${own} LIMIT 1`).toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    const id = string(row.id);
    const changes = this.#storage.sql
      .exec("SELECT id FROM outbox WHERE batch = ? ORDER BY id", id)
      .toArray()
      .map((change) => integer(change.id));
    return { id, body: blob(row.body), changes };
  }

  /**
   * Whether the changeset carries a change no refusal drops: a note's, a page's, the setting's for what your Sylo keeps, the brief's, the
   * autonomy level's, the sticker book's, an erasure's record, or the delete of a message an erasure took out.
   */
  holdsKept(id: string): boolean {
    return this.#storage.sql
      .exec("SELECT op, scope, kind FROM outbox WHERE batch = ?", id)
      .toArray()
      .some((row) => this.#keeper(row) !== undefined);
  }

  /**
   * Whether the changeset's body was made again since `batch` was read: a note it carries was corrected, removed or put back meanwhile, or
   * the thread of a message it carried was erased.
   */
  remade(batch: OutboxBatch): boolean {
    const kept = this.#storage.sql.exec("SELECT body FROM outbox_batches WHERE id = ?", batch.id).toArray()[0];
    if (kept === undefined) {
      return false;
    }
    const body = blob(kept.body);
    return body.length !== batch.body.length || body.some((byte, index) => byte !== batch.body[index]);
  }

  /**
   * Whether the changeset's body was ever made again: a put of it holds what a note became after the changeset was first sent, or an
   * erased message's put was taken out of it.
   */
  retaken(id: string): boolean {
    const { sql } = this.#storage;
    return (
      sql.exec("SELECT 1 FROM outbox_batches WHERE id = ? AND remade = 1", id).toArray().length > 0 ||
      sql.exec("SELECT 1 FROM outbox WHERE batch = ? AND retaken = 1 LIMIT 1", id).toArray().length > 0
    );
  }

  /**
   * The backend applied the changeset with a body from before it was made again, and can apply no other under its key (backend API spec, rule
   * 39): each of its changes is taken as it is here, all but those marked `retaken`. A note's, a page's or the brief's put so marked wrote its earlier
   * words under its version: it is sealed again as it is now, under the version after, and queued, or its delete is. An erasure's record so
   * marked took the place of an erased message's put (`Records.remake`): the body before held no change of it, so it waits again as it
   * is. That body did write the erased message, whose delete `Records.forget` queued after. Throws without a key to seal a note again,
   * changing nothing.
   */
  overtaken(id: string): Refused {
    return this.#storage.transactionSync(() => {
      const { sql } = this.#storage;
      const stale = sql.exec("SELECT id, op, scope, kind, record, version FROM outbox WHERE batch = ? AND retaken = 1 ORDER BY id", id).toArray();
      const kept = stale.filter((row) => {
        // A desk's record's delete that took the place of its put (`Records.dropCopy`): the body before wrote that record, so its delete waits again too.
        if (isErasure(row) || (row.op === "delete" && this.#keeper(row) === undefined)) {
          sql.exec("UPDATE outbox SET batch = NULL, retaken = 0 WHERE id = ?", integer(row.id));
          return true;
        }
        return this.#keeper(row)?.resettle(string(row.record), integer(row.version), { apart: false, ended: false }, string(row.kind)) === true;
      });
      sql.exec("DELETE FROM outbox WHERE batch = ?", id);
      this.#release(id);
      return { dropped: 0, kept: kept.length, again: false };
    });
  }

  /**
   * The oldest changes of a lane not in a batch, at most `limit` of them and `maxBytes` of envelopes, and at least one when any wait. Once only changes
   * set apart wait, the oldest of them alone, unless it is an erased message's delete that may go with others (`together`): then the
   * oldest such deletes, and nothing else. After all of those, the changes refused for their version again and again whose time has come at
   * `now` (`#madeAgain`), one alone and each in its turn; a later change of such a record waits behind it.
   */
  next(limit: number, maxBytes: number, lane: OutboxLane = "session", now: number = Date.now()): OutboxChange[] {
    const changes: OutboxChange[] = [];
    let bytes = 0;
    const seen = new Set<string>();
    let unread = 0;
    for (const row of this.#turn(limit, lane, now)) {
      const change = readChange(row);
      if (change === undefined) {
        // Set aside where it stands: what is behind it doesn't wait for a version that can read it.
        this.#park(row, UNREADABLE);
        unread += 1;
        continue;
      }
      const address = `${change.scope}/${change.kind}/${change.record}`;
      // A note's, a page's or the brief's put is counted with the room what it becomes may need in its place (`NOTE_ROOM`, `PAGE_ROOM`,
      // `BRIEF_ROOM`).
      const size = change.op === "put" ? Math.max(change.envelope.length, roomOf(row)) : change.envelope.length;
      // A changeset changes each record once, so a later version of one already taken waits for the next.
      if (changes.length >= limit || (changes.length > 0 && bytes + size > maxBytes) || seen.has(address)) {
        break;
      }
      seen.add(address);
      bytes += size;
      changes.push(change);
    }
    return changes.length === 0 && unread > 0 ? this.next(limit, maxBytes, lane, now) : changes;
  }

  /** The rows whose turn it is in a lane, as `next` orders them: at most `limit`. */
  #turn(limit: number, lane: OutboxLane, now: number): Row[] {
    const every = `SELECT ${OUTBOX_COLUMNS}, together FROM outbox WHERE batch IS NULL AND ${sendable(lane)}`;
    const late = [...this.#madeAgain].filter(([, { refusals }]) => refusals > 1);
    const behind = `SELECT scope, kind, record FROM outbox WHERE id IN (${late.map(([id]) => id).join(", ")})`;
    const waiting = late.length === 0 ? every : `${every} AND (scope, kind, record) NOT IN (${behind})`;
    // As many rows as a changeset may carry, not all that wait: what weeks without a send left is more than memory should hold at each changeset.
    const ordinary = this.#storage.sql.exec(`${waiting} AND apart = 0 ORDER BY id LIMIT ?`, limit).toArray();
    if (ordinary.length > 0) {
      return ordinary;
    }
    const apart = this.#apart(waiting, limit);
    const ready = late.flatMap(([id, { until }]) => (until <= now ? [id] : []));
    return apart.length > 0 ? apart : this.#late(every, ready);
  }

  /** Of the changes set apart, when no other waits: the oldest, alone, or with it the other deletes of erased messages that may go together. */
  #apart(waiting: string, limit: number): Row[] {
    const { sql } = this.#storage;
    const oldest = sql.exec(`${waiting} ORDER BY id LIMIT 1`).toArray();
    // Only a delete is ever marked: it is asked of the row here all the same, so no put is sent beside another record's change by a mark.
    const shared = oldest[0]?.together === 1 && oldest[0].op === "delete";
    return shared ? sql.exec(`${waiting} AND together = 1 AND op = 'delete' ORDER BY id LIMIT ?`, limit).toArray() : oldest;
  }

  /** Of the late changes that may go, by their ids: the one refused longest ago that waits. */
  #late(waiting: string, ids: readonly number[]): Row[] {
    for (const id of ids) {
      const row = this.#storage.sql.exec(`${waiting} AND id = ?`, id).toArray();
      if (row.length > 0) {
        return row;
      }
    }
    return [];
  }

  /** Keeps a changeset's key and body with the changes it carries, before it is first sent. */
  hold(id: string, body: Uint8Array, changes: readonly number[]): void {
    this.#storage.transactionSync(() => {
      this.#storage.sql.exec("INSERT INTO outbox_batches (id, body) VALUES (?, ?)", id, buffer(body));
      for (const change of changes) {
        this.#storage.sql.exec("UPDATE outbox SET batch = ? WHERE id = ?", id, change);
      }
    });
  }

  /**
   * The backend refused the changeset for the changes `conflicts` names, by their ids here, each with the newest version the backend holds of
   * its record (backend API spec, rule 40). A note's is queued again as the note is now, under the version after that one, unless it was a
   * delete whose version did follow: then nothing is left there to delete, and it ends. The setting's is queued again the same way, and so
   * are an erasure's record and the delete of a message it took out, which ends too when the backend never held the message; those two
   * are set apart as they are queued again, each alone, so one the backend names at every try holds up nothing else and is asked once a
   * try. Any other kind's delete is made again after the version the backend holds, and its put by the desk that keeps it (`RecordCopies.remakes`)
   * or, where none does, leaves the outbox; the changeset's other changes wait for one of their own. Throws without a key to seal a
   * note, the setting or an erasure again, changing nothing.
   */
  conflicted(id: string, conflicts: readonly { readonly change: number; readonly version: number }[], now: number = Date.now()): Refused {
    return this.#storage.transactionSync(() => {
      const became = conflicts.map((conflict) => this.#conflict(id, conflict.change, conflict.version, now));
      this.#release(id);
      const kept = became.filter((one) => one === "kept" || one === "again").length;
      return { dropped: became.filter((one) => one === "dropped").length, kept, again: became.includes("again") };
    });
  }

  /** One conflicting change of a changeset: `dropped`, `kept` (one never dropped, queued again), `again` (and it was sent apart before), or no change of it. */
  #conflict(id: string, change: number, held: number, now: number): "dropped" | "kept" | "again" | undefined {
    const { sql } = this.#storage;
    const row = sql.exec("SELECT op, scope, kind, record, version, apart, together FROM outbox WHERE id = ? AND batch = ?", change, id).toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    const keeper = this.#keeper(row);
    const follows = integer(row.version) === held + 1;
    if (keeper === undefined) {
      return this.#conflictOfDesk(change, row, follows ? undefined : held, now);
    }
    // A put whose version followed can't conflict (rule 38): a backend that says so is asked again apart, and later, not at once. An
    // erasure's change is asked again apart whatever the answer: made again beside the others, one the backend names at every try (the
    // record moving on each time, or an answer that isn't true) would have each changeset it rides in refused, and the erasure's other
    // changes with it, try after try with no wait between them.
    const apart = isErasure(row) || isErasedMessage(row) || (row.op === "put" && follows);
    if (!keeper.resettle(string(row.record), held, { apart, ended: row.op === "delete" && follows }, string(row.kind))) {
      return "dropped";
    }
    // A change left as it was (the setting's, when what is kept can't be opened to be sealed again) would conflict again at once.
    const asItWas = sql.exec("SELECT 1 FROM outbox WHERE id = ?", change).toArray().length > 0;
    // Named again though it went alone: the send waits. Named among the deletes that went together, it only leaves them, and they go on.
    const alone = row.apart === 1 && row.together === 0;
    return (apart || asItWas) && alone ? "again" : "kept";
  }

  /** One conflicting change of a kind no part of this store keeps: made again (`#remade`), it goes at once, then after the rest, then when its own wait is over (`#madeAgain`). */
  #conflictOfDesk(change: number, row: Row, held: number | undefined, now: number): "dropped" | "kept" {
    const refusals = (this.#madeAgain.get(change)?.refusals ?? 0) + 1;
    this.#madeAgain.delete(change);
    const made = this.#remade(change, row, held);
    if (made === undefined) {
      return "dropped";
    }
    this.#madeAgain.set(made, { refusals, until: refusals > 2 ? now + outboxRetryMs(refusals - 2) : 0 });
    return "kept";
  }

  /**
   * A change of a kind no part of this store keeps, whose version didn't follow `held`, the one the backend has; undefined for one that did and was refused all the same, which
   * ends. A delete is made again after it, where it stands: the put it was to follow never arrived, and the version before that is still there. A put is made again by the desk
   * that keeps the record, if one does. Answers the id it waits under, or undefined when it is dropped.
   */
  #remade(change: number, row: Row, held: number | undefined): number | undefined {
    const { sql } = this.#storage;
    if (row.op === "delete" && held !== undefined && held > 0) {
      sql.exec("UPDATE outbox SET version = ?, batch = NULL, retaken = 0 WHERE id = ?", held + 1, change);
      return change;
    }
    const made =
      row.op === "put" && held !== undefined ? this.#records.remakers.get(`${string(row.scope)}/${string(row.kind)}`)?.(string(row.record), held) : undefined;
    sql.exec("DELETE FROM outbox WHERE id = ?", change);
    if (made === undefined) {
      return undefined;
    }
    // The record as it is now: what waited of it is in this one.
    sql.exec("DELETE FROM outbox WHERE op = 'put' AND scope = ? AND kind = ? AND record = ? AND batch IS NULL", row.scope, row.kind, row.record);
    return this.#records.send(made.ctx, made.envelope);
  }

  /**
   * The backend refused the changeset for good, applying none of it. A note's change is never dropped for that, nor the setting's, nor an
   * erasure's: the note, the setting or the erasure's record as it is now is sealed again, under the version the change had and the epoch
   * that is current, and set apart, and so is the delete of a message an erasure took out, as it was. Those deletes go on together, in
   * changesets of their own kind; refused again there, each goes alone, unless `code`, the refusal's, is one that is about no delete of
   * the changeset (`WHOLE`): then the changeset's deletes stay together and wait for the next try. Every other kind's change leaves the
   * outbox, as the whole changeset does when it carries none of those, but for `wrong_epoch`: an epoch's turn drops nothing, and it waits
   * where it stands. Throws without a key to seal one again, changing nothing.
   */
  refuse(id: string, code?: string): Refused {
    return this.#storage.transactionSync(() => {
      const { sql } = this.#storage;
      // The plan's room is gone: what fills the Drive waits, parked, and nothing else is touched (a changeset of nothing else is refused for another reason, below).
      const forRoom = code === "quota_exceeded" ? this.#refusedForRoom(id) : undefined;
      if (forRoom !== undefined) {
        return forRoom;
      }
      const forEpoch = code === "wrong_epoch" ? this.#refusedForEpoch(id) : undefined;
      if (forEpoch !== undefined) {
        return forEpoch;
      }
      const rows = sql.exec("SELECT id, op, scope, kind, record, version, apart, retaken, together FROM outbox WHERE batch = ? ORDER BY id", id).toArray();
      // A changeset of nothing but the deletes that go together, refused for the day's cap or for the intent: no delete of it is the
      // cause, so taking it apart would isolate nothing and only cost a changeset a delete once the backend takes them again. Its
      // deletes stay as they are, where they stand, under a new key at the next try, and the send waits.
      if (code !== undefined && WHOLE.includes(code) && rows.length > 0 && rows.every((row) => row.together === 1 && isErasedMessage(row))) {
        this.#release(id);
        return { dropped: 0, kept: rows.length, again: true };
      }
      // Nothing of the changeset applied, so each record still holds the version before its change's. All but a note's, a page's or the brief's put made
      // again since the changeset was first sent: a refusal that came before the backend looked for its key (rule 10) doesn't say the first body never
      // applied, so that record is taken to hold the put's version, and a conflict says so if it doesn't. An erasure's record marked the
      // same way was in no body before (`Records.remake`), so nothing of it applied either way.
      const held = (row: Row) => integer(row.version) - (row.retaken === 1 && (isNote(row) || isPage(row) || isSource(row) || isBrief(row)) ? 0 : 1);
      // An erased message's delete may go with the others set apart once: one that was apart already, alone or among others, goes alone.
      const how = (row: Row) => ({ apart: true, ended: false, together: row.apart === 0 });
      let parked = 0;
      let unturned = 0;
      const kept = rows.filter((row) => {
        // One of the deletes that went together goes alone where it stands, ahead of the changesets of such deletes still to be tried:
        // while the refusal lasts, each try asks one delete of this changeset, and the others stay whole. Queued again behind them, it
        // would leave the next changeset to be tried, refused and taken apart at the next try, and so each of them, a try apiece.
        if (row.together === 1 && isErasedMessage(row)) {
          sql.exec("UPDATE outbox SET batch = NULL, together = 0 WHERE id = ?", integer(row.id));
          return true;
        }
        const keeper = this.#keeper(row);
        // Nothing is dropped for storage: a change no keeper makes right again (a message's put) that the records' sub-cap or the day's cap of log entries refused is
        // parked, out of the send queue, and offered again with the rest (`unpark`).
        if (keeper === undefined && code === "quota_exceeded") {
          sql.exec("UPDATE outbox SET batch = NULL, retaken = 0, parked_at = ? WHERE id = ?", Date.now(), integer(row.id));
          parked += 1;
          return false;
        }
        // Its scope's epoch turned and the chain held here doesn't say so: it waits where it stands, for a chain that does.
        if (keeper === undefined && code === "wrong_epoch") {
          sql.exec("UPDATE outbox SET batch = NULL, retaken = 0 WHERE id = ?", integer(row.id));
          unturned += 1;
          return false;
        }
        return keeper?.resettle(string(row.record), held(row), how(row), string(row.kind)) === true;
      });
      sql.exec("DELETE FROM outbox WHERE batch = ?", id);
      this.#release(id);
      return {
        dropped: rows.length - kept.length - parked - unturned,
        kept: kept.length + unturned,
        again: unturned > 0 || (kept.length > 0 && rows.every((row) => row.apart === 1)),
        ...(code === "quota_exceeded" ? { parked } : {}),
      };
    });
  }

  /**
   * The backend refused the changeset `quota_exceeded` while it carries a put that fills the Drive (`isFillingRecord`), which is the plan's room: nothing is
   * dropped. What fills the Drive is parked, out of the send queue, so it holds nothing behind it, and is offered again when room may have returned (`unpark`);
   * every other change of the changeset is let go as it was and goes again at once, which the backend takes while only the plan's room is gone (rule 39.6).
   * Undefined for a changeset that carries none: that refusal is the records' sub-cap or the day's cap of log entries, which `refuse` handles with the rest.
   */
  #refusedForRoom(id: string): Refused | undefined {
    const { sql } = this.#storage;
    const rows = sql.exec("SELECT id, op, scope, kind FROM outbox WHERE batch = ? ORDER BY id", id).toArray();
    // A delete never grows what the user holds (rule 39.6), so it is not what the plan's room refused, and it is what frees the room: it goes again with the rest.
    const filling = rows.filter((row) => row.op === "put" && isFillingRecord(string(row.scope), string(row.kind)));
    if (filling.length === 0) {
      return undefined;
    }
    const now = Date.now();
    for (const row of filling) {
      sql.exec("UPDATE outbox SET parked_at = ? WHERE id = ?", now, integer(row.id));
    }
    this.#release(id);
    return { dropped: 0, kept: rows.length - filling.length, again: false, parked: filling.length };
  }

  /**
   * The backend refused the changeset `wrong_epoch`: a put of it was sealed before its scope's epoch turned, having waited past the turn (backend API spec, rule 33). Nothing is
   * dropped: each such put is sealed again as it is, at its version, to the current epoch, and the changeset's changes go again where they stand. One no key held opens is set
   * aside, or for a kind that is never dropped goes apart, to be made again from what is kept. Undefined when every put is of the current epoch as far as is known here, which
   * says that the turn isn't: that refusal is `refuse`'s, which drops nothing for it either.
   */
  #refusedForEpoch(id: string): Refused | undefined {
    const { sql } = this.#storage;
    const rows = sql.exec(`SELECT ${OUTBOX_COLUMNS}, apart FROM outbox WHERE batch = ? ORDER BY id`, id).toArray();
    let aside = 0;
    let moved = 0;
    for (const row of rows) {
      const change = outboxChange(row);
      if (change.op === "delete") {
        continue;
      }
      const sealed = this.#resealed(change);
      if (sealed.ok) {
        sql.exec("UPDATE outbox SET envelope = ? WHERE id = ?", buffer(sealed.envelope), integer(row.id));
        moved += 1;
      } else if (sealed.code !== "current" && this.#keeper(row) === undefined) {
        this.#park(row, OUT_OF_REACH);
        aside += 1;
      } else if (sealed.code !== "current" && row.apart === 0) {
        sql.exec("UPDATE outbox SET apart = 1 WHERE id = ?", integer(row.id));
        moved += 1;
      }
    }
    if (aside + moved === 0) {
      return undefined;
    }
    this.#release(id);
    return { dropped: 0, kept: rows.length - aside, again: false };
  }

  /** The changeset is over: what is left of its changes waits for another. */
  #release(id: string): void {
    this.#storage.sql.exec("UPDATE outbox SET batch = NULL, retaken = 0 WHERE batch = ?", id);
    this.#storage.sql.exec("DELETE FROM outbox_batches WHERE id = ?", id);
  }

  /** The backend took the changeset: its changes leave the outbox. */
  settle(id: string): void {
    this.#storage.transactionSync(() => {
      // The documents' catalog records the backend now counts are noted before they leave the outbox (`DocsBackend`): the person's total does not show them.
      settleCatalog(this.#storage, id, recordKinds.artifact);
      for (const taken of this.#storage.sql.exec("DELETE FROM outbox WHERE batch = ? RETURNING id", id).toArray()) {
        this.#madeAgain.delete(integer(taken.id));
      }
      this.#storage.sql.exec("DELETE FROM outbox_batches WHERE id = ?", id);
    });
  }
}

/** A transcript row's head, from its columns in the clear. */
function messageHead(row: Row): MessageHead {
  const thread = optionalString(row.thread);
  return {
    seq: integer(row.seq),
    from: row.author === "sylo" ? "sylo" : "person",
    ...(thread === undefined ? {} : { thread }),
    ...(optionalString(row.run_id) === undefined ? {} : { run: true as const }),
    ...(row.author !== "sylo" && optionalString(row.card_id) !== undefined ? { card: true as const } : {}),
  };
}

function readMessage(row: Row, text: string, payload: Record<string, unknown> = {}): CommittedRecord {
  const seq = integer(row.seq);
  const at = integer(row.at);
  const runId = optionalString(row.run_id);
  const thread = optionalString(row.thread);
  if (row.author === "sylo") {
    return {
      from: "sylo",
      seq,
      at,
      text,
      messageId: string(row.message_id),
      ...(runId === undefined ? {} : { runId }),
      ...(thread === undefined ? {} : { thread }),
      // The import this message ends rides in the seal beside its words, so a message sealed before has none.
      ...(typeof payload.source === "string" ? { source: payload.source } : {}),
    };
  }
  const cardId = optionalString(row.card_id);
  // The server's own message about a paste: the source it names is in the seal beside its fixed words (client protocol, rule 453).
  const imported = typeof payload.importSource === "string" ? { importSource: payload.importSource } : {};
  const attached = attachmentsOf(payload.attachments);
  const replied = replyToOf(payload.replyTo);
  const spoken = readSpoken(payload.voice);
  // A tap's origin that reads as neither mark is read as the cautious one: it states nothing the person said.
  const tapped = payload.tapped === undefined ? {} : { tapped: payload.tapped === "own" ? ("own" as const) : ("outside" as const) };
  return {
    from: "person",
    seq,
    at,
    text,
    clientMessageId: string(row.client_message_id),
    ...(runId === undefined ? {} : { runId }),
    ...(cardId === undefined ? {} : { cardId }),
    ...(thread === undefined ? {} : { thread }),
    ...imported,
    ...attached,
    ...replied,
    ...tapped,
    // Words that came over Slack ride in the seal beside their words (`messagePayload` seals the whole record), so a message sealed before has none; a mark that reads as nothing else is not guessed.
    ...slackOf(payload),
    ...(spoken === undefined ? {} : { voice: spoken }),
  };
}

/** Whether a person's message was sealed as one that came over Slack (`PersonRecord.via`); a member that reads as nothing else is no mark. */
function slackOf(payload: Record<string, unknown>): { readonly via: "slack" } | Record<string, never> {
  return payload.via === "slack" ? { via: "slack" } : {};
}

/** The attachments a person's message was sealed with, when they read as the protocol's references; a damaged member is left out, not guessed at. */
function attachmentsOf(value: unknown): { readonly attachments: readonly AttachmentRef[] } | Record<string, never> {
  const read = messageAttachmentsSchema.safeParse(value);
  return read.success ? { attachments: read.data } : {};
}

/** The message a person's reply was sealed answering, when it reads as the protocol's `replyTo`; a damaged one is left out, not guessed at. */
function replyToOf(value: unknown): Pick<PersonRecord, "replyTo"> {
  const read = replyToSchema.safeParse(value);
  return read.success ? { replyTo: read.data } : {};
}

/** What a message's seal says of the take it was spoken as; anything else is a message that was typed. */
function readSpoken(value: unknown): { readonly ms: number; readonly clip?: string } | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const { ms, clip } = value as Record<string, unknown>;
  return typeof ms === "number" && Number.isSafeInteger(ms) && ms > 0 ? { ms, ...(typeof clip === "string" ? { clip } : {}) } : undefined;
}

/** The ids a message's row keeps, by who wrote it: the person's `clientMessageId` and card, or your Sylo's `messageId`. */
function idsOf(message: Committed): { clientMessageId: string | null; messageId: string | null; cardId: string | null } {
  return message.from === "person"
    ? { clientMessageId: message.clientMessageId, messageId: null, cardId: recordOf(message).cardId ?? null }
    : { clientMessageId: null, messageId: message.messageId, cardId: null };
}

/** A transcript made before messages carried their thread has no column for it: it gets one, empty, once. A thread is an id: no content. */
/**
 * When a document went to Trash (ms), while it is there (capability `doc_trash`): a time, never a word, kept in the clear so the 30 days pass with no key. A cache of the
 * sealed `trashed` in its words, refilled whenever they are read; NULL for every document kept before, none of which is in Trash.
 */
function addArtifactTrash(sql: SqlStorage): void {
  if (
    !sql
      .exec("PRAGMA table_info(artifacts)")
      .toArray()
      .some((column) => column.name === "trashed")
  ) {
    sql.exec("ALTER TABLE artifacts ADD COLUMN trashed INTEGER");
  }
  sql.exec("CREATE INDEX IF NOT EXISTS artifacts_by_trash ON artifacts (trashed) WHERE trashed IS NOT NULL");
}

/** Outboxes made before erasures held only puts. */
function addOutboxOp(sql: SqlStorage): void {
  if (
    !sql
      .exec("PRAGMA table_info(outbox)")
      .toArray()
      .some((column) => column.name === "op")
  ) {
    sql.exec("ALTER TABLE outbox ADD COLUMN op TEXT NOT NULL DEFAULT 'put' CHECK (op IN ('put', 'delete'))");
  }
}

/**
 * Posts of a feed made before the person could move them have no place: each gets its `at`, made unique (`backfilledPlaces`). Run at every
 * start, not once: code from before places that ran after a rollback writes posts with none, and those are given theirs at the next start.
 */
function addFeedPlaces(storage: DurableObjectStorage): void {
  const { sql } = storage;
  const columnKept = sql
    .exec("PRAGMA table_info(feed_posts)")
    .toArray()
    .some((info) => info.name === "place");
  if (columnKept && sql.exec("SELECT 1 AS missing FROM feed_posts WHERE place IS NULL LIMIT 1").toArray().length === 0) {
    return;
  }
  storage.transactionSync(() => {
    if (!columnKept) {
      sql.exec("ALTER TABLE feed_posts ADD COLUMN place INTEGER");
    }
    const rows = sql
      .exec("SELECT id, at, place FROM feed_posts")
      .toArray()
      .map((row) => ({ id: string(row.id), at: integer(row.at), place: row.place === null ? undefined : integer(row.place) }));
    for (const change of backfilledPlaces(rows)) {
      sql.exec("UPDATE feed_posts SET place = ? WHERE id = ?", change.place, change.id);
    }
  });
}

function isNote(row: Row): boolean {
  return row.scope === "core" && row.kind === recordKinds.note;
}

function isPage(row: Row): boolean {
  return row.scope === "core" && row.kind === recordKinds.page;
}

function isSource(row: Row): boolean {
  return row.scope === "core" && row.kind === recordKinds.source;
}

function isBody(row: Row): boolean {
  return row.scope === "core" && row.kind === recordKinds.sourceBody;
}

/** The room a put of this record's kind is given in a changeset: a note's, a page's or the brief's largest envelope, nothing for any other. */
function roomOf(row: Row): number {
  if (isNote(row)) {
    return NOTE_ROOM;
  }
  if (isPage(row)) {
    return PAGE_ROOM;
  }
  if (isSource(row)) {
    return SOURCE_ROOM;
  }
  return isBrief(row) ? BRIEF_ROOM : 0;
}

function isKeeping(row: Row): boolean {
  return row.scope === "core" && row.kind === recordKinds.keeping;
}

function isBrief(row: Row): boolean {
  return row.scope === "core" && row.kind === recordKinds.brief;
}

function isAutonomy(row: Row): boolean {
  return row.scope === "core" && row.kind === recordKinds.autonomy;
}

function isStickers(row: Row): boolean {
  return row.scope === "core" && row.kind === recordKinds.stickers;
}

function isTodos(row: Row): boolean {
  return row.scope === "core" && row.kind === recordKinds.todos;
}

function isErasure(row: Row): boolean {
  return row.scope === "conversation" && row.kind === recordKinds.erasure;
}

/**
 * The delete of a record that holds words the person erased or let go of, which no refusal drops: a message's, queued only by an erasure for a
 * message it took out, and a journal entry's, queued by an erasure of its thread or by retention.
 */
function isErasedMessage(row: Row): boolean {
  return (
    row.op === "delete" &&
    ((row.scope === "conversation" && row.kind === recordKinds.message) || (row.scope === "core" && row.kind === recordKinds.journalEntry))
  );
}

function isJournalDayRecord(row: Row): boolean {
  return row.scope === "core" && row.kind === recordKinds.journalDay;
}

function isJournalItemRecord(row: Row): boolean {
  return row.scope === "core" && (row.kind === recordKinds.journalItem || row.kind === recordKinds.journalPeriod);
}

const OUTBOX_COLUMNS = "id, op, scope, kind, record, version, envelope";

function outboxChange(row: Row): OutboxChange {
  return {
    id: integer(row.id),
    op: oneOf(row.op, ["put", "delete"] as const),
    scope: oneOf(row.scope, Object.keys(LANE_OF) as SealedScope[]),
    kind: string(row.kind),
    record: string(row.record),
    version: integer(row.version),
    envelope: blob(row.envelope),
  };
}

/** The change a row holds, or undefined for one this version can't read. */
function readChange(row: Row): OutboxChange | undefined {
  try {
    return outboxChange(row);
  } catch {
    return undefined;
  }
}

/** Changesets kept before one could lose an erased message's put were never made again for that. */
function addBatchRemade(sql: SqlStorage): void {
  if (!hasColumn(sql, "outbox_batches", "remade")) {
    sql.exec("ALTER TABLE outbox_batches ADD COLUMN remade INTEGER NOT NULL DEFAULT 0 CHECK (remade IN (0, 1))");
  }
}

/** Outboxes made before a made changeset could carry a note as it became held none that did. */
function addOutboxRetaken(sql: SqlStorage): void {
  if (!hasColumn(sql, "outbox", "retaken")) {
    sql.exec("ALTER TABLE outbox ADD COLUMN retaken INTEGER NOT NULL DEFAULT 0 CHECK (retaken IN (0, 1))");
  }
}

/** Outboxes made before an erasure's deletes set apart could share a changeset held none that did: each change set apart went alone, as it still does. */
function addOutboxTogether(sql: SqlStorage): void {
  if (!hasColumn(sql, "outbox", "together")) {
    sql.exec("ALTER TABLE outbox ADD COLUMN together INTEGER NOT NULL DEFAULT 0 CHECK (together IN (0, 1))");
  }
}

/** Outboxes made before a change could be parked for want of room held none that was. */
function addOutboxParked(sql: SqlStorage): void {
  if (!hasColumn(sql, "outbox", "parked_at")) {
    sql.exec("ALTER TABLE outbox ADD COLUMN parked_at INTEGER");
  }
}

/** Outboxes made before a note's change could be set apart held none that was. */
function addOutboxApart(sql: SqlStorage): void {
  if (!hasColumn(sql, "outbox", "apart")) {
    sql.exec("ALTER TABLE outbox ADD COLUMN apart INTEGER NOT NULL DEFAULT 0 CHECK (apart IN (0, 1))");
  }
}

/**
 * Notes kept before they could change were written once: each is at its record's first version and its own, kept, and an envelope at the
 * backend, which is what the columns' defaults say. So an older store's notes read on as they were, and none is lost.
 */
function addNoteColumns(sql: SqlStorage): void {
  const columns = [
    ["version", "INTEGER NOT NULL DEFAULT 1"],
    ["rev", "INTEGER NOT NULL DEFAULT 1"],
    ["gone", "INTEGER"],
    ["op", "TEXT NOT NULL DEFAULT 'put' CHECK (op IN ('put', 'delete', 'none'))"],
    ["batch", "TEXT"],
  ] as const;
  for (const [name, type] of columns) {
    if (!hasColumn(sql, "notes", name)) {
      sql.exec(`ALTER TABLE notes ADD COLUMN ${name} ${type}`);
    }
  }
}

function hasColumn(sql: SqlStorage, table: "outbox" | "outbox_batches" | "notes" | "erasures", name: string): boolean {
  return sql
    .exec(`PRAGMA table_info(${table})`)
    .toArray()
    .some((column) => column.name === name);
}

/** Erasures made before a deleted message kept its `clientMessageId` (a random id the client made: no content) have no column for it. */
function addDeletedSends(sql: SqlStorage): void {
  if (!hasColumn(sql, "erasures", "client_message_id")) {
    sql.exec("ALTER TABLE erasures ADD COLUMN client_message_id TEXT");
  }
  sql.exec("CREATE UNIQUE INDEX IF NOT EXISTS erasures_by_client_message ON erasures (client_message_id) WHERE client_message_id IS NOT NULL");
}

/** The deletion that took the person's message of this `clientMessageId`, if one did. */
function deletionOfSend(sql: SqlStorage, clientMessageId: string): MessageDeletion | undefined {
  const row = sql.exec("SELECT seq, at, thread FROM erasures WHERE client_message_id = ?", clientMessageId).toArray()[0];
  const message = row === undefined ? undefined : deletedMessage({ thread: string(row.thread) });
  return row === undefined || message === undefined ? undefined : { seq: integer(row.seq), at: integer(row.at), message };
}

function addThreadColumn(sql: SqlStorage): void {
  if (
    !sql
      .exec("PRAGMA table_info(transcript)")
      .toArray()
      .some((column) => column.name === "thread")
  ) {
    sql.exec("ALTER TABLE transcript ADD COLUMN thread TEXT");
  }
}

/**
 * A thread's messages are found by its id and `seq` (the page around a message, a thread's newest page, an erasure): without this index each read
 * walks the whole transcript, and a short old thread is the worst case. Made once, over what the transcript already holds, at every start after.
 */
function addThreadIndex(sql: SqlStorage): void {
  sql.exec("CREATE INDEX IF NOT EXISTS transcript_by_thread ON transcript (thread, seq)");
}

/**
 * The indexes a session's opening reads by: the messages waiting, the transcript's window by time, the ended runs and the newest side threads each walked
 * their whole table, a few thousand rows every open, without them.
 */
function addReadIndexes(sql: SqlStorage): void {
  sql.exec("CREATE INDEX IF NOT EXISTS transcript_by_waiting ON transcript (waiting, seq)");
  sql.exec("CREATE INDEX IF NOT EXISTS transcript_by_at ON transcript (at)");
  sql.exec("CREATE INDEX IF NOT EXISTS runs_by_ended ON runs (ended_at, run_id)");
  sql.exec("CREATE INDEX IF NOT EXISTS threads_by_at ON threads (at)");
  sql.exec("CREATE INDEX IF NOT EXISTS erasures_by_thread ON erasures (thread, seq)");
}

function asPerson(message: Committed): Committed<PersonMessage> {
  if (message.from !== "person") {
    throw new TypeError("expected a message from the person");
  }
  return message;
}

/** Whether `row` is a kept place (`KEPT_PLACE`, as a row read). */
function isPlace(row: Row): boolean {
  return row.waiting === 1 && blob(row.sealed).byteLength === 0;
}

function asSylo(message: Committed): Committed<SyloMessage> {
  if (message.from !== "sylo") {
    throw new TypeError("expected a message from your Sylo");
  }
  return message;
}

/** SQLite takes an ArrayBuffer for a blob: a copy, so the caller's bytes stay theirs. */
function buffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer;
}

// The schema's types and checks make these hold; they stand in for casts, so a broken row fails loudly instead of reaching a client.
function blob(value: SqlStorageValue | undefined): Uint8Array {
  if (!(value instanceof ArrayBuffer)) {
    throw new TypeError("expected a blob column");
  }
  return new Uint8Array(value);
}

function integer(value: SqlStorageValue | undefined): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new TypeError("expected an integer column");
  }
  return value;
}

function string(value: SqlStorageValue | undefined): string {
  if (typeof value !== "string") {
    throw new TypeError("expected a text column");
  }
  return value;
}

function optionalString(value: SqlStorageValue | undefined): string | undefined {
  return value === null ? undefined : string(value);
}

function oneOf<const T extends string>(value: SqlStorageValue | undefined, allowed: readonly T[]): T {
  const known = allowed.find((candidate) => candidate === value);
  if (known === undefined) {
    throw new TypeError("expected a known value");
  }
  return known;
}

/** What a profile seals: each member it has, and none that is empty. */
function profilePayload(profile: SyloProfile): Record<string, unknown> {
  return {
    v: 1,
    name: profile.name,
    character: profile.character,
    ...(profile.personName === undefined ? {} : { personName: profile.personName }),
    ...(profile.words === undefined || profile.words.length === 0 ? {} : { words: profile.words }),
    ...(profile.personality === undefined ? {} : { personality: profile.personality }),
    ...(profile.details === undefined || profile.details.length === 0 ? {} : { details: profile.details }),
    ...(profile.people === undefined || profile.people.length === 0 ? {} : { people: profile.people }),
    ...(profile.gone === undefined || profile.gone.length === 0 ? {} : { gone: profile.gone }),
    at: profile.at,
  };
}

/** What a deletion that took the message says: the deletion, the thread it was in and the days of the Journal it changed. */
function deletedResult(deletion: { seq: number; at: number; message: number }, thread: string | undefined, journalDays: readonly string[]): MessageDeleted {
  return { deletion, created: true, ...(thread === undefined ? {} : { thread }), ...(journalDays.length === 0 ? {} : { journalDays: [...journalDays] }) };
}
