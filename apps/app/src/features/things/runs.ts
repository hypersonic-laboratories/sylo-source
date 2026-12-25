/**
 * The run book: what this device knows of your Sylo's background runs while the app is open. Pure: every change is a function of the book,
 * what the chat said and the clock, so it is tested without a screen or a connection (./live.ts feeds it from the chat).
 *
 *   let book = EMPTY_BOOK;
 *   book = heard(book, event, now);            // the chat's run events: a start, a change, an end and how and when it ended
 *   book = seen(book, snapshot.runs, at, now); // each snapshot: the runs still going, and whether the connection has caught up
 *   book = stopAsked(book, runId, now);        // before the chat sends it; stopNotSent(book, runId, why) if it then says it didn't
 *
 * What is real of a run (client protocol, rules 27 and 28): its title, when it started, whether it is running or waiting on the person, an
 * optional short label, the chat it belongs to, and how it ended (done, failed or stopped). The one thing kept beside that is this device's
 * own trail: each change of state or label it has heard of, with the time it heard it, since the protocol says only the latest.
 *
 * - The chat's snapshot lists only the runs still going. How one ended is heard as an event, kept here with the time your Sylo gave it,
 *   and kept only while the app is open: a restart starts the book empty, and a sign-out empties it. Nothing older is ever made up. A sync
 *   says how the latest runs ended while this device was away (client protocol, rule 154), as such events.
 * - A run that leaves the list with no end heard (it ended before the ends a sync carries) is `unseen`: it ended, and this device can't say
 *   how, so its time is this device's when it noticed. Only a sync your Sylo could read says so: a sealed Sylo without keys names no run at
 *   all (client protocol, rule 48), which ends none of them. A run the chat let go of past the most it follows may still be going: it leaves
 *   the book with no ending.
 * - A stop is asked once. It is `asked` until an end is heard; `unsent` when this device was offline and sent nothing; `unconfirmed` when
 *   the run is still listed after the connection dropped and caught up again (a stop is never sent twice by the protocol, rule 31), or
 *   after STOP_GRACE_MS with nothing heard. Only `unsent` and `unconfirmed` take another press.
 */

import type { Run, RunStep } from "@sylo/protocol/client/session";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import { isProgressKey, type ThreadItem } from "@/core/chat/thread";
import { plainLine } from "../../fx/markdown";
import { outcomeWords } from "../background/head-words";
import { plainText } from "../chat/reply";
import { runTitle } from "./run-title";

/** How a run ended: as your Sylo said, or `unseen` when it left the list with nothing said. */
export type RunEnding = "done" | "failed" | "stopped" | "unseen";

/** What became of a stop asked from this device. */
export type StopAsk =
  | { readonly kind: "none" }
  /** Sent. `away`: the connection has dropped since, so the answer may have been missed. */
  | { readonly kind: "asked"; readonly at: number; readonly away: boolean }
  /** Nothing was sent: this device was offline. */
  | { readonly kind: "unsent" }
  /** Sent, and your Sylo hasn't said what became of it: the run is still going as far as this device can tell. */
  | { readonly kind: "unconfirmed" };

/** One change this device heard of in a run: it began, waited on the person, went on, or said something new about what it is doing. */
export type Beat = {
  /** When this device heard of it (a run's own clock sends none), or when the run started for its first beat. */
  readonly at: number;
  readonly state: "running" | "waiting";
  readonly label?: string;
};

/** How many beats a run keeps: the newest. A run that changes its label this often is saying little. */
export const MAX_BEATS = 40;

export type GoingRun = {
  readonly runId: string;
  readonly title: string;
  /** When it started, by your Sylo's clock. */
  readonly startedAt: number;
  readonly beats: readonly Beat[];
  /** The side chat it belongs to; null for the main chat. */
  readonly thread: string | null;
  readonly state: "running" | "waiting";
  readonly label?: string;
  /** How far along, 0 to 100, when the run says so (client protocol, rule 277). */
  readonly progress?: number;
  /** What the run was asked to do, in words for the person (rule 278). */
  readonly brief?: string;
  /** The steps the run has told of, oldest first, each as last heard (rule 280). */
  readonly steps?: readonly RunStep[];
  /** What a helper waiting on the person asks (rule 633); gone once it goes on. */
  readonly question?: string;
  /** The Sparks it has used so far, its own cost alone, as each helper it starts reports its own (rule 634). */
  readonly sparks?: number;
  /** The helper it works for (rule 633). */
  readonly parent?: string;
  /** The turn that started it (rule 172), by the name the server gave the turn: what draws its row and its words inside that turn's reply. Absent for a routine, an app, an import, or an older Sylo. */
  readonly turn?: string;
  /** The message that opened the reply it was started in (rule 172, `reply_opener`): the one row its words join. Absent when none had been written, and on an older Sylo. */
  readonly opener?: string;
  /** The document a lab page job owns (rule 172, `run_page`): its card shows on the task's chip while no message carries it. Absent for any other task, and on an older Sylo. */
  readonly page?: string;
  /** The app the task is making (rule 172, `run_app`): the chat draws the app in place of the task's chip. Absent for any other task, and on an older Sylo. */
  readonly app?: Run["app"];
  /** What kind of run it is (rule 279); absent is a task. */
  readonly kind?: Run["kind"];
  /** The emoji your Sylo picked for it when it started the task (client protocol, rule 692). */
  readonly emoji?: string;
  /** Where it came from (client protocol, rule 1029); absent reads as the conversation. */
  readonly source?: WorkSource;
  /** A browser task's site, the host its page is on (rule 504). */
  readonly site?: string;
  /** The last site the run named: an update that names none (a wait for the person, a stop) leaves where the page was, for the row it ends as. */
  readonly lastSite?: string;
  /** A browser task asks the person to take over (rule 342). */
  readonly handover?: true;
  /** A browser your Sylo opened for the person (rule 505). */
  readonly open?: true;
  /** The person holds its browser, from any of their devices (rule 341): what the loop says, whether or not a view of theirs still drives it. */
  readonly control?: "person";
  /** The screen that holds it (capability `screen_holds`), as its update named it; only with `control`. Read by core/browser/holder.ts `holderOf`, nowhere else. */
  readonly heldBy?: string;
  readonly stop: StopAsk;
  /** One synced list left it out (sync generation `gen`, this device's clock `at`): it is going until a later sync leaves it out too, or `MISS_GRACE_MS` pass. */
  readonly missed?: { readonly gen: number; readonly at: number };
};

export type EndedRun = {
  readonly runId: string;
  readonly title: string;
  readonly startedAt: number;
  readonly beats: readonly Beat[];
  readonly thread: string | null;
  readonly ending: RunEnding;
  /** When it ended by your Sylo's clock, or this device's when it noticed an `unseen` run gone. */
  readonly endedAt: number;
  /** A stop had been sent from this device before it ended. */
  readonly stopSent: boolean;
  readonly brief?: string;
  /** The steps the run told of before it ended, oldest first. */
  readonly steps?: readonly RunStep[];
  /** One line of what a helper found, when it ended done and said so (rule 634). */
  readonly summary?: string;
  /** Its own account of what happened, in the first person, when it ended and wrote one (rule 874). */
  readonly debrief?: string;
  /** The Sparks it used in all (rule 634). */
  readonly sparks?: number;
  readonly parent?: string;
  /** The turn that started it (rule 172), as `GoingRun` has it. */
  readonly turn?: string;
  /** The message that opened the reply it was started in (rule 172), as `GoingRun` has it. */
  readonly opener?: string;
  /** The document a page job owns (rule 172), as `GoingRun` has it. */
  readonly page?: string;
  /** The app the task made or failed to make (rule 172), as `GoingRun` has it, as it stood at the end. */
  readonly app?: Run["app"];
  readonly kind?: Run["kind"];
  /** The emoji your Sylo picked for it when it started the task (client protocol, rule 692). */
  readonly emoji?: string;
  /** Where it came from (client protocol, rule 1029); absent reads as the conversation. */
  readonly source?: WorkSource;
  /** A browser task's last site, the host its page was on when it ended (rule 504): what a finished row and its detail say it was on. */
  readonly site?: string;
  /** The account's limit that stopped it, as its `run_end` said (rule 507, capability `run_end_limit`): this week's Sparks or today's limit. Absent for any other end. */
  readonly limit?: "sparks_out" | "day_limit";
};

export type RunBook = {
  /** The runs still going, in the order your Sylo announced them. */
  readonly going: readonly GoingRun[];
  /** The runs that ended while the app has been open, newest first. */
  readonly ended: readonly EndedRun[];
};

export const EMPTY_BOOK: RunBook = { going: [], ended: [] };

/** The last site a run's page was on, going or ended: what the run last named, kept across an update that named none; none when the book holds no such run. */
export function lastSiteIn(book: RunBook, runId: string | undefined): string | undefined {
  const going = book.going.find((run) => run.runId === runId);
  if (going !== undefined) return going.site ?? going.lastSite;
  return book.ended.find((run) => run.runId === runId)?.site;
}

/** How an ended run ended, or none when the book holds it going or not at all. */
export function endingIn(book: RunBook, runId: string | undefined): RunEnding | undefined {
  return book.ended.find((run) => run.runId === runId)?.ending;
}

/** How many ended runs the book keeps: the newest, for this run of the app. */
export const MAX_ENDED = 1000;
/** How long a sent stop may go unanswered before the page stops saying "Stopping…". */
export const STOP_GRACE_MS = 30_000;
/** How long a run one synced list left out stays going with nothing heard of it, before it reads as ended `unseen`. */
export const MISS_GRACE_MS = 120_000;

const NO_STOP: StopAsk = { kind: "none" };

/**
 * A model's short words about a run (its label, its question, what it found), washed once where the book takes them: the words alone, on one line, with no
 * emoji or Markdown mark. Every surface that draws them reads the book, so none draws a raw one; undefined when nothing of it was a word.
 */
export function shownWords(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  const words = plainLine(text);
  return words === "" ? undefined : words;
}

/** A run's one line of what it found as an optional member: only when it reads as words (an old record can hold a fence's tag, "sylo-ui"). */
function summaryMember(text: string | undefined): { readonly summary?: string } {
  const line = outcomeWords(shownWords(text));
  return line === undefined ? {} : { summary: line };
}

/** `shownWords` as an optional member: nothing when there are no words. */
function wordsMember<K extends string>(key: K, text: string | undefined): { readonly [P in K]?: string } {
  const words = shownWords(text);
  return words === undefined ? {} : ({ [key]: words } as { readonly [P in K]: string });
}

/** What the chat says of one run (core/chat/store.ts `RunEvent`, named here by shape so this file needs nothing of the store). */
export type HeardRun =
  | { readonly kind: "run_start" | "run_update" | "run_dropped"; readonly run: Run }
  | {
      readonly kind: "run_end";
      readonly run: Run;
      readonly outcome: "done" | "failed" | "stopped";
      readonly at: number;
      readonly reason?: "unused" | "sparks_out" | "day_limit" | undefined;
      readonly summary?: string | undefined;
      readonly debrief?: string | undefined;
      readonly sparks?: number | undefined;
    };

function going(run: Run, stop: StopAsk, beats: readonly Beat[], lastSite?: string): GoingRun {
  const where = run.site ?? lastSite;
  return {
    runId: run.runId,
    // a browser opened with no title of its own is named by its site, never "Your browser" (./run-title.ts)
    title: runTitle(run.title, run.site),
    startedAt: run.startedAt,
    beats,
    thread: run.thread ?? null,
    state: run.state,
    ...wordsMember("label", run.label),
    ...(progressOf(run) === undefined ? null : { progress: progressOf(run) }),
    ...(run.brief === undefined ? null : { brief: run.brief }),
    ...(run.steps === undefined || run.steps.length === 0 ? null : { steps: run.steps }),
    ...wordsMember("question", run.question),
    ...(run.sparks === undefined ? null : { sparks: run.sparks }),
    ...(run.parent === undefined ? null : { parent: run.parent }),
    ...(run.turn === undefined ? null : { turn: run.turn }),
    ...(run.opener === undefined ? null : { opener: run.opener }),
    ...(run.page === undefined ? null : { page: run.page }),
    ...(run.app === undefined ? null : { app: run.app }),
    ...(run.kind === undefined ? null : { kind: run.kind }),
    ...(run.emoji === undefined ? null : { emoji: run.emoji }),
    ...(run.source === undefined ? null : { source: run.source }),
    ...(run.site === undefined ? null : { site: run.site }),
    ...(where === undefined ? null : { lastSite: where }),
    ...(run.handover === undefined ? null : { handover: run.handover }),
    ...(run.open === undefined ? null : { open: run.open }),
    ...(run.control === undefined ? null : { control: run.control }),
    ...(run.control === undefined || run.heldBy === undefined ? null : { heldBy: run.heldBy }),
    stop,
  };
}

/** A run's own percentage, if it carries one: a number from 0 to 100, else none (nothing is guessed). */
function progressOf(run: Run): number | undefined {
  const value = run.progress;
  return typeof value === "number" && Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : undefined;
}

function sameGoing(a: GoingRun, b: GoingRun): boolean {
  return (
    a.title === b.title &&
    a.thread === b.thread &&
    a.state === b.state &&
    a.label === b.label &&
    a.progress === b.progress &&
    a.brief === b.brief &&
    sameSteps(a.steps, b.steps) &&
    a.question === b.question &&
    a.sparks === b.sparks &&
    a.parent === b.parent &&
    a.turn === b.turn &&
    a.opener === b.opener &&
    a.page === b.page &&
    a.app?.id === b.app?.id &&
    a.app?.state === b.app?.state &&
    a.app?.why === b.app?.why &&
    a.kind === b.kind &&
    a.site === b.site &&
    a.lastSite === b.lastSite &&
    a.handover === b.handover &&
    a.open === b.open &&
    a.control === b.control &&
    a.heldBy === b.heldBy &&
    a.stop === b.stop &&
    a.beats === b.beats
  );
}

/**
 * Whether two lists of steps say the same, step by step. A connection that comes back builds every run again from what your Sylo sends, so the steps
 * are new objects that read as before: told apart by identity, each made a new book, and every screen that reads the book drew again for nothing.
 */
function sameSteps(a: readonly RunStep[] | undefined, b: readonly RunStep[] | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.length !== b.length) return false;
  return a.every((step, i) => sameStep(step, b[i] as RunStep));
}

function sameStep(a: RunStep, b: RunStep): boolean {
  if (a === b) return true;
  return (
    a.stepId === b.stepId &&
    a.state === b.state &&
    a.label === b.label &&
    a.at === b.at &&
    a.kind === b.kind &&
    a.site === b.site &&
    a.detail === b.detail &&
    a.words === b.words &&
    a.call === b.call &&
    a.result === b.result
  );
}

/** The beats once `run` is heard at `now`: one more when its state or label isn't the last one heard. */
function beatsAfter(before: readonly Beat[], run: Run, now: number): readonly Beat[] {
  const last = before[before.length - 1];
  const label = shownWords(run.label);
  if (last !== undefined && last.state === run.state && last.label === label) return before;
  // the first beat is the run's start; later ones are when this device heard of them
  const beat: Beat = { at: last === undefined ? run.startedAt : now, state: run.state, ...(label === undefined ? null : { label }) };
  return [...before, beat].slice(-MAX_BEATS);
}

function end(
  book: RunBook,
  run: GoingRun,
  ending: RunEnding,
  now: number,
  found: {
    readonly reason?: "unused" | "sparks_out" | "day_limit" | undefined;
    readonly summary?: string | undefined;
    readonly debrief?: string | undefined;
    readonly sparks?: number | undefined;
  } = {},
): RunBook {
  const sparks = found.sparks ?? run.sparks;
  const ended: EndedRun = {
    runId: run.runId,
    title: run.title,
    startedAt: run.startedAt,
    beats: run.beats,
    thread: run.thread,
    ending,
    endedAt: now,
    stopSent: run.stop.kind === "asked" || run.stop.kind === "unconfirmed",
    ...(run.brief === undefined ? null : { brief: run.brief }),
    ...(run.steps === undefined ? null : { steps: run.steps }),
    ...summaryMember(found.summary),
    ...wordsMember("debrief", found.debrief),
    ...(sparks === undefined ? null : { sparks }),
    ...(run.parent === undefined ? null : { parent: run.parent }),
    ...(run.turn === undefined ? null : { turn: run.turn }),
    ...(run.opener === undefined ? null : { opener: run.opener }),
    ...(run.page === undefined ? null : { page: run.page }),
    ...(run.app === undefined ? null : { app: run.app }),
    ...(run.kind === undefined ? null : { kind: run.kind }),
    ...(run.emoji === undefined ? null : { emoji: run.emoji }),
    ...(run.source === undefined ? null : { source: run.source }),
    ...((run.site ?? run.lastSite) === undefined ? null : { site: (run.site ?? run.lastSite) as string }),
    ...(found.reason === "sparks_out" || found.reason === "day_limit" ? { limit: found.reason } : null),
  };
  return {
    going: book.going.filter((each) => each.runId !== run.runId),
    ended: [ended, ...book.ended.filter((each) => each.runId !== run.runId)].slice(0, MAX_ENDED),
  };
}

/**
 * The book after one of the chat's run events. An end says how and when the run ended; a run let go of leaves with no ending, since it may
 * still be going; a start or a change is taken as the snapshot will show it.
 */
export function heard(book: RunBook, event: HeardRun, now: number): RunBook {
  const known = book.going.find((each) => each.runId === event.run.runId);
  // the run as the chat held it at its end carries the last steps, which the snapshot may not have shown yet
  if (event.kind === "run_end")
    return end(book, going(event.run, known?.stop ?? NO_STOP, known?.beats ?? beatsAfter([], event.run, now), known?.lastSite), event.outcome, event.at, event);
  if (event.kind === "run_dropped") return known ? { going: book.going.filter((each) => each !== known), ended: book.ended } : book;
  return upsert(book, event.run, now);
}

function upsert(book: RunBook, run: Run, now: number): RunBook {
  const at = book.going.findIndex((each) => each.runId === run.runId);
  // a run listed again was never over: what this device guessed of its end is dropped, and what it heard of the run before comes back
  const back = book.ended.find((each) => each.runId === run.runId);
  const ended = back ? book.ended.filter((each) => each.runId !== run.runId) : book.ended;
  if (at < 0) return { going: [...book.going, going(run, NO_STOP, beatsAfter(back?.beats ?? [], run, now), back?.site)], ended };
  const next = going(run, book.going[at].stop, beatsAfter(book.going[at].beats, run, now), book.going[at].lastSite);
  if (sameGoing(book.going[at], next) && ended === book.ended && book.going[at].missed === undefined) return book;
  return { going: book.going.map((each, i) => (i === at ? next : each)), ended };
}

/**
 * The book with each ended run that reads as a plain task, but that your Sylo's record lists as a browser task (features/sylo/browserRecords.ts),
 * read as the browser task it was. A run's own record (rule 322) cannot say it was one: a browser task that ended while this device was not
 * listening is read back as a task, with no still and no last page in its detail. The same book comes back when nothing changes.
 */
export function withBrowsers(book: RunBook, browsers: ReadonlyMap<string, string | undefined>): RunBook {
  const plain = (run: EndedRun) => browsers.has(run.runId) && (run.kind === undefined || run.kind === "task");
  // the record names the sites its page reached: a finished row says where the last one was when its own run named none (a restart forgets it)
  const unplaced = (run: EndedRun) => run.site === undefined && browsers.get(run.runId) !== undefined && (plain(run) || run.kind === "browser");
  if (browsers.size === 0 || !book.ended.some((run) => plain(run) || unplaced(run))) return book;
  return {
    going: book.going,
    ended: book.ended.map((run) => {
      const site = unplaced(run) ? browsers.get(run.runId) : undefined;
      if (!plain(run) && site === undefined) return run;
      return { ...run, ...(plain(run) ? { kind: "browser" as const } : null), ...(site === undefined ? null : { site }) };
    }),
  };
}

/** What the server keeps of a run that has ended (client protocol, rule 322), as far as the book needs it. */
export type PastRun = {
  readonly runId: string;
  readonly title: string;
  readonly startedAt: number;
  readonly outcome: "done" | "failed" | "stopped";
  readonly endedAt: number;
  readonly thread?: string | undefined;
  readonly brief?: string | undefined;
  readonly steps?: readonly RunStep[] | undefined;
  readonly summary?: string | undefined;
  readonly debrief?: string | undefined;
  readonly sparks?: number | undefined;
  readonly parent?: string | undefined;
  readonly turn?: string | undefined;
  /** The message that opened the reply the task was started in, as the server's record names it. */
  readonly opener?: string | undefined;
  readonly kind?: Run["kind"] | undefined;
  readonly emoji?: string | undefined;
  readonly source?: WorkSource | undefined;
  /** A browser task's last site, as its own record names the sites its page reached (the last of them). */
  readonly site?: string | undefined;
};

/**
 * The book once runs that ended before this device was listening (an app restarted since, or away) are read back from the server's record:
 * each is added as the run it was, with its real end, unless the book already holds that run. They never replace what this device heard,
 * and the newest `MAX_ENDED` stay.
 */
export function restored(book: RunBook, past: readonly PastRun[]): RunBook {
  const held = new Set([...book.going, ...book.ended].map((run) => run.runId));
  const added = past
    .filter((run) => !held.has(run.runId))
    .map(
      (run): EndedRun => ({
        runId: run.runId,
        title: runTitle(run.title, undefined),
        startedAt: run.startedAt,
        beats: [],
        thread: run.thread ?? null,
        ending: run.outcome,
        endedAt: run.endedAt,
        stopSent: false,
        ...(run.brief === undefined ? null : { brief: run.brief }),
        ...(run.steps === undefined || run.steps.length === 0 ? null : { steps: run.steps }),
        ...summaryMember(run.summary),
        ...wordsMember("debrief", run.debrief),
        ...(run.sparks === undefined ? null : { sparks: run.sparks }),
        ...(run.parent === undefined ? null : { parent: run.parent }),
        ...(run.turn === undefined ? null : { turn: run.turn }),
        ...(run.opener === undefined ? null : { opener: run.opener }),
        ...(run.kind === undefined ? null : { kind: run.kind }),
        ...(run.emoji === undefined ? null : { emoji: run.emoji }),
        ...(run.source === undefined ? null : { source: run.source }),
        ...(run.site === undefined ? null : { site: run.site }),
      }),
    );
  if (added.length === 0) return book;
  return { going: book.going, ended: [...book.ended, ...added].sort((a, b) => b.endedAt - a.endedAt).slice(0, MAX_ENDED) };
}

/** Where the connection stands, as the chat's snapshot says it. */
export type Connected = {
  /** The connection is open: a stop goes straight out. */
  readonly isOpen: boolean;
  /**
   * This connection's sync is over and your Sylo could read what it holds: the list is your Sylo's. Not so while a sealed Sylo without
   * keys has sent only its presence (client protocol, rule 48): its sync ends having named no run, and that says nothing of any of them.
   */
  readonly isSynced: boolean;
  /** How many syncs this link has seen complete: a run a list left out is ended only by a later sync (or `MISS_GRACE_MS`), never by the first one. Absent reads as 0. */
  readonly gen?: number;
};

/**
 * The book after a snapshot: the listed runs as they read now, a run gone from the list ended (unseen, unless its end was heard first), and
 * each sent stop moved on (see the header). A run is only called ended once the list is your Sylo's (`at.isSynced`): until then a run the
 * chat no longer lists stays as it was last heard, and the next list that is your Sylo's settles it.
 */
export function seen(book: RunBook, runs: readonly Run[], at: Connected, now: number): RunBook {
  let next = book;
  for (const run of runs) next = upsert(next, run, now);
  if (at.isSynced) {
    const listed = new Set(runs.map((run) => run.runId));
    const gen = at.gen ?? 0;
    for (const run of next.going) {
      if (listed.has(run.runId)) continue;
      if (run.missed === undefined) {
        next = { going: next.going.map((each) => (each === run ? { ...each, missed: { gen, at: now } } : each)), ended: next.ended };
      } else if (gen > run.missed.gen || now - run.missed.at >= MISS_GRACE_MS) {
        next = end(next, run, "unseen", now);
      }
    }
  }
  return settleStops(next, at, now);
}

/** Each sent stop, moved on by the connection and the clock. `seen` does this too; a timer calls it when a stop's grace runs out. */
export function settleStops(book: RunBook, at: Connected, now: number): RunBook {
  let changed = false;
  const goingNow = book.going.map((run) => {
    const stop = run.stop;
    if (stop.kind !== "asked") return run;
    let moved: StopAsk = stop;
    if (!at.isOpen && !stop.away) moved = { ...stop, away: true };
    // caught up again with the run still listed: whatever became of the stop, it didn't stop the run, and it is never sent again unasked
    else if (stop.away && at.isOpen && at.isSynced) moved = { kind: "unconfirmed" };
    else if (now - stop.at >= STOP_GRACE_MS) moved = { kind: "unconfirmed" };
    if (moved === stop) return run;
    changed = true;
    return { ...run, stop: moved };
  });
  return changed ? { going: goingNow, ended: book.ended } : book;
}

/** Whether a press on Stop does anything for this run: not while one is on its way. */
export function takesStop(run: GoingRun | undefined): boolean {
  return run !== undefined && run.stop.kind !== "asked";
}

/** The book once a stop is asked of `runId`, on its way from `now`. Nothing changes for a run not going, or one with a stop on its way. */
export function stopAsked(book: RunBook, runId: string, now: number): RunBook {
  const run = book.going.find((each) => each.runId === runId);
  if (!takesStop(run)) return book;
  const stop: StopAsk = { kind: "asked", at: now, away: false };
  return { going: book.going.map((each) => (each.runId === runId ? { ...each, stop } : each)), ended: book.ended };
}

/**
 * The book after the chat said a stop just asked of `runId` didn't go out: `offline`, nothing was sent (it takes another press); `gone`,
 * the chat no longer holds the run, so nothing was asked of it.
 */
export function stopNotSent(book: RunBook, runId: string, why: "offline" | "gone"): RunBook {
  const run = book.going.find((each) => each.runId === runId);
  if (run?.stop.kind !== "asked") return book;
  const stop: StopAsk = why === "offline" ? { kind: "unsent" } : NO_STOP;
  return { going: book.going.map((each) => (each.runId === runId ? { ...each, stop } : each)), ended: book.ended };
}

/**
 * When the book next changes by the clock alone, or null: a sent stop's grace running out, or that of a run the list left out. The second only while the list
 * is your Sylo's (`seen` ends no run before): with no connection its time passes and nothing changes, and a timer set for it would fire again at once.
 */
export function nextSettleAt(book: RunBook, at: Pick<Connected, "isSynced">): number | null {
  const waits = book.going.flatMap((run) => [
    ...(run.stop.kind === "asked" ? [run.stop.at + STOP_GRACE_MS] : []),
    ...(run.missed === undefined || !at.isSynced ? [] : [run.missed.at + MISS_GRACE_MS]),
  ]);
  return waits.length ? Math.min(...waits) : null;
}

/** Something a run wrote to the person, as the chat holds it: the run's own message, once it is whole. */
/** `raw`: the message as written (Markdown and laid-out blocks), which the head of its task reads for its structure; `text` is its plain words. */
export type Written = { readonly id: string; readonly at: number; readonly text: string; readonly raw?: string };

/** What each run has written, oldest first, by run. */
export type WrittenBy = ReadonlyMap<string, readonly Written[]>;

export const NOTHING_WRITTEN: WrittenBy = new Map();

/**
 * The messages the runs wrote, from the chat's items: each run's finished messages with the time your Sylo gave them. A task's progress line is not one: it is
 * the status the chat shows in place (features/chat/thread-map.ts), and its steps already say what the task did, so no page of the task draws it as a message
 * (nor takes the last one for what the task closed with).
 */
export function writtenBy(items: readonly ThreadItem[]): WrittenBy {
  const by = new Map<string, Written[]>();
  for (const item of items) {
    const one = writtenOf(item);
    if (one === undefined) continue;
    const list = by.get(one.runId) ?? [];
    list.push(one.written);
    by.set(one.runId, list);
  }
  return by.size === 0 ? NOTHING_WRITTEN : by;
}

/**
 * What one item wrote for its run, or none, read once per item object: the thread keeps an item's object while its words are the same, and the plain
 * text of every run message is otherwise laid out again on each frame (a sync's hundred of them made the phone's JavaScript thread wait seconds).
 */
const writtenOfItem = new WeakMap<ThreadItem, { readonly runId: string; readonly written: Written } | null>();
function writtenOf(item: ThreadItem): { readonly runId: string; readonly written: Written } | undefined {
  if (item.kind !== "sylo" || item.runId === undefined || item.isStreaming || item.at === undefined || isProgressKey(item.key)) return undefined;
  const known = writtenOfItem.get(item);
  if (known !== undefined) return known ?? undefined;
  // its words as they read, not as they were written: a laid-out block is its plain text, never its fence and statements
  const text = plainText(item.text);
  // whole: the run's page and the row clamp what they draw at the width they have, and a cut made here would be one the clamp cannot see
  const one = text ? { runId: item.runId, written: { id: item.key, at: item.at, text, raw: item.text } } : null;
  writtenOfItem.set(item, one);
  return one ?? undefined;
}

export function sameWritten(a: WrittenBy, b: WrittenBy): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [runId, list] of a) {
    const other = b.get(runId);
    if (
      !other ||
      other.length !== list.length ||
      list.some((w, i) => w.id !== other[i].id || w.at !== other[i].at || w.text !== other[i].text || w.raw !== other[i].raw)
    )
      return false;
  }
  return true;
}
