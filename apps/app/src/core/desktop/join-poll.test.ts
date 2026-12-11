// The app's look for the code the Sylo extension handed the Mac (join-poll.ts): taken once, handed over marked and the screen opened, only while
// signed in, one sheet at a time, and never approved here.
import { writeCode } from "@sylo/protocol/pairing-code";
import { describe, expect, it, vi } from "vitest";

import type { Answer } from "./hands-commands.ts";
import {
  ASK_STUCK_MS,
  CONSUMED_MS,
  HANDED_STALE_MS,
  JOIN_EVERY_MS,
  JOIN_HOLD_MS,
  type JoinPlace,
  REOPEN_MS,
  startJoinPoll,
  TAKE_WAIT_MS,
} from "./join-poll.ts";

const CODE = "K7MPQ9WX4J";
const written = writeCode("2345", "33333");
const OTHER = written.ok ? written.code : "";

type Taken = Answer<{ readonly code: string | undefined; readonly computer?: string; readonly wake?: true }>;

function rig(options: { signedIn?: boolean } = {}) {
  const woke: number[] = [];
  let at = 1_000_000;
  const clock = { next: undefined as (() => void) | undefined };
  const state = { signedIn: options.signedIn ?? true, place: { place: "none" } as JoinPlace, handed: undefined as string | undefined };
  const answers: Taken[] = [];
  const takes = vi.fn(async (): Promise<Taken> => answers.shift() ?? { ok: true, code: undefined });
  const handed: { code: string; computer?: string }[] = [];
  const opened: number[] = [];
  const taken: string[] = [];
  const poll = startJoinPoll({
    hands: { takeJoin: takes },
    wake: () => void woke.push(1),
    signedIn: () => state.signedIn,
    place: () => state.place,
    hand: (code, computer) => {
      handed.push({ code, ...(computer === undefined ? {} : { computer }) });
      state.handed = code;
    },
    hasHanded: () => state.handed !== undefined,
    dropHanded: () => {
      state.handed = undefined;
    },
    open: () => void opened.push(at),
    now: () => at,
    later: (act) => {
      clock.next = act;
      return () => {
        clock.next = undefined;
      };
    },
  });
  /** One look, `ms` after the last. */
  const tick = async (ms = JOIN_EVERY_MS): Promise<void> => {
    at += ms;
    const act = clock.next;
    clock.next = undefined;
    act?.();
    for (let turn = 0; turn < 20; turn += 1) {
      await Promise.resolve();
    }
  };
  /** The pairing screen opens and takes the handed code, as the approving screen does. */
  const screenTakes = (): void => {
    if (state.handed !== undefined) {
      taken.push(state.handed);
      state.handed = undefined;
    }
  };
  return { poll, state, answers, takes, handed, opened, taken, tick, screenTakes, woke };
}

describe("the app's look for the extension's code", () => {
  it("takes a code once, hands it over marked to the pairing screens and opens the screen, and asks again about every 1.5 seconds", async () => {
    const r = rig();
    r.answers.push({ ok: true, code: CODE });
    await r.tick();
    expect(r.handed).toEqual([{ code: CODE }]);
    expect(r.opened).toHaveLength(1);
    r.screenTakes();
    expect(r.taken).toEqual([CODE]);
    // the host forgot it as it answered: asking again finds none, and nothing more is handed or opened
    await r.tick();
    await r.tick();
    expect(r.takes).toHaveBeenCalledTimes(3);
    expect(r.handed).toHaveLength(1);
    expect(r.opened).toHaveLength(1);
  });

  it("tells the app it was woken, with or without a code, and not otherwise", async () => {
    const r = rig();
    r.answers.push({ ok: true, code: undefined, wake: true });
    await r.tick();
    expect(r.woke).toHaveLength(1);
    expect(r.handed).toEqual([]);
    r.answers.push({ ok: true, code: CODE, wake: true });
    await r.tick();
    expect(r.woke).toHaveLength(2);
    expect(r.handed).toEqual([{ code: CODE }]);
    await r.tick();
    await r.tick();
    expect(r.woke).toHaveLength(2);
  });

  it("hands over this Mac's own name with the code, for the sheet to compare with the offer's", async () => {
    const r = rig();
    r.answers.push({ ok: true, code: CODE, computer: "Bison" });
    await r.tick();
    expect(r.handed).toEqual([{ code: CODE, computer: "Bison" }]);
  });

  it("asks nothing, and so is no app running to the extension, while nobody is signed in on the account", async () => {
    const r = rig({ signedIn: false });
    await r.tick();
    await r.tick();
    expect(r.takes).not.toHaveBeenCalled();
    r.state.signedIn = true;
    r.answers.push({ ok: true, code: CODE });
    await r.tick();
    expect(r.handed).toHaveLength(1);
  });

  it("hands over only a code that reads as a pairing code", async () => {
    const r = rig();
    r.answers.push({ ok: true, code: "not a code" }, { ok: true, code: "K7MPQ9WX4I" });
    await r.tick();
    await r.tick();
    expect(r.handed).toEqual([]);
    expect(r.opened).toEqual([]);
  });

  it("stops for good once the host says this window has no hands", async () => {
    const r = rig();
    r.answers.push({ ok: false, code: "unsupported" });
    await r.tick();
    await r.tick();
    await r.tick();
    expect(r.takes).toHaveBeenCalledTimes(1);
  });

  it("keeps asking after a host that was busy or unavailable for a moment", async () => {
    const r = rig();
    r.answers.push({ ok: false, code: "unavailable" }, { ok: true, code: CODE });
    await r.tick();
    await r.tick();
    expect(r.handed).toHaveLength(1);
  });

  it("never opens a second sheet: a code that comes while a pairing is under way waits, and is handed over only after it", async () => {
    const r = rig();
    r.answers.push({ ok: true, code: CODE });
    await r.tick();
    r.screenTakes();
    // the first sheet is up for the person's decision
    r.state.place = { place: "busy" };
    r.answers.push({ ok: true, code: OTHER });
    await r.tick();
    await r.tick();
    await r.tick();
    expect(r.handed.map((each) => each.code)).toEqual([CODE]);
    expect(r.opened).toHaveLength(1);
    // decided: the waiting code goes to the screen that is open
    const takes = vi.fn();
    r.state.place = { place: "screen", screen: { takeHanded: takes } };
    await r.tick();
    expect(r.handed.map((each) => each.code)).toEqual([CODE, OTHER]);
    expect(takes).toHaveBeenCalledOnce();
    expect(r.opened).toHaveLength(1);
  });

  it("does not replace a code no screen has taken yet", async () => {
    const r = rig();
    r.answers.push({ ok: true, code: CODE }, { ok: true, code: OTHER });
    await r.tick();
    // the screen has not mounted: the second code waits instead of replacing the first
    await r.tick();
    expect(r.handed.map((each) => each.code)).toEqual([CODE]);
    expect(r.opened).toHaveLength(1);
    r.screenTakes();
    await r.tick();
    expect(r.handed.map((each) => each.code)).toEqual([CODE, OTHER]);
  });

  it("drops a waiting code once its minute is up, and a handed one no screen ever took", async () => {
    const r = rig();
    r.state.place = { place: "busy" };
    r.answers.push({ ok: true, code: CODE });
    await r.tick();
    await r.tick(JOIN_HOLD_MS);
    r.state.place = { place: "none" };
    await r.tick();
    expect(r.handed).toEqual([]);
    // handed and never taken: dropped after a while, so the next code is not held back for ever
    r.answers.push({ ok: true, code: CODE });
    await r.tick();
    expect(r.handed).toHaveLength(1);
    r.answers.push({ ok: true, code: OTHER });
    await r.tick(HANDED_STALE_MS + 1);
    await r.tick();
    expect(r.handed.map((each) => each.code)).toEqual([CODE, OTHER]);
  });

  it("leaves the code waiting when the router is not up yet, and tries again", async () => {
    const opens = vi.fn<() => void>().mockImplementationOnce(() => {
      throw new Error("not mounted");
    });
    const answers: Taken[] = [{ ok: true, code: CODE }];
    let handed: string | undefined;
    let at = 5;
    let next: (() => void) | undefined;
    startJoinPoll({
      hands: { takeJoin: async () => answers.shift() ?? { ok: true, code: undefined } },
      signedIn: () => true,
      place: () => ({ place: "none" }),
      hand: (code) => {
        handed = code;
      },
      hasHanded: () => handed !== undefined,
      dropHanded: () => {
        handed = undefined;
      },
      open: opens,
      now: () => at,
      later: (act) => {
        next = act;
        return () => undefined;
      },
    });
    for (let look = 0; look < 2; look += 1) {
      at += JOIN_EVERY_MS;
      next?.();
      for (let turn = 0; turn < 20; turn += 1) {
        await Promise.resolve();
      }
    }
    expect(opens).toHaveBeenCalledTimes(2);
    expect(handed).toBe(CODE);
  });

  it("stops when told to", async () => {
    const r = rig();
    r.poll.stop();
    await r.tick();
    expect(r.takes).not.toHaveBeenCalled();
  });
});

describe("the order of things does not matter", () => {
  it("opens the screen again while a handed code waits and no screen has taken it (a gate that was shut, a page that did not mount), then stops once one does", async () => {
    const r = rig();
    r.answers.push({ ok: true, code: CODE });
    await r.tick();
    expect(r.opened).toHaveLength(1);
    await r.tick();
    expect(r.opened).toHaveLength(1);
    await r.tick(REOPEN_MS);
    expect(r.opened).toHaveLength(2);
    r.screenTakes();
    await r.tick(REOPEN_MS);
    await r.tick(REOPEN_MS);
    expect(r.opened).toHaveLength(2);
    expect(r.handed).toHaveLength(1);
  });

  it("tells a screen that opened after the hand-over to take the code, as a Connect screen opened by the person while the code is on its way", async () => {
    const r = rig();
    r.answers.push({ ok: true, code: CODE });
    await r.tick();
    expect(r.opened).toHaveLength(1);
    // the person opens the Connect screen: it is idle and nothing took the code at its mount
    const takes = vi.fn(() => r.screenTakes());
    r.state.place = { place: "screen", screen: { takeHanded: takes } };
    await r.tick();
    expect(takes).toHaveBeenCalledOnce();
    expect(r.taken).toEqual([CODE]);
    await r.tick();
    expect(takes).toHaveBeenCalledOnce();
  });

  it("opens nothing for the extension's repeats of a code a screen took, and a code taken a long while ago is a new one", async () => {
    const r = rig();
    r.answers.push({ ok: true, code: CODE });
    await r.tick();
    r.screenTakes();
    // the extension offers the same code again every few seconds while it is the one it shows
    r.answers.push({ ok: true, code: CODE }, { ok: true, code: CODE });
    await r.tick();
    await r.tick();
    expect(r.handed).toHaveLength(1);
    expect(r.opened).toHaveLength(1);
    await r.tick(CONSUMED_MS);
    r.answers.push({ ok: true, code: CODE });
    await r.tick();
    expect(r.handed).toHaveLength(2);
  });

  it("goes back to a page that cannot take the code once, not for ever: a code no screen took is dropped, and its repeats are not handed again", async () => {
    const r = rig();
    // the page opened has no approver (place stays none), and the extension keeps offering the same code for as long as it lives (under two minutes)
    for (let at = 0; at < 100_000; at += JOIN_EVERY_MS) {
      r.answers.push({ ok: true, code: CODE });
      await r.tick();
    }
    expect(r.opened.length).toBeLessThanOrEqual(2);
    expect(r.handed).toHaveLength(1);
  });

  it("does not ask the host again while the last ask has not answered", async () => {
    vi.useFakeTimers();
    try {
      const r = rig();
      r.takes.mockImplementation(() => new Promise(() => undefined));
      for (let look = 0; look < 6; look += 1) {
        const tick = r.tick();
        await vi.advanceTimersByTimeAsync(TAKE_WAIT_MS);
        await tick;
      }
      expect(r.takes).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("goes on looking when the host does not answer", async () => {
    vi.useFakeTimers();
    try {
      const r = rig();
      r.takes.mockImplementationOnce(() => new Promise(() => undefined));
      r.answers.push({ ok: true, code: CODE });
      const first = r.tick();
      await vi.advanceTimersByTimeAsync(TAKE_WAIT_MS);
      await first;
      await r.tick(ASK_STUCK_MS);
      await vi.advanceTimersByTimeAsync(0);
      expect(r.takes).toHaveBeenCalledTimes(2);
      expect(r.handed).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
