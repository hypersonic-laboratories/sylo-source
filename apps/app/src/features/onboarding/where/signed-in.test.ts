// The waiting page hears the computer sign in from the join notice the backend answers (backend API spec, rules 154 and 156): asked now and
// every 20 seconds while the page is open, told once, and only of an ask made since shortly before the person said they set it up.
import { describe, expect, it } from "vitest";
import type { NewestAsk } from "../../../core/pairing/join-notice.ts";
import { askCounts, SIGNED_IN_EARLY_MS, watchSignIn } from "./signed-in.ts";

const SET_UP_AT = Date.UTC(2026, 10, 1, 12, 0, 0);

/** A backend that answers each look from `answers` in turn, and a clock and timer the test moves by hand. */
function world(answers: NewestAsk[]) {
  let now = SET_UP_AT;
  let looks = 0;
  const pending: { at: number; act: () => void; cancelled: boolean }[] = [];
  return {
    get looks() {
      return looks;
    },
    get scheduled() {
      return pending.filter((each) => !each.cancelled).length;
    },
    now: () => now,
    newest: async (): Promise<NewestAsk> => {
      looks += 1;
      return answers.shift() ?? { ok: true, at: undefined };
    },
    later: (act: () => void, ms: number) => {
      const timer = { at: now + ms, act, cancelled: false };
      pending.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    /** Moves the clock on by `ms` and runs what came due, then lets the looks settle. */
    async pass(ms: number) {
      now += ms;
      for (const timer of pending.splice(0)) {
        if (timer.cancelled) continue;
        if (timer.at <= now) timer.act();
        else pending.push(timer);
      }
      await settle();
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the waiting page hears the computer sign in", () => {
  it("counts an ask made since shortly before I did it, and none older", () => {
    expect(askCounts(SET_UP_AT + 1, SET_UP_AT)).toBe(true);
    // the computer signed in just before the person came back to say so
    expect(askCounts(SET_UP_AT - SIGNED_IN_EARLY_MS, SET_UP_AT)).toBe(true);
    expect(askCounts(SET_UP_AT - SIGNED_IN_EARLY_MS - 1, SET_UP_AT)).toBe(false);
    expect(askCounts(1, null)).toBe(true);
  });

  it("reacts to a join notice newer than the setup: told once, and it stops asking", async () => {
    const w = world([{ ok: true, at: undefined }, { ok: false }, { ok: true, at: SET_UP_AT + 30_000 }]);
    const told: number[] = [];
    const stop = watchSignIn({ newest: w.newest, setUpAt: SET_UP_AT, signedIn: (at) => told.push(at), now: w.now, later: w.later });
    await settle();
    expect(w.looks).toBe(1);
    expect(told).toEqual([]);
    // every 20 seconds while the page is open; a look that fails is tried at the next
    await w.pass(20_000);
    expect(told).toEqual([]);
    await w.pass(20_000);
    expect(told).toEqual([SET_UP_AT + 30_000]);
    // heard: no more asks, nothing scheduled
    await w.pass(60_000);
    expect(w.looks).toBe(3);
    expect(w.scheduled).toBe(0);
    stop();
  });

  it("ignores an ask from before the setup, and asks nothing once the page closed", async () => {
    const w = world([{ ok: true, at: SET_UP_AT - SIGNED_IN_EARLY_MS - 1_000 }]);
    const told: number[] = [];
    const stop = watchSignIn({ newest: w.newest, setUpAt: SET_UP_AT, signedIn: (at) => told.push(at), now: w.now, later: w.later });
    await settle();
    expect(told).toEqual([]);
    stop();
    await w.pass(60_000);
    expect(w.looks).toBe(1);
    expect(told).toEqual([]);
  });
});
