import { describe, expect, it } from "vitest";

import { isRefreshing, PULL_RUN_MAX_MS, PULL_RUN_START_MS, pullRunWait, saidAtEnd, startPullRun, stepPullRun } from "./pull-run";

const T0 = 1_000;
const NOW = 5_000_000;

describe("the update a pull started", () => {
  it("is refreshing until the first new post is held, then lets the rest come without a word", () => {
    let run = startPullRun(T0, true, NOW);
    expect(stepPullRun(run, { newest: T0, generating: true, now: NOW + 1 })).toEqual({ run, upToDate: false, changed: false });
    // a post written after the pull began
    const arrived = stepPullRun(run, { newest: T0 + 5, generating: true, now: NOW + 2 });
    expect(arrived.run).toEqual({ since: T0, going: true, arrived: true, startedAt: NOW });
    expect(arrived.changed).toBe(true);
    run = arrived.run ?? run;
    expect(stepPullRun(run, { newest: T0 + 9, generating: true, now: NOW + 3 }).changed).toBe(false);
    // the update ends: nothing is said, a post came
    expect(stepPullRun(run, { newest: T0 + 9, generating: false, now: NOW + 4 })).toEqual({ run: null, upToDate: false, changed: true });
  });

  it("says the feed is up to date when the update ends with nothing new", () => {
    const run = startPullRun(T0, true, NOW);
    expect(stepPullRun(run, { newest: T0, generating: false, now: NOW + 40_000 })).toEqual({ run: null, upToDate: true, changed: true });
  });

  it("says so when the update ends with some new posts but fewer than a whole edition", () => {
    const run = { ...startPullRun(T0, true, NOW), arrived: true };
    expect(stepPullRun(run, { newest: T0 + 9, generating: false, fresh: 2, now: NOW + 9 })).toEqual({ run: null, upToDate: false, changed: true, short: true });
    expect(stepPullRun(run, { newest: T0 + 9, generating: false, fresh: 4, now: NOW + 9 })).toEqual({ run: null, upToDate: false, changed: true });
  });

  it("does not take an older post, paged in while it waits, for a new one", () => {
    const run = startPullRun(T0, true, NOW);
    expect(stepPullRun(run, { newest: T0 - 500, generating: true, now: NOW + 1 }).changed).toBe(false);
  });

  it("waits to see an update go that was not going when the answer came, and does not end before", () => {
    const run = startPullRun(T0, false, NOW);
    expect(stepPullRun(run, { newest: T0, generating: false, now: NOW + 1_000 })).toEqual({ run, upToDate: false, changed: false });
    const going = stepPullRun(run, { newest: T0, generating: true, now: NOW + 1_000 });
    expect(going.run).toEqual({ since: T0, going: true, arrived: false, startedAt: NOW });
    expect(stepPullRun(going.run ?? run, { newest: T0, generating: false, now: NOW + 30_000 }).upToDate).toBe(true);
  });

  it("ends an update it never saw after a short wait, up to date only if nothing came", () => {
    const run = startPullRun(T0, false, NOW);
    expect(pullRunWait(run, NOW)).toBe(PULL_RUN_START_MS);
    expect(stepPullRun(run, { newest: T0, generating: false, now: NOW + PULL_RUN_START_MS - 1 }).changed).toBe(false);
    expect(stepPullRun(run, { newest: T0, generating: false, now: NOW + PULL_RUN_START_MS })).toEqual({ run: null, upToDate: true, changed: true });
  });
});

describe("a pull always ends", () => {
  // The flag that kept the pull "refreshing" is the edge's `generating`, which a run held back for long left true; the pull is bounded by the clock.
  it("ends an update that is still going when its limit comes, with a retry and not with 'up to date'", () => {
    const run = startPullRun(T0, true, NOW);
    expect(pullRunWait(run, NOW)).toBe(PULL_RUN_MAX_MS);
    expect(PULL_RUN_MAX_MS).toBeLessThanOrEqual(3 * 60_000);
    expect(stepPullRun(run, { newest: T0, generating: true, now: NOW + PULL_RUN_MAX_MS - 1 }).changed).toBe(false);
    expect(stepPullRun(run, { newest: T0, generating: true, now: NOW + PULL_RUN_MAX_MS })).toEqual({
      run: null,
      upToDate: false,
      changed: true,
      timedOut: true,
    });
  });

  it("is not made longer by a marker that goes and comes back", () => {
    // seen going only 100 s in: the limit still counts from the answer
    const run = startPullRun(T0, false, NOW);
    const late = stepPullRun(run, { newest: T0, generating: true, now: NOW + 100_000 });
    expect(late.changed).toBe(true);
    expect(pullRunWait(late.run ?? run, NOW + 100_000)).toBe(PULL_RUN_MAX_MS - 100_000);
  });

  it("ends in silence when posts came and the update still has not ended", () => {
    const run = { ...startPullRun(T0, true, NOW), arrived: true };
    expect(stepPullRun(run, { newest: T0 + 9, generating: true, now: NOW + PULL_RUN_MAX_MS })).toEqual({ run: null, upToDate: false, changed: true });
  });

  it("meets a flag an earlier session left true as a pull that times out, never as one that waits for ever", () => {
    // a relaunch holds no run; the pull the person makes next joins the edge's stale `generating` and has the whole limit, no more
    let run: ReturnType<typeof startPullRun> | null = startPullRun(T0, true, NOW);
    let at = NOW;
    let steps = 0;
    while (run !== null && steps < 1_000) {
      at += pullRunWait(run, at) + 1;
      const next = stepPullRun(run, { newest: T0, generating: true, now: at });
      run = next.run;
      steps += 1;
    }
    expect(run).toBeNull();
    expect(at - NOW).toBeLessThanOrEqual(PULL_RUN_MAX_MS + 1);
  });
});

describe("the update an open started", () => {
  it("is watched like a pull's but is not refreshing: the app opened and asked, the person did not", () => {
    const run = startPullRun(T0, true, NOW, { silent: true });
    expect(run).toEqual({ since: T0, going: true, arrived: false, startedAt: NOW, silent: true });
    expect(isRefreshing(run)).toBe(false);
    expect(isRefreshing(startPullRun(T0, true, NOW))).toBe(true);
    expect(isRefreshing({ ...startPullRun(T0, true, NOW), arrived: true })).toBe(false);
    expect(isRefreshing(null)).toBe(false);
    // it stays quiet as the posts come
    const arrived = stepPullRun(run, { newest: T0 + 5, generating: true, now: NOW + 2 });
    expect(arrived.run).toEqual({ since: T0, going: true, arrived: true, startedAt: NOW, silent: true });
    expect(stepPullRun(run, { newest: T0, generating: false, now: NOW + 40_000 })).toEqual({ run: null, upToDate: true, changed: true });
  });

  it("says only that nothing new came, and only over posts: never a retry for an update the person did not ask for", () => {
    const nothing = stepPullRun(startPullRun(T0, true, NOW, { silent: true }), { newest: T0, generating: false, now: NOW + 40_000 });
    expect(saidAtEnd(nothing, { silent: true, posts: 12 })).toEqual({ say: "nothing_new", retry: false });
    expect(saidAtEnd(nothing, { silent: true, posts: 0 })).toBeNull();
    // a pull over no post still offers to ask again, and a pull over posts says the same line
    const pulled = stepPullRun(startPullRun(T0, true, NOW), { newest: T0, generating: false, now: NOW + 40_000 });
    expect(saidAtEnd(pulled, { silent: false, posts: 12 })).toEqual({ say: "nothing_new", retry: false });
    expect(saidAtEnd(pulled, { silent: false, posts: 0 })).toEqual({ say: "timed_out", retry: true });
    // a silent update that never ended says nothing; a pull's says it could not finish
    const stuck = stepPullRun(startPullRun(T0, true, NOW, { silent: true }), { newest: T0, generating: true, now: NOW + PULL_RUN_MAX_MS });
    expect(stuck.timedOut).toBe(true);
    expect(saidAtEnd(stuck, { silent: true, posts: 12 })).toBeNull();
    expect(saidAtEnd({ ...stuck }, { silent: false, posts: 12 })).toEqual({ say: "timed_out", retry: true });
    // a short edition is a pull's word
    expect(saidAtEnd({ upToDate: false, changed: true, short: true }, { silent: false, posts: 12 })).toEqual({ say: "everything_new", retry: false });
    expect(saidAtEnd({ upToDate: false, changed: true, short: true }, { silent: true, posts: 12 })).toBeNull();
    // a step that changed nothing about the end says nothing
    expect(saidAtEnd({ upToDate: false, changed: true }, { silent: false, posts: 12 })).toBeNull();
  });
});

describe("an update the edge says did not finish (capability feed_end)", () => {
  it("is never told as nothing new: a pull says it could not finish with a way to try again, and an open the app asked for says nothing", () => {
    const run = startPullRun(T0, true, NOW, { lastAt: 10 });
    const step = stepPullRun(run, { newest: T0, generating: false, now: NOW + 2_000, lastAt: 20, ended: "failed" });
    expect(step).toEqual({ run: null, upToDate: false, failed: true, changed: true });
    expect(saidAtEnd(step, { silent: false, posts: 5 })).toEqual({ say: "timed_out", retry: true });
    expect(saidAtEnd(step, { silent: true, posts: 5 })).toBeNull();
    // over no post either
    expect(saidAtEnd(step, { silent: false, posts: 0 })).toEqual({ say: "timed_out", retry: true });
  });

  it("is told the same when it ended too quickly to be seen going", () => {
    const run = startPullRun(T0, false, NOW, { silent: true, lastAt: 10 });
    const step = stepPullRun(run, { newest: T0, generating: false, now: NOW + PULL_RUN_START_MS, lastAt: 20, ended: "failed" });
    expect(step).toEqual({ run: null, upToDate: false, failed: true, changed: true });
    expect(saidAtEnd(step, { silent: true, posts: 5 })).toBeNull();
  });

  it("says nothing new only when the edge said it looked and found nothing, or does not say how it ended", () => {
    const run = startPullRun(T0, true, NOW, { lastAt: 10 });
    const nothing = stepPullRun(run, { newest: T0, generating: false, now: NOW + 5_000, lastAt: 20, ended: "nothing" });
    expect(nothing).toEqual({ run: null, upToDate: true, changed: true });
    expect(saidAtEnd(nothing, { silent: true, posts: 5 })).toEqual({ say: "nothing_new", retry: false });
    // an edge that does not say (an older one): as it always was
    const silent = stepPullRun(run, { newest: T0, generating: false, now: NOW + 5_000 });
    expect(silent).toEqual({ run: null, upToDate: true, changed: true });
  });

  it("never takes the end of an earlier update for this one's: the last one began no later than when this one was asked", () => {
    // the marker still says the update before this one failed (nothing newer began), and the run began with that told: it is not this run's end
    const run = startPullRun(T0, true, NOW, { lastAt: 20, ended: "failed" });
    expect(stepPullRun(run, { newest: T0, generating: false, now: NOW + 5_000, lastAt: 20, ended: "failed" })).toEqual({
      run: null,
      upToDate: true,
      changed: true,
    });
    // once one has begun since, its end is
    expect(stepPullRun(run, { newest: T0, generating: false, now: NOW + 5_000, lastAt: 30, ended: "failed" })).toMatchObject({ failed: true });
  });

  it("does not turn posts that came into a failure", () => {
    const run = { ...startPullRun(T0, true, NOW, { lastAt: 10 }), arrived: true };
    expect(stepPullRun(run, { newest: T0 + 9, generating: false, fresh: 5, now: NOW + 9, lastAt: 20, ended: "failed" })).toEqual({
      run: null,
      upToDate: false,
      changed: true,
    });
  });
});
