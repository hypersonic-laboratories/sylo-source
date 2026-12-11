// What one run of the Feed may spend, and when one may start. A run is bounded by counts (posts, planner calls, searches, page reads, model
// steps) and the person's money for the local day, and the day by how many runs it holds and how long since the last began. The numbers live
// here as constants so the planner's gather, the reader loop and the edge's scheduler read one set.
//
// - Three run kinds, each with its own limits: the day's first run (`EDITION_LIMITS`), every later one that day (`UPDATE_LIMITS`, a short
//   update for what a chat learned; an open or a pull makes a whole new edition of `EDITION_LIMITS`' size), and a brief edit (`BRIEF_LIMITS`).
// - `runDue` says whether a run may start for a trigger, and what kind: opening the app or the Feed tab starts one when the last began over
//   a quarter of an hour after the last run that kept a post (a run that kept none holds nothing back, and no open comes within five minutes of the last
//   run's start), a pull to refresh when it began over 20 seconds ago (and the pull's own limits below hold), a brief edit at once, and so does what a turn or the sweep learned about the person (`learned`,
//   a short update). All of them but a pull obey the day's runs and spend cap.
// - `pickDue` is the same ask answered from the shared pool (feed-choose.ts): one model call over the pool's stories. An open takes it an hour after the last
//   update that kept a post (five minutes after any start), as the spec says, and a saved brief or a pull take it again at once. It draws on neither the day's
//   runs nor its spend; the pull's few an hour and a day hold, and the opens' picks of the last day have a few cents of their own (`OPEN_PICKS_DAY_CAP_USD`).
// - A pull is the person asking by hand, so it is not held to the automatic runs' hour, five runs or 20 cents: it makes fresh posts every time,
//   held back only by a short gap, a few pulls an hour and a day (against abuse), a cap on what one pull may spend, and the account's own
//   Sparks, which the model and search layers enforce.
// - `FeedBudget` counts one run against its limits and the day's money, checked before each step.
//
// Pure: no IO, no clock (`now` is an ISO time in UTC, `localDate` is passed in), no log.

import type { FeedEditionKind, FeedState } from "@sylo/protocol/client/feed";

/** A run's bounds: what it may write, call and spend counts on. */
export interface RunLimits {
  readonly posts: number;
  readonly plannerCalls: number;
  readonly searches: number;
  readonly reads: number;
  readonly steps: number;
  /**
   * The most a person's day of pictures from this kind of run may cost in USD, every transform and thumbnail the Sylo paid for counted whether or not the picture
   * was kept. Where given, it replaces the count `PICTURES_A_DAY_MAX` for the run.
   */
  readonly pictureDayUsd?: number;
}

/** The day's first run: a full edition. The planner is called twice at most: once more only when the first call ended cut off with no plan. */
export const EDITION_LIMITS: RunLimits = { posts: 5, plannerCalls: 2, searches: 6, reads: 8, steps: 24 };
/** Every later run of the day: a smaller one that avoids what was already posted. */
export const UPDATE_LIMITS: RunLimits = { posts: 3, plannerCalls: 2, searches: 3, reads: 4, steps: 12 };
/** A brief edit: one post, at once. */
export const BRIEF_LIMITS: RunLimits = { posts: 1, plannerCalls: 1, searches: 2, reads: 3, steps: 8 };
/** A pull: a whole new edition of the day's first run's size, whatever the day already held. */
export const PULL_LIMITS: RunLimits = EDITION_LIMITS;
/**
 * A choice from the shared pool: one model call (its own, not a planner's), no search, no page read, up to five posts. A pick's pictures are held to money, not
 * to a count: `pictureDayUsd` a person's day, counting each transform and thumbnail paid for, those of pictures then refused included.
 */
export const PICK_LIMITS: RunLimits = { posts: 5, plannerCalls: 0, searches: 0, reads: 0, steps: 0, pictureDayUsd: 0.1 };

/** The most USD a person's day of Feed may cost, counted from the model's reported cost and the fee of each search. */
export const SPEND_CAP_USD = 0.2;
/** What one picture's transcode costs (Cloudflare Images bills a unique transformation at $0.50 per thousand), and the most a person's day holds. */
export const PICTURE_FEE_USD = 0.0005;
export const PICTURES_A_DAY_MAX = 30;
/** The most a post's pictures are fetched (the four it may keep, `POST_IMAGES_MAX`), and a run's. */
export const PICTURE_FETCHES_A_POST_MAX = 4;
export const PICTURE_FETCHES_A_RUN_MAX = 24;

/**
 * What a person's day of Feed may cost and how often. `STANDARD_POLICY` is the numbers above; `LEAN_POLICY` is for the lab mode, where a search's fee made the day's
 * runs (about a cent a search, six in an edition) most of the Feed's share of the week's Sparks, for work nobody waits on: fewer searches a run, fewer runs, a longer
 * gap between editions, and smaller ceilings for opens' picks and pulls.
 */
export interface FeedPolicy {
  readonly spendCapUsd: number;
  readonly dayRunsMax: number;
  readonly editionGapMinutes: number;
  readonly dayPullsMax: number;
  readonly pullDayCapUsd: number;
  readonly pullRunCapUsd: number;
  readonly openPicksDayCapUsd: number;
  readonly daily: RunLimits;
  readonly refresh: RunLimits;
  readonly brief: RunLimits;
  readonly pull: RunLimits;
}

/** What the next step may cost at most: a run does not start a step it could not pay for under the cap. */
export const STEP_MARGIN_USD = 0.01;
/** Money spoken for before it is counted: the planner's call while a topic it wrote is already being read, and each search of a reply that is out and not yet booked. */
export const PLANNER_RESERVE_USD = 0.02;
export const SEARCH_RESERVE_USD = 0.01;
/** The runs a local day holds, whoever starts them; and the minutes since the last began before an open, and a pull, may start another. */
export const RUNS_A_DAY_MAX = 5;
/** The least minutes between the starts of two picks by an open, however the last ended: a call that failed or kept nothing is not made again at once. */
export const OPEN_FLOOR_MINUTES = 5;
/** The picks a model that fails or chooses nothing may spend on opens in a local day: the rest of that day's opens are held, so a broken call is not made every hour. */
export const PICK_MISSES_A_DAY = 3;
/**
 * The most the opens' picks of the last day may spend together (USD): a pick's model calls cost about a cent, so this holds a busy day of opens
 * an hour apart with room to spare and cannot spend a small plan's week on opening the app. A pick with less than `OPEN_PICK_ROOM_MIN_USD` of it left is refused as spent.
 */
export const OPEN_PICKS_DAY_CAP_USD = 0.1;
export const OPEN_PICK_ROOM_MIN_USD = 0.02;
/** An edition written by the model is paid for out of the day's five runs and 20 cents: after one that kept a post an open waits an hour, after any run a quarter of one. */
export const EDITION_GAP_MINUTES = 60;
export const EDITION_FLOOR_MINUTES = 15;
/** The seconds since the last run began before a pull may start another, and the most pulls a rolling hour and a local day hold. */
export const PULL_GAP_SECONDS = 20;
export const PULLS_AN_HOUR_MAX = 8;
export const PULLS_A_DAY_MAX = 24;
/** What one pull's own run may spend at most, on top of nothing: it does not draw on the day's 20 cents, the account's Sparks are the ceiling. */
export const PULL_RUN_CAP_USD = 0.12;
/** The most the pulls of the last day may have spent together: a person on a small plan cannot spend their week of Sparks on refreshing the Feed. */
export const PULL_DAY_CAP_USD = 0.5;
/** Less than this left of the day's pulls' ceiling is too little to make a post with (a pull costs about 3 cents): the pull is refused as spent rather than started to find nothing. */
export const PULL_ROOM_MIN_USD = 0.05;

export const STANDARD_POLICY: FeedPolicy = {
  spendCapUsd: SPEND_CAP_USD,
  dayRunsMax: RUNS_A_DAY_MAX,
  editionGapMinutes: EDITION_GAP_MINUTES,
  dayPullsMax: PULLS_A_DAY_MAX,
  pullDayCapUsd: PULL_DAY_CAP_USD,
  pullRunCapUsd: PULL_RUN_CAP_USD,
  openPicksDayCapUsd: OPEN_PICKS_DAY_CAP_USD,
  daily: EDITION_LIMITS,
  refresh: UPDATE_LIMITS,
  brief: BRIEF_LIMITS,
  pull: PULL_LIMITS,
};

const LEAN_EDITION_LIMITS: RunLimits = { ...EDITION_LIMITS, searches: 3, reads: 5, steps: 14 };
export const LEAN_POLICY: FeedPolicy = {
  spendCapUsd: 0.08,
  dayRunsMax: 3,
  editionGapMinutes: 3 * 60,
  dayPullsMax: 6,
  pullDayCapUsd: 0.15,
  pullRunCapUsd: 0.06,
  openPicksDayCapUsd: 0.04,
  daily: LEAN_EDITION_LIMITS,
  refresh: { ...UPDATE_LIMITS, searches: 1, reads: 2, steps: 8 },
  brief: BRIEF_LIMITS,
  pull: LEAN_EDITION_LIMITS,
};

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export type RunTrigger = "open" | "pull" | "brief" | "learned";
export type RunKind = Extract<FeedEditionKind, "daily" | "refresh" | "brief">;
export type RunRefusal = "fresh" | "too_soon" | "capped" | "spent";

/** What `runDue` reads of the feed state. */
export type RunState = Pick<FeedState, "lastStartedAt" | "refreshesToday" | "day" | "spentTodayUsd">;

/** The state to write when the run starts: the day, its count of runs including this one, its spend so far, and when this began. */
export type RunStarted = Required<RunState>;

export type RunDue =
  | { readonly run: true; readonly kind: RunKind; readonly limits: RunLimits; readonly started: RunStarted; readonly manual: boolean }
  | { readonly run: false; readonly reason: RunRefusal; readonly nextAt?: number };

const firstOfDay = (runs: number): RunKind => (runs === 0 ? "daily" : "refresh");

// The day only moves forward: a device in an earlier zone must not start the counts over, or switching zones would lift the cap.
function dayOf(state: RunState, localDate: string): { readonly day: string; readonly runs: number; readonly spent: number } {
  const heldDay = state.day;
  const sameDay = heldDay !== undefined && localDate <= heldDay;
  return { day: sameDay ? heldDay : localDate, runs: sameDay ? state.refreshesToday : 0, spent: sameDay ? state.spentTodayUsd : 0 };
}

/**
 * Whether a run may start now, for `trigger`, on the local date `localDate`. A new local date starts the day's runs and spend over. Over
 * the day's spend cap is "spent", over `RUNS_A_DAY_MAX` runs is "capped"; then an open within `EDITION_FLOOR_MINUTES` of the last start, or within
 * `EDITION_GAP_MINUTES` of the last run that kept a post (`keptAt`), is "fresh"; a brief edit has no gap. A pull is none of these (`pullDue`). The
 * day's first run is "daily" with the full edition's limits, later ones "refresh" (with the full edition's limits when `full` asks for them), and a
 * brief edit is "brief" whenever it comes. Every run counts toward the day's five.
 */
export function runDue(
  state: RunState,
  ask: {
    readonly now: string;
    readonly localDate: string;
    readonly trigger: RunTrigger;
    readonly full?: boolean;
    /** When the pulls still in the last day began, in ms: how many a pull may still make is counted from these. */
    readonly pulls?: readonly number[];
    /** When the last run that kept a post began, an ISO time: an open is held back `EDITION_GAP_MINUTES` from it, and from nothing else but the floor. */
    readonly keptAt?: string | undefined;
    /** The numbers the day is held to; `STANDARD_POLICY` where not given. */
    readonly policy?: FeedPolicy;
  },
): RunDue {
  const policy = ask.policy ?? STANDARD_POLICY;
  const { day, runs, spent } = dayOf(state, ask.localDate);
  if (ask.trigger === "pull") {
    return pullDue(state, { now: ask.now, pulls: ask.pulls ?? [], policy }, { day, runs, spent });
  }
  if (spent + STEP_MARGIN_USD > policy.spendCapUsd) {
    return { run: false, reason: "spent" };
  }
  if (runs >= policy.dayRunsMax) {
    return { run: false, reason: "capped" };
  }
  const held = openHeld(state, ask, { gap: policy.editionGapMinutes, floor: EDITION_FLOOR_MINUTES });
  if (held !== undefined) {
    return held;
  }
  const kind: RunKind = ask.trigger === "brief" ? "brief" : firstOfDay(runs);
  // A later run asked for with `full` has the day's first run's limits: the first one was planned knowing nothing of the person, so this is their edition.
  // An open that refreshes the edition is a whole new one, as a pull is; only what a chat or the sweep learned is a short update.
  const whole = ask.full === true || ask.trigger === "open";
  const limits = whole && kind === "refresh" ? policy.daily : policy[kind];
  return {
    run: true,
    kind,
    limits,
    started: { day, refreshesToday: runs + 1, spentTodayUsd: spent, lastStartedAt: ask.now },
    manual: false,
  };
}

/** Why an open is held back, or undefined: it is within the floor of the last start, or within the gap of the last run that kept a post. Only an open waits; every other ask goes at once. */
function openHeld(
  state: RunState,
  ask: { readonly now: string; readonly trigger: RunTrigger; readonly keptAt?: string | undefined },
  minutes: { readonly gap: number; readonly floor: number },
): RunDue | undefined {
  if (ask.trigger !== "open") {
    return undefined;
  }
  const now = Date.parse(ask.now);
  const started = state.lastStartedAt === undefined ? Number.NaN : Date.parse(state.lastStartedAt);
  const kept = ask.keptAt === undefined ? Number.NaN : Date.parse(ask.keptAt);
  const keptHolds = !Number.isNaN(kept) && now - kept < minutes.gap * MINUTE_MS;
  const floorHolds = !Number.isNaN(started) && now - started < minutes.floor * MINUTE_MS;
  if (keptHolds || floorHolds) {
    // when both hold, the open may come once both are over
    const until = Math.max(floorHolds ? started + minutes.floor * MINUTE_MS : 0, keptHolds ? kept + minutes.gap * MINUTE_MS : 0);
    return { run: false, reason: "fresh", nextAt: until };
  }
  return undefined;
}

/**
 * Whether a choice from the shared pool may start now. It is one model call, and it draws on neither the day's runs nor its money, so nothing is "capped" here.
 * An open is held (`fresh`) for `OPEN_FLOOR_MINUTES` after any start, however it ended, and for `EDITION_GAP_MINUTES` after the last update that kept a post
 * (`keptAt`), or after the last choice the model answered (`answeredAt`: one that found nothing worth showing is not asked again at once; a pick that found nothing new, or a call that failed, holds nothing back but the floor), and for the rest of a local day whose `PICK_MISSES_A_DAY` misses are used
 * (`missedDay`); `nextAt` names when a gap ends. It is refused as "spent" when the opens' picks of the last day (`pickUsd`) have used `OPEN_PICKS_DAY_CAP_USD`.
 * A pull is held by `PULL_GAP_SECONDS` and its few an hour and a day; a saved brief by nothing (the person has just said what they want, and the edition on it
 * is theirs at once). The state it would write leaves the day's count of runs and spend as they are; the pick is "daily" for a feed that never ran, else "refresh".
 */
export function pickDue(
  state: RunState,
  ask: {
    readonly now: string;
    readonly localDate: string;
    readonly trigger: Extract<RunTrigger, "open" | "pull" | "brief">;
    readonly pulls?: readonly number[];
    /** The local date whose misses are used up, if the day's are. */
    readonly missedDay?: string | undefined;
    /** When the last run that kept a post began, an ISO time. */
    readonly keptAt?: string | undefined;
    /** When the model last answered a choice, an ISO time, whether or not it kept a post: a pool that gave it nothing worth showing is not asked about again at once. */
    readonly answeredAt?: string | undefined;
    /** What the opens' picks of the last day spent together (USD). */
    readonly pickUsd?: number | undefined;
    /** The numbers the day is held to; `STANDARD_POLICY` where not given. */
    readonly policy?: FeedPolicy;
  },
): RunDue {
  const { day, runs, spent } = dayOf(state, ask.localDate);
  const now = Date.parse(ask.now);
  const last = state.lastStartedAt === undefined ? Number.NaN : Date.parse(state.lastStartedAt);
  return pickHeld(ask, now, last) ?? pickRun(state, { day, runs, spent }, ask);
}

// Why a choice from the pool may not start now, if it may not: a pull and an open are held, a saved brief never.
function pickHeld(
  ask: Parameters<typeof openPickRefused>[0] & { readonly trigger: Extract<RunTrigger, "open" | "pull" | "brief">; readonly pulls?: readonly number[] },
  now: number,
  last: number,
): RunDue | undefined {
  if (ask.trigger === "pull") {
    return pullPickHeld(ask.pulls ?? [], now, last, ask.policy ?? STANDARD_POLICY);
  }
  return ask.trigger === "open" ? openPickRefused(ask, now, last) : undefined;
}

// A pull is held by its few an hour and a day, and by the gap from the last start.
function pullPickHeld(pulls: readonly number[], now: number, last: number, policy: FeedPolicy): RunDue | undefined {
  const inDay = pulls.filter((at) => now - at < DAY_MS);
  if (inDay.length >= policy.dayPullsMax || inDay.filter((at) => now - at < HOUR_MS).length >= PULLS_AN_HOUR_MAX) {
    return { run: false, reason: "capped" };
  }
  return !Number.isNaN(last) && now - last < PULL_GAP_SECONDS * 1000 ? { run: false, reason: "too_soon", nextAt: last + PULL_GAP_SECONDS * 1000 } : undefined;
}

// An open is held for a day whose misses are used, by the floor and the gap, and refused when the opens' picks of the last day have spent their money.
function openPickRefused(
  ask: {
    readonly localDate: string;
    readonly missedDay?: string | undefined;
    readonly keptAt?: string | undefined;
    readonly answeredAt?: string | undefined;
    readonly pickUsd?: number | undefined;
    readonly policy?: FeedPolicy;
  },
  now: number,
  last: number,
): RunDue | undefined {
  if (ask.missedDay === ask.localDate) {
    return { run: false, reason: "fresh" };
  }
  const policy = ask.policy ?? STANDARD_POLICY;
  const held = openPickHeld({ now, last, kept: latest(ask.keptAt, ask.answeredAt) }, policy.editionGapMinutes);
  if (held !== undefined) {
    return held;
  }
  return pickMoneyHeld(ask.pickUsd ?? 0, policy) ? { run: false, reason: "spent" } : undefined;
}

/** Whether the opens' picks of the last day have used their money: less than `OPEN_PICK_ROOM_MIN_USD` of it left, or a figure that is no number (that fails closed). */
export function pickMoneyHeld(spentUsd: number, policy: FeedPolicy = STANDARD_POLICY): boolean {
  return !Number.isFinite(spentUsd) || policy.openPicksDayCapUsd - spentUsd < OPEN_PICK_ROOM_MIN_USD - FEE_EPSILON;
}

// The later of two ISO times, NaN when neither is given.
function latest(...times: readonly (string | undefined)[]): number {
  const found = times.flatMap((each) => (each === undefined || Number.isNaN(Date.parse(each)) ? [] : [Date.parse(each)]));
  return found.length === 0 ? Number.NaN : Math.max(...found);
}

// The floor from the last start and the gap from the last update that kept a post: held until both are over, and the time that is.
function openPickHeld(at: { readonly now: number; readonly last: number; readonly kept: number }, gapMinutes: number): RunDue | undefined {
  const floorEnds = Number.isNaN(at.last) ? 0 : at.last + OPEN_FLOOR_MINUTES * MINUTE_MS;
  const gapEnds = Number.isNaN(at.kept) ? 0 : at.kept + gapMinutes * MINUTE_MS;
  const until = Math.max(floorEnds, gapEnds);
  return at.now < until ? { run: false, reason: "fresh", nextAt: until } : undefined;
}

/** The pick that starts: a saved brief is the person's own ask for an edition on what they just said, so it has no gap and is not counted among the pulls. */
function pickRun(
  state: RunState,
  day: { readonly day: string; readonly runs: number; readonly spent: number },
  ask: { readonly now: string; readonly trigger: Extract<RunTrigger, "open" | "pull" | "brief"> },
): RunDue {
  return {
    run: true,
    kind: state.lastStartedAt === undefined ? "daily" : "refresh",
    limits: PICK_LIMITS,
    started: { day: day.day, refreshesToday: day.runs, spentTodayUsd: day.spent, lastStartedAt: ask.now },
    manual: ask.trigger === "pull",
  };
}

/**
 * A pull: a run unless the last began under `PULL_GAP_SECONDS` ago (`too_soon`), or the pulls of the last hour or day are used (`capped`). It is the day's first run when nothing ran yet (the full edition), else a short update with `PULL_LIMITS`; only
 * the day's first run counts among the automatic runs' five, and none of it draws on the day's spend.
 */
function pullDue(
  state: RunState,
  ask: { readonly now: string; readonly pulls: readonly number[]; readonly policy: FeedPolicy },
  day: { readonly day: string; readonly runs: number; readonly spent: number },
): RunDue {
  const now = Date.parse(ask.now);
  const inDay = ask.pulls.filter((at) => now - at < DAY_MS);
  if (inDay.length >= ask.policy.dayPullsMax || inDay.filter((at) => now - at < HOUR_MS).length >= PULLS_AN_HOUR_MAX) {
    return { run: false, reason: "capped" };
  }
  const last = state.lastStartedAt === undefined ? Number.NaN : Date.parse(state.lastStartedAt);
  if (!Number.isNaN(last) && now - last < PULL_GAP_SECONDS * 1000) {
    return { run: false, reason: "too_soon", nextAt: last + PULL_GAP_SECONDS * 1000 };
  }
  const kind: RunKind = firstOfDay(day.runs);
  return {
    run: true,
    kind,
    limits: kind === "daily" ? ask.policy.daily : ask.policy.pull,
    started: { day: day.day, refreshesToday: day.runs + (kind === "daily" ? 1 : 0), spentTodayUsd: day.spent, lastStartedAt: ask.now },
    manual: true,
  };
}

/** What a run has used, with the day's money including runs before it. */
export interface BudgetState {
  spentUsd: number;
  planned: number;
  searches: number;
  reads: number;
  steps: number;
  posts: number;
  /** Transcodes made today, counting those of earlier runs the store still shows. */
  pictures: number;
  /** Picture fetches this run. */
  fetches: number;
}

/** Sums of fees are floating point: a day that comes to exactly its cap is full, not over it. */
const FEE_EPSILON = 1e-9;

/** One run's counts against its limits and the day's cap. Plain state in, plain state out (`state`), so a checkpoint can keep it. */
export class FeedBudget {
  readonly limits: RunLimits;
  readonly state: BudgetState;
  /** The most USD the run's counted spend may reach: the day's 20 cents, or for a pull its own `PULL_RUN_CAP_USD` from nothing. */
  readonly capUsd: number;
  /**
   * USD of picture fees (transforms and thumbnails) counted toward a run's `pictureDayUsd`: what the person's earlier runs of the day booked (`carryPictureUsd`),
   * then this run's own. Not part of `state`: only a run with a `pictureDayUsd` (a pick) counts it.
   */
  pictureUsd = 0;

  /** A run that begins with `spentTodayUsd` and `picturesToday` already counted for today, or resumes from a kept `state`. */
  constructor(limits: RunLimits, spentTodayUsd = 0, state?: BudgetState, picturesToday = 0, capUsd = SPEND_CAP_USD) {
    this.limits = limits;
    this.capUsd = capUsd;
    this.state =
      state === undefined
        ? { spentUsd: spentTodayUsd, planned: 0, searches: 0, reads: 0, steps: 0, posts: 0, pictures: picturesToday, fetches: 0 }
        : { ...state };
  }

  /** Starts the run's picture money at what the person's earlier runs of the last day paid for pictures. */
  carryPictureUsd(usd: number): this {
    this.pictureUsd = Math.max(0, usd);
    return this;
  }

  /** Add money spent, as the model reports it. */
  charge(usd: number): void {
    // a cost that is no number (a reply with no price) is taken as the cap: a run is not free for being unmeasured
    this.state.spentUsd += Number.isFinite(usd) ? Math.max(0, usd) : this.capUsd;
  }

  /** Count a model step and what it cost. */
  step(usd: number): void {
    this.state.steps += 1;
    this.charge(usd);
  }

  /** Count the planner's call (a step too) and what it cost. */
  plan(usd: number): void {
    this.state.planned += 1;
    this.step(usd);
  }

  /** Count a search and the fee the provider charged for it (`usd`, as the search itself reports it). */
  search(usd: number): void {
    this.state.searches += 1;
    this.charge(usd);
  }

  /** Count a page read. */
  read(): void {
    this.state.reads += 1;
  }

  /** Count a post written. */
  post(): void {
    this.state.posts += 1;
  }

  /** Counts a picture's transcode and its fee. Called before the transform goes out, so one that fails afterwards has still been paid for. */
  picture(): void {
    this.state.pictures += 1;
    this.charge(PICTURE_FEE_USD);
    this.pictureUsd += PICTURE_FEE_USD;
  }

  /** Counts the fee of a picture's thumbnail (the look-alike check), which the engine bills as a transformation too. Called before the call. */
  thumbnail(): void {
    this.charge(PICTURE_FEE_USD);
    this.pictureUsd += PICTURE_FEE_USD;
  }

  // Whether one more picture fee fits the day's picture money, for a run that has a cap in money; true for one that has none.
  #fitsPictureDay(): boolean {
    const cap = this.limits.pictureDayUsd;
    return cap === undefined || this.pictureUsd + PICTURE_FEE_USD <= cap + FEE_EPSILON;
  }

  /** Whether one more thumbnail fits the day's picture money and the run's. */
  canThumbnail(): boolean {
    return this.#fitsPictureDay() && !this.capReached();
  }

  /** Counts a picture fetch. */
  fetched(): void {
    this.state.fetches += 1;
  }

  /** Whether one more transcode fits the day's money and, for a run with no cap in picture money, the day's picture count. */
  canPicture(): boolean {
    const counted = this.limits.pictureDayUsd !== undefined || this.state.pictures < PICTURES_A_DAY_MAX;
    return counted && this.#fitsPictureDay() && !this.capReached();
  }

  /** Whether the run may fetch another picture. */
  canFetch(): boolean {
    return this.state.fetches < PICTURE_FETCHES_A_RUN_MAX && !this.capReached();
  }

  /** Whether the day's money is spent, or too near to pay for one more step; `reserveUsd` is money already spoken for that is not counted yet. */
  capReached(reserveUsd = 0): boolean {
    return this.state.spentUsd + reserveUsd + STEP_MARGIN_USD > this.capUsd;
  }

  canPlan(): boolean {
    return this.state.planned < this.limits.plannerCalls && this.canStep();
  }

  canStep(reserveUsd = 0): boolean {
    return this.state.steps < this.limits.steps && !this.capReached(reserveUsd);
  }

  canSearch(reserveUsd = 0): boolean {
    return this.state.searches < this.limits.searches && !this.capReached(reserveUsd);
  }

  canRead(): boolean {
    return this.state.reads < this.limits.reads;
  }

  canPost(): boolean {
    return this.state.posts < this.limits.posts;
  }
}
