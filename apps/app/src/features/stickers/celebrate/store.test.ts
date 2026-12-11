import { beforeEach, describe, expect, it } from "vitest";

import { NO_PACING, PACING, startOfNextDay } from "./pacing";
import { EMPTY_QUEUE, SETTLE_MS } from "./queue";
import {
  bindPacing,
  cardDue,
  celebrate,
  finishShowing,
  forgetCelebrated,
  keepShowing,
  onStickersSeen,
  paceWait,
  resetCelebrations,
  setIntroduced,
  setOnboarding,
  showNext,
  useCelebration,
  waitBeforeNext,
  yieldShowing,
} from "./store";

/** A fixed afternoon (local time), so the day's edges are never near. */
const NOON = new Date(2027, 2, 10, 12, 0, 0).getTime();
const MIN = 60_000;

beforeEach(() => useCelebration.setState({ queue: EMPTY_QUEUE, introduced: true, onboarding: false, showing: null, queuedAt: 0, pacing: NO_PACING }));

describe("the celebration's store", () => {
  it("shows one card at a time, a burst on each: what arrives while one shows is the next burst's", () => {
    celebrate([
      { id: "a", at: NOON },
      { id: "b", at: NOON + 1 },
    ]);
    expect(showNext(NOON)).toBe(true);
    expect(useCelebration.getState().showing?.show).toMatchObject({ kind: "fan", sticker: { id: "a" }, rest: [{ id: "b" }] });
    celebrate([{ id: "c", at: NOON + 2 }]);
    expect(showNext(NOON)).toBe(false);
    finishShowing(NOON);
    expect(showNext(NOON)).toBe(true);
    expect(useCelebration.getState().showing?.show).toMatchObject({ kind: "one", sticker: { id: "c" } });
    finishShowing(NOON);
    expect(showNext(NOON)).toBe(false);
  });

  it("says what was kept as the card is kept, with the introduction once", () => {
    const seen: [string[], boolean][] = [];
    const off = onStickersSeen((ids, { introduced }) => seen.push([ids, introduced]));
    setIntroduced(false);
    setOnboarding(true);
    celebrate([
      { id: "hello-kept-words", at: NOON, quiet: true },
      { id: "link-mac", at: NOON + 1 },
    ]);
    showNext(NOON);
    expect(useCelebration.getState().showing?.show).toMatchObject({ first: true });
    keepShowing();
    finishShowing(NOON);
    celebrate([{ id: "day-done", at: NOON + 2 }]);
    showNext(NOON);
    expect(useCelebration.getState().showing?.show).toMatchObject({ first: false });
    keepShowing();
    finishShowing(NOON);
    off();
    expect(seen).toEqual([
      [["link-mac", "hello-kept-words"], true],
      [["day-done"], false],
    ]);
    expect(useCelebration.getState().introduced).toBe(true);
  });

  it("drops what another device celebrated", () => {
    celebrate([{ id: "a", at: NOON }]);
    forgetCelebrated(["a"]);
    expect(showNext()).toBe(false);
  });

  it("says a card kept once, however often Keep it is pressed", () => {
    const seen: string[][] = [];
    const off = onStickersSeen((ids) => seen.push(ids));
    celebrate([{ id: "a", at: NOON }]);
    showNext();
    keepShowing();
    keepShowing();
    finishShowing();
    off();
    expect(seen).toEqual([["a"]]);
  });

  it("lets go of a book gone: nothing waits, the card on show is never said kept, introduced back to its default", () => {
    const seen: string[][] = [];
    const off = onStickersSeen((ids) => seen.push(ids));
    setIntroduced(false);
    celebrate([
      { id: "a", at: NOON },
      { id: "b", at: NOON + 1 },
    ]);
    showNext();
    resetCelebrations();
    keepShowing();
    finishShowing();
    off();
    expect(seen).toEqual([]);
    expect(useCelebration.getState().introduced).toBe(true);
    expect(showNext()).toBe(false);
    // the next book's own stickers queue again, even ones of the same id
    celebrate([{ id: "a", at: NOON }]);
    expect(showNext()).toBe(true);
  });

  it("says a card is due as the next one would play: quiet ones held during onboarding, a summary past it", () => {
    setIntroduced(false);
    celebrate([{ id: "mem-noted", at: NOON, quiet: true }]);
    setOnboarding(true);
    expect(cardDue(useCelebration.getState())).toBe(false);
    setOnboarding(false);
    expect(cardDue(useCelebration.getState())).toBe(true);
  });
});

describe("the wait before the next card", () => {
  it("is the gap once stickers have stopped arriving, and longer while they still are", () => {
    expect(waitBeforeNext(0, 100_000, 400)).toBe(400);
    expect(waitBeforeNext(100_000, 100_000, 400)).toBe(SETTLE_MS);
    expect(waitBeforeNext(100_000, 100_000 + SETTLE_MS - 100, 400)).toBe(400);
  });

  it("notes when a sticker last joined the queue, and not for one already queued", () => {
    celebrate([{ id: "mem-noted", at: NOON }]);
    const first = useCelebration.getState().queuedAt;
    expect(first).toBeGreaterThan(0);
    useCelebration.setState({ queuedAt: 5 });
    celebrate([{ id: "mem-noted", at: NOON }]);
    expect(useCelebration.getState().queuedAt).toBe(5);
  });
});

describe("pacing the bursts", () => {
  const burst = (id: string, at: number) => celebrate([{ id, at }]);
  /** One card played and kept, as the host does, ending at `end`. */
  const play = (end: number) => {
    expect(showNext(end)).toBe(true);
    keepShowing();
    finishShowing(end);
  };

  it("holds the next burst a cooldown after the last card went, and sends it then", () => {
    burst("link-mac", NOON);
    expect(paceWait(NOON)).toBe(0);
    play(NOON);
    burst("day-done", NOON + 1000);
    expect(paceWait(NOON + 1000)).toBe(PACING.cooldownMs - 1000);
    expect(paceWait(NOON + PACING.cooldownMs)).toBe(0);
    expect(paceWait(NOON + 10 * MIN)).toBe(0);
  });

  it("says nothing is due when nothing that can call a burst waits", () => {
    expect(paceWait(NOON)).toBeNull();
    burst("mem-noted", NOON);
    expect(paceWait(NOON)).toBeNull();
    expect(showNext(NOON)).toBe(false);
  });

  it("keeps the cooldown across a relaunch: the time is read back from the device's storage", () => {
    const kept = new Map<string, string>();
    const storage = { read: () => kept.get("pacing") ?? null, write: (value: string) => kept.set("pacing", value) };
    const off = bindPacing(storage);
    burst("link-mac", NOON);
    play(NOON);
    off();
    expect(kept.get("pacing")).toBe(JSON.stringify({ lastEndAt: NOON, day: "2027-03-10", bursts: 1, onboardedAt: 0 }));
    // a relaunch: a fresh store, the same storage
    useCelebration.setState({ queue: EMPTY_QUEUE, showing: null, pacing: NO_PACING });
    bindPacing(storage);
    burst("day-done", NOON + 20_000);
    expect(paceWait(NOON + 20_000)).toBe(PACING.cooldownMs - 20_000);
    // a record that doesn't read is no record
    kept.set("pacing", "not json");
    bindPacing(storage);
    expect(paceWait(NOON + 20_000)).toBe(0);
  });

  it("stops after the day's last burst: what waits plays at the next day's start, as one summary card", () => {
    let at = NOON;
    for (let i = 0; i < PACING.dailyBursts; i++) {
      burst(`day-${i}`, at);
      play(at);
      at += 5 * MIN;
    }
    burst("link-mac", at);
    burst("day-done", at + 1);
    burst("mem-page-one", at + 2);
    // the cooldown has long run, but the day is full
    expect(paceWait(at + 30 * MIN)).toBe(startOfNextDay(NOON) - (at + 30 * MIN));
    expect(showNext(at + 30 * MIN)).toBe(true);
  });

  it("plays what the cap held as one summary the next day, never one by one", () => {
    useCelebration.setState({ pacing: { lastEndAt: NOON, day: "2027-03-10", bursts: PACING.dailyBursts, onboardedAt: 0 } });
    const evening = NOON + 8 * MIN;
    celebrate([
      { id: "link-mac", at: evening },
      { id: "day-done", at: evening + 1 },
      { id: "mem-page-one", at: evening + 2 },
    ]);
    const morning = startOfNextDay(NOON) + MIN;
    expect(paceWait(evening)).toBe(startOfNextDay(NOON) - evening);
    expect(paceWait(morning)).toBe(0);
    expect(showNext(morning)).toBe(true);
    expect(useCelebration.getState().showing).toMatchObject({ show: { kind: "summary", busy: true }, exempt: false });
    expect(useCelebration.getState().showing?.show).toMatchObject({ stickers: [{ id: "link-mac" }, { id: "day-done" }, { id: "mem-page-one" }] });
    finishShowing(morning);
    expect(useCelebration.getState().pacing).toMatchObject({ day: "2027-03-11", bursts: 1 });
    expect(showNext(morning + 5 * MIN)).toBe(false);
  });

  it("lets the onboarding and the introduction through the cooldown and the cap, without counting toward the day", () => {
    useCelebration.setState({ pacing: { lastEndAt: NOON, day: "2027-03-10", bursts: PACING.dailyBursts, onboardedAt: 0 } });
    setOnboarding(true);
    setIntroduced(false);
    burst("hello-connected", NOON + 1000);
    expect(paceWait(NOON + 1000)).toBe(0);
    play(NOON + 1000);
    expect(useCelebration.getState().pacing).toMatchObject({ lastEndAt: NOON + 1000, bursts: PACING.dailyBursts });
    // still onboarding, the book introduced: the next burst is onboarding's too
    burst("link-mac", NOON + 2000);
    expect(paceWait(NOON + 2000)).toBe(0);
  });

  it("lets a Hello burst through the cooldown for the first minutes after onboarding, other bursts not", () => {
    setOnboarding(true);
    const ended = Date.now();
    setOnboarding(false);
    const { pacing } = useCelebration.getState();
    expect(pacing.onboardedAt).toBeGreaterThanOrEqual(ended);
    const at = pacing.onboardedAt;
    useCelebration.setState({ pacing: { ...pacing, lastEndAt: at, day: "", bursts: 0 } });
    burst("day-done", at + 1000);
    expect(paceWait(at + 1000)).toBe(PACING.cooldownMs - 1000);
    useCelebration.setState({ queue: EMPTY_QUEUE });
    burst("hello-imported", at + 2000);
    expect(paceWait(at + 2000)).toBe(0);
    // ten minutes on, Hello waits like the rest
    expect(paceWait(at + PACING.helloWindowMs + 1)).toBe(0);
    useCelebration.setState({ pacing: { ...useCelebration.getState().pacing, lastEndAt: at + PACING.helloWindowMs } });
    expect(paceWait(at + PACING.helloWindowMs + 1000)).toBe(PACING.cooldownMs - 1000);
  });

  it("keeps a hello of an account onboarded long ago on the cooldown", () => {
    useCelebration.setState({ pacing: { lastEndAt: NOON, day: "2027-03-10", bursts: 1, onboardedAt: 0 } });
    burst("hello-imported", NOON + 1000);
    expect(paceWait(NOON + 1000)).toBe(PACING.cooldownMs - 1000);
  });

  it("counts a burst of one summary as one burst, and an exempt one as none", () => {
    burst("link-mac", NOON);
    play(NOON);
    expect(useCelebration.getState().pacing).toMatchObject({ bursts: 1 });
    burst("day-done", NOON + 2 * MIN);
    play(NOON + 2 * MIN);
    expect(useCelebration.getState().pacing).toMatchObject({ bursts: 2, lastEndAt: NOON + 2 * MIN });
  });
});

describe("a card on show that gives way to a question waiting on the person", () => {
  it("goes back to the queue as it was, uncounted, and plays again from its start", () => {
    setIntroduced(false);
    celebrate([
      { id: "a", at: NOON },
      { id: "b", at: NOON + 1 },
    ]);
    showNext(NOON);
    const before = useCelebration.getState().pacing;
    expect(useCelebration.getState().showing?.show).toMatchObject({ kind: "fan", first: true });
    expect(yieldShowing()).toBe(true);
    const after = useCelebration.getState();
    expect(after.showing).toBeNull();
    expect(after.pacing).toBe(before);
    expect(after.queue.waiting.map((each) => each.id)).toEqual(["a", "b"]);
    expect(showNext(NOON)).toBe(true);
    expect(useCelebration.getState().showing?.show).toMatchObject({ kind: "fan", first: true, sticker: { id: "a" }, rest: [{ id: "b" }] });
  });

  it("keeps a summary's quiet stickers quiet", () => {
    setIntroduced(false);
    celebrate([
      { id: "q1", at: NOON, quiet: true },
      { id: "q2", at: NOON + 1, quiet: true },
    ]);
    showNext(NOON);
    expect(useCelebration.getState().showing?.show.kind).toBe("summary");
    yieldShowing();
    expect(useCelebration.getState().queue.quiet.map((each) => each.id)).toEqual(["q1", "q2"]);
    expect(useCelebration.getState().queue.waiting).toEqual([]);
  });

  it("does not step aside once it is kept: it is flying to its place and its stickers are seen", () => {
    celebrate([{ id: "a", at: NOON }]);
    showNext(NOON);
    keepShowing();
    expect(yieldShowing()).toBe(false);
    expect(useCelebration.getState().showing).not.toBeNull();
  });

  it("does nothing when no card is on show", () => {
    expect(yieldShowing()).toBe(false);
  });
});
