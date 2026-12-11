/**
 * What the update a pull started comes to. The pull is answered at once ("started"); the posts follow as the edge writes them, the first within
 * a minute or so. The screen says "Refreshing…" until the first new post is held, and every pull ends in one of four ways within `PULL_RUN_MAX_MS` of
 * its answer, by the clock and never by the update: posts came (the line goes), the update ended with none (nothing new, over posts; the screen decides the words), it ended with a few
 * (that is all there is), or it never ended or was never seen (a quiet "try again"). The update is seen going through the edge's `generating` marker.
 * Nothing here is kept: a run lives in the screen's memory, so one an earlier session left is never met again after the app is quit and reopened.
 */

import type { FeedEnd } from "@sylo/protocol/client/frames";

/**
 * The update a pull started: the newest post held when it began (a later one is new), whether one has come, whether it was seen going, and when
 * the pull was answered (the clock its limits run from, so a marker that flaps never lengthens the wait).
 */
export type PullRun = {
  readonly since: number;
  readonly going: boolean;
  readonly arrived: boolean;
  readonly startedAt: number;
  /** The update the app asked for on opening, not the person by pulling: watched the same way, but it shows no "Refreshing…" and says nothing it could not know. */
  readonly silent?: true;
  /** What the edge's marker said when the run began: when the last update began, and how it ended (capability `feed_end`), so an end told of an earlier update is never taken for this one. */
  readonly lastAt?: number;
  readonly ended?: FeedEnd;
};

/** An update that ends with fewer new posts than this says so: the feed holds all there is for now, and it is not padded. */
export const WHOLE_EDITION = 4;

/** How long a pull waits to see its update go before it takes it as over, and the longest it watches one that does, both from the pull's answer. */
export const PULL_RUN_START_MS = 8_000;
export const PULL_RUN_MAX_MS = 3 * 60_000;

export function startPullRun(
  since: number,
  generating: boolean,
  now: number,
  how: { readonly silent?: true; readonly lastAt?: number | undefined; readonly ended?: FeedEnd | undefined } = {},
): PullRun {
  return {
    since,
    going: generating,
    arrived: false,
    startedAt: now,
    ...(how.silent === true ? { silent: true as const } : {}),
    ...(how.lastAt === undefined ? {} : { lastAt: how.lastAt }),
    ...(how.ended === undefined ? {} : { ended: how.ended }),
  };
}

/** Whether the screen says "Refreshing…": the person's pull is looking for new posts and none has come. An update the app asked for on its own never does. */
export const isRefreshing = (run: PullRun | null): boolean => run !== null && run.silent !== true && !run.arrived;

/** What the end of a run is told as: the word to say (the screen has the copy) and whether it offers to ask again. */
export type SaidAtEnd = { readonly say: "nothing_new" | "everything_new" | "timed_out"; readonly retry: boolean };

/**
 * What a run that just ended says, if anything. "Nothing new" only over posts (an empty feed is never "up to date", rule 330); over none a pull says it could not
 * finish, with a way to ask again. An update the app asked for itself says only that nothing new came, and never offers a retry, a short edition's word or a failure:
 * the person asked for nothing, so there is nothing to retry or apologise for.
 */
export function saidAtEnd(
  step: Pick<PullStep, "upToDate" | "short" | "timedOut" | "changed" | "failed">,
  over: { readonly silent: boolean; readonly posts: number },
): SaidAtEnd | null {
  if (!step.changed) return null;
  // the edge said the update did not finish: never "nothing new". A pull says it could not, with a way to ask again; one the app asked for says nothing.
  if (step.failed === true) return over.silent ? null : { say: "timed_out", retry: true };
  if (step.upToDate) {
    if (over.posts > 0) return { say: "nothing_new", retry: false };
    return over.silent ? null : { say: "timed_out", retry: true };
  }
  if (over.silent) return null;
  if (step.short === true) return { say: "everything_new", retry: false };
  if (step.timedOut === true) return { say: "timed_out", retry: true };
  return null;
}

/** What a look at the run came to: `run` is the state to hold (null when the pull is over) and `changed` that it differs from the one given, so the caller looks again at once. */
export type PullStep = {
  run: PullRun | null;
  changed: boolean;
  /** Ended seeing no new post. Not the same as "up to date": a failed update ends the same way, and the edge does not say which (rule 330). */
  upToDate: boolean;
  /** Ended with some new posts but fewer than a whole edition. */
  short?: true;
  /** Ended with no new post because the edge said the update could not finish (capability `feed_end`): not "nothing new". */
  failed?: true;
  /** Ended on the clock with no post, the update still going or never ending: the person is told so and offered a retry. */
  timedOut?: true;
};

/**
 * The run after a look at the list at `now`. It ends when the update is seen to end, or on the clock: a pull never seen going is over after
 * `PULL_RUN_START_MS` (an update too quick to be seen), and one that is going is over after `PULL_RUN_MAX_MS` whatever the marker does.
 */
export function stepPullRun(
  run: PullRun,
  seen: {
    readonly newest: number;
    readonly generating: boolean;
    readonly now: number;
    readonly fresh?: number;
    /** What the marker says now of when the last update began and how it ended (capability `feed_end`): undefined from an edge that does not say. */
    readonly lastAt?: number | undefined;
    readonly ended?: FeedEnd | undefined;
  },
): PullStep {
  const arrived = run.arrived || seen.newest > run.since;
  const going = run.going || seen.generating;
  if (arrived !== run.arrived || going !== run.going) {
    return { run: { ...run, arrived, going }, upToDate: false, changed: true };
  }
  if (going && !seen.generating) {
    const failed = !arrived && endTold(run, seen) === "failed";
    return {
      run: null,
      upToDate: !arrived && !failed,
      changed: true,
      ...(failed ? { failed: true as const } : {}),
      ...(arrived && (seen.fresh ?? WHOLE_EDITION) < WHOLE_EDITION ? { short: true as const } : {}),
    };
  }
  if (pullRunWait(run, seen.now) <= 0) {
    // posts came: the line has gone already and nothing more needs saying; none came: it was too quick to see (no post) or it never ended (timed out)
    const failed = !going && !arrived && endTold(run, seen) === "failed";
    return {
      run: null,
      upToDate: !going && !arrived && !failed,
      changed: true,
      ...(failed ? { failed: true as const } : {}),
      ...(going && !arrived ? { timedOut: true as const } : {}),
    };
  }
  return { run, upToDate: false, changed: false };
}

/**
 * How the update this run watched ended, as the edge's marker says it (capability `feed_end`), or undefined when it does not say: an end told when the run began
 * belongs to an earlier update unless the last update has begun since.
 */
function endTold(run: PullRun, seen: { readonly lastAt?: number | undefined; readonly ended?: FeedEnd | undefined }): FeedEnd | undefined {
  if (seen.ended === undefined) return undefined;
  const moved = seen.lastAt !== undefined && (run.lastAt === undefined || seen.lastAt > run.lastAt);
  return moved || run.ended === undefined ? seen.ended : undefined;
}

/** How long, from `now`, until the run must be let go on the clock: counted from the pull's answer, so a marker that comes and goes never lengthens it. */
export const pullRunWait = (run: PullRun, now: number): number => Math.max(0, run.startedAt + (run.going ? PULL_RUN_MAX_MS : PULL_RUN_START_MS) - now);
