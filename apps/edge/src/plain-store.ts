// The store on the Durable Object's SQLite, in plaintext: for test data only, so it refuses to open anywhere that may hold real data. The
// sealed store replaces it there behind the same interface.

import { rankedByQuery } from "@sylo/cli/note-search";
import { ACTIVITY_AGE_MS, type ActivityStore, MAX_ACTIVITY_EVENTS } from "@sylo/loop/activity-store";
import {
  type ArtifactChange,
  type ArtifactPage,
  type ArtifactRef,
  ArtifactRefused,
  type ArtifactRow,
  type ArtifactStore,
  checkedWrite,
  hasRoom,
  hasRoomFor,
  type LibraryTotals,
  type NewArtifact,
  outsideAfter,
  refOf,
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
  type JournalStore,
  type JournalSummary,
  type NewJournalEntry,
  readEntry,
  retentionCutoff,
} from "@sylo/loop/journal-store";
import { checkedKnowHow, type KnowHowStore } from "@sylo/loop/know-how";
import {
  forgetNotes as cutFrom,
  type GateNote,
  importanceSet,
  type PageRoom,
  pagePayload,
  pagesCorrected,
  planPageRemoval,
  planPageWrite,
  readPage,
  withImportance,
} from "@sylo/loop/page-gate";
import { recordOf } from "@sylo/loop/person-record";
import {
  hasRoomForPicture,
  isPicture,
  type PagePicture,
  type PictureAdd,
  type PictureCredit,
  type PicturePut,
  type PictureRef,
  type PictureStore,
} from "@sylo/loop/picture-store";
import { type KeptReceipt, MAX_RECEIPTS_KEPT, MOVE_ON_LOOKS, RECEIPT_AGE_MS, type ReceiptStore, receiptOf } from "@sylo/loop/receipt-store";
import { type BackfillNote, type SourceRef, type SourceStore, SourcesFull } from "@sylo/loop/sources";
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
  headOf,
  intoParents,
  isAutonomyLevel,
  isClaim,
  isDay,
  isHorizon,
  isNoteBatch,
  isSet,
  isTrait,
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
  type NoteMergeKind,
  type NoteOrigin,
  NoteRefused,
  type NoteRemoval,
  type NoteRestore,
  type NoteStore,
  type NoteSubject,
  NotesFull,
  type NoteTarget,
  type NoteTrait,
  type NoteWords,
  noteAuthors,
  noteMergeKinds,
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
  readSources,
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
} from "@sylo/loop/store";
import { TOLD_KINDS } from "@sylo/loop/told";
import { fitsCaps, isClip, type VoiceClip, type VoiceStore } from "@sylo/loop/voice-store";
import { CLOSED_AGE_MS, LedgerRefused, MAX_CLOSED_ROWS, MAX_OPEN_ROWS, type SaidFrom, type WorkLedgerStore } from "@sylo/loop/work-ledger-store";
import { personMarks } from "@sylo/mepedia/voice";
import { MAX_MESSAGE_ARTIFACTS } from "@sylo/protocol/client/artifacts";
import { messageAttachmentsSchema } from "@sylo/protocol/client/attachments";
import { type ActivityEntry, type AuditEvent, auditEventSchema } from "@sylo/protocol/client/audit";
import type { ClientLogRecord } from "@sylo/protocol/client/client-log";
import { readDetailList, readGoneList, readPeopleList } from "@sylo/protocol/client/details";
import { type AutonomyActs, type AutonomyLevel, replyToSchema } from "@sylo/protocol/client/frames";
import { isJournalDay, isNotable, journalEntrySchema, MAX_JOURNAL_PAGE_ENTRIES } from "@sylo/protocol/client/journal";
import type { KeepingSetting } from "@sylo/protocol/client/keeping";
import { type KnowHowRecord, newKnowHow } from "@sylo/protocol/client/know-how";
import type { CustomWord, VoiceFormat } from "@sylo/protocol/client/voice";
import { readStoredSource, type WorkSource } from "@sylo/protocol/client/work-source";
import { isOpenRow, type LedgerRow, ledgerRowSchema, messagesOf, needsWordsFrom, seenOf, withoutMessages } from "@sylo/protocol/work-ledger";
import { type AppsRecordStore, checkedApps, type KeptApps, readKeptApps } from "./apps-record/record.ts";
import { CHAT_SCHEMA, ChatEntries, type ChatEntryStore } from "./chat-entries.ts";
import { trimClientLog } from "./client-log-trim.ts";
import { browsedRuns, type EdgeRunStore, type EndedRun, endedRuns, endedRunsBetween, pruneEndedRuns, recentEndedRows } from "./ended-runs.ts";
import { acceptsPlainStore, type Deployment } from "./env.ts";
import { drawId } from "./ids.ts";
import { keptNoteIds } from "./kept-note-ids.ts";
import { keptSylo } from "./literal-lines.ts";
import { logEvent } from "./log.ts";
import { refsFor, refsWithoutQuotes, sourceOfOrigin, typedAfter } from "./note-sources.ts";
import type { PageWatch } from "./page-watch.ts";
import { PLAIN_ATTACHMENT_SCHEMA, SqlAttachments } from "./plain-attachments.ts";
import { PLAIN_JOURNAL_ITEMS_SCHEMA, SqlJournalItems } from "./plain-journal-items.ts";
import { type NotesOfSources, SqlSources } from "./plain-sources.ts";
import { detailColumn, readDetailColumn } from "./run-detail.ts";
import { addProvenanceColumns } from "./sealed-journal-items.ts";
import { KEPT_TOTALS, type KeptTotals, type Service, whenOffered } from "./services/services.ts";
import { blob, buffer } from "./sql-values.ts";
import {
  emptyBook,
  grown,
  type KeptCounts,
  readBook,
  type StickerBook,
  type StickerRead,
  type StickerStore,
  StickersRefused,
  type StickerUpdate,
  stickersPayload,
} from "./sticker-book.ts";
import {
  emptyList,
  grown as grownList,
  readList,
  type TodoList,
  type TodoRead,
  type TodoStore,
  TodosRefused,
  type TodoUpdate,
  todosPayload,
} from "./todo-list.ts";
import { addSentColumn, type SentStore, TranscriptSent } from "./transcript-sent.ts";

/** Thrown when a deployment that may hold real data opens the plaintext store. */
export class PlainStoreRefused extends Error {
  constructor() {
    super("the plaintext store holds test data only, and this deployment may hold real data");
    this.name = "PlainStoreRefused";
  }
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS transcript (
    seq INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    author TEXT NOT NULL CHECK (author IN ('person', 'sylo')),
    client_message_id TEXT UNIQUE,
    message_id TEXT UNIQUE,
    run_id TEXT,
    card_id TEXT,
    text TEXT NOT NULL,
    thread TEXT
  );
  CREATE TABLE IF NOT EXISTS queue (seq INTEGER PRIMARY KEY REFERENCES transcript (seq));
  CREATE TABLE IF NOT EXISTS runs (
    run_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('making', 'working')),
    status TEXT NOT NULL CHECK (status IN ('running', 'waiting', 'done', 'failed', 'stopped')),
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    title TEXT NOT NULL,
    label TEXT,
    thread TEXT,
    detail TEXT
  );
  CREATE TABLE IF NOT EXISTS notes (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    text TEXT NOT NULL,
    by TEXT DEFAULT 'sylo',
    changed INTEGER,
    topic TEXT,
    source TEXT,
    batch TEXT,
    seq INTEGER,
    version INTEGER NOT NULL DEFAULT 1,
    gone INTEGER,
    about TEXT
  );
  CREATE TABLE IF NOT EXISTS sources (
    id TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    version INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('kept', 'deleted')),
    deleted_at INTEGER,
    lookup TEXT,
    thread TEXT,
    data TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sources_by_lookup ON sources (lookup);
  CREATE INDEX IF NOT EXISTS sources_by_thread ON sources (thread);
  CREATE TABLE IF NOT EXISTS checkpoints (key TEXT PRIMARY KEY, data BLOB NOT NULL);
  CREATE TABLE IF NOT EXISTS run_mail (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    seq INTEGER REFERENCES transcript (seq),
    text TEXT NOT NULL,
    kind TEXT
  );
  CREATE INDEX IF NOT EXISTS run_mail_by_run ON run_mail (run_id, id);
  CREATE TABLE IF NOT EXISTS profile (id INTEGER PRIMARY KEY CHECK (id = 1), name TEXT NOT NULL, character TEXT NOT NULL, at INTEGER NOT NULL, person_name TEXT, words TEXT, personality TEXT, details TEXT, people TEXT, gone TEXT);
  CREATE TABLE IF NOT EXISTS keeping (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, setting TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS brief (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, payload TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS autonomy (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, payload TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS stickers (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, payload TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS todos (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, payload TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS erasures (seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, thread TEXT NOT NULL, client_message_id TEXT);
  CREATE TABLE IF NOT EXISTS reactions (seq INTEGER PRIMARY KEY REFERENCES transcript (seq), at INTEGER NOT NULL, emoji TEXT);
  CREATE TABLE IF NOT EXISTS sylo_reactions (seq INTEGER PRIMARY KEY REFERENCES transcript (seq) ON DELETE CASCADE, at INTEGER NOT NULL, emoji TEXT);
  CREATE TABLE IF NOT EXISTS threads (
    thread TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    title TEXT,
    pinned INTEGER NOT NULL CHECK (pinned IN (0, 1)),
    archived INTEGER NOT NULL CHECK (archived IN (0, 1))
  );
  CREATE TABLE IF NOT EXISTS pages (id TEXT PRIMARY KEY, at INTEGER NOT NULL, version INTEGER NOT NULL, page TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS feed_posts (id TEXT PRIMARY KEY, at INTEGER NOT NULL, gone INTEGER, place INTEGER, version INTEGER NOT NULL, post TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS feed_state (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, state TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS ideas (id TEXT PRIMARY KEY, at INTEGER NOT NULL, expires INTEGER NOT NULL, state TEXT NOT NULL, version INTEGER NOT NULL, idea TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS idea_state (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, state TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS know_how (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, state TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS apps_record (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, state TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS journal (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    day TEXT NOT NULL,
    thread TEXT,
    notable INTEGER NOT NULL CHECK (notable IN (0, 1)),
    payload TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS journal_by_day ON journal (day, seq);
  CREATE TABLE IF NOT EXISTS journal_days (day TEXT PRIMARY KEY, summarized_seq INTEGER NOT NULL, summarized_at INTEGER NOT NULL, summary TEXT NOT NULL);
  ${PLAIN_JOURNAL_ITEMS_SCHEMA}
  CREATE TABLE IF NOT EXISTS voice_clips (id TEXT PRIMARY KEY, at INTEGER NOT NULL, thread TEXT, format TEXT NOT NULL, ms INTEGER NOT NULL, bytes BLOB NOT NULL);
  CREATE INDEX IF NOT EXISTS voice_clips_by_thread ON voice_clips (thread);
  CREATE TABLE IF NOT EXISTS activity (seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, event TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS activity_by_time ON activity (at);
  CREATE TABLE IF NOT EXISTS work_ledger (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('ask', 'lane', 'hold', 'question')),
    open INTEGER NOT NULL CHECK (open IN (0, 1)),
    thread TEXT,
    froms TEXT,
    seen TEXT,
    at INTEGER NOT NULL,
    updated INTEGER NOT NULL,
    row TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS work_ledger_by_open ON work_ledger (open, at);
  CREATE INDEX IF NOT EXISTS work_ledger_by_thread ON work_ledger (thread);
  CREATE TABLE IF NOT EXISTS client_logs (seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, bytes INTEGER NOT NULL, entry TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS client_logs_by_time ON client_logs (at);
  CREATE TABLE IF NOT EXISTS receipts (seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, receipt TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS page_pictures (key TEXT PRIMARY KEY, at INTEGER NOT NULL, bytes BLOB NOT NULL);
  CREATE TABLE IF NOT EXISTS page_picture_credits (key TEXT PRIMARY KEY, credit TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS feed_media (id TEXT PRIMARY KEY, post TEXT NOT NULL, at INTEGER NOT NULL, at_text TEXT NOT NULL, bytes BLOB NOT NULL);
  CREATE INDEX IF NOT EXISTS feed_media_by_post ON feed_media (post, at);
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
    title TEXT NOT NULL,
    excerpt TEXT NOT NULL,
    body TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS artifacts_by_change ON artifacts (changed, id);
  CREATE INDEX IF NOT EXISTS artifacts_by_seq ON artifacts (seq);
  CREATE INDEX IF NOT EXISTS artifacts_by_thread ON artifacts (thread);
`;

const MESSAGE_COLUMNS = "seq, at, author, client_message_id, message_id, run_id, card_id, text, thread, kind, source, attachments, reply_to";

type Row = Record<string, SqlStorageValue>;

/** The plaintext store. Constructing it outside local dev and the tests throws `PlainStoreRefused`. */
export class PlainStore implements Store {
  readonly transcript: TranscriptStore;
  readonly reactions: ReactionStore;
  readonly sideThreads: SideThreadStore;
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
  readonly #pages: SqlPages;
  readonly autonomy: AutonomyStore;
  readonly stickers: StickerStore;
  readonly todos: TodoStore;
  readonly feed: FeedStore;
  readonly ideas: IdeaStore;
  readonly knowHow: KnowHowStore;
  readonly appsRecord: AppsRecordStore;
  readonly sources: SourceStore;
  readonly journal: JournalStore;
  readonly journalItems: JournalItemStore;
  readonly #journalItems: SqlJournalItems;
  readonly artifacts: ArtifactStore;
  readonly attachments: AttachmentStore;
  readonly voice: VoiceStore;
  /** Where each message was written, on the message's own row (`transcript-sent.ts`). */
  readonly sent: SentStore;
  readonly activity: ActivityStore;
  readonly workLedger: WorkLedgerStore;
  readonly clientLog: ClientLogStore;
  readonly receipts: ReceiptStore;
  readonly pictures: PictureStore;

  /** `totals` are what the person may keep in all, from the place it runs in: none where that place's disk is the limit. */
  constructor(storage: DurableObjectStorage, deployment: Deployment | undefined, totals: Service<KeptTotals> = KEPT_TOTALS) {
    if (!acceptsPlainStore(deployment)) {
      throw new PlainStoreRefused();
    }
    storage.sql.exec(SCHEMA);
    storage.sql.exec(PLAIN_ATTACHMENT_SCHEMA);
    storage.sql.exec(CHAT_SCHEMA);
    addProvenanceColumns(storage.sql);
    addFeedPlaces(storage);
    addThreadColumn(storage.sql, "transcript");
    addTranscriptThreadIndex(storage.sql);
    addThreadColumn(storage.sql, "runs");
    addDeletedSends(storage.sql);
    addMessageKindColumns(storage.sql);
    addAttachmentsColumn(storage.sql);
    addReplyToColumn(storage.sql);
    addSentColumn(storage.sql);
    addRunDetailColumn(storage.sql);
    addMailKindColumn(storage.sql);
    addPersonNameColumn(storage.sql);
    addProfileWordsColumn(storage.sql);
    addArtifactPictureColumn(storage.sql);
    addProfilePersonalityColumn(storage.sql);
    addProfileDetailsColumn(storage.sql);
    addProfilePeopleColumn(storage.sql);
    addProfileGoneColumn(storage.sql);
    addNoteColumns(storage.sql);
    const sources = new SqlSources(storage);
    this.sources = sources;
    const transcript = new SqlTranscript(storage, sources);
    this.transcript = transcript;
    this.reactions = new SqlReactions(storage);
    this.sideThreads = new SqlSideThreads(storage);
    this.chats = new ChatEntries(storage, undefined, logEvent);
    transcript.chats = this.chats;
    this.queue = new SqlQueue(storage.sql);
    this.runs = new SqlRuns(storage.sql);
    this.mail = new SqlMail(storage);
    const keeping = new SqlKeeping(storage);
    // Pages read the notes for the gate, and removing a note cuts pages: each holds the other, made one after the other.
    const reads: { notes?: SqlNotes } = {};
    const pages = new SqlPages(storage, {
      note: (id) => reads.notes?.live(id),
      named: () => reads.notes?.named() ?? new Map(),
      keeping: () => keeping.read(),
    });
    reads.notes = new SqlNotes(storage, pages, sources);
    sources.bind(reads.notes);
    this.notes = reads.notes;
    this.pages = pages;
    this.#pages = pages;
    this.checkpoints = new SqlCheckpoints(storage.sql);
    this.profile = new SqlProfile(storage.sql);
    this.keeping = keeping;
    this.brief = new SqlBrief(storage);
    this.autonomy = new SqlAutonomy(storage);
    this.stickers = new SqlStickers(storage);
    this.todos = new SqlTodos(storage);
    this.feed = new SqlFeed(storage);
    this.ideas = new SqlIdeas(storage);
    this.knowHow = new SqlKnowHow(storage);
    this.appsRecord = new SqlAppsRecord(storage);
    this.journal = new SqlJournal(storage);
    this.#journalItems = new SqlJournalItems(storage);
    this.journalItems = this.#journalItems;
    transcript.items = this.#journalItems;
    const kept = whenOffered(totals);
    this.artifacts = new SqlArtifacts(storage, kept?.library);
    const attachments = new SqlAttachments(storage, kept?.attachmentBytes);
    this.attachments = attachments;
    transcript.onForget = (clientMessageIds) => attachments.forgetOf(clientMessageIds);
    this.voice = new SqlVoice(storage.sql);
    this.sent = new TranscriptSent(storage.sql);
    this.activity = new SqlActivity(storage);
    this.workLedger = new SqlWorkLedger(storage);
    this.clientLog = new SqlClientLog(storage);
    this.receipts = new SqlReceipts(storage);
    this.pictures = new SqlPictures(storage.sql);
  }

  /** Tells `watch` of each page kept, changed or removed from now on, as the sealed store does (`SealedStore.watchPages`). */
  watchPages(watch: PageWatch): void {
    this.#pages.watch = watch;
  }
}

/** Your Sylo's journal, in the clear: for local development only, with the same shape and rules as the sealed one (`SealedJournal`). */
class SqlJournal implements JournalStore {
  readonly #storage: DurableObjectStorage;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
  }

  async append(entry: NewJournalEntry): Promise<Appended> {
    const { thread, ...bare } = entry;
    const checked = journalEntrySchema.safeParse({ id: "j1", ...bare });
    if (!checked.success || (thread !== undefined && !isJournalThread(thread))) {
      throw new TypeError("not an entry of the journal");
    }
    return this.#storage.transactionSync((): Appended => {
      const { sql } = this.#storage;
      if (thread !== undefined && sql.exec("SELECT 1 FROM erasures WHERE thread = ? LIMIT 1", thread).toArray().length > 0) {
        return { outcome: "full" };
      }
      if (!dayHasRoom(integer(sql.exec("SELECT count(*) AS held FROM journal WHERE day = ?", entry.day).one().held), entry.kind)) {
        return { outcome: "full" };
      }
      const seq = integer(
        sql
          .exec(
            "INSERT INTO journal (at, day, thread, notable, payload) VALUES (?, ?, ?, ?, ?) RETURNING seq",
            entry.at,
            entry.day,
            thread ?? null,
            isNotable(entry.kind) ? 1 : 0,
            JSON.stringify({ v: 1, ...entryPayload(entry) }),
          )
          .one().seq,
      );
      return { outcome: "written", entry: { ...checked.data, id: `j${seq}` }, waiting: false };
    });
  }

  async counts(today: string): Promise<JournalCounts> {
    const { sql } = this.#storage;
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
    const rows = this.#storage.sql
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
    return integer(
      this.#storage.sql
        .exec(
          "SELECT count(*) AS held FROM journal WHERE day = ? AND notable = 1 AND seq > coalesce((SELECT summarized_seq FROM journal_days WHERE day = ?), 0)",
          day,
          day,
        )
        .one().held,
    );
  }

  async summary(day: string): Promise<JournalSummary | undefined> {
    const row = this.#storage.sql.exec("SELECT summarized_seq, summarized_at, summary FROM journal_days WHERE day = ?", day).toArray()[0];
    return row === undefined ? undefined : { day, summary: string(row.summary), at: integer(row.summarized_at), through: integer(row.summarized_seq) };
  }

  async setSummary(summary: JournalSummary, from?: readonly number[]): Promise<boolean> {
    if (!isJournalDay(summary.day)) {
      throw new TypeError("not a day of the journal");
    }
    return this.#storage.transactionSync(() => {
      const { sql } = this.#storage;
      if (from?.some((seq) => sql.exec("SELECT 1 FROM journal WHERE seq = ? AND day = ?", seq, summary.day).toArray().length === 0)) {
        return false;
      }
      sql.exec(
        "INSERT OR REPLACE INTO journal_days (day, summarized_seq, summarized_at, summary) VALUES (?, ?, ?, ?)",
        summary.day,
        summary.through,
        summary.at,
        summary.summary,
      );
      return true;
    });
  }

  async entries(day: string, before: number | undefined, limit: number = MAX_JOURNAL_PAGE_ENTRIES): Promise<JournalEntries> {
    const wanted = Math.min(limit, MAX_JOURNAL_PAGE_ENTRIES);
    const rows = this.#storage.sql
      .exec(
        "SELECT seq, payload FROM journal WHERE day = ? AND (? IS NULL OR seq < ?) ORDER BY seq DESC LIMIT ?",
        day,
        before ?? null,
        before ?? null,
        wanted + 1,
      )
      .toArray();
    const fit = fitPage(
      rows.slice(0, wanted).flatMap((row) => this.#entry(row) ?? []),
      wanted,
    );
    return { entries: fit.kept, more: fit.rest || rows.length > wanted };
  }

  async notableEntries(day: string, limit: number): Promise<readonly JournalEntry[]> {
    const rows = this.#storage.sql.exec("SELECT seq, payload FROM journal WHERE day = ? AND notable = 1 ORDER BY seq LIMIT ?", day, limit).toArray();
    return rows.flatMap((row) => this.#entry(row) ?? []);
  }

  async isEmpty(): Promise<boolean> {
    return this.#storage.sql.exec("SELECT 1 FROM journal LIMIT 1").toArray().length === 0;
  }

  async prune(now: number): Promise<number> {
    const cutoff = retentionCutoff(now);
    return this.#storage.transactionSync(() => {
      const { sql } = this.#storage;
      const gone = integer(sql.exec("SELECT count(*) AS gone FROM journal WHERE day < ?", cutoff).one().gone);
      sql.exec("DELETE FROM journal WHERE day < ?", cutoff);
      sql.exec("DELETE FROM journal_days WHERE day < ? OR day NOT IN (SELECT day FROM journal)", cutoff);
      return gone;
    });
  }

  #entry(row: Record<string, SqlStorageValue>): JournalEntry | undefined {
    try {
      return readEntry(integer(row.seq), JSON.parse(string(row.payload)));
    } catch {
      return undefined;
    }
  }
}

/** The person's brief: one row, its payload the sealed store's own, in the clear. */
class SqlBrief implements BriefStore {
  readonly #storage: DurableObjectStorage;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
  }

  get(): Promise<BriefRead> {
    return Promise.resolve(this.#read());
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

  #change(apply: (read: BriefRead) => BriefChange): BriefChange {
    return this.#storage.transactionSync((): BriefChange => {
      const read = this.#read();
      const change = apply(read);
      const brief = briefToWrite(read, change);
      if (brief !== undefined) {
        this.#storage.sql.exec("INSERT OR REPLACE INTO brief (id, version, payload) VALUES (1, ?, ?)", brief.version, JSON.stringify(briefPayload(brief)));
      }
      return change;
    });
  }

  #read(): BriefRead {
    const row = this.#storage.sql.exec("SELECT version, payload FROM brief WHERE id = 1").toArray()[0];
    if (row === undefined) {
      return { state: "default" };
    }
    const version = integer(row.version);
    let payload: unknown;
    try {
      payload = JSON.parse(string(row.payload));
    } catch {
      return { state: "unavailable", version };
    }
    const brief = typeof payload === "object" && payload !== null ? readBrief(payload as Record<string, unknown>, version) : undefined;
    return brief === undefined ? { state: "unavailable", version } : { state: "set", brief };
  }
}

/** The person's autonomy level: one row, its payload the sealed store's own, in the clear. */
class SqlAutonomy implements AutonomyStore {
  readonly #storage: DurableObjectStorage;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
  }

  get(): Promise<AutonomyRead> {
    return Promise.resolve(this.#read());
  }

  async set(level: AutonomyLevel, expectedVersion: number, at: number): Promise<AutonomySet> {
    if (!isAutonomyLevel(level)) {
      throw new AutonomyRefused();
    }
    return this.#storage.transactionSync((): AutonomySet => {
      const settled = settledAutonomy(this.#read(), level, expectedVersion);
      if (settled !== undefined) {
        return settled;
      }
      const autonomy: Autonomy = { level, at, version: expectedVersion + 1 };
      this.#storage.sql.exec("INSERT OR REPLACE INTO autonomy (id, version, payload) VALUES (1, ?, ?)", autonomy.version, JSON.stringify({ v: 1, level, at }));
      return { outcome: "done", autonomy, changed: true };
    });
  }

  actsWithoutKeys(): AutonomyActs {
    return autonomyActs(this.#read());
  }

  #read(): AutonomyRead {
    const row = this.#storage.sql.exec("SELECT version, payload FROM autonomy WHERE id = 1").toArray()[0];
    if (row === undefined) {
      return { state: "default" };
    }
    const version = integer(row.version);
    let payload: unknown;
    try {
      payload = JSON.parse(string(row.payload));
    } catch {
      return { state: "unavailable", version };
    }
    const autonomy = typeof payload === "object" && payload !== null ? readAutonomy(payload as Record<string, unknown>, version) : undefined;
    return autonomy === undefined ? { state: "unavailable", version } : { state: "set", autonomy };
  }
}

/** The person's sticker book: one row, its payload the sealed store's own, in the clear and unpadded (test data has no size to hide). */
class SqlStickers implements StickerStore {
  readonly #storage: DurableObjectStorage;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
  }

  get(): Promise<StickerRead> {
    return Promise.resolve(this.#read());
  }

  async update(apply: (book: StickerBook) => StickerBook | undefined): Promise<StickerUpdate> {
    return this.#storage.transactionSync((): StickerUpdate => {
      const read = this.#read();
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
      const book: StickerBook = { ...after, version: before.version + 1 };
      this.#storage.sql.exec("INSERT OR REPLACE INTO stickers (id, version, payload) VALUES (1, ?, ?)", book.version, JSON.stringify(stickersPayload(book)));
      return { outcome: "done", book, changed: true };
    });
  }

  async counts(): Promise<KeptCounts> {
    const { sql } = this.#storage;
    const spoke = sql.exec("SELECT 1 FROM transcript WHERE author = 'person' LIMIT 1").toArray().length > 0;
    const imported = integer(sql.exec("SELECT count(*) AS kept FROM notes WHERE gone IS NULL AND batch IS NOT NULL").one().kept);
    return { spoke, imported };
  }

  #read(): StickerRead {
    const row = this.#storage.sql.exec("SELECT version, payload FROM stickers WHERE id = 1").toArray()[0];
    if (row === undefined) {
      return { state: "default" };
    }
    const version = integer(row.version);
    let payload: unknown;
    try {
      payload = JSON.parse(string(row.payload));
    } catch {
      return { state: "unavailable", version };
    }
    const book = typeof payload === "object" && payload !== null && !Array.isArray(payload) ? readBook(payload as Record<string, unknown>, version) : undefined;
    return book === undefined ? { state: "unavailable", version } : { state: "set", book };
  }
}

/** What your Sylo learned about working with the person, in plaintext, as the sealed store keeps it: one row. */
class SqlKnowHow implements KnowHowStore {
  readonly #storage: DurableObjectStorage;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
  }

  async get(): Promise<KnowHowRecord | undefined> {
    return this.#read();
  }

  async update(apply: (record: KnowHowRecord) => KnowHowRecord | undefined): Promise<KnowHowRecord> {
    return this.#storage.transactionSync((): KnowHowRecord => {
      const before = this.#read() ?? newKnowHow();
      const after = apply(before);
      if (after === undefined) {
        return before;
      }
      const kept = checkedKnowHow(after);
      const held = this.#storage.sql.exec("SELECT version FROM know_how WHERE id = 1").toArray()[0];
      this.#storage.sql.exec(
        "INSERT OR REPLACE INTO know_how (id, version, state) VALUES (1, ?, ?)",
        held === undefined ? 1 : integer(held.version) + 1,
        JSON.stringify(kept),
      );
      return kept;
    });
  }

  #read(): KnowHowRecord | undefined {
    const row = this.#storage.sql.exec("SELECT state FROM know_how WHERE id = 1").toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    try {
      return checkedKnowHow(JSON.parse(string(row.state)));
    } catch {
      return undefined;
    }
  }
}

/** The person's apps record in plaintext, as the sealed store keeps it: one row. */
class SqlAppsRecord implements AppsRecordStore {
  readonly #storage: DurableObjectStorage;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
  }

  async get(): Promise<KeptApps | undefined> {
    const row = this.#storage.sql.exec("SELECT state FROM apps_record WHERE id = 1").toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    try {
      return readKeptApps(JSON.parse(string(row.state)));
    } catch {
      return undefined;
    }
  }

  async set(kept: KeptApps): Promise<void> {
    const checked = checkedApps(kept);
    this.#storage.transactionSync(() => {
      const held = this.#storage.sql.exec("SELECT version FROM apps_record WHERE id = 1").toArray()[0];
      this.#storage.sql.exec(
        "INSERT OR REPLACE INTO apps_record (id, version, state) VALUES (1, ?, ?)",
        held === undefined ? 1 : integer(held.version) + 1,
        JSON.stringify(checked),
      );
    });
  }
}

/** The person's ideas in plaintext, as the sealed store keeps them: a row for each idea and one for the round's state. */
class SqlIdeas implements IdeaStore {
  readonly #storage: DurableObjectStorage;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
  }

  async state(): Promise<IdeaRoundState | undefined> {
    return this.#state();
  }

  async updateState(apply: (state: IdeaRoundState) => IdeaRoundState | undefined): Promise<IdeaRoundState> {
    return this.#storage.transactionSync((): IdeaRoundState => {
      const before = this.#state() ?? newIdeaState();
      const after = apply(before);
      if (after === undefined) {
        return before;
      }
      const kept = checkedIdeaState(after);
      const held = this.#storage.sql.exec("SELECT version FROM idea_state WHERE id = 1").toArray()[0];
      this.#storage.sql.exec(
        "INSERT OR REPLACE INTO idea_state (id, version, state) VALUES (1, ?, ?)",
        held === undefined ? 1 : integer(held.version) + 1,
        JSON.stringify(kept),
      );
      return kept;
    });
  }

  async put(idea: Idea): Promise<void> {
    const kept = checkedIdea(idea);
    this.#storage.transactionSync(() => this.#keep(kept));
  }

  async get(id: string): Promise<Idea | undefined> {
    return this.#idea(this.#storage.sql.exec("SELECT idea FROM ideas WHERE id = ?", id).toArray()[0]);
  }

  async update(id: string, apply: (idea: Idea) => Idea | undefined): Promise<Idea | undefined> {
    return this.#storage.transactionSync(() => {
      const before = this.#idea(this.#storage.sql.exec("SELECT idea FROM ideas WHERE id = ?", id).toArray()[0]);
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
    return this.#storage.sql
      .exec(
        `SELECT idea FROM ideas WHERE (? IS NULL OR (state = 'open' AND expires > ?)) ORDER BY at DESC, id DESC LIMIT ?`,
        live ?? null,
        live ?? null,
        listing.limit,
      )
      .toArray()
      .flatMap((row) => this.#idea(row) ?? []);
  }

  async prune(now: number): Promise<number> {
    const { sql } = this.#storage;
    return this.#storage.transactionSync(() => {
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
    const { sql } = this.#storage;
    return this.#storage.transactionSync(() => ids.reduce((removed, id) => removed + sql.exec("DELETE FROM ideas WHERE id = ?", id).rowsWritten, 0));
  }

  #keep(idea: Idea): void {
    const held = this.#storage.sql.exec("SELECT version FROM ideas WHERE id = ?", idea.id).toArray()[0];
    const place = placeOf(idea);
    this.#storage.sql.exec(
      "INSERT OR REPLACE INTO ideas (id, at, expires, state, version, idea) VALUES (?, ?, ?, ?, ?, ?)",
      idea.id,
      place.at,
      place.expires,
      place.state,
      held === undefined ? 1 : integer(held.version) + 1,
      JSON.stringify(idea),
    );
  }

  #state(): IdeaRoundState | undefined {
    const row = this.#storage.sql.exec("SELECT state FROM idea_state WHERE id = 1").toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    try {
      return checkedIdeaState(JSON.parse(string(row.state)));
    } catch {
      return undefined;
    }
  }

  #idea(row: Row | undefined): Idea | undefined {
    if (row === undefined) {
      return undefined;
    }
    try {
      return checkedIdea(JSON.parse(string(row.idea)));
    } catch {
      return undefined;
    }
  }
}

/** The person's feed in plaintext, as the sealed store keeps it: a row for each post and one for the state. */
class SqlFeed implements FeedStore {
  readonly #storage: DurableObjectStorage;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
  }

  async state(): Promise<FeedState | undefined> {
    return this.#state();
  }

  async updateState(apply: (state: FeedState) => FeedState | undefined, now: string): Promise<FeedState> {
    return this.#storage.transactionSync((): FeedState => {
      const before = this.#state() ?? newFeedState(now);
      const after = apply(before);
      if (after === undefined) {
        return before;
      }
      const kept = checkedState(after);
      const held = this.#storage.sql.exec("SELECT version FROM feed_state WHERE id = 1").toArray()[0];
      this.#storage.sql.exec(
        "INSERT OR REPLACE INTO feed_state (id, version, state) VALUES (1, ?, ?)",
        held === undefined ? 1 : integer(held.version) + 1,
        JSON.stringify(kept),
      );
      return kept;
    });
  }

  async put(post: FeedPost): Promise<void> {
    const kept = checkedPost(post);
    this.#storage.transactionSync(() => this.#keep(kept));
  }

  async get(id: string): Promise<FeedPost | undefined> {
    return this.#post(this.#storage.sql.exec("SELECT post, at, place FROM feed_posts WHERE id = ?", id).toArray()[0]);
  }

  async update(id: string, apply: (post: FeedPost) => FeedPost | undefined): Promise<FeedPost | undefined> {
    return this.#storage.transactionSync(() => {
      const before = this.#post(this.#storage.sql.exec("SELECT post, at, place FROM feed_posts WHERE id = ?", id).toArray()[0]);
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
    const { sql } = this.#storage;
    const key = page.order === "time" ? "at" : "COALESCE(place, at)";
    const held = before === undefined ? undefined : sql.exec(`SELECT ${key} AS slot FROM feed_posts WHERE id = ?`, before.id).toArray()[0];
    const from = held === undefined ? before?.at : integer(held.slot);
    return sql
      .exec(
        `SELECT post, at, place FROM feed_posts WHERE (gone IS NULL OR ?) AND (? IS NULL OR ${key} < ? OR (${key} = ? AND id < ?))
          ORDER BY ${key} DESC, id DESC LIMIT ?`,
        page.withDeleted === true ? 1 : 0,
        from ?? null,
        from ?? null,
        from ?? null,
        before?.id ?? null,
        page.limit,
      )
      .toArray()
      .flatMap((row) => this.#post(row) ?? []);
  }

  async move(id: string, how: FeedMove): Promise<{ outcome: "missing" | "unchanged" } | { outcome: "moved"; posts: string[] }> {
    const { sql } = this.#storage;
    return this.#storage.transactionSync(() => {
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
    return integer(this.#storage.sql.exec("SELECT count(*) AS kept FROM feed_posts WHERE gone IS NULL").one().kept);
  }

  async prune(now: number): Promise<number> {
    const { sql } = this.#storage;
    return this.#storage.transactionSync(() => {
      const places = sql
        .exec("SELECT id, at, gone FROM feed_posts")
        .toArray()
        .map((row) => ({ id: string(row.id), at: integer(row.at), gone: row.gone === null ? undefined : integer(row.gone) }));
      const released = releasedIds(places, now);
      for (const id of released) {
        sql.exec("DELETE FROM feed_posts WHERE id = ?", id);
      }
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
    this.#storage.sql.exec(
      "INSERT OR REPLACE INTO feed_media (id, post, at, at_text, bytes) VALUES (?, ?, ?, ?, ?)",
      kept.id,
      kept.post,
      Date.parse(kept.at),
      kept.at,
      kept.bytes.slice().buffer,
    );
  }

  async getMedia(id: string): Promise<FeedMedia | undefined> {
    return this.#media(this.#storage.sql.exec("SELECT id, post, at_text, bytes FROM feed_media WHERE id = ?", id).toArray()[0]);
  }

  async mediaPost(id: string): Promise<string | undefined> {
    const row = this.#storage.sql.exec("SELECT post FROM feed_media WHERE id = ?", id).toArray()[0];
    return row === undefined ? undefined : string(row.post);
  }

  async listMedia(post: string): Promise<readonly FeedMedia[]> {
    return this.#storage.sql
      .exec("SELECT id, post, at_text, bytes FROM feed_media WHERE post = ? ORDER BY at, id", post)
      .toArray()
      .flatMap((row) => this.#media(row) ?? []);
  }

  async removeMedia(post: string): Promise<number> {
    return this.#storage.sql.exec("DELETE FROM feed_media WHERE post = ? RETURNING id", post).toArray().length;
  }

  async countMedia(since: number): Promise<number> {
    return integer(this.#storage.sql.exec("SELECT count(*) AS kept FROM feed_media WHERE at >= ?", since).one().kept);
  }

  #media(row: Row | undefined): FeedMedia | undefined {
    if (row === undefined || !(row.bytes instanceof ArrayBuffer)) {
      return undefined;
    }
    try {
      return checkedMedia({ v: 1, id: string(row.id), post: string(row.post), type: "image/webp", bytes: new Uint8Array(row.bytes), at: string(row.at_text) });
    } catch {
      return undefined;
    }
  }

  #keep(post: FeedPost): void {
    const { sql } = this.#storage;
    const held = sql.exec("SELECT version, COALESCE(place, at) AS place FROM feed_posts WHERE id = ?", post.id).toArray()[0];
    const place =
      post.place ??
      (held === undefined
        ? freePlace(postTime(post), (taken) => sql.exec("SELECT 1 FROM feed_posts WHERE COALESCE(place, at) = ?", taken).toArray().length > 0)
        : integer(held.place));
    const { place: _place, ...record } = post;
    sql.exec(
      "INSERT OR REPLACE INTO feed_posts (id, at, gone, place, version, post) VALUES (?, ?, ?, ?, ?, ?)",
      post.id,
      postTime(post),
      goneTime(post) ?? null,
      place,
      held === undefined ? 1 : integer(held.version) + 1,
      JSON.stringify(record),
    );
  }

  #state(): FeedState | undefined {
    const row = this.#storage.sql.exec("SELECT state FROM feed_state WHERE id = 1").toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    try {
      return checkedState(JSON.parse(string(row.state)));
    } catch {
      return undefined;
    }
  }

  #post(row: Row | undefined): FeedPost | undefined {
    if (row === undefined) {
      return undefined;
    }
    try {
      return { ...checkedPost(JSON.parse(string(row.post))), place: integer(row.place ?? row.at) };
    } catch {
      return undefined;
    }
  }
}

/** The person's to-do list: one row, its payload the sealed store's own, in the clear and unpadded (test data has no size to hide). */
class SqlTodos implements TodoStore {
  readonly #storage: DurableObjectStorage;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
  }

  get(): Promise<TodoRead> {
    return Promise.resolve(this.#read());
  }

  async update(apply: (list: TodoList) => TodoList | undefined): Promise<TodoUpdate> {
    return this.#storage.transactionSync((): TodoUpdate => {
      const read = this.#read();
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
      const list: TodoList = { ...after, version: before.version + 1 };
      this.#storage.sql.exec("INSERT OR REPLACE INTO todos (id, version, payload) VALUES (1, ?, ?)", list.version, JSON.stringify(todosPayload(list)));
      return { outcome: "done", list, changed: true };
    });
  }

  #read(): TodoRead {
    const row = this.#storage.sql.exec("SELECT version, payload FROM todos WHERE id = 1").toArray()[0];
    if (row === undefined) {
      return { state: "default" };
    }
    const version = integer(row.version);
    let payload: unknown;
    try {
      payload = JSON.parse(string(row.payload));
    } catch {
      return { state: "unavailable", version };
    }
    const list = typeof payload === "object" && payload !== null && !Array.isArray(payload) ? readList(payload as Record<string, unknown>, version) : undefined;
    return list === undefined ? { state: "unavailable", version } : { state: "set", list };
  }
}

/** The person's setting for what their Sylo keeps: one row, its payload the sealed store's own, in the clear. */
class SqlKeeping implements KeepingStore {
  readonly #storage: DurableObjectStorage;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
  }

  get(): Promise<KeepingRead> {
    return Promise.resolve(this.#read());
  }

  /** What is kept of the setting, read in the caller's step. */
  read(): KeepingRead {
    return this.#read();
  }

  async set(setting: KeepingSetting, expectedVersion: number, at: number): Promise<KeepingSet> {
    const checked = checkedKeeping(setting);
    return this.#storage.transactionSync((): KeepingSet => {
      const settled = settledKeeping(this.#read(), checked, expectedVersion);
      if (settled !== undefined) {
        return settled;
      }
      const keeping: Keeping = { ...checked, at, version: expectedVersion + 1 };
      const payload = JSON.stringify({ v: 1, remember: keeping.remember, say: keeping.say, leaveOut: keeping.leaveOut, at });
      this.#storage.sql.exec("INSERT OR REPLACE INTO keeping (id, version, setting) VALUES (1, ?, ?)", keeping.version, payload);
      return { outcome: "done", keeping, changed: true };
    });
  }

  #read(): KeepingRead {
    const row = this.#storage.sql.exec("SELECT version, setting FROM keeping WHERE id = 1").toArray()[0];
    if (row === undefined) {
      return { state: "default" };
    }
    const version = integer(row.version);
    let payload: unknown;
    try {
      payload = JSON.parse(string(row.setting));
    } catch {
      return { state: "unavailable", version };
    }
    const keeping = typeof payload === "object" && payload !== null ? readKeeping(payload as Record<string, unknown>, version) : undefined;
    return keeping === undefined ? { state: "unavailable", version } : { state: "set", keeping };
  }
}

class SqlProfile implements ProfileStore {
  readonly #sql: SqlStorage;

  constructor(sql: SqlStorage) {
    this.#sql = sql;
  }

  get(): Promise<SyloProfile | undefined> {
    const row = this.#sql.exec("SELECT name, character, at, person_name, words, personality, details, people, gone FROM profile WHERE id = 1").toArray()[0];
    if (row === undefined) {
      return Promise.resolve(undefined);
    }
    const personName = row.person_name === null ? undefined : string(row.person_name);
    const words = row.words === null ? undefined : (JSON.parse(string(row.words)) as readonly CustomWord[]);
    // read as the sealed store reads them: a detail kept for a person the record lacks is left out with them (rule 1017)
    const people = row.people === null ? [] : readPeopleList(JSON.parse(string(row.people)));
    const details = row.details === null ? undefined : readDetailList(JSON.parse(string(row.details)), people);
    const gone = row.gone === null ? [] : readGoneList(JSON.parse(string(row.gone)));
    return Promise.resolve({
      name: string(row.name),
      character: string(row.character),
      ...(personName === undefined ? {} : { personName }),
      ...(words === undefined ? {} : { words }),
      ...(row.personality === null ? {} : { personality: string(row.personality) }),
      ...(details === undefined ? {} : { details }),
      ...(people.length === 0 ? {} : { people }),
      ...(gone.length === 0 ? {} : { gone }),
      at: integer(row.at),
    });
  }

  set(profile: SyloProfile): Promise<void> {
    this.#sql.exec(
      "INSERT OR REPLACE INTO profile (id, name, character, at, person_name, words, personality, details, people, gone) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      profile.name,
      profile.character,
      profile.at,
      profile.personName ?? null,
      profile.words === undefined || profile.words.length === 0 ? null : JSON.stringify(profile.words),
      profile.personality ?? null,
      profile.details === undefined || profile.details.length === 0 ? null : JSON.stringify(profile.details),
      profile.people === undefined || profile.people.length === 0 ? null : JSON.stringify(profile.people),
      profile.gone === undefined || profile.gone.length === 0 ? null : JSON.stringify(profile.gone),
    );
    return Promise.resolve();
  }
}

class SqlTranscript implements TranscriptStore {
  readonly #storage: DurableObjectStorage;
  readonly #sources: SqlSources;
  /** What else taking messages out does in the same step: the attachments they named go with them (rule 555). Set once by the store. */
  onForget: ((clientMessageIds: readonly string[]) => number) | undefined;
  /** The Journal's items, which an erasure takes with the thread they were made in. Set once by the store. */
  items: SqlJournalItems | undefined;
  /** The chats list, whose entry a deleted message's thread is fitted to in the same step (client protocol, rule 1105). Set once by the store. */
  chats: Pick<ChatEntryStore, "refit"> | undefined;

  constructor(storage: DurableObjectStorage, sources: SqlSources) {
    this.#storage = storage;
    this.#sources = sources;
  }

  admit(message: PersonRecord, at: number, toRun?: string): Promise<Stored<PersonMessage>> {
    // One transaction, so a message is never committed without being queued or mailed, and seq has no gaps.
    return Promise.resolve(
      this.#storage.transactionSync(() => {
        const stored = this.#find("client_message_id", message.clientMessageId);
        if (stored !== undefined) {
          return { message: asPerson(stored), created: false };
        }
        const gone = this.#deletedRepeat(message);
        if (gone !== undefined) {
          return gone;
        }
        const seq = this.#nextSeq();
        this.#storage.sql.exec(
          "INSERT INTO transcript (seq, at, author, client_message_id, run_id, card_id, text, thread, kind, source, attachments, reply_to) VALUES (?, ?, 'person', ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          seq,
          at,
          message.clientMessageId,
          message.runId ?? null,
          message.cardId ?? null,
          message.text,
          message.thread ?? null,
          kindOf(message),
          sourceOf(message),
          jsonOrNull(message.attachments),
          jsonOrNull(message.replyTo),
        );
        if (toRun === undefined) {
          this.#storage.sql.exec("INSERT INTO queue (seq) VALUES (?)", seq);
        } else {
          this.#storage.sql.exec("INSERT INTO run_mail (run_id, at, seq, text) VALUES (?, ?, ?, ?)", toRun, at, seq, message.text);
        }
        return { message: { ...message, seq, at }, created: true };
      }),
    );
  }

  record(message: PersonRecord, at: number): Promise<Stored<PersonMessage>> {
    return Promise.resolve(
      this.#storage.transactionSync(() => {
        const stored = this.#find("client_message_id", message.clientMessageId);
        if (stored !== undefined) {
          return { message: asPerson(stored), created: false };
        }
        const gone = this.#deletedRepeat(message);
        if (gone !== undefined) {
          return gone;
        }
        const seq = this.#nextSeq();
        this.#storage.sql.exec(
          "INSERT INTO transcript (seq, at, author, client_message_id, run_id, card_id, text, thread, kind, source) VALUES (?, ?, 'person', ?, ?, ?, ?, ?, ?, ?)",
          seq,
          at,
          message.clientMessageId,
          message.runId ?? null,
          message.cardId ?? null,
          message.text,
          message.thread ?? null,
          kindOf(message),
          sourceOf(message),
        );
        return { message: { ...message, seq, at }, created: true };
      }),
    );
  }

  commit(given: SyloMessage, at: number): Promise<Stored<SyloMessage>> {
    // A leading literal-line separator is the edge's own alone (rule 982).
    const message = keptSylo(given);
    return Promise.resolve(
      this.#storage.transactionSync(() => {
        const stored = this.#find("message_id", message.messageId);
        if (stored !== undefined) {
          return { message: asSylo(stored), created: false };
        }
        const seq = this.#nextSeq();
        this.#storage.sql.exec(
          "INSERT INTO transcript (seq, at, author, message_id, run_id, text, thread, kind, source) VALUES (?, ?, 'sylo', ?, ?, ?, ?, ?, ?)",
          seq,
          at,
          message.messageId,
          message.runId ?? null,
          message.text,
          message.thread ?? null,
          message.source === undefined ? null : "import",
          message.source ?? null,
        );
        return { message: { ...message, seq, at }, created: true };
      }),
    );
  }

  acked(clientMessageId: string): Promise<{ readonly seq: number; readonly at: number } | undefined> {
    const row = this.#find("client_message_id", clientMessageId);
    if (row !== undefined) {
      return Promise.resolve({ seq: row.seq, at: row.at });
    }
    const deletion = deletionOfSend(this.#storage.sql, clientMessageId);
    return Promise.resolve(deletion === undefined ? undefined : { seq: deletion.message, at: deletion.at });
  }

  /** A resend of a message deleted since is a repeat too (rule 18): its own stand-in at the seq the message had, with the deletion that took it. */
  #deletedRepeat(message: PersonRecord): Stored<PersonMessage> | undefined {
    const deletion = deletionOfSend(this.#storage.sql, message.clientMessageId);
    return deletion === undefined ? undefined : { message: { ...message, seq: deletion.message, at: deletion.at }, created: false, deleted: deletion };
  }

  byId(id: string): Promise<Committed | undefined> {
    return Promise.resolve(this.#find("client_message_id", id) ?? this.#find("message_id", id));
  }

  latestSeq(): Promise<number> {
    return Promise.resolve(this.#nextSeq() - 1);
  }

  exists(seqs: readonly number[]): Promise<ReadonlySet<number>> {
    const kept = seqs.filter((seq) => this.#storage.sql.exec("SELECT 1 FROM transcript WHERE seq = ?", seq).toArray().length > 0);
    return Promise.resolve(new Set(kept));
  }

  latest(afterSeq: number, limit: number): Promise<readonly Committed[]> {
    const rows = this.#storage.sql
      .exec(`SELECT ${MESSAGE_COLUMNS} FROM (SELECT * FROM transcript WHERE seq > ? ORDER BY seq DESC LIMIT ?) ORDER BY seq`, afterSeq, limit)
      .toArray();
    return Promise.resolve(rows.map(readMessage));
  }

  heads(afterSeq: number, limit: number): Promise<readonly MessageHead[]> {
    const rows = this.#storage.sql
      .exec(`SELECT ${MESSAGE_COLUMNS} FROM (SELECT * FROM transcript WHERE seq > ? ORDER BY seq DESC LIMIT ?) ORDER BY seq`, afterSeq, limit)
      .toArray();
    return Promise.resolve(rows.map((row) => headOf(readMessage(row))));
  }

  between(fromAt: number, beforeAt: number, limit: number): Promise<readonly MessageHead[]> {
    const rows = this.#storage.sql
      .exec(
        `SELECT ${MESSAGE_COLUMNS} FROM (SELECT * FROM transcript WHERE at >= ? AND at < ? ORDER BY seq DESC LIMIT ?) ORDER BY seq`,
        fromAt,
        beforeAt,
        limit,
      )
      .toArray();
    return Promise.resolve(rows.map((row) => headOf(readMessage(row))));
  }

  bySeqs(seqs: readonly number[]): Promise<readonly Committed[]> {
    if (seqs.length === 0) {
      return Promise.resolve([]);
    }
    const rows = this.#storage.sql
      .exec(`SELECT ${MESSAGE_COLUMNS} FROM transcript WHERE seq IN (SELECT value FROM json_each(?)) ORDER BY seq`, JSON.stringify(seqs))
      .toArray();
    return Promise.resolve(rows.map(readMessage));
  }

  around(seq: number, thread: string | undefined, before: number, after: number): Promise<Around> {
    const { sql } = this.#storage;
    const kept = thread ?? null;
    const at = sql.exec(`SELECT ${MESSAGE_COLUMNS} FROM transcript WHERE seq = ? AND thread IS ?`, seq, kept).toArray();
    if (at.length === 0) {
      return Promise.resolve({ held: false, messages: [], moreBefore: false, moreAfter: false });
    }
    // One more than asked for each side says whether the thread goes on.
    const earlier = sql
      .exec(`SELECT ${MESSAGE_COLUMNS} FROM transcript WHERE seq < ? AND thread IS ? ORDER BY seq DESC LIMIT ?`, seq, kept, before + 1)
      .toArray();
    const later = sql.exec(`SELECT ${MESSAGE_COLUMNS} FROM transcript WHERE seq > ? AND thread IS ? ORDER BY seq LIMIT ?`, seq, kept, after + 1).toArray();
    return Promise.resolve({
      held: true,
      messages: [...earlier.slice(0, before).reverse(), ...at, ...later.slice(0, after)].map(readMessage),
      moreBefore: earlier.length > before,
      moreAfter: later.length > after,
    });
  }

  newest(thread: string | undefined, count: number): Promise<Around> {
    // One more than asked for says whether the thread goes on below. The main thread's messages have no thread, as in `around`.
    const rows = this.#storage.sql
      .exec(`SELECT ${MESSAGE_COLUMNS} FROM transcript WHERE thread IS ? ORDER BY seq DESC LIMIT ?`, thread ?? null, count + 1)
      .toArray();
    return Promise.resolve({
      held: rows.length > 0,
      messages: rows.slice(0, count).reverse().map(readMessage),
      moreBefore: rows.length > count,
      moreAfter: false,
    });
  }

  older(beforeSeq: number | undefined, limit: number): Promise<Older> {
    // One more than asked for says whether the transcript goes on below.
    const rows = this.#storage.sql
      .exec(`SELECT ${MESSAGE_COLUMNS} FROM transcript WHERE seq < ? ORDER BY seq DESC LIMIT ?`, beforeSeq ?? Number.MAX_SAFE_INTEGER, limit + 1)
      .toArray();
    const looked = rows.slice(0, limit).map(readMessage);
    const lowest = looked.at(-1)?.seq;
    return Promise.resolve({ messages: looked, looked: looked.length, ...(lowest === undefined ? {} : { lowest }), more: rows.length > limit });
  }

  erase(thread: string, at: number): Promise<ThreadErased> {
    return Promise.resolve(
      this.#storage.transactionSync(() => {
        const { sql } = this.#storage;
        const held =
          integer(sql.exec("SELECT count(*) AS held FROM transcript WHERE thread = ?", thread).one().held) +
          integer(sql.exec("SELECT count(*) AS held FROM journal WHERE thread = ?", thread).one().held) +
          integer(sql.exec("SELECT count(*) AS held FROM journal_items WHERE instr(',' || thread || ',', ?) > 0", `,${thread},`).one().held) +
          integer(sql.exec("SELECT count(*) AS held FROM artifacts WHERE thread = ?", thread).one().held);
        const before = sql.exec("SELECT seq, at FROM erasures WHERE thread = ? ORDER BY seq DESC LIMIT 1", thread).toArray()[0];
        if (held === 0 && before !== undefined) {
          return { erasure: { seq: integer(before.seq), at: integer(before.at), thread }, created: false };
        }
        // Taken before the messages go, so it's above theirs: no seq is ever given twice.
        const seq = this.#nextSeq();
        // What refers to a message goes before it. A run still going keeps its row and what was relayed to it.
        const ended = "SELECT run_id FROM runs WHERE thread = ? AND status NOT IN ('running', 'waiting')";
        sql.exec(`DELETE FROM run_mail WHERE run_id IN (${ended}) OR seq IN (SELECT seq FROM transcript WHERE thread = ?)`, thread, thread);
        sql.exec(`DELETE FROM runs WHERE run_id IN (${ended})`, thread);
        sql.exec("DELETE FROM queue WHERE seq IN (SELECT seq FROM transcript WHERE thread = ?)", thread);
        sql.exec("DELETE FROM reactions WHERE seq IN (SELECT seq FROM transcript WHERE thread = ?)", thread);
        sql.exec("DELETE FROM sylo_reactions WHERE seq IN (SELECT seq FROM transcript WHERE thread = ?)", thread);
        this.onForget?.(
          sql
            .exec("SELECT client_message_id FROM transcript WHERE thread = ? AND client_message_id IS NOT NULL", thread)
            .toArray()
            .map((row) => String(row.client_message_id)),
        );
        sql.exec("DELETE FROM transcript WHERE thread = ?", thread);
        sql.exec("DELETE FROM journal WHERE thread = ?", thread);
        // The Journal's items that rest on the thread go in this step, with the summaries over them; the work that remains is owed in the same step.
        const journalDays = this.items?.withdrawNow({ kind: "thread", thread }, true).days ?? [];
        sql.exec("DELETE FROM voice_clips WHERE thread = ?", thread);
        const documents = sql
          .exec("DELETE FROM artifacts WHERE thread = ? RETURNING id", thread)
          .toArray()
          .map((row) => string(row.id));
        sql.exec("DELETE FROM threads WHERE thread = ?", thread);
        sql.exec("DELETE FROM chats WHERE kind = 'side' AND id = ?", thread);
        sql.exec("INSERT INTO erasures (seq, at, thread) VALUES (?, ?, ?)", seq, at, thread);
        // The words that rest on the thread go in the same step: its sources turn deleted and the notes lose the quotes.
        const { sources, notesChanged } = this.#sources.erased(thread, at);
        return {
          erasure: { seq, at, thread },
          created: true,
          ...(sources.length === 0 ? {} : { sources, notesChanged }),
          ...(documents.length === 0 ? {} : { artifacts: documents }),
          ...(journalDays.length === 0 ? {} : { journalDays }),
        };
      }),
    );
  }

  /** The pictures and files a person's message named, and its voice clip, go with it (rule 555). */
  #forgetPerson(message: Committed): void {
    if (message.from !== "person") {
      return;
    }
    this.onForget?.([message.clientMessageId]);
    const clip = recordOf(message).voice?.clip;
    if (clip !== undefined) {
      this.#storage.sql.exec("DELETE FROM voice_clips WHERE id = ?", clip);
    }
  }

  erasures(afterSeq: number): Promise<readonly Erasure[]> {
    const rows = this.#storage.sql.exec("SELECT seq, at, thread FROM erasures WHERE seq > ? ORDER BY seq", afterSeq).toArray();
    return Promise.resolve(
      rows
        .map((row) => ({ seq: integer(row.seq), at: integer(row.at), thread: string(row.thread) }))
        .filter((erasure) => deletedMessage(erasure) === undefined),
    );
  }

  deletions(afterSeq: number): Promise<readonly MessageDeletion[]> {
    const rows = this.#storage.sql.exec("SELECT seq, at, thread FROM erasures WHERE seq > ? ORDER BY seq", afterSeq).toArray();
    return Promise.resolve(
      rows.flatMap((row) => {
        const message = deletedMessage({ thread: string(row.thread) });
        return message === undefined ? [] : [{ seq: integer(row.seq), at: integer(row.at), message }];
      }),
    );
  }

  deleteMessage(seq: number, at: number): Promise<MessageDeleted | undefined> {
    return Promise.resolve(
      this.#storage.transactionSync(() => {
        const { sql } = this.#storage;
        const marker = deletedThread(seq);
        const row = sql.exec(`SELECT ${MESSAGE_COLUMNS} FROM transcript WHERE seq = ?`, seq).toArray()[0];
        const before = sql.exec("SELECT seq, at FROM erasures WHERE thread = ? ORDER BY seq DESC LIMIT 1", marker).toArray()[0];
        const message = row === undefined ? undefined : readMessage(row);
        if (message === undefined || (message.from === "person" && recordOf(message).cardId !== undefined)) {
          return before === undefined ? undefined : { deletion: { seq: integer(before.seq), at: integer(before.at), message: seq }, created: false };
        }
        // Taken before the message goes, so it's above its seq: no seq is ever given twice.
        const next = this.#nextSeq();
        sql.exec("DELETE FROM run_mail WHERE seq = ?", seq);
        sql.exec("DELETE FROM queue WHERE seq = ?", seq);
        sql.exec("DELETE FROM reactions WHERE seq = ?", seq);
        sql.exec("DELETE FROM sylo_reactions WHERE seq = ?", seq);
        this.#forgetPerson(message);
        sql.exec("DELETE FROM transcript WHERE seq = ?", seq);
        // The person's id stays with the tombstone, so a resend of the message is answered as a repeat and never stored again (rule 18). An id an
        // earlier tombstone holds (its message stored again, from the history read back) moves to this one, so a resend answers with the latest deletion.
        const sent = row?.client_message_id ?? null;
        sql.exec("UPDATE erasures SET client_message_id = NULL WHERE client_message_id = ?", sent);
        sql.exec("INSERT INTO erasures (seq, at, thread, client_message_id) VALUES (?, ?, ?, ?)", next, at, marker, sent);
        this.#refitChat(message.thread, at);
        // The Journal's items made from the message go in this step, with the summaries over them; the work that remains is owed in the same step.
        const journalDays = this.items?.withdrawNow({ kind: "message", thread: message.thread, seq, at: message.at }, true).days ?? [];
        return {
          deletion: { seq: next, at, message: seq },
          created: true,
          ...(message.thread === undefined ? {} : { thread: message.thread }),
          ...(journalDays.length === 0 ? {} : { journalDays }),
        };
      }),
    );
  }

  /** A side thread's chat entry fitted to the messages left once one is deleted, so the deleted one's time doesn't stay beside the thread's id. */
  #refitChat(thread: string | undefined, at: number): void {
    if (thread !== undefined) {
      this.chats?.refit(thread, at);
    }
  }

  // Two key-ended maxes: max() over a UNION of both tables scans each whole. An erasure takes a seq too, so an erased message's seq is never given again.
  #nextSeq(): number {
    const latest = this.#storage.sql
      .exec("SELECT max(coalesce((SELECT max(seq) FROM transcript), 0), coalesce((SELECT max(seq) FROM erasures), 0)) AS seq")
      .one().seq;
    return (typeof latest === "number" ? latest : 0) + 1;
  }

  #find(column: "client_message_id" | "message_id", id: string): Committed | undefined {
    const row = this.#storage.sql.exec(`SELECT ${MESSAGE_COLUMNS} FROM transcript WHERE ${column} = ?`, id).toArray()[0];
    return row === undefined ? undefined : readMessage(row);
  }
}

/**
 * Where each author's reactions are kept: the person's in the table they always had, your Sylo's own beside it, so neither replaces the other's.
 * Your Sylo's row goes when its message's does (ON DELETE CASCADE), so code from before the table still erases a thread whole.
 */
const REACTION_TABLES = { person: "reactions", sylo: "sylo_reactions" } as const satisfies Record<ReactionAuthor, string>;

class SqlReactions implements ReactionStore {
  readonly #storage: DurableObjectStorage;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
  }

  set(reaction: Reaction): Promise<Reaction | undefined> {
    return Promise.resolve(
      this.#storage.transactionSync(() => {
        const { sql } = this.#storage;
        const message = sql.exec("SELECT author FROM transcript WHERE seq = ?", reaction.seq).toArray()[0];
        // Your Sylo reacts to the person's messages only (the client protocol, rule 121).
        if (message === undefined || (reaction.from === "sylo" && message.author !== "person")) {
          return undefined;
        }
        const table = REACTION_TABLES[reaction.from];
        sql.exec(`INSERT OR REPLACE INTO ${table} (seq, at, emoji) VALUES (?, ?, ?)`, reaction.seq, reaction.at, reaction.emoji ?? null);
        return reaction;
      }),
    );
  }

  latest(limit: number): Promise<readonly Reaction[]> {
    return Promise.resolve(this.#read("seq IN (SELECT seq FROM transcript ORDER BY seq DESC LIMIT ?)", limit));
  }

  between(fromSeq: number, toSeq: number): Promise<readonly SetReaction[]> {
    return Promise.resolve(this.#read("seq BETWEEN ? AND ?", fromSeq, toSeq).flatMap((reaction) => (isSet(reaction) ? [reaction] : [])));
  }

  /** Both authors' reactions on the messages `where` names, in order of seq, the person's before your Sylo's on one message. */
  #read(where: string, ...bindings: number[]): Reaction[] {
    return orderReactions(
      reactionAuthors.flatMap((from) =>
        this.#storage.sql
          .exec(`SELECT seq, at, emoji FROM ${REACTION_TABLES[from]} WHERE ${where}`, ...bindings)
          .toArray()
          .map((row): Reaction => {
            const emoji = optionalString(row.emoji);
            return { seq: integer(row.seq), at: integer(row.at), from, ...(emoji === undefined ? {} : { emoji }) };
          }),
      ),
    );
  }
}

class SqlSideThreads implements SideThreadStore {
  readonly #storage: DurableObjectStorage;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
  }

  set(change: SideThreadChange, options?: SideThreadSetOptions): Promise<SideThread | undefined> {
    return Promise.resolve(
      this.#storage.transactionSync(() => {
        const { sql } = this.#storage;
        // An erased thread written in since is the person's again; one that isn't is gone, and so is what a change names.
        const erased = sql.exec("SELECT 1 FROM erasures WHERE thread = ?", change.thread).toArray().length > 0;
        if (erased && sql.exec("SELECT 1 FROM transcript WHERE thread = ?", change.thread).toArray().length === 0) {
          return undefined;
        }
        const before = sql.exec("SELECT thread, at, title, pinned, archived FROM threads WHERE thread = ?", change.thread).toArray()[0];
        const was = before === undefined ? undefined : readSideThread(before);
        if (options?.unlessTitled === true && was?.title !== undefined) {
          return was;
        }
        const kept = changedThread(was, change);
        sql.exec(
          "INSERT OR REPLACE INTO threads (thread, at, title, pinned, archived) VALUES (?, ?, ?, ?, ?)",
          kept.thread,
          kept.at,
          kept.title ?? null,
          kept.pinned ? 1 : 0,
          kept.archived ? 1 : 0,
        );
        return kept;
      }),
    );
  }

  get(thread: string): Promise<SideThread | undefined> {
    const row = this.#storage.sql.exec("SELECT thread, at, title, pinned, archived FROM threads WHERE thread = ?", thread).toArray()[0];
    return Promise.resolve(row === undefined ? undefined : readSideThread(row));
  }

  latest(limit: number): Promise<readonly SideThread[]> {
    // A replaced row takes a new rowid, so it orders changes taken in the same millisecond.
    const rows = this.#storage.sql
      .exec("SELECT thread, at, title, pinned, archived FROM (SELECT *, rowid FROM threads ORDER BY at DESC, rowid DESC LIMIT ?) ORDER BY at, rowid", limit)
      .toArray();
    return Promise.resolve(rows.map(readSideThread));
  }
}

function readSideThread(row: Row): SideThread {
  const title = optionalString(row.title);
  return {
    thread: string(row.thread),
    at: integer(row.at),
    ...(title === undefined ? {} : { title }),
    pinned: row.pinned === 1,
    archived: row.archived === 1,
  };
}

class SqlQueue implements QueueStore {
  readonly #sql: SqlStorage;

  constructor(sql: SqlStorage) {
    this.#sql = sql;
  }

  pending(): Promise<readonly Committed<PersonMessage>[]> {
    const rows = this.#sql.exec(`SELECT ${MESSAGE_COLUMNS} FROM transcript WHERE seq IN (SELECT seq FROM queue) ORDER BY seq`).toArray();
    return Promise.resolve(rows.map((row) => asPerson(readMessage(row))));
  }

  consume(seqs: readonly number[]): Promise<void> {
    for (const seq of seqs) {
      this.#sql.exec("DELETE FROM queue WHERE seq = ?", seq);
    }
    return Promise.resolve();
  }

  requeue(seqs: readonly number[]): Promise<void> {
    for (const seq of seqs) {
      // Only a message still in the transcript: one erased while the turn ran has nothing to answer, and its seq is no key to put back.
      this.#sql.exec("INSERT OR IGNORE INTO queue (seq) SELECT seq FROM transcript WHERE seq = ?", seq);
    }
    return Promise.resolve();
  }
}

class SqlRuns implements EdgeRunStore {
  readonly #sql: SqlStorage;

  constructor(sql: SqlStorage) {
    this.#sql = sql;
  }

  put(run: Run): Promise<void> {
    this.#sql.exec(
      "INSERT OR REPLACE INTO runs (run_id, kind, status, started_at, ended_at, title, label, thread, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      run.runId,
      run.kind,
      run.status,
      run.startedAt,
      run.endedAt ?? null,
      run.title,
      run.label ?? null,
      run.thread ?? null,
      detailColumn(run),
    );
    return Promise.resolve();
  }

  get(runId: string): Promise<Run | undefined> {
    const row = this.#sql.exec("SELECT * FROM runs WHERE run_id = ?", runId).toArray()[0];
    return Promise.resolve(row === undefined ? undefined : readRun(row));
  }

  unfinished(): Promise<readonly Run[]> {
    const rows = this.#sql.exec("SELECT * FROM runs WHERE status IN ('running', 'waiting') ORDER BY started_at, run_id").toArray();
    return Promise.resolve(rows.map(readRun));
  }

  ended(limit: number): Promise<readonly EndedRun[]> {
    return Promise.resolve(endedRuns(this.#sql, limit));
  }

  endedBetween(from: number, to: number): Promise<readonly EndedRun[]> {
    return Promise.resolve(endedRunsBetween(this.#sql, from, to));
  }

  browserTasks(limit: number): Promise<readonly Run[]> {
    return Promise.resolve(browsedRuns(recentEndedRows(this.#sql).map(readRun), limit));
  }

  pruneEnded(before: number): Promise<void> {
    pruneEndedRuns(this.#sql, before);
    return Promise.resolve();
  }

  async scrubSteers(match: SteerMatch): Promise<void> {
    for (const row of this.#sql.exec("SELECT * FROM runs").toArray()) {
      const scrubbed = withoutSteers(readRun(row), match);
      if (scrubbed !== undefined) {
        await this.put(scrubbed);
      }
    }
  }
}

// Mail ids are never reused (AUTOINCREMENT), since a run's checkpoint names the mail it took by id.
class SqlMail implements RunMailStore {
  readonly #storage: DurableObjectStorage;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
  }

  relay(runId: string, text: string, at: number, from: "relay" | "outcome" = "relay"): Promise<RunMail> {
    const kind = from === "outcome" ? "outcome" : null;
    const id = integer(
      this.#storage.sql.exec("INSERT INTO run_mail (run_id, at, text, kind) VALUES (?, ?, ?, ?) RETURNING id", runId, at, text, kind).one().id,
    );
    return Promise.resolve({ id, runId, at, from, text });
  }

  pending(runId: string): Promise<readonly RunMail[]> {
    const rows = this.#storage.sql.exec("SELECT id, run_id, at, seq, text, kind FROM run_mail WHERE run_id = ? ORDER BY id", runId).toArray();
    return Promise.resolve(rows.map(readMail));
  }

  consume(ids: readonly number[]): Promise<void> {
    for (const id of ids) {
      this.#storage.sql.exec("DELETE FROM run_mail WHERE id = ?", id);
    }
    return Promise.resolve();
  }

  release(runId: string): Promise<{ readonly queued: readonly number[]; readonly relayed: readonly RunMail[] }> {
    // One transaction, so each of the person's messages is in the queue or a run's mail, never neither, and the words relayed that it never read
    // are the ones dropped.
    return Promise.resolve(
      this.#storage.transactionSync(() => {
        const sql = this.#storage.sql;
        const relayed = sql
          .exec("SELECT id, run_id, at, seq, text, kind FROM run_mail WHERE run_id = ? AND seq IS NULL ORDER BY id", runId)
          .toArray()
          .map(readMail)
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
      }),
    );
  }

  claim(runId: string, seq: number): Promise<boolean> {
    // One transaction, so the message is in the queue or the run's mail, never both or neither.
    return Promise.resolve(
      this.#storage.transactionSync(() => {
        const sql = this.#storage.sql;
        const queued = sql.exec("SELECT t.at, t.text FROM queue q JOIN transcript t ON t.seq = q.seq WHERE q.seq = ?", seq).toArray()[0];
        if (queued === undefined) {
          return false;
        }
        sql.exec("DELETE FROM queue WHERE seq = ?", seq);
        sql.exec("INSERT INTO run_mail (run_id, at, seq, text) VALUES (?, ?, ?, ?)", runId, integer(queued.at), seq, String(queued.text));
        return true;
      }),
    );
  }
}

const NOTE_COLUMNS =
  "id, at, text, by, changed, topic, source, batch, seq, version, gone, about, refs, sensitive, fact_key, fact_value, importance, importance_by, confidence, seen, last_seen, faded, note_replaced_by, note_merged, note_day, note_claim, note_horizon, note_until, note_said, note_unmarked, note_chosen, note_outside, note_combined, note_source, note_told, note_trait";

/**
 * The notes as the sealed store keeps them, in the clear: a removed note's row holds none of its words or subjects, stays ten minutes for
 * its put-back when it was removed by id, and stays on for the newest id ever given, so that id is never given again. A note's subjects
 * are its `about` column, as JSON, and which spelling and kind a subject is kept under is read from the kept notes in the transaction that
 * writes one, as the sealed store reads it: no table beside the notes says it.
 */
/**
 * The sensitive and unmarked columns of a note put back. A note the person took the mark off comes back unmarked, whatever words the floor
 * reads in it: only their own mark sets it again. `marked` is what the floor and the device's word say of the words.
 */
function putBackMark(row: Row, words: NoteWords, marked: number | null): [number | null, number | null] {
  if (row.note_unmarked === 1 && words.sensitive !== true) {
    return [null, 1];
  }
  return [marked ?? (row.sensitive === 1 ? 1 : null), null];
}

/** The flags of a note as columns, in the order the notes table has them: unmarked, chosen, outside, combined. */
function flagColumns(note: Pick<Note, "unmarked" | "chosen" | "outside" | "combined">): [1 | null, 1 | null, 1 | null, 1 | null] {
  return [note.unmarked === true ? 1 : null, note.chosen === true ? 1 : null, note.outside === true ? 1 : null, note.combined === true ? 1 : null];
}

/** The archive mark of a note as columns: whether it is archived, the fact that took its place, if one did, and why. */
function fadedColumns(note: Pick<Note, "faded" | "replacedBy" | "merged">): [1 | null, number | null, string | null] {
  // The reason is kept with the fact it belongs to (`same:7`): code from before it, which moves `replacedBy` and leaves this column, never passes a stale one on.
  return [
    note.faded === true ? 1 : null,
    note.replacedBy ?? null,
    note.replacedBy === undefined || note.merged === undefined ? null : `${note.merged}:${note.replacedBy}`,
  ];
}

/** What a row says of an archived note: the mark, and the fact that took its place when it names a real one, and why when it says a reason that is one. */
function readFaded(row: Row): { readonly faded?: true; readonly replacedBy?: number; readonly merged?: NoteMergeKind } {
  if (row.faded !== 1) {
    return {};
  }
  const by = row.note_replaced_by;
  if (typeof by !== "number" || !Number.isSafeInteger(by) || by < 1) {
    return { faded: true };
  }
  const merged = noteMergeKinds.find((kind) => `${kind}:${by}` === row.note_merged);
  return { faded: true, replacedBy: by, ...(merged === undefined ? {} : { merged }) };
}

/** The filter of a list that leaves out archived notes, keeping the ones a newer fact replaced when asked: those are history, not gone. */
function fadedFilter(page: NoteFilter): string {
  if (page.leaveOutFaded !== true) {
    return "";
  }
  return page.keepReplaced === true ? " AND (faded IS NULL OR note_replaced_by IS NOT NULL)" : " AND faded IS NULL";
}

/** A told note's kind as its column (`Note.told`): null for a note that is not one. */
function toldColumn(note: Pick<Note, "told">): string | null {
  return note.told ?? null;
}

/** The five sealed tags of a note as columns: the day it was said, the claim, whether it is short, the day it lasts until, and whether its words are the person's. */
function tagColumns(note: Pick<Note, "day" | "claim" | "horizon" | "until" | "said">): [string | null, string | null, string | null, string | null, 1 | null] {
  return [note.day ?? null, note.claim ?? null, note.horizon ?? null, note.until ?? null, note.said === true ? 1 : null];
}

/** Lab: a preference's trait as its column holds it, JSON of its fixed words; null for none. */
function traitColumn(note: Pick<Note, "trait">): string | null {
  return note.trait === undefined ? null : JSON.stringify(note.trait);
}

/** The trait a column holds, as a note's member, or nothing: a value no store would keep (or JSON that is not one) reads as none. */
function readTraitColumn(value: SqlStorageValue | undefined): { readonly trait?: NoteTrait } {
  if (typeof value !== "string") {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(value);
    return isTrait(parsed) ? { trait: parsed } : {};
  } catch {
    return {};
  }
}

class SqlNotes implements NoteStore, NotesOfSources {
  readonly #storage: DurableObjectStorage;
  readonly #pages: SqlPages;
  readonly #sources: SqlSources;
  /** What each step wrote or removed (`changes`): ids alone, in memory in this instance, drained by the telling. */
  readonly #log = new NoteChangeLog();

  /** `pages` are cut of what cites a note, in the step that removes it; `sources` make the source a new note cites. */
  constructor(storage: DurableObjectStorage, pages: SqlPages, sources: SqlSources) {
    this.#storage = storage;
    this.#pages = pages;
    this.#sources = sources;
  }

  /** One store step: its writes in one transaction, and the changes it recorded go with it if it throws. */
  #step<T>(run: () => T): T {
    return this.#log.step(() => this.#storage.transactionSync(run));
  }

  changes(): readonly ChangedNote[] {
    return this.#log.drain();
  }

  /**
   * A note kept now, by its id: who wrote it, who it is about and when its words last changed, for the page gate; undefined for one removed or
   * never kept.
   */
  live(id: number): GateNote | undefined {
    const row = this.#storage.sql.exec(`SELECT ${NOTE_COLUMNS} FROM notes WHERE id = ? AND gone IS NULL`, id).toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    const { by, about, changed, sensitive, importance, faded, outside, text, key, value } = readNote(row);
    const person = this.#storage.sql.exec("SELECT person_name FROM profile WHERE id = 1").toArray()[0]?.person_name;
    return {
      by,
      ...personMarks(text, about, importance, typeof person === "string" ? person : undefined, undefined, key, value),
      ...(about === undefined ? {} : { about }),
      ...(changed === undefined ? {} : { changed }),
      ...(sensitive === undefined ? {} : { sensitive }),
      ...(importance === undefined ? {} : { importance }),
      ...(faded === undefined ? {} : { faded }),
      ...(outside === true ? { outside } : {}),
    };
  }

  /** The subjects the kept notes name, by their key, read in the caller's step. */
  named(): Map<string, SubjectInUse> {
    return this.#named();
  }

  // Async, as each change below is, so a refusal rejects as the sealed store's does rather than throwing at the call.
  async add(text: string, at: number, origin: NoteOrigin): Promise<Note> {
    const [words, from] = [checkedText(text), checkedOrigin(origin)];
    return this.#step(() => {
      this.#purge(at);
      // A told note is held to its own room; a fact to the person's.
      if (from.told === undefined ? !this.#room(1, at) : this.#toldKept() >= MAX_TOLD_NOTES) {
        throw new NotesFull();
      }
      return this.#keep(words, at, { ...from, ...this.#about(from.about) });
    });
  }

  list(page: { readonly limit: number; readonly offset?: number; readonly before?: number } & NoteFilter): Promise<readonly Note[]> {
    // The marks are in the clear here, so the filter is the query's.
    const faded = fadedFilter(page);
    const sensitive = page.leaveOutSensitive === true ? " AND sensitive IS NULL" : "";
    // A told note (what your Sylo said) only for a read that asks for told notes (`NoteFilter.withTold`).
    const told = page.withTold === true ? "" : " AND note_told IS NULL";
    const rows = this.#storage.sql
      .exec(
        `SELECT ${NOTE_COLUMNS} FROM notes WHERE gone IS NULL${faded}${sensitive}${told} AND (? IS NULL OR id < ?) ORDER BY id DESC LIMIT ? OFFSET ?`,
        page.before ?? null,
        page.before ?? null,
        page.limit,
        page.offset ?? 0,
      )
      .toArray();
    return Promise.resolve(rows.map(readNote));
  }

  search(query: string, limit: number, filter?: NoteFilter): Promise<readonly Note[]> {
    // Matched here rather than in SQL, whose lower() folds only ASCII, so this store finds what the sealed one finds after unsealing.
    const kept: Note[] = [];
    for (const row of this.#storage.sql.exec(`SELECT ${NOTE_COLUMNS} FROM notes WHERE gone IS NULL ORDER BY id DESC`)) {
      const note = readNote(row);
      if (filterKeeps(filter, note)) {
        kept.push(note);
      }
    }
    return Promise.resolve(rankedByQuery(kept, query, limit));
  }

  async keptAmong(ids: readonly number[]): Promise<number> {
    return keptNoteIds(this.#storage.sql, ids);
  }

  count(): Promise<number> {
    return Promise.resolve(integer(this.#storage.sql.exec("SELECT count(*) AS kept FROM notes WHERE gone IS NULL AND note_told IS NULL").one().kept));
  }

  async subjects(options?: { readonly withSensitive?: boolean } & Pick<NoteFilter, "leaveOutFaded">): Promise<readonly SubjectInUse[]> {
    return subjectsInUse(this.#named(options?.withSensitive === true, options?.leaveOutFaded === true));
  }

  async edit(id: number, expectedVersion: number, change: NoteChange, at: number, by: NoteAuthor): Promise<NoteEdit> {
    const [writer, checked] = [checkedOrigin({ by, outside: false }).by, checkedChange(change)];
    return Promise.resolve(
      this.#step((): NoteEdit => {
        this.#purge(at);
        const row = this.#storage.sql.exec(`SELECT ${NOTE_COLUMNS} FROM notes WHERE id = ? AND gone IS NULL`, id).toArray()[0];
        if (row === undefined) {
          return { outcome: "gone" };
        }
        const was = readNote(row);
        if (was.version !== expectedVersion) {
          return { outcome: "changed", note: was };
        }
        // Held to what the kept notes name, this one among them: an edit that still names a subject changes neither its spelling nor its kind.
        const note = changedNote(was, { ...checked, ...typedAfter(was, checked, writer), ...this.#about(checked.about) }, at, writer, { floor: true });
        if (note === undefined) {
          return { outcome: "done", note: was };
        }
        // New words, or a subject taken off, cut the note from the pages that cite it for them, in this step.
        const corrected = pagesCorrected(was, note);
        if (corrected !== undefined) {
          this.#pages.forgetNotes(new Set([id]), at, corrected);
        }
        this.#write(note);
        this.#log.record(id, was.sources, note.sources, "target");
        return { outcome: "done", note, was };
      }),
    );
  }

  async remove(target: NoteTarget, at: number): Promise<readonly RemovedNote[]> {
    return Promise.resolve(
      this.#step(() => {
        this.#purge(at);
        const newest = this.#newest();
        const dropped: string[] = [];
        const behind = this.#archivedBehindNow();
        const taken = this.#targets(target).map((row): RemovedNote => {
          const was = readNote(row);
          this.#log.record(was.id, was.sources, undefined, "target");
          if ("ids" in target) {
            return { id: was.id, version: was.version + 1, was: this.#withdraw(was, at) };
          }
          dropped.push(...(was.sources ?? []).map((ref) => ref.source));
          this.#forGood(was.id, was.version + 1, at, newest);
          return { id: was.id, version: was.version + 1 };
        });
        this.#sources.sweep(dropped, at);
        // What the notes said goes from every page that cites one, in this step.
        this.#afterRemoval(new Set(taken.map((note) => note.id)), at, "ids" in target ? "by id" : "with a step", behind);
        return taken;
      }),
    );
  }

  async merge(plan: FactMerge, at: number): Promise<NoteMerge> {
    const { archives, combines } = checkedMerge(plan);
    return Promise.resolve(
      this.#step((): NoteMerge => {
        this.#purge(at);
        // Every fact the merge was shown, not only the ones it names: a change to any of them since is a change to what the merge read.
        const shown = new Map<number, Note>();
        for (const seen of plan.shown) {
          const row = this.#storage.sql.exec(`SELECT ${NOTE_COLUMNS} FROM notes WHERE id = ? AND gone IS NULL`, seen.id).toArray()[0];
          if (row === undefined || integer(row.version) !== seen.version) {
            return { outcome: "changed" };
          }
          shown.set(seen.id, readNote(row));
        }
        const behind = new Set(archives.map((archive) => archive.id));
        const dependents = this.#storage.sql
          .exec(`SELECT ${NOTE_COLUMNS} FROM notes WHERE gone IS NULL AND faded = 1 AND note_replaced_by IS NOT NULL AND note_merged LIKE 'same:%'`)
          .toArray()
          .map(readNote)
          .filter((note) => note.replacedBy !== undefined && behind.has(note.replacedBy));
        for (const note of mergedNotes(archives, shown, dependents, at)) {
          this.#write(note);
          this.#log.moved(note, "side");
        }
        this.#combine(combines, shown, at);
        return { outcome: "done", archived: archives.length + combines.reduce((sum, each) => sum + each.from.length, 0), combined: combines.length };
      }),
    );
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
        this.#write(parent);
        this.#log.moved(parent, "side");
      }
    }
  }

  async removeSeen(seen: readonly SeenNote[], at: number): Promise<NoteRemoval> {
    return Promise.resolve(
      this.#step((): NoteRemoval => {
        this.#purge(at);
        const kept = this.#targets({ ids: seen.map((note) => note.id) }).map(readNote);
        // Named twice at two versions, a note is at another version than one of them.
        const moved = kept.filter((note) => seen.some((named) => named.id === note.id && named.version !== note.version));
        if (moved.length > 0) {
          return { outcome: "changed", notes: moved };
        }
        const behind = this.#archivedBehindNow();
        const removed = kept.map((was): RemovedNote => {
          this.#log.record(was.id, was.sources, undefined, "target");
          return { id: was.id, version: was.version + 1, was: this.#withdraw(was, at) };
        });
        this.#afterRemoval(new Set(removed.map((note) => note.id)), at, "by id", behind);
        return { outcome: "done", removed };
      }),
    );
  }

  async restore(id: number, words: NoteWords, at: number): Promise<NoteRestore> {
    const [text, label, subjects] = [checkedText(words.text), checkedTopic(words.topic), checkedAbout(words.about)];
    const [key, value] = [checkedKey(words.key) ?? null, checkedValue(words.value) ?? null];
    const [topic, marked] = [label ?? null, sensitiveOf(text, label, words.sensitive, value ?? undefined) === true ? 1 : null];
    return Promise.resolve(
      this.#step((): NoteRestore => {
        const { sql } = this.#storage;
        this.#purge(at);
        const row = sql.exec(`SELECT ${NOTE_COLUMNS} FROM notes WHERE id = ?`, id).toArray()[0];
        if (row === undefined) {
          return { outcome: "gone" };
        }
        if (row.gone === null) {
          return { outcome: "done", note: readNote(row) };
        }
        // A told note (what your Sylo said) is never put back: no device lists one, and a put-back would show it there as one of the person's facts.
        if (at - integer(row.gone) >= NOTE_PUT_BACK_MS || row.by === null || row.note_told !== null) {
          return { outcome: "gone" };
        }
        // It cites again the sources it cited that are still kept, without their quotes; a fact none of whose sources is left stays removed.
        const cited = this.#citedAgain(words.sources, readNote(row), at);
        if (cited !== "full" && cited.length === 0) {
          return { outcome: "gone" };
        }
        if (cited === "full" || !this.#room(1, at)) {
          return { outcome: "full" };
        }
        const [mark, unmarked] = putBackMark(row, words, marked);
        // The row is not a kept note until it is written here, so a subject another note has claimed since is taken as that note has it.
        const put = sql.exec(
          `UPDATE notes SET text = ?, topic = ?, about = ?, refs = ?, sensitive = ?, note_unmarked = ?, fact_key = ?, fact_value = ?, version = version + 1, gone = NULL WHERE id = ? RETURNING ${NOTE_COLUMNS}`,
          text,
          topic,
          aboutColumn(this.#about(subjects).about),
          JSON.stringify(cited.map((source) => ({ source }))),
          mark,
          unmarked,
          key,
          value,
          id,
        );
        const back = readNote(put.one());
        this.#log.record(id, undefined, back.sources, "target");
        return { outcome: "done", note: this.#unorphaned(back) };
      }),
    );
  }

  async importLines(batch: string, from: string, lines: readonly string[], at: number): Promise<NoteImport> {
    const [origin, checked] = [checkedOrigin({ by: "import", from, batch, outside: true }), checkedLines(lines)];
    return Promise.resolve(
      this.#step((): NoteImport => {
        this.#purge(at);
        const seen = new Set<string>();
        // A told note (what your Sylo said) is no line of the person's: a pasted line that says the same is still theirs to keep.
        for (const row of this.#storage.sql.exec("SELECT text FROM notes WHERE gone IS NULL AND note_told IS NULL")) {
          seen.add(comparedLine(string(row.text)));
        }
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
      }),
    );
  }

  refs(): { readonly id: number; readonly sources?: readonly SourceRef[]; readonly combined?: boolean; readonly told?: boolean }[] {
    return this.#storage.sql
      .exec("SELECT id, refs, note_combined, note_told FROM notes WHERE gone IS NULL ORDER BY id")
      .toArray()
      .map((row) => {
        const sources = refsOf(row.refs);
        const marks = { ...(row.note_combined === 1 ? { combined: true } : {}), ...(row.note_told === null ? {} : { told: true }) };
        return sources === undefined ? { id: integer(row.id), ...marks } : { id: integer(row.id), sources, ...marks };
      });
  }

  /** Every source id a note row names, a note removed within its put-back among them: none of those is free to be pruned. */
  namedSources(at: number): Set<string> {
    const named = new Set<string>();
    for (const row of this.#storage.sql.exec("SELECT refs FROM notes WHERE refs IS NOT NULL AND (gone IS NULL OR gone > ?)", at - NOTE_PUT_BACK_MS)) {
      for (const ref of refsOf(row.refs) ?? []) {
        named.add(ref.source);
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
    const newest = this.#newest();
    const behind = this.#archivedBehindNow();
    for (const id of ids) {
      const row = this.#storage.sql.exec("SELECT version, refs FROM notes WHERE id = ? AND gone IS NULL", id).toArray()[0];
      if (row !== undefined) {
        this.#log.record(id, refsOf(row.refs), undefined, others.has(id) ? "side" : "target");
        this.#forGood(id, integer(row.version) + 1, at, newest);
      }
    }
    this.#afterRemoval(new Set(ids), at, "with a step", behind);
  }

  trim(id: number, sources: readonly SourceRef[]): void {
    // A cut citation is a write to the fact (rule 367): one version more, `by` and `changed` as they were.
    const was = this.#storage.sql.exec("SELECT refs FROM notes WHERE id = ? AND gone IS NULL", id).toArray()[0];
    if (was === undefined) {
      return;
    }
    this.#storage.sql.exec("UPDATE notes SET refs = ?, version = version + 1 WHERE id = ?", JSON.stringify(sources), id);
    this.#log.record(id, refsOf(was.refs), sources, "target");
  }

  noPutBack(source: string): void {
    for (const row of this.#storage.sql.exec("SELECT id, refs, note_combined FROM notes WHERE gone IS NOT NULL AND refs IS NOT NULL").toArray()) {
      const refs = refsOf(row.refs) ?? [];
      if (!refs.some((ref) => ref.source === source)) {
        continue;
      }
      const others = refs.filter((ref) => ref.source !== source);
      // A combined fact's words rest on every source it cites: put back without one, it would hold the words of what was forgotten.
      if (others.length === 0 || row.note_combined === 1) {
        this.#storage.sql.exec("UPDATE notes SET by = NULL, refs = NULL WHERE id = ?", row.id);
      } else {
        this.#storage.sql.exec("UPDATE notes SET refs = ? WHERE id = ?", JSON.stringify(others), row.id);
      }
    }
  }

  unsourced(limit: number): BackfillNote[] {
    return this.#storage.sql
      .exec(`SELECT ${NOTE_COLUMNS} FROM notes WHERE gone IS NULL AND refs IS NULL ORDER BY id LIMIT ?`, limit)
      .toArray()
      .map((row) => {
        const { id, at, by, from, batch, seq } = readNote(row);
        return { id, at, by, ...(from === undefined ? {} : { from }), ...(batch === undefined ? {} : { batch }), ...(seq === undefined ? {} : { seq }) };
      });
  }

  give(id: number, sources: readonly SourceRef[], weights: { readonly importance: number; readonly confidence: number }, at: number): void {
    const row = this.#storage.sql.exec(`SELECT ${NOTE_COLUMNS} FROM notes WHERE id = ? AND gone IS NULL`, id).toArray()[0];
    if (row === undefined) {
      return;
    }
    const { text, topic, sensitive, value, sources: cited } = readNote(row);
    // A note the person took the mark off stays so: the floor does not read it again.
    const marked = row.note_unmarked === 1 ? sensitive === true : sensitiveOf(text, topic, sensitive, value) === true;
    this.#storage.sql.exec(
      "UPDATE notes SET refs = ?, importance = coalesce(importance, ?), confidence = coalesce(confidence, ?), sensitive = ? WHERE id = ?",
      JSON.stringify(sources),
      weights.importance,
      weights.confidence,
      marked ? 1 : null,
      id,
    );
    this.#log.record(id, cited, sources, "side");
    // Newly marked: the pages that already cite it lose it, as a mark set by an edit does.
    if (marked && sensitive !== true) {
      this.#pages.forgetNotes(new Set([id]), at);
    }
  }

  stripQuotes(deleted: readonly string[]): boolean {
    let stripped = false;
    for (const row of this.#storage.sql.exec(`SELECT ${NOTE_COLUMNS} FROM notes WHERE gone IS NULL AND refs IS NOT NULL ORDER BY id`).toArray()) {
      const was = readNote(row);
      const next = tombstonedNote(was, deleted);
      if (next !== undefined) {
        this.#storage.sql.exec("UPDATE notes SET refs = ?, version = ? WHERE id = ?", JSON.stringify(next.sources ?? []), next.version, next.id);
        this.#log.record(next.id, was.sources, next.sources, "side");
        stripped = true;
      }
    }
    return stripped;
  }

  /**
   * The sources a put-back cites: the caller's, else the ones the note cited, those still kept; a note removed before sources has none to
   * cite again, so its origin names the one it is given now.
   */
  #citedAgain(given: readonly SourceRef[] | undefined, was: Note, at: number): string[] | "full" {
    const known = given ?? was.sources;
    if (known !== undefined) {
      return this.#stillKept(known);
    }
    try {
      return [sourceOfOrigin(this.#sources, was, at).source];
    } catch (error) {
      if (error instanceof SourcesFull) {
        return "full";
      }
      throw error;
    }
  }

  /** The ids among `refs` of sources still kept, deleted or not, in order. */
  #stillKept(refs: readonly SourceRef[] | undefined): string[] {
    return (refs ?? []).map((ref) => ref.source).filter((source) => this.#sources.has(source));
  }

  // The newest id's row stays when its note is removed, so the next id follows it: no id is given twice.
  #keep(text: string, at: number, origin: ReturnType<typeof checkedOrigin>, combined = false): Note {
    const { by, topic, about, from, batch, seq } = origin;
    const refs = refsFor(this.#sources, origin, at);
    const sensitive = sensitiveOf(text, topic, origin.sensitive, origin.value, origin.judged);
    const row = this.#storage.sql
      .exec(
        `INSERT INTO notes (at, text, by, topic, about, source, batch, seq, refs, sensitive, fact_key, fact_value, importance, confidence, seen, last_seen, note_day, note_claim, note_horizon, note_until, note_said, note_chosen, note_outside, note_combined, note_source, note_told, note_trait)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING ${NOTE_COLUMNS}`,
        at,
        text,
        by,
        topic ?? null,
        aboutColumn(about),
        from ?? null,
        batch ?? null,
        seq ?? null,
        JSON.stringify(refs),
        sensitive === true ? 1 : null,
        origin.key ?? null,
        origin.value ?? null,
        origin.importance ?? null,
        origin.confidence ?? null,
        origin.seen ?? null,
        origin.lastSeen ?? null,
        ...tagColumns(origin),
        chosenOf(origin) === true ? 1 : null,
        origin.outside === true ? 1 : null,
        combined ? 1 : null,
        origin.source === undefined ? null : JSON.stringify(origin.source),
        toldColumn(origin),
        traitColumn(origin),
      )
      .one();
    return this.#made(readNote(row), combined);
  }

  /** Records a note kept: a combined fact is written beside its parents by a merge, which tells nothing of it. */
  #made(note: Note, combined: boolean): Note {
    this.#log.record(note.id, undefined, note.sources, combined ? "side" : "target");
    return note;
  }

  /** Writes every member a change can alter. */
  #write(note: Note): void {
    this.#storage.sql.exec(
      `UPDATE notes SET text = ?, by = ?, changed = ?, topic = ?, about = ?, refs = ?, sensitive = ?, fact_key = ?, fact_value = ?,
         importance = ?, importance_by = ?, confidence = ?, seen = ?, last_seen = ?, faded = ?, note_replaced_by = ?, note_merged = ?, note_day = ?, note_claim = ?, note_horizon = ?, note_until = ?, note_said = ?, note_unmarked = ?, note_chosen = ?, note_outside = ?, note_combined = ?, note_source = ?, note_trait = ?, version = ? WHERE id = ?`,
      note.text,
      note.by,
      note.changed ?? null,
      note.topic ?? null,
      aboutColumn(note.about),
      note.sources === undefined ? null : JSON.stringify(note.sources),
      note.sensitive === true ? 1 : null,
      note.key ?? null,
      note.value ?? null,
      note.importance ?? null,
      note.importanceBy ?? null,
      note.confidence ?? null,
      note.seen ?? null,
      note.lastSeen ?? null,
      ...fadedColumns(note),
      ...tagColumns(note),
      ...flagColumns(note),
      note.source === undefined ? null : JSON.stringify(note.source),
      traitColumn(note),
      note.version,
      note.id,
    );
  }

  /**
   * Removes a note for ten minutes: its words, topic, subjects, mark, key and value go, and its refs stay as ids alone, with the weight, for
   * the put-back. Answers the note as it was, for the one who may put it back.
   */
  #withdraw(was: Note, at: number): Note {
    this.#storage.sql.exec(
      "UPDATE notes SET text = '', topic = NULL, about = NULL, fact_key = NULL, fact_value = NULL, refs = ?, version = ?, gone = ? WHERE id = ?",
      JSON.stringify(refsWithoutQuotes(was.sources) ?? []),
      was.version + 1,
      at,
      was.id,
    );
    return was;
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
    if (ids.size === 0) {
      this.#pages.forgetNotes(ids, at);
      return;
    }
    const archived = this.#storage.sql
      .exec(`SELECT ${NOTE_COLUMNS} FROM notes WHERE gone IS NULL AND faded = 1 AND note_replaced_by IS NOT NULL`)
      .toArray()
      .map(readNote);
    const removed = new Set(ids);
    if (how === "by id") {
      this.#removeParents(intoParents(archived, removed), removed, at);
    }
    // What the notes said goes from every page that cites one, in this step.
    this.#pages.forgetNotes(removed, at);
    const again: number[] = [];
    for (const note of archived) {
      if (this.#cameBack(note, removed, behind)) {
        again.push(note.id);
      }
    }
    this.#mergeAgain(again);
  }

  /** Reads a fact archived behind a removed one as `goneReplacement` reads it, writes it so; says whether its id waits for the next merge. */
  #cameBack(note: Note, removed: ReadonlySet<number>, behind: ReadonlyMap<number, number>): boolean {
    const gone =
      !removed.has(note.id) && note.replacedBy !== undefined && removed.has(note.replacedBy)
        ? goneReplacement(note, keptBehind(note.replacedBy, removed, behind))
        : undefined;
    if (gone === undefined) {
      return false;
    }
    this.#write(gone.note);
    this.#log.record(note.id, note.sources, gone.note.sources, "side");
    return gone.again;
  }

  /** For each kept fact that is archived behind another, the fact it is archived behind: read before a removal, for the chain a `changed` archive follows (`keptBehind`). */
  #archivedBehindNow(): ReadonlyMap<number, number> {
    const rows = this.#storage.sql.exec("SELECT id, note_replaced_by FROM notes WHERE gone IS NULL AND faded = 1 AND note_replaced_by IS NOT NULL").toArray();
    return new Map(rows.map((row) => [integer(row.id), integer(row.note_replaced_by)] as const));
  }

  /** Removes for good the parents of the combined facts a removal took, and adds them to `removed`. */
  #removeParents(parents: readonly Note[], removed: Set<number>, at: number): void {
    const newest = parents.length > 0 ? this.#newest() : 0;
    for (const parent of parents) {
      this.#forGood(parent.id, parent.version + 1, at, newest);
      removed.add(parent.id);
      this.#log.record(parent.id, parent.sources, undefined, "side");
    }
  }

  /** A note put back that is archived behind a fact no longer kept (removed while it was away): read as `goneReplacement` reads it, and answered so. */
  #unorphaned(note: Note): Note {
    if (note.replacedBy === undefined || this.#storage.sql.exec("SELECT 1 FROM notes WHERE id = ? AND gone IS NULL", note.replacedBy).toArray().length > 0) {
      return note;
    }
    const gone = goneReplacement(note);
    if (gone === undefined) {
      return note;
    }
    this.#write(gone.note);
    this.#log.record(note.id, note.sources, gone.note.sources, "target");
    this.#mergeAgain(gone.again ? [note.id] : []);
    return gone.note;
  }

  /** Adds ids to the facts the next merge looks at again, in the caller's step. */
  #mergeAgain(ids: readonly number[]): void {
    if (ids.length > 0) {
      const { kv } = this.#storage;
      kv.put(MERGE_AGAIN_KEY, withMergeAgain(kv.get(MERGE_AGAIN_KEY), ids));
    }
  }

  /** Removes a note with no put-back: nothing of where it came from or what it weighed stays, but the row of the newest id, which says the id was given. */
  #forGood(id: number, version: number, at: number, newest: number): void {
    // Before the row goes: the first note's time is recorded while some row still shows it.
    this.#anchor();
    if (id === newest) {
      this.#storage.sql.exec(
        `UPDATE notes SET text = '', topic = NULL, about = NULL, by = NULL, changed = NULL, source = NULL, seq = NULL, refs = NULL, sensitive = NULL,
           fact_key = NULL, fact_value = NULL, importance = NULL, importance_by = NULL, confidence = NULL, seen = NULL, last_seen = NULL, faded = NULL, note_replaced_by = NULL, note_merged = NULL, note_day = NULL, note_claim = NULL, note_horizon = NULL, note_until = NULL, note_said = NULL, note_unmarked = NULL, note_chosen = NULL, note_outside = NULL, note_combined = NULL, note_source = NULL, note_told = NULL, note_trait = NULL,
           version = ?, gone = ? WHERE id = ?`,
        version,
        at,
        id,
      );
    } else {
      this.#storage.sql.exec("DELETE FROM notes WHERE id = ?", id);
    }
  }

  #newest(): number {
    const newest = this.#storage.sql.exec("SELECT max(id) AS id FROM notes").one().id;
    return typeof newest === "number" ? newest : 0;
  }

  /** The subjects the kept notes name, by their key: read in the caller's transaction when it is about to write. */
  #named(withSensitive = true, leaveOutFaded = false): Map<string, SubjectInUse> {
    const notes: Pick<Note, "id" | "about">[] = [];
    const unmarked = withSensitive ? "" : " AND sensitive IS NULL";
    const unfaded = leaveOutFaded ? " AND faded IS NULL" : "";
    // A told note names no subject of the person's, as `filterKeeps` holds for the sealed store.
    for (const row of this.#storage.sql.exec(
      `SELECT id, about FROM notes WHERE gone IS NULL AND about IS NOT NULL AND note_told IS NULL${unmarked}${unfaded} ORDER BY id`,
    )) {
      const about = aboutOf(row.about);
      if (about !== undefined) {
        notes.push({ id: integer(row.id), about });
      }
    }
    return subjectsNamed(notes);
  }

  /** `about` as it is kept: each subject a kept note names takes that note's spelling and kind. An empty list stays one. */
  #about(about: readonly NoteSubject[] | undefined): { readonly about?: readonly NoteSubject[] } {
    if (about === undefined) {
      return {};
    }
    return { about: about.length === 0 ? about : keptAbout(about, this.#named()) };
  }

  /** Drops the rows of the notes removed ten minutes or more before `at`, all but the newest id's. */
  #purge(at: number): void {
    // Before any row goes: the first note's time is recorded while some row still shows it.
    this.#anchor();
    const cutoff = at - NOTE_PUT_BACK_MS;
    // What the expired put-backs cited no longer needs the sources, unless a note still names them.
    const cited = this.#storage.sql.exec("SELECT refs FROM notes WHERE gone IS NOT NULL AND gone <= ? AND refs IS NOT NULL", cutoff).toArray();
    this.#storage.sql.exec("DELETE FROM notes WHERE gone IS NOT NULL AND gone <= ? AND id < (SELECT max(id) FROM notes)", cutoff);
    // The newest id's row stays, to say the id was given: its refs are swept once and let go, or every change would sweep them again.
    this.#storage.sql.exec("UPDATE notes SET refs = NULL WHERE gone IS NOT NULL AND gone <= ? AND refs IS NOT NULL", cutoff);
    this.#sources.sweep(
      cited.flatMap((row) => (refsOf(row.refs) ?? []).map((ref) => ref.source)),
      at,
    );
  }

  #kept(): number {
    return integer(this.#storage.sql.exec("SELECT count(*) AS kept FROM notes WHERE gone IS NULL").one().kept);
  }

  /** Whether `adding` more notes fit: the store holds `MAX_NOTES` facts, whatever its age. */
  /** How many told notes are kept (`Note.told`). */
  #toldKept(): number {
    return integer(this.#storage.sql.exec("SELECT count(*) AS kept FROM notes WHERE gone IS NULL AND note_told IS NOT NULL").one().kept);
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
    const found = firstKept(this.#storage.kv.get(NOTES_FIRST_KEY), () => this.#storage.sql.exec("SELECT min(at) AS first FROM notes").one().first, at);
    if (found?.record === true) {
      this.#storage.kv.put(NOTES_FIRST_KEY, found.first);
    }
    return found?.first;
  }

  /** The notes kept now that `target` names, in order of id. */
  #targets(target: NoteTarget): Row[] {
    const { sql } = this.#storage;
    const kept = `SELECT ${NOTE_COLUMNS} FROM notes WHERE gone IS NULL AND`;
    if ("ids" in target) {
      const ids = [...new Set(target.ids)].sort((a, b) => a - b);
      return ids.flatMap((id) => sql.exec(`${kept} id = ?`, id).toArray());
    }
    if ("batch" in target) {
      return isNoteBatch(target.batch) ? sql.exec(`${kept} batch = ? ORDER BY id`, target.batch).toArray() : [];
    }
    return sql.exec(`${kept} id <= ? ORDER BY id`, target.through).toArray();
  }
}

/** What the page gate reads of the rest of the store, in the step that writes. */
interface PageReads {
  readonly note: PageRoom["note"];
  readonly named: PageRoom["named"];
  readonly keeping: PageRoom["keeping"];
}

/**
 * The pages, in the clear: a row a page, its payload the sealed store's own as JSON. Every write and removal is planned by the one gate
 * (`@sylo/loop/page-gate`) in the step that keeps it; a removed page's row goes at once.
 */
class SqlPages implements PageStore {
  readonly #storage: DurableObjectStorage;
  readonly #reads: PageReads;
  /** Told of each page kept, changed or removed, as it is: ids and versions. */
  watch: PageWatch | undefined;

  constructor(storage: DurableObjectStorage, reads: PageReads) {
    this.#storage = storage;
    this.#reads = reads;
  }

  get(which: { readonly id: string } | { readonly address: string }): Promise<Page | undefined> {
    const page = "id" in which ? this.#page(which.id) : this.#all().find((each) => each.address === which.address);
    return Promise.resolve(page === undefined ? undefined : this.#weighed(page));
  }

  list(page: { readonly limit: number; readonly before?: PageCursor }): Promise<readonly Page[]> {
    const { before } = page;
    const rows = this.#storage.sql
      .exec(
        "SELECT id, at, version, page FROM pages WHERE (? IS NULL OR at < ? OR (at = ? AND id < ?)) ORDER BY at DESC, id DESC LIMIT ?",
        before?.at ?? null,
        before?.at ?? null,
        before?.at ?? null,
        before?.id ?? null,
        page.limit,
      )
      .toArray();
    return Promise.resolve(rows.flatMap((row) => this.#read(row)).map((each) => this.#weighed(each)));
  }

  count(): Promise<number> {
    return Promise.resolve(this.#count());
  }

  async write(target: PageTarget, article: string, expectedVersion: number, writer: PageWriter, at: number): Promise<PageWrite> {
    return this.#storage.transactionSync((): PageWrite => {
      const plan = planPageWrite(this.#room(), target, article, expectedVersion, writer, at);
      if (plan.outcome === "write") {
        this.#keep(plan.page);
      }
      return "page" in plan.answer ? { ...plan.answer, page: this.#weighed(plan.answer.page) } : plan.answer;
    });
  }

  async setImportance(id: string, expectedVersion: number, importance: number): Promise<PageImportance> {
    return this.#storage.transactionSync((): PageImportance => {
      const page = this.#page(id);
      if (page === undefined) {
        return { outcome: "gone" };
      }
      if (page.version !== expectedVersion) {
        return { outcome: "changed", page: this.#weighed(page) };
      }
      const set = importanceSet(page, importance);
      this.#keep(set);
      return { outcome: "done", page: set };
    });
  }

  /** `page` with the importance it shows: the person's, else worked out from the facts it cites now. */
  #weighed(page: Page): Page {
    return withImportance(page, this.#reads.note);
  }

  // `at` is for the sealed store's: what is left of a removed page there says when it went. Here nothing is left.
  async remove(id: string, expectedVersion: number, writer: PageWriter, _at: number): Promise<PageRemoval> {
    return this.#storage.transactionSync((): PageRemoval => {
      const plan = planPageRemoval(this.#room(), id, expectedVersion, writer);
      if (plan.outcome === "answer") {
        return plan.answer.outcome === "changed" ? { ...plan.answer, page: this.#weighed(plan.answer.page) } : plan.answer;
      }
      this.#drop(id, plan.page.version + 1);
      return { outcome: "done", id, version: plan.page.version + 1 };
    });
  }

  /**
   * Cuts what cites one of `ids` from every page `which` chooses, in the caller's step: a page left with nothing and no pin goes, and so does
   * a page that doesn't read, which may hold the notes' words and can't be cut.
   */
  forgetNotes(ids: ReadonlySet<number>, at: number, which: (page: Page) => boolean = () => true): void {
    if (ids.size === 0) {
      return;
    }
    for (const row of this.#storage.sql.exec("SELECT id, at, version, page FROM pages ORDER BY id").toArray()) {
      const [page] = this.#read(row);
      if (page === undefined) {
        this.#drop(string(row.id), integer(row.version) + 1);
        continue;
      }
      const forgot = which(page) ? cutFrom(page, ids, at) : undefined;
      if (forgot?.outcome === "gone") {
        this.#drop(page.id, page.version + 1);
      } else if (forgot !== undefined) {
        this.#keep(forgot.page);
      }
    }
  }

  #keep(page: Page): void {
    this.#storage.sql.exec(
      "INSERT OR REPLACE INTO pages (id, at, version, page) VALUES (?, ?, ?, ?)",
      page.id,
      page.at,
      page.version,
      JSON.stringify(pagePayload("plain", page)),
    );
    this.watch?.(page.id);
  }

  /** Removes a page's row, at the version its removal took. */
  #drop(id: string, version: number): void {
    this.#storage.sql.exec("DELETE FROM pages WHERE id = ?", id);
    this.watch?.(id, version);
  }

  #room(): PageRoom {
    return {
      identities: () => this.#all(),
      page: (id) => this.#page(id),
      count: () => this.#count(),
      named: this.#reads.named,
      note: this.#reads.note,
      // The person's own words in the main thread: a side thread can be erased, and with it what a page would lean on.
      message: (seq) => this.#storage.sql.exec("SELECT 1 FROM transcript WHERE seq = ? AND author = 'person' AND thread IS NULL", seq).toArray().length > 0,
      keeping: this.#reads.keeping,
      newId: () => drawId(),
    };
  }

  #count(): number {
    return integer(this.#storage.sql.exec("SELECT count(*) AS kept FROM pages").one().kept);
  }

  #page(id: string): Page | undefined {
    const row = this.#storage.sql.exec("SELECT id, at, version, page FROM pages WHERE id = ?", id).toArray()[0];
    return row === undefined ? undefined : this.#read(row)[0];
  }

  #all(): Page[] {
    return this.#storage.sql
      .exec("SELECT id, at, version, page FROM pages ORDER BY id")
      .toArray()
      .flatMap((row) => this.#read(row));
  }

  /** A row's page, or none for a payload no store would keep. */
  #read(row: Row): Page[] {
    let payload: unknown;
    try {
      payload = JSON.parse(string(row.page));
    } catch {
      return [];
    }
    const page =
      typeof payload === "object" && payload !== null ? readPage(payload as Record<string, unknown>, string(row.id), integer(row.version)) : undefined;
    return page === undefined ? [] : [page];
  }
}

class SqlCheckpoints implements CheckpointStore {
  readonly #sql: SqlStorage;

  constructor(sql: SqlStorage) {
    this.#sql = sql;
  }

  put(key: string, checkpoint: Uint8Array): Promise<void> {
    this.#sql.exec("INSERT OR REPLACE INTO checkpoints (key, data) VALUES (?, ?)", key, checkpoint.slice().buffer);
    return Promise.resolve();
  }

  get(key: string): Promise<Uint8Array | undefined> {
    const data = this.#sql.exec("SELECT data FROM checkpoints WHERE key = ?", key).toArray()[0]?.data;
    if (data === undefined) {
      return Promise.resolve(undefined);
    }
    if (!(data instanceof ArrayBuffer)) {
      throw new TypeError("expected a blob column");
    }
    return Promise.resolve(new Uint8Array(data));
  }

  delete(key: string): Promise<void> {
    this.#sql.exec("DELETE FROM checkpoints WHERE key = ?", key);
    return Promise.resolve();
  }

  /** The keys that start with `prefix`. */
  keys(prefix: string): string[] {
    return this.#sql
      .exec("SELECT key FROM checkpoints WHERE substr(key, 1, ?) = ?", prefix.length, prefix)
      .toArray()
      .map((row) => String(row.key));
  }
}

/** Your Sylo's message from its row: its words, and the import it ends where it names one (kept where a person's import message keeps the source it names). */
function readSyloMessage(row: Row): Committed<SyloMessage> {
  const runId = optionalString(row.run_id);
  const thread = optionalString(row.thread);
  const source = row.kind === "import" ? optionalString(row.source) : undefined;
  return {
    from: "sylo",
    seq: integer(row.seq),
    at: integer(row.at),
    text: string(row.text),
    messageId: string(row.message_id),
    ...(runId === undefined ? {} : { runId }),
    ...(thread === undefined ? {} : { thread }),
    ...(source === undefined ? {} : { source }),
  };
}

function readMessage(row: Row): CommittedRecord {
  if (row.author === "sylo") {
    return readSyloMessage(row);
  }
  const seq = integer(row.seq);
  const at = integer(row.at);
  const text = string(row.text);
  const runId = optionalString(row.run_id);
  const thread = optionalString(row.thread);
  const source = optionalString(row.source);
  const cardId = optionalString(row.card_id);
  return {
    from: "person",
    seq,
    at,
    text,
    clientMessageId: string(row.client_message_id),
    ...(runId === undefined ? {} : { runId }),
    ...(cardId === undefined ? {} : { cardId }),
    ...(thread === undefined ? {} : { thread }),
    ...(row.kind === "import" && source !== undefined ? { importSource: source } : {}),
    ...attachmentsOf(row.attachments),
    ...replyToOf(row.reply_to),
    ...(row.kind === "slack" ? { via: "slack" as const } : {}),
    ...(row.kind === "voice" && source !== undefined ? { voice: JSON.parse(source) as { ms: number; clip?: string } } : {}),
    // A tap's origin that reads as neither mark is read as the cautious one: it states nothing the person said.
    ...(row.kind === "tap" ? { tapped: source === "own" ? ("own" as const) : ("outside" as const) } : {}),
  };
}

/** The attachments a message row holds, when they read as the protocol's references. */
function attachmentsOf(value: SqlStorageValue | undefined): { readonly attachments: readonly AttachmentRef[] } | Record<string, never> {
  if (typeof value !== "string") {
    return {};
  }
  const read = messageAttachmentsSchema.safeParse(JSON.parse(value));
  return read.success ? { attachments: read.data } : {};
}

/** A message's structured member as its column keeps it: JSON, or null when the message has none. */
function jsonOrNull(value: unknown): string | null {
  return value === undefined ? null : JSON.stringify(value);
}

/** The message a row's reply answers, when it reads as the protocol's `replyTo`; a damaged one is left out, not guessed at. */
function replyToOf(value: SqlStorageValue | undefined): { readonly replyTo: { readonly messageId: string; readonly quote: string } } | Record<string, never> {
  if (typeof value !== "string") {
    return {};
  }
  const read = replyToSchema.safeParse(JSON.parse(value));
  return read.success ? { replyTo: read.data } : {};
}

/**
 * A thread's messages are found by its id and `seq` (the page around a message, a thread's newest page, an erasure): without this index each read
 * walks the whole transcript, and a short old thread is the worst case. Made once, over what the transcript already holds, at every start after.
 */
function addTranscriptThreadIndex(sql: SqlStorage): void {
  sql.exec("CREATE INDEX IF NOT EXISTS transcript_by_thread ON transcript (thread, seq)");
}

/** A transcript made before replies named their message has no column for it: it gets one, empty, once. */
function addReplyToColumn(sql: SqlStorage): void {
  const held = sql
    .exec("PRAGMA table_info(transcript)")
    .toArray()
    .map((column) => column.name);
  if (!held.includes("reply_to")) {
    sql.exec("ALTER TABLE transcript ADD COLUMN reply_to TEXT");
  }
}

/** A transcript made before attachments has no column for them: it gets one, empty, once. */
function addAttachmentsColumn(sql: SqlStorage): void {
  const held = sql
    .exec("PRAGMA table_info(transcript)")
    .toArray()
    .map((column) => column.name);
  if (!held.includes("attachments")) {
    sql.exec("ALTER TABLE transcript ADD COLUMN attachments TEXT");
  }
}

/** A transcript made before the server wrote messages of its own has no kind or source column: it gets them, empty, once. */
function addMessageKindColumns(sql: SqlStorage): void {
  const held = sql
    .exec("PRAGMA table_info(transcript)")
    .toArray()
    .map((column) => column.name);
  for (const name of ["kind", "source"]) {
    if (!held.includes(name)) {
      sql.exec(`ALTER TABLE transcript ADD COLUMN ${name} TEXT`);
    }
  }
}

/**
 * Posts of a feed made before the person could move them have no place: each gets its `at`, made unique (`backfilledPlaces`). Run at every
 * start, not once: code from before places that ran after a rollback writes posts with none, and those are given theirs at the next start.
 */
function addFeedPlaces(storage: DurableObjectStorage): void {
  const { sql } = storage;
  const hasColumn = sql
    .exec("PRAGMA table_info(feed_posts)")
    .toArray()
    .some((column) => column.name === "place");
  if (hasColumn && sql.exec("SELECT 1 AS missing FROM feed_posts WHERE place IS NULL LIMIT 1").toArray().length === 0) {
    return;
  }
  storage.transactionSync(() => {
    if (!hasColumn) {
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

/** Erasures made before a deleted message kept its `clientMessageId` (a random id the client made: no content) have no column for it. */
function addDeletedSends(sql: SqlStorage): void {
  if (
    !sql
      .exec("PRAGMA table_info(erasures)")
      .toArray()
      .some((column) => column.name === "client_message_id")
  ) {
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

/** A transcript or runs table made before messages and runs carried their thread has no column for it: it gets one, empty, once. */
function addThreadColumn(sql: SqlStorage, table: "transcript" | "runs"): void {
  if (
    !sql
      .exec(`PRAGMA table_info(${table})`)
      .toArray()
      .some((column) => column.name === "thread")
  ) {
    sql.exec(`ALTER TABLE ${table} ADD COLUMN thread TEXT`);
  }
}

/** Notes kept before they could change have none of the columns a change needs: each gets them once, as a note of your Sylo's never changed. */
function addNoteColumns(sql: SqlStorage): void {
  const columns = [
    ["by", "TEXT DEFAULT 'sylo'"],
    ["changed", "INTEGER"],
    ["topic", "TEXT"],
    ["source", "TEXT"],
    ["batch", "TEXT"],
    ["seq", "INTEGER"],
    ["version", "INTEGER NOT NULL DEFAULT 1"],
    ["gone", "INTEGER"],
    ["about", "TEXT"],
    ["refs", "TEXT"],
    ["sensitive", "INTEGER"],
    ["fact_key", "TEXT"],
    ["fact_value", "TEXT"],
    ["importance", "REAL"],
    ["importance_by", "TEXT"],
    ["confidence", "REAL"],
    ["seen", "INTEGER"],
    ["last_seen", "INTEGER"],
    ["faded", "INTEGER"],
    ["note_replaced_by", "INTEGER"],
    ["note_merged", "TEXT"],
    ["note_day", "TEXT"],
    ["note_claim", "TEXT"],
    ["note_horizon", "TEXT"],
    ["note_until", "TEXT"],
    ["note_said", "INTEGER"],
    ["note_unmarked", "INTEGER"],
    ["note_chosen", "INTEGER"],
    ["note_outside", "INTEGER"],
    ["note_combined", "INTEGER"],
    ["note_source", "TEXT"],
    ["note_told", "TEXT"],
    ["note_trait", "TEXT"],
  ] as const;
  const held = sql
    .exec("PRAGMA table_info(notes)")
    .toArray()
    .map((column) => column.name);
  for (const [name, type] of columns) {
    if (!held.includes(name)) {
      sql.exec(`ALTER TABLE notes ADD COLUMN ${name} ${type}`);
    }
  }
}

/** Runs kept before they could carry a progress, a brief and steps have no column for them: it gets one, empty, once. */
function addRunDetailColumn(sql: SqlStorage): void {
  if (
    !sql
      .exec("PRAGMA table_info(runs)")
      .toArray()
      .some((column) => column.name === "detail")
  ) {
    sql.exec("ALTER TABLE runs ADD COLUMN detail TEXT");
  }
}

/** A run's mail made before outcomes reached runs has no column for its kind: it gets one, empty (relayed), once. */
function addMailKindColumn(sql: SqlStorage): void {
  if (
    !sql
      .exec("PRAGMA table_info(run_mail)")
      .toArray()
      .some((column) => column.name === "kind")
  ) {
    sql.exec("ALTER TABLE run_mail ADD COLUMN kind TEXT");
  }
}

/** A profile kept before it held what the person would like to be called has no column for it: it gets one, empty, once. */
function addPersonNameColumn(sql: SqlStorage): void {
  if (
    !sql
      .exec("PRAGMA table_info(profile)")
      .toArray()
      .some((column) => column.name === "person_name")
  ) {
    sql.exec("ALTER TABLE profile ADD COLUMN person_name TEXT");
  }
}

/** A library kept before it held pictures has no column that says which item is one: it gets one, 0 (a document), once. */
function addArtifactPictureColumn(sql: SqlStorage): void {
  const held = sql
    .exec("PRAGMA table_info(artifacts)")
    .toArray()
    .map((column) => column.name);
  if (!held.includes("picture")) {
    sql.exec("ALTER TABLE artifacts ADD COLUMN picture INTEGER NOT NULL DEFAULT 0");
  }
  // A library kept before it noted where each document's words came from has no mark for them: NULL, which reads as outside (`ArtifactStore.outside`).
  if (!held.includes("outside")) {
    sql.exec("ALTER TABLE artifacts ADD COLUMN outside INTEGER");
  }
  // When a document went to Trash (ms), while it is there (capability `doc_trash`); NULL for every document kept before, none of which is in it.
  if (!held.includes("trashed")) {
    sql.exec("ALTER TABLE artifacts ADD COLUMN trashed INTEGER");
  }
}

/** A profile kept before the person could add custom words has no column for them: it gets one, empty, once. */
function addProfileWordsColumn(sql: SqlStorage): void {
  if (
    !sql
      .exec("PRAGMA table_info(profile)")
      .toArray()
      .some((column) => column.name === "words")
  ) {
    sql.exec("ALTER TABLE profile ADD COLUMN words TEXT");
  }
}

/** A profile kept before the person could write a personality has no column for it: it gets one, empty, once. */
function addProfilePersonalityColumn(sql: SqlStorage): void {
  if (
    !sql
      .exec("PRAGMA table_info(profile)")
      .toArray()
      .some((column) => column.name === "personality")
  ) {
    sql.exec("ALTER TABLE profile ADD COLUMN personality TEXT");
  }
}

/** A profile kept before the person's details has no column for them: it gets one, empty, once. */
function addProfileDetailsColumn(sql: SqlStorage): void {
  if (
    !sql
      .exec("PRAGMA table_info(profile)")
      .toArray()
      .some((column) => column.name === "details")
  ) {
    sql.exec("ALTER TABLE profile ADD COLUMN details TEXT");
  }
}

/** A profile kept before the people a person books for has no column for them: it gets one, empty, once. */
function addProfilePeopleColumn(sql: SqlStorage): void {
  if (
    !sql
      .exec("PRAGMA table_info(profile)")
      .toArray()
      .some((column) => column.name === "people")
  ) {
    sql.exec("ALTER TABLE profile ADD COLUMN people TEXT");
  }
}

/** A profile kept before the person could take people and details away has no column for what they took: it gets one, empty, once. */
function addProfileGoneColumn(sql: SqlStorage): void {
  if (
    !sql
      .exec("PRAGMA table_info(profile)")
      .toArray()
      .some((column) => column.name === "gone")
  ) {
    sql.exec("ALTER TABLE profile ADD COLUMN gone TEXT");
  }
}

/** The clips of voice messages, in the clear as everything of this store is: test data only. */
class SqlVoice implements VoiceStore {
  readonly #sql: SqlStorage;

  constructor(sql: SqlStorage) {
    this.#sql = sql;
  }

  async put(clip: VoiceClip): Promise<boolean> {
    if (!isClip(clip) || !fitsCaps(await this.usage(), clip.bytes.length)) {
      return false;
    }
    this.#sql.exec(
      "INSERT OR REPLACE INTO voice_clips (id, at, thread, format, ms, bytes) VALUES (?, ?, ?, ?, ?, ?)",
      clip.id,
      clip.at,
      clip.thread ?? null,
      clip.format,
      clip.ms,
      buffer(clip.bytes),
    );
    return true;
  }

  async get(id: string): Promise<VoiceClip | undefined> {
    const row = this.#sql.exec("SELECT id, at, thread, format, ms, bytes FROM voice_clips WHERE id = ?", id).toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    const thread = row.thread === null ? undefined : string(row.thread);
    return {
      id: string(row.id),
      at: integer(row.at),
      format: string(row.format) as VoiceFormat,
      ms: integer(row.ms),
      bytes: blob(row.bytes),
      ...(thread === undefined ? {} : { thread }),
    };
  }

  async remove(id: string): Promise<boolean> {
    return this.#sql.exec("DELETE FROM voice_clips WHERE id = ? RETURNING id", id).toArray().length > 0;
  }

  async usage(): Promise<{ readonly count: number; readonly bytes: number }> {
    const row = this.#sql.exec("SELECT count(*) AS count, coalesce(sum(length(bytes)), 0) AS bytes FROM voice_clips").one();
    return { count: integer(row.count), bytes: integer(row.bytes) };
  }
}

const WORK_LEDGER_PLAIN_KEYS = {
  ask: "work-ledger.next.ask",
  hold: "work-ledger.next.hold",
  question: "work-ledger.next.question",
  coding: "work-ledger.next.coding",
} as const;

/** The stretches a row's words were written in, as the clear column keeps them: a JSON list, null when it holds none. */
const seenColumn = (row: LedgerRow): string | null => {
  const seen = seenOf(row);
  return seen === undefined ? null : JSON.stringify(seen);
};

/** The ids of the rows whose words a message may have fed, from the clear columns (as the sealed store does): two bindings, both the JSON list of the messages' numbers. */
const WORK_LEDGER_NAMING =
  "SELECT id FROM work_ledger WHERE EXISTS (SELECT 1 FROM json_each(work_ledger.froms) AS f, json_each(?) AS g WHERE f.value = g.value) OR EXISTS (SELECT 1 FROM json_each(work_ledger.seen) AS r, json_each(?) AS g WHERE json_extract(r.value, '$.from') <= g.value AND json_extract(r.value, '$.to') >= g.value)";

/** The work ledger, in the clear as everything of this store is: test data only. */
class SqlWorkLedger implements WorkLedgerStore {
  readonly #storage: DurableObjectStorage;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
  }

  async put(row: LedgerRow, now: number): Promise<void> {
    const { sql } = this.#storage;
    const open = isOpenRow(row) ? 1 : 0;
    this.#storage.transactionSync(() => {
      const held = sql.exec("SELECT open FROM work_ledger WHERE id = ?", row.id).toArray()[0];
      if (open === 1 && (held === undefined || held.open !== 1)) {
        const count = integer(sql.exec("SELECT count(*) AS n FROM work_ledger WHERE open = 1").one().n);
        if (count >= MAX_OPEN_ROWS) {
          throw new LedgerRefused(`The ledger already holds ${MAX_OPEN_ROWS} open rows. Close some with sylo ledger close first.`);
        }
      }
      sql.exec(
        "INSERT INTO work_ledger (id, kind, open, thread, froms, seen, at, updated, row) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, open = excluded.open, thread = excluded.thread, froms = excluded.froms, seen = excluded.seen, at = excluded.at, updated = excluded.updated, row = excluded.row",
        row.id,
        row.kind,
        open,
        row.thread ?? null,
        JSON.stringify(messagesOf(row)),
        seenColumn(row),
        row.at,
        row.updated,
        JSON.stringify(row),
      );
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
    return this.#read(this.#storage.sql.exec("SELECT row FROM work_ledger WHERE id = ?", id).toArray())[0];
  }

  async open(): Promise<readonly LedgerRow[]> {
    return this.#read(this.#storage.sql.exec("SELECT row FROM work_ledger WHERE open = 1 ORDER BY at, id").toArray());
  }

  async closed(limit: number, thread: string | undefined): Promise<readonly LedgerRow[]> {
    return this.#read(
      this.#storage.sql
        .exec("SELECT row FROM work_ledger WHERE open = 0 AND thread IS ? ORDER BY updated DESC, id DESC LIMIT ?", thread ?? null, limit)
        .toArray(),
    );
  }

  async nextId(kind: "ask" | "hold" | "question" | "coding"): Promise<string> {
    const { kv } = this.#storage;
    const key = WORK_LEDGER_PLAIN_KEYS[kind];
    return this.#storage.transactionSync(() => {
      const stored: unknown = kv.get(key);
      const n = typeof stored === "number" && Number.isInteger(stored) && stored > 0 ? stored : 1;
      kv.put(key, n + 1);
      return `${{ ask: "a", hold: "h", question: "q", coding: "c" }[kind]}${n}`;
    });
  }

  async eraseThread(thread: string, said: SaidFrom): Promise<number> {
    const { sql } = this.#storage;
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

  async eraseMessages(seqs: readonly number[], said: SaidFrom): Promise<number> {
    if (seqs.length === 0) {
      return 0;
    }
    const { sql } = this.#storage;
    const listed = JSON.stringify(seqs);
    const gone = new Set(seqs);
    // The rows the messages may have fed, found from the clear columns; what is said is read first, outside the transaction that changes them.
    const named = sql
      .exec(WORK_LEDGER_NAMING, listed, listed)
      .toArray()
      .map((each) => string(each.id));
    const words = new Map<string, string>();
    for (const id of named) {
      const held = this.#read(sql.exec("SELECT row FROM work_ledger WHERE id = ?", id).toArray())[0];
      const text = held?.kind === "ask" && needsWordsFrom(held, seqs) ? await said(held.seqs.filter((seq) => !gone.has(seq))) : undefined;
      if (text !== undefined) {
        words.set(id, text);
      }
    }
    return this.#storage.transactionSync(() => {
      for (const id of named) {
        const held = this.#read(sql.exec("SELECT row FROM work_ledger WHERE id = ?", id).toArray())[0];
        // Each loses exactly the words the messages fed (`withoutMessages`).
        const kept = held === undefined ? null : withoutMessages(held, seqs, words.get(id));
        if (kept === null) {
          sql.exec("DELETE FROM work_ledger WHERE id = ?", id);
        } else {
          sql.exec(
            "UPDATE work_ledger SET froms = ?, seen = ?, row = ? WHERE id = ?",
            JSON.stringify(messagesOf(kept)),
            seenColumn(kept),
            JSON.stringify(kept),
            kept.id,
          );
        }
      }
      return named.length;
    });
  }

  async clear(): Promise<number> {
    return this.#deleted("WHERE 1 = 1");
  }

  async remove(ids: readonly string[]): Promise<number> {
    return ids.length === 0 ? 0 : this.#deleted("WHERE id IN (SELECT value FROM json_each(?))", JSON.stringify(ids));
  }

  async counts(): Promise<{ readonly open: number; readonly closed: number }> {
    const row = this.#storage.sql.exec("SELECT coalesce(sum(open), 0) AS open, count(*) AS total FROM work_ledger").one();
    return { open: integer(row.open), closed: integer(row.total) - integer(row.open) };
  }

  #deleted(where: string, ...bindings: (string | number)[]): number {
    const { sql } = this.#storage;
    return this.#storage.transactionSync(() => {
      const n = integer(sql.exec(`SELECT count(*) AS n FROM work_ledger ${where}`, ...bindings).one().n);
      sql.exec(`DELETE FROM work_ledger ${where}`, ...bindings);
      return n;
    });
  }

  #read(rows: readonly Record<string, SqlStorageValue>[]): LedgerRow[] {
    return rows.flatMap((row): LedgerRow[] => {
      try {
        const parsed = ledgerRowSchema.safeParse(JSON.parse(string(row.row)));
        return parsed.success ? [parsed.data] : [];
      } catch {
        return [];
      }
    });
  }
}

/** The person's own activity log, in the clear as everything of this store is: test data only. */
class SqlActivity implements ActivityStore {
  readonly #storage: DurableObjectStorage;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
  }

  async append(event: AuditEvent, now: number): Promise<number> {
    const { sql, kv } = this.#storage;
    return this.#storage.transactionSync(() => {
      const stored: unknown = kv.get("activity.next");
      const seq = typeof stored === "number" && Number.isInteger(stored) && stored > 0 ? stored : 1;
      kv.put("activity.next", seq + 1);
      sql.exec("INSERT INTO activity (seq, at, event) VALUES (?, ?, ?)", seq, event.at, JSON.stringify(event));
      sql.exec("DELETE FROM activity WHERE at < ?", now - ACTIVITY_AGE_MS);
      sql.exec("DELETE FROM activity WHERE seq <= (SELECT seq FROM activity ORDER BY seq DESC LIMIT 1 OFFSET ?)", MAX_ACTIVITY_EVENTS);
      return seq;
    });
  }

  async page(before: number | undefined, limit: number, now: number): Promise<{ readonly entries: readonly ActivityEntry[]; readonly more: boolean }> {
    const rows = this.#storage.sql
      .exec(
        "SELECT seq, event FROM activity WHERE seq < ? AND at >= ? ORDER BY seq DESC LIMIT ?",
        before ?? Number.MAX_SAFE_INTEGER,
        now - ACTIVITY_AGE_MS,
        limit + 1,
      )
      .toArray();
    const entries = rows.slice(0, limit).flatMap((row): ActivityEntry[] => {
      const parsed = auditEventSchema.safeParse(JSON.parse(string(row.event)));
      return parsed.success ? [{ seq: integer(row.seq), event: parsed.data }] : [];
    });
    return { entries, more: rows.length > limit };
  }

  async count(): Promise<number> {
    return integer(this.#storage.sql.exec("SELECT count(*) AS n FROM activity").one().n);
  }
}

// A row that isn't an entry is passed over; the parser's error is never thrown, since its message quotes the row.
function plainClientLog(text: string, seq: number): ClientLogRecord | undefined {
  try {
    const entry: unknown = JSON.parse(text);
    return typeof entry === "object" && entry !== null ? clientLogRecordOf({ ...entry, seq }) : undefined;
  } catch {
    return undefined;
  }
}

/** The devices' own diagnostic log, in the clear as everything of this store is: test data only. */
class SqlClientLog implements ClientLogStore {
  readonly #storage: DurableObjectStorage;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
  }

  async append(entries: readonly KeptClientLog[], now: number): Promise<number> {
    const { sql, kv } = this.#storage;
    if (entries.length === 0) {
      return 0;
    }
    return this.#storage.transactionSync(() => {
      const stored: unknown = kv.get("client-log.next");
      let seq = typeof stored === "number" && Number.isInteger(stored) && stored > 0 ? stored : 1;
      const firstSeq = seq;
      for (const entry of entries) {
        sql.exec("INSERT INTO client_logs (seq, at, bytes, entry) VALUES (?, ?, ?, ?)", seq, entry.at, clientLogBytes(entry, seq), JSON.stringify(entry));
        seq += 1;
      }
      kv.put("client-log.next", seq);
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
    const rows = this.#storage.sql
      .exec(
        "SELECT seq, entry FROM client_logs WHERE seq < ? AND at >= ? ORDER BY seq DESC LIMIT ?",
        before ?? Number.MAX_SAFE_INTEGER,
        Math.max(since ?? 0, now - CLIENT_LOG_AGE_MS),
        limit + 1,
      )
      .toArray();
    const entries = rows.slice(0, limit).flatMap((row): ClientLogRecord[] => {
      const record = plainClientLog(string(row.entry), integer(row.seq));
      return record === undefined ? [] : [record];
    });
    return { entries, more: rows.length > limit };
  }

  async usage(): Promise<{ readonly count: number; readonly bytes: number }> {
    const row = this.#storage.sql.exec("SELECT count(*) AS count, coalesce(sum(bytes), 0) AS bytes FROM client_logs").one();
    return { count: integer(row.count), bytes: integer(row.bytes) };
  }
}

/** The receipts your Sylo left under its replies, in the clear as everything of this store is: test data only. */
class SqlReceipts implements ReceiptStore {
  readonly #storage: DurableObjectStorage;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
  }

  async keep(receipt: KeptReceipt, now: number, how?: { readonly replacing: true }): Promise<void> {
    const { sql, kv } = this.#storage;
    this.#storage.transactionSync(() => {
      if (how?.replacing === true) {
        for (const row of sql.exec("SELECT seq, receipt FROM receipts ORDER BY seq DESC LIMIT ?", MOVE_ON_LOOKS).toArray()) {
          const held = plainReceipt(string(row.receipt));
          if (held?.kind === receipt.kind && held.target === receipt.target && held.turn === receipt.turn && held.change === receipt.change) {
            sql.exec("DELETE FROM receipts WHERE seq = ?", integer(row.seq));
          }
        }
      }
      const stored: unknown = kv.get("receipts.next");
      const seq = typeof stored === "number" && Number.isInteger(stored) && stored > 0 ? stored : 1;
      kv.put("receipts.next", seq + 1);
      sql.exec("INSERT INTO receipts (seq, at, receipt) VALUES (?, ?, ?)", seq, receipt.at, JSON.stringify(receipt));
      sql.exec("DELETE FROM receipts WHERE at < ?", now - RECEIPT_AGE_MS);
      sql.exec("DELETE FROM receipts WHERE seq <= (SELECT seq FROM receipts ORDER BY seq DESC LIMIT 1 OFFSET ?)", MAX_RECEIPTS_KEPT);
    });
  }

  async moveOn(kind: string, target: string, turn: string, change: string, version: number): Promise<boolean> {
    const { sql } = this.#storage;
    for (const row of sql.exec("SELECT seq, receipt FROM receipts ORDER BY seq DESC LIMIT ?", MOVE_ON_LOOKS).toArray()) {
      const held = plainReceipt(string(row.receipt));
      if (held === undefined || held.kind !== kind || held.target !== target || held.turn !== turn || held.change !== change) {
        continue;
      }
      if (held.version === undefined || version <= held.version) {
        return false;
      }
      sql.exec("UPDATE receipts SET receipt = ? WHERE seq = ?", JSON.stringify({ ...held, version }), integer(row.seq));
      return true;
    }
    return false;
  }

  async expire(before: number): Promise<void> {
    this.#storage.sql.exec("DELETE FROM receipts WHERE at < ?", before);
  }

  async latest(limit: number, since: number): Promise<readonly KeptReceipt[]> {
    const rows = this.#storage.sql.exec("SELECT receipt FROM receipts WHERE at >= ? ORDER BY seq DESC LIMIT ?", since, limit).toArray();
    return rows
      .flatMap((row): KeptReceipt[] => {
        const receipt = plainReceipt(string(row.receipt));
        return receipt === undefined ? [] : [receipt];
      })
      .reverse();
  }

  async erasedThread(thread: string): Promise<void> {
    const { sql } = this.#storage;
    for (const row of sql.exec("SELECT seq, receipt FROM receipts").toArray()) {
      if (plainReceipt(string(row.receipt))?.thread === thread) {
        sql.exec("DELETE FROM receipts WHERE seq = ?", integer(row.seq));
      }
    }
  }

  async count(): Promise<number> {
    return integer(this.#storage.sql.exec("SELECT count(*) AS n FROM receipts").one().n);
  }
}

// A row that isn't a receipt is passed over; the parser's error is never thrown, since its message quotes the row.
function plainReceipt(text: string): KeptReceipt | undefined {
  try {
    return receiptOf(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/** The pictures of the person's pages, in the clear as everything of this store is: test data only. */
class SqlPictures implements PictureStore {
  readonly #sql: SqlStorage;

  constructor(sql: SqlStorage) {
    this.#sql = sql;
  }

  async put(picture: PagePicture): Promise<PicturePut> {
    const kept = this.#keep(picture, false);
    return kept.outcome === "present" ? { outcome: "invalid" } : kept;
  }

  async add(picture: PagePicture): Promise<PictureAdd> {
    return this.#keep(picture, true);
  }

  #keep(picture: PagePicture, onlyIfAbsent: boolean): PictureAdd {
    if (!isPicture(picture)) {
      return { outcome: "invalid" };
    }
    const before = this.#sql.exec("SELECT at FROM page_pictures WHERE key = ?", picture.key).toArray()[0];
    if (before !== undefined && onlyIfAbsent) {
      return { outcome: "present" };
    }
    if (before === undefined && !hasRoomForPicture(integer(this.#sql.exec("SELECT count(*) AS count FROM page_pictures").one().count))) {
      return { outcome: "full" };
    }
    const v = before === undefined ? picture.at : Math.max(picture.at, integer(before.at) + 1);
    this.#sql.exec("INSERT OR REPLACE INTO page_pictures (key, at, bytes) VALUES (?, ?, ?)", picture.key, v, buffer(picture.bytes));
    if (picture.credit === undefined) {
      this.#sql.exec("DELETE FROM page_picture_credits WHERE key = ?", picture.key);
    } else {
      this.#sql.exec("INSERT OR REPLACE INTO page_picture_credits (key, credit) VALUES (?, ?)", picture.key, JSON.stringify(picture.credit));
    }
    return { outcome: "kept", v };
  }

  async refs(): Promise<readonly PictureRef[]> {
    return this.#sql
      .exec("SELECT key, at FROM page_pictures ORDER BY at, key")
      .toArray()
      .map((row) => ({ key: string(row.key), v: integer(row.at) }));
  }

  async get(key: string): Promise<PagePicture | undefined> {
    const row = this.#sql.exec("SELECT key, at, bytes FROM page_pictures WHERE key = ?", key).toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    const credit = this.#sql.exec("SELECT credit FROM page_picture_credits WHERE key = ?", key).toArray()[0];
    return {
      key: string(row.key),
      at: integer(row.at),
      bytes: blob(row.bytes),
      ...(credit === undefined ? {} : { credit: JSON.parse(string(credit.credit)) as PictureCredit }),
    };
  }

  async remove(key: string): Promise<boolean> {
    this.#sql.exec("DELETE FROM page_picture_credits WHERE key = ?", key);
    return this.#sql.exec("DELETE FROM page_pictures WHERE key = ? RETURNING key", key).toArray().length > 0;
  }
}

// A person's message that was spoken keeps its length and clip where an import's source goes, and one that is a tap on a quick reply keeps whose label it is there;
// no two are ever on one message.
function kindOf(message: PersonRecord): string | null {
  // Words that came over Slack (`PersonRecord.via`): their own kind, so the mark is kept with the row and read back with it.
  if (message.via !== undefined) {
    return "slack";
  }
  if (message.voice !== undefined) {
    return "voice";
  }
  if (message.tapped !== undefined) {
    return "tap";
  }
  return message.importSource === undefined ? null : "import";
}

function sourceOf(message: PersonRecord): string | null {
  if (message.voice !== undefined) {
    return JSON.stringify(message.voice);
  }
  return message.tapped ?? message.importSource ?? null;
}

function asPerson(message: Committed): Committed<PersonMessage> {
  if (message.from !== "person") {
    throw new TypeError("expected a message from the person");
  }
  return message;
}

function asSylo(message: Committed): Committed<SyloMessage> {
  if (message.from !== "sylo") {
    throw new TypeError("expected a message from your Sylo");
  }
  return message;
}

function readRun(row: Row): Run {
  const endedAt = row.ended_at === null ? undefined : integer(row.ended_at);
  const label = optionalString(row.label);
  const thread = optionalString(row.thread);
  return {
    runId: string(row.run_id),
    kind: oneOf(row.kind, runKinds),
    status: oneOf(row.status, runStatuses),
    startedAt: integer(row.started_at),
    ...(endedAt === undefined ? {} : { endedAt }),
    title: string(row.title),
    ...(label === undefined ? {} : { label }),
    ...(thread === undefined ? {} : { thread }),
    ...readDetailColumn(row.detail),
  };
}

function readMail(row: Row): RunMail {
  const seq = row.seq === null ? undefined : integer(row.seq);
  const base = { id: integer(row.id), runId: string(row.run_id), at: integer(row.at), text: string(row.text) };
  if (seq !== undefined) {
    return { ...base, from: "person", seq };
  }
  return { ...base, from: row.kind === "outcome" ? "outcome" : "relay" };
}

/** A note's subjects as their column holds them: JSON, or nothing for none. */
function aboutColumn(about: readonly NoteSubject[] | undefined): string | null {
  return about === undefined || about.length === 0 ? null : JSON.stringify(about.map(({ name, kind }) => ({ name, kind })));
}

/** What an `about` column says a note is about: read as the sealed store reads a payload's, so nothing it would refuse is a subject here. */
function aboutOf(column: SqlStorageValue | undefined): NoteSubject[] | undefined {
  const kept = column === undefined ? undefined : optionalString(column);
  if (kept === undefined) {
    return undefined;
  }
  try {
    return readAbout(JSON.parse(kept));
  } catch {
    return undefined;
  }
}

/** The refs a column holds, read as the sealed store reads a payload's: nothing a note would refuse is a ref here. */
function refsOf(column: SqlStorageValue | undefined): SourceRef[] | undefined {
  const kept = column === undefined ? undefined : optionalString(column);
  if (kept === undefined) {
    return undefined;
  }
  try {
    return readSources(JSON.parse(kept));
  } catch {
    return undefined;
  }
}

function unit(value: SqlStorageValue | undefined): number | undefined {
  return typeof value === "number" ? value : undefined;
}

function readNote(row: Row): Note {
  const [topic, from, batch, about] = [optionalString(row.topic), optionalString(row.source), optionalString(row.batch), aboutOf(row.about)];
  return {
    id: integer(row.id),
    at: integer(row.at),
    // A note kept before notes said who wrote them is your Sylo's: only it could keep one then.
    by: noteAuthors.find((author) => author === row.by) ?? "sylo",
    text: string(row.text),
    ...(row.changed === null ? {} : { changed: integer(row.changed) }),
    ...(topic === undefined ? {} : { topic }),
    ...(about === undefined ? {} : { about }),
    ...(from === undefined ? {} : { from }),
    ...(batch === undefined ? {} : { batch }),
    ...(row.seq === null ? {} : { seq: integer(row.seq) }),
    ...readMarks(row),
    ...readWeights(row),
    version: integer(row.version),
  };
}

/** Where a note was learned and what is known of it: its refs, its mark, its key and its value. */
function readMarks(row: Row): Pick<Note, "sources" | "sensitive" | "key" | "value" | "told"> {
  const [sources, key, value] = [refsOf(row.refs), optionalString(row.fact_key), optionalString(row.fact_value)];
  const told = TOLD_KINDS.find((kind) => kind === row.note_told);
  return {
    ...(told === undefined ? {} : { told }),
    ...(sources === undefined ? {} : { sources }),
    ...(row.sensitive === 1 ? { sensitive: true as const } : {}),
    ...(key === undefined ? {} : { key }),
    ...(value === undefined ? {} : { value }),
  };
}

/** What a note weighs. */
function readWeights(
  row: Row,
): Pick<
  Note,
  | "unmarked"
  | "chosen"
  | "outside"
  | "combined"
  | "importance"
  | "importanceBy"
  | "confidence"
  | "seen"
  | "lastSeen"
  | "faded"
  | "replacedBy"
  | "merged"
  | "day"
  | "claim"
  | "trait"
  | "horizon"
  | "until"
  | "said"
  | "source"
> {
  const [importance, confidence] = [unit(row.importance), unit(row.confidence)];
  const source = sourceColumn(row.note_source);
  return {
    ...(source === undefined ? {} : { source }),
    ...(importance === undefined ? {} : { importance }),
    ...(row.importance_by === "you" ? { importanceBy: "you" as const } : {}),
    ...(confidence === undefined ? {} : { confidence }),
    ...(typeof row.seen === "number" ? { seen: integer(row.seen) } : {}),
    ...(typeof row.last_seen === "number" ? { lastSeen: integer(row.last_seen) } : {}),
    ...readFaded(row),
    ...(isDay(row.note_day) ? { day: row.note_day } : {}),
    ...(isClaim(row.note_claim) ? { claim: row.note_claim } : {}),
    ...readTraitColumn(row.note_trait),
    ...(isHorizon(row.note_horizon) ? { horizon: row.note_horizon } : {}),
    ...(isDay(row.note_until) ? { until: row.note_until } : {}),
    ...(row.note_said === 1 ? { said: true as const } : {}),
    ...(row.note_unmarked === 1 ? { unmarked: true as const } : {}),
    ...(row.note_chosen === 1 ? { chosen: true as const } : {}),
    ...(row.note_outside === 1 ? { outside: true as const } : {}),
    ...(row.note_combined === 1 ? { combined: true as const } : {}),
  };
}

/** The source a note's column holds: none when it holds nothing, and your Sylo's conversation when it holds what this version cannot read (`readStoredSource`). */
function sourceColumn(value: SqlStorageValue | undefined): WorkSource | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  try {
    return readStoredSource(JSON.parse(value));
  } catch {
    return readStoredSource(null);
  }
}

// The schema's types and checks make these hold; they stand in for casts, so a broken row fails loudly instead of reaching a client.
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

/** A document's mark as its column holds it: 1 outside, 0 not, NULL none. */
function outsideRead(value: SqlStorageValue | undefined): boolean | undefined {
  if (value === 1 || value === 0) {
    return value === 1;
  }
  return undefined;
}

function outsideColumn(mark: boolean | undefined): 1 | 0 | null {
  if (mark === undefined) {
    return null;
  }
  return mark ? 1 : 0;
}

/** The documents your Sylo writes, in the clear: for local development only, with the same shape and rules as the sealed ones (`SealedArtifacts`). */
class SqlArtifacts implements ArtifactStore {
  readonly #storage: DurableObjectStorage;
  readonly #totals: LibraryTotals | undefined;

  constructor(storage: DurableObjectStorage, totals: LibraryTotals | undefined) {
    this.#storage = storage;
    this.#totals = totals;
  }

  async create(input: NewArtifact): Promise<ArtifactRef> {
    const checked = checkedWrite(input.title, input.text, input.picture);
    const text = checked.text as string;
    const bytes = checked.bytes as number;
    return this.#storage.transactionSync(() => {
      if (this.#row(input.id) !== undefined) {
        throw new ArtifactRefused("invalid");
      }
      if (!hasRoom(this.#usage(), bytes, true, this.#totals)) {
        throw new ArtifactRefused("full");
      }
      this.#storage.sql.exec(
        `INSERT INTO artifacts (id, at, changed, version, state, kept, bytes, seq, run_id, thread, title, excerpt, body, picture, outside)
         VALUES (?, ?, ?, 1, ?, 0, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
        input.id,
        input.now,
        input.now,
        input.state,
        bytes,
        input.runId ?? null,
        input.thread ?? null,
        checked.title as string,
        checked.excerpt as string,
        text,
        kindColumn(input),
        input.outside ? 1 : 0,
      );
      return this.#ref(this.#row(input.id) as Row);
    });
  }

  async revise(id: string, change: ArtifactChange, expectedVersion: number, now: number): Promise<ArtifactRef | undefined> {
    const checked = checkedWrite(change.title, change.text);
    return this.#storage.transactionSync(() => {
      const row = this.#row(id);
      if (row === undefined) {
        return undefined;
      }
      if (integer(row.version) !== expectedVersion) {
        throw new ArtifactRefused("stale");
      }
      if (this.#unchanged(row, change, checked)) {
        return this.#ref(row);
      }
      const bytes = checked.bytes ?? integer(row.bytes);
      this.#needRoom(row, bytes);
      this.#storage.sql.exec(
        "UPDATE artifacts SET title = ?, excerpt = ?, body = ?, bytes = ?, state = ?, outside = ?, version = version + 1, changed = ? WHERE id = ?",
        checked.title ?? string(row.title),
        checked.excerpt ?? string(row.excerpt),
        checked.text ?? string(row.body),
        bytes,
        change.state ?? string(row.state),
        outsideColumn(outsideAfter(outsideRead(row.outside), change)),
        Math.max(now, integer(row.changed)),
        id,
      );
      return this.#ref(this.#row(id) as Row);
    });
  }

  // Whether a change asks for what the document already holds.
  #unchanged(row: Row, change: ArtifactChange, checked: ReturnType<typeof checkedWrite>): boolean {
    return (
      (checked.title === undefined || checked.title === string(row.title)) &&
      (checked.text === undefined || checked.text === string(row.body)) &&
      (change.state === undefined || change.state === string(row.state))
    );
  }

  // The caps count the body this one replaces as gone.
  #needRoom(row: Row, bytes: number): void {
    const held = this.#usage();
    if (!hasRoom({ count: held.count, bytes: held.bytes - integer(row.bytes) }, bytes, false, this.#totals)) {
      throw new ArtifactRefused("full");
    }
  }

  async get(id: string): Promise<{ readonly ref: ArtifactRef; readonly text: string } | undefined> {
    const row = this.#row(id);
    return row === undefined ? undefined : { ref: this.#ref(row), text: string(row.body) };
  }

  async outside(ids: readonly string[]): Promise<ReadonlyMap<string, boolean | undefined>> {
    const marks = new Map<string, boolean | undefined>();
    for (const id of ids) {
      const row = this.#row(id);
      if (row !== undefined) {
        marks.set(id, outsideRead(row.outside));
      }
    }
    return marks;
  }

  async refs(ids: readonly string[]): Promise<readonly ArtifactRef[]> {
    return ids.flatMap((id) => {
      const row = this.#row(id);
      return row === undefined ? [] : [this.#ref(row)];
    });
  }

  async list(page: ArtifactPage): Promise<readonly ArtifactRef[]> {
    const { before } = page;
    return this.#storage.sql
      .exec(
        `SELECT * FROM artifacts WHERE trashed IS NULL AND (? IS NULL OR changed < ? OR (changed = ? AND id < ?)) ORDER BY changed DESC, id DESC LIMIT ?`,
        before?.changedAt ?? null,
        before?.changedAt ?? null,
        before?.changedAt ?? null,
        before?.id ?? null,
        page.limit,
      )
      .toArray()
      .map((row) => this.#ref(row));
  }

  async writingSince(before: number, limit: number): Promise<readonly ArtifactRef[]> {
    return this.#storage.sql
      .exec("SELECT * FROM artifacts WHERE state = 'writing' AND changed <= ? ORDER BY changed ASC, id ASC LIMIT ?", before, limit)
      .toArray()
      .map((row) => this.#ref(row));
  }

  async trash(id: string, at: number | undefined): Promise<ArtifactRef | undefined> {
    const row = this.#row(id);
    if (row === undefined) {
      return undefined;
    }
    this.#storage.sql.exec("UPDATE artifacts SET trashed = ? WHERE id = ?", at ?? null, id);
    return this.#ref(this.#row(id) as Row);
  }

  async inTrash(limit: number): Promise<readonly ArtifactRef[]> {
    return this.#storage.sql
      .exec("SELECT * FROM artifacts WHERE trashed IS NOT NULL ORDER BY trashed DESC, id DESC LIMIT ?", limit)
      .toArray()
      .map((row) => this.#ref(row));
  }

  async trashedBy(before: number, limit: number): Promise<readonly string[]> {
    return this.#storage.sql
      .exec("SELECT id FROM artifacts WHERE trashed IS NOT NULL AND trashed <= ? ORDER BY trashed ASC, id ASC LIMIT ?", before, limit)
      .toArray()
      .map((row) => string(row.id));
  }

  async trashHeld(): Promise<{ readonly count: number; readonly bytes: number; readonly first: number | undefined }> {
    const row = this.#storage.sql
      .exec("SELECT count(*) AS count, coalesce(sum(bytes), 0) AS bytes, min(trashed) AS first FROM artifacts WHERE trashed IS NOT NULL")
      .one();
    return { count: integer(row.count), bytes: integer(row.bytes), first: row.first === null ? undefined : integer(row.first) };
  }

  // At most 200 documents exist, so one read of those hung on a message is cheaper than a query for each message.
  async forMessages(seqs: readonly number[]): Promise<ReadonlyMap<number, readonly ArtifactRef[]>> {
    const wanted = new Set(seqs);
    const found = new Map<number, ArtifactRef[]>();
    for (const row of this.#storage.sql.exec("SELECT * FROM artifacts WHERE seq IS NOT NULL AND trashed IS NULL ORDER BY changed DESC, id DESC").toArray()) {
      const seq = row.seq as number;
      const held = found.get(seq) ?? [];
      if (wanted.has(seq) && held.length < MAX_MESSAGE_ARTIFACTS) {
        held.push(this.#ref(row));
        found.set(seq, held);
      }
    }
    // In the order asked, as the per-message reads gave.
    return new Map(seqs.flatMap((seq) => (found.has(seq) ? [[seq, found.get(seq) as ArtifactRef[]] as const] : [])));
  }

  async attach(ids: readonly string[], seq: number): Promise<readonly ArtifactRef[]> {
    return this.#storage.transactionSync(() => {
      const changed: ArtifactRef[] = [];
      for (const id of ids) {
        const row = this.#row(id);
        if (row !== undefined && row.seq === null) {
          this.#storage.sql.exec("UPDATE artifacts SET seq = ? WHERE id = ?", seq, id);
          changed.push(this.#ref(this.#row(id) as Row));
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
    this.#storage.sql.exec("UPDATE artifacts SET kept = ? WHERE id = ?", kept ? 1 : 0, id);
    return this.#ref(this.#row(id) as Row);
  }

  async remove(id: string): Promise<boolean> {
    return this.#storage.sql.exec("DELETE FROM artifacts WHERE id = ? RETURNING id", id).toArray().length > 0;
  }

  async room(bytes: number, items: number): Promise<boolean> {
    return hasRoomFor(this.#usage(), bytes, items, this.#totals);
  }

  async usage(): Promise<{ readonly count: number; readonly bytes: number }> {
    return this.#usage();
  }

  #usage(): { readonly count: number; readonly bytes: number } {
    const row = this.#storage.sql.exec("SELECT count(*) AS count, coalesce(sum(bytes), 0) AS bytes FROM artifacts").one();
    return { count: integer(row.count), bytes: integer(row.bytes) };
  }

  #row(id: string): Row | undefined {
    return this.#storage.sql.exec("SELECT * FROM artifacts WHERE id = ?", id).toArray()[0];
  }

  #ref(row: Row): ArtifactRef {
    return refOf(columnsOf(row), {
      title: string(row.title),
      excerpt: string(row.excerpt),
      ...kindOfColumn(row.picture),
      ...(row.trashed === null || row.trashed === undefined ? {} : { trashed: integer(row.trashed) }),
    });
  }
}

/** The clear columns of a stored document as the shared code reads them. */
function columnsOf(row: Row): ArtifactRow {
  return {
    id: string(row.id),
    at: integer(row.at),
    changed: integer(row.changed),
    version: integer(row.version),
    state: string(row.state) as ArtifactRow["state"],
    kept: row.kept === 1,
    bytes: integer(row.bytes),
    seq: row.seq === null ? undefined : integer(row.seq),
    runId: row.run_id === null ? undefined : string(row.run_id),
    thread: row.thread === null ? undefined : string(row.thread),
  };
}

// The `picture` column says what a library item is: 1 a picture, 2 a web page (rules 985 and 986), 0 a Markdown document. No column added.
function kindColumn(input: NewArtifact): number {
  if (input.picture !== undefined) {
    return 1;
  }
  return input.html === true ? 2 : 0;
}

function kindOfColumn(value: unknown): { readonly picture?: true; readonly html?: true } {
  if (value === 1) {
    return { picture: true };
  }
  return value === 2 ? { html: true } : {};
}
