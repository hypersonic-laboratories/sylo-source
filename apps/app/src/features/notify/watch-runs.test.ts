import { beforeEach, describe, expect, it } from "vitest";
import { useRuns } from "../things/run-link";
import { EMPTY_BOOK, type EndedRun, type GoingRun, type PastRun, type RunBook, restored } from "../things/runs";
import { EMPTY_BANNERS } from "./banner-queue";
import { bannerDue, setBannerFacts, useBanner } from "./banner-store";
import { watchRuns } from "./watch-runs";

const NOW = 1_800_000_000_000;
const ended = (runId: string, ending: EndedRun["ending"], endedAt = NOW): EndedRun => ({
  runId,
  title: `Title of ${runId}`,
  startedAt: NOW - 60_000,
  beats: [],
  thread: null,
  ending,
  endedAt,
  stopSent: false,
});
const book = (...list: EndedRun[]): RunBook => ({ ...EMPTY_BOOK, ended: list });
const running = (runId: string): GoingRun => ({
  runId,
  title: `Title of ${runId}`,
  startedAt: NOW - 60_000,
  beats: [],
  thread: null,
  state: "running",
  stop: { kind: "none" },
});
/** What the book does for a run this device heard start and then end: it goes, then it is ended. */
const sawGo = (...ids: string[]) => useRuns.setState({ book: { ...useRuns.getState().book, going: ids.map(running) } });
const past = (runId: string, outcome: PastRun["outcome"] = "done"): PastRun => ({
  runId,
  title: `Title of ${runId}`,
  startedAt: NOW - 60_000,
  outcome,
  endedAt: NOW - 3_600_000,
});

beforeEach(() => {
  setBannerFacts({ foreground: true, pathname: "/chat", call: false, holds: [], onboarding: false });
  useBanner.setState({ queue: EMPTY_BANNERS, showing: null, endedAt: 0, backAt: 0 });
  useRuns.setState({ linked: true, book: EMPTY_BOOK });
});

describe("the banner's run source", () => {
  it("tells a run this device saw going and then end done, once", () => {
    const stop = watchRuns();
    sawGo("r1");
    useRuns.setState({ book: book(ended("r1", "done")) });
    expect(useBanner.getState().queue.waiting.map((each) => each.title)).toEqual(["Title of r1"]);
    useRuns.setState({ book: book(ended("r1", "done")) });
    expect(useBanner.getState().queue.waiting).toHaveLength(1);
    stop();
  });

  it("tells nothing of a run that failed, was stopped, or left the list unseen", () => {
    const stop = watchRuns();
    sawGo("r1", "r2", "r3");
    useRuns.setState({ book: book(ended("r1", "failed"), ended("r2", "stopped"), ended("r3", "unseen")) });
    expect(bannerDue(useBanner.getState())).toBe(false);
    stop();
  });

  it("tells nothing of the runs the book already held when it began to be watched", () => {
    useRuns.setState({ book: book(ended("old", "done")) });
    const stop = watchRuns();
    sawGo("fresh");
    useRuns.setState({ book: book(ended("old", "done"), ended("fresh", "done")) });
    expect(useBanner.getState().queue.waiting.map((each) => each.id)).toEqual(["fresh"]);
    stop();
  });

  it("tells nothing of runs that only turn up already ended: a new device reading its history back", () => {
    const stop = watchRuns();
    // a device that has just signed in: the journal's finished tasks arrive in batches, long after the link's grace
    useRuns.setState({
      book: restored(
        useRuns.getState().book,
        Array.from({ length: 60 }, (_, i) => past(`old-${i}`)),
      ),
    });
    useRuns.setState({ book: restored(useRuns.getState().book, [past("older-1"), past("older-2", "failed")]) });
    expect(bannerDue(useBanner.getState())).toBe(false);
    expect(useBanner.getState().queue.seen).toEqual([]);
    stop();
  });

  it("still tells a live end among the history it read back", () => {
    const stop = watchRuns();
    useRuns.setState({ book: restored(useRuns.getState().book, [past("old-1"), past("old-2")]) });
    sawGo("live");
    useRuns.setState({ book: { going: [], ended: [ended("live", "done"), ...useRuns.getState().book.ended] } });
    expect(useBanner.getState().queue.waiting.map((each) => each.id)).toEqual(["live"]);
    stop();
  });

  it("takes what waited with it when the chat unlinks, and treats a link as the app coming back", () => {
    const stop = watchRuns();
    sawGo("r1");
    useRuns.setState({ book: book(ended("r1", "done")) });
    useRuns.setState({ linked: false, book: EMPTY_BOOK });
    expect(useBanner.getState().queue).toEqual(EMPTY_BANNERS);
    useRuns.setState({ linked: true });
    expect(useBanner.getState().backAt).toBeGreaterThan(0);
    // what the first sync says ended while the app was away, of runs this device held, is one banner at most
    sawGo("a", "b");
    useRuns.setState({ book: book(ended("a", "done"), ended("b", "done")) });
    expect(useBanner.getState().queue.waiting).toEqual([]);
    expect(
      useBanner
        .getState()
        .queue.away.map((each) => each.id)
        .sort(),
    ).toEqual(["a", "b"]);
    stop();
  });

  it("stops watching when asked", () => {
    const stop = watchRuns();
    stop();
    sawGo("r1");
    useRuns.setState({ book: book(ended("r1", "done")) });
    expect(bannerDue(useBanner.getState())).toBe(false);
  });
});
