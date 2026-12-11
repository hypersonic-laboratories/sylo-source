import { describe, expect, test } from "vitest";
import { ANSWER_MS, BrowserWatch, CHALLENGE_MAX_MS, CHALLENGE_MS, MAX_MOVES_ON_A_PAGE, STALL_MS, WATCH_TIMES } from "./browser-watch.ts";
import { decodeRunCheckpoint, encodeRunCheckpoint } from "./checkpoint.ts";

const T0 = 1_000_000;

describe("when a browser task is stuck", () => {
  test("the numbers are the ones the watch was measured to", () => {
    expect(WATCH_TIMES).toEqual({ challengeMs: 15_000, stallMs: 240_000, answerMs: 600_000 });
  });

  test("a task that moves nothing is asked about only once it has stood still for the stall time", () => {
    const watch = new BrowserWatch(T0);
    expect(watch.check(T0 + STALL_MS - 1, false)).toEqual({ kind: "fine", checkAt: T0 + STALL_MS });
    expect(watch.check(T0 + STALL_MS, false)).toEqual({ kind: "ask", why: "stalled" });
  });

  test("a step, a call the box carried out or a new page each start the time over; the same page again does not", () => {
    const watch = new BrowserWatch(T0);
    watch.looked(T0 + 1000, "https://shop.example.com/", undefined);
    watch.progressed(T0 + 100_000);
    expect(watch.check(T0 + 100_000 + STALL_MS - 1, false).kind).toBe("fine");
    watch.looked(T0 + 200_000, "https://shop.example.com/", undefined);
    expect(watch.check(T0 + 100_000 + STALL_MS, false)).toEqual({ kind: "ask", why: "stalled" });
    watch.looked(T0 + 300_000, "https://shop.example.com/cart", undefined);
    expect(watch.check(T0 + 300_000 + STALL_MS - 1, false).kind).toBe("fine");
  });

  // The Zoom case: a model retried one form's error for minutes, each command counting as progress, so nothing ever asked or ended it (I1).
  test("commands on one unchanged page stop counting as progress after a while: the stall time then runs out and the person is asked", () => {
    const watch = new BrowserWatch(T0);
    watch.looked(T0, "https://zoom.example.com/signup", undefined);
    let at = T0;
    for (let move = 0; move < 2 * MAX_MOVES_ON_A_PAGE; move++) {
      at += 30_000;
      watch.progressed(at);
    }
    // the last command that counted was the 20th, at T0 + 20 * 30 s
    const lastCounted = T0 + MAX_MOVES_ON_A_PAGE * 30_000;
    expect(watch.check(lastCounted + STALL_MS - 1, false).kind).toBe("fine");
    expect(watch.check(lastCounted + STALL_MS, false)).toEqual({ kind: "ask", why: "stalled" });
    // a new page is progress again
    watch.looked(at, "https://zoom.example.com/verify", undefined);
    expect(watch.check(at + STALL_MS - 1, false).kind).toBe("fine");
  });

  test("a check for people that stands for the challenge time is asked about, though the task keeps stepping", () => {
    const watch = new BrowserWatch(T0);
    watch.looked(T0, "https://shop.example.com/", "check");
    for (let at = T0 + 5000; at < T0 + CHALLENGE_MS; at += 5000) {
      watch.progressed(at);
      watch.tried();
      watch.looked(at, "https://shop.example.com/", "check");
      expect(watch.check(at, false).kind).toBe("fine");
    }
    watch.tried();
    expect(watch.check(T0 + CHALLENGE_MS, false)).toEqual({ kind: "ask", why: "challenge" });
  });

  test("a check is not cut short of the task's tries: past the grace it waits for the third, and the longest time ends it anyway", () => {
    const watch = new BrowserWatch(T0);
    watch.looked(T0, "https://shop.example.com/", "check");
    watch.tried();
    watch.tried();
    expect(watch.check(T0 + CHALLENGE_MS * 3, false)).toEqual({ kind: "fine", checkAt: T0 + CHALLENGE_MS * 8 });
    watch.tried();
    expect(watch.check(T0 + CHALLENGE_MS * 3, false)).toEqual({ kind: "ask", why: "challenge" });
    const idle = new BrowserWatch(T0);
    idle.looked(T0, "https://shop.example.com/", "check");
    expect(idle.check(T0 + CHALLENGE_MS * 8, false)).toEqual({ kind: "ask", why: "challenge" });
    expect(idle.dueAt).toBe(T0 + CHALLENGE_MS * 8);
  });

  test("a tries count starts with the check: a command made on an ordinary page is no try", () => {
    const watch = new BrowserWatch(T0);
    watch.tried();
    watch.tried();
    watch.tried();
    watch.looked(T0, "https://shop.example.com/", "check");
    expect(watch.dueAt).toBe(T0 + CHALLENGE_MS * 8);
  });

  test("in the person's Chrome a check is given the longest time whatever the tries", () => {
    const watch = new BrowserWatch(T0);
    watch.inChrome(true);
    watch.looked(T0, "https://shop.example.com/", "check");
    watch.tried();
    watch.tried();
    watch.tried();
    expect(watch.check(T0 + CHALLENGE_MS * 2, false).kind).toBe("fine");
    expect(watch.check(T0 + CHALLENGE_MS * 8, false)).toEqual({ kind: "ask", why: "challenge" });
  });

  test("a check that clears on its own, or a page that is no check, stops the clock", () => {
    const watch = new BrowserWatch(T0);
    watch.looked(T0, "https://shop.example.com/", "check");
    watch.looked(T0 + 60_000, "https://shop.example.com/results", undefined);
    watch.progressed(T0 + CHALLENGE_MAX_MS);
    expect(watch.onCheck).toBe(false);
    expect(watch.check(T0 + CHALLENGE_MAX_MS + 1000, false).kind).toBe("fine");
  });

  test("a page that refuses the task outright is stuck at once, with no grace, and a look at it clear again undoes that", () => {
    const watch = new BrowserWatch(T0);
    watch.looked(T0, "https://shop.example.com/", "block");
    expect(watch.onPage).toBe("blocked");
    expect(watch.check(T0, false)).toEqual({ kind: "ask", why: "blocked" });
    watch.cleared(T0 + 1000);
    expect(watch.onPage).toBeUndefined();
    expect(watch.check(T0 + 1000, false).kind).toBe("fine");
  });

  test("a check that clears itself inside the grace is never asked about, and one that stands past it is", () => {
    const watch = new BrowserWatch(T0);
    watch.looked(T0, "https://shop.example.com/", "check");
    expect(watch.onPage).toBe("challenge");
    expect(watch.check(T0 + CHALLENGE_MAX_MS - 1, false).kind).toBe("fine");
    watch.looked(T0 + 8000, "https://shop.example.com/", undefined);
    expect(watch.check(T0 + CHALLENGE_MAX_MS + 1000, false).kind).toBe("fine");
    watch.looked(T0 + 20_000, "https://shop.example.com/", "check");
    watch.tried();
    watch.tried();
    watch.tried();
    expect(watch.check(T0 + 20_000 + CHALLENGE_MAX_MS, false)).toEqual({ kind: "ask", why: "challenge" });
  });

  test("a person who was asked has the answer time, and a task they leave unanswered stops", () => {
    const watch = new BrowserWatch(T0);
    watch.asked(T0 + CHALLENGE_MAX_MS, "challenge");
    expect(watch.check(T0 + CHALLENGE_MAX_MS + ANSWER_MS - 1, true)).toEqual({ kind: "fine", checkAt: T0 + CHALLENGE_MAX_MS + ANSWER_MS });
    expect(watch.check(T0 + CHALLENGE_MAX_MS + ANSWER_MS, true)).toEqual({ kind: "stop", why: "challenge" });
  });

  test("a hand-over nobody answered is put once more, and its next unanswered time stops the task", () => {
    const watch = new BrowserWatch(T0);
    watch.asked(T0, "challenge", true);
    expect(watch.check(T0 + ANSWER_MS - 1, true)).toEqual({ kind: "fine", checkAt: T0 + ANSWER_MS });
    expect(watch.check(T0 + ANSWER_MS, true)).toEqual({ kind: "reask", why: "challenge" });
    watch.reasked(T0 + ANSWER_MS);
    expect(watch.asking).toEqual({ at: T0 + ANSWER_MS, why: "challenge", handover: true, again: true });
    expect(watch.check(T0 + 2 * ANSWER_MS - 1, true).kind).toBe("fine");
    expect(watch.check(T0 + 2 * ANSWER_MS, true)).toEqual({ kind: "stop", why: "challenge" });
  });

  test("a question the watch asked itself is not put again: it stops at once its time is up", () => {
    const watch = new BrowserWatch(T0);
    watch.asked(T0, "challenge");
    expect(watch.check(T0 + ANSWER_MS, true)).toEqual({ kind: "stop", why: "challenge" });
  });

  test("a task that asks to hand over after the watch asked keeps the watch's start but is put again", () => {
    const watch = new BrowserWatch(T0);
    watch.asked(T0, "challenge");
    watch.asked(T0 + 5000, "challenge", true);
    expect(watch.asking).toEqual({ at: T0, why: "challenge", handover: true });
    expect(watch.check(T0 + ANSWER_MS, true)).toEqual({ kind: "reask", why: "challenge" });
  });

  test("a person who answered, taking over or in words, no longer waits and the task starts over", () => {
    const watch = new BrowserWatch(T0);
    watch.looked(T0, "https://shop.example.com/", "check");
    watch.asked(T0 + CHALLENGE_MAX_MS, "challenge");
    const later = T0 + CHALLENGE_MAX_MS + 5 * 60_000;
    expect(watch.check(later, false)).toEqual({ kind: "fine", checkAt: later + STALL_MS });
    expect(watch.asking).toBeUndefined();
  });

  test("a person who answered in words and left the task on the same check is not asked about it again, on that page", () => {
    const watch = new BrowserWatch(T0);
    watch.looked(T0, "https://shop.example.com/", "check");
    watch.asked(T0 + CHALLENGE_MAX_MS, "challenge");
    const later = T0 + CHALLENGE_MAX_MS + 60_000;
    expect(watch.check(later, false).kind).toBe("fine");
    watch.looked(later + 1000, "https://shop.example.com/", "check");
    // It is still a check, which the task's own ask would count (it asks for them itself), but the watch's clock does not start again.
    expect(watch.onCheck).toBe(true);
    expect(watch.check(later + 1000 + CHALLENGE_MAX_MS, false).kind).toBe("fine");
    // A new page that is a check is a new check; a page that is none ends the quiet.
    watch.looked(later + 5000, "https://shop.example.com/other", "check");
    expect(watch.check(later + 5000 + CHALLENGE_MAX_MS, false)).toEqual({ kind: "ask", why: "challenge" });
  });

  test("a step, a look or a call after the person was asked does not clear the ask: the task waits on them whatever it does meanwhile", () => {
    const watch = new BrowserWatch(T0);
    watch.looked(T0, "https://shop.example.com/", "check");
    watch.asked(T0 + CHALLENGE_MAX_MS, "challenge");
    watch.progressed(T0 + CHALLENGE_MAX_MS + 1000);
    watch.looked(T0 + CHALLENGE_MAX_MS + 2000, "https://shop.example.com/results", undefined);
    expect(watch.asking).toEqual({ at: T0 + CHALLENGE_MAX_MS, why: "challenge" });
    expect(watch.check(T0 + CHALLENGE_MAX_MS + ANSWER_MS, true)).toEqual({ kind: "stop", why: "challenge" });
  });

  test("a task that cannot move because the person holds another window starts both clocks over, and an ask made runs on", () => {
    const watch = new BrowserWatch(T0);
    watch.looked(T0, "https://shop.example.com/", "check");
    watch.paused(T0 + 100_000);
    expect(watch.check(T0 + 100_000 + CHALLENGE_MAX_MS - 1, false).kind).toBe("fine");
    expect(watch.check(T0 + 100_000 + CHALLENGE_MAX_MS, false)).toEqual({ kind: "ask", why: "challenge" });
    watch.asked(T0 + 300_000, "challenge");
    watch.paused(T0 + 400_000);
    expect(watch.asking).toEqual({ at: T0 + 300_000, why: "challenge" });
  });

  test("a question that is not the watch's is left to the person however long it takes", () => {
    const watch = new BrowserWatch(T0);
    expect(watch.check(T0 + 3 * 60 * 60_000, true).kind).toBe("fine");
  });

  test("the task's own ask for the person, on a check, counts as the watch's: it keeps the earlier time", () => {
    const watch = new BrowserWatch(T0);
    watch.asked(T0 + 10_000, "challenge");
    watch.asked(T0 + 50_000, "stalled");
    expect(watch.asking).toEqual({ at: T0 + 10_000, why: "challenge" });
  });

  test("when the person was asked is kept in the checkpoint, so a restart doesn't give them the time over", () => {
    const checkpoint = { runId: "r1", brief: "b", startedAt: T0, stalls: 0, stuck: { at: T0 + 5, why: "challenge" as const } };
    expect(decodeRunCheckpoint(encodeRunCheckpoint(checkpoint))?.stuck).toEqual({ at: T0 + 5, why: "challenge" });
    const malformed = encodeRunCheckpoint({ ...checkpoint, stuck: { at: -1, why: "other" } as never });
    expect(decodeRunCheckpoint(malformed)).toMatchObject({ runId: "r1" });
    expect(decodeRunCheckpoint(malformed)?.stuck).toBeUndefined();
    const restored = new BrowserWatch(T0 + 600_000, WATCH_TIMES, checkpoint.stuck);
    expect(restored.check(T0 + 5 + ANSWER_MS, true)).toEqual({ kind: "stop", why: "challenge" });
  });
});

describe("a sign-in page", () => {
  test("is no check and no refusal: the watch has nothing to say about it, and nothing is due", () => {
    const watch = new BrowserWatch(T0);
    watch.looked(T0, "https://shop.example.com/login", undefined);
    expect(watch.onCheck).toBe(false);
    expect(watch.onPage).toBeUndefined();
    expect(watch.dueAt).toBeUndefined();
    expect(watch.check(T0 + 1000, false).kind).toBe("fine");
  });

  test("a check that stands on the page it is sent to is still a check", () => {
    const watch = new BrowserWatch(T0);
    watch.looked(T0, "https://shop.example.com/login", "check");
    expect(watch.onCheck).toBe(true);
  });
});

describe("a page that shows nothing and never showed anything", () => {
  test("is waited on as a check is, and says it is blank, so the runs ask the person and never move the task", () => {
    const watch = new BrowserWatch(T0);
    watch.looked(T0, "https://shop.example.com/", "blank");
    expect(watch.blank).toBe(true);
    expect(watch.onCheck).toBe(true);
    expect(watch.dueAt).toBe(T0 + 2 * 60_000);
    watch.tried();
    watch.tried();
    watch.tried();
    expect(watch.check(T0 + CHALLENGE_MS, false)).toEqual({ kind: "ask", why: "challenge" });
  });

  test("is no longer blank once the task looks at a page with something on it, or is answered", () => {
    const watch = new BrowserWatch(T0);
    watch.looked(T0, "https://shop.example.com/", "blank");
    watch.looked(T0 + 10, "https://shop.example.com/", undefined);
    expect(watch.blank).toBe(false);
    watch.looked(T0 + 20, "https://shop.example.com/", "blank");
    watch.answered(T0 + 30);
    expect(watch.blank).toBe(false);
    watch.looked(T0 + 40, "https://shop.example.com/", "check");
    expect(watch.blank).toBe(false);
  });
});
