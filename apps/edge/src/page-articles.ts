// First articles and their upkeep: your Sylo writes the article of each page whose subject a kept note names, and writes it again when its facts change
// materially (`@sylo/loop/page-change`: a fact it cites is outdated or reworded, the new facts reach a quarter of those it cites, or the oldest waits a week),
// on its own, out of every turn (the rules of what is written are `@sylo/loop/page-articles`'). A pass reads every note and page in one
// step, elects the pages (`electPages`), and passes over those whose notes are what their article was last written from: what each was
// written from is a fingerprint of the page's id and its notes' ids and when their words last changed (`basisOf`), kept here beside the
// store in one row per page (`page_article_bases`), so the pages left are the dirty ones. A pass retires, in that same step, the pages your
// Sylo wrote that the notes no longer make. For each dirty page, most notes first: one call of the model outside any step, the deterministic checks (which drop
// each part of the answer that breaks a rule and keep the rest, refusing only an answer with nothing valid left), and one try more with
// the problems named when nothing is left; then the write, through the store's one gate as any write of your Sylo's out of the person's
// turn (`by: sylo`, never theirs, held to their pins), and the telling every change of a page gets, in the order frames are handled. The
// write names the notes it was written from and when their words last changed, and the gate refuses it when one moved since: a correction
// made while the model wrote is never undone, and the page is written again by the next pass. A gate refusal that names a line drops that
// block and writes what is left, checked again, before it costs a call. A page that fails both tries is passed over, and tried again at the
// next pass, `ARTICLE_TRIES` passes at most, then until its notes change, or until the checks change (`ARTICLE_CHECKS_VERSION`, kept with the
// mark), when it is tried once more; a call that answered nothing (an outage, a timeout, the account's day used up) says nothing of the page,
// which stays to be written without a try counted, and ends the pass. A page the person wrote, or one with a pin, is never written.
//
// When: a pass comes due `ARTICLE_QUIET_MS` after a filing or a turn or a run ends (each pushes it back, never past `ARTICLE_WAIT_MAX_MS`
// from the first), and once a day after the last (upkeep), on the object's alarm; a change asked for while a pass runs brings another. Never
// while a turn or a run works: it waits a quiet time more. A pass due on a change reads nothing when the notes, the pages, the setting and
// the names are as the last clean pass left them (`ArticlesHost.stamp`, held in memory only); the upkeep pass always reads.
// Without keys, or with no model configured, nothing is read: a pass due waits for the next session, which wakes it. Each pass
// writes at most `ARTICLE_PAGES_A_PASS` pages, and the rest come due in the next. The calls have no day of their own: each goes through the
// account's guard (the metered layer), and when the account's day of paid work is used up the call is refused and the pass ends (`spent`).
// None of it is in a turn's own budget.
//
// No page carries general facts from the web: a page holds what the person's notes say, and a page of ours that still carries words from the web (an
// old About) is written again from its notes (`electPages`). The web is read for a new public page's picture (`afterArticles`) and, by a subject's name alone, to say what a public subject the model does not know is (`#identitySearch`).
//
// Silent in Chat: Chat's receipt for a page (rule 201) names the turn and the message that made the change, and this has neither; the
// devices are told of each page as of any change (rule 190), so the article shows in Mepedia as it is written. Nothing here keeps or logs a
// note's words, a page's or a subject's name: the log holds counts (what the checks dropped by why among them), codes, durations and spend.

import { type GuardedFetch, guardedFetch } from "@sylo/cli/guarded-fetch";
import {
  applyGrounding,
  GROUNDING_ASSUMED_COST_USD,
  GROUNDING_MAX_TOKENS,
  type GroundingWhy,
  groundingRequest,
  groundingWhys,
  readGrounding,
} from "@sylo/loop/article-grounding";
import { LEAD_RULES } from "@sylo/loop/lead-rules";
import {
  ARTICLE_ASSUMED_COST_USD,
  ARTICLE_CHECKS_VERSION,
  ARTICLE_PAGES_A_PASS,
  type ArticleDropReason,
  type ArticleHold,
  type ArticleNames,
  type ArticleProblem,
  type ArticleRejection,
  type ArticleRetry,
  answerArticle,
  articleDrops,
  articleMaxTokens,
  articleRequest,
  basisOf,
  checkArticle,
  type ElectedPage,
  electPages,
  isOwnSubject,
  linkedOf,
  mayMakePage,
  nameOf,
  noDrops,
  passageNotes,
  type Retired,
  rulingAsks,
  rulingFolds,
  rulingsHeld,
  withoutBlock,
  withoutSentence,
  withPassages,
} from "@sylo/loop/page-articles";
import { type ChangeNote, isMaterial } from "@sylo/loop/page-change";
import { withFamily } from "@sylo/loop/page-family";
import { foreignSentenceOnYouPage, pageKey } from "@sylo/loop/page-gate";
import { candidatesFrom, type IdentitySearch, identitySearchUrl } from "@sylo/loop/page-identity";
import { nameFromNotes, unnamedOwner } from "@sylo/loop/page-lead";
import { linkMentions } from "@sylo/loop/page-links";
import { ownComplete } from "@sylo/loop/page-own-body";
import { cutAnswer, type NotDueWhy, type OwnPageCause, type OwnPageTrace, type PageTraceRecord } from "@sylo/loop/page-own-trace";
import { REFILE_BATCH, REFILE_MAX_CALLS, REFILE_RULES, type RefileOptions, type RefileSpend, refile, refileCandidates } from "@sylo/loop/page-refile";
import { NO_RULINGS, readRulings, rulingRequest, rulingsOf, withRulings } from "@sylo/loop/page-subjects";
import { isAllowedAddress } from "@sylo/loop/page-wikipedia";
import { type WriterCall, writePage } from "@sylo/loop/page-writer";
import {
  type KeepingRead,
  keepingVersion,
  MAX_NOTES,
  MAX_PAGES,
  type Note,
  NoteRefused,
  type NoteStore,
  type Page,
  type PageRefusal,
  PageRefused,
  type PageStore,
  type PageWrite,
  subjectKey,
} from "@sylo/loop/store";
import { escapeLiterals, expandNames, hasNameToken, tokenizeNames, USER_TOKEN } from "@sylo/mepedia/names";
import { SYLO_PAGE_ADDRESS, YOU_PAGE_ADDRESS } from "@sylo/mepedia/seed";
import { type Log, logEvent, microUsd } from "./log.ts";
import { type MepediaStep, nextNight, type StepOptions } from "./mepedia-desk.ts";
import { type SeedKind, seededNotes, seedRoleNote, seedStartedNote } from "./mepedia-seed.ts";
import type { PersonGuard } from "./model/spend.ts";
import type { LabelModel } from "./note-labels.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import type { StickerSighting } from "./stickers.ts";

/** The one binding the articles read: `MEPEDIA_WRITER` set to `2` writes pages with the second writer (`@sylo/loop/page-writer`); unset, or any other value, the first writes them. */
export interface ArticleWriterEnv {
  readonly MEPEDIA_WRITER?: string;
}

/**
 * Whether the nightly merge runs (`MEPEDIA_WRITER=2` alone does not turn it on): only `MEPEDIA_MERGE` set to `1`. Unset or anything else, the pass has no merging step,
 * makes no merge call and archives nothing. The one check; the host and the page writer's hold both read it.
 */
export function mergeOn(env: { readonly MEPEDIA_MERGE?: string }): boolean {
  return env.MEPEDIA_MERGE === "1";
}

/** How long after the last filing, turn or run a pass comes due: what lands together is written once. */
export const ARTICLE_QUIET_MS = 2 * 60_000;
/** The longest a pass waits from the first change it was asked for, however many follow. */
export const ARTICLE_WAIT_MAX_MS = 10 * 60_000;
/** How long after a pass the next upkeep pass comes due. */
export const ARTICLE_UPKEEP_MS = 24 * 60 * 60_000;
/** A pass starts no page with less than this left of the alarm's slice. */
const ARTICLE_ROOM_MS = 2 * 60_000;
/** How many passes try a page whose answer the checks threw away before it is passed over until its notes (or the checks) change. */
const ARTICLE_TRIES = 3;
const DAY_MS = 24 * 60 * 60_000;

/** When a pass is due, and when the first change that asked for it came: times alone. */
const DUE_KEY = "articles.due";
/** When the next upkeep pass is due. */
const UPKEEP_KEY = "articles.upkeep";
/** When the host's daily upkeep is next due: kept apart from the articles' upkeep, which every pass moves a day on. */
const HOST_UPKEEP_KEY = "articles.host_upkeep";
/** The rebuild the person (or a deep import) asked for, while it runs (`Rebuild`): numbers and times alone. */
const REBUILD_KEY = "articles.rebuild";
/** Set once the person's own page was marked to be written again with their name as a token (`ArticlesDesk.rewriteYouOnce`), whatever name was held. */
const YOU_TOKENS_KEY = "articles.you.tokens";
/** The lead rules (`LEAD_RULES`) the person's own page was last marked to be written under: when the code's differ, the page is written again within minutes of the next session. */
const YOU_LEAD_RULES_KEY = "articles.you.lead_rules";
/** The id of the person's own page, noted when it is settled as the seed wrote it or marked for its rewrite: `#overnight` reads it without opening the store. */
const YOU_ID_KEY = "articles.you.id";
/** Set while the person's own page waits for an early pass (a new fact about them, `ArticlesDesk.soon("you")`): a flag alone. */
const YOU_EARLY_KEY = "articles.you.early";
/**
 * Set while the rest of a full pass is owed: one that ended with more to do (a turn cut it short, its pages were more than a pass writes, a rebuild's
 * pass threw). The early pass of the person's own page never takes its place (`#beginEarly`), or the rest would wait a night, every night. A flag alone.
 */
const FULL_OWED_KEY = "articles.full";
/** How long a pass that is due and held back (no keys, a turn working, no session) stays unsaid in the log after it was last said for the same reason. */
const HELD_LOG_MS = 15 * 60_000;
/** When a `not_due` record of the own page was last handed to the trace, so that at most one is kept an hour. */
/** Set while the person's own page waits for a session: an early pass was refused for want of one, and the next connection asks again. A flag alone. */
const YOU_PENDING_KEY = "articles.you.pending";
/** The ids of the notes the person's own page was last written from: a note not among them is a new fact, which makes the page due (`isQuiet`). Numbers alone. */
const YOU_ACCOUNTED_KEY = "articles.you.accounted";
const NOT_DUE_TRACE_KEY = "articles.you.not_due_trace";
const NOT_DUE_TRACE_MS = 60 * 60_000;
/** The day's, the rebuild's and the identity lookups' ledgers and the last rebuild's end, kept by an earlier Sylo: none is read, and a pass deletes them. */
const RETIRED_KEYS = ["articles.day", "articles.rebuild.day", "articles.rebuilt", "articles.identity.day"] as const;
/**
 * The pages a rebuild elected and has not written yet, in the order it writes them (`RebuildQueue`): what a rebuild's pass did not reach (the slice, a
 * turn, the account's day, an import's money). The nights write it before the pages that changed, until it is empty. Marks and counts alone.
 */
const REBUILD_QUEUE_KEY = "articles.rebuild.queue";
/** The ledger of a deep import's page pass (`rebuild(limits)`): its calls and spend, held to the import's allowance (`AccountSpend.importGuard`). */
const IMPORT_DAY_KEY = "articles.rebuild.import";
/**
 * The newest fact the nightly filing step has looked at, and the filing rules it looked under (`{ after, rules }`), so a night files only the facts that
 * came after it. Kept under other rules (or as the bare id an earlier Sylo kept), it counts as none: every fact on the person's page alone is looked at
 * once more under the rules of now, a night's share at a time, so a fact held from before is filed as a new one would be.
 */
const FILED_KEY = "articles.filed";
/** The ids of facts filed on another subject that are also the person's own (`RefilePlan.also`): numbers alone. */
const ALSO_KEY = "articles.also";
/** The most such ids kept; the oldest go first. */
const ALSO_MAX = 2000;

/** The newest fact looked at under the filing rules of now, or 0 where the mark was kept under other rules or is none. */
export function filedAfter(kept: unknown, rules: string = REFILE_RULES): number {
  if (typeof kept !== "object" || kept === null) {
    return 0;
  }
  const { after, rules: under } = kept as { after?: unknown; rules?: unknown };
  return under === rules && typeof after === "number" && Number.isFinite(after) ? after : 0;
}

/** The most pages one rebuild elects and keeps in its queue, the ones with the most notes. */
export const REBUILD_ELECT_MAX_PAGES = 400;
/** A queue older than this is given up, so a Sylo that cannot write for weeks is not held to a rebuild nobody remembers. */
const REBUILD_QUEUE_LIFE_MS = 14 * DAY_MS;
/** A rebuild that wrote fewer than this many pages (or all it set out to write, if that is fewer) did not happen: its queue is dropped. */
export const REBUILD_MIN_PAGES = 5;
/**
 * What a page of a deep import's rebuild in flight is held to cost until the pages written say better: a page is about 6 calls and 0.0095 USD as the
 * provider reports it.
 */
export const REBUILD_PAGE_RESERVE_USD = 0.05;
/** Set once a rebuild has cleared the marks, so a person who has had pages stays in the night's mode if it ends before one is written. */
const HAD_PAGES_KEY = "articles.hadPages";
/**
 * The ids of the pages settled as written though no pass wrote them (the seed's, `settled`): a person with only those has no pages yet, so their first
 * facts are written within minutes and not at night (`#overnight`). An id leaves it once a pass writes that page.
 */
const SEEDED_KEY = "articles.seeded";
/**
 * Set when a pass made the page of one of the person's family whom their own page names without a link (it had no page when the pass began): the
 * person's own page is written again by the next pass, whatever else changed, so its family rows and links reach that page. Cleared when it is.
 */
const RELINK_KEY = "articles.relink";
/** The subject rulings (`@sylo/loop/page-subjects`), by fingerprint of the subjects' keys: no name and no word of a note. */
const RULINGS_KEY = "articles.rulings";
/** The day (`Math.floor(now / DAY_MS)`) of the last ruling call: never more than one a night, whatever came of it. */
const RULED_KEY = "articles.ruled";
/** A rebuild older than this is over, whatever it did. */
const REBUILD_LIFE_MS = 24 * 60 * 60_000;
/** The share of a deep import's money the filing step of its rebuild may use; the pages get the rest. */
const IMPORT_FILING_SHARE = 0.3;
/** Rounds of the filing step in one pass (each looks at up to `REFILE_MAX_CALLS` batches), and in a rebuild. */
const NIGHT_FILING_ROUNDS = 1;
const REBUILD_FILING_ROUNDS = 3;
/** How many pages the second writer writes at once in a nightly pass: its calls are the wait, and a page's calls follow one another. */
const PAGE_LANES = 4;
/** Passes of a rebuild that threw before it is given up. */
const REBUILD_THROWS = 3;

/**
 * What each page's article was last written from, or failed to be (`page_article_bases`): one row a page, by its id, or by `new:` and its
 * fingerprint for one not made yet (`markOf`), holding a fingerprint of ids and numbers, the store's marker, the version of the checks a
 * failure was found under, and how many passes found it unwritable (`tries`): a page passed over under older checks is tried again, and so is
 * one tried fewer than `ARTICLE_TRIES` times. A row goes when its page is no longer elected, never with age. The pages whose About couldn't be
 * written lately (`page_articles`, as `about:<page id>`, with the time it was tried).
 */
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS page_articles (
    basis TEXT PRIMARY KEY,
    store TEXT NOT NULL,
    outcome TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS page_articles_at ON page_articles (at);
  CREATE TABLE IF NOT EXISTS page_article_bases (
    page TEXT PRIMARY KEY,
    basis TEXT NOT NULL,
    store TEXT NOT NULL,
    outcome TEXT NOT NULL,
    checks INTEGER NOT NULL,
    tries INTEGER NOT NULL
  );
`;

/** One lookup's deadline and the most bytes of its answer that are read. */
const IDENTITY_LOOKUP_MS = 5_000;
const IDENTITY_LOOKUP_BYTES = 64 * 1024;

/** The guarded fetch of an identity lookup where the host gave none: the platform's, held to Wikipedia on every hop (`isAllowedAddress`) by the lookup itself. */
function platformFetch(): GuardedFetch {
  return guardedFetch({ fetch: (url, init) => fetch(url, init), timeout: (ms) => AbortSignal.timeout(ms) });
}

/** What a written page was written beside its notes (a row written before the rule of material change has none). */
interface Beside {
  /** The page's id, names, web words and writer (`basisOf` with no notes and no links). */
  readonly rest: string;
  /** The pages it linked, as a count and a fingerprint: no address. */
  readonly links: string;
  /** The highest note id the page was written from (`isMaterial`'s `since`). */
  readonly seen: number;
  /** When the pass wrote it: a correction's cut moves the page's own time, this one stays. */
  readonly wrote: number;
}

/** What a page's row holds. */
interface Mark {
  readonly basis: string;
  readonly beside?: Beside;
  readonly store: string;
  readonly outcome: string;
  readonly checks: number;
  readonly tries: number;
}

/** The notes and pages one step read, which the pictures pass after the articles may take as its own when nothing changed since. */
export interface StoresRead {
  readonly notes: readonly Note[];
  readonly pages: readonly Page[];
}

/** The second writer's own models for one page, and whether each has failed on it (`#sendRouted`). */
interface WriterRoutes {
  readonly checker: LabelModel | undefined;
  readonly writer: LabelModel | undefined;
  checkerFailed: boolean;
  writerFailed: boolean;
}

export interface ArticlesHost {
  readonly log?: Log;
  readonly storage: Pick<DurableObjectStorage, "sql" | "kv">;
  readonly notes: NoteStore;
  /** The store's own pages: every write goes through its gate. */
  readonly pages: PageStore;
  readonly keeping: () => Promise<KeepingRead>;
  /** What the person is called and what they called their Sylo, read as a pass reads the notes: an article names both. */
  readonly names: () => ArticleNames;
  /** What the writer keeps out of prose besides the left-out topics: the values of the person's details, and whether every note has been rated. */
  readonly held?: () => Promise<ArticleHold>;
  /**
   * The person's own words around the facts of one page about to be written, by note id (`./page-passages.ts`): `notes` are the page's, `all` every note kept (what
   * still stands is judged from them). The second writer reads them beside the facts. Content. Read for the pages a pass writes and no others; absent, the writer is handed none.
   */
  readonly passages?: (notes: readonly Note[], all: readonly Note[]) => Promise<ReadonlyMap<number, string>>;
  /**
   * The fetch of a page's identity lookup (`@sylo/loop/page-identity`: the subject's name alone, to Wikipedia's title search, and only for a public page the model
   * does not know); the platform's guarded fetch where the host gives none, and none at all where it returns undefined.
   */
  readonly identityFetch?: () => GuardedFetch | undefined;
  /** The marker of the store the note ids belong to now (rule 138): ids read under one name no note under another. */
  readonly marker: () => string;
  /** Runs `task` in the order frames are handled: every read and write here goes through it, and no model call does. */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  /** Tells every connection of the pages the store changed (the pages desk's `tell`), inside the step that changed them. */
  readonly tell: () => Promise<void>;
  /** The model a pass calls, read when one starts; undefined where none is configured, when nothing is ever due. */
  readonly model: () => LabelModel | undefined;
  /**
   * The model of the second writer's support call (`MEPEDIA_CHECK_MODEL_ID`): one of another family than the writer's, undefined where none is
   * set, and then the support call runs on `model`.
   */
  readonly checkModel?: () => LabelModel | undefined;
  /**
   * The model the second writer writes its pages with (`MEPEDIA_WRITER_MODEL_ID`), undefined where none is set, and then `model`
   * writes them. The support call stays on `checkModel`.
   */
  readonly writerModel?: () => LabelModel | undefined;
  /**
   * Whether the page with this id holds a picture the person gave it: one they picked stands for a choice of theirs, so the page is kept though its
   * notes no longer make it. A picture fetched for it (it carries a credit) is not their choice and keeps nothing. Opens the picture, so it needs keys.
   */
  readonly picked?: (page: string) => Promise<boolean>;
  /**
   * What a pass does once its dirty pages are written, the pictures of new public pages (`./wikipedia-pictures.ts`). It keeps
   * pictures itself, takes no model call, and says why it ended as a pass does. It is handed the pass's own read when nothing changed since
   * (`stamp`), and reads the stores itself when not.
   */
  /** Runs a step of the pipeline through the Mepedia desk, which books it in its ledger (`./mepedia-desk.ts`); absent, the step simply runs. */
  readonly step?: <T>(step: MepediaStep, run: () => Promise<T>, options?: StepOptions<T>) => Promise<T>;
  /** Books a step that ran inside another one, as the links the writer makes: its time and spend are the other's. */
  readonly booked?: (step: MepediaStep) => void;
  /** The nightly dreaming pass (`./dreaming-desk.ts`), run in the batch mode after the filing step and before the pages are written; it keeps its own allowance. Absent, none. */
  readonly dream?: () => Promise<unknown>;
  /**
   * The nightly merge of the facts about each subject (`./dreaming-desk.ts`), run in the batch mode after the filing step and before dreaming; it keeps its own allowance
   * and answers what it spent, or undefined where it was held back. Absent, none.
   */
  readonly merge?: () => Promise<{ readonly costUsd: number } | undefined>;
  readonly afterArticles?: (endsAt: number, read?: StoresRead) => Promise<ArticlesEnded>;
  /**
   * What moves on whenever the notes or the pages change, ids and times alone (their stamps); absent, every pass due reads them. With it, a pass due
   * on a change finds the stores, the setting and the names as the last clean pass left them and reads nothing.
   */
  readonly stamp?: () => string;
  /** Whether the store can be read now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** Whether a turn or a run works now: a pass waits until none does. */
  readonly busy: () => boolean;
  /** Sets the object's alarm for `at`, unless an earlier one is set. */
  readonly wakeAt: (at: number) => void;
  /** A call that threw, for the error tracker: what it throws holds nothing of the request. */
  readonly failed: (error: unknown) => void;
  readonly now: () => number;
  /**
   * Whether the batch mode of the second writer is on (`MEPEDIA_WRITER=2`): pages are written nightly (and soon after an import, or while the person has
   * none), the facts that sit on the person's page alone are filed first (`@sylo/loop/page-refile`), and the person may ask for a rebuild. Absent, off.
   */
  readonly nightly?: () => boolean;
  /** Whether a device of the person's is connected (a session): the early pass of their own page is paid work and runs only while one is. Absent, none. */
  readonly connected?: () => boolean;
  /**
   * The sealed diagnostic trace of one own-page write or refusal (`@sylo/loop/page-own-trace`), kept for a traced account only; `startedAt` is the pass's start. Never fails the pass.
   */
  readonly pageTrace?: (record: PageTraceRecord, startedAt: number) => Promise<void> | void;
  /** The day (`YYYY-MM-DD`) the person's account began, in their time zone: the one row of the person's box a starter note feeds. */
  readonly startDay?: () => Promise<string | undefined>;
  /** The person's time zone, where a device reported one: the night is 04:00 there. */
  readonly zone?: () => string | undefined;
  /** How far past 04:00 this person's night is put off, stable for the person (`nightJitterMs`); absent, none. */
  readonly jitter?: () => number;
  /** Tells every connection the notes changed anew (the filing step edited their subjects), after the step. */
  readonly notesChanged?: () => Promise<void>;
  /** Tells the sticker desk what a pass did, after the write and its telling: an article written again as its page's notes changed. */
  readonly saw?: (seen: StickerSighting) => void;
  /**
   * The daily upkeep beyond the articles: it runs before a pass, the first time one runs and then once a day after it last ran (not tied to
   * the articles' own upkeep, which every pass moves on), and needs no model call (the short-term facts that lapsed are faded). It is told
   * nothing of the articles and never fails the pass: a throw is reported.
   */
  readonly upkeep?: () => Promise<void>;
}

/** What a pass dropped of the answers, by why: the checks' reasons, and `gate`, a block the store's gate refused. */
export type ArticlesDropped = Readonly<Record<ArticleDropReason | "gate", number>>;
/** Answers a pass refused whole, by why: the checks' reasons, and `gate`, a refusal of the gate that dropping a block didn't settle. */
export type ArticlesRejected = Readonly<Record<ArticleRejection | "gate", number>>;

/** How a pass went, content-free, for the log. */
export interface ArticlesReport {
  readonly elected: number;
  /** Pages your Sylo wrote that its notes no longer make a page of, removed: their facts stay on the person's page. */
  readonly retired: number;
  readonly dirty: number;
  /** Pages with enough notes that are the person's, left alone. */
  readonly theirs: number;
  readonly made: number;
  readonly written: number;
  /** New pages left unmade to keep room in the store for the person's own. */
  readonly reserved: number;
  /** Pages passed over after both tries failed, or the gate refused for good. */
  readonly skipped: number;
  /** Tries whose answer the checks or the gate threw away. */
  readonly failedChecks: number;
  /** Pages written with a lead the notes and rows wrote, because the model's was dropped. */
  readonly leadsMade: number;
  readonly calls: number;
  readonly failedCalls: number;
  readonly costUsd: number;
  /** The grounding pass (one call per article write): articles judged, calls made and failed, what they cost, and the rows and sentences dropped or softened, by why. */
  readonly grounded: number;
  readonly groundCalls: number;
  readonly groundFailed: number;
  readonly groundCostUsd: number;
  readonly groundDropped: number;
  readonly groundSoftened: number;
  /** Pages the judge found to be about nothing in the person's life, left unwritten. */
  readonly groundIrrelevant: number;
  readonly groundWhy: Readonly<Record<GroundingWhy, number>>;
  /** The person's own page, told once by construction: its writing units, the units asked again for a note left untold, notes left out of a long page, and writes refused for an untold note; and its writes that went through or failed. */
  readonly ownUnits: number;
  readonly ownReasked: number;
  readonly ownLeftOut: number;
  readonly ownUntoldRefused: number;
  readonly youWritten: number;
  readonly youFailed: number;
  readonly dropped: ArticlesDropped;
  readonly rejected: ArticlesRejected;
  /** The link pass of the second writer: mentions of other pages it linked, and links it turned back into words (a dead one, a repeat). */
  readonly linksAdded: number;
  readonly linksDropped: number;
}

/** A pass's report as it is counted. */
type Counts = { -readonly [Key in Exclude<keyof ArticlesReport, "dropped" | "rejected" | "groundWhy">]: number } & {
  groundWhy: Record<GroundingWhy, number>;
  dropped: Record<ArticleDropReason | "gate", number>;
  rejected: Record<ArticleRejection | "gate", number>;
};

/**
 * The pages to write, but no new page once only the reserve is left in the store: one import can name thousands of subjects, and the
 * person's own pages must still fit. A page that exists is always written. Counts those left unmade.
 */
export function withinReserve(dirty: readonly ElectedPage[], kept: number): { readonly dirty: ElectedPage[]; readonly reserved: number } {
  let made = 0;
  const allowed = dirty.filter((page) => {
    if (page.page !== undefined) {
      return true;
    }
    if (!mayMakePage(kept, made, MAX_PAGES)) {
      return false;
    }
    made += 1;
    return true;
  });
  return { dirty: allowed, reserved: dirty.length - allowed.length };
}

/**
 * The ids of the pages whose article cites a fact a merge archived because a later fact says it is no longer so (`merged: "newer"`): a sentence on such a page
 * may state what is outdated, so the page is written before the pages that only gained facts. A fact archived `same` is the same thing said again and moves nothing.
 * Read from the notes and pages as they are, so a page is outdated until it is written again (the writer reads only facts that are kept).
 */
export function pagesCitingOutdated(notes: readonly Note[], pages: readonly Page[]): ReadonlySet<string> {
  const outdated = new Set(notes.filter((note) => note.faded === true && note.merged === "newer").map((note) => note.id));
  if (outdated.size === 0) {
    return new Set();
  }
  const citing = new Set<string>();
  for (const page of pages) {
    for (const cite of page.article.matchAll(/\[\^n(\d{1,9})\]/gu)) {
      if (outdated.has(Number(cite[1]))) {
        citing.add(page.id);
        break;
      }
    }
  }
  return citing;
}

/** The pages that cite an outdated fact come first, each group in the order it came. */
export function outdatedFirst(pages: readonly ElectedPage[], outdated: ReadonlySet<string>): ElectedPage[] {
  if (outdated.size === 0) {
    return [...pages];
  }
  const first = (page: ElectedPage): boolean => page.page !== undefined && outdated.has(page.page.id);
  return [...pages.filter(first), ...pages.filter((page) => !first(page))];
}

/** The most blocks a gate refusal drops from one answer before the answer is given up. */
const GATE_REPAIRS = 3;

/** Thrown inside the second writer's calls to stop its page: the account's day (or an import's money) is spent, or a call failed. Never leaves the write. */
class WriterStopped extends Error {}

/**
 * Why a pass ended: it wrote every dirty page (`done`), nothing changed since the last clean pass and it read nothing (`unchanged`), there
 * were more than a pass writes (`more`), the account's day of paid work or a deep import's money was used up (`spent`), a turn or a run started
 * (`busy`), the keys went (`locked`), the store has another marker (`moved`), a call threw or answered nothing (`thrown`), remembering is off or
 * the setting can't be read (`off`, `unavailable`), or the store keeps no more pages (`full`).
 */
export type ArticlesEnded = "done" | "unchanged" | "more" | "spent" | "busy" | "locked" | "moved" | "thrown" | "off" | "unavailable" | "full";

/** Why a pass is run: a change asked for it (`soon`), which may find nothing changed and read nothing, or the daily upkeep, which always reads. */
export type PassCause = "change" | "upkeep";

/** What a pass read in its first step: the elected pages, the rows of what each was written from, and the stamp it read them under. */
interface PassRead extends StoresRead {
  readonly store: string;
  readonly election: ReturnType<typeof electPages>;
  readonly marks: ReadonlyMap<string, Mark>;
  readonly stamp: string | undefined;
  /** What a passage is held to when a page is written (`withPassages`): the topics left out and the details kept apart, as the election read them. */
  readonly leaveOut: readonly string[];
  readonly details: readonly string[];
  /** Why retiring stopped short, if it did. */
  readonly cut?: "busy" | "more";
}

/**
 * What the person's own page is held to where it is stored (`ownComplete` in `#write`): the page as the writer read it, the facts code left out for a reason, and what the
 * door found untold in the words it was handed.
 */
interface OwnDoor {
  readonly input: ElectedPage & { readonly roleNote?: number };
  readonly left: ReadonlySet<number>;
  readonly counts: Counts;
  missing?: readonly { readonly id: number; readonly clauses: readonly string[] }[];
}

/** What one page came to. */
type PageEnded = "made" | "written" | "skipped" | "passed" | Exclude<ArticlesEnded, "done" | "more" | "unchanged">;

interface Due {
  readonly at: number;
  readonly first: number;
}

/** A filing the plan made: the note, the version read, and the subjects it is about. */
interface Filing {
  readonly id: number;
  readonly version: number;
  readonly about: NonNullable<Note["about"]>;
}

/** A rebuild the person asked for, while it runs: when, how many pages it has written, and how many passes of it threw. Numbers alone. */
interface Rebuild {
  readonly startedAt: number;
  /** Set for a deep import's rebuild (`rebuild(limits)`): the source it belongs to and the dollars and calls it may spend. Ids and numbers alone. */
  readonly import?: { readonly id: string; readonly usd: number; readonly calls: number };
  /** Pages taken for writing: a page is counted when a lane takes it, before its first call, and given back if it comes to nothing. */
  readonly pages: number;
  /** How many pages the rebuild set out to write at most (what it was told, `started`). */
  readonly expected: number;
  readonly throws: number;
}

/** The rebuild's queue as it is kept: when it began, how many pages it elected, and the marks of those not written yet, first to write first. `finishedAt` once empty. */
interface RebuildQueue {
  readonly startedAt: number;
  /** The deep import whose rebuild elected these pages, if one did. */
  readonly import?: string;
  readonly total: number;
  readonly left: readonly string[];
  readonly finishedAt?: number;
  /** An import's rebuild that ended: the pages it wrote (`ArticlesDesk.importWritten`). */
  readonly written?: number;
}

/**
 * What a deep import's page pass is given (`ArticlesDesk.rebuild`): the import's source `id`, so the same import asking again is told where its pass stands; its guard
 * (`AccountSpend.importGuard`, asked before every call); the dollars and calls the pass may spend; and the models it writes with, already built on that guard. A pass
 * with no `checkModel` or `writerModel` checks and writes on `model`. The host's own models are never used for it.
 */
export interface RebuildLimits {
  readonly id: string;
  readonly guard: PersonGuard;
  readonly usd: number;
  readonly calls: number;
  readonly model: LabelModel;
  readonly checkModel?: LabelModel;
  readonly writerModel?: LabelModel;
  /**
   * Only the pages the import touched (a page one of whose facts cites the source `id`), the person's own first and always: a paste's pages. A deep
   * import's rebuild writes every page it elects.
   */
  readonly touched?: true;
}

/** Where a rebuild stands (client protocol, rules 969 to 971): pages written of those elected, and whether the nights are still at it. */
export interface RebuildProgress {
  readonly done: number;
  readonly total: number;
  readonly finished: boolean;
}

/** What asking for a rebuild comes to (client protocol, rules 969 to 971): it started, with the pages it will write at most, or why it did not. */
export type RebuildAnswer =
  | { readonly started: true; readonly pages: number }
  | { readonly started: false; readonly why: "running" | "nothing" | "off" | "unavailable" | "idle"; readonly progress?: RebuildProgress };

/** A deep import's page pass, as booked: when its first call was, the calls made and what they cost. Numbers alone. */
interface Day {
  readonly since: number;
  readonly calls: number;
  readonly costUsd: number;
}

/** The gate's refusals a second try may fix, as the problem it is told; any other passes the page over or ends the pass. */
const RETRIED: Readonly<Partial<Record<PageRefusal, ArticleProblem["code"]>>> = Object.freeze({
  uncited: "uncited",
  foreign_subject: "foreign_subject",
  article_unparsed: "unparsed",
  citation_malformed: "citation_malformed",
  article_too_large: "too_large",
});
/** The gate's refusals that end the pass: nothing else would be kept either. */
const ENDS_PASS: Readonly<Partial<Record<PageRefusal, "off" | "unavailable" | "full">>> = Object.freeze({
  remember_off: "off",
  keeping_unavailable: "unavailable",
  pages_full: "full",
});
/** The gate's refusals of a page that changed under the pass (a note gone, a subject no note names now): not settled, the next pass sees. */
const UNSETTLED: readonly PageRefusal[] = Object.freeze(["citation_unknown", "citation_foreign", "subject_unknown"]);

/** The person's own page as the writer reads it: the starter note that says whose Sylo it is given back to the notes, and the Sylo's page among the pages it may link. */
function withRoleNote(page: ElectedPage, without: ElectedPage, role: number | undefined): ElectedPage {
  const notes = role === undefined ? without.notes : [...page.notes.filter((note) => note.id === role), ...without.notes];
  const related = page.related.some((each) => each.address === SYLO_PAGE_ADDRESS)
    ? page.related
    : [...page.related, { address: SYLO_PAGE_ADDRESS, name: page.names.sylo ?? "Sylo" }];
  return { ...without, notes, related };
}

/**
 * The fingerprint of a page just written: what it was written from, and the names too for the two pages that carry them. It is the election's
 * (`electedOf`) for the page as it stands after the write: no words from the web (a write drops them), and the second writer's mark where it wrote.
 */
function basisWritten(page: ElectedPage, id: string): string {
  return basisOf(
    id,
    page.notes,
    isOwnSubject(page.subject) ? page.names : undefined,
    linkedOf(page.subject, page.links, page.related),
    false,
    page.writer === 2,
  );
}

/** What a row holds beside the notes, or undefined for a row written before it was kept. */
function besideOf(row: Record<string, SqlStorageValue>): Beside | undefined {
  const { rest, links, seen, wrote } = row;
  return typeof rest === "string" && typeof links === "string" && typeof seen === "number" && typeof wrote === "number"
    ? { rest, links, seen, wrote }
    : undefined;
}

/** The highest note id a page was written from: a fact kept after it is news to the page. */
function seenIn(page: ElectedPage): number {
  return page.notes.reduce((most, note) => Math.max(most, note.id), 0);
}

/** What a page just written was written from beside its notes and links: the election's `rest` for the page as it stands after the write. */
function restWritten(page: ElectedPage, id: string): string {
  return basisOf(id, [], isOwnSubject(page.subject) ? page.names : undefined, undefined, false, page.writer === 2);
}

/** The pages a page links, kept as a count and a fingerprint: no address is kept. */
function linksOf(page: ElectedPage): string {
  return `${page.linked.length}:${basisOf(undefined, [], undefined, page.linked)}`;
}

/** How many links a written page carries differently from when it was written (a count, never an address): one at least when the pages it links moved. */
function linksMoved(beside: Beside, page: ElectedPage): number {
  if (beside.links === linksOf(page)) {
    return 0;
  }
  return Math.max(1, Math.abs(page.linked.length - Number(beside.links.split(":")[0])));
}

/** The row a page's fingerprint is kept under: its id, or for one not made yet its fingerprint, which holds no word. */
function markOf(page: ElectedPage): string {
  return page.page?.id ?? `new:${page.basis}`;
}

/**
 * Whether a page's article was last written from what it would be written from now, in the store `store`, or failed to be under these checks
 * `ARTICLE_TRIES` passes running.
 */
function isSettled(marks: ReadonlyMap<string, Mark>, page: ElectedPage, store: string): boolean {
  const mark = marks.get(markOf(page));
  if (mark === undefined || mark.basis !== page.basis || mark.store !== store) {
    return false;
  }
  return mark.outcome === "written" || (mark.checks === ARTICLE_CHECKS_VERSION && mark.tries >= ARTICLE_TRIES);
}

/** What the own page's due rule reads: the notes that are no facts (the starters and the role note) and the ids the page was last written from, where kept. */
interface OwnQuiet {
  readonly exclude: ReadonlySet<number>;
  readonly accounted: ReadonlySet<number> | undefined;
}

/**
 * Whether a fact is new to the person's own page: one the page was not written from (`accounted`), or, for a page written before that was kept, one newer than its write
 * that it does not cite.
 */
function newFact(page: ElectedPage, article: string, wrote: number, own: OwnQuiet, kept: (id: number) => ChangeNote | undefined): boolean {
  const cited = new Set([...article.matchAll(/\[\^n(\d+)\]/gu)].map((match) => Number(match[1])));
  return page.notes.some((note) => {
    if (own.exclude.has(note.id)) {
      return false;
    }
    return own.accounted === undefined ? !cited.has(note.id) && (kept(note.id)?.at ?? 0) > wrote : !own.accounted.has(note.id);
  });
}

/** What the rule of material change reads: every note kept (archived ones included) and every page, as the pass read them. */
interface ChangeRead {
  readonly notes: ReadonlyMap<number, Note>;
  readonly pages: ReadonlyMap<string, Page>;
  readonly now: number;
}

/**
 * Whether a page whose basis moved is left as it is for this pass: it was written (not passed over), from the same page, names, writer and web words, and what
 * it would say now is not materially different (`isMaterial`). Its mark stays, so the facts since keep adding up until they are. A page not made yet, a
 * mark from before this rule (no `rest`), a failed or passed-over page: not here, they are dirty as they were.
 */
function isQuiet(marks: ReadonlyMap<string, Mark>, page: ElectedPage, store: string, read: ChangeRead, own?: OwnQuiet): boolean {
  const mark = marks.get(markOf(page));
  const written = page.page === undefined ? undefined : read.pages.get(page.page.id);
  const beside = mark?.beside;
  if (mark === undefined || beside === undefined || written === undefined || mark.store !== store || mark.outcome !== "written") {
    return false;
  }
  if (beside.rest !== page.rest || written.at > beside.wrote) {
    return false;
  }
  const kept = (id: number): ChangeNote | undefined => read.notes.get(id);
  // The person's own page answers for every fact it was handed: one it was not written from is a new fact, and the page is due, however many it cites (rule 4's share is for other pages).
  if (page.subject === "you" && own !== undefined && newFact(page, written.article, beside.wrote, own, kept)) {
    return false;
  }
  const notes = page.notes.flatMap((each) => {
    const found = kept(each.id);
    return found === undefined ? [] : [found];
  });
  return !isMaterial({
    page: { article: written.article, at: beside.wrote },
    notes,
    note: kept,
    now: read.now,
    group: new Set(page.group),
    linked: linksMoved(beside, page),
    since: beside.seen,
  });
}

/** What the filing step may spend: a share of a deep import's money while its rebuild runs; otherwise no sum of its own, the account's day bounds it. */
function filingCap(rebuild: Rebuild | undefined): number {
  return rebuild?.import === undefined ? Number.POSITIVE_INFINITY : IMPORT_FILING_SHARE * rebuild.import.usd;
}

/** A pass's counts before it has done anything. */
/** How the person's own page fared in a pass, by fixed word. */
function youOutcome(counts: Pick<Counts, "youWritten" | "ownUntoldRefused" | "youFailed">): string {
  if (counts.youWritten > 0) {
    return "written";
  }
  if (counts.ownUntoldRefused > 0) {
    return "own_untold";
  }
  return counts.youFailed > 0 ? "failed" : "none";
}

function emptyCounts(): Counts {
  return {
    elected: 0,
    retired: 0,
    dirty: 0,
    theirs: 0,
    made: 0,
    written: 0,
    reserved: 0,
    skipped: 0,
    failedChecks: 0,
    leadsMade: 0,
    calls: 0,
    failedCalls: 0,
    costUsd: 0,
    grounded: 0,
    groundCalls: 0,
    groundFailed: 0,
    groundCostUsd: 0,
    groundDropped: 0,
    groundSoftened: 0,
    groundIrrelevant: 0,
    groundWhy: Object.fromEntries(groundingWhys.map((why) => [why, 0])) as Record<GroundingWhy, number>,
    ownUnits: 0,
    ownReasked: 0,
    ownLeftOut: 0,
    ownUntoldRefused: 0,
    youWritten: 0,
    youFailed: 0,
    dropped: { ...noDrops(), gate: 0 },
    rejected: { empty: 0, unparsed: 0, too_large: 0, gate: 0 },
    linksAdded: 0,
    linksDropped: 0,
  };
}

/** A stored rebuild's deep import, read: its source id and its dollars and calls, or nothing for any other shape. */
function importOf(held: unknown): Rebuild["import"] | undefined {
  if (typeof held !== "object" || held === null) {
    return undefined;
  }
  const { id, usd, calls } = held as { id?: unknown; usd?: unknown; calls?: unknown };
  return typeof id === "string" && typeof usd === "number" && Number.isFinite(usd) && typeof calls === "number" && Number.isFinite(calls)
    ? { id, usd, calls }
    : undefined;
}

export class ArticlesDesk {
  readonly #host: ArticlesHost;
  readonly #log: Log;
  /** The pass on its way, if one is: one at a time. */
  #running: Promise<void> | undefined;
  /** Set from the first moment of an ask for a rebuild to its end, so that no pass starts between the wait for the one in hand and the clearing of the marks. */
  #rebuildPending: boolean = false;
  /** Pages the lanes of the pass in hand have taken and not finished: held against a deep import's money until they are. */
  #inflight = 0;
  /** The subjects the person's own page names that have no page yet in the pass in hand: a page made for one is a link it may take. */
  #waiting = new Set<string>();
  /** Whether a page made in the pass in hand is one the person's own page was waiting for. */
  #linkMade = false;
  /** The family the person's own page names that has no page yet in the pass in hand (`ElectedPage.family`), by subject key. */
  #familyWaiting = new Set<string>();
  /** The relatives of `#familyWaiting` whose page this pass has made, by subject key. */
  #familyMade = new Set<string>();
  /** What the pass's identity steps came to, numbers only: pages whose model knew what they are, pages the web identified, pages given none, lookups made and held back. */
  #identity = { known: 0, web: 0, none: 0, lookups: 0, failed: 0 };
  /** The stamp the last clean pass read and left as it found it, in memory only: a pass due on a change that finds it again reads nothing. */
  #clean: string | undefined;
  /** When a change first asked for a pass while one ran, after its read began: that pass ends with another due, not with none. */
  #askedDuring: number | undefined;
  /** Whether what asked during the pass in hand was the person's own change or an import settling (`now`): then the next pass is within minutes, not at night. */
  #askedDuringNow: boolean = false;
  #askedDuringYou: boolean = false;
  /** True while the pass that runs is the early one: it writes the person's own page and nothing else. */
  #early: boolean = false;
  /** Why the pass in hand runs, and when it began: the own page's trace names both. */
  #cause: OwnPageCause = "night";
  #passStarted: number = 0;
  /**
   * The limits of the deep import whose rebuild runs, in memory only (models do not survive an eviction): a rebuild of an import whose limits are not here waits, and
   * the import hands them again with its next ask. Used only while `#rebuilding()` names the same import.
   */
  #armed: RebuildLimits | undefined;
  /** The last `pages.pass_held` line: why, and when. In memory, so an object that wakes says it again. */
  #heldSaid: { readonly why: string; readonly at: number } | undefined;
  /** How long past its due time the pass going began. */
  #late = 0;
  /** Why the pages of the pass going were drafted and not kept, by the store's fixed word, for the pass's line in the log: codes and counts alone. */
  #unkept: Map<string, number> = new Map();
  /** Set while the filing step tells the connections its notes changed: that change is this pass's own, and brings no pass of its own. */
  #filingTold: boolean = false;

  constructor(host: ArticlesHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    host.storage.sql.exec(SCHEMA);
    addColumns(host.storage.sql);
    // What articles were written from was kept here by fingerprint alone before one row a page: those rows name no page, and go.
    host.storage.sql.exec("DELETE FROM page_articles WHERE basis NOT LIKE 'about:%'");
  }

  /** Whether a pass runs now: the keys it reads under stay until it ends. */
  get running(): boolean {
    return this.#running !== undefined;
  }

  /**
   * A filing, a turn or a run ended, and pages' notes may have changed: a pass comes due `ARTICLE_QUIET_MS` from now, or sooner when the
   * first change waiting was `ARTICLE_WAIT_MAX_MS` ago. Nothing is due where no model is configured.
   */
  soon(reason?: "now" | "you"): void {
    if (this.#host.model() === undefined) {
      return;
    }
    if (this.#filingTold) {
      // The filing step's own edits, told to the connections: the pass that made them writes the pages they change.
      return;
    }
    const now = this.#host.now();
    if (this.#running !== undefined) {
      this.#askedDuring ??= now;
      this.#askedDuringNow ||= reason === "now";
      this.#askedDuringYou ||= reason === "you";
    }
    if (this.#overnight(reason)) {
      if (reason === "you") {
        this.#notDue("no_session");
        this.#host.storage.kv.put(YOU_PENDING_KEY, true);
      }
      this.#setNight(now);
      this.wake();
      return;
    }
    this.#markEarly(reason);
    const first = this.#due()?.first ?? now;
    this.#setDue({ at: Math.min(first + ARTICLE_WAIT_MAX_MS, now + ARTICLE_QUIET_MS), first });
    this.wake();
  }

  /**
   * Whether a change waits for the night: in the batch mode, for anything but an import settling or the person's own change (`now`), and only for a person who has pages already (one who has
   * none gets their first within minutes, as before). Writing pages as the facts trickle in rewrote the same page 14 times on average; one pass a night
   * kept the quality at half the cost.
   */
  #overnight(reason: "now" | "you" | undefined): boolean {
    if (reason === "now" || this.#host.nightly?.() !== true || this.#rebuilding() !== undefined) {
      return false;
    }
    const seeded = new Set(this.#seeded());
    // The person's page, while only the seed has written it, is not theirs yet: a change to it is written within minutes, not held for the night.
    const you = this.#host.storage.kv.get(YOU_ID_KEY);
    if (typeof you === "string" && seeded.has(you)) {
      return false;
    }
    const batched =
      this.#host.storage.kv.get(HAD_PAGES_KEY) === true ||
      this.#host.storage.sql
        .exec("SELECT page FROM page_article_bases WHERE outcome = 'written'")
        .toArray()
        .some((row) => !seeded.has(String(row.page)));
    // A new fact about the person brings their own page within minutes while a session is connected; with none it waits for the night.
    return batched && !(reason === "you" && this.#host.connected?.() === true);
  }

  /** A session is connected: the person's own page, held back for want of one, is asked for again (the hard rail stands: no paid pass runs with none connected). */
  sessionCame(): void {
    const { kv } = this.#host.storage;
    if (kv.get(YOU_PENDING_KEY) !== true || this.#host.connected?.() !== true) {
      return;
    }
    kv.delete(YOU_PENDING_KEY);
    this.soon("you");
  }

  /** An asking that comes due within minutes: a fact about the person while the page waits for the night marks the pass as the early one (once for the burst it batches); any other asking makes it a full pass. */
  #markEarly(reason: "now" | "you" | undefined): void {
    const { kv } = this.#host.storage;
    if (reason !== "you") {
      kv.delete(YOU_EARLY_KEY);
      return;
    }
    if (this.#host.nightly?.() !== true || kv.get(YOU_EARLY_KEY) === true || !this.#batchedPerson()) {
      return;
    }
    kv.put(YOU_EARLY_KEY, true);
  }

  /** Whether the person's pages are held for the night (the early pass is then the exception). */
  #batchedPerson(): boolean {
    return this.#overnight(undefined);
  }

  /**
   * Lab's rewrite of the person's own page, once for the token migration and once for each version of the lead rules (`LEAD_RULES`): written before the model wrote it with the person as `{user}`, or
   * under older lead rules, it would keep a name a rename leaves behind or a lead the rules no longer allow. Its settled mark goes, so the next pass writes it again, and the marks kept
   * (`YOU_TOKENS_KEY`, `YOU_LEAD_RULES_KEY`) make it happen once for each. No other page is read or touched. A locked store leaves it for the next wake.
   */
  async rewriteYouOnce(): Promise<void> {
    const { kv, sql } = this.#host.storage;
    if (kv.get(YOU_TOKENS_KEY) === 3 && kv.get(YOU_LEAD_RULES_KEY) === LEAD_RULES) {
      this.#log("pages.you_rewrite", { outcome: "marked" });
      return;
    }
    try {
      const page = await this.#host.pages.get({ address: YOU_PAGE_ADDRESS });
      if (page !== undefined) {
        sql.exec("DELETE FROM page_article_bases WHERE page = ?", page.id);
        // A page only the seed wrote waits for no night (`#overnight`).
        kv.put(YOU_ID_KEY, page.id);
        this.soon("now");
      }
      kv.put(YOU_TOKENS_KEY, 3);
      kv.put(YOU_LEAD_RULES_KEY, LEAD_RULES);
      this.#log("pages.you_rewrite", { outcome: page === undefined ? "no_page" : "rewritten" });
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        throw error;
      }
      // the marks stay unset, so the next wake tries again
      this.#log("pages.you_rewrite", { outcome: "locked" });
    }
  }

  /** The pages settled as written though no pass wrote them (`SEEDED_KEY`). */
  #seeded(): readonly string[] {
    const held: unknown = this.#host.storage.kv.get(SEEDED_KEY);
    return Array.isArray(held) ? held.filter((id): id is string => typeof id === "string") : [];
  }

  /** The night's update takes a change: a due time already set that is earlier stays, and none is pushed later. */
  #setNight(now: number): void {
    const at = nextNight(now, this.#host.zone?.(), this.#host.jitter?.() ?? 0);
    const due = this.#due();
    if (due === undefined || due.at > at) {
      this.#setDue({ at, first: due?.first ?? now });
    }
  }

  /** When the next daily pass is due after one that ran at `now`: the next 04:00 local in the batch mode, a day on otherwise. */
  #nextUpkeep(now: number): number {
    return this.#host.nightly?.() === true ? nextNight(now, this.#host.zone?.(), this.#host.jitter?.() ?? 0) : now + ARTICLE_UPKEEP_MS;
  }

  /**
   * Pages written by something other than a pass, from the notes they cite (the two every person starts with), are settled as a pass settles one it
   * wrote: from what they are now, so the next pass finds them clean and writes them again only when a note they would be written from comes or
   * changes. Called inside the step that wrote them, with the ids of the pages. Needs keys.
   */
  async settled(pageIds: readonly string[]): Promise<void> {
    if (pageIds.length === 0) {
      return;
    }
    const store = this.#host.marker();
    const keeping = await this.#host.keeping();
    if (keeping.state === "unavailable") {
      return;
    }
    const notes = await this.#host.notes.list({ limit: MAX_NOTES });
    const pages = await this.#host.pages.list({ limit: MAX_PAGES });
    const election = electPages(notes, pages, keeping.state === "set" ? keeping.keeping.leaveOut : [], this.#host.names(), [], await this.#held());
    const seeded = new Set(this.#seeded());
    for (const page of election.elected) {
      if (page.page !== undefined && pageIds.includes(page.page.id)) {
        this.#settle(page.page.id, page.basis, store, "written", ARTICLE_TRIES, {
          rest: page.rest,
          links: linksOf(page),
          seen: seenIn(page),
          wrote: this.#host.now(),
        });
        seeded.add(page.page.id);
        if (page.subject === "you") {
          this.#host.storage.kv.put(YOU_ID_KEY, page.page.id);
        }
      }
    }
    this.#host.storage.kv.put(SEEDED_KEY, [...seeded]);
  }

  /**
   * The person asks for every page to be written again from the facts kept (client protocol, rules 969 to 971). The marks of what each page was written
   * from go for the pages it will write, so those are dirty, and the next pass writes them, most facts first, with the filing step before them. It has no
   * allowance of its own: its calls go through the account's guard as every pass's do, and the account's day bounds it. A rebuild under way (or its queue still
   * waiting) answers `running` and starts nothing: asking twice is asking once. Only in the batch mode.
   */
  async rebuild(limits?: RebuildLimits): Promise<RebuildAnswer> {
    if (this.#host.nightly?.() !== true || (limits?.model ?? this.#host.model()) === undefined) {
      return { started: false, why: "unavailable" };
    }
    // The refusals that need no read are answered at once: a pass in hand may hold for minutes, and a person asking a second time (or while the night's pass
    // works) is told where it stands rather than left to wait. They are checked again under the order frames are handled in, where they can change.
    if (this.#rebuildPending) {
      return { started: false, why: "running" };
    }
    const refused = limits === undefined ? this.#refusedRebuild() : this.#importHeld(limits);
    if (refused !== undefined) {
      return typeof refused === "string" ? { started: false, why: refused, ...(refused === "running" ? this.#progressOf() : {}) } : refused;
    }
    // From here to the clearing of the marks no pass may start (`alarm`): the one in hand ends first, and a pass that read before the marks went would
    // end the rebuild having written almost nothing.
    this.#rebuildPending = true;
    try {
      return await this.#startRebuild(limits);
    } finally {
      this.#rebuildPending = false;
      this.wake();
    }
  }

  /**
   * What an ask for a deep import's rebuild comes to before anything is read, if it need not start one. Another rebuild under way (the person's, or another import's)
   * is `running`. The same import's own, while it runs, takes these limits (its models do not outlive the object) and answers `running` with where it stands; once it
   * ended, `idle` with the same progress, and nothing is started over it: pages its allowance did not reach stay in the queue for the nights (`finished` is false).
   */
  #importHeld(limits: RebuildLimits): RebuildAnswer | "running" | undefined {
    const running = this.#rebuilding();
    if (running !== undefined) {
      if (running.import?.id !== limits.id) {
        return "running";
      }
      this.#armed = limits;
      const now = this.#host.now();
      if (this.#running === undefined) {
        this.#setDue({ at: now, first: this.#due()?.first ?? now });
      }
      this.wake();
      return { started: false, why: "running", ...this.#progressOf() };
    }
    return this.#queue()?.import === limits.id ? { started: false, why: "idle", ...this.#progressOf() } : undefined;
  }

  /** Why an ask for a rebuild is refused before anything is read: one is under way, or the pages it did not reach still wait for the nights. */
  #refusedRebuild(): "running" | undefined {
    // Pages a rebuild did not reach wait for the nights: that rebuild is still going, and a second ask does not start another over it.
    return this.#rebuilding() !== undefined || this.#queued().length > 0 ? "running" : undefined;
  }

  async #startRebuild(limits?: RebuildLimits): Promise<RebuildAnswer> {
    await this.#running;
    const now = this.#host.now();
    let began: number | "running" | "nothing" | "off" | "unavailable";
    try {
      began = await this.#host.serialize(async () => {
        const refused = this.#refusedStart(limits);
        if (refused !== undefined) {
          return refused;
        }
        const keeping = await this.#host.keeping();
        if (keeping.state === "unavailable") {
          return "unavailable" as const;
        }
        if (keeping.state === "set" && !keeping.keeping.remember) {
          return "off" as const;
        }
        const notes = await this.#host.notes.list({ limit: MAX_NOTES });
        const pages = await this.#host.pages.list({ limit: MAX_PAGES });
        const election = electPages(notes, pages, keeping.state === "set" ? keeping.keeping.leaveOut : [], this.#host.names(), [], await this.#held());
        const elected = limits?.touched === true ? touchedBy(election.elected, notes, limits.id) : election.elected;
        if (elected.length === 0) {
          return "nothing" as const;
        }
        return this.#beginRebuilding(now, limits, elected);
      });
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return { started: false, why: "unavailable" };
      }
      throw error;
    }
    if (typeof began === "string") {
      return { started: false, why: began, ...(began === "running" ? this.#progressOf() : {}) };
    }
    this.#clean = undefined;
    this.#setDue({ at: now, first: now });
    return { started: true, pages: began };
  }

  /** Why a rebuild asked for does not start: the person's, one under way or its queue waiting; a deep import's, only another rebuild under way. */
  #refusedStart(limits: RebuildLimits | undefined): "running" | undefined {
    if (limits === undefined) {
      return this.#refusedRebuild();
    }
    return this.#rebuilding() === undefined ? undefined : "running";
  }

  /**
   * The rebuild begun, in the step that read the election: its queue and its record are kept and the marks of the pages it writes go. It writes every page it
   * elects, the person's as a deep import's. Answers how many pages it will write at most.
   */
  #beginRebuilding(now: number, limits: RebuildLimits | undefined, elected: readonly ElectedPage[]): number {
    const queued = elected.slice(0, REBUILD_ELECT_MAX_PAGES).map(markOf);
    this.#host.storage.kv.put(REBUILD_QUEUE_KEY, {
      startedAt: now,
      ...(limits === undefined ? {} : { import: limits.id }),
      total: queued.length,
      left: queued,
    } satisfies RebuildQueue);
    // One step with the reads: no pass sees the marks gone without the rebuild, or the rebuild without the marks gone.
    for (const mark of queued) {
      this.#host.storage.sql.exec("DELETE FROM page_article_bases WHERE page = ?", mark);
    }
    this.#host.storage.kv.put(HAD_PAGES_KEY, true);
    const own = limits === undefined ? {} : { import: { id: limits.id, usd: limits.usd, calls: limits.calls } };
    this.#host.storage.kv.put(REBUILD_KEY, { startedAt: now, ...own, pages: 0, expected: queued.length, throws: 0 } satisfies Rebuild);
    if (limits !== undefined) {
      this.#host.storage.kv.delete(IMPORT_DAY_KEY);
      this.#armed = limits;
    }
    this.#host.storage.kv.delete(FILED_KEY);
    return queued.length;
  }

  /** Sets the alarm for the next pass due, a change's or the upkeep's, if any: at start, once keys come, and after each pass. */
  wake(): void {
    if (this.#host.model() === undefined) {
      return;
    }
    const next = this.#next();
    if (next !== undefined) {
      this.#host.wakeAt(next);
    }
  }

  /** When the next pass is due, if one is. */
  #next(): number | undefined {
    const times = [this.#due()?.at, this.#upkeep(), this.#hostUpkeep()].filter((at): at is number => at !== undefined);
    return times.length === 0 ? undefined : Math.min(...times);
  }

  /**
   * The alarm fired: a pass due runs now, within the alarm's slice (`endsAt`), and the next is set. Without keys nothing is read and the
   * pass stays due for the session that brings them; while a turn or a run works, it comes due a quiet time later. Never fails its caller.
   */
  async alarm(endsAt: number): Promise<void> {
    if (this.#running !== undefined) {
      return this.#running;
    }
    if (this.#rebuildPending) {
      // A rebuild is being set up: it sets the alarm again when it has, and this pass comes with it.
      return;
    }
    const now = this.#host.now();
    const next = this.#next();
    if (next === undefined || this.#host.model() === undefined) {
      return;
    }
    if (!this.#host.ready()) {
      if (next <= now) {
        this.#heldBack("locked", now - next);
      }
      return;
    }
    if (next > now) {
      // Another desk's alarm came first and spent the object's one alarm: set it again for this pass.
      this.wake();
      return;
    }
    const running = this.#runDue(endsAt).finally(() => {
      this.#running = undefined;
    });
    this.#running = running;
    return running;
  }

  /**
   * Takes the early mark for the pass that starts: false when the pass must not run (an early one with no session waits for the night, as any change does, because it is paid work);
   * otherwise the pass runs early (the person's page alone) when it was marked and no upkeep is due with it.
   */
  #beginEarly(cause: PassCause): boolean {
    const { kv } = this.#host.storage;
    const marked = kv.get(YOU_EARLY_KEY) === true;
    kv.delete(YOU_EARLY_KEY);
    // A full pass owed is the one that runs: it writes the person's own page with the rest, where an early one would send the rest to the next night.
    if (!marked || cause !== "change" || kv.get(FULL_OWED_KEY) === true) {
      return true;
    }
    if (this.#host.connected?.() !== true) {
      this.#heldBack("no_session", this.#lateBy());
      this.#notDue("no_session");
      kv.put(YOU_PENDING_KEY, true);
      kv.delete(DUE_KEY);
      this.#setNight(this.#host.now());
      this.wake();
      return false;
    }
    this.#early = true;
    return true;
  }

  /** The host is busy: the pass comes later, and an early pass of the person's own page that was waiting says so in a record. */
  #busy(): void {
    this.#heldBack("busy", this.#lateBy());
    if (this.#host.storage.kv.get(YOU_EARLY_KEY) === true) {
      this.#notDue("busy");
    }
    this.#later();
  }

  /** How long the pass due has been due: nothing where none is. */
  #lateBy(): number {
    const next = this.#next();
    return next === undefined ? 0 : Math.max(0, this.#host.now() - next);
  }

  /**
   * A pass that is due did not run, or stopped for want of keys: said in the log, with the reason and how long it has been due, so that a pass which
   * never gets its turn shows without anyone watching it. Once for a reason, then again only after `HELD_LOG_MS`. Fixed words and times alone.
   */
  #heldBack(why: "locked" | "busy" | "no_session", lateMs: number): void {
    const now = this.#host.now();
    const said = this.#heldSaid;
    if (said !== undefined && said.why === why && now >= said.at && now - said.at < HELD_LOG_MS) {
      return;
    }
    this.#heldSaid = { why, at: now };
    this.#log("pages.pass_held", { why, late_ms: lateMs, full_owed: this.#host.storage.kv.get(FULL_OWED_KEY) === true });
  }

  async #runDue(endsAt: number): Promise<void> {
    if (this.#host.busy()) {
      this.#busy();
      return;
    }
    let ended: ArticlesEnded;
    await this.#runHostUpkeep();
    // A change asked for from here on may come after the pass's read: it brings another pass, where the end of this one would forget it.
    this.#askedDuring = undefined;
    this.#askedDuringNow = false;
    this.#askedDuringYou = false;
    const cause: PassCause = (this.#upkeep() ?? Number.POSITIVE_INFINITY) <= this.#host.now() ? "upkeep" : "change";
    this.#late = this.#lateBy();
    if (!this.#beginEarly(cause)) {
      return;
    }
    for (const key of RETIRED_KEYS) {
      this.#host.storage.kv.delete(key);
    }
    const passStarted = this.#host.now();
    try {
      ended = await this.pass(endsAt, cause);
    } catch (error) {
      this.#log("pages.articles", { outcome: "failed" });
      this.#host.failed(error);
      ended = "thrown";
    }
    const now = this.#host.now();
    const asked = this.#askedDuring;
    const askedNow = this.#askedDuringNow;
    const askedYou = this.#askedDuringYou;
    const wasEarly = this.#early;
    this.#askedDuring = undefined;
    this.#askedDuringNow = false;
    this.#askedDuringYou = false;
    this.#early = false;
    if (ended === "locked") {
      // Due still: the session that brings keys wakes it.
      this.#heldBack("locked", this.#lateBy());
      return;
    }
    this.#heldSaid = undefined;
    // A pass that read nothing is no upkeep: the daily one still comes, for what only time changes (a page whose picture lookup failed).
    if (ended !== "unchanged" && !wasEarly) {
      this.#host.storage.kv.put(UPKEEP_KEY, this.#nextUpkeep(now));
    }
    const rebuilt = this.#rebuildEnded(ended, passStarted);
    if (rebuilt === "again" || ended === "more" || ended === "busy") {
      this.#dueAgain(now, wasEarly);
    } else {
      if (!wasEarly) {
        this.#host.storage.kv.delete(FULL_OWED_KEY);
      }
      this.#dueAfter(now, { asked, askedNow, askedYou }, wasEarly);
    }
    this.wake();
  }

  /** A pass ended with more of its own to do: it comes due a quiet time on, as the kind it was. */
  #dueAgain(now: number, wasEarly: boolean): void {
    const { kv } = this.#host.storage;
    kv.put(DUE_KEY, { at: now + ARTICLE_QUIET_MS, first: now } satisfies Due);
    // What a full pass left is the rest of a full pass: a fact about the person kept meanwhile does not turn it into the early one.
    kv.put(wasEarly ? YOU_EARLY_KEY : FULL_OWED_KEY, true);
  }

  /** What comes due after a pass that ended with nothing more of its own to do: what asked in its time, with the reason it asked for, or none. */
  #dueAfter(now: number, wanted: { readonly asked: number | undefined; readonly askedNow: boolean; readonly askedYou: boolean }, wasEarly: boolean): void {
    this.#dueAfterAsked(now, wanted);
    if (wasEarly) {
      // The other pages kept their night: an early pass reads none of them.
      this.#setNight(now);
    }
  }

  #dueAfterAsked(
    now: number,
    { asked, askedNow, askedYou }: { readonly asked: number | undefined; readonly askedNow: boolean; readonly askedYou: boolean },
  ): void {
    this.#host.storage.kv.delete(DUE_KEY);
    if (asked === undefined) {
      return;
    }
    // What asked in the pass's time keeps its reason: the person's own correction is written within minutes, as it would have been outside a pass.
    let reason: "now" | "you" | undefined = askedYou ? "you" : undefined;
    if (askedNow) {
      reason = "now";
    }
    if (this.#overnight(reason)) {
      this.#setNight(now);
    } else {
      this.#markEarly(reason);
      this.#setDue({ at: Math.min(asked + ARTICLE_WAIT_MAX_MS, now + ARTICLE_QUIET_MS), first: asked });
    }
  }

  /**
   * The filing step before a pass writes (batch mode): the facts that sit on the person's own page alone and came after the last night's look are put to
   * the model against the subjects the notes already name (`@sylo/loop/page-refile`: code decides everything after its answer, and a second look keeps
   * only the filings it calls right), and the filings are made as the notes' own subjects, so their pages come due. A rebuild looks at every fact again,
   * up to `REBUILD_FILING_ROUNDS` rounds. It never stops the pass: a step that fails is logged and the pages are written from the notes as they are.
   */
  async #file(endsAt: number, counts: Counts): Promise<void> {
    const model = this.#model();
    const rebuild = this.#rebuilding();
    const rebuilding = rebuild !== undefined;
    // No held name does not skip it: the calls then name the person by a description (`UNNAMED_PERSON`), and a fact left unfiled never reaches their page.
    if (model === undefined) {
      return;
    }
    const cap = filingCap(rebuild);
    let used = 0;
    for (let round = 0; round < (rebuilding ? REBUILD_FILING_ROUNDS : NIGHT_FILING_ROUNDS); round++) {
      if (this.#host.busy() || this.#host.now() > endsAt - ARTICLE_ROOM_MS || used >= cap) {
        return;
      }
      const done = await this.#fileRound(model, cap - used);
      if (done === undefined) {
        return;
      }
      used += done.costUsd;
      counts.costUsd += done.costUsd;
      if (!done.more) {
        return;
      }
    }
  }

  #stepped<T>(step: MepediaStep, run: () => Promise<T>, options?: StepOptions<T>): Promise<T> {
    return this.#host.step === undefined ? run() : this.#host.step(step, run, options);
  }

  /** The merging step, after the filing step and before dreaming: the account's day bounds it, and it never stops the pass. */
  async #merge(): Promise<void> {
    if (this.#host.merge === undefined || this.#rebuilding() !== undefined) {
      return;
    }
    let spent = 0;
    try {
      await this.#stepped(
        "merging",
        async () => {
          const merged = await this.#host.merge?.();
          spent += merged?.costUsd ?? 0;
          return merged;
        },
        { spent: () => spent, held: (result) => result === undefined },
      );
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
    }
  }

  /** What election is held to: the host's, and with the second writer the subject rulings kept (`#rule`). */
  async #held(): Promise<ArticleHold | undefined> {
    const held = await this.#host.held?.();
    if (held?.writer !== 2) {
      return held;
    }
    const also = this.#host.storage.kv.get(ALSO_KEY);
    const ids = Array.isArray(also) ? also.filter((id): id is number => typeof id === "number") : [];
    return { ...held, rulings: rulingsOf(this.#host.storage.kv.get(RULINGS_KEY)), ...(ids.length === 0 ? {} : { alsoYou: ids }) };
  }

  /**
   * The subject rulings, once a night, in the batch mode with the second writer: one call on the check route puts the pairs of subjects that may be one thing
   * spelled two ways, and the new subjects that may be an errand, to the model (`@sylo/loop/page-subjects`). A failed call is not tried again; an answer that
   * cannot be read rules nothing. A spelling newly folded into a standing page makes that page dirty once, so it is written with the folded facts. The rulings
   * are kept by fingerprint (no name, no word of a note); those of subjects no note names any more go. The call is on the account's guard as every call is.
   */
  async #rule(model: LabelModel, counts: Counts): Promise<void> {
    const night = Math.floor(this.#host.now() / DAY_MS);
    if (this.#rebuilding() !== undefined || this.#host.storage.kv.get(RULED_KEY) === night) {
      return;
    }
    try {
      const seen = await this.#host.serialize(async () => {
        const keeping = await this.#host.keeping();
        const held = await this.#held();
        if (keeping.state === "unavailable" || (keeping.state === "set" && !keeping.keeping.remember) || held?.writer !== 2) {
          return undefined;
        }
        const notes = await this.#host.notes.list({ limit: MAX_NOTES });
        const pages = await this.#host.pages.list({ limit: MAX_PAGES });
        return { notes, pages, held, leaveOut: keeping.state === "set" ? keeping.keeping.leaveOut : [] };
      });
      if (seen === undefined) {
        return;
      }
      const { notes, pages, held, leaveOut } = seen;
      const names = this.#host.names();
      const earlier = rulingsHeld(notes, leaveOut, names, rulingsOf(this.#host.storage.kv.get(RULINGS_KEY)), held);
      const asks = rulingAsks(notes, pages, leaveOut, names, earlier, held);
      let next = earlier;
      if (asks.length > 0) {
        this.#host.storage.kv.put(RULED_KEY, night);
        const text = await this.#send(this.#checkModel() ?? model, rulingRequest(asks), counts);
        const answered = text === undefined || text === "spent" || text === "thrown" ? NO_RULINGS : readRulings(text, asks);
        next = rulingsHeld(notes, leaveOut, names, withRulings(earlier, answered), held);
        this.#clearFolded(pages, rulingFolds(notes, leaveOut, names, earlier, held), rulingFolds(notes, leaveOut, names, next, held));
      }
      this.#host.storage.kv.put(RULINGS_KEY, next);
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
    }
  }

  /** A spelling newly folded into a standing page makes that page dirty once: its mark goes, and it is written with the folded facts. */
  #clearFolded(pages: readonly Page[], was: ReadonlyMap<string, string>, now: ReadonlyMap<string, string>): void {
    for (const [from, into] of now) {
      const standing = was.get(from) === into ? undefined : pages.find((page) => pageKey(page) === into);
      if (standing !== undefined) {
        this.#host.storage.sql.exec("DELETE FROM page_article_bases WHERE page = ?", standing.id);
      }
    }
  }

  /** The nightly dreaming pass, after the filing step and before the pages are written: the account's day bounds it, and it never stops the pass. */
  async #dream(): Promise<void> {
    if (this.#rebuilding() !== undefined) {
      return;
    }
    try {
      await this.#stepped("dreaming", async () => this.#host.dream?.(), { held: (result) => result === undefined });
    } catch (error) {
      this.#host.failed(error);
    }
  }

  /** One round of the filing step, over at most `REFILE_MAX_CALLS` batches; undefined where there was nothing to do or it failed, else its cost and whether facts are left. */
  async #fileRound(model: LabelModel, allowedUsd: number): Promise<{ readonly costUsd: number; readonly more: boolean } | undefined> {
    const person = this.#host.names().person ?? "";
    let seen: { readonly store: string; readonly notes: readonly Note[]; readonly options: RefileOptions; readonly candidates: readonly Note[] } | undefined;
    try {
      seen = await this.#host.serialize(async () => {
        const keeping = await this.#host.keeping();
        if (keeping.state === "unavailable" || (keeping.state === "set" && !keeping.keeping.remember)) {
          return undefined;
        }
        const options: RefileOptions = { remember: true, leaveOut: keeping.state === "set" ? keeping.keeping.leaveOut : [] };
        const after = filedAfter(this.#host.storage.kv.get(FILED_KEY));
        // Facts already looked at under these rules stay out of the candidates (they have no subject, so they are not the catalogue either).
        const notes = (await this.#host.notes.list({ limit: MAX_NOTES })).filter((note) => (note.about ?? []).length > 0 || note.id > after);
        const candidates = refileCandidates(notes, options);
        return candidates.length === 0 ? undefined : { store: this.#host.marker(), notes, options, candidates };
      });
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return undefined;
      }
      throw error;
    }
    if (seen === undefined) {
      return undefined;
    }
    const covered = seen.candidates.slice(0, REFILE_MAX_CALLS * REFILE_BATCH);
    const last = covered[covered.length - 1]?.id;
    let costUsd = 0;
    let exhausted = false;
    const spend: RefileSpend = {
      allows: () => {
        exhausted = costUsd >= allowedUsd || !this.#takeCall();
        return !exhausted;
      },
      record: (usd) => {
        const cost = Number.isFinite(usd) && usd > 0 ? usd : ARTICLE_ASSUMED_COST_USD;
        costUsd += cost;
        this.#spent(cost);
      },
    };
    let ran: Awaited<ReturnType<typeof refile>>;
    try {
      ran = await refile(
        seen.notes,
        person,
        async ({ system, user, maxTokens }) => {
          const answer = await model({ system, user, maxTokens });
          // the account's day refused the call: the round ends as spent, which is no failure
          exhausted ||= answer.failure?.code === "day_limit";
          if (answer.text === undefined && answer.answered !== true) {
            throw new Error("the model gave no answer");
          }
          return { text: answer.text, costUsd: answer.costUsd };
        },
        seen.options,
        spend,
      );
    } catch (error) {
      // A step the account's day (or an import's money) stopped is no error; a call that failed is reported, and nothing is applied.
      this.#log("pages.filing", { outcome: exhausted ? "spent" : "failed", cost_micro_usd: microUsd(costUsd) });
      if (!exhausted) {
        this.#host.failed(error);
      }
      return undefined;
    }
    const moved = await this.#applyFiling(seen.store, ran.plan.edits, ran.plan.also);
    if (last !== undefined && moved !== "moved") {
      this.#host.storage.kv.put(FILED_KEY, { after: last, rules: REFILE_RULES });
    }
    this.#log("pages.filing", {
      outcome: moved === "moved" ? "moved" : "done",
      asked: ran.plan.asked,
      calls: ran.calls,
      checked: ran.checked,
      kept: ran.kept,
      filed: typeof moved === "number" ? moved : 0,
      created: ran.plan.created.length,
      cost_micro_usd: microUsd(costUsd),
      cost_usd: costUsd,
    });
    return { costUsd, more: seen.candidates.length > covered.length };
  }

  /** The filings the plan made, as the notes' own subjects (by your Sylo): how many were made; `moved` where the store has another marker now and nothing was. */
  async #applyFiling(store: string, edits: readonly Filing[], also: readonly number[]): Promise<number | "moved"> {
    const tally = { filed: 0 };
    try {
      const outcome = await this.#host.serialize(async () => {
        if (this.#host.marker() !== store) {
          return "moved" as const;
        }
        const keeping = await this.#host.keeping();
        if (keeping.state === "unavailable" || (keeping.state === "set" && !keeping.keeping.remember)) {
          return 0;
        }
        await this.#editEach(edits, tally);
        this.#keepAlso(edits, also);
        return tally.filed;
      });
      if (typeof outcome === "number" && outcome > 0) {
        this.#filingTold = true;
        try {
          await this.#host.notesChanged?.();
        } finally {
          this.#filingTold = false;
        }
      }
      return outcome;
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return tally.filed;
      }
      throw error;
    }
  }

  /** The filed facts also about the person's own life, kept by id so the person's own page is handed them (`ArticleHold.alsoYou`). Called where the filing is applied, in the store's step. */
  #keepAlso(edits: readonly Filing[], also: readonly number[]): void {
    const filed = new Set(edits.map((edit) => edit.id));
    const added = also.filter((id) => filed.has(id));
    if (added.length === 0) {
      return;
    }
    const held = this.#host.storage.kv.get(ALSO_KEY);
    const before = Array.isArray(held) ? held.filter((id): id is number => typeof id === "number") : [];
    this.#host.storage.kv.put(ALSO_KEY, [...new Set([...before, ...added])].slice(-ALSO_MAX));
  }

  /** Each filing made as the note's own subject; a fact the person changed or removed since it was read is passed over, never changed (the version is the one read). */
  async #editEach(edits: readonly Filing[], tally: { filed: number }): Promise<void> {
    for (const edit of edits) {
      try {
        const done = await this.#host.notes.edit(edit.id, edit.version, { about: edit.about }, this.#host.now(), "sylo");
        tally.filed += done.outcome === "done" ? 1 : 0;
      } catch (error) {
        if (!(error instanceof NoteRefused)) {
          throw error;
        }
      }
    }
  }

  /** A turn or a run works: the pass comes due a quiet time later. */
  #later(): void {
    const now = this.#host.now();
    this.#setDue({ at: now + ARTICLE_QUIET_MS, first: this.#due()?.first ?? now });
    // Not `wake()`: the host upkeep may be due already and would set an alarm in the past, again and again, while the object is busy.
    this.#host.wakeAt(now + ARTICLE_QUIET_MS);
  }

  /**
   * One pass: every note and page read in one step, the pages elected, and each dirty one written, most notes first, at most
   * `ARTICLE_PAGES_A_PASS`. One a change asked for reads nothing when nothing changed since the last clean pass. Says why it ended, and logs
   * how it went in counts.
   */
  async pass(endsAt: number, cause: PassCause = "upkeep"): Promise<ArticlesEnded> {
    const started = this.#host.now();
    this.#passStarted = started;
    this.#cause = this.#causeOf(cause);
    const counts = emptyCounts();
    this.#linkMade = false;
    this.#unkept = new Map();
    this.#identity = { known: 0, web: 0, none: 0, lookups: 0, failed: 0 };
    let ended = await this.#pass(endsAt, cause, counts);
    // A page just made is one the person's own may now link (the company they run): another pass, a quiet time on, writes it again with the link.
    if (ended === "done" && this.#linkMade) {
      ended = "more";
    }
    this.#log("pages.articles", {
      outcome: ended,
      early: this.#early,
      late_ms: this.#late,
      elected: counts.elected,
      retired: counts.retired,
      dirty: counts.dirty,
      theirs: counts.theirs,
      made: counts.made,
      written: counts.written,
      reserved: counts.reserved,
      skipped: counts.skipped,
      failed_checks: counts.failedChecks,
      leads_made: counts.leadsMade,
      calls: counts.calls,
      failed_calls: counts.failedCalls,
      cost_micro_usd: microUsd(counts.costUsd),
      cost_usd: counts.costUsd,
      grounded: counts.grounded,
      ground_calls: counts.groundCalls,
      ground_failed: counts.groundFailed,
      ground_cost_micro_usd: microUsd(counts.groundCostUsd),
      ground_cost_usd: counts.groundCostUsd,
      ground_dropped: counts.groundDropped,
      ground_softened: counts.groundSoftened,
      ground_irrelevant: counts.groundIrrelevant,
      own_units: counts.ownUnits,
      own_reasked: counts.ownReasked,
      own_left_out: counts.ownLeftOut,
      own_untold_refused: counts.ownUntoldRefused,
      you: youOutcome(counts),
      ...Object.fromEntries(groundingWhys.map((why) => [`ground_${why}`, counts.groundWhy[why]])),
      ...Object.fromEntries([...articleDrops, "gate" as const].map((reason) => [`dropped_${reason}`, counts.dropped[reason]])),
      rejected_empty: counts.rejected.empty,
      rejected_unparsed: counts.rejected.unparsed,
      rejected_too_large: counts.rejected.too_large,
      rejected_gate: counts.rejected.gate,
      links_added: counts.linksAdded,
      links_dropped: counts.linksDropped,
      unkept: [...this.#unkept.values()].reduce((sum, each) => sum + each, 0),
      ...Object.fromEntries([...this.#unkept].map(([why, pages]) => [`unkept_${why}`, pages])),
      identity_known: this.#identity.known,
      identity_web: this.#identity.web,
      identity_none: this.#identity.none,
      identity_lookups: this.#identity.lookups,
      identity_failed: this.#identity.failed,
      duration_ms: this.#host.now() - started,
    });
    return ended;
  }

  /** The subjects the person's own page names that have no page yet: a page made for one is a link it may take. */
  #waitingFor(elected: readonly ElectedPage[]): void {
    const own = elected.find((each) => each.subject === "you");
    this.#waiting = new Set(own?.links?.waiting ?? []);
    this.#familyWaiting = new Set((own?.family ?? []).filter((tie) => tie.address === undefined).map((tie) => subjectKey(tie.name)));
    this.#familyMade = new Set();
  }

  #madeFor(ended: string, page: ElectedPage): void {
    this.#linkMade ||= ended === "made" && this.#waiting.has(subjectKey(page.title));
    // a relative's page made: the person's own page is written again next pass, so its family rows link it (`RELINK_KEY`)
    if (ended === "made" && this.#familyWaiting.has(subjectKey(page.title))) {
      this.#linkMade = true;
      this.#familyMade.add(subjectKey(page.title));
      this.#host.storage.kv.put(RELINK_KEY, true);
    }
  }

  #causeOf(cause: PassCause): OwnPageCause {
    if (this.#early) {
      return "early";
    }
    if (cause === "upkeep") {
      return "upkeep";
    }
    return this.#host.storage.kv.get(RELINK_KEY) === true ? "rewrite" : "night";
  }

  /** The own page was elected and this pass does not write it: said in a record (at most one an hour), with the reason. */
  #notDueOwn(elected: readonly ElectedPage[], dirty: readonly ElectedPage[], read: PassRead): void {
    const you = elected.find((page) => page.subject === "you");
    if (you === undefined || dirty.includes(you)) {
      return;
    }
    this.#notDue(isSettled(read.marks, you, read.store) ? "settled" : "quiet");
  }

  /** A `not_due` record of the own page for a traced account, at most one an hour. Content-free. */
  #notDue(why: NotDueWhy): void {
    const hook = this.#host.pageTrace;
    const now = this.#host.now();
    const last = this.#host.storage.kv.get(NOT_DUE_TRACE_KEY);
    if (hook === undefined || (typeof last === "number" && last <= now && now - last < NOT_DUE_TRACE_MS)) {
      return;
    }
    this.#host.storage.kv.put(NOT_DUE_TRACE_KEY, now);
    this.#tell({ v: 1, kind: "run", work: "page-you", writer: 2, leadRules: LEAD_RULES, outcome: "not_due", why }, now);
  }

  /** The record to the host's trace, never failing the pass. */
  #tell(record: PageTraceRecord, startedAt: number): void {
    try {
      void Promise.resolve(this.#host.pageTrace?.(record, startedAt)).catch((error) => this.#host.failed(error));
    } catch (error) {
      this.#host.failed(error);
    }
  }

  async #pass(endsAt: number, cause: PassCause, counts: Counts): Promise<ArticlesEnded> {
    const model = this.#model();
    if (model === undefined) {
      // A deep import's rebuild whose models are not here (the object was evicted since): it waits for the import's next ask, and is not over.
      return this.#rebuilding()?.import === undefined ? "done" : "busy";
    }
    if (this.#host.nightly?.() === true && !this.#early) {
      await this.#stepped("filing", () => this.#file(endsAt, counts), { spent: () => counts.costUsd });
      await this.#merge();
      await this.#dream();
      await this.#rule(model, counts);
    }
    const read = await this.#read(endsAt, cause, counts);
    if (typeof read === "string") {
      return read;
    }
    const { store, election } = read;
    const { dirty: every, reserved } = this.#dirtyOf(read, counts);
    // The early pass writes the person's own page alone: every other page keeps its night.
    const dirty = this.#early ? every.filter((page) => page.subject === "you") : every;
    this.#notDueOwn(election.elected, every, read);
    counts.elected = election.elected.length;
    this.#waitingFor(election.elected);
    counts.theirs = election.theirs;
    counts.dirty = dirty.length;
    counts.reserved = reserved;
    if (read.cut !== undefined) {
      return read.cut;
    }
    const written = await this.#stepped("writing", () => this.#writeDirty(endsAt, model, dirty, store, counts, read), { spent: () => counts.costUsd });
    if (counts.linksAdded + counts.linksDropped > 0) {
      this.#host.booked?.("links");
    }
    if (written !== "done") {
      return written;
    }
    const ended = await this.#passAfter(endsAt, read);
    // Clean when nothing moved from the read to the end, the pass's own writes among them: the next pass due on a change, finding this stamp
    // again, has nothing to do.
    if (ended === "done" && !this.#early && read.stamp !== undefined && (await this.#stampNow()) === read.stamp) {
      this.#clean = read.stamp;
    }
    return ended;
  }

  #ownQuiet(): OwnQuiet {
    const { kv } = this.#host.storage;
    const role = seedRoleNote(kv);
    const accounted: unknown = kv.get(YOU_ACCOUNTED_KEY);
    return {
      exclude: new Set([...seededNotes(kv).keys(), ...(role === undefined ? [] : [role])]),
      accounted: Array.isArray(accounted) ? new Set(accounted.filter((id): id is number => typeof id === "number")) : undefined,
    };
  }

  /** The pages a read finds out of date, in the order they are written: a rebuild's queue first, then those citing a fact a merge outdated. */
  #dirtyOf(read: PassRead, counts: Counts): { readonly dirty: readonly ElectedPage[]; readonly reserved: number } {
    const { store, election, marks } = read;
    const changes: ChangeRead = {
      notes: new Map(read.notes.map((note) => [note.id, note])),
      pages: new Map(read.pages.map((page) => [page.id, page])),
      now: this.#host.now(),
    };
    const queued = this.#pruneQueue(election.elected);
    if (queued.length > 0) {
      this.#host.booked?.("rebuild");
    }
    const relink = this.#host.storage.kv.get(RELINK_KEY) === true;
    const own = this.#ownQuiet();
    return withinReserve(
      outdatedFirst(
        this.#queuedFirst(
          election.elected.filter(
            (page) =>
              queued.includes(markOf(page)) ||
              (page.subject === "you" && relink) ||
              (!isSettled(marks, page, store) && !isQuiet(marks, page, store, changes, own)),
          ),
          queued,
        ),
        pagesCitingOutdated(read.notes, read.pages),
      ),
      read.pages.length - counts.retired,
    );
  }

  /**
   * The hourly upkeep's relationships part: the pages of at most `max` people whose notes changed since their page was written, written as a pass writes them,
   * and none of the night's other steps. Says how many were written, none where a pass or a rebuild is going, there is no model, or nothing is out of date.
   * Never fails its caller.
   */
  async relationships(endsAt: number, options: { readonly max: number }): Promise<{ readonly written: number } | undefined> {
    const model = this.#model();
    if (this.#running !== undefined || this.#rebuildPending || this.#rebuilding() !== undefined || model === undefined || !this.#host.ready()) {
      return undefined;
    }
    const running = this.#relationships(endsAt, model, options);
    this.#running = running.then(
      () => undefined,
      () => undefined,
    );
    try {
      return await running;
    } finally {
      this.#running = undefined;
    }
  }

  async #relationships(endsAt: number, model: LabelModel, options: { readonly max: number }): Promise<{ readonly written: number } | undefined> {
    const counts = emptyCounts();
    try {
      const read = await this.#read(endsAt, "change", counts);
      if (typeof read === "string") {
        return undefined;
      }
      const dirty = this.#dirtyOf(read, counts)
        .dirty.filter((page) => page.subject !== "you" && page.subject.kind === "person")
        .slice(0, options.max);
      for (const page of dirty) {
        if (this.#host.busy()) {
          break;
        }
        const ended = await this.#page(model, page, read.store, counts, read);
        this.#leavesQueue(ended, page);
        if (this.#took(ended, page, counts) !== undefined) {
          break;
        }
      }
      this.#log("pages.articles", {
        outcome: "upkeep",
        dirty: dirty.length,
        written: counts.written,
        made: counts.made,
        calls: counts.calls,
        cost_micro_usd: microUsd(counts.costUsd),
        cost_usd: counts.costUsd,
      });
      return counts.written + counts.made === 0 && dirty.length === 0 ? undefined : { written: counts.written + counts.made };
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      return undefined;
    }
  }

  /**
   * The dirty pages written, most notes first, at most `ARTICLE_PAGES_A_PASS`, each started only while nothing works and the slice has room. In the batch
   * mode the second writer's pages go `PAGE_LANES` at a time; a page that ends the pass stops the others from starting more, and says why.
   */
  async #writeDirty(endsAt: number, model: LabelModel, dirty: readonly ElectedPage[], store: string, counts: Counts, read: PassRead): Promise<ArticlesEnded> {
    const lanes = this.#host.nightly?.() === true ? PAGE_LANES : 1;
    let next = 0;
    let stopped: ArticlesEnded | undefined;
    this.#inflight = 0;
    const lane = async (): Promise<void> => {
      while (stopped === undefined) {
        const at = next++;
        const page = dirty[at];
        if (page === undefined) {
          return;
        }
        stopped = this.#stopBefore(at, endsAt);
        if (stopped !== undefined) {
          return;
        }
        // The page is taken (counted, its money held) before its first call, not after its last, so lanes side by side cannot go past the rebuild's pages or dollars.
        if (!this.#rebuildTake()) {
          stopped = "done";
          return;
        }
        let ended: PageEnded | undefined;
        try {
          ended = await this.#page(model, page, store, counts, read);
        } finally {
          this.#rebuildFinished(ended === "made" || ended === "written");
        }
        this.#leavesQueue(ended, page);
        stopped ??= this.#took(ended, page, counts);
      }
    };
    await Promise.all(Array.from({ length: lanes }, lane));
    return stopped ?? "done";
  }

  /** What a page's ending comes to for the pass: counted when it was written, made or skipped; the reason the pass stops when it ended it. */
  #took(ended: PageEnded, page: ElectedPage, counts: Counts): ArticlesEnded | undefined {
    if (page.subject === "you" && (ended === "skipped" || ended === "passed")) {
      // the person's own page had its turn and could not be written: not asked again for its links alone
      this.#host.storage.kv.delete(RELINK_KEY);
    }
    if (ended === "made" || ended === "written" || ended === "skipped") {
      counts[ended] += 1;
      this.#madeFor(ended, page);
      return undefined;
    }
    return ended === "passed" ? undefined : ended;
  }

  /** A page that had its turn (written, made, or passed over by the checks) leaves the rebuild's queue, whatever the other lanes did meanwhile. */
  #leavesQueue(ended: PageEnded, page: ElectedPage): void {
    if (ended === "made" || ended === "written" || ended === "skipped" || ended === "passed") {
      this.#queueDone(markOf(page));
    }
  }

  /** Why the pass starts no page `at` (the place in the order): it has written all it may, a turn or a run works, or the slice is short. */
  #stopBefore(at: number, endsAt: number): ArticlesEnded | undefined {
    // The pass's page count is the nights' cap; a deep import's rebuild writes every page it elected, as far as its money and the slice go.
    if (at >= ARTICLE_PAGES_A_PASS && this.#rebuilding()?.import === undefined) {
      return "more";
    }
    if (this.#host.busy()) {
      return "busy";
    }
    return this.#host.now() > endsAt - ARTICLE_ROOM_MS ? "more" : undefined;
  }

  /** What follows the dirty pages: the pictures of new public pages, handed the pass's read while nothing changed since it. */
  async #passAfter(endsAt: number, read: PassRead): Promise<ArticlesEnded> {
    let pictured: ArticlesEnded = "done";
    try {
      if (this.#host.afterArticles !== undefined) {
        const unchanged = read.stamp !== undefined && (await this.#stampNow()) === read.stamp;
        pictured = await this.#host.afterArticles(endsAt, unchanged ? { notes: read.notes, pages: read.pages } : undefined);
      }
    } catch (error) {
      // a pass of pictures that throws is reported and costs nothing else
      this.#host.failed(error);
    }
    return pictured;
  }

  /**
   * The pages your Sylo wrote that its notes no longer make a page of (a favourite beer filed as a subject, before a taste was no subject),
   * removed in the step that read the notes and pages and elected them, and told once: the page goes with its About from the web and its
   * sources, and the notes stay, so the facts are on the person's page. One with a picture the person gave it stays, one with only a picture
   * fetched for it goes. Stops when a turn or a run starts or the slice runs short. Idempotent: a page removed is not elected again until its
   * notes make one.
   */
  async #retire(candidates: readonly Retired[], endsAt: number): Promise<{ readonly removed: number; readonly cut?: "busy" | "more" }> {
    let removed = 0;
    let told = false;
    try {
      for (const page of candidates) {
        if (this.#host.busy()) {
          return { removed, cut: "busy" };
        }
        if (this.#host.now() > endsAt - ARTICLE_ROOM_MS) {
          return { removed, cut: "more" };
        }
        if ((await this.#host.picked?.(page.id)) === true) {
          continue;
        }
        told = true;
        removed += (await this.#removeRetired(page)) ? 1 : 0;
      }
      return { removed };
    } finally {
      if (told) {
        await this.#host.tell();
      }
    }
  }

  /** One retired page removed at the version elected; false for one changed or gone since, or that the gate refused to remove. */
  async #removeRetired(page: Retired): Promise<boolean> {
    try {
      return (await this.#host.pages.remove(page.id, page.version, { by: "sylo", outside: false }, this.#host.now())).outcome === "done";
    } catch (error) {
      if (!(error instanceof PageRefused)) {
        throw error;
      }
      return false;
    }
  }

  /**
   * The setting, every note and every page read in one step, the pages elected, the rows of what each was written from, and the pages to retire
   * retired; or why nothing can be. A pass a change asked for reads nothing when the stamp is the last clean pass's.
   */
  async #read(endsAt: number, cause: PassCause, counts: Counts): Promise<PassRead | ArticlesEnded> {
    try {
      return await this.#host.serialize(async () => {
        const store = this.#host.marker();
        const keeping = await this.#host.keeping();
        if (keeping.state === "unavailable") {
          return "unavailable" as const;
        }
        if (keeping.state === "set" && !keeping.keeping.remember) {
          return "off" as const;
        }
        const stamp = this.#stampOf(keeping);
        if (cause === "change" && stamp !== undefined && stamp === this.#clean && this.#queued().length === 0) {
          return "unchanged" as const;
        }
        const notes = await this.#host.notes.list({ limit: MAX_NOTES });
        const pages = await this.#host.pages.list({ limit: MAX_PAGES });
        this.#forgetPagesHad(pages.length);
        const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
        const held = await this.#held();
        const election = electPages(notes, pages, leaveOut, this.#host.names(), [], held);
        const marks = this.#marks(election.elected);
        const retired = await this.#retire(election.retired, endsAt);
        counts.retired = retired.removed;
        return {
          store,
          election,
          marks,
          stamp,
          notes,
          pages,
          leaveOut,
          details: held?.details ?? [],
          ...(retired.cut === undefined ? {} : { cut: retired.cut }),
        };
      });
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return "locked";
      }
      throw error;
    }
  }

  /** A person left with no pages (their facts wiped) starts again as one who has none: their first pages are written within minutes, not at night. */
  #forgetPagesHad(count: number): void {
    if (count === 0 && this.#rebuilding() === undefined) {
      this.#host.storage.kv.delete(HAD_PAGES_KEY);
    }
  }

  /**
   * What a pass reads under, ids, times and fingerprints alone: the store's marker, the stamps of the notes and pages, the setting's version, the
   * names (as a fingerprint) and the version of the checks. Undefined where the host keeps no stamp.
   */
  #stampOf(keeping: KeepingRead): string | undefined {
    const stores = this.#host.stamp?.();
    if (stores === undefined) {
      return undefined;
    }
    const names = basisOf(undefined, [], this.#host.names());
    return [this.#host.marker(), stores, keepingVersion(keeping), names, ARTICLE_CHECKS_VERSION].join("|");
  }

  /** The stamp as it is now, read in a step of its own; undefined where there is none or it can't be read (the keys went). */
  async #stampNow(): Promise<string | undefined> {
    if (this.#host.stamp === undefined) {
      return undefined;
    }
    try {
      return await this.#host.serialize(async () => this.#stampOf(await this.#host.keeping()));
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return undefined;
      }
      throw error;
    }
  }

  /** The rows of what each elected page was written from, by `markOf`, read at once; those of a page no longer elected go. */
  #marks(elected: readonly ElectedPage[]): Map<string, Mark> {
    const { sql } = this.#host.storage;
    const wanted = new Set(elected.map(markOf));
    const marks = new Map<string, Mark>();
    for (const row of sql.exec("SELECT page, basis, rest, links, seen, wrote, store, outcome, checks, tries FROM page_article_bases").toArray()) {
      const page = String(row.page);
      if (wanted.has(page)) {
        const beside = besideOf(row);
        marks.set(page, {
          basis: String(row.basis),
          ...(beside === undefined ? {} : { beside }),
          store: String(row.store),
          outcome: String(row.outcome),
          checks: Number(row.checks),
          tries: Number(row.tries),
        });
      } else {
        sql.exec("DELETE FROM page_article_bases WHERE page = ?", page);
      }
    }
    return marks;
  }

  /** One page: a call, the checks, one try more with the problems named, and the write through the gate. */
  async #page(model: LabelModel, page: ElectedPage, store: string, counts: Counts, read: PassRead): Promise<PageEnded> {
    if (page.writer === 2) {
      return this.#pageSecond(model, await this.#withPassages(page, read), store, counts);
    }
    let retry: ArticleRetry | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      const text = await this.#ask(model, page, retry, counts);
      if (text === "spent" || text === "thrown") {
        return text;
      }
      if (text === undefined) {
        retry = { draft: "", problems: [{ code: "empty" }] };
        continue;
      }
      const tried = await this.#check(model, text, page, store, counts);
      if (typeof tried === "string") {
        return tried;
      }
      retry = tried;
    }
    // Both tries failed the checks: passed over for now, and tried again at a later pass, a few times at most (a bad draw is no reason for no page).
    this.#settle(markOf(page), page.basis, store, "skipped", this.#tries(page, store) + 1);
    return "skipped";
  }

  /**
   * The page with the person's own words around its facts, read now that it is about to be written and for no page that is not: the passages of this page's
   * notes alone, in a step of their own. A page whose passages cannot be read (the keys went) is written without them.
   */
  async #withPassages(page: ElectedPage, read: PassRead): Promise<ElectedPage> {
    if (this.#host.passages === undefined) {
      return page;
    }
    const kept = new Map(read.notes.map((note) => [note.id, note]));
    const wanted = passageNotes(page, kept);
    if (wanted.length === 0) {
      return page;
    }
    try {
      const passages = await this.#host.serialize(() => (this.#host.passages as NonNullable<ArticlesHost["passages"]>)(wanted, read.notes));
      return withPassages(page, { details: read.details, leaveOut: read.leaveOut }, passages);
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return page;
      }
      throw error;
    }
  }

  /**
   * One page by the second writer (`MEPEDIA_WRITER=2`): the outline, the draft, the revise pass and the support call over what the checks
   * flagged, each a call of the pass (`#takeCall`) and booked as any article call is, then the checked article through the store's gate, a block
   * the gate refuses dropped and the rest written again. A page it cannot write is passed over until its notes change, as the first writer's is.
   */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one page's whole write: the starter notes, the lab token, the identity search, the writer and its stops, in the order they must run
  async #pageSecond(model: LabelModel, page: ElectedPage, store: string, counts: Counts): Promise<PageEnded> {
    let stopped: "spent" | "thrown" | undefined;
    const routes: WriterRoutes = { checker: this.#checkModel(), writer: this.#writerModel(), checkerFailed: false, writerFailed: false };
    const call: WriterCall = async (ask) => {
      // the model layer sets how hard the turn model thinks; `ask.thinking` is for a caller that can choose. The support call goes to the checker's model.
      const request = { system: ask.system, user: ask.user, maxTokens: ask.maxTokens, ...(ask.schema === undefined ? {} : { schema: ask.schema }) };
      const text = await this.#sendRouted(ask.check === true, request, model, routes, counts);
      if (text === "spent" || text === "thrown") {
        stopped = text;
        throw new WriterStopped();
      }
      return { text, costUsd: 0, answered: true };
    };
    let written: Awaited<ReturnType<typeof writePage>>;
    const search = page.identifiable === true ? this.#identitySearch() : undefined;
    // The starter notes feed neither the lead nor the box, and the start date is set by code below; but the one that says whose Sylo the person uses is read:
    // the first sentence of their page says who they are and ends with it.
    const { kv } = this.#host.storage;
    const starter = page.subject === "you" ? seededNotes(kv) : new Map<number, SeedKind>();
    const role = page.subject === "you" ? seedRoleNote(kv) : undefined;
    // the day is the one the person's account began on: the starter note carries no day claim of its own. The row is the person's own page's alone: it
    // cites their starter note, which the gate lets no other page cite (`citation_foreign`), so on any other page it would have the whole article refused.
    const started = page.subject === "you" ? ((await this.#host.startDay?.()) ?? page.notes.find((note) => note.id === seedStartedNote(kv))?.day) : undefined;
    const withoutStarters = starter.size === 0 ? page : { ...page, notes: page.notes.filter((note) => !starter.has(note.id)) };
    // nothing but the starters: the seed's article stands, the writer is not called
    const readable = page.subject === "you" && withoutStarters.notes.length > 0 ? withRoleNote(page, withoutStarters, role) : withoutStarters;
    // In lab the person's own page is written by the model with the person as the token {user}, as the facts are, and the code only reads the name back (`#write`)
    const given = this.#namedAsToken(readable);
    if (given.notes.length === 0) {
      return this.#passedOver(page, store);
    }
    const base: OwnPageTrace | undefined =
      page.subject === "you" && this.#host.pageTrace !== undefined
        ? {
            v: 1,
            kind: "run",
            work: "page-you",
            writer: 2,
            leadRules: LEAD_RULES,
            cause: this.#cause,
            named: (page.names.person ?? "").trim() !== "",
            notes: given.notes.map(({ id, text }) => ({ id, text })),
            starters: [...starter.keys()],
            ...(role === undefined ? {} : { role }),
            removed: [],
            gate: [],
            outcome: "stopped",
            version: page.page?.version ?? 0,
          }
        : undefined;
    let trace = base;
    try {
      written = await writePage(role === undefined ? given : { ...given, roleNote: role }, call, this.#host.now(), search === undefined ? {} : { search });
      trace = trace === undefined ? undefined : { ...trace, ...written.own, outcome: written.why === "own_untold" ? "own_untold" : "stopped" };
      return await this.#pageWritten(page, store, counts, written, readable, started, trace);
    } catch (error) {
      if (error instanceof WriterStopped && stopped !== undefined) {
        return stopped;
      }
      throw error;
    } finally {
      if (trace !== undefined) {
        this.#tell(trace, this.#passStarted);
      }
    }
  }

  async #pageWritten(
    page: ElectedPage,
    store: string,
    counts: Counts,
    written: Awaited<ReturnType<typeof writePage>>,
    readable: ElectedPage,
    started: string | undefined,
    trace: OwnPageTrace | undefined,
  ): Promise<PageEnded> {
    const { kv } = this.#host.storage;
    counts.groundDropped += written.supportDropped;
    counts.groundSoftened += written.supportSoftened;
    counts.groundCalls += written.supportCalls;
    if (page.identifiable === true) {
      this.#countIdentity(written.identity?.from);
    }
    if (page.subject === "you") {
      counts.ownUnits += written.repairs.ownUnits;
      counts.ownReasked += written.repairs.ownReasked;
      counts.ownLeftOut += written.repairs.ownLeftOut;
      counts.ownUntoldRefused += written.repairs.ownUntoldRefused;
      counts.youWritten += written.article === undefined ? 0 : 1;
      counts.youFailed += written.article === undefined ? 1 : 0;
    }
    if (written.article === undefined) {
      counts.failedChecks += 1;
      return this.#passedOver(page, store);
    }
    // Links are settled by code once the writer is done: the ones that go nowhere become words, the first mention of each other page becomes a link.
    const linked = linkMentions(written.article, readable.related, page.subject === "you" ? YOU_PAGE_ADDRESS : undefined);
    counts.linksAdded += linked.report.added;
    counts.linksDropped += linked.report.dropped;
    const role = seedRoleNote(kv);
    const door: OwnDoor | undefined =
      page.subject === "you" && written.own !== undefined
        ? { input: { ...readable, ...(role === undefined ? {} : { roleNote: role }) }, left: new Set(written.own.plan.left.map((each) => each.id)), counts }
        : undefined;
    return this.#writeWithoutRefused(page, store, withStartDate(linked.article, started, seedStartedNote(kv)), counts, trace, door);
  }

  /** Whether the model writes this page's person as the token: the person's own page in lab, with a name held. */
  #writesToken(page: Pick<ElectedPage, "subject" | "names">): boolean {
    return page.subject === "you" && (page.names.person ?? "").trim() !== "";
  }

  /**
   * The page as the writer reads it: its person called by the token, and the notes in the token form they are kept in, so the model copies the token and not a name a rename
   * leaves behind. The gate and the store still read the notes as words (`#write`).
   */
  #namedAsToken(page: ElectedPage): ElectedPage {
    if (page.subject === "you" && !this.#writesToken(page)) {
      return this.#namedInWords(page);
    }
    if (!this.#writesToken(page)) {
      return page;
    }
    const notes = page.notes.map((note) => ({ ...note, text: tokenizeNames(escapeLiterals(note.text), page.names) }));
    return { ...page, notes, names: { ...page.names, person: USER_TOKEN } };
  }

  /**
   * The person's page when no name is held: written with the best name the notes give, else as the main user of their Sylo, never "the person" or "the subject" (a
   * token with no name behind it reads as "the person"). The notes' own "the person" is read the same way, so that the model copies the name and not the phrase.
   */
  #namedInWords(page: ElectedPage): ElectedPage {
    const found = nameFromNotes(page.notes.map((note) => note.text));
    const sylo = (page.names.sylo ?? "").trim() === "" ? "Sylo" : (page.names.sylo ?? "");
    const name = found ?? unnamedOwner(sylo);
    const notes = page.notes.map((note) => ({ ...note, text: note.text.replace(/\bThe person['’]s\b/gu, `${name}'s`).replace(/\b[Tt]he person\b/gu, name) }));
    return { ...page, notes, names: { ...page.names, person: name, sylo } };
  }

  /**
   * The search a page's identity step may use when the model does not know its subject: Wikipedia's title search by the subject's name, and nothing else of the
   * person's; no count holds it back, and none is made while the person's keeping is off or Wikipedia asked for a pause. A lookup that is not made, is
   * refused or fails finds nothing, and the page is written without an identity. Nothing of a name or an answer is kept or logged.
   */
  #identitySearch(): IdentitySearch | undefined {
    const get = (this.#host.identityFetch ?? platformFetch)();
    if (get === undefined) {
      return undefined;
    }
    return async (name) => {
      // read as the desk's other reads are, in the order frames are handled, so a keeping turned off while the page was written stops the search
      const keeping = await this.#host.serialize(() => this.#host.keeping());
      const url = identitySearchUrl(name);
      if (url === undefined || keeping.state === "unavailable" || (keeping.state === "set" && !keeping.keeping.remember)) {
        return [];
      }
      this.#identity.lookups += 1;
      try {
        const result = await Promise.resolve(
          get(url, {
            signal: AbortSignal.timeout(IDENTITY_LOOKUP_MS),
            accept: "application/json",
            maxBytes: IDENTITY_LOOKUP_BYTES,
            vet: (address) => isAllowedAddress(address),
          }),
        );
        if (result.status !== 200 || result.truncated || !(result.contentType ?? "").toLowerCase().startsWith("application/json")) {
          this.#identity.failed += 1;
          return [];
        }
        // biome-ignore lint/style/useNamingConvention: the decoder's own option names
        return candidatesFrom(JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(result.body)));
      } catch {
        this.#identity.failed += 1;
        return [];
      }
    };
  }

  /** Counts one identifiable page by where its identity came from: the model's knowledge, the web, or nowhere. */
  #countIdentity(from: "model" | "web" | undefined): void {
    if (from === "model") {
      this.#identity.known += 1;
    } else if (from === "web") {
      this.#identity.web += 1;
    } else {
      this.#identity.none += 1;
    }
  }

  /**
   * One call of the second writer: the support call to the checker's model, the others to the writer's own, each on the turn's model where none
   * is set. When one of those fails outright (a model id that is wrong, one with no zero-retention route), the turn's model answers that call and
   * every later one of its kind on this page, and the calls already made are kept.
   */
  async #sendRouted(
    check: boolean,
    request: Parameters<LabelModel>[0],
    model: LabelModel,
    routes: WriterRoutes,
    counts: Counts,
  ): Promise<string | undefined | "spent" | "thrown"> {
    const own = check ? routes.checker : routes.writer;
    if (own === undefined || (check ? routes.checkerFailed : routes.writerFailed)) {
      return this.#send(model, request, counts);
    }
    const text = await this.#send(own, request, counts);
    if (text !== "thrown") {
      return text;
    }
    if (check) {
      routes.checkerFailed = true;
    } else {
      routes.writerFailed = true;
    }
    return this.#send(model, request, counts);
  }

  /** The page passed over until its notes change, as a page the first writer cannot write is, tried again a few times at most. */
  #passedOver(page: ElectedPage, store: string): PageEnded {
    this.#settle(markOf(page), page.basis, store, "skipped", this.#tries(page, store) + 1);
    return "skipped";
  }

  /** The second writer's article written through the gate, a block the gate refuses dropped and the rest written again, at most `GATE_REPAIRS` times. */
  async #writeWithoutRefused(page: ElectedPage, store: string, checked: string, counts: Counts, trace?: OwnPageTrace, door?: OwnDoor): Promise<PageEnded> {
    // the family the facts state, as code from them (`withFamily`): after the checks, which a model's rows answer to and these need not. A line of it
    // the gate refuses ends it for this page: the writer's article is written without it.
    const own = new Set(checked.split("\n"));
    let family = true;
    let article = checked;
    for (let repairs = 0; ; repairs++) {
      const writing = family ? withFamily(article, page) : article;
      const done = await this.#write(page, store, writing, trace, door);
      if (typeof done !== "object") {
        return done;
      }
      trace?.gate.push({ line: done.line ?? -1, why: String(done.code) });
      if (done.line === undefined || repairs >= GATE_REPAIRS) {
        counts.failedChecks += 1;
        counts.rejected.gate += 1;
        if (trace !== undefined) {
          trace.outcome = "gate";
        }
        return this.#passedOver(page, store);
      }
      counts.dropped.gate += 1;
      family &&= own.has(lineOf(writing, done.line));
      trace?.removed.push({ by: "gate", text: cutAnswer(lineOf(writing, done.line)) });
      // on the person's own page only the sentence the gate refused goes, not its block: the door then decides whether a fact went with it
      article =
        door !== undefined && done.code === "foreign_subject"
          ? withoutSentence(writing, done.line, (block) => foreignSentenceOnYouPage(block, { address: YOU_PAGE_ADDRESS, title: "" }, [page.names.person ?? ""]))
          : withoutBlock(writing, done.line);
    }
  }

  /**
   * One call for a page: the answer's text, undefined for an answer the model cut off, or why the pass ends: the account's day used up (or a deep
   * import's money), or a call that threw or answered nothing (an outage, a timeout), which says nothing of the page.
   */
  async #ask(model: LabelModel, page: ElectedPage, retry: ArticleRetry | undefined, counts: Counts): Promise<string | undefined | "spent" | "thrown"> {
    return this.#send(model, { ...articleRequest(page, retry), maxTokens: articleMaxTokens(page) }, counts);
  }

  /**
   * One request to the model, on the account's guard as every model call is (and a deep import's ledger while its rebuild runs): the text, undefined for an
   * answer cut off, or why the pass ends; `spent` when the guard refused the call because the account's day of paid work is used up.
   */
  async #send(model: LabelModel, request: Parameters<LabelModel>[0], counts: Counts): Promise<string | undefined | "spent" | "thrown"> {
    if (!this.#takeCall()) {
      return "spent";
    }
    counts.calls += 1;
    try {
      const answer = await model(request);
      const cost = Number.isFinite(answer.costUsd) && answer.costUsd > 0 ? answer.costUsd : 0;
      counts.costUsd += cost;
      // A provider that reports no cost still spends: an import's ledger counts a call at what a long article costs.
      this.#spent(cost > 0 ? cost : ARTICLE_ASSUMED_COST_USD);
      if (answer.text === undefined) {
        counts.failedCalls += 1;
        if (answer.failure?.code === "day_limit") {
          return "spent";
        }
        return answer.answered === true ? undefined : "thrown";
      }
      return answer.text;
    } catch (error) {
      counts.failedCalls += 1;
      this.#host.failed(error);
      return "thrown";
    }
  }

  /** One answer checked, what was dropped counted, and what is left written; or the draft and its problems, for one try more. */
  async #check(model: LabelModel, text: string, page: ElectedPage, store: string, counts: Counts): Promise<PageEnded | ArticleRetry> {
    const checked = checkArticle(text, page, this.#host.now());
    if (checked.ok && checked.led === true) {
      counts.leadsMade += 1;
    }
    for (const reason of articleDrops) {
      counts.dropped[reason] += checked.dropped[reason];
    }
    if (!checked.ok) {
      counts.failedChecks += 1;
      counts.rejected[checked.rejected] += 1;
      return { draft: answerArticle(text), problems: checked.problems };
    }
    const grounded = await this.#ground(model, page, store, checked.article, counts);
    if (typeof grounded !== "object") {
      return grounded;
    }
    const written = await this.#writeRepaired(page, store, grounded.article, counts);
    if (typeof written === "object") {
      counts.failedChecks += 1;
      counts.rejected.gate += 1;
      return { draft: written.article, problems: [written.problem] };
    }
    return written;
  }

  /**
   * The grounding pass: one call of the model judges every row and sentence of the checked article against the notes it cites, and what it
   * flags is dropped (a sentence it can narrow is rewritten), the article then checked again as any answer is. Answers the article to write,
   * or why this page is not written now: the account's day (or an import's money) is spent (the pass ends), the call or its answer failed (the page is
   * tried at the next pass, never written ungrounded), or nothing supported is left (the page is passed over until its notes change).
   */
  async #ground(model: LabelModel, page: ElectedPage, store: string, article: string, counts: Counts): Promise<{ readonly article: string } | PageEnded> {
    const request = groundingRequest(article, page, nameOf(page));
    if (request === null) {
      return { article };
    }
    if (!this.#takeGround()) {
      return "spent";
    }
    counts.groundCalls += 1;
    let judged: ReturnType<typeof readGrounding>;
    try {
      const answer = await model({ ...request, maxTokens: GROUNDING_MAX_TOKENS });
      const cost = Number.isFinite(answer.costUsd) && answer.costUsd > 0 ? answer.costUsd : 0;
      counts.groundCostUsd += cost;
      this.#spent(cost > 0 ? cost : GROUNDING_ASSUMED_COST_USD);
      if (answer.failure?.code === "day_limit") {
        counts.groundFailed += 1;
        return "spent";
      }
      judged = answer.text === undefined ? undefined : readGrounding(answer.text, article);
    } catch (error) {
      counts.groundFailed += 1;
      this.#host.failed(error);
      return "passed";
    }
    if (judged === undefined) {
      counts.groundFailed += 1;
      return "passed";
    }
    counts.grounded += 1;
    // Only a page that is not the person's own, nor their Sylo's, can be about nothing in their life.
    if (!judged.relevant && !isOwnSubject(page.subject)) {
      counts.groundIrrelevant += 1;
      this.#settle(markOf(page), page.basis, store, "skipped");
      return "skipped";
    }
    if (judged.flagged.length === 0) {
      return { article };
    }
    const grounded = applyGrounding(article, judged.flagged);
    counts.groundDropped += grounded.dropped;
    counts.groundSoftened += grounded.softened;
    for (const why of groundingWhys) {
      counts.groundWhy[why] += grounded.why[why];
    }
    const again = checkArticle(grounded.article, page, this.#host.now());
    if (!again.ok) {
      this.#settle(markOf(page), page.basis, store, "skipped");
      return "skipped";
    }
    return { article: again.article };
  }

  /**
   * The article written, and when the gate refuses a block by its line, written again without it (checked again first), at most
   * `GATE_REPAIRS` times: what is dropped is never written, and a call is spent only on what dropping can't settle. Answers what the page
   * came to, or the article last tried and the problem the gate named, for one try more.
   */
  async #writeRepaired(
    page: ElectedPage,
    store: string,
    checked: string,
    counts: Counts,
  ): Promise<PageEnded | { readonly article: string; readonly problem: ArticleProblem }> {
    // the family the facts state, as code from them (`withFamily`), written in again after each check (which drops the link rows a model writes); a
    // line of it the gate refuses ends it for this page
    const own = new Set(checked.split("\n"));
    let family = true;
    let article = checked;
    for (let repairs = 0; ; repairs++) {
      const writing = family ? withFamily(article, page) : article;
      const written = await this.#write(page, store, writing);
      if (typeof written !== "object") {
        return written;
      }
      if (written.line !== undefined) {
        family &&= own.has(lineOf(writing, written.line));
      }
      const again =
        written.line === undefined || repairs >= GATE_REPAIRS ? undefined : checkArticle(withoutBlock(writing, written.line), page, this.#host.now());
      if (again === undefined || !again.ok || again.article === article) {
        return { article: writing, problem: written };
      }
      counts.dropped.gate += 1;
      article = again.article;
    }
  }

  /**
   * The article written through the store's gate as your Sylo's, out of the person's turn, from the version elected, in the order frames
   * are handled, and told. Answers what the page came to, or the problem the gate named that one try more may fix.
   */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the one door to the store: the move check, the names, the own page's rule, the write and what each ending settles
  async #write(page: ElectedPage, store: string, article: string, trace?: OwnPageTrace, door?: OwnDoor): Promise<PageEnded | ArticleProblem> {
    let write: PageWrite | "moved" | "untold";
    try {
      // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the store's turn in order: the moved check, the names read back, the own page's rule, the write
      write = await this.#host.serialize(async () => {
        // The notes' ids were read under another store's marker: a history read back since may have put other notes under them.
        if (this.#host.marker() !== store) {
          return "moved" as const;
        }
        try {
          const target = page.page === undefined ? { subject: page.subject } : { id: page.page.id };
          // On the person's own page the gate reads the person by name too: the article opens with it, as an encyclopedia does, and a sentence
          // that names them ("Jack's favourite beer is Guinness") says something of the person, not of somebody else.
          const person = page.subject === "you" ? page.names.person : undefined;
          // The notes as the call read them: the gate refuses the write when one was corrected, forgotten or marked sensitive since.
          const writtenFrom = page.notes.map(({ id, changed }) => (changed === undefined ? { id } : { id, changed }));
          // What the model wrote with the token is read with the names held now, and the template is handed so that the page keeps the token (the store keeps it only when it reads back as the words).
          const tokens = this.#writesToken(page) && hasNameToken(article);
          const words = tokens ? expandNames(article, page.names) : article;
          const writer = {
            by: "sylo" as const,
            outside: false,
            writtenFrom,
            ...(person === undefined ? {} : { names: [person] }),
            ...(tokens ? { template: article } : {}),
          };
          // The one rule of the person's own page, read on the exact words the store is handed: every fact it was given is told on them, or code left it out for a reason.
          if (door !== undefined && this.#lacks(door, words)) {
            return "untold" as const;
          }
          return await this.#host.pages.write(target, words, page.page?.version ?? 0, writer, this.#host.now());
        } finally {
          await this.#host.tell();
        }
      });
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return "locked";
      }
      if (!(error instanceof PageRefused)) {
        throw error;
      }
      return this.#refused(error, page, store);
    }
    if (write === "moved") {
      return "moved";
    }
    if (write === "untold") {
      if (door !== undefined) {
        door.counts.ownUntoldRefused += 1;
        door.counts.failedChecks += 1;
      }
      if (trace !== undefined) {
        trace.outcome = "own_untold";
        trace.untold = door?.missing ?? [];
      }
      return this.#passedOver(page, store);
    }
    if (write.outcome !== "done") {
      // Changed or gone since it was read: the person's edit, a removal. The next pass reads it as it is.
      this.#unkeptFor(write.outcome);
      return "passed";
    }
    if (trace !== undefined) {
      trace.outcome = "written";
      trace.version = write.page.version;
    }
    if (page.subject === "you") {
      this.#host.storage.kv.put(
        YOU_ACCOUNTED_KEY,
        page.notes.map((note) => note.id),
      );
    }
    this.#settle(write.page.id, basisWritten(page, write.page.id), store, "written", ARTICLE_TRIES, {
      rest: restWritten(page, write.page.id),
      links: linksOf(page),
      seen: seenIn(page),
      wrote: this.#host.now(),
    });
    // a relative's page made earlier in this pass is a link this write, read before it was made, did not have: the next pass writes it again
    if (page.subject === "you" && !(page.family ?? []).some((tie) => tie.address === undefined && this.#familyMade.has(subjectKey(tie.name)))) {
      this.#host.storage.kv.delete(RELINK_KEY);
    }
    const seeded = this.#seeded();
    if (seeded.includes(write.page.id)) {
      this.#host.storage.kv.put(
        SEEDED_KEY,
        seeded.filter((id) => id !== write.page.id),
      );
    }
    if (page.page === undefined) {
      this.#host.storage.sql.exec("DELETE FROM page_article_bases WHERE page = ?", markOf(page));
      return "made";
    }
    // Written again, from notes that changed since: kept current. A page made is the pages desk's to tell the sticker desk of.
    this.#host.saw?.({ fact: "article_updated" });
    return "written";
  }

  /** Whether the words the store would be handed leave a fact of the own page untold (kept in the door for the record). */
  #lacks(door: OwnDoor, words: string): boolean {
    door.missing = ownComplete(words, door.input, door.left);
    return door.missing.length > 0;
  }

  /** What a refusal of the gate comes to: a problem one try more may fix, the pass's end, or the page passed over. */
  #refused(error: PageRefused, page: ElectedPage, store: string): PageEnded | ArticleProblem {
    const retried = RETRIED[error.code];
    if (retried !== undefined) {
      return { code: retried, ...(error.line === undefined ? {} : { line: error.line }) };
    }
    const ends = ENDS_PASS[error.code];
    if (ends !== undefined) {
      return ends;
    }
    if (UNSETTLED.includes(error.code)) {
      this.#unkeptFor(error.code);
      return "passed";
    }
    this.#settle(markOf(page), page.basis, store, "skipped");
    return "skipped";
  }

  /** A page drafted and not kept, left for the next pass with no mark of it: counted by why, so a page no pass ever keeps shows in the pass's line. */
  #unkeptFor(why: string): void {
    this.#unkept.set(why, (this.#unkept.get(why) ?? 0) + 1);
  }

  /** How many passes found a page's article unwritable under these checks, from what it would be written from now. */
  #tries(page: ElectedPage, store: string): number {
    const [row] = this.#host.storage.sql
      .exec(
        "SELECT tries FROM page_article_bases WHERE page = ? AND basis = ? AND store = ? AND outcome = 'skipped' AND checks = ?",
        markOf(page),
        page.basis,
        store,
        ARTICLE_CHECKS_VERSION,
      )
      .toArray();
    return typeof row?.tries === "number" ? row.tries : 0;
  }

  /** Keeps what a page's article was written from (or failed to be), in the page's one row. */
  #settle(
    page: string,
    basis: string,
    store: string,
    outcome: "written" | "skipped",
    tries: number = ARTICLE_TRIES,
    beside?: { readonly rest: string; readonly links: string; readonly seen: number; readonly wrote: number },
  ): void {
    this.#host.storage.sql.exec(
      "INSERT INTO page_article_bases (page, basis, rest, links, seen, wrote, store, outcome, checks, tries) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (page) DO UPDATE SET basis = excluded.basis, rest = excluded.rest, links = excluded.links, seen = excluded.seen, wrote = excluded.wrote, store = excluded.store, outcome = excluded.outcome, checks = excluded.checks, tries = excluded.tries",
      page,
      basis,
      beside?.rest ?? null,
      beside?.links ?? null,
      beside?.seen ?? null,
      beside?.wrote ?? null,
      store,
      outcome,
      ARTICLE_CHECKS_VERSION,
      Math.min(tries, ARTICLE_TRIES),
    );
  }

  /** What a deep import's page pass has booked, as kept: it starts with the pass's first call. */
  #day(now: number): Day {
    const held: unknown = this.#host.storage.kv.get(IMPORT_DAY_KEY);
    if (typeof held === "object" && held !== null) {
      const { since, calls, costUsd } = held as Partial<Day>;
      if (typeof since === "number" && typeof calls === "number" && typeof costUsd === "number" && since <= now && now - since < DAY_MS) {
        return { since, calls, costUsd };
      }
    }
    return { since: now, calls: 0, costUsd: 0 };
  }

  /**
   * Takes one call for a page. A pass has no count of its own: every call goes through the account's guard, whose day bounds it. Only while a deep
   * import's rebuild runs is it held to the import's dollars and calls (and its guard), with room left for the grounding call that follows an article's.
   */
  #takeCall(): boolean {
    return this.#takeImport(1);
  }

  /** Takes one call for the grounding pass, as `#takeCall`. */
  #takeGround(): boolean {
    return this.#takeImport(0);
  }

  /** Takes one of a deep import's calls, kept at once, while `room` more stay free; true where no import's rebuild runs. */
  #takeImport(room: number): boolean {
    const allowance = this.#rebuilding()?.import;
    if (allowance === undefined) {
      return true;
    }
    const day = this.#day(this.#host.now());
    if (day.calls + room >= allowance.calls || day.costUsd >= allowance.usd || !this.#guardAllows()) {
      return false;
    }
    this.#host.storage.kv.put(IMPORT_DAY_KEY, { ...day, calls: day.calls + 1 } satisfies Day);
    return true;
  }

  /** Adds what a call cost to a deep import's ledger while its rebuild runs; the account's guard books every call itself. */
  #spent(costUsd: number): void {
    if (this.#rebuilding()?.import === undefined) {
      return;
    }
    const day = this.#day(this.#host.now());
    this.#host.storage.kv.put(IMPORT_DAY_KEY, { ...day, costUsd: day.costUsd + costUsd } satisfies Day);
  }

  /** The limits of the deep import whose rebuild runs, if they are here. */
  #limits(): RebuildLimits | undefined {
    const id = this.#rebuilding()?.import?.id;
    return id !== undefined && this.#armed?.id === id ? this.#armed : undefined;
  }

  /**
   * The models a pass calls: the host's, or while a deep import's rebuild runs the import's alone (undefined when they are not here: never the host's, whose guard is the
   * person's ordinary one).
   */
  #model(): LabelModel | undefined {
    return this.#rebuilding()?.import === undefined ? this.#host.model() : this.#limits()?.model;
  }

  #checkModel(): LabelModel | undefined {
    return this.#rebuilding()?.import === undefined ? this.#host.checkModel?.() : this.#limits()?.checkModel;
  }

  #writerModel(): LabelModel | undefined {
    return this.#rebuilding()?.import === undefined ? this.#host.writerModel?.() : this.#limits()?.writerModel;
  }

  /** Whether the import's guard has room for a call: always where no deep import's rebuild runs. */
  #guardAllows(): boolean {
    return this.#rebuilding()?.import === undefined || this.#limits()?.guard.allows() === true;
  }

  /** The rebuild that is still going (the person's, or a deep import's); one older than `REBUILD_LIFE_MS` is over. */
  #rebuilding(): Rebuild | undefined {
    const held: unknown = this.#host.storage.kv.get(REBUILD_KEY);
    if (typeof held === "object" && held !== null) {
      const { startedAt, pages, expected, throws } = held as Partial<Rebuild>;
      if (typeof startedAt === "number" && typeof pages === "number" && this.#host.now() - startedAt < REBUILD_LIFE_MS) {
        const imported = importOf((held as { import?: unknown }).import);
        return {
          startedAt,
          ...(imported === undefined ? {} : { import: imported }),
          pages,
          expected: typeof expected === "number" ? expected : REBUILD_ELECT_MAX_PAGES,
          throws: typeof throws === "number" ? throws : 0,
        };
      }
    }
    return undefined;
  }

  /**
   * A lane takes a page for the rebuild before its first call: false when the rebuild's pages are all taken or, for a deep import's, its money, with what the
   * pages in flight are held to cost, would pass the import's dollars. A page in flight is held at the dearer of `REBUILD_PAGE_RESERVE_USD` and twice what the
   * pages taken so far have cost on average (the money spent so far includes the pages still in flight, so this is the fair share per page taken). True, and
   * nothing counted, where no rebuild runs.
   */
  #rebuildTake(): boolean {
    const rebuild = this.#rebuilding();
    if (rebuild === undefined) {
      return true;
    }
    if (rebuild.pages >= REBUILD_ELECT_MAX_PAGES) {
      return false;
    }
    if (rebuild.import !== undefined) {
      const spent = this.#day(this.#host.now()).costUsd;
      const held = Math.max(REBUILD_PAGE_RESERVE_USD, rebuild.pages > 0 ? (2 * spent) / rebuild.pages : 0);
      if (spent + (this.#inflight + 1) * held > rebuild.import.usd) {
        return false;
      }
    }
    this.#inflight += 1;
    this.#host.storage.kv.put(REBUILD_KEY, { ...rebuild, pages: rebuild.pages + 1 } satisfies Rebuild);
    return true;
  }

  /** A page taken is finished: it stays counted where it was written, and goes back where it came to nothing (a page the checks threw away). */
  #rebuildFinished(written: boolean): void {
    const rebuild = this.#rebuilding();
    if (rebuild === undefined || this.#inflight === 0) {
      return;
    }
    this.#inflight -= 1;
    if (!written) {
      this.#host.storage.kv.put(REBUILD_KEY, { ...rebuild, pages: Math.max(0, rebuild.pages - 1) } satisfies Rebuild);
    }
  }

  /**
   * A pass of a rebuild ended: the rebuild is over when its pages are written, the account's day (or an import's money) is spent or the person's setting
   * ended the pass, and goes on (`again`) when a pass threw, up to `REBUILD_THROWS` times. Pages it did not reach stay in the queue and the nights write
   * them. Undefined where none runs or it goes on as any pass does.
   */
  #rebuildEnded(ended: ArticlesEnded, passStarted: number): "again" | undefined {
    const rebuild = this.#rebuilding();
    if (rebuild === undefined) {
      this.#host.storage.kv.delete(REBUILD_KEY);
      return undefined;
    }
    // A pass that began before the rebuild did read the marks as they were: it says nothing of the rebuild, which goes on.
    if (passStarted < rebuild.startedAt) {
      // `alarm` holds passes back while an ask is starting, so this is not expected: say so, since it goes on without counting a throw.
      this.#log("pages.rebuild", { outcome: "stale_pass", written: rebuild.pages, counted: false });
      return "again";
    }
    if (ended === "more" || ended === "busy" || ended === "locked") {
      return undefined;
    }
    if (ended === "thrown" && rebuild.throws + 1 < REBUILD_THROWS) {
      this.#host.storage.kv.put(REBUILD_KEY, { ...rebuild, throws: rebuild.throws + 1 } satisfies Rebuild);
      return "again";
    }
    this.#host.storage.kv.delete(REBUILD_KEY);
    if (rebuild.import !== undefined) {
      // The pages a deep import's money did not reach stay in the queue for the nights.
      const queue = this.#queue();
      if (queue?.import === rebuild.import.id) {
        this.#host.storage.kv.put(REBUILD_QUEUE_KEY, { ...queue, written: rebuild.pages } satisfies RebuildQueue);
      }
      this.#log("pages.rebuild", { outcome: ended, written: rebuild.pages, counted: false, import: true });
      return undefined;
    }
    // One that wrote next to nothing did not happen: there is no rebuild left to carry over, and the person may ask for it again at once.
    const happened = rebuild.pages >= Math.min(rebuild.expected, REBUILD_MIN_PAGES);
    if (!happened) {
      this.#host.storage.kv.delete(REBUILD_QUEUE_KEY);
    }
    this.#log("pages.rebuild", { outcome: ended, written: rebuild.pages, counted: happened });
    return undefined;
  }

  /** The marks the rebuild's queue still holds, first to write first; a queue older than `REBUILD_QUEUE_LIFE_MS` is given up. */
  #queued(): readonly string[] {
    const queue = this.#queue();
    if (queue === undefined || queue.left.length === 0) {
      return [];
    }
    if (this.#host.now() - queue.startedAt >= REBUILD_QUEUE_LIFE_MS) {
      this.#host.storage.kv.put(REBUILD_QUEUE_KEY, { ...queue, left: [], finishedAt: this.#host.now() } satisfies RebuildQueue);
      return [];
    }
    return queue.left;
  }

  #queue(): RebuildQueue | undefined {
    const held: unknown = this.#host.storage.kv.get(REBUILD_QUEUE_KEY);
    if (typeof held !== "object" || held === null) {
      return undefined;
    }
    const { startedAt, total, left, finishedAt, written } = held as Partial<RebuildQueue>;
    const imported: unknown = (held as { import?: unknown }).import;
    if (typeof startedAt !== "number" || typeof total !== "number" || !Array.isArray(left)) {
      return undefined;
    }
    return {
      startedAt,
      ...(typeof imported === "string" ? { import: imported } : {}),
      total,
      left: left.filter((mark): mark is string => typeof mark === "string"),
      ...(typeof finishedAt === "number" ? { finishedAt } : {}),
      ...(typeof written === "number" ? { written } : {}),
    };
  }

  /** Marks of pages that are no longer elected (their notes went) leave the queue, so it can end; returns what is left. */
  #pruneQueue(elected: readonly ElectedPage[]): readonly string[] {
    const queue = this.#queue();
    const queued = this.#queued();
    if (queue === undefined || queued.length === 0) {
      return queued;
    }
    const present = new Set(elected.map(markOf));
    const left = queued.filter((mark) => present.has(mark));
    if (left.length !== queued.length) {
      this.#host.storage.kv.put(REBUILD_QUEUE_KEY, { ...queue, left, ...(left.length === 0 ? { finishedAt: this.#host.now() } : {}) } satisfies RebuildQueue);
    }
    return left;
  }

  #progressOf(): { readonly progress?: RebuildProgress } {
    const progress = this.progress();
    return progress === undefined ? {} : { progress };
  }

  /** Whether the rebuild under way is the import `id`'s own: its pages are being written on its allowance. */
  importRebuilding(id: string): boolean {
    return this.#rebuilding()?.import?.id === id;
  }

  /** How many pages the import `id`'s rebuild wrote, once it ended; undefined while it runs, or where the last rebuild was another's. */
  importWritten(id: string): number | undefined {
    const queue = this.#queue();
    return queue?.import === id && this.#rebuilding() === undefined ? queue.written : undefined;
  }

  /** How the rebuild stands, for a device that only asks (rule 970): going while pages are written or queued, else idle; with the counts of the last one. */
  rebuildStatus(): Extract<RebuildAnswer, { started: false }> {
    const progress = this.progress();
    const going = this.#rebuilding() !== undefined || this.#queued().length > 0;
    return { started: false, why: going ? "running" : "idle", ...(progress === undefined ? {} : { progress }) };
  }

  /** The pages in the queue come before the rest, in the queue's order. */
  #queuedFirst(pages: readonly ElectedPage[], queued: readonly string[]): ElectedPage[] {
    if (queued.length === 0) {
      return [...pages];
    }
    const rank = new Map(queued.map((mark, at) => [mark, at] as const));
    const rankOf = (page: ElectedPage): number => rank.get(markOf(page)) ?? Number.POSITIVE_INFINITY;
    return pages
      .map((page, at) => ({ page, at }))
      .sort((a, b) => rankOf(a.page) - rankOf(b.page) || a.at - b.at)
      .map(({ page }) => page);
  }

  /** A page of the queue has had its turn (written, made, or passed over by the checks): it leaves, and the queue ends when it is empty. */
  #queueDone(mark: string): void {
    const queue = this.#queue();
    if (queue === undefined || !queue.left.includes(mark)) {
      return;
    }
    const left = queue.left.filter((each) => each !== mark);
    this.#host.storage.kv.put(REBUILD_QUEUE_KEY, { ...queue, left, ...(left.length === 0 ? { finishedAt: this.#host.now() } : {}) } satisfies RebuildQueue);
  }

  /** Pages the last rebuild has written of those it elected, and whether it is over; undefined before any. */
  progress(): RebuildProgress | undefined {
    const queue = this.#queue();
    if (queue === undefined) {
      return undefined;
    }
    const left = this.#queued().length;
    return { done: Math.max(0, queue.total - left), total: queue.total, finished: left === 0 && this.#rebuilding() === undefined };
  }

  #due(): Due | undefined {
    const held: unknown = this.#host.storage.kv.get(DUE_KEY);
    if (typeof held === "object" && held !== null) {
      const { at, first } = held as Partial<Due>;
      if (typeof at === "number" && typeof first === "number") {
        return { at, first };
      }
    }
    return undefined;
  }

  #setDue(due: Due): void {
    this.#host.storage.kv.put(DUE_KEY, due);
  }

  /**
   * The host's daily upkeep, when it is due: the first time any pass runs, then a day after it last ran, whatever passes came between (a person
   * who talks every day moves the articles' upkeep on with every pass and would never reach it). A failure is reported and does not stop the
   * pass; without keys it is tried again with the next.
   */
  async #runHostUpkeep(): Promise<void> {
    if (this.#host.upkeep === undefined || (this.#hostUpkeep() ?? 0) > this.#host.now()) {
      return;
    }
    try {
      await this.#host.upkeep();
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return;
      }
      this.#host.failed(error);
    }
    this.#host.storage.kv.put(HOST_UPKEEP_KEY, this.#host.now() + ARTICLE_UPKEEP_MS);
  }

  #hostUpkeep(): number | undefined {
    if (this.#host.upkeep === undefined) {
      return undefined;
    }
    const held: unknown = this.#host.storage.kv.get(HOST_UPKEEP_KEY);
    return typeof held === "number" && Number.isFinite(held) ? held : undefined;
  }

  #upkeep(): number | undefined {
    const held: unknown = this.#host.storage.kv.get(UPKEEP_KEY);
    return typeof held === "number" && Number.isFinite(held) ? held : undefined;
  }
}

/** Columns added since the tables were first made: on `page_articles`, the version of the checks a page was passed over under; on `page_article_bases`, what a written page was written beside its notes. */
function addColumns(sql: SqlStorage): void {
  const bases = new Set(
    sql
      .exec("PRAGMA table_info(page_article_bases)")
      .toArray()
      .map((column) => String(column.name)),
  );
  for (const [column, type] of [
    ["rest", "TEXT"],
    ["links", "TEXT"],
    ["seen", "INTEGER"],
    ["wrote", "INTEGER"],
  ] as const) {
    if (!bases.has(column)) {
      sql.exec(`ALTER TABLE page_article_bases ADD COLUMN ${column} ${type}`);
    }
  }
  const columns = new Set(
    sql
      .exec("PRAGMA table_info(page_articles)")
      .toArray()
      .map((column) => String(column.name)),
  );
  if (!columns.has("checks")) {
    sql.exec("ALTER TABLE page_articles ADD COLUMN checks INTEGER NOT NULL DEFAULT 0");
  }
  if (!columns.has("tries")) {
    // a page passed over before the count was kept has had its tries
    sql.exec(`ALTER TABLE page_articles ADD COLUMN tries INTEGER NOT NULL DEFAULT ${ARTICLE_TRIES}`);
  }
}

/** The text of line `line` (from 1) of an article, empty past its end. */
function lineOf(article: string, line: number): string {
  return article.split("\n")[line - 1] ?? "";
}

/**
 * The pages an import touched, of those elected (most facts first): each a fact of which cites the source, and the person's own page first and always,
 * since an import is mostly about them and their page is the one they open.
 */
export function touchedBy(elected: readonly ElectedPage[], notes: readonly Pick<Note, "id" | "sources">[], source: string): ElectedPage[] {
  const cites = new Set(notes.filter((note) => note.sources?.some((ref) => ref.source === source) === true).map((note) => note.id));
  const own = elected.filter((page) => page.subject === "you");
  const rest = elected.filter((page) => page.subject !== "you" && page.group.some((id) => cites.has(id)));
  return [...own, ...rest];
}

/** The one row a starter note feeds, set by code: "With your Sylo since", from the day the started note says and cited to it. The writer's own box never cites a starter note. */
export function withStartDate(article: string, day: string | undefined, note: number | undefined): string {
  if (day === undefined || note === undefined || !/^\d{4}-\d{2}-\d{2}$/u.test(day) || article.includes("[fact member_since]")) {
    return article;
  }
  const row = `[fact member_since]: <${day} [^n${note}]>`;
  return /^\[(?:fact|link|web)/u.test(article) ? `${row}\n${article}` : `${row}\n\n${article}`;
}
