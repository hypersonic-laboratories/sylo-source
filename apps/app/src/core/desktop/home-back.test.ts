// The cloud's word that it has the Sylo back reaches the agent of the computer that left, once, and only for that computer's own leave, whole: the
// package it stored, with nothing left to put back or set aside.
import { describe, expect, it } from "vitest";

import type { HomeBackWord } from "../home/transport.ts";
import { BACK_AGAIN_MS, backTeller } from "./home-back.ts";
import type { HomeLeave, HomeStatus, LeaveAnswer, LeaveAsk } from "./home-commands.ts";

const SINCE = 1_800_000_000_000;
const HOME = { place: "home", done: [] } as const;
/** The move's package this computer's leave stored, and another. */
const PACKAGE = "BQUFBQUFBQUFBQUFBQUFBQ";
const OTHER = "BgYGBgYGBgYGBgYGBgYGBg";
const leaving = (step: HomeLeave["step"], more: Partial<HomeLeave> = {}): HomeStatus => ({
  ok: true,
  where: HOME,
  leave: { step, back: false, since: SINCE, package: PACKAGE, ...more },
});
/** The cloud's word at `at` that it took this leave's package and has nothing left to put back or set aside. */
const whole = (at: number, more: Partial<HomeBackWord> = {}): HomeBackWord => ({ from: at - 60_000, at, package: PACKAGE, left: 0, aside: 0, ...more });
const TOLD = { package: PACKAGE, left: 0, aside: 0 };

/** A window: the session's view of the cloud's word, this computer's status (changed by the test), and the timer it looks again on. */
function window(status: HomeStatus, answer: LeaveAnswer = { ok: true }) {
  const told: LeaveAsk[] = [];
  const timers: { look: () => void; ms: number; cancelled: boolean }[] = [];
  const state: { status: HomeStatus; back: HomeBackWord | undefined; who: boolean } = { status, back: undefined, who: true };
  const teller = backTeller({
    back: () => state.back,
    home: {
      status: async () => state.status,
      leave: async (ask) => {
        told.push(ask);
        // once told, the agent records it, as `leave::tell` does
        if (answer.ok && state.status.ok && state.status.leave !== undefined) {
          state.status = { ...state.status, leave: { ...state.status.leave, back: true } };
        }
        return answer;
      },
    },
    who: async () => (state.who ? { tag: "tag-1", heads: [new Uint8Array([7])] } : undefined),
    later: (look, ms) => {
      const timer = { look, ms, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  });
  const settle = () => new Promise<void>((done) => setTimeout(done, 0));
  /** Runs the timer that is due, as time passing would. */
  const tick = async () => {
    const due = timers.filter((timer) => !timer.cancelled);
    timers.length = 0;
    for (const timer of due) {
      timer.look();
    }
    await settle();
  };
  return { teller, told, timers, state, settle, tick };
}

describe("the cloud's word that it has the Sylo back", () => {
  it("is passed to this computer's agent once, after a leave from here, with the word and nothing else asked", async () => {
    const w = window(leaving("left"));
    w.teller.look();
    await w.settle();
    expect(w.told).toHaveLength(0);
    w.state.back = whole(SINCE + 60_000);
    w.teller.look();
    await w.settle();
    expect(w.told).toEqual([{ tag: "tag-1", heads: [new Uint8Array([7])], back: TOLD }]);
    // every later change of the view, and a new window on the same record, says nothing again
    w.teller.look();
    w.teller.look();
    await w.settle();
    const again = window(w.state.status);
    again.state.back = w.state.back;
    again.teller.look();
    await again.settle();
    expect(w.told).toHaveLength(1);
    expect(again.told).toHaveLength(0);
  });

  it("waits for this computer's agent to reach the head's far side, looking again a little later, and then tells it", async () => {
    const w = window(leaving("commit"));
    w.state.back = whole(SINCE + 60_000);
    w.teller.look();
    await w.settle();
    expect(w.told).toHaveLength(0);
    expect(w.timers.map((timer) => timer.ms)).toEqual([BACK_AGAIN_MS]);
    w.state.status = leaving("left");
    await w.tick();
    expect(w.told).toHaveLength(1);
    expect(w.timers).toHaveLength(0);
  });

  it("looks again when the device or the agent couldn't take it, and tells it once they can", async () => {
    const w = window(leaving("left"), { ok: false, code: "failed" });
    w.state.back = whole(SINCE + 60_000);
    w.state.who = false;
    w.teller.look();
    await w.settle();
    expect(w.told).toHaveLength(0);
    w.state.who = true;
    await w.tick();
    expect(w.told).toHaveLength(1);
    // the agent refused it: tried again
    expect(w.timers).toHaveLength(1);
  });

  it("is said by no window whose computer didn't leave: none that never hosted, none that wiped, none that was told", async () => {
    for (const status of [
      { ok: true, where: { place: "none", done: [] } } as const,
      leaving("left", { back: true }),
      leaving("wipe"),
      leaving("keys", { code: "too_big" }),
    ]) {
      const w = window(status);
      w.state.back = whole(SINCE + 60_000);
      w.teller.look();
      await w.settle();
      expect(w.told, JSON.stringify(status)).toHaveLength(0);
      expect(w.timers, JSON.stringify(status)).toHaveLength(0);
    }
  });

  it("is never one an earlier move back left in the cloud's sync: that word came before this leave's statement", async () => {
    for (const step of ["commit", "left"] as const) {
      const w = window(leaving(step));
      w.state.back = whole(SINCE - 3_600_000);
      w.teller.look();
      await w.settle();
      expect(w.told, step).toHaveLength(0);
      expect(w.timers, step).toHaveLength(0);
    }
  });

  it("keeps this computer's copy for a cloud that took another package or none, or still puts things back, and tells once it has it all", async () => {
    const w = window(leaving("left"));
    for (const word of [
      { at: SINCE + 60_000, left: 0, aside: 0 },
      whole(SINCE + 60_000, { package: OTHER }),
      whole(SINCE + 60_000, { left: 18 }),
      whole(SINCE + 60_000, { aside: 697 }),
      { from: SINCE, at: SINCE + 60_000 },
      { from: SINCE, at: SINCE + 60_000, package: PACKAGE },
    ]) {
      w.state.back = word;
      w.teller.look();
      await w.settle();
      expect(w.told, JSON.stringify(word)).toHaveLength(0);
      expect(w.timers, JSON.stringify(word)).toHaveLength(0);
    }
    // the cloud tells again as it puts the rest back: the view changes, and this word is the leave's whole
    w.state.back = whole(SINCE + 60_000);
    w.teller.look();
    await w.settle();
    expect(w.told).toEqual([{ tag: "tag-1", heads: [new Uint8Array([7])], back: TOLD }]);
  });

  it("never tells a leave that stored no package, and stays quiet once the agent refuses the word itself", async () => {
    const none = window({ ok: true, where: HOME, leave: { step: "left", back: false, since: SINCE } });
    none.state.back = whole(SINCE + 60_000);
    none.teller.look();
    await none.settle();
    expect(none.told).toHaveLength(0);
    const refused = window(leaving("left"), { ok: false, code: "refused", reason: "not_back" });
    refused.state.back = whole(SINCE + 60_000);
    refused.teller.look();
    await refused.settle();
    expect(refused.told).toHaveLength(1);
    expect(refused.timers, "no asking again every few seconds").toHaveLength(0);
  });

  it("passes a partial word on with its mark, which the agent refuses as not its whole copy, and stays quiet after", async () => {
    const w = window(leaving("left"), { ok: false, code: "refused", reason: "not_back" });
    w.state.back = whole(SINCE + 60_000, { partial: true });
    w.teller.look();
    await w.settle();
    expect(w.told).toEqual([{ tag: "tag-1", heads: [new Uint8Array([7])], back: { ...TOLD, partial: true } }]);
    expect(w.timers, "no asking again every few seconds").toHaveLength(0);
  });

  it("stops looking when its window goes", async () => {
    const w = window(leaving("commit"));
    w.state.back = whole(SINCE + 60_000);
    w.teller.look();
    await w.settle();
    w.teller.stop();
    expect(w.timers.every((timer) => timer.cancelled)).toBe(true);
    w.state.status = leaving("left");
    w.teller.look();
    await w.settle();
    expect(w.told).toHaveLength(0);
  });
});
