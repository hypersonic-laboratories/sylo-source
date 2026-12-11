// The person's feed: an edition of posts your Sylo writes while their app is connected, under the session's keys, in two parts. A planner reads
// the person's memory (the brief, their interests, what they lean towards, their latest headlines) and plans four to six topics with the
// searches for each; a reader then researches one topic at a time on the web and never sees the memory. Code checks everything between: the
// queries before they leave, the sources (numbers of pages read, resolved to the addresses the search returned) and the plain words of a post, the repeats against what the person already had. The rules of
// each are in `@sylo/loop/feed-*`; the model is never trusted, and a post nobody read a source for is not kept.
//
// When: the app asks (`request`): on opening it, when the last edition began more than an hour ago; on a pull, 20 seconds after the last
// began; on a real change of the brief, at once. Day by day: the first edition in the person's local day is the full one, the later ones
// are short updates, five in all, and the day's spend (the models' and the searches') stays under the cap. A run is queued in storage and
// driven by the object's alarm, in the slice after the turns and the runs, and before the background passes when the person asked for it by
// hand (a pull, a saved brief); the planner's first topic is started while it writes the others, and a reader's searches go out together.
// An edition cut off by a restart is tried once more and then given up, since the person asks again by opening the app. Nothing here keeps or logs a word of a post, a query or a note: the log holds counts,
// codes, durations and spend.
import type { WebSearch } from "@sylo/cli/context";
import type { GuardedFetch } from "@sylo/cli/guarded-fetch";
import {
  FeedBudget,
  type FeedPolicy,
  LEAN_POLICY,
  PICK_LIMITS,
  PICK_MISSES_A_DAY,
  PLANNER_RESERVE_USD,
  PULL_ROOM_MIN_USD,
  pickDue,
  pickMoneyHeld,
  type RunDue,
  type RunKind,
  type RunLimits,
  type RunRefusal,
  type RunTrigger,
  runDue,
  SEARCH_RESERVE_USD,
  STANDARD_POLICY,
} from "@sylo/loop/feed-budget";
import { buildCard } from "@sylo/loop/feed-card";
import { type CheckedPost, checkPost, kebab, pictureAlt, plainWords, type QueryContext, queryCheck, resolveSources, urlKey } from "@sylo/loop/feed-checks";
import {
  CHOOSE_INSTRUCTION,
  CHOOSE_INSTRUCTION_WITH_PLACE,
  CHOOSE_MAX,
  CHOOSE_MIN_STORIES,
  CHOOSE_RETRY_TOKENS,
  CHOOSE_SPARE,
  CHOOSE_STORIES,
  CHOOSE_TOKENS,
  CHOOSE_WINDOW_MS,
  type Chosen,
  chooseMessage,
  iconOf,
  labelOf,
  type Offered,
  offer,
  type PoolCandidate,
  readChoice,
  whyOf,
} from "@sylo/loop/feed-choose";
import { dropDuplicates, pruneSeen, recordSeen } from "@sylo/loop/feed-dedup";
import type { ImageEngine } from "@sylo/loop/feed-image-check";
import { checkImageUrl, type PostPage, SiteImageTracker } from "@sylo/loop/feed-media";
import {
  coveredTopics,
  type FeedSkipReason,
  gatherCounted,
  isTired,
  knowsPerson,
  onlyLow,
  PLAN_ITEMS_MAX,
  PLANNER_INSTRUCTION,
  type PlanCounts,
  type PlanFact,
  type PlanInterest,
  type PlanItem,
  type PlanWeight,
  pagesUsed,
  parsePlan,
  plannedSoFar,
  planPages,
  postDraft,
  READER_INSTRUCTION,
  READER_TOOLS,
  type ReaderDraft,
  readerMessage,
  subjectImportance,
  weightOf,
} from "@sylo/loop/feed-plan";
import type { FeedMove, FeedStore } from "@sylo/loop/feed-store";
import { FeedRefused, newFeedState } from "@sylo/loop/feed-store";
import { addDeleted, addRated, applyBriefEdit, likedPosts, ratedLines, ratedOf, renderTaste, withoutRated } from "@sylo/loop/feed-taste";
import type { Committed, NoteStore, PageStore } from "@sylo/loop/store";
import { isTheirs, originOf } from "@sylo/loop/store";
import { spendMeter } from "@sylo/loop/sylo-tool";
import { deriveArticle } from "@sylo/mepedia/article";
import {
  FEED_DEFAULT_BRIEF,
  FEED_TOMBSTONE_DAYS,
  type FeedCard,
  type FeedMediaRef,
  type FeedPost,
  type FeedState,
  takesThumb,
} from "@sylo/protocol/client/feed";
import type { FeedEnd } from "@sylo/protocol/client/frames";
import { type Meaning, writeFromNews } from "./feed-news.ts";
import { type MadePicture, Pictures } from "./feed-pictures.ts";
import { type ReaderEnd, type ReaderResult, runReader } from "./feed-reader.ts";
import { newReadLog, type ReadLog, readerTools, siteOf } from "./feed-tools.ts";
import { FEED_KNOWS_KEY } from "./feed-wire.ts";
import { type Log, logEvent, microUsd } from "./log.ts";
import type { AssistantMessage, Message } from "./model/contract.ts";
import { EMBED_BATCH, type Embedder } from "./model/embed.ts";
import type { NewsSearch } from "./model/news-search.ts";
import type { PictureJudge } from "./model/picture-judge.ts";
import type { SearchSpend } from "./model/web-search.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import type { ToolModel } from "./turn-host.ts";

/** When the person's pulls began, the last day's (ms, oldest first): content-free, so they are kept in the clear beside the queued run. */
const PULLS_KEY = "feed.pulls";
/** When the last run that kept a post ended (an ISO time, content-free): an open is held back from it, and from no run that kept nothing. */
const KEPT_KEY = "feed.kept";
/**
 * How the last update ended (`{ at, how }`, content-free): `at` is when that update began (the `lastStartedAt` the marker tells as `lastAt`) and `how` is
 * what it came to. The marker tells it (capability `feed_end`) only while `at` is still the latest start, so no device is told how an earlier update ended.
 */
const END_KEY = "feed.end";
/**
 * The day's misses (`[date, count]`: a call that failed or named nothing on offer), content-free. `PICK_MISSES_A_DAY` misses hold the rest of that day's opens, so a model
 * that keeps failing is asked a few times a day, not every hour.
 */
const MISSES_KEY = "feed.pickmisses";
/** When the model last answered a choice from the pool, an ISO time (content-free), whether or not it kept a post: an open is held back an hour from it too. */
const ANSWERED_KEY = "feed.answered";
/** What the picks that no one asked for by hand (opens and saved briefs) spent, `[began, USD]`, kept for a day, so the opens' picks together stay under `OPEN_PICKS_DAY_CAP_USD`. A pick is booked at its cap when it starts and at what it really cost when it ends. */
const PICK_COST_KEY = "feed.pickcost";
/** Set when the brief was saved while a run that began before it was going: that run was made without the new words, so one edition on them follows it. */
const BRIEF_WAITS_KEY = "feed.briefwaits";
/**
 * When a pick on a saved brief last started (ms, content-free), and when the one a quicker save had to wait for is due: a brief saved again within
 * `BRIEF_PICK_GAP_MS` of it is kept at once, and one pick on the latest words follows when the gap is over, however many saves came between.
 */
const BRIEF_PICK_AT_KEY = "feed.briefpickat";
const BRIEF_DUE_KEY = "feed.briefdue";
const BRIEF_PICK_GAP_MS = 2 * 60_000;
/** A pool is ready for a choice only while it holds enough stories from the last six hours; older ones still fill the model's list, but cannot make one worth opening the app for. */
const POOL_FRESH_MS = 6 * 3_600_000;
/** How long the pool may take to answer a count and to hand over its stories before this object goes without it. */
const POOL_COUNT_MS = 1_500;
/** A saved brief is the one moment the person is watching for their topics, and it is rare (one pick in 2 minutes at most): its pool check gets more room. */
const POOL_COUNT_BRIEF_MS = 3_000;
const POOL_STORIES_MS = 6_000;
/**
 * A saved brief whose pick missed (the pool was slow or thin, or the pick wrote nothing) is put back as a pick this long after, at most `PICK_RETRIES`
 * times: the third miss writes the model's one-post brief edition. The retries are inside the person's `ASKED_WAIT_MS`, and the brief gap is counted from the save.
 */
const PICK_RETRY_MS = 15_000;
const PICK_RETRIES = 2;
const PICK_RUN_CAP_USD = 0.05;
/** The most time the daily choice's one call may take. */
const CHOICE_MS = 90_000;
/** What a pick's pictures cost, `[began, USD]`, kept for a day: every transform and thumbnail paid for, those of pictures then refused included, so a pick's day of pictures is held in money (`PICK_LIMITS.pictureDayUsd`). */
const PICTURE_COST_KEY = "feed.picturecost";
/** What each pull of the last day spent in all, `[began, USD]`, so the pulls together stay under `PULL_DAY_CAP_USD`. */
const PULL_COST_KEY = "feed.pullcost";
/** What a stored `[began, USD]` pair spent, if it began within the last day. */
const costWithin = (each: unknown, now: number): number =>
  Array.isArray(each) && typeof each[0] === "number" && typeof each[1] === "number" && now - each[0] < DAY_MS && each[0] <= now && each[1] > 0 ? each[1] : 0;
/** Whether a stored figure is money a pull's earlier tries spent. */
const isSpent = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;
/** Whether an item is on low-weight subjects alone while heavier ones exist: the plan puts it last, so it is not started early. */
function passedOver(item: PlanItem, weights: ReadonlyMap<string, PlanWeight>): boolean {
  return onlyLow(item, weights) && [...weights.values()].some((weight) => weight !== "low");
}

/** `work`, or an error when it has not answered in `ms`: a call to the shared pool never holds this object's queue longer than that. */
async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("the pool did not answer in time")), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/** What set a queued run going and when it was asked for, as stored: only a trigger that exists and a real time are kept. */
function whenOf({ trigger, since }: Partial<Queued>): Partial<Queued> {
  return {
    ...(trigger === "open" || trigger === "pull" || trigger === "brief" || trigger === "learned" ? { trigger } : {}),
    ...(typeof since === "number" && Number.isFinite(since) ? { since } : {}),
  };
}

/** The flags of a queued run as stored: only what is exactly true (or, for the money, a real figure) is kept. */
function flagsOf(held: Partial<Queued>): Partial<Queued> {
  const { again, full, asked, manual, pick, spent, before, missed } = held;
  return {
    ...whenOf(held),
    ...(again === true ? { again } : {}),
    ...(full === true ? { full } : {}),
    ...(asked === true ? { asked } : {}),
    ...(manual === true ? { manual } : {}),
    ...(pick === true ? { pick } : {}),
    ...(pick === true && typeof before === "string" ? { before } : {}),
    ...(pick === true && asked === true && (missed === 1 || missed === 2) ? { missed } : {}),
    ...(manual === true && isSpent(spent) ? { spent } : {}),
  };
}
/** The queued run: what kind it is, when it was asked for, and how many times it has been tried. */
const RUN_KEY = "feed.run";
/** What the day's last planner was shown (counts and the day), so a sweep that learns about the person can tell whether a new plan is worth it. */
const PLAN_KEY = "feed.plan";
/** When a first edition planned on nothing is to be planned again (the time, and when it was first asked for): nothing of the person is in it. */
const LEARN_KEY = "feed.learn";
/** The person is let finish: their own edition is planned this long after the last turn or sweep once something about them is known, and at most `LEARN_MAX_MS` after the first. */
const LEARN_QUIET_MS = 45_000;
const LEARN_MAX_MS = 4 * 60_000;
/** A plan with this many items of the person's own is not thin: nothing is planned again for it. */
const PLAN_YOURS_ENOUGH = 2;
/** The newest chat messages one read looks at to find the person's last words. */
export const SAID_READ = 80;
const MINUTE_MS = 60_000;
/** The posts the person may ask for in a local day, and how many of the newest are read to count them. */
const ASKED_TOPIC = "From your Sylo";
/** The start of the edition id of an inbox watch brief,. */
const MAIL_EDITION = "m-";
/**
 * How long a queued run may wait to start before it is let go: its day and its kind were settled for a session that is gone. A run the person asked
 * for by hand (a pull, a saved brief) waits far less, as they are watching for it and `generating` is theirs to see: it lives in this object's
 * storage, so a run held back by their own work for an hour would show "refreshing" to every device, and again after the app is quit and reopened.
 */
const STALE_RUN_MS = 10 * MINUTE_MS;
const ASKED_WAIT_MS = 3 * MINUTE_MS;
/** A look at what a chat learned that waited longer than this is dropped. */
const LEARN_STALE_MS = 60 * MINUTE_MS;
/** When the run was first asked for: what the waits are counted from, whatever the time of its next try. */
const askedAtOf = (queued: Queued): number => queued.since ?? queued.at;
const waitOf = (queued: Queued): number => (queued.asked === true ? ASKED_WAIT_MS : STALE_RUN_MS);
const DAY_MS = 24 * 60 * MINUTE_MS;
/**
 * How many times one run is started: a start is counted before the run goes, so a restart that cuts it off leaves its count behind, and the
 * next alarm starts it once more. Cut off by a second restart, it is let go.
 */
const RUN_TRIES = 2;
/** How long a run waits before it asks for the next alarm again when the person's own work or the slice's end held it back. */
const RETRY_MS = 30_000;
/** How often a run going looks for the person's own work waiting. */
const WATCH_MS = 2_000;
/** A run starts no topic with less than this left of the alarm's slice. */
const TOPIC_ROOM_MS = 90_000;
const PLANNER_TOKENS = 1500;
const READER_STEPS = 4;
const READER_READS = 2;
/** The most cards a run keeps. */
const CARDS_A_RUN_MAX = 1;
const HISTORY_TITLES = 100;
/** The most vectors held in memory: a week of posts and an edition's stories. */
const VECTORS_HELD = 400;
const RECENT_TITLES = 40;
/** How many days back the headlines go that a pick will not tell again by event. */
const RECENT_DAYS = 3;
/** Items planned beyond the posts a news edition needs: a topic whose stories the person has had gives none, and the edition still fills. */
const NEWS_SPARE_ITEMS = 2;
const PAGES_READ = 300;
/** The kinds of page the planner is shown as the person's subjects: what they follow, and what they run and work on. */
const INTEREST_KINDS = ["interest", "org", "project", "work", "concept"] as const;
/** The newest posts whose topics the planner is told about. */
const COVERED_POSTS = 24;
/** The newest posts whose subjects a plan is rotated by: a subject two of the last few rest on steps back, one that was busy last week does not. */
const USED_POSTS = 6;

/** Why a pick missed, for the log: the count or the stories took too long (or the pool threw), held too few, or the pick kept no post. */
export type PickMiss = "count_slow" | "count_low" | "stories_slow" | "stories_low" | "wrote_none";

interface Queued {
  readonly kind: RunKind;
  /** When the run is next to be tried (the alarm is set for it). */
  readonly at: number;
  /** When the run was first asked for, kept through the waits for the person's work; the wait limits count from it. A record without it was asked at `at`. */
  readonly since?: number;
  readonly attempts: number;
  /** Set on the run queued again after the person's own work cut one off with nothing written: it is put back once. */
  readonly again?: true;
  /** The run is the person's own edition, planned once the first one (planned knowing nothing of them) is known to have missed: it has the full limits. */
  readonly full?: true;
  /** The person asked for it with a pull or a saved brief: the alarm drives it before any background pass. */
  readonly asked?: true;
  /** A pull: it spends within its own cap and leaves the day's 20 cents and five runs to the runs nobody asked for. */
  readonly manual?: true;
  /** The run is a pick from the shared pool (at most one small model call, the topic judge's): it spends within its own small cap and draws on neither the day's runs nor its money. */
  readonly pick?: true;
  /** When the run before this pick began (ISO): the edition a failed pick may turn into is held to its gaps from that start, not from this one's. */
  readonly before?: string;
  /** How many times a saved brief's pick has missed so far (a pick put back after about 15 s, at most twice; the third miss writes the edition). */
  readonly missed?: number;
  /** What a pull's earlier tries spent (USD), kept as they go: a try cut off or put back counts toward the pull's one cap, not a new one. */
  readonly spent?: number;
  /** What asked for the run, for the log alone: nothing decides by it. */
  readonly trigger?: RunTrigger;
}

/** The pool as a Sylo reads it: how many stories ran since a time, and the stories. The call carries a time and a number, nothing of the person. */
export interface PoolReader {
  count(sinceMs: number): Promise<number>;
  candidates(sinceMs: number, limit: number): Promise<PoolCandidate[]>;
}

export interface FeedHost {
  readonly log?: Log;
  readonly storage: Pick<DurableObjectStorage, "kv">;
  readonly feed: FeedStore;
  readonly notes: NoteStore;
  readonly pages: PageStore;
  /** Runs `task` in the order frames are handled: every read and write of the store here goes through it, and no model or web call does. */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  /** The feed changed: what is connected is told (the wire's `feed` marker, brief and posts). `posts` are the ids written, deleted or put back. */
  readonly changed: (posts: readonly string[]) => void;
  /**
   * What stops a paid call of the person's now, if anything: their week of Sparks is used (`week`) or the account's day is (`day`). A pull is
   * refused with it up front; undefined where the host has no ledger.
   */
  readonly spendLimit?: () => "week" | "day" | undefined;
  /** The model the planner, the reader and the daily choice call; undefined where none is configured. */
  readonly model: () => ToolModel | undefined;
  /** Gives a promise while a connected app is about to say its language (a run waits for it, so a new account's first edition is in it); nothing when none is awaited. */
  readonly languageAwaited?: () => Promise<void> | undefined;
  /** Whether the daily choice is told where the person lives (lab only): their city goes into its message and its instruction says to weigh it. */
  readonly choiceKnowsPlace?: () => boolean;
  /** The web search for one run, whose fees are added to `spend`. */
  readonly search: (spend: SearchSpend) => WebSearch;
  /**
   * The shared story pool (./news-pool.ts): public stories, asked for by time alone. With it and enough fresh stories, an open, a saved brief or a pull is
   * one call of the model over its stories (`#pick`); without, the edition is written as before.
   */
  readonly pool?: PoolReader | undefined;
  /** The news search a whole edition is written from (./feed-news.ts); none where no key is set, and the readers have the plan. */
  readonly news?: NewsSearch | undefined;
  /** Books a news search's fee against the person's account, as `bookPicture` does a picture's. */
  readonly bookNews?: ((usd: number) => void) | undefined;
  /** Turns texts into vectors (./model/embed.ts), for the edition's same-event check by meaning; without it the check goes by words alone. */
  readonly embed?: Embedder | undefined;
  /** Whether a post's picture shows its story (./model/picture-judge.ts); without it a picture passes on the cheap checks alone. */
  readonly judge?: PictureJudge | undefined;
  readonly fetch: GuardedFetch;
  /** The engine that measures and re-encodes a post's pictures; none where there is no Images binding, and posts then have no pictures. */
  readonly images?: ImageEngine | undefined;
  /** Books a picture's transform fee against the person's account: the Feed's budget counts it, and so must their Sparks. */
  readonly bookPicture?: ((usd: number) => void) | undefined;
  /** The guarded fetch pictures are read with: room for `IMAGE_BYTES_MAX`, where `fetch` holds a page's 2 MiB. Without it, `fetch`. */
  readonly pictureFetch?: GuardedFetch | undefined;
  /** The most one call to the image engine may take, in milliseconds (default 15 000). */
  readonly imageCallMs?: number | undefined;
  /** Whether the store can be read now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** Sets the object's alarm for `at`, unless an earlier one is set. */
  readonly wakeAt: (at: number) => void;
  readonly failed: (error: unknown) => void;
  readonly now: () => number;
  /** The time zone a device reported on a connection this object has held since it woke (memory only); the feed keeps it sealed with its state. */
  readonly zone: () => string | undefined;
  /** What the person is called, to keep out of every search: their own name, whole and in parts. */
  readonly ownName: () => readonly string[];
  /**
   * Whether a turn or a run of the person's is going or waiting: a run that writes with a model gives way to it at the next topic. A pick from the
   * pool calls no model and never asks this, so a task that runs for hours does not hold a pull back.
   */
  readonly busy: () => boolean;
  /** Whether the Feed is held to `LEAN_POLICY` (the lab mode), else to `STANDARD_POLICY`. */
  readonly lean?: (() => boolean) | undefined;
  /** Lately's lines (`HomeDesk.latelyForPlanner`): what is going on in the person's life this week, for the planner alone. None where the host has none. */
  readonly lately?: () => Promise<readonly string[]>;
  /**
   * The person's own last lines in the main chat, ready for the planner (`saidLines` over `mainChatWords`): the host reads the transcript and the
   * setting for what is kept. None where the host has none or cannot read them.
   */
  readonly said?: () => Promise<readonly string[]>;
  /**
   * Who the person is and what matters most to them, for the planner alone (`HomeDesk.standingForPlanner`): the identity lines of their brief and
   * their heaviest facts, checked as Lately's lines are. None where the host has none or cannot read them.
   */
  readonly standing?: () => Promise<{ readonly profile: readonly string[]; readonly facts: readonly PlanFact[]; readonly leaveOut?: readonly string[] }>;
  /**
   * What changes whenever what `learned` counts may have (the notes, the pages, the to-dos, the brief): content-free. With it, a check that
   * found nothing worth a new plan is not made again until it moves; without it, every check reads.
   */
  readonly memoryStamp?: () => Promise<string>;
  /** Keeps the object at work until `work` settles: `learned` asked again as a run ends goes on after the alarm that ran it. */
  readonly keepAlive?: (work: Promise<unknown>) => void;
}

/** What shows a message is the source of a sensitive note: the seq of the message a turn answered, and the lower-cased quote the sweep kept the note by. */
export interface Hidden {
  readonly seqs: ReadonlySet<number>;
  readonly quotes: readonly string[];
}
/**
 * The person's own words in the main chat out of a read of the transcript: a message of theirs (`isTheirs`: not a card's answer, a tap or an import) with no side thread, no run it steers, and none that a sensitive note came from (`hidden`: the seqs a turn kept it for and the quotes the sweep kept it by). Your Sylo's replies, a run's and a paste are never among them.
 */
export function mainChatWords(read: readonly Committed[], hidden: Hidden = { seqs: new Set(), quotes: [] }): { readonly text: string; readonly at: number }[] {
  return read.flatMap((message) =>
    isTheirs(message) &&
    !hidden.seqs.has(message.seq) &&
    !hidden.quotes.some((quote) => message.text.toLowerCase().includes(quote)) &&
    message.thread === undefined &&
    message.runId === undefined
      ? [{ text: message.text, at: message.at }]
      : [],
  );
}

/**
 * What a round of ideas reads of the chat, out of a read of the transcript: the person's own words (`isTheirs`: not a card's answer, a tap on a quick reply or an import, whatever some
 * message of your Sylo's put in the label), each with its time and seq, and whether a paste from another AI is among the messages (its memories are in).
 */
export function ideaChats(recent: readonly Committed[]): {
  readonly chats: { readonly text: string; readonly at: number; readonly seq: number }[];
  readonly imported: boolean;
} {
  return {
    chats: recent.flatMap((message) => (isTheirs(message) ? [{ text: message.text, at: message.at, seq: message.seq }] : [])),
    imported: recent.some((message) => message.from === "person" && originOf(message) === "imported"),
  };
}

/** What the run before it was shown, kept with the day; `replanned` once a sweep has made the one new plan the day allows. Counts only. */
interface Planned extends PlanCounts {
  readonly day: string;
  /** How many of the plan's items were of the person's own (not adjacent, not general): a plan that knew them but made few is thin. */
  readonly yours?: number;
  readonly replanned?: true;
}

/** What a delete or an undo came to: the post changed, was already as asked, or is not kept (or its tombstone is past its life). */
export type FeedChange = "changed" | "already" | "missing";

/** Whether a pick looked at the pool and its stories (the model answered, or nothing on offer was new to the person), whatever it kept. */
function looked(picked: FeedReport | undefined): boolean {
  return picked?.ended === "done";
}

/**
 * How a run that is over came to end, as a device is told (`feed_end`): it kept posts; or it was done and wrote none, which is looking and finding nothing the
 * person has not seen; or it did not finish (no model, no plan, the day's money or the keys gone, a throw, or a turn of the person's own work that it gave way to).
 */
export function endOfRun(report: Pick<FeedReport, "ended" | "written">): FeedEnd {
  if (report.written > 0) {
    return "posts";
  }
  return report.ended === "done" ? "nothing" : "failed";
}

/** What asking for a run came to. `nextAt` is when a pull or an open would be taken, for the app's friendly line. */
export type FeedAnswer =
  | { readonly started: true; readonly kind: RunKind }
  | { readonly started: false; readonly reason: RunRefusal | "running" | "unchanged" | "unavailable"; readonly nextAt?: number };

/** How a run went, content-free. */
export interface FeedReport {
  readonly kind: RunKind;
  readonly ended: "done" | "no_model" | "no_plan" | "spent" | "locked" | "thrown" | "yielded";
  readonly planned: number;
  readonly queriesRefused: number;
  readonly read: Readonly<Record<ReaderEnd, number>>;
  readonly written: number;
  /** Pictures kept with the posts written. */
  readonly pictures: number;
  /** Cards kept with the posts written, and cards a reader gave that were left out (a post stands without its card). */
  readonly cards: number;
  readonly cardsLeftOut: number;
  /** Why readers wrote nothing, by the reason they gave. */
  readonly skips: Readonly<Record<FeedSkipReason, number>>;
  readonly dropped: number;
  readonly searches: number;
  readonly reads: number;
  readonly steps: number;
  readonly costUsd: number;
}

/** The run as it is queued. A pull and a saved brief are the person's own asks, waited on, and so is the open that fills the Feed they are looking at (`waitedOn`); what a chat learned is not. */
function queuedRun(kind: RunKind, at: number, trigger: RunTrigger, full: boolean, pick = false): Queued {
  return {
    kind,
    at,
    attempts: 0,
    trigger,
    ...(pick ? { pick: true as const } : {}),
    ...(full && kind === "refresh" ? { full: true as const } : {}),
    ...(trigger === "pull" || trigger === "brief" ? { asked: true as const } : {}),
    ...(trigger === "pull" ? { manual: true as const } : {}),
  };
}

/** Why a run was not due, with when the gap that held it ends, if it is a gap. */
function refusal(due: Extract<RunDue, { run: false }>): FeedAnswer {
  return { started: false, reason: due.reason, ...(due.nextAt === undefined ? {} : { nextAt: due.nextAt }) };
}

/** A post the person asked for. Content: all of it. */
export interface AskedPost {
  readonly title: string;
  readonly body: string;
  readonly why: string;
  readonly topic?: string | undefined;
}

/** Why an asked post was not kept: the feed's checks refuse the words (`invalid`). */
export class AskedRefused extends Error {
  readonly reason: "invalid";

  constructor(reason: "invalid") {
    super(`the feed did not keep the post: ${reason}`);
    this.name = "AskedRefused";
    this.reason = reason;
  }
}

export class FeedDesk {
  readonly #host: FeedHost;
  readonly #log: Log;
  #running: Promise<void> | undefined;
  /**
   * `learned` was asked while a run was going: it is asked again when that run ends; and the memory stamp of its last check that found nothing
   * worth a new plan (`seen`). Memory only.
   */
  readonly #learn: { pending: boolean; seen?: string | undefined } = { pending: false };
  /** The vectors of texts already turned, by text (the person's own posts, mostly): this object's memory only, gone when it sleeps. */
  readonly #vectors = new Map<string, Float32Array>();
  /**
   * The day's spend since the last write into the state record, by a run whose keys went before it could be booked (memory only). The record
   * itself is written after the planner and after each topic, so eviction loses at most the call going; this is added at the next request.
   */
  #owed = 0;
  #controller: AbortController | undefined;

  constructor(host: FeedHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** Whether a run is going now. */
  get running(): boolean {
    return this.#running !== undefined;
  }

  /** The keys went: a run going is cut off at once, so no model or web call carries on without them. */
  stop(): void {
    this.#controller?.abort();
  }

  /** Whether a run the person is waiting on (a pull, a saved brief, or the open that fills the Feed they are looking at) is queued and not yet going: the object's alarm drives it before any pass. */
  get waitedOn(): boolean {
    const queued = this.#queued();
    return this.#running === undefined && queued !== undefined && (queued.asked === true || queued.trigger === "open");
  }

  /** Whether the run waited on is a pick from the shared pool (at most the topic judge's one small call): the only kind that may start beside the person's own work and beside the object's passes. */
  get waitedOnPick(): boolean {
    return this.waitedOn && this.#queued()?.pick === true;
  }

  /** Whether a run is going, or queued and still inside the wait it is allowed: a run past it is not told as going, though no alarm has let it go yet. */
  get working(): boolean {
    return this.#workingAt(this.#host.now());
  }

  /** How the update that began at `at` (ms) ended, or undefined when none is told: another began since, or the object's record of it is not one. */
  get lastEnd(): { readonly at: number; readonly how: FeedEnd } | undefined {
    const held: unknown = this.#host.storage.kv.get(END_KEY);
    const { at, how } = (typeof held === "object" && held !== null ? held : {}) as { at?: unknown; how?: unknown };
    return typeof at === "number" && (how === "posts" || how === "nothing" || how === "failed") ? { at, how } : undefined;
  }

  /**
   * Books how the run that is over came to end, for the marker to tell (`lastEnd`): kept posts, looked and found nothing, or could not finish. A run put back
   * for the person's own work is not over and books nothing.
   */
  async #bookEnd(how: FeedEnd): Promise<void> {
    const state = await this.#host.serialize(() => this.#host.feed.state());
    const began = state?.lastStartedAt === undefined ? Number.NaN : Date.parse(state.lastStartedAt);
    if (!Number.isNaN(began)) {
      this.#host.storage.kv.put(END_KEY, { at: began, how });
    }
  }

  #workingAt(now: number): boolean {
    if (this.#running !== undefined) {
      return true;
    }
    const queued = this.#queued();
    return queued !== undefined && now - askedAtOf(queued) <= waitOf(queued);
  }

  /**
   * The app asks for a run (`trigger`). Answers at once whether one started; the posts arrive when it ends. One run at a time: a second ask
   * while one is queued or going gets `running`. Without a model nothing is ever due.
   */
  async request(trigger: RunTrigger, options: { readonly full?: true } = {}): Promise<FeedAnswer> {
    if (this.#host.model() === undefined) {
      return { started: false, reason: "unavailable" };
    }
    return this.#host.serialize(async () => {
      // One reading of the clock, taken in the object's one order of changes: a stale run is dropped and `working` told on the same instant (an ask
      // that waited its turn behind other work must not drop a run on one clock and overwrite it on another), and the run is booked at it.
      const now = this.#host.now();
      // Checked here, so two asks at once cannot both start a run.
      this.#dropStale(now);
      if (this.#workingAt(now)) {
        return { started: false as const, reason: "running" as const };
      }
      const held = (await this.#host.feed.state()) ?? newFeedState(new Date(now).toISOString());
      // Spend a run could not book because the keys went before it ended counts now.
      const state = { ...held, spentTodayUsd: Math.max(held.spentTodayUsd, this.#owed) };
      const whole = options.full === true || trigger === "open";
      const decided = await this.#decide(state, now, trigger, whole);
      if (decided === "spent") {
        return { started: false as const, reason: "spent" as const };
      }
      const { picking, due, miss } = decided;
      if (!due.run) {
        return refusal(due);
      }
      this.#owed = 0;
      const zone = this.#host.zone();
      await this.#host.feed.updateState((each) => ({ ...each, ...due.started, ...(zone === undefined ? {} : { zone }) }), new Date(now).toISOString());
      const goAt = this.#queue(due.kind, now, trigger, whole, picking, miss, state.lastStartedAt);
      if (due.manual) {
        this.#host.storage.kv.put(PULLS_KEY, [...this.#pulls(now), now]);
      }
      this.#host.wakeAt(goAt);
      // An update is going: every connection reads `generating`.
      this.#host.changed([]);
      return { started: true as const, kind: due.kind };
    });
  }

  /**
   * Books the run asked for, and returns when it is to go. A saved brief whose pool check missed is a pick that has missed once: it goes in `PICK_RETRY_MS`, as the
   * ones after it do, with its wait counted from the save.
   */
  #queue(kind: RunKind, now: number, trigger: RunTrigger, whole: boolean, picking: boolean, miss: PickMiss | undefined, before: string | undefined): number {
    const goAt = miss === undefined ? now : now + PICK_RETRY_MS;
    this.#host.storage.kv.put(RUN_KEY, {
      ...queuedRun(kind, now, trigger, whole, picking),
      ...(picking && before !== undefined ? { before } : {}),
      ...(miss === undefined ? {} : { at: goAt, since: now, missed: 1 }),
    });
    if (miss !== undefined) {
      this.#log("feed.run", { outcome: "pick_retry", kind, pick_miss: miss, pick_misses: 1 });
    }
    return goAt;
  }

  /**
   * Whether this ask is a pick and whether it is due. An open, a pull or a saved brief is a pick from the shared pool when it holds the news and this object
   * can match it (no day's runs or day's money are spent, and at most the topic judge's one small call is made; a brief is the edition the person has just asked for, and the model writes one post
   * only when the pool cannot give it); a pull the person's Sparks could not pay for is refused up front only when it would be written
   * the long way. An open or a pull refreshes the whole edition; only what a chat learned is a short update.
   */
  async #decide(
    state: FeedState,
    now: number,
    trigger: RunTrigger,
    whole: boolean,
  ): Promise<"spent" | { readonly picking: boolean; readonly due: RunDue; readonly miss: PickMiss | undefined }> {
    if (trigger === "open" && !(await this.#pickDue(state, now, trigger)).run) {
      // The edition's gate holds as long as the pick's (but for a feed with nothing in it), and longer after a run that kept nothing: when it holds too, no one need ask the pool.
      const classic = await this.#due(state, now, trigger, whole);
      if (!classic.run) {
        return { picking: false, due: classic, miss: undefined };
      }
    }
    const { picking, miss } = await this.#readiness(now, trigger);
    // a pull's money is the pulls' own cap whether it is a choice or an edition; the person's Sparks are checked for a choice when the pool is (`#poolReady`)
    const broke = trigger === "pull" && !picking ? this.#host.spendLimit?.() : undefined;
    if (broke !== undefined || (trigger === "pull" && this.#policy().pullDayCapUsd - this.#pullMoney(now) < PULL_ROOM_MIN_USD)) {
      return "spent";
    }
    return { picking, due: picking ? await this.#pickDue(state, now, trigger) : await this.#due(state, now, trigger, whole), miss };
  }

  /**
   * Whether the ask is a pick. A saved brief whose pool check missed still goes as a pick, put back (`PICK_RETRY_MS`) before it becomes the one-post
   * edition, and says why it missed.
   */
  async #readiness(now: number, trigger: RunTrigger): Promise<{ readonly picking: boolean; readonly miss: PickMiss | undefined }> {
    if (trigger !== "open" && trigger !== "pull" && trigger !== "brief") {
      return { picking: false, miss: undefined };
    }
    const ready = await this.#poolReady(now, trigger);
    if (trigger === "brief" && (ready === "count_slow" || ready === "count_low")) {
      return { picking: true, miss: ready };
    }
    return { picking: ready === "ready", miss: undefined };
  }

  /** The last time a run kept a post, an ISO time, if one did since this was kept. */
  #keptAt(): string | undefined {
    const held: unknown = this.#host.storage.kv.get(KEPT_KEY);
    return typeof held === "string" && !Number.isNaN(Date.parse(held)) ? held : undefined;
  }

  /** When the model last answered a choice from the pool, an ISO time, if it did since this was kept. */
  #answeredAt(): string | undefined {
    const held: unknown = this.#host.storage.kv.get(ANSWERED_KEY);
    return typeof held === "string" && !Number.isNaN(Date.parse(held)) ? held : undefined;
  }

  /** The local date whose misses are used up, if today's are: a model that keeps failing is not asked again that day. */
  #missedDay(state: FeedState, now: number): string | undefined {
    const today = localDate(now, this.#zoneOf(state));
    const misses: unknown = this.#host.storage.kv.get(MISSES_KEY);
    return Array.isArray(misses) && misses[0] === today && typeof misses[1] === "number" && misses[1] >= PICK_MISSES_A_DAY ? today : undefined;
  }

  /** What a call to the model came to: with stories on offer, an answer is noted (when) and a failure or a choice of nothing on offer is a miss for the day. */
  #bookAnswer(offered: boolean, answered: boolean, day: string): void {
    if (!offered) {
      return;
    }
    if (answered) {
      this.#host.storage.kv.put(ANSWERED_KEY, new Date(this.#host.now()).toISOString());
    } else {
      this.#bookMiss(day);
    }
  }

  /** A call that failed or named nothing on offer: one more miss is counted for the day. */
  #bookMiss(day: string): void {
    const misses: unknown = this.#host.storage.kv.get(MISSES_KEY);
    const before = Array.isArray(misses) && misses[0] === day && typeof misses[1] === "number" ? misses[1] : 0;
    this.#host.storage.kv.put(MISSES_KEY, [day, before + 1]);
  }

  /**
   * Whether the shared pool holds enough fresh stories for the choice, and the person's Sparks can pay for its call. A pool that cannot be asked is no pool, and
   * one whose stories are all old is none either: a stale pool gives nothing, so the person would be shown the same feed for ever.
   */
  async #poolReady(now: number, trigger: RunTrigger): Promise<"ready" | "none" | "count_slow" | "count_low"> {
    const { pool } = this.#host;
    if (pool === undefined || this.#host.spendLimit?.() !== undefined) {
      return "none";
    }
    try {
      const held = await within(pool.count(now - POOL_FRESH_MS), trigger === "brief" ? POOL_COUNT_BRIEF_MS : POOL_COUNT_MS);
      return held >= CHOOSE_MIN_STORIES ? "ready" : "count_low";
    } catch (error) {
      this.#host.failed(error);
      return "count_slow";
    }
  }

  /**
   * Whether the choice from the pool may start now (`pickDue`). A feed with no post in it is not "up to date" (as in `#due`): the gap from a run that kept a post
   * the person has since deleted does not hold an open back, only the floor does.
   */
  async #pickDue(state: FeedState, now: number, trigger: RunTrigger): Promise<RunDue> {
    const ask = {
      now: new Date(now).toISOString(),
      localDate: localDate(now, this.#zoneOf(state)),
      trigger: trigger === "pull" || trigger === "brief" ? trigger : ("open" as const),
      missedDay: this.#missedDay(state, now),
      pickUsd: this.#pickMoney(now),
      ...(trigger === "pull" ? { pulls: this.#pulls(now) } : {}),
    };
    const kept = this.#keptAt();
    const answered = this.#answeredAt();
    const due = pickDue(state, { ...ask, keptAt: kept, answeredAt: answered, policy: this.#policy() });
    // (an answer that kept nothing holds the hour all the same: the pool had nothing for them, and an empty feed is why)
    if (
      !due.run &&
      due.reason === "fresh" &&
      ask.trigger === "open" &&
      kept !== undefined &&
      answered === undefined &&
      (await this.#host.feed.list({ limit: 1 })).length === 0
    ) {
      return pickDue(state, { ...ask, policy: this.#policy() });
    }
    return due;
  }

  /** Whether a run may start for `trigger`: `runDue`, but a feed with no post in it is not "up to date" (the gap since a run that wrote nothing does not hold the next one back). */
  async #due(state: FeedState, now: number, trigger: RunTrigger, full: boolean): Promise<RunDue> {
    const ask = {
      now: new Date(now).toISOString(),
      localDate: localDate(now, this.#zoneOf(state)),
      trigger,
      ...(full ? { full: true } : {}),
      // With no pool bound the edition's gap stays what it was: an hour from the last start, kept a post or not.
      keptAt: this.#host.pool === undefined ? state.lastStartedAt : this.#keptAt(),
      ...(trigger === "pull" ? { pulls: this.#pulls(now) } : {}),
    };
    const due = runDue(state, { ...ask, policy: this.#policy() });
    if (!due.run && (due.reason === "fresh" || due.reason === "too_soon") && (await this.#host.feed.list({ limit: 1 })).length === 0) {
      const { lastStartedAt: _, ...ungapped } = state;
      return runDue(ungapped, { ...ask, keptAt: this.#host.pool === undefined ? undefined : ask.keptAt, policy: this.#policy() });
    }
    return due;
  }

  #policy(): FeedPolicy {
    return this.#host.lean?.() === true ? LEAN_POLICY : STANDARD_POLICY;
  }

  /** What the pulls of the last day spent in all (USD). */
  #pullMoney(now: number): number {
    const held: unknown = this.#host.storage.kv.get(PULL_COST_KEY);
    return Array.isArray(held) ? held.reduce((sum: number, each: unknown) => sum + costWithin(each, now), 0) : 0;
  }

  /** What the picks no one asked for by hand (opens) spent in the last day in all (USD), model and pictures. */
  #pickMoney(now: number): number {
    const held: unknown = this.#host.storage.kv.get(PICK_COST_KEY);
    return Array.isArray(held) ? held.reduce((sum: number, each: unknown) => sum + costWithin(each, now), 0) : 0;
  }

  /**
   * A pick that starts is booked at its cap at once , and when it ends the booking is replaced by what it really cost: a pick that never ends (the
   * isolate is gone mid-call) still counts for the day. A cost that is not a number counts as the cap. A pull's own money is kept apart (`#bookPull`).
   */
  #bookPickMoney(began: number, usd: number): void {
    const now = this.#host.now();
    const held: unknown = this.#host.storage.kv.get(PICK_COST_KEY);
    // the earlier booking of this pick (its reservation) goes; the others are kept for their day
    const kept = Array.isArray(held) ? held.filter((each: unknown) => costWithin(each, now) > 0 && (each as unknown[])[0] !== began) : [];
    const booked = Number.isFinite(usd) ? usd : PICK_RUN_CAP_USD;
    this.#host.storage.kv.put(PICK_COST_KEY, booked > 0 ? [...kept, [began, booked]] : kept);
  }

  /** What an open's pick may spend: its own cap, and no more than is left of the day's opens' money. */
  #pickCap(now: number): number {
    return Math.max(0, Math.min(PICK_RUN_CAP_USD, this.#policy().openPicksDayCapUsd - this.#pickMoney(now)));
  }

  /**
   * Whether a pick that is asked again (a run put back while the person's own work goes) may call the model: the same gate an open passed to start (the money of
   * the day's opens, the day's misses) and the hour after an answer, as at the first ask.
   */
  #pickAgainHeld(now: number, state: FeedState): boolean {
    if (this.#missedDay(state, now) !== undefined) {
      return true;
    }
    if (pickMoneyHeld(this.#pickMoney(now), this.#policy())) {
      return true;
    }
    const answered = this.#answeredAt();
    return answered !== undefined && now - Date.parse(answered) < this.#policy().editionGapMinutes * MINUTE_MS;
  }

  /** The model and the stories a pick would offer it, or undefined: no pool or no model to ask, or a pool that gave nothing (then `#pickMiss` says why). */
  async #storiesToPick(): Promise<{ readonly model: ToolModel; readonly stories: readonly PoolCandidate[] } | undefined> {
    const { pool } = this.#host;
    const model = this.#host.model();
    if (pool === undefined || model === undefined) {
      return undefined;
    }
    const stories = await this.#stories(pool, this.#host.now());
    if (typeof stories === "string") {
      this.#pickMiss = stories;
      return undefined;
    }
    return { model, stories };
  }

  /**
   * The budget of a pick, or undefined when it may not call the model. A pick put back while the person's work goes asks the pool again as a new one: it passes the
   * gate an open passed (the opens' money, the day's misses, the hour after an answer) every time. An open's pick is held to what is left of the opens' money, and every
   * pick the person did not ask for by hand is booked at its cap at once: it still counts if the isolate is gone before it ends.
   */
  #pickBudget(began: number, memory: Memory, paidBefore: number, how: { readonly manual: boolean; readonly gated: boolean }): FeedBudget | undefined {
    if (how.gated && this.#pickAgainHeld(began, memory.state)) {
      return undefined;
    }
    const cap = how.gated ? this.#pickCap(began) : PICK_RUN_CAP_USD;
    if (!how.manual) {
      this.#bookPickMoney(began, cap);
    }
    return new FeedBudget(PICK_LIMITS, 0, undefined, memory.pictures, cap).carryPictureUsd(paidBefore);
  }

  /** What the picks of the last day paid for pictures in all (USD). */
  #pictureMoney(now: number): number {
    const held: unknown = this.#host.storage.kv.get(PICTURE_COST_KEY);
    return Array.isArray(held) ? held.reduce((sum: number, each: unknown) => sum + costWithin(each, now), 0) : 0;
  }

  /** A pick that is over: what it paid for pictures is kept for a day, the paid-for ones that were refused with the rest. */
  #bookPictureMoney(began: number, usd: number): void {
    if (usd <= 0) {
      return;
    }
    const now = this.#host.now();
    const held: unknown = this.#host.storage.kv.get(PICTURE_COST_KEY);
    const kept = Array.isArray(held) ? held.filter((each: unknown) => costWithin(each, now) > 0) : [];
    this.#host.storage.kv.put(PICTURE_COST_KEY, [...kept, [began, usd]]);
  }

  /** A pull that is over: what it spent, with its earlier tries, is kept for a day. */
  #bookPull(queued: Queued): void {
    if (queued.manual !== true) {
      return;
    }
    const now = this.#host.now();
    const held: unknown = this.#host.storage.kv.get(PULL_COST_KEY);
    const kept = Array.isArray(held) ? held.filter((each: unknown) => costWithin(each, now) > 0) : [];
    this.#host.storage.kv.put(PULL_COST_KEY, [...kept, [askedAtOf(queued), this.#queued()?.spent ?? 0]]);
  }

  /** The pulls that began in the last day, oldest first. */
  #pulls(now: number): number[] {
    const held: unknown = this.#host.storage.kv.get(PULLS_KEY);
    return Array.isArray(held) ? held.filter((at): at is number => typeof at === "number" && now - at < DAY_MS && at <= now) : [];
  }

  // A run queued long ago and never driven is let go: its day and its kind were settled for a session that is gone.
  #dropStale(now: number): void {
    const queued = this.#queued();
    if (queued !== undefined && this.#running === undefined && now - askedAtOf(queued) > waitOf(queued)) {
      this.#bookPull(queued);
      this.#host.storage.kv.delete(RUN_KEY);
      // `generating` was told true when it was queued: it is told false now.
      this.#host.changed([]);
    }
  }

  /** The person changed the brief. A real change is kept, steers what is learned, and starts one post at once; the same text starts nothing. */
  async setBrief(text: string): Promise<FeedAnswer> {
    const now = new Date(this.#host.now()).toISOString();
    const trimmed = text.trim();
    const changed = await this.#host.serialize(async () => {
      let edited = false;
      await this.#host.feed.updateState((state) => {
        if (!/[^\s\p{Cf}]/u.test(trimmed) || trimmed === state.brief.text) {
          return undefined;
        }
        edited = true;
        return { ...state, brief: { text: trimmed, edited: true, updatedAt: now }, taste: applyBriefEdit(state.taste, trimmed, now) };
      }, now);
      return edited;
    });
    if (!changed) {
      return { started: false, reason: "unchanged" };
    }
    this.#host.changed([]);
    const nowMs = this.#host.now();
    const last = this.#host.storage.kv.get(BRIEF_PICK_AT_KEY);
    if (typeof last === "number" && nowMs - last < BRIEF_PICK_GAP_MS) {
      // Saved again too soon after the last pick: kept, and one pick on the latest words when the gap is over (a client saving in a loop gets one pick, not one each).
      const due = last + BRIEF_PICK_GAP_MS;
      this.#host.storage.kv.put(BRIEF_DUE_KEY, due);
      this.#host.wakeAt(due);
      return { started: false, reason: "too_soon", nextAt: due };
    }
    return this.#askBrief();
  }

  /** A pick on the saved brief: asked for, and if one started its time is kept for the gap. A run going now makes it follow that run (`#briefFollows`). */
  async #askBrief(): Promise<FeedAnswer> {
    const answer = await this.request("brief");
    if (answer.started) {
      this.#host.storage.kv.put(BRIEF_PICK_AT_KEY, this.#host.now());
      this.#host.storage.kv.delete(BRIEF_DUE_KEY);
    } else if (answer.reason === "running") {
      // The run going began before these words: it ends, and the edition on them follows (`#briefFollows`), not a wait for the next open.
      this.#host.storage.kv.put(BRIEF_WAITS_KEY, true);
    }
    return answer;
  }

  /** The pick a quicker save waited for, once the gap is over. */
  async #briefDue(): Promise<void> {
    const due = this.#host.storage.kv.get(BRIEF_DUE_KEY);
    if (typeof due !== "number") {
      return;
    }
    if (this.#host.now() < due) {
      this.#host.wakeAt(due);
      return;
    }
    this.#host.storage.kv.delete(BRIEF_DUE_KEY);
    await this.#askBrief();
  }

  /** The edition on a brief that was saved while another run was going, asked for once that run has ended. */
  #briefFollows(): void {
    if (this.#host.storage.kv.get(BRIEF_WAITS_KEY) !== true) {
      return;
    }
    this.#host.storage.kv.delete(BRIEF_WAITS_KEY);
    this.#askBrief().catch((error: unknown) => this.#host.failed(error));
  }

  /**
   * The person deleted a post: it is kept as a tombstone, and what they leave behind steers the next editions. `changed` when it was deleted
   * now, `already` when it was a tombstone, `missing` when no post has the id; decided inside the object's order, so no other change
   * comes between the answer and the post.
   */
  async remove(id: string): Promise<FeedChange> {
    const now = new Date(this.#host.now()).toISOString();
    return this.#host.serialize(() => this.#delete(id, now, false));
  }

  /**
   * A thumb on a post (client protocol, rules 964 and 965), on a post picked from the web alone (`takesThumb`). `down` deletes it as `remove` does and
   * the next choice leaves out stories like it; `up` asks for more like it; `none` takes the post's thumb back. Only the sealed feed state changes for
   * `up` and `none`, and the post is told with its `rating` when the thumb moved; `missing` when no post has the id, or it is deleted and the thumb is `up`.
   * A post that takes no thumb (a getting-started post, one the person asked for, the inbox brief) refuses `up`, takes `none` as nothing to take back,
   * and is deleted by `down` as `remove` does, leaving no thumb: what it says is the person's own.
   */
  async rate(id: string, rating: "up" | "down" | "none"): Promise<FeedChange | "refused"> {
    const now = new Date(this.#host.now()).toISOString();
    return this.#host.serialize(async () => {
      if (rating === "down") {
        return this.#delete(id, now, true);
      }
      const post = await this.#host.feed.get(id);
      if (post === undefined || (rating === "up" && post.deletedAt !== undefined)) {
        return "missing";
      }
      if (!takesThumb(post)) {
        return rating === "up" ? "refused" : "already";
      }
      let moved = false;
      await this.#host.feed.updateState((state) => {
        moved = likedPosts(state.taste).has(id) !== (rating === "up");
        return { ...state, taste: addRated(state.taste, post, rating, now) };
      }, now);
      // A thumbs up lights the post on every device, so a lit or an unlit post is told as it is now; a thumb that was so already tells nothing.
      if (moved) {
        this.#host.changed([id]);
      }
      return moved ? "changed" : "already";
    });
  }

  // A delete inside the object's order: the tombstone, and the taste it leaves. A thumbs down on a post that takes one names the post and its
  // headline (`addRated`, which also says the delete); any other delete leans away from its topic, and takes back a thumbs up the post held.
  async #delete(id: string, now: string, thumbsDown: boolean): Promise<FeedChange> {
    let post: FeedPost | undefined;
    const kept = await this.#host.feed.update(id, (held) => {
      post = held;
      return held.deletedAt === undefined ? { ...held, deletedAt: now } : undefined;
    });
    if (post === undefined) {
      return "missing";
    }
    if (kept === undefined || post.deletedAt !== undefined) {
      return "already";
    }
    const deleted = post;
    // The pictures stay as long as the tombstone does, so Undo brings the post back with them; the prune lets them go together.
    await this.#host.feed.updateState(
      (state) => ({
        ...state,
        taste:
          thumbsDown && takesThumb(deleted)
            ? addRated(state.taste, deleted, "down", now)
            : addDeleted(withoutRated(state.taste, deleted.id, "liked"), deleted, now),
      }),
      now,
    );
    this.#host.changed([id]);
    return "changed";
  }

  /**
   * A post the person asked for in the conversation: no web sources, filed as `asked`. Throws
   * `AskedRefused` when the feed's checks refuse the words; a locked store throws as every read does.
   */
  async postAsked(ask: AskedPost): Promise<FeedPost> {
    return this.#postWithoutSources(ask, "asked");
  }

  /**
   * A post of the `mail` flavor (client protocol, rule 935): filed as `asked`, under its own id (`m-`) and counted apart from the few the person asks for in
   * conversation. Nothing makes one since the inbox watch was retired; the Feed keeps taking one so that a maker of such a post, and every one already in a
   * Feed, work as before. Its body is a line a mail, each line kept whole: a post too long is refused (`AskedRefused`), never cut.
   */
  async postMail(brief: AskedPost): Promise<FeedPost> {
    return this.#postWithoutSources(brief, "mail");
  }

  async #postWithoutSources(ask: AskedPost, flavor: "asked" | "mail"): Promise<FeedPost> {
    const at = this.#host.now();
    const now = new Date(at).toISOString();
    const post = await this.#host.serialize(async () => {
      const state = (await this.#host.feed.state()) ?? newFeedState(now);
      const day = localDate(at, this.#zoneOf(state));
      const checked = await checkPost(
        {
          title: ask.title,
          body: ask.body,
          topic: { label: ask.topic?.trim() || ASKED_TOPIC, icon: flavor === "mail" ? "work" : "spark" },
          why: { text: ask.why, basis: [{ kind: "brief" }] },
          storyKey: kebab(ask.title) || "asked",
          sources: [],
        },
        "asked",
        flavor === "mail",
      );
      if (!checked.ok) {
        throw new AskedRefused("invalid");
      }
      const id = newUlid(at);
      const made: FeedPost = {
        v: 2,
        id,
        edition: { id: flavor === "mail" ? `${MAIL_EDITION}${day}-${id}` : `a-${day}-${id}`, kind: "asked", localDate: day },
        topic: checked.post.topic,
        title: checked.post.title,
        body: checked.post.body,
        sources: [],
        media: [],
        ...(checked.post.why === undefined ? {} : { why: { text: checked.post.why.text, basis: [...checked.post.why.basis] } }),
        storyKey: checked.post.storyKey,
        urlKeys: [],
        createdAt: now,
      };
      await this.#host.feed.put(made);
      return made;
    });
    this.#host.changed([post.id]);
    return post;
  }

  /**
   * Undo of a delete within the tombstone's life (`FEED_TOMBSTONE_DAYS` from the deletion: past it the post is as good as gone, `missing`).
   * `already` when the post was not deleted.
   */
  async restore(id: string): Promise<FeedChange> {
    const now = this.#host.now();
    return this.#host.serialize(async () => {
      let outcome = "missing" as FeedChange;
      await this.#host.feed.update(id, (held) => {
        if (held.deletedAt === undefined) {
          outcome = "already";
          return undefined;
        }
        if (now - Date.parse(held.deletedAt) >= FEED_TOMBSTONE_DAYS * DAY_MS) {
          return undefined;
        }
        outcome = "changed";
        const { deletedAt: _, ...rest } = held;
        return rest;
      });
      if (outcome === "changed") {
        // Undo of a thumbs down takes the thumb back with the delete (rule 965); a delete's own line stays, as it always did.
        const state = await this.#host.feed.state();
        if (state?.taste.some((line) => ratedOf(line)?.kind === "disliked" && ratedOf(line)?.post === id) === true) {
          await this.#host.feed.updateState((held) => ({ ...held, taste: withoutRated(held.taste, id, "disliked") }), new Date(now).toISOString());
        }
        this.#host.changed([id]);
      }
      return outcome;
    });
  }

  /**
   * The person moves a post in the order (rule 482). `changed`: the places of the posts that swapped are told; `already`: it was where it was
   * sent; `missing`: no such post, or it is deleted. Needs no keys: only the places in the clear change.
   */
  async move(id: string, how: FeedMove): Promise<FeedChange> {
    return this.#host.serialize(async () => {
      const moved = await this.#host.feed.move(id, how);
      if (moved.outcome !== "moved") {
        return moved.outcome === "missing" ? "missing" : "already";
      }
      this.#host.changed(moved.posts);
      return "changed";
    });
  }

  /**
   * A turn or the sweep may have kept something about the person. When today's last plan was made knowing nothing of them (a first edition
   * planned before they had said anything), or a little that gave it fewer than two items of their own, and the planner would now be shown more
   * (an interest page or a Lately line: what they said in a chat alone is not enough, "hi" is not an interest), one more run is
   * started at once: a short update planned from what is known now. Once a day at most, inside the day's runs and spend like any run
   * (`request`); a run going when it is asked is waited for, and this is asked again as it ends. Never throws.
   */
  async learned(options: { readonly settled?: true } = {}): Promise<void> {
    try {
      const planned = this.#planned();
      const now = this.#host.now();
      const looking = planned === undefined ? undefined : await this.#mayReplan(planned, now);
      if (planned === undefined || looking === undefined) {
        return;
      }
      const { stamp } = looking;
      const memory = await this.#host.serialize(() => this.#memory(new Date(now).toISOString()));
      const counts = {
        interests: memory.interests.length,
        taste: memory.state.taste.length,
        lately: memory.lately.length,
        said: memory.said.length,
        standing: memory.profile.length + memory.facts.length,
      };
      if (!worthReplanning(planned, counts, localDate(now, this.#zoneOf(memory.state)))) {
        this.#learn.seen = stamp;
        return;
      }
      // A first edition planned on nothing is not topped up with a short update: this one is the person's own edition, with a full one's limits,
      // planned once they have stopped (a run cut off by their next message would write a post or none), so each turn only moves the time back.
      if (!knowsPerson(planned) && options.settled !== true) {
        this.#learnLater(now);
        return;
      }
      const answer = await this.request("learned", knowsPerson(planned) ? {} : { full: true });
      if (!answer.started && answer.reason === "running") {
        // The first edition is still going (the usual case: they chatted while it ran): ask again as it ends.
        this.#learn.pending = true;
        return;
      }
      this.#log("feed.replan", { outcome: answer.started ? "started" : answer.reason, ...counts });
      // The one try of the day is spent, started or refused (capped, spent, unavailable): no more reads and no more log lines for it today.
      this.#host.storage.kv.put(PLAN_KEY, { ...planned, replanned: true } satisfies Planned);
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
    }
  }

  /**
   * Whether `learned` reads the person's memory for `planned` at all, cheapest checks first: nothing to redo, a plan that already made enough of
   * their own, a plan of another day (told from the feed's state alone at most), or nothing moved since a check found nothing worth a new plan.
   * The memory stamp it read, when it may.
   */
  async #mayReplan(planned: Planned, now: number): Promise<{ readonly stamp: string | undefined } | undefined> {
    if (planned.replanned === true || this.#host.model() === undefined || !this.#host.ready()) {
      return undefined;
    }
    if (knowsPerson(planned) && (planned.yours ?? 0) >= PLAN_YOURS_ENOUGH) {
      return undefined;
    }
    const zone = this.#host.zone() ?? (await this.#host.serialize(() => this.#host.feed.state()))?.zone;
    if (planned.day !== localDate(now, zone)) {
      return undefined;
    }
    const stamp = await this.#host.memoryStamp?.();
    return stamp !== undefined && stamp === this.#learn.seen ? undefined : { stamp };
  }

  #learnLater(now: number): void {
    const held = this.#learning();
    const since = held?.since ?? now;
    const at = Math.min(now + LEARN_QUIET_MS, since + LEARN_MAX_MS);
    this.#host.storage.kv.put(LEARN_KEY, { at, since });
    this.#host.wakeAt(at);
  }

  #learning(): { readonly at: number; readonly since: number } | undefined {
    const held: unknown = this.#host.storage.kv.get(LEARN_KEY);
    if (typeof held !== "object" || held === null) {
      return undefined;
    }
    const { at, since } = held as { at?: unknown; since?: unknown };
    if (typeof at !== "number" || typeof since !== "number") {
      return undefined;
    }
    if (this.#host.now() - since > LEARN_STALE_MS) {
      this.#host.storage.kv.delete(LEARN_KEY);
      return undefined;
    }
    return { at, since };
  }

  /** The time the person's own edition was set for has come: planned now unless their work is going, and then once it is done. */
  async #learnDue(): Promise<void> {
    const learning = this.#learning();
    if (learning === undefined) {
      return;
    }
    if (this.#host.now() < learning.at) {
      // Another alarm came first: the one for this time is set again.
      this.#host.wakeAt(learning.at);
      return;
    }
    if (!this.#host.ready()) {
      return;
    }
    if (this.#host.busy()) {
      this.#host.wakeAt(this.#host.now() + RETRY_MS);
      return;
    }
    this.#host.storage.kv.delete(LEARN_KEY);
    await this.learned({ settled: true });
  }

  // `learned` was asked while a run went: asked again now that it has ended, unless another run was put back in its place.
  #learnAgain(): void {
    if (this.#learn.pending && this.#queued() === undefined) {
      this.#learn.pending = false;
      const work = this.learned();
      this.#host.keepAlive?.(work);
    }
  }

  #planned(): Planned | undefined {
    const held: unknown = this.#host.storage.kv.get(PLAN_KEY);
    if (typeof held !== "object" || held === null) {
      return undefined;
    }
    const { day, interests, taste, lately, said, standing, yours, replanned } = held as Partial<Planned>;
    return typeof day === "string" && [interests, taste, lately, said].every((count) => typeof count === "number")
      ? ({
          day,
          interests,
          taste,
          lately,
          said,
          ...(typeof standing === "number" ? { standing } : {}),
          ...(typeof yours === "number" ? { yours } : {}),
          ...(replanned === true ? { replanned } : {}),
        } as Planned)
      : undefined;
  }

  // What the planner is about to be shown, as counts: kept for `learned`, and logged, with no word of it.
  #noteShown(kind: RunKind, day: string, counts: PlanCounts, yours?: number): void {
    const before = this.#planned();
    this.#host.storage.kv.put(PLAN_KEY, {
      day,
      ...counts,
      ...(yours === undefined ? {} : { yours }),
      ...(before?.day === day && before.replanned === true ? { replanned: true as const } : {}),
    } satisfies Planned);
    if (yours === undefined) {
      this.#log("feed.plan", {
        kind,
        interests: counts.interests,
        taste: counts.taste,
        lately: counts.lately,
        said: counts.said,
        standing: counts.standing ?? 0,
      });
    }
  }

  /** Sets the alarm for a queued run and for a pick a quick save waits for: at start, once keys come, and after a run (an alarm that fired mid-run did nothing for it). */
  wake(): void {
    const due = this.#host.storage.kv.get(BRIEF_DUE_KEY);
    if (typeof due === "number") {
      this.#host.wakeAt(Math.max(due, this.#host.now()));
    }
    const queued = this.#queued();
    if (queued !== undefined && this.#host.model() !== undefined) {
      this.#host.wakeAt(queued.at);
    }
    const learning = this.#learning();
    if (learning !== undefined) {
      this.#host.wakeAt(learning.at);
    }
  }

  /** The alarm fired: a queued run goes now, within the alarm's slice (`endsAt`). Never fails its caller. */
  async alarm(endsAt: number): Promise<void> {
    if (this.#running !== undefined) {
      return this.#running;
    }
    await this.#learnDue();
    await this.#briefDue();
    // The alarm's pass and a run asked for beside the drive (`FeedHost.wakeAt`) may both be here: the one that comes second finds the run going.
    if (this.#running !== undefined) {
      return this.#running;
    }
    const queued = this.#queued();
    if (queued === undefined || !this.#host.ready()) {
      return;
    }
    if (queued.missed !== undefined && this.#host.now() < queued.at) {
      // A pick put back to be tried again waits its time: another alarm does not bring it early.
      this.#host.wakeAt(queued.at);
      return;
    }
    if (this.#host.now() - askedAtOf(queued) > waitOf(queued)) {
      this.#bookPull(queued);
      this.#host.storage.kv.delete(RUN_KEY);
      await this.#bookEnd("failed");
      this.#log("feed.run", { outcome: "stale", kind: queued.kind });
      this.#host.changed([]);
      return;
    }
    // Not enough of the slice left, or the person's own work is waiting: the run stays queued for the next alarm and loses nothing. A pick calls
    // no model that writes and is over in seconds, so the person's turns and tasks (a browser task can run for hours) never hold it back; only a run that
    // will write with a model gives way (`busy` guards the model's turn-taking and the person's own work, never a pick).
    if (endsAt - this.#host.now() < TOPIC_ROOM_MS || (queued.pick !== true && this.#host.busy())) {
      this.#host.wakeAt(this.#host.now() + RETRY_MS);
      return;
    }
    if (queued.attempts >= RUN_TRIES) {
      // Cut off by a restart twice: the person asks again by opening the app.
      this.#bookPull(queued);
      this.#host.storage.kv.delete(RUN_KEY);
      await this.#bookEnd("failed");
      this.#log("feed.run", { outcome: "given_up", kind: queued.kind });
      this.#host.changed([]);
      return;
    }
    this.#host.storage.kv.put(RUN_KEY, { ...queued, attempts: queued.attempts + 1 } satisfies Queued);
    let ended: FeedReport["ended"] | undefined;
    this.#waited = false;
    const running = this.#run(queued, endsAt)
      .then(async (report) => {
        ended = report.ended;
        // Booked while the run still counts as going, so the marker that tells `generating` false carries how it ended; a run put back for the person's work is not over.
        if (this.#runOver(queued, report.ended)) {
          await this.#bookEnd(this.#unlooked ? "failed" : endOfRun(report)).catch((error: unknown) => this.#host.failed(error));
        }
      })
      .finally(() => {
        this.#running = undefined;
        // The person's own work cut the run off before it wrote anything: it goes again once their work is done, and only once.
        if (ended === "yielded" && this.#missed !== undefined) {
          // A saved brief's pick missed: put back as a pick, keeping its first time (the 3 minutes bound the whole wait) and the count of its misses.
          this.#putBack(queued, askedAtOf(queued), this.#missed);
        } else if (ended === "yielded" && this.#waited) {
          // A pick that became an edition while their work goes did not look at anything: it waits for their work without using up the one retry, and keeps
          // its first queued time, so the 3 or 10 minutes still bound the whole wait.
          this.#putBack(queued, askedAtOf(queued));
        } else if (ended === "yielded" && queued.again !== true) {
          // What is queued now, not what began: a pick that became an edition is put back as that edition, already counted, not as a pick that counts again.
          this.#putBack(this.#queued() ?? queued);
        } else {
          this.#bookPull(queued);
          this.#host.storage.kv.delete(RUN_KEY);
        }
        // The run is over only now: `generating` is told false after the queue and the run are gone.
        this.#host.changed([]);
        this.#learnAgain();
        this.#briefFollows();
        this.wake();
      });
    this.#running = running;
    return running;
  }

  /** The run that just ended was a pick that waits for their work to be done, not a run cut off by it. */
  #waited = false;
  /** Why the pick of the run going (or just ended) missed, for the log. */
  #pickMiss: PickMiss | undefined;
  /** The run that just ended was held with nothing looked at (`#afterPick`): it did not finish, whatever its report says. */
  #unlooked = false as boolean;
  /** The count of misses a saved brief's pick put back with when it ended, if it missed and is to be tried again. */
  #missed: number | undefined;

  /** Whether the run that just ended is over for good: only one cut off by the person's own work (`yielded`) is put back, as `#drive` says. */
  #runOver(queued: Queued, ended: FeedReport["ended"]): boolean {
    return ended !== "yielded" || !(this.#missed !== undefined || this.#waited || queued.again !== true);
  }

  /** The run again, once their work is done: what a pull's tries spent so far goes with it, so its cap is one cap. */
  #putBack(queued: Queued, since?: number, missed?: number): void {
    const at = this.#host.now() + (missed === undefined ? RETRY_MS : PICK_RETRY_MS);
    const misses = missed ?? queued.missed;
    const spent = this.#queued()?.spent;
    this.#host.storage.kv.put(RUN_KEY, {
      kind: queued.kind,
      at,
      ...(since !== undefined ? { since } : {}),
      attempts: 0,
      // A wait is not the retry: the run may still be put back once, when their work cuts it off after it started.
      ...(since === undefined || queued.again === true ? { again: true as const } : {}),
      ...(queued.before !== undefined ? { before: queued.before } : {}),
      ...(misses === undefined ? {} : { missed: misses }),
      ...(queued.full === true ? { full: true as const } : {}),
      ...(queued.asked === true ? { asked: true as const } : {}),
      ...(queued.manual === true ? { manual: true as const } : {}),
      ...(queued.pick === true ? { pick: true as const } : {}),
      ...(queued.trigger === undefined ? {} : { trigger: queued.trigger }),
      ...(queued.manual === true && spent !== undefined ? { spent } : {}),
    } satisfies Queued);
    this.#host.wakeAt(at);
  }

  /** The zone a connection reported since the object woke, else the one the feed kept sealed with its state, else UTC. */
  #zoneOf(state: FeedState): string | undefined {
    return this.#host.zone() ?? state.zone;
  }

  #queued(): Queued | undefined {
    const held: unknown = this.#host.storage.kv.get(RUN_KEY);
    if (typeof held !== "object" || held === null) {
      return undefined;
    }
    const { kind, at, attempts } = held as Partial<Queued>;
    return (kind === "daily" || kind === "refresh" || kind === "brief") && typeof at === "number" && typeof attempts === "number"
      ? { kind, at, attempts, ...flagsOf(held as Partial<Queued>) }
      : undefined;
  }

  /** The pool could not give a pick when the run came to be made: it was written as an edition after all, so it counts as one of the day's runs and spends the day's money. */
  async #becameEdition(queued: Queued, kind: RunKind = queued.kind): Promise<void> {
    // The day's count first, the queue after: a restart between the two can only over-count the day's runs, never give an edition for free.
    // A pull is not one of the day's five, but the day's first run is, whoever asked for it.
    await this.#host.serialize(() =>
      this.#host.feed.updateState(
        (state) => ({ ...state, refreshesToday: state.refreshesToday + (queued.manual !== true || state.refreshesToday === 0 ? 1 : 0) }),
        new Date(this.#host.now()).toISOString(),
      ),
    );
    const { pick: _pick, before: _before, ...rest } = queued;
    this.#host.storage.kv.put(RUN_KEY, { ...rest, kind, attempts: queued.attempts + 1 } satisfies Queued);
  }

  /** Whether a run was asked for by a saved brief (a pull is asked for and manual; an open and what a chat learned are not asked for). */
  #isBrief(queued: Queued): boolean {
    return queued.asked === true && queued.manual !== true;
  }

  /** The short edition a saved brief the pool could not answer becomes: allowed as a brief edit always was (it has no gap; the day's runs and money hold). */
  async #briefAllowed(): Promise<boolean> {
    const now = this.#host.now();
    const held = (await this.#host.serialize(() => this.#host.feed.state())) ?? newFeedState(new Date(now).toISOString());
    return runDue(held, { now: new Date(now).toISOString(), localDate: localDate(now, this.#zoneOf(held)), trigger: "brief", policy: this.#policy() }).run;
  }

  /**
   * The edition a pick turns into when the pool could not give one: only if an edition would have been allowed, as it was not asked for as one. The day's
   * five runs and money hold, an open still waits for the edition's gaps (counted from the run before the pick), and a pull's own room and Sparks are checked.
   */
  async #editionAllowed(queued: Queued): Promise<boolean> {
    const now = this.#host.now();
    if (queued.manual === true) {
      return this.#host.spendLimit?.() === undefined && this.#policy().pullDayCapUsd - this.#pullMoney(now) >= PULL_ROOM_MIN_USD;
    }
    const held = (await this.#host.serialize(() => this.#host.feed.state())) ?? newFeedState(new Date(now).toISOString());
    // A feed with nothing in it is not "up to date" (as in `#due`): no gap from the run before holds it.
    const empty = (await this.#host.feed.list({ limit: 1 })).length === 0;
    const { lastStartedAt: _, ...ungapped } = held;
    const before = empty || queued.before === undefined ? {} : { lastStartedAt: queued.before };
    return runDue(
      { ...ungapped, ...before },
      {
        now: new Date(now).toISOString(),
        localDate: localDate(now, this.#zoneOf(held)),
        trigger: "open",
        full: true,
        keptAt: this.#keptAt(),
        policy: this.#policy(),
      },
    ).run;
  }

  /**
   * What a pick leads to. `picked`: its report stands (it kept posts, or a pull found nothing new). Otherwise it is no pick and the person is given an
   * edition if one is allowed: `edition` writes it now, `wait` puts it back for when their work is done, `held` ends the run.
   * A pick the pool could not give (it did not answer, or held too few stories) is no pick. A pull against a fresh pool that holds nothing this person has
   * not seen is a pick that ended there: it says so at once, and no model is asked (a feed with no post in it is never "up to date", rule 330). An open
   * that wrote nothing still becomes an edition, as it always did.
   */
  async #afterPick(queued: Queued, picked: FeedReport | undefined): Promise<"picked" | "edition" | "wait" | "held"> {
    if (picked !== undefined && picked.written > 0) {
      return "picked";
    }
    if (queued.manual === true && picked?.ended === "done" && picked.planned === 0 && (await this.#host.feed.list({ limit: 1 })).length > 0) {
      return "picked";
    }
    const brief = this.#isBrief(queued);
    // A saved brief is the one ask the person is watching for: a pick that could not run or kept nothing is tried again after `PICK_RETRY_MS`, twice at most, before
    // the model writes the one-post edition. A pick with no pool to ask (`#pickMiss` unset) goes straight on, as it always did.
    const miss: PickMiss | undefined = picked === undefined ? this.#pickMiss : "wrote_none";
    if (brief && miss !== undefined) {
      this.#pickMiss = miss;
      const tried = queued.missed ?? 0;
      if (tried < PICK_RETRIES) {
        // put back like a pick that waits for the person's work, but after `PICK_RETRY_MS` and counted (`#missed`)
        this.#missed = tried + 1;
        return "wait";
      }
    }
    if (!(brief ? await this.#briefAllowed() : await this.#editionAllowed(queued))) {
      this.#log("feed.run", { outcome: "edition_held", kind: queued.kind });
      // no edition was allowed: when the pick could not look (no pool, no room, a model that failed) nothing was looked at, so this is no look that found nothing
      this.#unlooked = !looked(picked);
      return "held";
    }
    // While the person's work goes the run is put back as it is, still a pick: nothing of the day's runs is counted for an edition that did not start, and
    // the retry asks the pool again (cheap) before it writes anything.
    if (this.#host.busy()) {
      return "wait";
    }
    await this.#becameEdition(queued, brief ? "brief" : queued.kind);
    return "edition";
  }

  /** The pick of a queued run: a pull's is the person's own ask, a saved brief's is theirs too, and only an open's passes the gate again every time it is asked. */
  async #pickFor(queued: Queued, endsAt: number): Promise<FeedReport | undefined> {
    const manual = queued.manual === true;
    return this.#pick(queued.kind, endsAt, askedAtOf(queued), manual, !manual && !this.#isBrief(queued));
  }

  async #run(queued: Queued, endsAt: number): Promise<FeedReport> {
    const started = this.#host.now();
    let report: FeedReport = emptyReport(queued.kind);
    this.#pickMiss = undefined;
    this.#missed = undefined;
    this.#unlooked = false;
    try {
      await this.#host.languageAwaited?.();
      const picked = queued.pick === true ? await this.#pickFor(queued, endsAt) : undefined;
      const next = queued.pick === true ? await this.#afterPick(queued, picked) : "edition";
      if (next === "picked" && picked !== undefined) {
        report = picked;
      } else if (next === "wait") {
        // The pick became an edition while the person's own work is going (or a saved brief's pick missed and is to be tried again): it waits, and no planner call is made.
        this.#waited = true;
        report = { ...report, ended: "yielded" };
      } else if (next === "edition") {
        // a saved brief that became an edition is the short one it always was
        const kind = queued.pick === true && this.#isBrief(queued) ? "brief" : queued.kind;
        report = await this.#edition(kind, endsAt, queued.full === true && kind === "refresh", queued.manual === true, askedAtOf(queued));
      }
      if (report.written > 0) {
        this.#host.storage.kv.put(KEPT_KEY, new Date(this.#host.now()).toISOString());
        this.#host.storage.kv.delete(ANSWERED_KEY);
      }
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      report = { ...report, ended: "thrown" };
    }
    this.#log("feed.run", {
      outcome: report.ended,
      kind: report.kind,
      ...(queued.trigger === undefined ? {} : { trigger: queued.trigger }),
      ...this.#missFields(queued),
      planned: report.planned,
      queries_refused: report.queriesRefused,
      written: report.written,
      pictures: report.pictures,
      cards: report.cards,
      cards_left_out: report.cardsLeftOut,
      cost_micro_usd: microUsd(report.costUsd),
      ...Object.fromEntries(Object.entries(report.skips).map(([why, count]) => [`skip_${why}`, count])),
      dropped: report.dropped,
      searches: report.searches,
      reads: report.reads,
      steps: report.steps,
      cost_usd: report.costUsd,
      duration_ms: this.#host.now() - started,
      ...Object.fromEntries(Object.entries(report.read).map(([end, count]) => [`reader_${end}`, count])),
    });
    this.#host.changed([]);
    return report;
  }

  /** What the log says of a pick that missed: why, and how many misses the saved brief has had with this one. */
  #missFields(queued: Queued): { readonly pick_miss?: PickMiss; readonly pick_misses?: number } {
    return this.#pickMiss === undefined ? {} : { pick_miss: this.#pickMiss, pick_misses: (queued.missed ?? 0) + 1 };
  }

  /** The planner's call, once more with room for more when it ended cut off with no plan (a reasoning model that thought past its allowance): no plan, no edition. */
  async #plannerReply(
    model: ToolModel,
    messages: Message[],
    budget: FeedBudget,
    signal: AbortSignal,
    endsAt: number,
    onText: (text: string) => void,
  ): Promise<AssistantMessage> {
    // Only the first try is read as it is written: a second one, after a reply cut off, starts nothing.
    let reply = await model(messages, { maxTokens: PLANNER_TOKENS, signal, onText });
    budget.plan(reply.usage.cost.total);
    await this.#book(budget);
    // Only with the time for the readers still left after it.
    if (reply.stopReason === "length" && !signal.aborted && !this.#host.busy() && budget.canPlan() && endsAt - this.#host.now() >= 2 * TOPIC_ROOM_MS) {
      reply = await model(messages, { maxTokens: 2 * PLANNER_TOKENS, signal });
      budget.plan(reply.usage.cost.total);
      await this.#book(budget);
    }
    return reply;
  }

  /** The most pictures a post gets: one where the edition is written from news (the post's face), as many as the pictures module allows otherwise. */
  #pictureMax(): number | undefined {
    return this.#host.news === undefined ? undefined : 1;
  }

  /** The items to plan for an edition of `posts`: one over for the readers, and spares for a news edition, where a topic whose stories the person has had gives none. */
  #planItems(posts: number): number {
    return Math.min(PLAN_ITEMS_MAX, posts + (this.#host.news === undefined ? 1 : NEWS_SPARE_ITEMS));
  }

  async #edition(kind: RunKind, endsAt: number, full: boolean, manual: boolean, askedAt: number): Promise<FeedReport> {
    const model = this.#host.model();
    const report = emptyReport(kind);
    if (model === undefined) {
      return { ...report, ended: "no_model" };
    }
    const now = new Date(this.#host.now()).toISOString();
    const memory = await this.#host.serialize(() => this.#memory(now));
    const today = localDate(this.#host.now(), this.#zoneOf(memory.state));
    const { budget, startUsd } = runBudget(
      { kind, full, manual, carried: this.#queued()?.spent ?? 0, room: this.#policy().pullDayCapUsd - this.#pullMoney(this.#host.now()) },
      memory,
      this.#policy(),
    );
    const tracker = new SiteImageTracker();
    const pictures = new Pictures(
      {
        fetch: this.#host.pictureFetch ?? this.#host.fetch,
        images: this.#host.images,
        log: this.#log,
        ready: this.#host.ready,
        callMs: this.#host.imageCallMs,
        book: this.#host.bookPicture,
        judge: this.#host.judge,
      },
      budget,
      tracker,
    );
    const kept: FeedPost[] = [];
    const stored = { count: 0 };
    const meter = spendMeter();
    const controller = new AbortController();
    this.#controller = controller;
    const abort = setTimeout(() => controller.abort(), Math.max(0, endsAt - this.#host.now()));
    // The person's own turn or run comes first: when one is waiting, the call going stops at once and the run ends with the posts it has, or,
    // with none, is queued again for when their work is done.
    let gaveWay = false;
    const watch = setInterval(() => {
      if (this.#host.busy()) {
        gaveWay = true;
        controller.abort();
      }
    }, WATCH_MS);
    const opening = new Opening();
    try {
      // The planner: the only call that sees memory, and it has no tools.
      const edition = full ? EDITION_WORD.daily : EDITION_WORD[kind];
      const gathered = gatherCounted({
        brief: memory.state.brief.text,
        interests: memory.interests,
        home: memory.home,
        taste: renderTaste(memory.state.taste),
        lately: memory.lately,
        said: memory.said,
        profile: memory.profile,
        facts: memory.facts,
        covered: memory.covered,
        recent: memory.recent,
        today,
      });
      const asked = `${gathered.text}\n<edition>\n${JSON.stringify({ kind: edition, items: this.#planItems(budget.limits.posts) })}\n</edition>`;
      const messages: Message[] = [
        { role: "system", content: PLANNER_INSTRUCTION, timestamp: this.#host.now() },
        { role: "user", content: asked, timestamp: this.#host.now() },
      ];
      if (!budget.canPlan()) {
        return { ...report, ended: "spent" };
      }
      if (!this.#host.ready()) {
        return { ...report, ended: "locked" };
      }
      this.#noteShown(kind, today, gathered.counts);
      const run: ReadRun = {
        kind,
        memory,
        budget,
        meter,
        model,
        signal: controller.signal,
        endsAt,
        today: localDate(this.#host.now(), this.#zoneOf(memory.state)),
        search: this.#host.search(meter),
        tally: newReadings(),
        planWriting: true,
      };
      // The first topic is started the moment the planner has written it, while it is still writing the others.
      const planCtx = {
        pageIds: memory.interests.map((each) => each.pageId),
        city: memory.home.city,
        knowsPerson: knowsPerson(gathered.counts),
        weights: new Map(memory.interests.map((each) => [each.pageId, weightOf(each.importance)] as const)),
        used: memory.used,
      };
      const reply = await this.#plannerReply(model, messages, budget, controller.signal, endsAt, (written) => {
        // With a news search no topic is read early: the whole edition is written in one pass from the stories (./feed-news.ts).
        if (opening.decided || this.#host.news !== undefined) {
          return;
        }
        try {
          const [first] = plannedSoFar(written, planCtx);
          if (first === undefined) {
            return;
          }
          opening.settle();
          // A person the planner knows has their own topics first and general news last: a general topic written first may not stay first. One on a subject
          // the latest posts rest on goes behind the rest in the plan, so it is not started early either.
          if (!(planCtx.knowsPerson && first.scope === "general") && !isTired(first, planCtx.used) && !passedOver(first, planCtx.weights)) {
            opening.reading = this.#startReading(first, run, true);
          }
        } catch (error) {
          // A hint that failed costs the head start alone: the plan itself is read when it ends.
          opening.settle();
          this.#host.failed(error);
        }
      });
      // The planner's money is counted now: nothing is spoken for any more.
      run.planWriting = false;
      const text = reply.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
      const plan = reply.stopReason === "stop" ? parsePlan(text, planCtx) : undefined;
      if (plan === undefined || !plan.ok) {
        // The planner's call was the one the person's work cut off: nothing is wrong with the plan, and the run is put back.
        return {
          ...report,
          ended: gaveWay || this.#host.busy() ? "yielded" : "no_plan",
          steps: budget.state.steps,
          costUsd: budget.state.spentUsd - startUsd,
        };
      }
      this.#noteShown(kind, today, gathered.counts, plan.items.filter((item) => item.scope === "yours").length);
      const day = localDate(this.#host.now(), this.#zoneOf(memory.state));
      const keeping: Keeping = {
        now,
        total: plan.items.length,
        edition: { id: editionId(day, manual, askedAt, memory.state.refreshesToday), kind, localDate: day },
        history: { seen: memory.seen, titles: memory.titles },
        pictures,
        signal: controller.signal,
        accepted: [],
        kept,
        pending: [],
        stored,
        repeats: 0,
        refused: 0,
        pictureMax: this.#pictureMax(),
      };
      const readings = await this.#write(plan.items, { run, opening, tracker, keeping, gaveWay: () => gaveWay });
      await this.#addPictures(keeping);
      await this.#host.serialize(() => this.#host.feed.prune(this.#host.now()));
      return {
        ...report,
        ended: endOf(budget, kept.length === 0 && (gaveWay || readings.gaveWay)),
        planned: plan.items.length,
        queriesRefused: readings.refused,
        read: readings.read,
        written: kept.length,
        pictures: stored.count,
        cards: kept.filter((post) => post.card !== undefined).length,
        cardsLeftOut: readings.cardsLeftOut,
        skips: readings.skips,
        dropped: readings.dropped + keeping.repeats + keeping.refused,
        searches: budget.state.searches,
        reads: budget.state.reads,
        steps: budget.state.steps,
        costUsd: budget.state.spentUsd - startUsd,
      };
    } finally {
      clearTimeout(abort);
      clearInterval(watch);
      this.#controller = undefined;
      // A topic started early that no plan came to use is stopped, and has ended before the money is booked.
      await opening.drop((each) => this.#discard(each));
      // The money is booked whatever happened: a run that threw or was cut off has still spent it.
      await this.#settle(budget, now, kept);
    }
  }

  /** Writes the stories the model chose as posts, in its order: one the post checks refuse is replaced by the next, up to `CHOOSE_MAX` kept. */
  async #keepChosen(chosen: readonly Chosen[], kind: RunKind, keeping: Keeping): Promise<number> {
    let refused = 0;
    for (const each of chosen) {
      if (keeping.kept.length >= CHOOSE_MAX) {
        break;
      }
      const candidate = await chosenPost(each, kind);
      if (candidate === undefined) {
        refused += 1;
        continue;
      }
      await this.#keepOne(candidate, keeping.kept.length, keeping);
    }
    return refused;
  }

  /** The pool's stories of the last day and a half, or undefined when it cannot be asked, is slow, or holds too few for a choice now. */
  async #stories(pool: PoolReader, now: number): Promise<PoolCandidate[] | "stories_slow" | "stories_low"> {
    try {
      const found = await within(pool.candidates(now - CHOOSE_WINDOW_MS, CHOOSE_STORIES + 40), POOL_STORIES_MS);
      return found.length >= CHOOSE_MIN_STORIES ? found : "stories_low";
    } catch (error) {
      this.#host.failed(error);
      return "stories_slow";
    }
  }

  /**
   * The daily choice: the run an open, a saved brief or a pull is when the shared pool holds the news. One call of the model is shown who the person is (their
   * brief, what they follow, what is going on in their life), the headlines they were already given, and the pool's recent stories; it answers which to show,
   * best first, and why. Each choice is written as a post from the story (its headline, what the best publisher said, its pages as the sources), checked and kept
   * as any post is. Nothing else decides what is shown (./feed-choose.ts).
   */
  async #pick(kind: RunKind, endsAt: number, askedAt: number, manual: boolean, gated: boolean): Promise<FeedReport | undefined> {
    const report = emptyReport(kind);
    const asked = await this.#storiesToPick();
    if (asked === undefined) {
      return undefined;
    }
    const { model, stories } = asked;
    const began = this.#host.now();
    const now = new Date(began).toISOString();
    const memory = await this.#host.serialize(() => this.#memory(now));
    // a pick's pictures are held to money over the day, not to the day's stored count: refused pictures that were paid for count too
    const paidBefore = this.#pictureMoney(began);
    const budget = this.#pickBudget(began, memory, paidBefore, { manual, gated });
    if (budget === undefined) {
      return undefined;
    }
    const controller = new AbortController();
    this.#controller = controller;
    const abort = setTimeout(() => controller.abort(), Math.max(0, endsAt - began));
    const kept: FeedPost[] = [];
    const stored = { count: 0 };
    const tracker = new SiteImageTracker();
    const pictures = new Pictures(
      {
        fetch: this.#host.pictureFetch ?? this.#host.fetch,
        // a person over their Sparks is given no picture: a picture is paid, and a pick is the one run that is not refused up front for it
        images: this.#host.spendLimit?.() === undefined ? this.#host.images : undefined,
        log: this.#log,
        ready: this.#host.ready,
        callMs: this.#host.imageCallMs,
        book: this.#host.bookPicture,
        // a pick calls no picture judge: a picture passes on the cheap checks alone
        judge: undefined,
      },
      budget,
      tracker,
    );
    try {
      const { offered, chosen, usage } = await this.#offerAndChoose(model, stories, memory, began, budget, controller.signal);
      const day = localDate(began, this.#zoneOf(memory.state));
      this.#bookAnswer(offered.byId.size > 0, chosen !== undefined, day);
      const keeping: Keeping = {
        now,
        total: Math.min(chosen?.length ?? 0, CHOOSE_MAX),
        edition: { id: editionId(day, true, askedAt, memory.state.refreshesToday), kind, localDate: day },
        history: { seen: memory.seen, titles: memory.titles },
        pictures,
        signal: controller.signal,
        accepted: [],
        kept,
        pending: [],
        stored,
        repeats: 0,
        refused: 0,
        pictureMax: 1,
        light: true,
      };
      const refused = chosen === undefined ? 0 : await this.#keepChosen(chosen, kind, keeping);
      this.#log("feed.pick", {
        candidates: stories.length,
        offered: offered.byId.size,
        chosen: chosen?.length ?? 0,
        kept: kept.length,
        refused,
        asked: chosen !== undefined || offered.byId.size === 0 ? "ok" : "failed",
        input_tokens: usage.input,
        output_tokens: usage.output,
        duration_ms: this.#host.now() - began,
      });
      const offeredPictures = keeping.pending.filter((each) => each.pages.some((page) => page.candidates.length > 0)).length;
      await this.#addPictures(keeping);
      // content-free: how many of the kept posts had a picture offered, whether the person's pictures were on, and how many were made
      this.#log("feed.pictured", {
        offered: offeredPictures,
        kept: kept.length,
        made: stored.count,
        engine: pictures.available,
        picture_usd: Math.round((budget.pictureUsd - paidBefore) * 1e6) / 1e6,
      });
      await this.#host.serialize(() => this.#host.feed.prune(this.#host.now()));
      // a call that failed or an answer that was no choice is a pick that missed (the saved brief's retries, then the edition); an answer of no stories at all is a pick that found nothing new
      if (chosen === undefined && offered.byId.size > 0) {
        this.#pickMiss = "wrote_none";
        return undefined;
      }
      return {
        ...report,
        ended: "done",
        planned: Math.min(chosen?.length ?? 0, CHOOSE_MAX),
        written: kept.length,
        pictures: stored.count,
        dropped: keeping.repeats + keeping.refused + refused,
        costUsd: budget.state.spentUsd,
      };
    } finally {
      clearTimeout(abort);
      this.#controller = undefined;
      this.#bookPictureMoney(began, budget.pictureUsd - paidBefore);
      if (!manual) {
        this.#bookPickMoney(began, budget.state.spentUsd);
      }
      // What was seen is booked whatever happened, and none of it is the day's money (a pick is not one of its runs).
      await this.#settle(budget, now, kept);
    }
  }

  /** The stories offered to the model (none a page the person was shown) and what it chose, with the guard that drops a page they already have. */
  async #offerAndChoose(
    model: ToolModel,
    stories: readonly PoolCandidate[],
    memory: Memory,
    began: number,
    budget: FeedBudget,
    signal: AbortSignal,
  ): Promise<{
    readonly offered: Offered;
    readonly chosen: Chosen[] | undefined;
    readonly usage: { readonly input: number; readonly output: number };
  }> {
    const seenUrls = new Set(memory.seen.urls.map(({ key }) => key));
    const pageKeys = new Map<string, readonly string[]>();
    for (const story of stories) {
      pageKeys.set(story.cluster, await Promise.all(story.links.map((link) => urlKey(link.url))));
    }
    // the one guard code keeps: a page the person was already shown is not offered, and not taken if the model names it
    const had = (story: PoolCandidate): boolean => (pageKeys.get(story.cluster) ?? []).some((key) => seenUrls.has(key));
    // the headlines the person has had (every edition of the last days, today's included): a story that tells one of those events is not offered either
    const shown = this.#shownTitles(memory, began);
    const offered = offer(stories, began, had, { shown, follows: memory.interests.map((each) => each.name) });
    if (offered.byId.size === 0) {
      return { offered, chosen: undefined, usage: { input: 0, output: 0 } };
    }
    const answered = await this.#choose(model, memory, offered, shown, localDate(began, this.#zoneOf(memory.state)), budget, signal);
    const chosen = answered.chosen === undefined ? undefined : readChoice(answered.text, offered, CHOOSE_MAX + CHOOSE_SPARE, had, shown);
    if (chosen !== undefined) {
      this.#bookKnows(memory);
    }
    return { offered, chosen, usage: answered.usage };
  }

  /** Whether the pick knew anything of the person, kept for the wire as a flag and no word (see `FEED_KNOWS_KEY`). */
  #bookKnows(memory: Memory): void {
    if (memory.interests.length + memory.facts.length > 0) {
      this.#host.storage.kv.put(FEED_KNOWS_KEY, true);
    } else {
      this.#host.storage.kv.delete(FEED_KNOWS_KEY);
    }
  }

  /** The headlines of the posts the person was given in the last days, newest first. */
  #shownTitles(memory: Memory, began: number): string[] {
    return memory.titles
      .filter(({ at }) => Date.parse(at) >= began - RECENT_DAYS * DAY_MS)
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
      .map(({ title }) => title);
  }

  /**
   * The choice's one call, and one more when it failed or came back unreadable (in a larger room, with the provider that failed left out). The text sent holds the
   * person's brief and what they follow, as the planner's does, and public headlines. Returns the model's words, and `chosen` set when a call answered.
   */
  async #choose(
    model: ToolModel,
    memory: Memory,
    offered: Offered,
    shown: readonly string[],
    today: string,
    budget: FeedBudget,
    signal: AbortSignal,
  ): Promise<{ readonly chosen: true | undefined; readonly text: string; readonly usage: { readonly input: number; readonly output: number } }> {
    const place = placeOfChoice(this.#host.choiceKnowsPlace, memory.home.city);
    const content = chooseMessage(
      {
        brief: memory.state.brief.text,
        profile: memory.profile,
        knows: [...memory.interests.map((each) => each.name), ...memory.facts.map((fact) => fact.text)],
        lately: memory.lately,
        said: memory.said,
        shown,
        liked: ratedLines(memory.state.taste, "liked"),
        disliked: ratedLines(memory.state.taste, "disliked"),
        ...place.who,
      },
      offered,
      today,
    );
    for (let tries = 1; tries <= 2; tries += 1) {
      if (signal.aborted || (tries > 1 && budget.capReached())) {
        break;
      }
      try {
        const reply = await model(
          [
            { role: "system", content: place.instruction, timestamp: this.#host.now() },
            { role: "user", content, timestamp: this.#host.now() },
          ],
          {
            maxTokens: tries > 1 ? CHOOSE_RETRY_TOKENS : CHOOSE_TOKENS,
            signal: AbortSignal.any([signal, AbortSignal.timeout(CHOICE_MS)]),
            ...(tries > 1 ? { retry: true as const } : {}),
          },
        );
        budget.charge(reply.usage.cost.total);
        const text = reply.stopReason === "stop" ? reply.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("") : "";
        if (readChoice(text, offered, CHOOSE_MAX + CHOOSE_SPARE, undefined, shown) !== undefined) {
          return { chosen: true, text, usage: { input: reply.usage.input, output: reply.usage.output } };
        }
      } catch {
        // a call that failed says nothing of the person: it is tried once more, then the pick has missed
      }
    }
    return { chosen: undefined, text: "", usage: { input: 0, output: 0 } };
  }

  /**
   * Writes the plan: with a news search the whole edition is written in one pass from the stories it returns (./feed-news.ts); without one, or when it
   * gave nothing, one reader per topic.
   */
  async #write(
    items: readonly PlanItem[],
    ctx: { readonly run: ReadRun; readonly opening: Opening; readonly tracker: SiteImageTracker; readonly keeping: Keeping; readonly gaveWay: () => boolean },
  ): Promise<Readings> {
    const { run, opening, tracker, keeping } = ctx;
    const news = this.#host.news;
    const fromNews = news === undefined ? undefined : await this.#fromNews(items, { run, news, keeping, gaveWay: ctx.gaveWay });
    return fromNews ?? (await this.#readers(items, run, opening, tracker, (candidate, index) => this.#keepOne(candidate, index, keeping)));
  }

  /**
   * The edition from news items (./feed-news.ts): the readings it came to, or undefined when the news search gave nothing and the readers
   * should have the plan. Cut off by the person's own work or the slice, it ends with the posts kept so far.
   */
  async #fromNews(
    items: readonly PlanItem[],
    ctx: { readonly run: ReadRun; readonly news: NewsSearch; readonly keeping: Keeping; readonly gaveWay: () => boolean },
  ): Promise<Readings | undefined> {
    const { run, news, keeping } = ctx;
    const tally = run.tally;
    try {
      const done = await writeFromNews({
        items,
        news,
        model: run.model,
        fetch: this.#host.fetch,
        query: run.memory.query,
        budget: run.budget,
        brief: run.memory.state.brief.text,
        recent: run.memory.recent,
        earlier: this.#lastWeek(keeping, run.memory),
        past: run.memory.past.filter(({ at }) => at >= Date.parse(keeping.now) - 7 * 86_400_000),
        meaning: this.#meaning(run.budget),
        seenUrls: new Set(keeping.history.seen.urls.map(({ key }) => key)),
        fill: {
          interests: run.memory.interests,
          used: new Set(items.flatMap((item) => item.basis.flatMap((each) => (each.kind === "interest" ? [each.page] : [])))),
          city: run.memory.home.city,
          planned: items,
        },
        today: run.today,
        now: () => this.#host.now(),
        kind: run.kind,
        signal: run.signal,
        fee: (usd) => this.#host.bookNews?.(usd),
        book: () => this.#book(run.budget),
        tally,
        keep: (candidate, index) => this.#keepOne({ ...candidate, card: undefined }, index, keeping),
      });
      if (done !== undefined) {
        // content-free counts, for the one log line that says why an edition came out the size it did
        this.#log("feed.news", {
          searches: done.asked,
          items: done.items,
          stories: done.stories,
          repeats: done.repeats,
          refusedStories: done.refusedStories,
          drafted: done.drafted,
          themed: done.themed,
          rescued: done.rescued,
          alike: done.alike,
          weak: done.weak,
          fills: done.fills,
        });
      }
      return done === undefined ? undefined : tally;
    } catch (error) {
      // The call the person's work (or the slice) cut off is no failure; any other ends the run with what it has, as a reader that throws does.
      if (run.signal.aborted) {
        tally.gaveWay ||= ctx.gaveWay();
        return tally;
      }
      throw error;
    }
  }

  /**
   * Texts to vectors through the host's embedder, charged to the run: a text already turned is not sent again while this object is awake (the person's
   * own posts, mostly). Undefined without an embedder; a call that fails or that the run's money can't cover answers undefined.
   */
  #meaning(budget: FeedBudget): Meaning | undefined {
    const embed = this.#host.embed;
    if (embed === undefined) {
      return undefined;
    }
    return async (texts, signal) => {
      try {
        if (!(await this.#turn(embed, budget, texts, signal))) {
          return undefined;
        }
      } catch {
        // the check goes by words alone this time; the embedder's error says nothing of the texts
        return undefined;
      }
      const vectors = texts.map((text) => this.#vectors.get(text));
      for (const text of [...this.#vectors.keys()].slice(0, Math.max(0, this.#vectors.size - VECTORS_HELD))) {
        this.#vectors.delete(text);
      }
      return vectors.every((vector) => vector !== undefined) ? vectors : undefined;
    };
  }

  /** Turns the texts not yet held, a batch a call, while the run's money lasts; false when it ran out first. */
  async #turn(embed: Embedder, budget: FeedBudget, texts: readonly string[], signal: AbortSignal): Promise<boolean> {
    const missing = [...new Set(texts.filter((text) => text !== "" && !this.#vectors.has(text)))];
    for (let at = 0; at < missing.length; at += EMBED_BATCH) {
      if (budget.capReached()) {
        return false;
      }
      const batch = missing.slice(at, at + EMBED_BATCH);
      const done = await embed.embed(batch, signal);
      budget.charge(done.costUsd);
      for (const [index, text] of batch.entries()) {
        const vector = done.vectors[index];
        if (vector !== undefined) {
          this.#vectors.set(text, vector);
        }
      }
    }
    return true;
  }

  /** The headlines of the posts the person had in the last week, and their latest ones: what a new story is compared with to see whether it is an event they have had. */
  #lastWeek(keeping: Keeping, memory: Memory): string[] {
    const since = Date.parse(keeping.now) - 7 * 86_400_000;
    return [...memory.recent.map(({ title }) => title), ...keeping.history.titles.filter(({ at }) => Date.parse(at) >= since).map(({ title }) => title)];
  }

  /**
   * Whether a topic may be started now: `gave_way` when the person's own work is waiting, `no` when the run has no room for another post, step or
   * topic. `early` is a topic started while the planner is still writing: its step and its money are not counted yet and are spoken for.
   */
  #mayRead(run: ReadRun, early: boolean): "yes" | "gave_way" | "no" {
    if (this.#host.busy()) {
      return "gave_way";
    }
    const { budget, endsAt, signal } = run;
    const reserve = early ? 1 : 0;
    return budget.canPost() &&
      budget.canStep(early ? PLANNER_RESERVE_USD : 0) &&
      budget.limits.steps - budget.state.steps - reserve > 0 &&
      this.#host.now() <= endsAt - TOPIC_ROOM_MS &&
      !signal.aborted &&
      this.#host.ready()
      ? "yes"
      : "no";
  }

  /** The reader for one plan item whose queries have passed their check, going now; its result is awaited by whoever uses it. */
  #startReading(item: PlanItem, run: ReadRun, early = false): Reading | undefined {
    const queries = item.queries.flatMap((query) => {
      const checked = queryCheck(query, run.memory.query);
      return checked.ok ? [checked.query] : [];
    });
    if (queries.length === 0 || this.#mayRead(run, early) !== "yes") {
      return undefined;
    }
    const { budget, memory, meter, tally } = run;
    const planned: PlanItem = { ...item, queries };
    const log = newReadLog();
    let searching = 0;
    // A topic started while the planner is still writing leaves the planner's money out of its steps and searches until it is counted.
    const spokenFor = (): number => (early && run.planWriting ? PLANNER_RESERVE_USD : 0);
    const tools = readerTools(
      {
        search: run.search,
        fetch: this.#host.fetch,
        query: memory.query,
        planned: queries,
        refused: () => {
          tally.refused += 1;
        },
        settle: () => {
          searching -= 1;
          budget.search(meter.take());
        },
        // The searches of one reply go out together and are booked as each ends: each one out is money spoken for.
        maySearch: () => {
          const may = budget.canSearch(searching * SEARCH_RESERVE_USD + spokenFor());
          searching += may ? 1 : 0;
          return may;
        },
      },
      log,
    );
    // Its own signal, so a topic the plan does not come to use can be stopped alone.
    const own = new AbortController();
    run.signal.addEventListener("abort", () => own.abort(), { once: true });
    const result = runReader({
      model: run.model,
      system: READER_INSTRUCTION,
      user: readerMessage(planned, memory.state.brief.text, run.today),
      declarations: READER_TOOLS,
      tools,
      limits: {
        steps: Math.min(READER_STEPS, budget.limits.steps - budget.state.steps - (early ? 1 : 0)),
        searches: Math.max(0, budget.limits.searches - budget.state.searches),
        reads: Math.min(READER_READS, Math.max(0, budget.limits.reads - budget.state.reads)),
      },
      budget: { mayStep: () => budget.canStep(spokenFor()), charge: (usd) => budget.step(usd) },
      signal: own.signal,
      now: () => this.#host.now(),
    });
    // What ends it while nobody has stopped it is a real failure; one that comes after a stop is the stop.
    let failure: { readonly error: unknown } | undefined;
    let ended = false;
    result.then(
      () => {
        ended = true;
      },
      (error: unknown) => {
        ended = true;
        failure = own.signal.aborted ? undefined : { error };
      },
    );
    return { from: item, queries, log, tools, result, stop: () => own.abort(), ended: () => ended, failure: () => failure };
  }

  /** The item with its own queries checked, once, here; the reader may search these and nothing else. */
  #checked(planned: PlanItem, run: ReadRun): PlanItem {
    const queries = planned.queries.flatMap((query) => {
      const checked = queryCheck(query, run.memory.query);
      if (!checked.ok) {
        run.tally.refused += 1;
      }
      return checked.ok ? [checked.query] : [];
    });
    return { ...planned, queries };
  }

  /** The reader, once for each topic of the plan until the posts are written, the budget or the slice is used up. */
  async #readers(
    items: readonly PlanItem[],
    run: ReadRun,
    opening: Opening,
    tracker: SiteImageTracker,
    keep: (candidate: Candidate, index: number) => Promise<boolean>,
  ): Promise<Readings> {
    for (const [position, planned] of items.entries()) {
      const item = this.#checked(planned, run);
      const { queries } = item;
      // The topic started while the plan was still being written, when the plan came to keep it as its first; else it is stopped now.
      const early = position === 0 ? await opening.take(queries.length === 0 ? undefined : planned, (each) => this.#discard(each)) : undefined;
      if (queries.length === 0) {
        continue;
      }
      if (!(await this.#roomFor(early, run))) {
        break;
      }
      const reading = early ?? this.#startReading(item, run);
      if (reading === undefined) {
        break;
      }
      await this.#finishReading(reading, { item, position }, run, tracker, keep);
    }
    return run.tally;
  }

  /** Whether the next topic may go on; when not, an early reading is let go. A topic that has already ended has its post: only one still reading gives way. */
  async #roomFor(early: Reading | undefined, run: ReadRun): Promise<boolean> {
    const may = early?.ended() ? "yes" : this.#mayRead(run, false);
    if (may === "yes") {
      return true;
    }
    run.tally.gaveWay ||= may === "gave_way";
    if (early !== undefined) {
      await this.#discard(early);
    }
    return false;
  }

  /** A reading nobody will use: stopped and waited for, so nothing of it is left going; a failure of its own is reported, not lost. */
  async #discard(reading: Reading): Promise<void> {
    reading.stop();
    await reading.result.catch(() => undefined);
    const failure = reading.failure();
    if (failure !== undefined) {
      this.#host.failed(failure.error);
    }
  }

  /** What a reader came to: its pages counted, the money booked, and its post checked and kept. */
  async #finishReading(
    reading: Reading,
    where: { readonly item: PlanItem; readonly position: number },
    run: ReadRun,
    tracker: SiteImageTracker,
    keep: (candidate: Candidate, index: number) => Promise<boolean>,
  ): Promise<void> {
    const { budget, tally } = run;
    const result = await reading.result;
    budget.state.reads += result.reads;
    tally.read[result.end] += 1;
    // Every page read counts toward what is a site's default, cited or not.
    for (const seen of reading.log.images.values()) {
      await tracker.observe(seen.pageUrl, seen.candidates);
    }
    await this.#book(budget);
    await this.#afterReader(result, reading.tools.draft(), { ...where, log: reading.log, kind: run.kind }, budget, tally, keep);
  }

  /** What one finished reader came to: counted, and its post kept when it wrote one the checks let through. */
  async #afterReader(
    result: ReaderResult,
    draft: ReaderDraft | undefined,
    where: { readonly item: PlanItem; readonly log: ReadLog; readonly kind: RunKind; readonly position: number },
    budget: FeedBudget,
    tally: Readings,
    keep: (candidate: Candidate, index: number) => Promise<boolean>,
  ): Promise<void> {
    const skip = result.end === "skipped" ? result.skip : undefined;
    if (skip !== undefined && Object.hasOwn(tally.skips, skip)) {
      tally.skips[skip as FeedSkipReason] += 1;
    }
    if (result.end !== "wrote" || draft === undefined) {
      return;
    }
    const { item, log, kind, position } = where;
    const checked = await checkPost(postDraft(draft, item, resolveSources(draft.sources, log.pages).sources), kind);
    if (!checked.ok) {
      tally.dropped += 1;
      return;
    }
    // A card replaces a post's pictures, and a feed of cards is a feed of tables: a run keeps the card of its first post that has one.
    const card = draft.card === undefined || tally.cards >= CARDS_A_RUN_MAX ? undefined : cardOf(draft.card, checked.post.sources, log);
    budget.post();
    const kept = await keep({ post: checked.post, item, pages: postPages(checked.post, log), card }, position);
    tally.cards += kept && card !== undefined ? 1 : 0;
    tally.cardsLeftOut += draft.card !== undefined && !(kept && card !== undefined) ? 1 : 0;
  }

  /**
   * Keeps one written post the moment its reader is done, so the first post reaches the person while the others are still being researched.
   * A post goes when the person hasn't had its story, its pages or nearly its headline (the checks run over the run's earlier posts and this one
   * in the order written, so an earlier verdict never changes), then its pictures are made and it is written. `index` is the item's place in the
   * plan, which sets the post's time: the first item is the newest, so the posts show in the order they were planned.
   */
  async #keepOne(candidate: Candidate, index: number, keeping: Keeping): Promise<boolean> {
    const repeat =
      keeping.light === true
        ? candidate.post.urlKeys.some(
            (key) => keeping.history.seen.urls.some((seen) => seen.key === key) || keeping.accepted.some((each) => each.post.urlKeys.includes(key)),
          )
        : dropDuplicates(
            [...keeping.accepted, candidate].map((each) => ({ ...each, ...each.post })),
            keeping.history,
            keeping.now,
          ).kept.length <= keeping.accepted.length;
    if (repeat) {
      keeping.repeats += 1;
      return false;
    }
    keeping.accepted.push(candidate);
    const base = Date.parse(keeping.now);
    const post: FeedPost = {
      v: 2,
      id: newUlid(base),
      edition: keeping.edition,
      topic: candidate.post.topic,
      title: candidate.post.title,
      body: candidate.post.body,
      sources: [...candidate.post.sources],
      media: [],
      ...(candidate.card === undefined ? {} : { card: candidate.card }),
      ...(candidate.post.why === undefined ? {} : { why: { text: candidate.post.why.text, basis: [...candidate.post.why.basis] } }),
      storyKey: candidate.post.storyKey,
      urlKeys: [...candidate.post.urlKeys],
      createdAt: new Date(base + keeping.total - index).toISOString(),
    };
    const before = keeping.kept.length;
    try {
      await this.#host.serialize(async () => {
        try {
          await this.#host.feed.put(post);
        } catch (error) {
          // One post the record refuses costs that post alone, and is no repeat for the next; a locked store ends the run.
          if (!(error instanceof FeedRefused)) {
            throw error;
          }
          keeping.accepted.pop();
          keeping.refused += 1;
          return;
        }
        keeping.kept.push(post);
        // A post has a card or pictures, not both (rule 479): a card is the visual, and its post fetches no picture.
        if (candidate.card === undefined) {
          keeping.pending.push({ id: post.id, pages: candidate.pages });
        }
      });
    } finally {
      // Told as it is kept, also when the write threw: the devices must list again for it.
      this.#host.changed(keeping.kept.slice(before).map((each) => each.id));
    }
    const wrote = keeping.kept.length > before;
    if (wrote) {
      // content-free: how many posts the run has kept so far, so a log shows when the first and the last one reached the person
      this.#log("feed.kept", { place: index, kept: keeping.kept.length });
    }
    return wrote;
  }

  /**
   * The pictures of the posts kept, once every page of the run has been read: a logo that two pages of one site share is only known to be a
   * logo then. Each post is fetched for and changed where it stands, the post first and its pictures after it, so a person who opens the Feed
   * sees the words while the pictures are on their way. Best effort: a post without pictures is a post.
   */
  async #addPictures(keeping: Keeping): Promise<void> {
    for (const pending of keeping.pending) {
      if (keeping.signal.aborted || !this.#host.ready()) {
        return;
      }
      const made = await keeping.pictures.forPost(pending.pages, keeping.signal, keeping.pictureMax, storyOf(keeping, pending.id));
      if (made.length === 0) {
        continue;
      }
      let told = false;
      try {
        await this.#host.serialize(async () => {
          const held = await this.#host.feed.get(pending.id);
          if (held === undefined || held.deletedAt !== undefined) {
            return;
          }
          // The pictures are written before the post names them, so a post never names pictures that are not stored; a post refused takes them out again.
          const media = await this.#keepPictures(held, made, keeping.now);
          try {
            const changed =
              media.length === 0
                ? undefined
                : await this.#host.feed.update(pending.id, (post) => (post.deletedAt === undefined ? { ...post, media } : undefined));
            if (changed?.media.length !== media.length) {
              await this.#host.feed.removeMedia(pending.id);
              return;
            }
          } catch (error) {
            await this.#host.feed.removeMedia(pending.id);
            throw error;
          }
          keeping.stored.count += media.length;
          told = true;
        });
      } catch (error) {
        // A picture the record refuses costs that post's pictures alone; a locked store ends the run.
        if (!(error instanceof FeedRefused)) {
          throw error;
        }
        this.#log("image.refused", { reason: "store", count: 1 });
      } finally {
        if (told) {
          this.#host.changed([pending.id]);
        }
      }
    }
  }

  /**
   * Seals a post's pictures into the store and answers the references the post names them by (rule 479); a picture that can't be kept costs
   * itself only, a locked store ends the run. A reference's words are the post's headline and the site its page is on.
   */
  async #keepPictures(post: FeedPost, made: readonly MadePicture[], now: string): Promise<FeedMediaRef[]> {
    const refs: FeedMediaRef[] = [];
    const base = Date.parse(now);
    for (const picture of made) {
      const source = post.sources[picture.source];
      if (source === undefined) {
        continue;
      }
      const id = newUlid(base);
      try {
        await this.#host.feed.putMedia({ v: 1, id, post: post.id, type: "image/webp", bytes: picture.bytes, at: now });
        refs.push({ id, source: picture.source, w: picture.width, h: picture.height, alt: pictureAlt(post.title, source.url) });
      } catch (error) {
        if (error instanceof SealedStoreLocked) {
          throw error;
        }
        this.#log("image.refused", { reason: "store", count: 1 });
      }
    }
    return refs;
  }

  /** The day's spend and what was seen, kept with the state. */
  async #settle(budget: FeedBudget, now: string, posts: readonly FeedPost[]): Promise<void> {
    await this.#book(budget, (state) => {
      let seen = pruneSeen(state.seen, now);
      for (const post of posts) {
        seen = recordSeen(seen, post, now);
      }
      return { ...state, seen };
    });
  }

  /**
   * The day's spend so far, written into the state record while the keys are held: after the planner and after each topic, so that eviction
   * or a key drop loses at most the call going. Spend that cannot be written because the keys went is carried in memory to the next request.
   * `more` changes the state in the same write. A pull's own spend is not the day's (its budget counts from nothing under its own cap), so it is not written there.
   */
  async #book(budget: FeedBudget, more: (state: FeedState) => FeedState = (state) => state): Promise<void> {
    const now = new Date(this.#host.now()).toISOString();
    const queued = this.#queued();
    const days = queued?.manual !== true && queued?.pick !== true;
    if (queued !== undefined && queued.manual === true) {
      this.#host.storage.kv.put(RUN_KEY, { ...queued, spent: budget.state.spentUsd } satisfies Queued);
    }
    try {
      await this.#host.serialize(async () => {
        await this.#host.feed.updateState(
          (state) => ({ ...more(state), spentTodayUsd: days ? Math.max(state.spentTodayUsd, budget.state.spentUsd) : state.spentTodayUsd }),
          now,
        );
      });
    } catch (error) {
      // A thrown error here would hide the run's own.
      if (error instanceof SealedStoreLocked) {
        this.#owed = days ? Math.max(this.#owed, budget.state.spentUsd) : this.#owed;
      } else {
        this.#host.failed(error);
      }
    }
  }

  /** What the planner may know and the checks need, read in one step. */
  async #memory(now: string): Promise<Memory> {
    const state = (await this.#host.feed.state()) ?? { ...newFeedState(now), brief: { text: FEED_DEFAULT_BRIEF, edited: false, updatedAt: now } };
    const subjects = await this.#host.notes.subjects();
    const pages = await this.#host.pages.list({ limit: PAGES_READ });
    const counts = new Map(
      subjects
        .filter((subject) => INTEREST_KINDS.includes(subject.kind as PlanInterest["kind"]))
        .map((subject) => [`${subject.kind}/${subject.name.toLowerCase()}`, subject.notes]),
    );
    // What they work on and run (their organisation, projects, works) as well as what they follow, each with how much it matters: a feed that knew only
    // their tastes was a feed of tastes.
    const standing = (await this.#host.standing?.()) ?? { profile: [], facts: [] };
    const written: PlanInterest[] = pages.flatMap((page) => {
      const kind = INTEREST_KINDS.find((each) => page.address.startsWith(`${each}/`));
      const notes = counts.get(`${kind}/${page.title.toLowerCase()}`) ?? 0;
      return kind === undefined
        ? []
        : [
            {
              pageId: page.id,
              name: page.title,
              kind,
              importance: subjectImportance({ importance: page.importance, pinned: page.importanceBy === "you" }, kind, notes),
              lead: deriveArticle(page.article).summary,
              noteCount: notes,
              changedAt: new Date(page.at).toISOString(),
            },
          ];
    });
    // Their pages are checked as their facts are once the topics they leave out are known; until then only what they follow is shown, as it always was.
    const interests =
      standing.leaveOut === undefined
        ? planPages(
            written.filter((each) => each.kind === "interest"),
            [],
          )
        : planPages(written, standing.leaveOut);
    const personNames = [
      ...pages.filter((page) => page.address.startsWith("person/") && String(page.address) !== "person/you").map((page) => page.title),
      ...subjects.filter((subject) => subject.kind === "person" || subject.kind === "pet").map((subject) => subject.name),
      ...this.#host.ownName(),
    ];
    const places = pages.filter((page) => page.address.startsWith("place/"));
    const home = homeOf(pages, places);
    const said = (await this.#host.said?.()) ?? [];
    const posts = await this.#host.feed.list({ limit: HISTORY_TITLES, withDeleted: true, order: "time" });
    const recent = posts
      .slice(0, RECENT_TITLES)
      .reverse()
      .map((post) => ({ title: post.title, storyKey: post.storyKey }));
    // The run books what it saw at its end, and a run cut off before that has left posts: their stories and pages count as seen from the posts themselves.
    const seen = posts.reduce((each, post) => recordSeen(each, post, post.createdAt), state.seen);
    const lately = (await this.#host.lately?.()) ?? [];
    return {
      state,
      seen,
      pictures: await this.#host.feed.countMedia(Date.parse(now) - DAY_MS),
      interests,
      home,
      lately,
      said,
      profile: standing.profile,
      facts: standing.facts,
      used: pagesUsed(posts.filter((post) => post.deletedAt === undefined).slice(0, USED_POSTS)),
      covered: coveredTopics(
        posts
          .filter((post) => post.deletedAt === undefined)
          .slice(0, COVERED_POSTS)
          .map((post) => post.topic.label),
      ),
      recent,
      titles: posts.map((post) => ({ title: post.title, at: post.createdAt })),
      past: posts.map((post) => ({ text: `${post.title}. ${post.body}`, topic: post.topic.label, at: Date.parse(post.createdAt) })),
      query: {
        personNames,
        cities: [...places.map((page) => page.title), ...subjects.filter((subject) => subject.kind === "place").map((subject) => subject.name)],
        briefAsksLocal: asksLocal(state.brief.text),
        said,
        // What their brief, facts and Lately say of them reaches the planner too: none of it is lifted into a search (but the names in it, such as their company's, may be searched).
        lifted: [...standing.profile, ...standing.facts.map((fact) => fact.text), ...lately],
      },
    };
  }
}

/** A chosen story as a candidate post: checked as any post is, with the story's own picture offered on its first page. Undefined when the checks refuse it. */
async function chosenPost(chosen: Chosen, kind: RunKind): Promise<Candidate | undefined> {
  const { story } = chosen;
  const sources = story.links.map((link) => ({ url: link.url, title: link.title, site: siteOf(link.url) }));
  const label = labelOf(chosen);
  const why = whyOf(chosen);
  const draft = { title: story.title, body: story.description, topic: { label, icon: iconOf(story) }, why, storyKey: kebab(story.title), sources };
  const checked = await checkPost(draft, kind);
  if (!checked.ok) {
    return undefined;
  }
  const lead = story.image === undefined ? undefined : checkImageUrl(story.image, story.url, [hostOf(story.image)]);
  const pages: PostPage[] = checked.post.sources.map((source, at) => ({
    url: source.url,
    candidates: at === 0 && lead !== undefined ? [{ url: lead, kind: "og" as const }] : [],
  }));
  const item: PlanItem = { topic: label, icon: iconOf(story), queries: [], angle: "", whyDraft: why.text, basis: why.basis, scope: "yours" };
  return { post: checked.post, item, pages };
}

function hostOf(address: string): string {
  try {
    return new URL(address).hostname;
  } catch {
    return "";
  }
}

interface Memory {
  readonly state: FeedState;
  readonly seen: FeedState["seen"];
  /** Pictures kept in the last 24 hours: what the day's picture count starts from. */
  readonly pictures: number;
  readonly interests: readonly PlanInterest[];
  readonly home: { readonly city?: string | undefined; readonly weak: boolean };
  /** What is going on in their life this week (Lately), a line each: the non-sensitive facts and open lists, never a sensitive fact (rule 372). */
  readonly lately: readonly string[];
  /** Who they are (the identity lines of their brief) and their most important facts, for the planner's `<profile>` and `<facts>`. */
  readonly profile: readonly string[];
  readonly facts: readonly PlanFact[];
  /** How many of their latest posts rest on each interest page: what a plan is rotated by. */
  readonly used: ReadonlyMap<string, number>;
  /** The topics of their latest posts, with how many each: the planner's `<covered>`. */
  readonly covered: readonly { readonly topic: string; readonly count: number }[];
  /** The person's own last lines in the main chat (`saidLines`): the planner's `<said>`, and what the query check keeps out of a search. */
  readonly said: readonly string[];
  readonly recent: readonly { readonly title: string; readonly storyKey: string }[];
  readonly titles: readonly { readonly title: string; readonly at: string }[];
  /** The same posts, newest first, with what they said and their topic: what a new story is compared with by meaning. */
  readonly past: readonly { readonly text: string; readonly topic: string; readonly at: number }[];
  readonly query: QueryContext;
}

/** What keeping a run's posts one by one carries between them. */
interface Keeping {
  readonly now: string;
  /** The items planned: the first is the newest post. */
  readonly total: number;
  readonly edition: FeedPost["edition"];
  readonly history: { readonly seen: FeedState["seen"]; readonly titles: readonly { readonly title: string; readonly at: string }[] };
  readonly pictures: Pictures;
  readonly signal: AbortSignal;
  /** The candidates the repeat checks let through, so far, in the order written. */
  readonly accepted: Candidate[];
  readonly kept: FeedPost[];
  /** The kept posts whose pictures are still to be made, once every page has been read. */
  readonly pending: { readonly id: string; readonly pages: readonly PostPage[] }[];
  readonly stored: { count: number };
  repeats: number;
  refused: number;
  /** The most pictures a post gets: an edition written from news gives each post one lead picture, its face, since a row of one event's photos costs more than it adds. */
  pictureMax: number | undefined;
  /** The posts of a daily choice: the model has told stories apart, so only a page already seen or kept is a repeat. */
  readonly light?: true;
}

/** Everything a run's readers share. */
interface ReadRun {
  readonly kind: RunKind;
  readonly memory: Memory;
  readonly budget: FeedBudget;
  readonly meter: ReturnType<typeof spendMeter>;
  readonly model: ToolModel;
  readonly signal: AbortSignal;
  readonly endsAt: number;
  readonly today: string;
  readonly search: ReturnType<FeedHost["search"]>;
  readonly tally: Readings;
  /** True while the planner is still writing, its cost not yet counted: a topic started then holds that money back. */
  planWriting: boolean;
}

/** A reader going for one plan item. */
interface Reading {
  /** The plan item as the planner wrote it, which the finished plan must hold unchanged for the reading to be kept. */
  readonly from: PlanItem;
  readonly queries: readonly string[];
  readonly log: ReadLog;
  readonly tools: ReturnType<typeof readerTools>;
  readonly result: Promise<ReaderResult>;
  readonly stop: () => void;
  /** Whether the reader has ended, by a result or a failure. */
  readonly ended: () => boolean;
  /** The failure of a reader nobody stopped, if it has failed. */
  readonly failure: () => { readonly error: unknown } | undefined;
}

/** The first topic of the plan, started while the planner was still writing (a reading, or none when it could not be). */
class Opening {
  reading: Reading | undefined;
  #decided = false;

  /** Whether the first topic has been settled: started, or left to the finished plan. Settled once. */
  get decided(): boolean {
    return this.#decided;
  }

  settle(): void {
    this.#decided = true;
  }

  /** The early reading when `item` is the topic it was started for, as written (the plan kept it); else it is stopped, and none is answered. */
  async take(item: PlanItem | undefined, discard: (reading: Reading) => Promise<void>): Promise<Reading | undefined> {
    const { reading } = this;
    if (reading !== undefined && item !== undefined && JSON.stringify(reading.from) === JSON.stringify(item)) {
      this.reading = undefined;
      return reading;
    }
    await this.drop(discard);
    return undefined;
  }

  /** Stops the early reading nobody took and waits for it to end: nothing of it is left going once the run ends. */
  async drop(discard: (reading: Reading) => Promise<void>): Promise<void> {
    const { reading } = this;
    this.reading = undefined;
    if (reading !== undefined) {
      await discard(reading);
    }
  }
}

function newReadings(): Readings {
  return {
    read: { wrote: 0, skipped: 0, ended: 0, stepped_out: 0, spent: 0, failed: 0 },
    dropped: 0,
    refused: 0,
    skips: { stale: 0, thin: 0, duplicate: 0 },
    cards: 0,
    cardsLeftOut: 0,
    gaveWay: false,
  };
}

interface Readings {
  readonly skips: Record<FeedSkipReason, number>;
  cards: number;
  cardsLeftOut: number;
  readonly read: Record<ReaderEnd, number>;
  dropped: number;
  refused: number;
  /** A topic was left unread because the person's own work was waiting. */
  gaveWay: boolean;
}

interface Candidate {
  readonly post: CheckedPost;
  readonly item: PlanItem;
  /** The post's cited pages in its source order, with what each offered for a picture: the only place a picture can come from. */
  readonly pages: readonly PostPage[];
  /** The card the reader gave, when it passed `buildCard` and names one of the post's sources. */
  readonly card?: FeedCard | undefined;
}

// The card the reader gave, kept when its figures are on the page it names and that page is one of the post's sources; else none.
function cardOf(ask: unknown, sources: readonly { readonly url: string }[], log: ReadLog): FeedCard | undefined {
  const number = typeof ask === "object" && ask !== null && "page" in ask && typeof ask.page === "number" ? ask.page : 0;
  const url = Number.isInteger(number) ? log.pages[number - 1]?.url : undefined;
  const source = url === undefined ? -1 : sources.findIndex((each) => each.url === url);
  const built = source < 0 ? undefined : buildCard(ask, log.texts[number - 1] ?? "", plainWords);
  return built?.ok === true ? { title: built.card.title, ui: built.card.ui, source } : undefined;
}

// The pages a post cites, each with the pictures it offered (none if it offered none): never a page that was read and not cited.
function postPages(post: CheckedPost, log: ReadLog): PostPage[] {
  return post.sources.map((source) => {
    const seen = log.images.get(source.url);
    return { url: seen?.pageUrl ?? source.url, candidates: seen?.candidates ?? [] };
  });
}

const EDITION_WORD: Readonly<Record<RunKind, string>> = Object.freeze({ daily: "full", refresh: "update", brief: "single" });

/** The id of a run's edition: its local day and its number among the day's, or for a pull the second it was asked in (a pull is not counted among them). */
const editionId = (day: string, manual: boolean, askedAt: number, runs: number): string => `e-${day}-${manual ? `p${Math.floor(askedAt / 1000)}` : runs}`;

/**
 * A run's budget and the money it starts from. A pull counts its own spend (from nothing, plus what its earlier tries spent) under its own cap: the day's 20 cents belong to the runs nobody
 * asked for (and to the ideas).
 */
function runBudget(
  run: { readonly kind: RunKind; readonly full: boolean; readonly manual: boolean; readonly carried: number; readonly room: number },
  memory: Memory,
  policy: FeedPolicy,
): { budget: FeedBudget; startUsd: number } {
  const startUsd = run.manual ? run.carried : memory.state.spentTodayUsd;
  // A pull never takes the day's pulls past their ceiling: its own cap, or what the day's pulls have left, whichever is less.
  const cap = run.manual ? Math.min(policy.pullRunCapUsd, run.carried + Math.max(0, run.room)) : policy.spendCapUsd;
  return { budget: new FeedBudget(runLimits(run.kind, run.full, run.manual, policy), startUsd, undefined, memory.pictures, cap), startUsd };
}

/** What a run may do: the full edition's for the day's first and for the person's own edition, a pull's own for a pull, else its kind's. */
function runLimits(kind: RunKind, full: boolean, manual: boolean, policy: FeedPolicy): RunLimits {
  if (full) {
    return policy.daily;
  }
  return manual && kind === "refresh" ? policy.pull : policy[kind];
}

/** How a run that read its topics ended. Cut off by the person's own work with nothing written, it is not over: it waits for them (one that wrote a post ends with it). */
/** The plan was made on nothing, or on a little that gave it fewer than two items of their own, and today: learning more makes it worth one more. */
function worthReplanning(planned: Planned, counts: { readonly interests: number; readonly lately: number; readonly standing: number }, today: string): boolean {
  const known = counts.interests + counts.lately + counts.standing;
  const thin = !knowsPerson(planned) || known > planned.interests + planned.lately + (planned.standing ?? 0);
  return thin && planned.day === today && known > 0;
}

function endOf(budget: FeedBudget, gaveWayEmpty: boolean): FeedReport["ended"] {
  if (gaveWayEmpty) {
    return "yielded";
  }
  return budget.capReached() ? "spent" : "done";
}

function emptyReport(kind: RunKind): FeedReport {
  return {
    kind,
    ended: "done",
    planned: 0,
    queriesRefused: 0,
    read: { wrote: 0, skipped: 0, ended: 0, stepped_out: 0, spent: 0, failed: 0 },
    written: 0,
    pictures: 0,
    cards: 0,
    cardsLeftOut: 0,
    skips: { stale: 0, thin: 0, duplicate: 0 },
    dropped: 0,
    searches: 0,
    reads: 0,
    steps: 0,
    costUsd: 0,
  };
}

// "Local" in the brief's own words: a city is allowed in a search only when the person asked for news near them.
function asksLocal(brief: string): boolean {
  return /\b(local|nearby|near me|around me|my (?:city|town|area|neighbou?rhood|region))\b/iu.test(brief);
}

/** The place the person's page says they are located in, or none: the planner then works from the brief alone. */
function homeOf(
  pages: readonly { readonly address: string; readonly title: string; readonly article: string }[],
  places: readonly { readonly address: string; readonly title: string }[],
): Memory["home"] {
  const you = pages.find((page) => String(page.address) === "person/you");
  if (you === undefined) {
    return { weak: true };
  }
  for (const link of deriveArticle(you.article).links) {
    if (link.relation === "located-in") {
      const place = places.find((page) => String(page.address) === `${link.target.type}/${link.target.slug}`);
      if (place !== undefined) {
        return { city: place.title, weak: false };
      }
    }
  }
  return { weak: true };
}

/** What the daily choice says of where the person lives: their city and the instruction that weighs it, only where the mode tells the choice and the notes name a city. */
function placeOfChoice(
  tells: (() => boolean) | undefined,
  city: string | undefined,
): { readonly who: { readonly home?: string }; readonly instruction: string } {
  return tells?.() === true && city !== undefined
    ? { who: { home: city }, instruction: CHOOSE_INSTRUCTION_WITH_PLACE }
    : { who: {}, instruction: CHOOSE_INSTRUCTION };
}

/** The person's local date as `YYYY-MM-DD` in `zone`, or in UTC where the zone is absent or unknown. */
export function localDate(at: number, zone: string | undefined): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: zone ?? "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  } catch {
    return new Date(at).toISOString().slice(0, 10);
  }
}

// biome-ignore lint/security/noSecrets: Crockford's base32 alphabet, which is public.
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A ulid: 48 bits of time then 80 random bits, in Crockford's base32. */
export function newUlid(at: number): string {
  let time = "";
  let rest = at;
  for (let index = 0; index < 10; index++) {
    time = CROCKFORD.charAt(rest % 32) + time;
    rest = Math.floor(rest / 32);
  }
  const random = crypto.getRandomValues(new Uint8Array(16));
  return (
    time +
    Array.from(random.slice(0, 16), (byte) => CROCKFORD.charAt(byte % 32))
      .join("")
      .slice(0, 16)
  );
}

/** What a kept post says, for the judge of its pictures. */
function storyOf(keeping: Keeping, id: string): { readonly title: string; readonly body: string } | undefined {
  const kept = keeping.kept.find((each) => each.id === id);
  return kept === undefined ? undefined : { title: kept.title, body: kept.body };
}
