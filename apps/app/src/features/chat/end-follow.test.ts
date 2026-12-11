import { describe, expect, it } from "vitest";

import { CHIPS_OMEGA, chipsStepPt } from "./chips-row";
import {
  AWAY_OMEGA,
  arrived,
  atClose,
  CLEAR_SLOP,
  CLOSE_CHECK_MS,
  type CloseWindow,
  COMMIT_WRAP,
  CUT_PREP_PT,
  capStep,
  closeChecked,
  closeGate,
  collapseAt,
  collapseSeen,
  commitShift,
  DECLARE_MS,
  endTarget,
  FALL_WINDOW_MS,
  type FollowState,
  followFrame,
  GLIDE_FRAMES,
  gapAtEvent,
  type Latch,
  latchStart,
  latchStep,
  movedElsewhere,
  moveRoute,
  newRowsUnsized,
  noWrites,
  type PinState,
  personMoved,
  REST_AWAY,
  REST_QUIET_MS,
  REST_TRIES,
  RETURN_PT,
  replyLine,
  restStep,
  type ScrollEvent,
  type ScrollMemory,
  SEND_OMEGA,
  SIZE_WAIT_MS,
  SLACK_PT,
  scrollLatch,
  scrollStart,
  scrollStep,
  shiftIssued,
  shiftsLeft,
  shiftTaken,
  slackFor,
  stepSpring,
  taken,
  WINDOW_MAX_MS,
  WRITE_FRAMES,
  writeIssued,
  writeLanded,
  writesAfterBreak,
  writesOfIntent,
  writesTick,
} from "./end-follow";
import { followMove } from "./follow";

/** The spring run from rest in 60 Hz frames: the position at each frame. */
function run(from: number, target: number, omega: number, frames: number, retarget?: { at: number; to: number }) {
  let pos = from;
  let vel = 0;
  let aim = target;
  const out: number[] = [pos];
  for (let f = 1; f <= frames; f++) {
    if (retarget && f === retarget.at) aim = retarget.to;
    ({ pos, vel } = stepSpring(pos, vel, aim, 1 / 60, omega));
    out.push(pos);
  }
  return { out, pos, vel };
}

describe("endTarget", () => {
  it("is the end the list can reach, never negative", () => {
    expect(endTarget({ contentLength: 1500, scrollLength: 700 })).toBe(800);
    expect(endTarget({ contentLength: 300, scrollLength: 700 })).toBe(0);
  });
});

describe("stepSpring", () => {
  it("settles on the target in about a quarter of a second at the send rate, and never overshoots", () => {
    const { out } = run(0, 100, SEND_OMEGA, 30);
    expect(Math.max(...out)).toBeLessThanOrEqual(100.0001);
    expect(out[15]).toBeGreaterThan(95); // 250 ms
    expect(out[30]).toBeGreaterThan(99.9);
  });

  it("is monotonic: no frame moves against the motion", () => {
    const { out } = run(0, 1850, AWAY_OMEGA, 60);
    for (let i = 1; i < out.length; i++) expect(out[i] as number).toBeGreaterThanOrEqual(out[i - 1] as number);
  });

  it("covers a long way in about the same time as a short one (a bounded motion, whatever the distance)", () => {
    const near = run(0, 100, AWAY_OMEGA, 30).out;
    const far = run(0, 1850, AWAY_OMEGA, 30).out;
    expect((far[30] as number) / 1850).toBeCloseTo((near[30] as number) / 100, 6);
    expect((far[30] as number) / 1850).toBeGreaterThan(0.97); // 0.5 s
  });

  it("starts without a step: the first frame moves a few points, not a jump", () => {
    const { out } = run(0, 1850, AWAY_OMEGA, 3);
    expect(out[1] as number).toBeLessThan(0.05 * 1850);
  });

  it("is one motion across a retarget: no step in position or velocity when the end moves", () => {
    // the end grows by 40 (the typing dots arrive) while the thread is in motion
    const { out } = run(0, 100, SEND_OMEGA, 40, { at: 6, to: 140 });
    const steps = out.slice(1).map((p, i) => p - (out[i] as number));
    for (let i = 1; i < steps.length; i++) {
      // the per-frame displacement changes by no more than the spring's own acceleration allows (omega squared, the distance, one frame squared)
      expect(Math.abs((steps[i] as number) - (steps[i - 1] as number))).toBeLessThan((SEND_OMEGA * SEND_OMEGA * 140) / 3600);
    }
    expect(out[40] as number).toBeGreaterThan(139.5);
    expect(Math.max(...out)).toBeLessThanOrEqual(140.0001);
  });

  it("settles from rest in a retarget too (the dots after the row had arrived)", () => {
    const first = run(0, 100, SEND_OMEGA, 40);
    let { pos, vel } = first;
    for (let f = 0; f < 40; f++) ({ pos, vel } = stepSpring(pos, vel, 140, 1 / 60, SEND_OMEGA));
    expect(pos).toBeCloseTo(140, 1);
    expect(arrived(pos, vel, 140)).toBe(true);
  });
});

describe("taken", () => {
  it("never takes a target below where the thread is while it moves (a stale reading would turn it back)", () => {
    expect(taken(500, 520, true)).toBe(520);
    expect(taken(540, 520, true)).toBe(540);
  });
  it("takes a smaller target at rest", () => {
    expect(taken(500, 520, false)).toBe(500);
  });
});

describe("a list moved by something else", () => {
  it("is carried on from where it is, not dragged back", () => {
    // ahead of the command: another writer
    expect(movedElsewhere(611.4, 523.2, 523.2, 1)).toBe(true);
    expect(movedElsewhere(523.1, 523.2, 523.2, 1)).toBe(false);
    // a frame behind the spring is not another writer
    expect(movedElsewhere(29803.7 - 2, 29803.7, 29803.7 - 2, 1)).toBe(false);
    // read going back from its last reading: another writer (the user, a clamp)
    expect(movedElsewhere(500, 523.2, 523.2, 1)).toBe(true);
  });

  it("is not a list that reads late: a reading far behind the command that stands still or climbs is its echo", () => {
    expect(movedElsewhere(5865.1, 5882, 5865.1, 1)).toBe(false);
    expect(movedElsewhere(5870, 5882, 5865.1, 1)).toBe(false);
    // and the same going the other way
    expect(movedElsewhere(5900, 5882, 5900, -1)).toBe(false);
    expect(movedElsewhere(5900, 5882, 5880, -1)).toBe(true);
  });
});

/**
 * The follower run against a list that reads late: each frame the list reports where the commands had put it `lag` frames ago (`lag: Infinity`: it
 * never reports while it is driven, as the Android emulator's did: act stood at 5865.1 for 1.5 s). Returns each frame's commanded position.
 */
function drive({
  lag,
  frames,
  target,
  start = 5865.1,
  cap = 44,
  dt = 1 / 60,
}: {
  lag: number;
  frames: number;
  target: number;
  start?: number;
  cap?: number;
  dt?: number;
}) {
  let s: FollowState = { pos: start, vel: 0, cmd: start, seen: start };
  const sent: number[] = [start];
  const cmds: number[] = [];
  for (let f = 0; f < frames; f++) {
    const here = lag === Number.POSITIVE_INFINITY ? start : (sent[Math.max(0, sent.length - 1 - lag)] as number);
    const out = followFrame(s, { here, target, dt, omega: AWAY_OMEGA, cap, cut: false });
    s = out.s;
    sent.push(out.to);
    cmds.push(out.to);
    if (out.done) break;
  }
  return { cmds };
}

describe("a list that reads late", () => {
  for (const lag of [1, 3, 8, Number.POSITIVE_INFINITY]) {
    it(`does not restart the glide (list reads ${lag === Number.POSITIVE_INFINITY ? "nothing" : `${lag} frames behind`})`, () => {
      const { cmds } = drive({ lag, frames: 120, target: 5960.5 });
      // the glide runs: every frame goes on from the one before, forward, and within the cap
      for (let i = 1; i < cmds.length; i++) {
        const d = (cmds[i] as number) - (cmds[i - 1] as number);
        expect(d).toBeGreaterThanOrEqual(0);
        expect(d).toBeLessThanOrEqual(44);
      }
      // and it gets there, within 1 s at 60 fps
      expect(cmds[cmds.length - 1]).toBeCloseTo(5960.5, 0);
      expect(cmds.length).toBeLessThan(60);
    });
  }

  it("holds the 44 pt cap on a late frame while the list stands still", () => {
    const { cmds } = drive({ lag: Number.POSITIVE_INFINITY, frames: 4, target: 6400, dt: 0.064 });
    for (let i = 1; i < cmds.length; i++) expect((cmds[i] as number) - (cmds[i - 1] as number)).toBeLessThanOrEqual(44);
    expect(cmds[0]).toBeLessThanOrEqual(5865.1 + 44);
    expect(cmds[3]).toBeGreaterThan(cmds[0] as number);
  });

  it("still carries on from where the list is when something moves it ahead of the glide", () => {
    let s: FollowState = { pos: 5900, vel: 100, cmd: 5900, seen: 5900 };
    const out = followFrame(s, { here: 5990, target: 6100, dt: 1 / 60, omega: AWAY_OMEGA, cap: 44, cut: false });
    expect(out.to).toBeGreaterThan(5990);
    s = out.s;
    expect(s.seen).toBe(5990);
  });
});

describe("the end the spring aims at", () => {
  it("falls short of the end by a few pt, less on a short move, none on a cut", () => {
    expect(slackFor(300, false)).toBe(SLACK_PT);
    expect(slackFor(6, false)).toBeCloseTo(1.5);
    expect(slackFor(-3, false)).toBe(0);
    expect(slackFor(300, true)).toBe(0);
  });

  it("is never past an end that settles a few pt lower than the first reading, so the list is not clamped in one frame", () => {
    // the first reading of the end 100, the typing dots' row then measures smaller and the end settles at 98
    const first = 100;
    const settled = 98;
    const slack = slackFor(first - 0, false);
    let pos = 0;
    let vel = 0;
    let worst = 0;
    for (let f = 0; f < 120; f++) {
      const aim = f < 20 ? first - slack : f < 40 ? settled - slack : settled;
      ({ pos, vel } = stepSpring(pos, vel, aim, 1 / 60, SEND_OMEGA));
      // the list clamps to the end it has at that moment: the clamp is the step the eye sees
      const end = f < 30 ? first : settled;
      worst = Math.max(worst, pos - end);
    }
    expect(worst).toBeLessThanOrEqual(0.05);
    expect(pos).toBeCloseTo(settled, 0);
  });
});

describe("the composer's collapse at the press", () => {
  it("is what the capsule is taller than one line by", () => {
    expect(collapseAt(101.8, 44)).toBeCloseTo(57.8);
    expect(collapseAt(44, 44)).toBe(0);
    expect(collapseAt(45, 44)).toBe(0);
  });

  it("is seen when the content shrinks by about that much between two readings", () => {
    expect(collapseSeen(30857, 30799, 57.8)).toBe(true);
    expect(collapseSeen(30857, 30855, 57.8)).toBe(false);
    expect(collapseSeen(30857, 30799, 0)).toBe(false);
  });
});

describe("a reply's own lines after a send", () => {
  it("are the plain follow's: the followed row at the end, growing by a line, after the send's beat", () => {
    expect(replyLine({ followed: true, grew: 22, sinceSendMs: 800 })).toBe(true);
  });

  it("are not the send settling (the dots' row settles by 2 pt), a new row, or the send's first beat", () => {
    expect(replyLine({ followed: true, grew: 2, sinceSendMs: 800 })).toBe(false);
    expect(replyLine({ followed: false, grew: 57, sinceSendMs: 800 })).toBe(false);
    expect(replyLine({ followed: true, grew: 22, sinceSendMs: 200 })).toBe(false);
  });
});

describe("the commit view that keeps the follower's scrolls frame by frame", () => {
  it("is shifted differently at every frame of a move, however far, and stays small", () => {
    for (const distance of [40, 125, 310, 1200, 29803]) {
      let pos = 5000;
      let vel = 0;
      let before = commitShift(pos);
      const target = pos + distance;
      for (let f = 0; f < 60; f++) {
        const next = stepSpring(pos, vel, target, 1 / 60, 14);
        const moved = next.pos - pos;
        pos = next.pos;
        vel = next.vel;
        const now = commitShift(pos);
        // a frame that moves the thread by more than a tenth of a pt changes the view, so the frame is drawn
        if (Math.abs(moved) > 0.1) expect(now).not.toBe(before);
        expect(Math.abs(now)).toBeLessThan(COMMIT_WRAP);
        before = now;
      }
    }
  });

  it("is still when the thread is", () => {
    expect(commitShift(812.5)).toBe(commitShift(812.5));
    expect(commitShift(0)).toBe(-0);
  });
});

describe("a frame that comes late", () => {
  /** The glide of a row of quick replies as the Xiaomi drew it: the frames that come, by how long they waited (ms), with the spring exact in time. */
  const glide = (distance: number, waits: number[], cap: number) => {
    let state = { pos: 0, vel: 0 };
    const out = [0];
    for (let f = 0; f < 400; f++) {
      const dt = (waits[f % waits.length] as number) / 1000;
      state = capStep(state, stepSpring(state.pos, state.vel, distance, dt, 14), cap, dt);
      out.push(state.pos);
      if (Math.abs(state.pos - distance) < 0.3 && Math.abs(state.vel) < 6) break;
    }
    return out;
  };
  const biggest = (frames: number[]) => Math.max(...frames.slice(1).map((pos, at) => Math.abs(pos - (frames[at] as number))));
  const LATE = [17, 33, 50, 17, 33, 50, 17, 17];

  it("without a cap carries the thread by the speed times the wait: 25 pt in a 50 ms frame for a 100 pt row", () => {
    expect(biggest(glide(100, LATE, 0))).toBeGreaterThan(20);
  });

  it("with the cap never moves the thread by more than it, in any frame", () => {
    for (const distance of [40, 100, 150, 450]) expect(biggest(glide(distance, LATE, 15))).toBeLessThanOrEqual(15 + 1e-9);
  });

  it("still reaches the end, in under a second and a half at those late frames, and moves for at least 200 ms", () => {
    const frames = glide(100, LATE, 15);
    expect(Math.abs((frames.at(-1) as number) - 100)).toBeLessThan(0.5);
    const ms = frames.length * (LATE.reduce((a, b) => a + b, 0) / LATE.length);
    expect(ms).toBeLessThan(1500);
    expect(ms).toBeGreaterThan(200);
  });

  it("changes nothing while frames come on time", () => {
    const on = [1000 / 60];
    const plain = glide(100, on, 0);
    const capped = glide(100, on, 15);
    expect(capped).toEqual(plain);
  });

  it("holds the speed down with the position, so the spring does not leap after the frame it held", () => {
    const held = capStep({ pos: 0, vel: 0 }, { pos: 40, vel: 800 }, 15, 0.05);
    expect(held.pos).toBe(15);
    expect(held.vel).toBeCloseTo(300);
  });
});

/**
 * Quick replies that land while a send's window is still open (the chips call answered in 216 ms). The window's timers run on the JS
 * thread and the spring on the UI thread: on a busy emulator the end moved 9821 -> 9912.8 as the window ran out, the new aim reached the UI thread
 * with the window's close, and the window closed with the spring at its old aim, the reply and both quick replies under the composer for good.
 */
describe("a row that lands as the send's window runs out", () => {
  const dt = 0.064; // the frames gas2 logged
  const run = (from: FollowState, target: number, omega: number, cap: number, maxMs: number) => {
    let s = from;
    const cmds: number[] = [];
    let ms = 0;
    let done = false;
    while (!done && ms < maxMs) {
      const out = followFrame(s, { here: s.cmd, target, dt, omega, cap, cut: false });
      s = out.s;
      cmds.push(out.to);
      done = out.done;
      ms += dt * 1000;
    }
    return { s, cmds, done, ms };
  };
  // the send's spring on its way to the old aim, 9735 -> 9821
  const start: FollowState = { pos: 9735, vel: 0, cmd: 9735, seen: 9735 };
  const oldAim = run(start, 9821, SEND_OMEGA, 0, WINDOW_MAX_MS);
  const end = 9912.8;

  it("was left under the composer when the window closed on time alone", () => {
    expect(oldAim.done).toBe(true);
    const below = end - oldAim.s.pos;
    expect(below).toBeGreaterThan(90);
    // the window now reads the row on screen before it closes, and brings it in
    expect(atClose({ below, taken: false, extended: false })).toBe("glide");
  });

  it("is brought in with the window kept open: forward every frame, within the 44 px cap, to the end within the window's limit", () => {
    const cap = chipsStepPt(2.625);
    const { s, cmds, done, ms } = run(oldAim.s, end, CHIPS_OMEGA, cap, WINDOW_MAX_MS);
    expect(done).toBe(true);
    expect(ms).toBeLessThan(WINDOW_MAX_MS);
    let prev = oldAim.s.pos;
    for (const c of cmds) {
      expect(c - prev).toBeGreaterThanOrEqual(0);
      expect(c - prev).toBeLessThanOrEqual(cap + 1e-9);
      prev = c;
    }
    // and the window then closes: nothing under the composer
    expect(atClose({ below: end - s.pos, taken: false, extended: true })).toBe("close");
  });

  it("keeps the spring's speed when the end moves on while it is still moving (no stop and start)", () => {
    // the window runs out three frames into the move: the extension retargets the moving spring
    let s = start;
    for (let f = 0; f < 3; f++) s = followFrame(s, { here: s.cmd, target: 9821, dt, omega: SEND_OMEGA, cap: 0, cut: false }).s;
    expect(s.vel).toBeGreaterThan(0);
    const next = followFrame(s, { here: s.cmd, target: end, dt, omega: CHIPS_OMEGA, cap: chipsStepPt(2.625), cut: false });
    expect(next.s.vel).toBeGreaterThan(0);
    expect(next.to).toBeGreaterThan(s.pos);
  });

  it("is placed in one move when even the extended window ends short (a list that cannot be moved there on the spring)", () => {
    expect(atClose({ below: 40, taken: false, extended: true })).toBe("place");
  });

  it("is left where it is when you have taken the list, or when it already clears the composer", () => {
    expect(atClose({ below: 130, taken: true, extended: false })).toBe("close");
    expect(atClose({ below: CLEAR_SLOP, taken: false, extended: false })).toBe("close");
    expect(atClose({ below: -200, taken: false, extended: false })).toBe("close");
    expect(atClose({ below: Number.NaN, taken: false, extended: false })).toBe("close");
  });
});

describe("the pin: one latch a finger breaks at once, and only coming back to the end yourself sets again", () => {
  const pinned = { pinned: true, touch: 0 } as const;
  it("breaks the moment a drag starts, wherever the list is", () => {
    expect(latchStep("begin", pinned, { gap: 0, velocity: 0 })).toEqual({ pinned: false, touch: 1 });
  });

  it("is decided where the drag is let go when there is no fling: at the end (within RETURN_PT) it holds again, above it stays off", () => {
    const dragging = { pinned: false, touch: 1 } as const;
    expect(latchStep("end", dragging, { gap: 0, velocity: 0 })).toEqual({ pinned: true, touch: 0 });
    expect(latchStep("end", dragging, { gap: RETURN_PT, velocity: 0 })).toEqual({ pinned: true, touch: 0 });
    expect(latchStep("end", dragging, { gap: RETURN_PT + 1, velocity: 0 })).toEqual({ pinned: false, touch: 0 });
    // a small swipe up mid-reply (40 pt) is yours: the old rule pinned anything within 80 pt and pulled it straight back
    expect(latchStep("end", dragging, { gap: 40, velocity: 0 })).toEqual({ pinned: false, touch: 0 });
  });

  it("waits for a fling to come to rest, and decides there", () => {
    const flinging = latchStep("end", { pinned: false, touch: 1 }, { gap: 0, velocity: -2.4 });
    expect(flinging).toEqual({ pinned: false, touch: 2 });
    expect(latchStep("momentum", flinging, { gap: 900, velocity: 0 })).toEqual({ pinned: false, touch: 0 });
    expect(latchStep("momentum", flinging, { gap: 3, velocity: 0 })).toEqual({ pinned: true, touch: 0 });
  });

  it("re-pins at any scroll come to rest at the end (Android reports a release with no speed, then flings on to the end)", () => {
    const released = latchStep("end", { pinned: false, touch: 1 }, { gap: 400, velocity: 0 });
    expect(released).toEqual({ pinned: false, touch: 0 });
    expect(latchStep("momentum", released, { gap: 0, velocity: 0 })).toEqual({ pinned: true, touch: 0 });
    // but not under a finger that landed again before the last scroll came to rest
    expect(latchStep("momentum", { pinned: false, touch: 1 }, { gap: 0, velocity: 0 })).toEqual({ pinned: false, touch: 1 });
  });

  it("does not unpin at a momentum end above the end that no fling of yours started (iOS reports the list's own animated scrolls so)", () => {
    expect(latchStep("momentum", pinned, { gap: 900, velocity: 0 })).toEqual(pinned);
    expect(latchStep("momentum", { pinned: false, touch: 0 }, { gap: 900, velocity: 0 })).toEqual({ pinned: false, touch: 0 });
  });

  it("reads the end from a scroll event, with the room under the rows the event leaves out (Android: the keyboard's padding)", () => {
    const e = { contentOffset: { y: 5000 }, contentSize: { height: 5900 }, layoutMeasurement: { height: 600 } };
    expect(gapAtEvent(e, 0)).toBe(300);
    // the keyboard up: the list pads 300 pt under its rows, and the end is that much further
    expect(gapAtEvent(e, 300)).toBe(600);
    expect(gapAtEvent({ ...e, contentOffset: { y: 5600 } }, 300)).toBe(0);
    // iOS: the inset rides on the event
    expect(gapAtEvent({ ...e, contentInset: { bottom: 300 } }, 0)).toBe(600);
  });
});

describe("the gate a closing window goes through", () => {
  const base = { checkAt: undefined, now: 10_000, answered: false, sameWindow: true, below: 0, taken: false, extended: false } as const;

  it("asks for a reading when none is out", () => {
    expect(closeGate(base)).toBe("measure");
  });

  it("waits for a reading that is out, up to 300 ms, and closes on time alone after it", () => {
    expect(closeGate({ ...base, checkAt: 10_000 })).toBe("wait");
    expect(closeGate({ ...base, checkAt: 9_800 })).toBe("wait");
    expect(closeGate({ ...base, checkAt: 9_701 })).toBe("wait");
    expect(closeGate({ ...base, checkAt: 9_700 })).toBe("wait"); // exactly 300 ms: still waiting
    expect(closeGate({ ...base, checkAt: 9_699 })).toBe("close"); // 301 ms
    expect(closeGate({ ...base, checkAt: 1_000 })).toBe("close");
    expect(CLOSE_CHECK_MS).toBe(300);
  });

  it("ignores a reading that comes for another window or a list that is gone", () => {
    expect(closeGate({ ...base, checkAt: 9_900, answered: true, sameWindow: false, below: 130 })).toBe("ignore");
    expect(closeGate({ ...base, checkAt: 9_900, answered: false, sameWindow: false })).toBe("ignore");
  });

  it("ignores a reading nobody is waiting for", () => {
    expect(closeGate({ ...base, checkAt: undefined, answered: true, below: 130 })).toBe("ignore");
  });

  it("decides an answered reading by atClose: glide, then place once extended, close when clear or taken", () => {
    const answered = { ...base, checkAt: 9_900, answered: true };
    expect(closeGate({ ...answered, below: 130 })).toBe("glide");
    expect(closeGate({ ...answered, below: 130, extended: true })).toBe("place");
    expect(closeGate({ ...answered, below: 2 })).toBe("close");
    expect(closeGate({ ...answered, below: 130, taken: true })).toBe("close");
    expect(closeGate({ ...answered, below: 130, taken: true, extended: true })).toBe("close");
  });
});

describe("closeChecked, the window's close check run against a clock and a list that answers when it likes", () => {
  function fake(start: Partial<CloseWindow> = {}) {
    const log: string[] = [];
    let clock = 50_000;
    let answer: ((below: number, same: boolean) => void) | undefined;
    let canRead = true;
    const person = { taken: false };
    const w: CloseWindow = { at: clock, ...start };
    const deps = {
      now: () => clock,
      read: (a: (below: number, same: boolean) => void) => {
        if (!canRead) return false;
        log.push("read");
        answer = a;
        return true;
      },
      taken: () => person.taken,
      close: () => void log.push("close"),
      glide: (below: number) => void log.push(`glide ${below}`),
      place: (below: number) => void log.push(`place ${below}`),
      probe: (line: string) => void log.push(line),
    };
    return {
      w,
      log,
      person,
      check: () => closeChecked(w, deps),
      tick: (ms: number) => void (clock += ms),
      reply: (below: number, same = true) => answer?.(below, same),
      cannotRead: () => void (canRead = false),
      pending: () => answer !== undefined,
    };
  }

  it("asks once, waits while the reading is out, and acts on the answer", () => {
    const f = fake();
    f.check();
    f.tick(100);
    f.check();
    f.tick(100);
    f.check();
    expect(f.log).toEqual(["read"]);
    f.reply(130);
    expect(f.log).toEqual(["read", "C check below=130 glide", "glide 130"]);
    expect(f.w.extended).toBe(true);
    expect(f.w.checkAt).toBeUndefined();
  });

  it("closes on time alone when no reading comes: not before 300 ms, at 301", () => {
    const f = fake();
    f.check();
    f.tick(300);
    f.check();
    expect(f.log).toEqual(["read"]);
    f.tick(1);
    f.check();
    expect(f.log).toEqual(["read", "close"]);
  });

  it("ignores the reading that comes after the time-out closed the window", () => {
    const f = fake();
    f.check();
    f.tick(301);
    f.check();
    f.reply(130, false); // the component's window is gone by now
    expect(f.log).toEqual(["read", "close"]);
  });

  it("ignores a reading for a window that is not the current one (a new send, or the list unmounted)", () => {
    const f = fake();
    f.check();
    f.reply(130, false);
    expect(f.log).toEqual(["read"]);
    expect(f.w.extended).toBeUndefined();
    expect(f.w.checkAt).toBeDefined();
  });

  it("closes at once when the last row cannot be read at all", () => {
    const f = fake();
    f.cannotRead();
    f.check();
    expect(f.log).toEqual(["close"]);
    expect(f.w.checkAt).toBeUndefined();
  });

  it("extends once: the second short reading places the list, closed first, and never glides again", () => {
    const f = fake();
    f.check();
    f.reply(130);
    f.tick(1_800);
    f.check();
    f.reply(40);
    expect(f.log).toEqual(["read", "C check below=130 glide", "glide 130", "read", "C check below=40 place", "close", "place 40"]);
  });

  it("restarts the window's clock when it extends, so the extension has its own full window", () => {
    const f = fake();
    f.check();
    f.tick(250);
    const before = f.w.at;
    f.reply(130);
    expect(f.w.at).toBeGreaterThan(before);
    expect(f.w.arrivedAt).toBeUndefined();
    expect(f.w.settled).toBe(true);
  });

  it("leaves the list where it is when the person took it while the reading was out", () => {
    const f = fake();
    f.check();
    f.person.taken = true;
    f.reply(130);
    expect(f.log).toEqual(["read", "C check below=130 close", "close"]);
  });

  it("closes without moving the list when the row already clears the composer", () => {
    const f = fake();
    f.check();
    f.reply(2);
    expect(f.log).toEqual(["read", "C check below=2 close", "close"]);
  });
});

describe("Transcript.tsx is wired through the gate", () => {
  // the app's tests have no Node types: the one call this makes, typed here (as ./select-native.test.ts does)
  const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
  const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
  const source = fs.readFileSync(new URL("./Transcript.tsx", import.meta.url), "utf8");
  it("closes a window through closeChecked, and as soon as the latch says the list was taken", () => {
    expect(source).toContain("closeChecked(w, {");
    // the latch's word reaching this thread ends the window (the spring let go on the UI thread already, in the frame the drag began)
    expect(source).toMatch(
      /const latched = \(kind: string, pinned: boolean, uiAt: number, gap: number\) => \{[\s\S]*?if \(!pinned\) \{[\s\S]*?if \(sendWin\.current\) \{\s*probe\("W taken"\);\s*closeWindow\(\);/,
    );
    // handed to the latch once the render is committed (a ref is not written while rendering, which keeps the list under the React Compiler)
    expect(source).toMatch(/useLayoutEffect\(\(\) => \{\s*latchedRef\.current = latched;\s*\}\);/);
  });

  it("never follows with the list's own scrollToEnd (it retries back to the end under a finger) and keeps no JS drag flags", () => {
    expect(source).not.toMatch(/scrollToEnd\(\{ animated: move/);
    expect(source).not.toContain("draggingRef");
    expect(source).not.toContain("flingRef");
    expect(source).toContain("follower.toEnd(");
    expect(source).toContain("usePinLatch(scrollRef, onLatch)");
    // the window's own timers go through the check, never straight to a close
    expect(source).toMatch(/\)\s*closeCheck\(w\);\s*if \(sendWin\.current === w\) w\.raf/);
  });
});

describe("Transcript.tsx keeps the pin as one state", () => {
  const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
  const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
  const source = fs.readFileSync(new URL("./Transcript.tsx", import.meta.url), "utf8");
  const rest = fs.readFileSync(new URL("./end-follow.ts", import.meta.url), "utf8");
  it("keeps no decision of the reader's scroll on this thread: the pin's latch on the UI thread makes it, and what it decided arrives as it does for a drag", () => {
    expect(source).not.toContain("scrollStep(");
    expect(source).not.toContain("lastScroll");
    expect(source).not.toContain("scrollPin");
    // the rest reads the pin alone
    expect(source).toMatch(/restStep\(\{\s*pinned: followerState\.pinned\.get\(\) === 1,/);
    for (const gone of ["readerStep", "readerUp", "readerStart", "movedUp"]) {
      expect(source).not.toContain(gone);
      expect(rest).not.toContain(gone);
    }
  });
  it("judges the first scroll of a list against where the list stands when it opens", () => {
    expect(source).toMatch(
      /followerState\.listKey\.set\(listKey\);\s*followerState\.scrollMem\.set\(state \? scrollStart\(listKey, state\.scroll, gapOf\(state\)\) : scrollStart\(listKey\)\)/,
    );
    expect(source).toMatch(/useEffect\(\(\) => \{\s*setAway\(startAt !== undefined\);[\s\S]*?seedScroll\(\);/);
  });
  it("ends a send's window when the reader's scroll breaks the pin, as a drag does (latched)", () => {
    expect(source).toMatch(/if \(!pinned\) \{[\s\S]*?if \(sendWin\.current\) \{\s*probe\("W taken"\);\s*closeWindow\(\);/);
    // a scroll that came back to the end only shows it
    expect(source).toMatch(/if \(kind === "scroll"\) return;/);
  });
  it("records an app-made scroll up (a reveal) as a glide with the follower, which the latch consumes when it lands, and nothing else of its own", () => {
    expect(source).toMatch(/if \(target < state\.scroll\) follower\.glide\(state\.scroll, target\);/);
    expect(source).not.toMatch(/revealUntil|REVEAL_MAX_MS/);
  });
});

describe("the pin's latch decides the reader's scroll on the UI thread", () => {
  const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
  const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
  const hook = fs.readFileSync(new URL("./useEndFollower.ts", import.meta.url), "utf8");
  const ride = fs.readFileSync(new URL("./useKeyboardRide.ts", import.meta.url), "utf8");
  const latch = hook.slice(hook.indexOf("export function usePinLatch"));
  const source = fs.readFileSync(new URL("./Transcript.tsx", import.meta.url), "utf8");
  it("hears the list's scroll events in the latch's own handler, beside the drag's", () => {
    expect(hook).toMatch(/const LATCH_EVENTS = \["onScrollBeginDrag", "onScrollEndDrag", "onMomentumScrollEnd", "onScroll"\];/);
    expect(latch).toMatch(/scrollLatch\(before, key, \{/);
    // an offset no list can have is no one's scroll
    expect(latch).toMatch(/if \(lostOffset\(e\.contentOffset\.y, e\.contentSize\.height\)\) return;/);
  });
  it("tells the app's scroll from the person's by one record (the intent counter and the writes in flight), never by a clock", () => {
    expect(latch).toMatch(
      /const step = scrollLatch\(before, key, \{ y: e\.contentOffset\.y, gap, at: Date\.now\(\), declared: Platform\.OS === "android" \}\);/,
    );
    // an echo is overwritten by the person's offset in the frame it arrives
    expect(latch).toMatch(/if \(step\.restore !== null\) scrollTo\(scrollRef, 0, step\.restore, false\);/);
    // the intent goes up on a break of the pin of any kind: a scroll (inside scrollLatch), a drag (here), the screen opening part way up (pinNow)
    expect(latch).toMatch(/if \(was\.pinned && !next\.pinned\) noteBreak\(\);/);
    expect(hook).toMatch(/if \(was && !on\) noteBreak\(\);/);
    for (const clock of ["rideUntil", "revealUntil", "writeAt", "lateWrite", "scrollWriter", "WRITE_TAIL_MS", "RIDE_MAX_MS", "RIDE_TAIL_MS", "REVEAL_MAX_MS"]) {
      expect(hook, clock).not.toContain(clock);
      expect(ride, clock).not.toContain(clock);
      expect(source, clock).not.toContain(clock);
    }
  });
  it("records every scroll the app makes with the aim it was issued with: the spring's frame, the plain follow, the ride (twice), a glide", () => {
    expect(hook).toMatch(/noteWrite\(here, f\.to\);\s*scrollTo\(scrollRef, 0, f\.to, false\);/);
    expect(hook).toMatch(/noteWrite\(actual\.get\(\), target\);\s*scrollTo\(scrollRef, 0, target, false\);/);
    expect(hook).toMatch(/noteWrite\(from, to, true\);/);
    expect(ride.match(/noteWrite\(y\.get\(\), to\);\s*scrollTo\(scrollRef, 0, to, false\);/g)?.length).toBe(2);
    expect(hook).toMatch(
      /export function noteWrite\(from: number, to: number, glide = false\): void \{\s*"worklet";\s*followerState\.writes\.set\(writeIssued\(/,
    );
  });
  it("has one mover of the end: the chat's own scroll calls toward it all go through the follower (closeCheck's place included)", () => {
    expect(source).toMatch(/mover\("closeCheck place", `\+\$\{Math\.round\(below\)\}`\);[\s\S]*?follower\.toEnd\(list\.getState\(\)\.scroll \+ below\);/);
    // the only raw list scrolls left: the initial placing (before any input, behind awayRef) and a chat's put back at its place before it is shown (placedAtPlace), a
    // reveal's animated scroll up (recorded as a glide), the lost-offset rescue
    const calls = [...source.matchAll(/\b(?:list|innerRef\.current\?)\.(scrollToOffset|scrollToEnd)\(/g)].map((m) => m[0]);
    expect(calls.length).toBe(5);
    expect(source).toMatch(/mover\("placedAtEnd"[\s\S]*?list\.scrollToEnd\(\{ animated: false \}\)/);
  });
  it("judges a new scroll view against nothing, not against the last list's memory (S1): the memory is dropped where the view attaches", () => {
    expect(hook).toMatch(/const forgetList = \(\) => \{\s*"worklet";[\s\S]*?followerState\.scrollMem\.set\(scrollStart\(undefined\)\);/);
    expect(latch).toMatch(
      /scrollRef\.observe\(\(tag\) => \{\s*if \(!tag\) return;[\s\S]*?scheduleOnUI\(forgetList\);\s*handler\.workletEventHandler\.registerForEvents/,
    );
  });
  it("reports a break the way a drag's is: the pin written in this frame, the spring let go, and the JS thread told (it closes the window)", () => {
    expect(latch).toMatch(
      /followerState\.pinned\.set\(next\.pinned \? 1 : 0\);\s*if \(!next\.pinned && followerState\.active\.get\(\) === 1\) \{\s*followerState\.active\.set\(0\);/,
    );
    expect(latch).toMatch(/if \(next\.pinned !== was\.pinned \|\| kind === "begin"\) scheduleOnRN\(onLatch, kind, next\.pinned, Date\.now\(\), gap\);/);
  });
  it("is the one rule on the web too: the same scrollStep, told by the input whether a hand is near (handNear)", () => {
    const web = fs.readFileSync(new URL("./Transcript.web.tsx", import.meta.url), "utf8");
    expect(web).toMatch(/scrollStep\(\{ pinned: !awayRef\.current, touch: 0 \}, lastScroll\.current, listKey, \{/);
    for (const gone of ["HANDS_MS", "handsAt", "awayOnScroll", "SCROLL_KEYS"]) expect(web).not.toContain(gone);
  });
  it("on the web no mover takes back a scroll of the person's: the follow asks the pin when its frame comes, and the screen's movers ask it through the list's handle", () => {
    const web = fs.readFileSync(new URL("./Transcript.web.tsx", import.meta.url), "utf8");
    // a follow decided a moment before the wheel is not run after it (the browser dispatches the scroll event before the frame's callbacks)
    expect(web).toMatch(
      /requestAnimationFrame\(\(\) => \{\s*const l = list\(\);\s*if \(!l \|\| awayRef\.current \|\| hand\.current\) return;[\s\S]*?l\.scrollToEnd\(\{ animated: false \}\);\s*\}\);/,
    );
    // the handle the screen holds answers for THIS list, and its scrollToEnd does nothing when the pin is off (no module-wide registration to be overridden)
    expect(web).toMatch(
      /held: \(\) => !awayRef\.current && !hand\.current,\s*scrollToEnd: \(o\?: \{ animated\?: boolean \}\) => \{\s*if \(awayRef\.current \|\| hand\.current\) return;/,
    );
    expect(web).not.toContain("pinHold");
    expect(web).not.toContain("sendHost");
    // a send reaches the list its composer is in, and still takes it to the end, asking the pin each time
    expect(web).toMatch(/<SendHostContext value=\{sendHere\}>\{composer\}<\/SendHostContext>/);
    expect(web).toMatch(
      /const aim = \(frame: number, now: number\) => \{\s*if \(awayRef\.current \|\| hand\.current\) \{[\s\S]*?easeStep\(now\);[\s\S]*?aimSettled\(/,
    );
    expect(web).not.toContain("SEND_AIM_MS");
    // one input path for a hand on the list, in the input's own event
    // every wheel over the list keeps a hand near, notches under the wheel rule's noise floor included; only a qualifying one breaks the pin at once
    expect(web).toMatch(/handAt\.current = Date\.now\(\);\s*const scroller = scrollerOfWheelUp\(/);
    expect(web).toMatch(/if \(wheelIsHand\(e, scroller, n\)\) setAway\(true\);/);
    // a drag keeps it near after the browser cancels the pointer
    expect(web).toMatch(/const onTouchMove = [\s\S]*?handAt\.current = Date\.now\(\);/);
    expect(web).toMatch(
      /if \(keyIsHand\(e, \{ editable, inListOrPage \}\) && n && n\.scrollTop > 0\) \{\s*handAt\.current = Date\.now\(\);\s*setAway\(true\);\s*\}/,
    );
    // and the scroll events judge a fall by the hand's input: with none near, a fall that comes with the end moving is no scroll up (./hand-on-list.ts handNear)
    expect(web).toMatch(/person: handNear\(hand\.current, handAt\.current, Date\.now\(\)\),/);
    expect(web).toContain("pressIsScrollbar(");
    expect(web).toMatch(/const handBroke = handFell\(hand\.current, lastScroll\.current, \{ y: contentOffset\.y, gap \}\);/);
  });
});

describe("one follower owns every programmatic scroll of the thread (M1')", () => {
  const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
  const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
  const read = (f: string) => fs.readFileSync(new URL(f, import.meta.url), "utf8");
  const source = read("./Transcript.tsx");
  const screen = fs.readFileSync(new URL("../../app/(app)/chat/index.tsx", import.meta.url), "utf8");
  const hook = read("./useEndFollower.ts");
  const reveal = read("./reveal.ts");
  it("hands the screen a list handle whose scrollToEnd is the follower's: refused when the pin is off, the spring when animated, the plain follow when instant", () => {
    expect(source).toMatch(/scrollToEnd: \(o\?: \{ animated\?: boolean \}\) => askToEnd\(o\?\.animated !== false\),/);
    expect(source).toMatch(/held: followerHeld,/);
    expect(source).toMatch(/toLatest: askToLatest,/);
    const asked = source.slice(source.indexOf("toEndAsked.current = (animated: boolean) => {"), source.indexOf("// the commit that adds the row"));
    expect(asked).toMatch(/if \(!followerHeld\(\)\) \{[\s\S]*?return;\s*\}/);
    expect(asked).toContain("follower.bring(");
    expect(asked).toContain("follower.toEnd(");
    // none of it is Legend's own scroll: that one retries back to the end for half a second, and an animated one cannot be stopped once it runs
    expect(asked).not.toContain("scrollToEnd(");
    expect(asked).not.toContain("scrollToOffset(");
  });
  it("is the only way the chat screen and the keep-at-end move the thread to its end: through the handle, with no pin asked once at launch and the move run blind", () => {
    expect(screen).not.toContain("pinHold");
    expect(reveal).not.toContain("pinHold");
    // every screen mover calls the handle's scrollToEnd (guarded there) or its toLatest; none asks the pin once and then scrolls on its own
    expect(screen.match(/listRef\.current\?\.scrollToEnd\(/g)?.length).toBeGreaterThanOrEqual(3);
    expect(screen).toContain("listRef.current?.toLatest?.()");
    expect(reveal).toMatch(/if \(!pinHeld\(list\)\) return;/);
  });
  it("has no module-wide registration for a second transcript to override (S5): the handle and the send belong to their transcript", () => {
    const pin = read("./follow-pin.ts");
    expect(pin).not.toMatch(/export const pinHold/);
    expect(pin).not.toMatch(/export const sendHost/);
    expect(pin).toContain("export const SendHostContext");
    expect(hook).not.toContain("pinHold");
    expect(source).not.toContain("sendHost.");
    expect(source).toMatch(/<SendHostContext value=\{sendHere\}>\{composer\}<\/SendHostContext>/);
  });
  it("every function useEndFollower.ts imports from end-follow runs on the UI thread, so each one is a worklet (noWrites was not, and a drag crashed the app on a device)", () => {
    const model = read("./end-follow.ts");
    const hook = read("./useEndFollower.ts");
    const block = /import \{([^}]*)\} from "\.\/end-follow";/.exec(hook)?.[1] ?? "";
    const names = block
      .split(",")
      .map((n) => n.trim())
      .filter((n) => n && !n.startsWith("type "));
    expect(names.length).toBeGreaterThan(8);
    for (const name of names) {
      const at = model.search(new RegExp(`export (?:function|const) ${name}\\b`));
      expect(at, name).toBeGreaterThanOrEqual(0);
      // this function's own text: up to the next export or doc comment
      expect(model.slice(at).split(/\n(?:export|\/\*\*)/)[0], name).toContain('"worklet"');
    }
  });
  it("ages the writes in flight in the frame callback, once per UI frame and before anything else (the flight is bounded in frames, not events)", () => {
    expect(hook).toMatch(
      /useFrameCallback\(\(info\) => \{\s*"worklet";[\s\S]*?const inFlight = followerState\.writes\.get\(\);\s*if \(inFlight\.list\.length > 0\) followerState\.writes\.set\(writesTick\(inFlight, info\.timestamp\)\);[\s\S]*?const moving = /,
    );
    expect(read("./end-follow.ts")).not.toMatch(/WRITE_EVENTS|CLAMP_PT|heard/);
  });
  it("the call screen's second transcript ages nothing more: the frame's timestamp is what ages the writes (S3)", () => {
    expect(hook).toMatch(/writesTick\(inFlight, info\.timestamp\)/);
    expect(read("./end-follow.ts")).toMatch(/if \(timestamp !== undefined && timestamp <= w\.tickedAt\) return w;/);
  });
  it("(d) a new list forgets all it was told: forgetList clears the declarations and the writes, and the thread seeds the same on a list key change", () => {
    expect(hook).toMatch(/const forgetList = \(\) => \{\s*"worklet";[\s\S]*?followerState\.writes\.set\(noWrites\(\)\);\s*\};/);
    expect(source).toMatch(/followerState\.writes\.set\(noWrites\(\)\);/);
  });
  it("hears the list's own keep-the-place shifts: the list declares them (the keeper hands them on), the follower records them on the UI thread with the UI thread's clock, the latch spends them", () => {
    expect(source).toMatch(/onShift: follower\.shifted,/);
    // recorded synchronously on the device (the queue delivered it after the event that shows it: 100-200 ms late on the rig), queued on the web (one thread, in order)
    expect(hook).toMatch(/shifted: \(delta\) => \(Platform\.OS === "web" \? scheduleOnUI\(noteShift, delta\) : runOnUISync\(noteShift, delta\)\),/);
    expect(hook).toMatch(
      /function noteShift\(delta: number\): void \{\s*"worklet";\s*followerState\.writes\.set\(shiftIssued\(followerState\.writes\.get\(\), delta, Date\.now\(\)\)\);/,
    );
    expect(read("./end-follow.ts")).toMatch(
      /const shift = told !== null \? null : known && s\.mem\.y !== null && personMoved\(s\.mem, e\) \? shiftTaken\(hit\.writes, e\.y - s\.mem\.y, e\.at\) : null;/,
    );
  });
  it("S4: walks the callees too: every function reachable from what the UI-thread hooks import is a worklet, direct or indirect (a plain callee of a worklet is a native crash)", () => {
    // each module's top-level functions, each with its own text (up to the next top-level declaration or doc comment)
    const functionsOf = (file: string) => {
      const src = read(file);
      const out = new Map<string, string>();
      for (const chunk of src.split(/\n(?=export |function |const |type |\/\*\*)/)) {
        const m = /^(?:export )?(?:function (\w+)\b|const (\w+)\s*(?::[^=]+)?=\s*(?:\([^)]*\)|\w+)\s*(?::\s*[^=]+?)?=>)/.exec(chunk);
        const name = m?.[1] ?? m?.[2];
        if (name) out.set(name, chunk);
      }
      return out;
    };
    const imported = (hookFile: string, from: string) => {
      const block = new RegExp(`import \\{([^}]*)\\} from "\\./${from}";`).exec(read(hookFile))?.[1] ?? "";
      return block
        .split(",")
        .map((n) => n.trim())
        .filter((n) => n && !n.startsWith("type "));
    };
    const walk = (file: string, roots: string[]) => {
      const fns = functionsOf(file);
      const seen = new Set<string>();
      const todo = [...roots];
      while (todo.length) {
        const name = todo.pop() as string;
        if (seen.has(name)) continue;
        const text = fns.get(name);
        // a constant (not a function) is nothing to call
        if (text === undefined) continue;
        seen.add(name);
        expect(text, `${file} ${name}`).toContain('"worklet"');
        for (const other of fns.keys()) if (other !== name && new RegExp(`\\b${other}\\(`).test(text)) todo.push(other);
      }
      return seen;
    };
    const followed = walk("./end-follow.ts", imported("./useEndFollower.ts", "end-follow"));
    // the callees the old guard did not list
    for (const name of ["atAim", "clampAim", "stepSpring", "capStep", "arrived", "movedElsewhere", "gapAtEvent", "personMoved", "writesTick"])
      expect(followed, name).toContain(name);
    const room = walk("./keyboard-room.ts", imported("./useKeyboardRide.ts", "keyboard-room"));
    expect([...room].sort()).toEqual(["followTarget", "keyboardRoom"]);
  });
  it("calls only worklets from the UI thread: every end-follow function the hooks use in a worklet is one (a plain function there is a native crash at mount)", () => {
    const model = read("./end-follow.ts");
    for (const name of [
      "scrollStart",
      "scrollStep",
      "scrollLatch",
      "noWrites",
      "writeIssued",
      "writeLanded",
      "writesAfterBreak",
      "writesOfIntent",
      "gapAtEvent",
      "lostOffset",
      "latchStep",
      "followFrame",
      "endTarget",
      "slackFor",
      "taken",
    ]) {
      const at = model.search(new RegExp(`export (?:function|const) ${name}\\b`));
      expect(at, name).toBeGreaterThanOrEqual(0);
      expect(model.slice(at).split(/\n(?:export|\/\*\*)/)[0], name).toContain('"worklet"');
    }
  });
  it("makes the keyboard's ride one of them: it reads the pin in the frame it writes and lets go when it is off (the mover of pinwin-0.8: its last write after the keyboard a send hides, 100 to 350 ms after a notch)", () => {
    const ride = read("./useKeyboardRide.ts");
    expect(ride).toMatch(/function taken\(\): boolean \{\s*"worklet";\s*return followerState\.pinned\.get\(\) === 0;\s*\}/);
    for (const handler of ["onMove: (e) => {", "onEnd: (e) => {"]) {
      const body = ride.slice(ride.indexOf(handler));
      const upToWrite = body.slice(0, body.indexOf("scrollTo(scrollRef"));
      expect(upToWrite).toContain("if (taken()) {");
      expect(upToWrite).toMatch(/start\.set\(\{ \.\.\.s, on: false \}\);/);
    }
    // every scrollTo the ride and the follower make is behind a pin read in the same worklet
    expect(ride.match(/scrollTo\(scrollRef/g)?.length).toBe(2);
    expect(ride.match(/if \(taken\(\)\) \{/g)?.length).toBe(2);
  });
  it("lets go of the spring in the frame the pin breaks, and nothing the app asked for earlier is left in flight to land after it: every mover reads the pin on the UI thread", () => {
    // the plain follow and the spring's aim read the pin in the frame they run (scheduleOnUI), not when the JS thread decided
    expect(hook).toMatch(
      /const follow = \(target: number\) => \{\s*"worklet";\s*if \(followerState\.pinned\.get\(\) === 0 \|\| followerState\.touch\.get\(\) !== 0 \|\| followerState\.active\.get\(\) === 1\) return;/,
    );
    expect(hook).toMatch(/if \(followerState\.active\.get\(\) === 1 && followerState\.pinned\.get\(\) === 0\) \{\s*followerState\.active\.set\(0\);/);
  });
});

describe("the list at rest", () => {
  const quiet = { pinned: true, touching: false, busy: false, revealedAway: false, gap: 4, tries: 0 };

  it("brings a followed list that rests short of its end to the end, however few points short: a window that closed 3.8 pt short is forgiven by atClose, not by this", () => {
    // the Android capture: the last reply shrank 4 dp as its dots became words, atClose called 3.8 `close`, and the list stood 4 dp (10 px) short for good
    expect(atClose({ below: 3.8, taken: false, extended: false })).toBe("close");
    expect(restStep(quiet)).toBe("end");
    expect(restStep({ ...quiet, gap: 59 / 2.6 })).toBe("end");
    expect(restStep({ ...quiet, gap: 0.6 })).toBe("end");
  });

  it("does nothing for a list at its end, one the reader took, one under a finger, or one the app moved away on purpose", () => {
    expect(restStep({ ...quiet, gap: 0 })).toBe("none");
    expect(restStep({ ...quiet, gap: 0.4 })).toBe("none");
    expect(restStep({ ...quiet, pinned: false })).toBe("none");
    expect(restStep({ ...quiet, touching: true })).toBe("none");
    expect(restStep({ ...quiet, revealedAway: true })).toBe("none");
  });

  // one list's scroll events in order: (offset, content length, view length) with the gap to the end worked out the way the screen does
  const ev = (y: number, content = 5000, view = 800, at = 0): ScrollEvent => ({ y, gap: Math.max(0, content - view - y), at });
  type Run = { pin: PinState; memory: ScrollMemory };
  const FOLLOWING: PinState = { pinned: true, touch: 0 };
  const feed = (from: Run, key: string, events: ScrollEvent[]): Run => events.reduce((r, e) => scrollStep(r.pin, r.memory, key, e), from);
  const atEnd = (key: string, content = 5000): Run =>
    feed({ pin: FOLLOWING, memory: scrollStart(key) }, key, [ev(content - 800 - 300, content), ev(content - 800, content)]);

  it("a scroll up the reader made without a drag (the status bar's tap, a screen reader's scroll, a wheel) breaks the pin, so nothing takes the list back", () => {
    const key = "long";
    const r = feed(atEnd(key), key, [ev(4100), ev(3900), ev(3600)]);
    expect(r.pin.pinned).toBe(false);
    // the rest reads the pin and nothing else
    expect(restStep({ ...quiet, gap: 600, pinned: r.pin.pinned })).toBe("none");
    // a list that has never been scrolled up is the rest's to restore
    expect(restStep({ ...quiet, gap: 40, pinned: atEnd(key).pin.pinned })).toBe("end");
  });

  it("one state: a reader who scrolled up with a single wheel event is moved by no new message, no reply growing and no rest; reaching the end follows again", () => {
    const key = "wheel";
    const up = feed(atEnd(key), key, [ev(4100)]);
    const gap = 100;
    const move = (pinned: boolean, newRow: boolean, atEndRow = true) =>
      followMove({ away: !pinned, dragging: false, live: true, gap, newRow, atEnd: atEndRow });
    expect(move(up.pin.pinned, true)).toBe("none");
    expect(move(up.pin.pinned, false)).toBe("none");
    expect(restStep({ ...quiet, pinned: up.pin.pinned, gap })).toBe("none");
    const back = feed(up, key, [ev(4200)]);
    expect(move(back.pin.pinned, true)).toBe("glide");
    expect(move(back.pin.pinned, false)).toBe("instant");
  });

  it("breaks the pin for a scroll up that arrives as ONE event, the first of its list or the first after the content changed (a wheel notch)", () => {
    const key = "one";
    // the first event of a list, seeded from where the list stands
    const seeded: Run = { pin: FOLLOWING, memory: scrollStart(key, 4200, 0) };
    expect(feed(seeded, key, [ev(4100)]).pin.pinned).toBe(false);
    // the content grew with no scroll event (rows measured below), then one notch up: the event carries a new content length
    const grown = feed(atEnd(key), key, [ev(4100, 5600)]);
    expect(grown.pin.pinned).toBe(false);
    // the content shrank with no scroll event in between (the end moved up by 40), then one notch of 100 up from where the reader stood
    const shrunk = feed({ pin: FOLLOWING, memory: scrollStart(key, 3000, 1200) }, key, [ev(2900, 4960)]);
    expect(shrunk.pin.pinned).toBe(false);
    // an event with nothing before it to compare with (an unseeded list) decides nothing; the next one does
    const unseeded = feed({ pin: FOLLOWING, memory: scrollStart(key) }, key, [ev(4100)]);
    expect(unseeded.pin.pinned).toBe(true);
    expect(feed(unseeded, key, [ev(3900)]).pin.pinned).toBe(false);
  });

  it("is broken by an offset that falls with the end moving away, not by one the content or the room moved: the 3.8 pt case the rest exists for is still pulled in", () => {
    expect(REST_AWAY).toBeGreaterThan(CLEAR_SLOP);
    const key = "t";
    // the keyboard rises: the view shrinks from below, the offset stays; a window that closed 3.8 pt short is short of its end, nothing more
    const kb = feed(atEnd(key), key, [ev(4200, 5000, 800), ev(4200, 5000, 500)]);
    expect(kb.pin.pinned).toBe(true);
    // a fall of less than REST_AWAY (a settle, a rounding) is not a scroll up
    const small = feed(atEnd(key), key, [ev(4200 - (REST_AWAY - 1))]);
    expect(small.pin.pinned).toBe(true);
    expect(restStep({ ...quiet, gap: 3.8, pinned: small.pin.pinned })).toBe("end");
    // rows above re-measured and the list keeping its place: the offset falls with the content, the end is no further away
    const kept = feed({ pin: FOLLOWING, memory: scrollStart(key, 3000, 1300) }, key, [ev(2900, 4900)]);
    expect(kept.pin.pinned).toBe(true);
  });

  it("is restored when the PERSON brings the list to its end: the offset rose into the end", () => {
    const key = "t";
    const up = feed(atEnd(key), key, [ev(3000)]);
    expect(up.pin.pinned).toBe(false);
    expect(feed(up, key, [ev(4000), ev(4100)]).pin.pinned).toBe(false);
    expect(feed(up, key, [ev(4200)]).pin.pinned).toBe(true);
    // a wheel notch at a time down, the last landing within the end
    expect(feed(up, key, [ev(3300), ev(3600), ev(3900), ev(4200)]).pin.pinned).toBe(true);
  });

  it("is NOT restored by the app's own layout bringing the list to its end (M1'): a clamp, a row below shrinking, a view growing leave a reader's pin off", () => {
    const key = "t";
    const up = feed(atEnd(key), key, [ev(3944)]);
    expect(up.pin.pinned).toBe(false);
    // the content below shrank by 256 and the offset was clamped down to the new end (gap 256 -> 0, the offset FELL)
    expect(feed(up, key, [ev(3944 - 0, 5000 - 256)]).pin.pinned).toBe(false);
    expect(feed(up, key, [ev(3900, 5000 - 300)]).pin.pinned).toBe(false);
    // a row below shrinks with no scroll: the same offset, the end reaches it
    expect(feed(up, key, [ev(3944, 5000 - 256)]).pin.pinned).toBe(false);
    // the view grows (the keyboard falls): the offset stays, the gap closes
    expect(feed(up, key, [ev(3944, 5000, 800 + 256)]).pin.pinned).toBe(false);
    // rows above grow while the person is at the gap: the offset rises with the content and the gap stays
    expect(feed(up, key, [ev(3944 + 300, 5300)]).pin.pinned).toBe(false);
    // and the list that sat at its end after the clamp stays unpinned through any number of events at rest there
    const sat = feed(up, key, [ev(3944, 5000 - 256), ev(3944, 5000 - 256), ev(3944, 5000 - 256)]);
    expect(sat.pin.pinned).toBe(false);
    // the person's scroll DOWN into that end is the way back
    expect(feed(sat, key, [ev(3950, 5000 - 256)]).pin.pinned).toBe(false);
    const rest = feed(up, key, [ev(3944, 5000 - 256)]);
    expect(feed(rest, key, [ev(3900, 5000 - 256), ev(3944, 5000 - 256)]).pin.pinned).toBe(true);
  });

  it("breaks for a person's slow scroll that the spring overwrites every frame (S2): the spring's own events raise the offset between the steps, and the steps still add up", () => {
    const key = "spring";
    // each frame: the person's 3 pt step up, then the spring's write to the new end (+7)
    let run: Run = atEnd(key);
    let y = 4200;
    let brokeAt = -1;
    for (let i = 0; i < 20; i++) {
      run = scrollStep(run.pin, run.memory, key, ev((y -= 3), 5000 + 7 * i, 800, i * 16));
      if (brokeAt < 0 && !run.pin.pinned) brokeAt = i;
      y += 7;
      run = scrollStep(run.pin, run.memory, key, ev(y, 5000 + 7 * (i + 1), 800, i * 16 + 8));
      if (brokeAt < 0 && !run.pin.pinned) brokeAt = i;
    }
    expect(run.pin.pinned).toBe(false);
    expect(brokeAt).toBe(Math.floor(REST_AWAY / 3));
  });

  it("does not add up steps that come further apart than FALL_WINDOW_MS (settling jitter over a minute is no scroll)", () => {
    const key = "window";
    let run: Run = atEnd(key);
    let y = 4200;
    for (let i = 0; i < 12; i++) {
      run = scrollStep(run.pin, run.memory, key, ev((y -= 3), 5000, 800, (i + 1) * (FALL_WINDOW_MS + 100)));
      y += 3;
      run = scrollStep(run.pin, run.memory, key, ev(y, 5000, 800, (i + 1) * (FALL_WINDOW_MS + 100) + 50));
    }
    expect(run.pin.pinned).toBe(true);
  });

  it("a slow scroll up breaks the pin: 3 pt an event adds up to the same 180 pt as one jump, measured from where the offset last held", () => {
    const key = "slow";
    const events = Array.from({ length: 60 }, (_, i) => ev(4200 - 3 * (i + 1)));
    const r = feed(atEnd(key), key, events);
    expect(r.pin.pinned).toBe(false);
    // it breaks as soon as the fall passes REST_AWAY, not only at the end of the 180
    let run: Run = atEnd(key);
    let brokeAt = -1;
    events.forEach((e, i) => {
      run = scrollStep(run.pin, run.memory, key, e);
      if (brokeAt < 0 && !run.pin.pinned) brokeAt = i;
    });
    expect(brokeAt).toBe(Math.floor(REST_AWAY / 3));
    // a fraction of a point an event (a high-resolution wheel) does the same
    const fine = feed(
      atEnd(key),
      key,
      Array.from({ length: 80 }, (_, i) => ev(4200 - 0.25 * (i + 1))),
    );
    expect(fine.pin.pinned).toBe(false);
    // and still not for a settle of a few points, however many events it takes to arrive
    const settle = feed(atEnd(key), key, [ev(4199), ev(4198), ev(4197), ev(4196)]);
    expect(settle.pin.pinned).toBe(true);
  });

  it("measures a slow scroll from the last event the end did not move away from: a clamp or a row shrinking is no part of the fall", () => {
    const key = "anchor";
    // the content shrank by 100 under a reader's place (the offset fell with the end: the gap fell too), then a slow scroll up of 3 pt an event
    const shrunk = feed({ pin: FOLLOWING, memory: scrollStart(key, 1000, 200) }, key, [ev(900, 1800)]);
    expect(shrunk.pin.pinned).toBe(true);
    let run: Run = shrunk;
    let at = 0;
    for (let i = 1; i <= 10 && run.pin.pinned; i++) {
      run = scrollStep(run.pin, run.memory, key, ev(900 - 3 * i, 1800));
      at = i;
    }
    expect(run.pin.pinned).toBe(false);
    // 3 events of 3 pt are 9 pt: broken on the third, not 100 pt later
    expect(at).toBe(3);
  });

  it("a clamp is no step: the offset falls as the view grows (the keyboard hiding) and the gap moves by the rounding of a stale content length, not by what the offset fell (pinwin-0.8 rep 4)", () => {
    const key = "clamp";
    const clamp = (gap: number): ScrollEvent => ({ y: 7915, gap, at: 0 });
    const r = feed({ pin: FOLLOWING, memory: scrollStart(key, 7970, 0) }, key, []);
    expect(scrollStep(r.pin, r.memory, key, clamp(0.3)).pin.pinned).toBe(true);
    // the same fall with the end moving away by what it fell is a reader's
    expect(scrollStep(r.pin, r.memory, key, clamp(55)).pin.pinned).toBe(false);
  });

  // The app's writes and the person's intent (./end-follow.ts AppWrites): the events of a device are replayed through the whole rule (scrollLatch) against a list that
  // lands the app's writes late (a Fabric view command takes a frame or three; a wheel notch takes effect at once), and the test reads where the list ENDS UP.
  describe("the intent counter and the writes in flight", () => {
    const KEY = "intent";
    const CONTENT = 5000;
    const VIEW = 800;
    const END = CONTENT - VIEW;
    const e = (y: number): ScrollEvent => ({ y, gap: Math.max(0, END - y), at: 0 });
    /** A list under the latch: the app's writes land when `land()` is called (in order), a person's scroll lands at once. */
    class Device {
      latch: Latch;
      offset: number;
      restores: number[] = [];
      private readonly queue: number[] = [];
      constructor(offset = END) {
        this.offset = offset;
        this.latch = { ...latchStart(), mem: scrollStart(KEY, offset, Math.max(0, END - offset)) };
      }
      /** The follower's write (the spring's frame, the plain follow, the ride): recorded under the intent that stands, landing later. */
      write(to: number) {
        this.latch = { ...this.latch, writes: writeIssued(this.latch.writes, this.latch.intent, this.offset, to) };
        this.queue.push(to);
      }
      private hear(y: number) {
        const r = scrollLatch(this.latch, KEY, e(y));
        this.latch = r.latch;
        if (r.restore !== null) {
          this.restores.push(r.restore);
          this.queue.push(r.restore);
        }
      }
      /** The person moves the list by `dy` (negative: up): the offset changes at once and the event is heard. */
      person(dy: number) {
        this.offset = Math.max(0, Math.min(END, this.offset + dy));
        this.hear(this.offset);
      }
      /** UI frames pass (the frame callback ages the writes in flight). */
      frames(n: number) {
        for (let i = 0; i < n; i++) this.latch = { ...this.latch, writes: writesTick(this.latch.writes) };
      }
      /** The next command in the queue lands (the clamp of the list included). */
      land() {
        const to = this.queue.shift();
        if (to === undefined) return;
        this.offset = Math.max(0, Math.min(END, to));
        this.hear(this.offset);
      }
      landAll() {
        while (this.queue.length) this.land();
      }
      get pinned() {
        return this.latch.pin.pinned;
      }
    }

    it("fix-11 pinwin rep 2: the spring's write lands after the notch: the pin stays off AND the list stays where the person put it", () => {
      const d = new Device(END - 58);
      d.write(END);
      d.person(-256);
      expect(d.pinned).toBe(false);
      expect(d.latch.intent).toBe(1);
      d.land();
      // the stale write landed (the list is at its end for a moment) and the latch wrote the person's offset back over it
      expect(d.restores).toEqual([END - 58 - 256]);
      expect(d.pinned).toBe(false);
      d.landAll();
      expect(d.offset).toBe(END - 58 - 256);
      expect(d.pinned).toBe(false);
      expect(d.latch.writes.list).toEqual([]);
    });

    it("without a write in flight, the same rise into the end is the person's and brings the pin back", () => {
      const d = new Device(END - 58);
      d.person(-256);
      expect(d.pinned).toBe(false);
      d.person(400);
      expect(d.pinned).toBe(true);
      expect(d.restores).toEqual([]);
    });

    it("a rise that is not at the aim of a write in flight is the person's, even with the write on its way", () => {
      const d = new Device(END - 400);
      d.person(-256);
      d.write(END - 20);
      d.person(256 + 100);
      expect(d.latch.pin.pinned).toBe(false);
      d.person(300);
      // the person came down to the end: pinned, and the write that was in flight lands on a list that is the person's now
      expect(d.pinned).toBe(true);
    });

    it("the person scrolls again before the restore lands: the latest offset of the person's stays (the restore is an echo too)", () => {
      const d = new Device(END - 58);
      d.write(END);
      d.person(-256);
      d.land();
      expect(d.restores.length).toBe(1);
      // the person's second notch arrives before the restore has landed
      d.person(-100);
      expect(d.latch.intent).toBe(2);
      d.landAll();
      // the stale write had landed (the person saw the end for a frame): the second notch is from there, and the restore of the first is stale by then
      expect(d.offset).toBe(END - 100);
      expect(d.restores.at(-1)).toBe(END - 100);
      expect(d.pinned).toBe(false);
    });

    it("an event at the aim of a write of the standing intent is the app's own landing: no step, no rise (the keyboard's ride lowering the offset)", () => {
      const d = new Device(END);
      // the keyboard hides: the ride writes 4200 -> 4000 in frames
      for (const to of [4150, 4100, 4050, 4000]) d.write(to);
      d.landAll();
      expect(d.offset).toBe(4000);
      expect(d.pinned).toBe(true);
      // and a notch of the person's while it rode lands at an offset the ride never wrote
      d.person(-64);
      d.person(-64);
      expect(d.pinned).toBe(false);
    });

    it("an aim past the list's own end is its end: the clamped landing is the write's", () => {
      const d = new Device(END - 300);
      d.write(END + 20);
      d.person(-300);
      d.land();
      expect(d.restores).toEqual([END - 600]);
    });

    it("a landing is told by the write's own range: an event off the end is the write's only when it lies between where the write started and where it was aimed", () => {
      // a width change shortened the content under a write of the rest (END-100 -> END): the list was clamped to the new end, which is where a write aimed at the end lands
      const w = writeIssued(noWrites(), 0, END - 100, END);
      expect(writeLanded(w, 1, END - 400, 0).echo).toBe(true);
      // but an event that is not at that end is not its landing: the clamp stops at the end, and the write is aimed at it
      expect(writeLanded(w, 1, END - 400, 30).echo).toBe(false);
      expect(writeLanded(w, 1, END - 400, 30).own).toBe(false);
      // the write aimed a few points past the end (the end it read moved under a row that landed) is told by its clamped landing
      const w2 = writeIssued(noWrites(), 0, END - 200, END + 20);
      expect(writeLanded(w2, 1, END, 0).echo).toBe(true);
      // and a shrink of more than 48 pt (a chips row, the dots, a card collapsing) between the write and its landing is still its landing: it lies on the write's way
      expect(writeLanded(w2, 1, END - 60, 0).echo).toBe(true);
      expect(writeLanded(w2, 0, END - 60, 0).own).toBe(true);
    });

    it("a write is given up after WRITE_FRAMES UI frames, with no event of the list needed to age it (a list that is still has nothing to count)", () => {
      let w = writeIssued(noWrites(), 0, END - 200, END);
      for (let i = 0; i < WRITE_FRAMES; i++) w = writesTick(w);
      expect(w.list.length).toBe(1);
      w = writesTick(w);
      expect(w.list).toEqual([]);
      // a landing in time is still a landing
      let late = writeIssued(noWrites(), 0, END - 200, END);
      for (let i = 0; i < WRITE_FRAMES; i++) late = writesTick(late);
      expect(writeLanded(late, 0, END, 0)).toMatchObject({ own: true, lag: WRITE_FRAMES });
    });

    // ---- the follow-up to the pin (#2024): what it left open --------------------------------------------------------------------------------------------------

    it("S1 (P1 of the final review): a write whose landing a shrink clamped below the write's own start is still its landing, so the person's offset is written back and the pin stays off", () => {
      // pinned, a follow of 20 pt in flight (4180 -> 4200); the person's notch lands first (3924: the pin breaks); the dots row leaves (the end 4200 -> 4160); the stale write lands
      // clamped at the new end, 4160, which is below where it started (4180)
      let s: Latch = { ...latchStart(), mem: scrollStart("k", 4180, 20) };
      s = { ...s, writes: writeIssued(s.writes, s.intent, 4180, 4200) };
      s = scrollLatch(s, "k", { y: 3924, gap: 276, at: 10 }).latch;
      expect(s.pin.pinned).toBe(false);
      s = { ...s, writes: writesTick(s.writes) };
      const r = scrollLatch(s, "k", { y: 4160, gap: 0, at: 30 });
      expect(r.restore).toBe(3924);
      expect(r.latch.pin.pinned).toBe(false);
      // the control from the review: the end staying above the write's start was always the write's landing
      let c: Latch = { ...latchStart(), mem: scrollStart("k", 4180, 20) };
      c = { ...c, writes: writeIssued(c.writes, c.intent, 4180, 4200) };
      c = scrollLatch(c, "k", { y: 3924, gap: 276, at: 10 }).latch;
      c = { ...c, writes: writesTick(c.writes) };
      const rc = scrollLatch(c, "k", { y: 4190, gap: 0, at: 30 });
      expect(rc.restore).toBe(3924);
      expect(rc.latch.pin.pinned).toBe(false);
    });

    it("S1: the person's own scroll into the end, after the write is over, still brings the pin back (the clamped landing is bounded by the write's life)", () => {
      let s: Latch = { ...latchStart(), mem: scrollStart("k", 4180, 20) };
      s = { ...s, writes: writeIssued(s.writes, s.intent, 4180, 4200) };
      s = scrollLatch(s, "k", { y: 3924, gap: 276, at: 10 }).latch;
      for (let i = 0; i <= WRITE_FRAMES; i++) s = { ...s, writes: writesTick(s.writes) };
      expect(s.writes.list).toEqual([]);
      const r = scrollLatch(s, "k", { y: 4160, gap: 0, at: 400 });
      expect(r.restore).toBeNull();
      expect(r.latch.pin.pinned).toBe(true);
    });

    it("S2: the lifetimes stay what they were measured to be: a write a few frames (a view command lands in one to three), a glide under a second, a shift a few seconds", () => {
      // the tests above are written relative to the constants; these pin the constants (1000 frames would keep a record for 16 s and read the person's scroll as the app's)
      expect(WRITE_FRAMES).toBeGreaterThanOrEqual(3);
      expect(WRITE_FRAMES).toBeLessThanOrEqual(12);
      // an animated scroll takes about a quarter of a second on the platform; at 60 Hz that is 15 frames, and the bound leaves room for dropped ones but stays under a second
      expect(GLIDE_FRAMES).toBeGreaterThanOrEqual(15);
      expect(GLIDE_FRAMES / 60).toBeLessThanOrEqual(1);
      // the scroll view shows a declared move at its next native mount (20 to 130 ms after the declaration on the emulator): a few frames at least, and bounded in TIME, so a
      // move that is never shown cannot take a reader's scroll long after, and an idle chat (whose frame loop sleeps) keeps none
      expect(DECLARE_MS).toBeGreaterThanOrEqual(150);
      expect(DECLARE_MS).toBeLessThanOrEqual(300);
    });

    it("S3: one tick per frame, whatever the number of followers: a second callback in the same UI frame (the call screen's transcript over the chat) ages nothing", () => {
      let w = writeIssued(noWrites(), 0, END - 200, END);
      w = shiftIssued(w, -18, 0);
      // two transcripts, one frame: both callbacks carry the frame's timestamp
      w = writesTick(writesTick(w, 1000), 1000);
      expect(w.frame).toBe(1);
      w = writesTick(writesTick(w, 1016.7), 1016.7);
      expect(w.frame).toBe(2);
      // a write issued now lives its WRITE_FRAMES whatever the number of followers
      let two = writeIssued(noWrites(), 0, END - 200, END);
      for (let i = 1; i <= WRITE_FRAMES; i++) two = writesTick(writesTick(two, i * 16.7), i * 16.7);
      expect(two.list.length).toBe(1);
      two = writesTick(writesTick(two, (WRITE_FRAMES + 1) * 16.7), (WRITE_FRAMES + 1) * 16.7);
      expect(two.list).toEqual([]);
      // and a glide its GLIDE_FRAMES
      let glide = writeIssued(noWrites(), 0, END, END - 1500, true);
      for (let i = 1; i <= GLIDE_FRAMES; i++) glide = writesTick(writesTick(glide, i * 16.7), i * 16.7);
      expect(glide.list.length).toBe(1);
      glide = writesTick(writesTick(glide, (GLIDE_FRAMES + 1) * 16.7), (GLIDE_FRAMES + 1) * 16.7);
      expect(glide.list).toEqual([]);
    });

    it("the restore of an echo records its write with the end the event read: a restore the clamp turns into no move records nothing (the end argument)", () => {
      // the person is at 5000 and the stale write lands at the end, 4160: the person's offset is past that end, so writing it back moves the list nowhere
      let s: Latch = { ...latchStart(), pin: { pinned: false, touch: 0 }, intent: 1, mem: scrollStart("k", 5000, 0) };
      s = { ...s, writes: writeIssued(s.writes, 0, 4000, 4160) };
      const r = scrollLatch(s, "k", { y: 4160, gap: 0, at: 50 });
      // the restore is asked for (the caller writes it), and its record is not made: no landing would ever consume it
      expect(r.restore).toBe(5000);
      expect(r.latch.writes.list).toEqual([]);
      // a restore the list can make (the person's offset is inside the list) is recorded, with its aim
      let t: Latch = { ...latchStart(), pin: { pinned: false, touch: 0 }, intent: 1, mem: scrollStart("k", 3000, 1160) };
      t = { ...t, writes: writeIssued(t.writes, 0, 4000, 4160) };
      const rt = scrollLatch(t, "k", { y: 4160, gap: 0, at: 50 });
      expect(rt.restore).toBe(3000);
      expect(rt.latch.writes.list.map((w) => w.to)).toEqual([3000]);
    });

    describe("the list's own keep-the-place shifts (the open finding of the final review)", () => {
      // bd2 backdown-stream/1 at ...444.408: the pin at the end of a streaming reply, y=96533 gap 0 (content 97051, view 518). The user row at the top of the screen measured 18 pt shorter,
      // so the list kept the place (the offset fell 18 with the content), and the reply below grew by 150 in the same event: y=96515 gap=150. A reader's 18 pt scroll up while the reply
      // grows is that very event, so the shift is reported by the list and the event is judged from where the list put the offset.
      const pinnedAtEnd = (): Latch => ({ ...latchStart(), mem: scrollStart("k", 96533, 0) });
      const keepPlaceEvent: ScrollEvent = { y: 96515, gap: 150, at: 100 };

      it("without the list's report, that event is a step of 18 pt up with the end moving away: the pin breaks (the finding)", () => {
        const r = scrollLatch(pinnedAtEnd(), "k", keepPlaceEvent);
        expect(r.latch.pin.pinned).toBe(false);
      });

      it("with the report (the shift comes before the event), the same event breaks nothing, raises no intent, and the memory follows the list", () => {
        const s = { ...pinnedAtEnd(), writes: shiftIssued(noWrites(), -18, 0) };
        const r = scrollLatch(s, "k", keepPlaceEvent);
        expect(r.latch.pin.pinned).toBe(true);
        expect(r.latch.intent).toBe(0);
        expect(r.latch.mem).toMatchObject({ y: 96515, gap: 150, fall: 0 });
        // spent by the event that showed it
        expect(r.latch.writes.shifts).toEqual([]);
      });

      it("the next scroll up of the person's still breaks the pin: the shift took only its own 18 pt", () => {
        const s = { ...pinnedAtEnd(), writes: shiftIssued(noWrites(), -18, 0) };
        let r = scrollLatch(s, "k", keepPlaceEvent);
        r = scrollLatch(r.latch, "k", { y: 96515 - 256, gap: 150 + 256, at: 200 });
        expect(r.latch.pin.pinned).toBe(false);
        // and in the same event as a shift: the part that is the person's is judged alone
        const same = scrollLatch(s, "k", { y: 96533 - 18 - 256, gap: 150 + 256, at: 100 });
        expect(same.latch.pin.pinned).toBe(false);
        expect(same.latch.mem.fall).toBe(256);
      });

      it("a shift of the other direction takes nothing of a scroll up", () => {
        const down = { ...pinnedAtEnd(), writes: shiftIssued(noWrites(), 18, 0) };
        expect(scrollLatch(down, "k", keepPlaceEvent).latch.pin.pinned).toBe(false);
      });

      it("(d) a declaration explains an event for DECLARE_MS and not a millisecond longer, and the clock is the UI thread's, not a count of frames", () => {
        const s = { ...pinnedAtEnd(), writes: shiftIssued(noWrites(), -18, 1000) };
        // still within its time on the last millisecond
        expect(scrollLatch(s, "k", { ...keepPlaceEvent, at: 1000 + DECLARE_MS }).latch.pin.pinned).toBe(true);
        // past it, the same event is a reader's step up and the pin breaks
        const late = scrollLatch(s, "k", { ...keepPlaceEvent, at: 1000 + DECLARE_MS + 1 });
        expect(late.latch.pin.pinned).toBe(false);
        // and whatever the frame loop did (or did not do) in between changes nothing: it is not what ages a declaration
        let ticked = s;
        for (let i = 0; i < 1000; i++) ticked = { ...ticked, writes: writesTick(ticked.writes) };
        expect(ticked.writes.shifts).toEqual(s.writes.shifts);
        expect(shiftTaken(s.writes, -18, 1000 + DECLARE_MS).used).toBe(-18);
        expect(shiftTaken(s.writes, -18, 1000 + DECLARE_MS + 1).used).toBe(0);
        // declaring prunes the ones that have expired
        expect(shiftIssued(s.writes, -5, 1000 + DECLARE_MS + 1).shifts).toEqual([{ delta: -5, at: 1000 + DECLARE_MS + 1 }]);
      });

      it("(d) a shift declared on an idle chat explains nothing of the notch that comes after: the reader's scroll up still breaks the pin", () => {
        // a row measured (the list declares its keeping of the place, 64 pt), the chat goes quiet, and seconds later one wheel notch of 64 pt: not the list's
        const s = { ...pinnedAtEnd(), writes: shiftIssued(noWrites(), -64, 0) };
        const notch = scrollLatch(s, "k", { y: 96533 - 64, gap: 64, at: 5000 });
        expect(notch.latch.pin.pinned).toBe(false);
        expect(notch.latch.mem.fall).toBe(64);
      });

      it("a shift spent over two events (the scroll view shows it in parts) is the list's in both", () => {
        const s = { ...pinnedAtEnd(), writes: shiftIssued(noWrites(), -18, 0) };
        let r = scrollLatch(s, "k", { y: 96533 - 10, gap: 0 + 40, at: 100 });
        expect(r.latch.pin.pinned).toBe(true);
        expect(r.latch.writes.shifts).toEqual([{ delta: -8, at: 0 }]);
        r = scrollLatch(r.latch, "k", { y: 96533 - 18, gap: 150, at: 116 });
        expect(r.latch.pin.pinned).toBe(true);
        expect(r.latch.writes.shifts).toEqual([]);
      });

      it("while the pin is off, a shift is not the person's move either: no intent, so a write of the app's in flight is not made an echo by it", () => {
        const off: Latch = { ...latchStart(), pin: { pinned: false, touch: 0 }, intent: 1, mem: scrollStart("k", 90000, 700) };
        const withShift = { ...off, writes: shiftIssued(noWrites(), -18, 0) };
        expect(scrollLatch(withShift, "k", { y: 89982, gap: 850, at: 10 }).latch.intent).toBe(1);
        expect(scrollLatch(off, "k", { y: 89982, gap: 850, at: 10 }).latch.intent).toBe(2);
      });

      it("a shift does not bring the pin back: rows above that grew, with the end moving to the view, are not the person's rise", () => {
        const off: Latch = { ...latchStart(), pin: { pinned: false, touch: 0 }, intent: 1, mem: scrollStart("k", 90000, 40) };
        const withShift = { ...off, writes: shiftIssued(noWrites(), 30, 0) };
        // the offset rose 30 (the list kept the place) while the rows below shrank 40: the gap fell to nothing, and the content changed (the end moved)
        expect(scrollLatch(withShift, "k", { y: 90030, gap: 0, at: 10 }).latch.pin.pinned).toBe(false);
      });

      describe("a declaration is spent only by an event that looks like a reader's scroll, and only for DECLARE_MS (F2 of the review of #2100: stale credit)", () => {
        // review-2100 probe P2: the list reports a -100 shift (a tall row above measured again), the follower's write to the new end lands at its aim in the event that shows
        // it (an own landing returns before the shift is spent), so the credit stays. Two seconds later the person presses arrow-up: 60 pt up, nothing else changed.
        const landed = (): Latch => {
          let s: Latch = { ...latchStart(), mem: scrollStart("k", 10000, 0) };
          s = { ...s, writes: shiftIssued(s.writes, -100, 0) };
          s = { ...s, writes: writeIssued(s.writes, s.intent, 10000, 10050) };
          return scrollLatch(s, "k", { y: 10050, gap: 0, at: 16 }).latch;
        };

        it("the shift an own landing left unspent takes nothing of the person's later scroll up: the pin breaks (P2)", () => {
          const l = landed();
          expect(l.writes.shifts).toEqual([{ delta: -100, at: 0 }]);
          const r = scrollLatch(l, "k", { y: 9990, gap: 60, at: 2000 });
          expect(r.latch.pin.pinned).toBe(false);
          expect(r.latch.mem.fall).toBe(60);
        });

        it("the same person's scroll with the list's content changing (a reply streaming), inside the time, is judged from the shift, no more than its own size", () => {
          const l = landed();
          // the end moved (the reply grew 30 while the person went 60 up), 16 ms after the declaration: the shift covers its -100 when it is the list's move, and it is
          const r = scrollLatch(l, "k", { y: 9990, gap: 90, at: 100 });
          expect(r.latch.writes.shifts).toEqual([{ delta: -40, at: 0 }]);
        });

        it("a clamp (the offset fell with the content, the gap stayed) is no scroll up and spends nothing; the keeping of the place that follows it is explained in full", () => {
          // the twin session on the emulator: a row shrank by 72, the view clamped the offset to the shorter content (-76, the gap stays 0), and the keeping of the place then
          // moved it by the declared -72 on top (gap 72). Two events, the clamp first. The clamp took the declaration and the second was a reader's step.
          let s: Latch = { ...latchStart(), mem: scrollStart("k", 4142, 0) };
          s = { ...s, writes: shiftIssued(s.writes, -71.6, 3455) };
          s = scrollLatch(s, "k", { y: 4066, gap: 0, at: 3474 }).latch;
          expect(s.pin.pinned).toBe(true);
          expect(s.writes.shifts).toEqual([{ delta: -71.6, at: 3455 }]);
          const after = scrollLatch(s, "k", { y: 3995, gap: 71, at: 3581 });
          expect(after.latch.pin.pinned).toBe(true);
          expect(after.latch.intent).toBe(0);
        });

        it("shiftTaken spends a declaration by the amount of the event and the time, whatever the end did", () => {
          const w = shiftIssued(noWrites(), -18, 0);
          expect(shiftTaken(w, -18, 10).used).toBe(-18);
          expect(shiftTaken(w, -10, 10).used).toBe(-10);
          expect(shiftTaken(w, -30, 10).used).toBe(-18);
          expect(shiftTaken(w, 18, 10).used).toBe(0);
        });
      });

      it("a finger on the list overwrites whatever the list had said", () => {
        const touched: Latch = { ...pinnedAtEnd(), pin: { pinned: true, touch: 1 }, writes: shiftIssued(noWrites(), -18, 0) };
        expect(scrollLatch(touched, "k", keepPlaceEvent).latch.writes.shifts).toEqual([]);
      });

      it("shiftIssued ignores a shift that moves nothing; shiftTaken spends the oldest of the direction first and takes no more than the event moved", () => {
        expect(shiftIssued(noWrites(), 0.2, 0).shifts).toEqual([]);
        let w = shiftIssued(noWrites(), -10, 0);
        w = shiftIssued(w, 6, 0);
        w = shiftIssued(w, -10, 0);
        const t = shiftTaken(w, -15, 0);
        expect(t.used).toBe(-15);
        expect(t.writes.shifts).toEqual([
          { delta: 6, at: 0 },
          { delta: -5, at: 0 },
        ]);
        expect(shiftTaken(w, -50, 0).used).toBe(-20);
        expect(shiftTaken(w, 3, 0).used).toBe(3);
        expect(shiftTaken(w, 0.2, 0).used).toBe(0);
        expect(shiftsLeft(w)).toBe(-14);
        expect(shiftsLeft(noWrites())).toBe(0);
      });
    });

    it("a write that cannot move the list (it stands at the clamp the write is aimed past) is not recorded when the end is known", () => {
      expect(writeIssued(noWrites(), 0, END, END + 20, false, END).list).toEqual([]);
      expect(writeIssued(noWrites(), 0, END - 0.3, END + 48, false, END).list).toEqual([]);
      expect(writeIssued(noWrites(), 0, 0, -30, false, END).list).toEqual([]);
      // one that can move toward its aim is
      expect(writeIssued(noWrites(), 0, END - 5, END + 20, false, END).list.length).toBe(1);
      // and with the end unknown, only a write that moves nothing at all is left out
      expect(writeIssued(noWrites(), 0, END, END + 20).list.length).toBe(1);
    });

    it("T1: a write that cannot land is gone before the person's wheel comes back down to the end, so it is the person's return and the pin comes back", () => {
      const d = new Device(END);
      // the follow aimed 20 pt past an end the list is at: it moves nothing and no event comes
      d.latch = { ...d.latch, writes: writeIssued(d.latch.writes, d.latch.intent, END, END + 20) };
      // a moment later (a notch is many frames after the write) the person notches up, and back down
      d.frames(WRITE_FRAMES + 1);
      d.person(-256);
      expect(d.pinned).toBe(false);
      d.frames(6);
      d.person(256);
      expect({ restore: d.restores, pinned: d.pinned }).toEqual({ restore: [], pinned: true });
    });

    it("T2: the same with ten notches up before one back down, whatever the list's events did meanwhile", () => {
      const d = new Device(END);
      d.latch = { ...d.latch, writes: writeIssued(d.latch.writes, d.latch.intent, END, END + 30) };
      d.frames(WRITE_FRAMES + 1);
      for (let i = 0; i < 10; i++) {
        d.person(-64);
        d.frames(2);
      }
      d.person(640);
      expect({ restore: d.restores, pinned: d.pinned }).toEqual({ restore: [], pinned: true });
    });

    it("a write that is still in flight when the person breaks the pin is an echo, and a still list's write that never lands is not", () => {
      const d = new Device(END - 58);
      d.write(END);
      d.frames(2);
      d.person(-256);
      d.frames(1);
      d.land();
      expect(d.restores).toEqual([END - 58 - 256]);
    });

    it("S1: the list's own moves while the pin is off (content landing above, the keeper's hold, a clamp) raise nothing, so a reveal's glide is not fought (T3)", () => {
      const d = new Device(3000);
      d.latch = { ...d.latch, pin: { pinned: false, touch: 0 }, mem: scrollStart(KEY, 3000, END - 3000), writes: writeIssued(noWrites(), 0, 3000, 2000, true) };
      let end = END;
      const hear = (y: number) => {
        const r = scrollLatch(d.latch, KEY, { y, gap: Math.max(0, end - y), at: 0 });
        d.latch = r.latch;
        return r.restore;
      };
      const restores = [hear(2950)];
      // Legend's keep-the-place shift: content landed above, the offset rises by what it grew by, and the end stays as far below as it was
      end += 80;
      restores.push(hear(3030));
      restores.push(...[2900, 2700, 2400, 2080].map(hear));
      expect(restores.filter((r) => r !== null)).toEqual([]);
      expect(d.latch.intent).toBe(0);
    });

    it("S1: the keeper's hold write and the list's clamp never raise the intent; the person's own scroll while the pin is off does", () => {
      const mem = scrollStart(KEY, 3000, 1200);
      const off: Latch = { ...latchStart(), pin: { pinned: false, touch: 0 }, mem };
      // a hold write after rows above were re-measured: offset +120, the end as far below as before
      expect(scrollLatch(off, KEY, { y: 3120, gap: 1200, at: 0 }).latch.intent).toBe(0);
      // the list's clamp to a shorter end: the offset falls, so does the gap
      expect(scrollLatch(off, KEY, { y: 2900, gap: 1100, at: 0 }).latch.intent).toBe(0);
      // a wheel notch up, and down
      expect(scrollLatch(off, KEY, { y: 2850, gap: 1350, at: 0 }).latch.intent).toBe(1);
      expect(scrollLatch(off, KEY, { y: 3150, gap: 1050, at: 0 }).latch.intent).toBe(1);
      expect(personMoved(mem, { y: 3000.2, gap: 1200 })).toBe(false);
    });

    it("S3: a glide is over after GLIDE_FRAMES frames, so a person's scroll inside the span it did not finish is not the app's", () => {
      const d = new Device(END);
      d.latch = { ...d.latch, writes: writeIssued(d.latch.writes, 0, END, END - 1500, true) };
      d.frames(GLIDE_FRAMES);
      expect(d.latch.writes.list.length).toBe(1);
      d.frames(1);
      expect(d.latch.writes.list).toEqual([]);
      // the glide stopped short (a row measured above): the person's notches inside what was its span break the pin
      d.person(-100);
      d.person(-100);
      expect(d.pinned).toBe(false);
    });

    it("a write that moves nothing is not recorded (it has no landing to consume it)", () => {
      expect(writeIssued(noWrites(), 0, END, END).list).toEqual([]);
      expect(writeIssued(noWrites(), 0, END - 0.4, END).list).toEqual([]);
      expect(writeIssued(noWrites(), 0, END - 5, END).list.length).toBe(1);
    });

    it("the same aim replaces the write before it, and no more than WRITES_KEPT are kept", () => {
      let w = writeIssued(noWrites(), 0, 0, 100);
      w = writeIssued(w, 0, 0, 100);
      expect(w.list.length).toBe(1);
      for (let i = 1; i <= 12; i++) w = writeIssued(w, 0, 0, 100 + i * 10);
      expect(w.list.length).toBeLessThanOrEqual(6);
      expect(w.list.at(-1)?.to).toBe(220);
    });

    it("writes land in order: the landing of one consumes the ones before it (a write that moved nothing has no landing)", () => {
      let w = writeIssued(noWrites(), 0, 0, 100);
      w = writeIssued(w, 0, 100, 200);
      w = writeIssued(w, 0, 200, 300);
      const hit = writeLanded(w, 0, 200, 4000);
      expect(hit.own).toBe(true);
      expect(hit.writes.list.map((r) => r.to)).toEqual([300]);
      // an event at no aim consumes nothing
      expect(writeLanded(w, 0, 250, 4000).writes.list.map((r) => r.to)).toEqual([100, 200, 300]);
    });

    it("a glide (a reveal's animated scroll) owns every offset on its way, and is over at its aim or at the next break", () => {
      const w = writeIssued(noWrites(), 0, 4000, 3000, true);
      for (const y of [3990, 3600, 3001]) expect(writeLanded(w, 0, y, 800).own).toBe(true);
      expect(writeLanded(w, 0, 3000, 800).writes.list).toEqual([]);
      expect(writeLanded(w, 0, 3500, 800).writes.list.length).toBe(1);
      expect(writeLanded(w, 0, 2000, 800).own).toBe(false);
      expect(writesAfterBreak(w).list).toEqual([]);
      // an interrupted glide's offsets are the person's after the break: not an echo, a step like any
      const d = new Device(END);
      d.latch = { ...d.latch, writes: writeIssued(d.latch.writes, 0, END, END - 1500, true) };
      d.person(-100);
      expect(d.pinned).toBe(true);
    });

    it("a pin that is on again (a send, the circle) drops the writes of an older intent: they can no more land as the app's", () => {
      const w = writeIssued(noWrites(), 0, 0, 100);
      const w2 = writeIssued(w, 1, 100, 200);
      expect(writesOfIntent(w2, 1).list.map((r) => r.to)).toEqual([200]);
      expect(writesOfIntent(w2, 0)).toBe(w2);
    });

    it("a finger on the list overwrites whatever was in flight: the latch waits for no write and judges the finger's scroll", () => {
      const d = new Device(END - 58);
      d.write(END);
      d.latch = { ...d.latch, pin: { pinned: true, touch: 1 } };
      d.person(-300);
      expect(d.latch.writes.list).toEqual([]);
      expect(d.restores).toEqual([]);
    });

    it("is the person's scroll that wins whatever the app has under way (a send's window, the spring, a glide): the notch breaks the pin in the frame it lands", () => {
      const d = new Device(END - 60);
      d.write(END - 30);
      d.write(END);
      d.person(-256);
      expect(d.pinned).toBe(false);
      d.landAll();
      expect(d.offset).toBe(END - 60 - 256);
      expect(d.pinned).toBe(false);
    });

    it("never reads an acceptable landing from another list: the memory of a list that is gone matches nothing", () => {
      const d = new Device(END - 58);
      d.write(END);
      const r = scrollLatch(d.latch, "another list", e(END));
      expect(r.restore).toBeNull();
    });
  });

  it("the web's rule is this one: a wheel's inertia keeps the pin off, and coming back down within the end's reach brings it back", () => {
    const key = "web";
    const web = (from: Run, events: ScrollEvent[]) => events.reduce((r, e) => scrollStep(r.pin, r.memory, key, { ...e, back: 80 }), from);
    const up = web(atEnd(key), [ev(4100), ev(4050), ev(4030), ev(4020), ev(4018), ev(4017)]);
    expect(up.pin.pinned).toBe(false);
    // down, still far from the end: away
    expect(web(up, [ev(4100)]).pin.pinned).toBe(false);
    // down into the reach (60 pt short of the end): following again
    expect(web(up, [ev(4140)]).pin.pinned).toBe(true);
    // the browser's correction: a row above measured smaller, the offset falls with the content: nothing
    const kept = web({ pin: FOLLOWING, memory: scrollStart(key, 4000, 200) }, [ev(3900, 4900)]);
    expect(kept.pin.pinned).toBe(true);
    // the same wheel on the web and on the phone decide the same
    const phone = feed(atEnd(key), key, [ev(4100), ev(4050), ev(4030), ev(4020), ev(4018), ev(4017)]);
    expect(phone.pin.pinned).toBe(up.pin.pinned);
  });

  it("leaves the pin to the drag latch while a finger is on the list or its fling glides", () => {
    const key = "t";
    for (const touch of [1, 2] as const) {
      const r = feed({ pin: { pinned: true, touch }, memory: atEnd(key).memory }, key, [ev(3000)]);
      expect(r.pin).toEqual({ pinned: true, touch });
      const back = feed({ pin: { pinned: false, touch }, memory: scrollStart(key, 3000, 1200) }, key, [ev(4200)]);
      expect(back.pin).toEqual({ pinned: false, touch });
    }
  });

  it("belongs to its list: a thread switch starts from nothing, in both directions", () => {
    // a long chat the reader scrolled up in, then a shorter one that opens a little short of its end (the clipped last row the rest exists for)
    const long = feed(atEnd("long", 9000), "long", [ev(8000, 9000), ev(6000, 9000)]);
    expect(long.pin.pinned).toBe(false);
    // the opening pins the new list (the screen does it for a list that mounts at its end); its first events say nothing against it
    const short = feed({ pin: FOLLOWING, memory: long.memory }, "short", [ev(500, 1500, 800), ev(496, 1500, 800)]);
    expect(short.pin.pinned).toBe(true);
    expect(restStep({ ...quiet, gap: 204, pinned: short.pin.pinned })).toBe("end");
    // the reverse: from a short chat to a long one, where the reader then taps the status bar: the long list's own scroll up counts, and only that
    const fresh = feed(atEnd("short", 1500), "long", [ev(8000, 9000)]);
    expect(fresh.pin.pinned).toBe(true);
    const tapped = feed(fresh, "long", [ev(5000, 9000), ev(2000, 9000), ev(0, 9000)]);
    expect(tapped.pin.pinned).toBe(false);
  });

  it("stays broken when a page of earlier messages lands above the view after a scroll up with no drag, so the rest does not pull the reader back", () => {
    const key = "long";
    // status bar tap to the top: no drag
    const top = feed(atEnd(key, 4000), key, [ev(2400, 4000), ev(1200, 4000), ev(0, 4000)]);
    expect(top.pin.pinned).toBe(false);
    // the first rows came into view, so an earlier page (3000 pt) is read and keeps the place: the content grows by it and the offset rises by it
    const landed = feed(top, key, [ev(3000, 7000)]);
    expect(landed.pin.pinned).toBe(false);
    expect(restStep({ ...quiet, gap: 3200, pinned: landed.pin.pinned })).toBe("none");
    // a page landing above a list that was never scrolled up does not break it either: the offset only rises
    const calm = feed(atEnd(key, 4000), key, [ev(3200 + 3000, 7000)]);
    expect(calm.pin.pinned).toBe(true);
  });

  it("waits for another writer (the spring, a send's window, the keyboard's ride) and looks again, never racing it", () => {
    expect(restStep({ ...quiet, busy: true })).toBe("wait");
    expect(restStep({ ...quiet, busy: true, gap: 0 })).toBe("none");
  });

  it("gives up on a mover that refuses it, rather than pushing for ever", () => {
    expect(restStep({ ...quiet, tries: REST_TRIES - 1 })).toBe("end");
    expect(restStep({ ...quiet, tries: REST_TRIES })).toBe("none");
    expect(REST_QUIET_MS).toBeGreaterThan(0);
  });
});

describe("the pin after the list's own moves are declared at their source (history-3: the second mover of the Android twin session)", () => {
  const CONTENT = 5000;
  const VIEW = 744;
  const KEY = "twin";
  const quiet = { pinned: true, touching: false, busy: false, revealedAway: false, gap: 0, tries: 0 };
  /** A followed list at its end, as the latch holds it. */
  const atEnd = (end = CONTENT - VIEW): Latch => ({ ...latchStart(), mem: scrollStart(KEY, end, 0) });
  const rng = (start: number) => {
    let seed = start;
    return () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
  };

  it("(a) the twin double-shift trace replayed as events stays pinned: the clamp, then the declared keeping of the place, then the rest brings nothing down", () => {
    // 2488's trace (the emulator, rig twin-after2 / h3-pin-diag2-twin): a row measured 72 pt shorter while the list stood at its end
    let s: Latch = { ...latchStart(), mem: scrollStart(KEY, 4141.7, 0) };
    // the list declares its keeping of the place (the scroll view will move the offset by it at the next mount)
    s = { ...s, writes: shiftIssued(s.writes, -71.6, 3455) };
    // the scroll view clamped the offset to the shorter content first: -75.7, the gap stays 0
    s = scrollLatch(s, KEY, { y: 4066, gap: 0, at: 3474 }).latch;
    expect(s.pin.pinned).toBe(true);
    // then the keeping of the place moved it by the declared -72: the gap is 72
    s = scrollLatch(s, KEY, { y: 3995, gap: 71, at: 3581 }).latch;
    expect(s.pin.pinned).toBe(true);
    expect(s.intent).toBe(0);
    // the declaration was spent by the event that showed it (what is left is a rounding: the event reported 71)
    expect(Math.abs(shiftsLeft(s.writes))).toBeLessThan(1);
  });

  it("(a) the twin's jump trace: the list's own scroll to the end it believes in lands short of the end the content has by then; declared, it is the list's, not a reader's", () => {
    // rig h3-pin-diag3-twin: the spring brought the list to 4274 (the end, content 5018); the list's initial scroll to its end (4242.9, from rows it had not measured yet) was
    // issued meanwhile and landed after, 31 pt short: offset 4243, gap 31, no finger
    const e = { y: 4243, gap: 31, at: 6059 };
    const bare = scrollLatch({ ...latchStart(), mem: scrollStart(KEY, 4274, 0) }, KEY, e);
    expect(bare.latch.pin.pinned).toBe(false);
    const s: Latch = { ...latchStart(), mem: scrollStart(KEY, 4274, 0) };
    const said = { ...s, writes: writeIssued(s.writes, s.intent, 4267.8, 4242.9) };
    const r = scrollLatch(said, KEY, e);
    expect(r.latch.pin.pinned).toBe(true);
    expect(r.latch.intent).toBe(0);
    // and a reader's notch from there still leaves the end
    const notch = scrollLatch(r.latch, KEY, { y: 4243 - 64, gap: 31 + 64, at: 6200 });
    expect(notch.latch.pin.pinned).toBe(false);
  });

  it("(a) the list says what it scrolls to itself: the patch declares it where the view is asked, the thread listens (Android) and the follower records it before the event", () => {
    const node = globalThis as unknown as { process: { getBuiltinModule(name: string): unknown } };
    const fs = node.process.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
    const patch = fs.readFileSync(new URL("../../../../../patches/@legendapp__list@3.6.0.patch", import.meta.url), "utf8");
    const transcript = fs.readFileSync(new URL("./Transcript.tsx", import.meta.url), "utf8");
    const hook = fs.readFileSync(new URL("./useEndFollower.ts", import.meta.url), "utf8");
    // both calls of the scroll view in the native build, in both builds of the package
    expect(patch.match(/\+\s+declareScrollTo\(ctx, offset, false\);/g)?.length).toBe(2);
    expect(patch.match(/\+\s+if \(!horizontal\) declareScrollTo\(ctx, offset, isAnimated\);/g)?.length).toBe(2);
    expect(patch.match(/\+\s+listenScrolls,/g)?.length).toBe(2);
    expect(transcript).toMatch(/Platform\.OS !== "android" \|\| !hasList/);
    expect(transcript).toMatch(/list\?\.listenScrolls\?\.\(\(from, to, animated\) => \{\s*if \(!animated\) follower\.scrolled\(from, to\);/);
    expect(hook).toMatch(/scrolled: \(from, to\) => runOnUISync\(noteScrolled, from, to\),/);
  });

  it("(b) an idle chat: a row the size of a notch arrives and is measured, then one 64 pt wheel notch up breaks the pin and the rest returns none", () => {
    const h = 64;
    let s = atEnd();
    // the row arrives: the follower writes to the new end and the write lands at its aim; the list declared a keeping of the place of the row's size (a stale one)
    s = { ...s, writes: shiftIssued(s.writes, -h, 1000) };
    s = { ...s, writes: writeIssued(s.writes, s.intent, CONTENT - VIEW, CONTENT - VIEW + h) };
    s = scrollLatch(s, KEY, { y: CONTENT - VIEW + h, gap: 0, at: 1010 }).latch;
    expect(s.pin.pinned).toBe(true);
    // the chat is idle (seconds; the frame loop slept, and nothing ages by it), then the notch
    const notch = scrollLatch(s, KEY, { y: CONTENT - VIEW + h - 64, gap: 64, at: 6000 });
    expect(notch.latch.pin.pinned).toBe(false);
    expect(restStep({ ...quiet, pinned: notch.latch.pin.pinned, gap: 64 })).toBe("none");
  });

  it("(b) the same for any step from 20 to 400 pt, and a row of the same size arriving before it", () => {
    const random = rng(7);
    for (let i = 0; i < 400; i++) {
      const step = 20 + Math.floor(random() * 381);
      let s = atEnd();
      s = { ...s, writes: shiftIssued(s.writes, -step, 1000) };
      s = { ...s, writes: writeIssued(s.writes, s.intent, CONTENT - VIEW, CONTENT - VIEW + step) };
      s = scrollLatch(s, KEY, { y: CONTENT - VIEW + step, gap: 0, at: 1010 }).latch;
      const r = scrollLatch(s, KEY, { y: CONTENT - VIEW, gap: step, at: 1010 + DECLARE_MS + 1 + Math.floor(random() * 3000) });
      expect(r.latch.pin.pinned, `step ${step}`).toBe(false);
      expect(restStep({ ...quiet, pinned: r.latch.pin.pinned, gap: step }), `step ${step}`).toBe("none");
    }
  });

  it("(c) a wheel notch, PageUp, an arrow key, the D-pad and an accessibility scroll leave the end when the list has declared nothing: no finger, no begin-drag", () => {
    // what Android's views do: a mouse wheel is 64 dp, an arrow key or the D-pad about 40 dp (the view's own step), PageUp and an accessibility page scroll most of a view
    for (const [kind, fall] of [
      ["wheel", 64],
      ["pageup", Math.round(VIEW * 0.9)],
      ["arrow", 40],
      ["dpad", 40],
      ["a11y page", VIEW - 48],
    ] as const) {
      const r = scrollLatch(atEnd(), KEY, { y: CONTENT - VIEW - fall, gap: fall, at: 100 });
      expect(r.latch.pin.pinned, kind).toBe(false);
      expect(restStep({ ...quiet, pinned: r.latch.pin.pinned, gap: fall }), kind).toBe("none");
    }
    // small steps add up (a key held, or a slow wheel): 20 pt each, 150 ms apart
    let s = atEnd();
    for (let i = 1; i <= 3; i++) s = scrollLatch(s, KEY, { y: CONTENT - VIEW - 20 * i, gap: 20 * i, at: 150 * i }).latch;
    expect(s.pin.pinned).toBe(false);
  });

  it("(c) the declared part of a scroll is the list's, and what a person adds to it is theirs: a notch that lands with a declared shift still leaves the end", () => {
    const s = { ...atEnd(), writes: shiftIssued(noWrites(), -18, 100) };
    const r = scrollLatch(s, KEY, { y: CONTENT - VIEW - 18 - 64, gap: 82, at: 120 });
    expect(r.latch.pin.pinned).toBe(false);
    expect(r.latch.mem.fall).toBe(64);
  });
});

describe("the reader's fall on a list that declares its own moves (history-4, SPEC-pin-r4: Android judges a fall by the declarations, not by the gap)", () => {
  const CONTENT = 5000;
  const VIEW = 744;
  const KEY = "twin";
  const END = CONTENT - VIEW;
  const quiet = { pinned: true, touching: false, busy: false, revealedAway: false, gap: 0, tries: 0 };
  const atEnd = (end = END, gap = 0): Latch => ({ ...latchStart(), mem: scrollStart(KEY, end, gap) });
  const ev = (y: number, gap: number, at: number, declared = true) => ({ y, gap, at, declared });

  it("a wheel notch in the very event in which a row below the view leaves still leaves the end (rig h3-pin-input runs 0 and 2, rn.log 636 and 643)", () => {
    // the list stood at 3977 with the gap 76 of the event before (the content was 4798); the typing dots left (content 4722, no scroll event of their own), and the notch came:
    // offset 3913, gap 64. The gap went down, which the gap rule reads as no scroll up.
    const before = atEnd(3977, 76);
    const r = scrollLatch(before, KEY, ev(3913, 64, 12342));
    expect(r.latch.pin.pinned).toBe(false);
    expect(restStep({ ...quiet, pinned: r.latch.pin.pinned, gap: 64 })).toBe("none");
    expect(r.latch.mem.fall).toBe(64);
  });

  it("the same ambiguous event on a list that does not declare (iOS, the web) keeps the verdict it has on main: no scroll up", () => {
    const r = scrollLatch(atEnd(3977, 76), KEY, ev(3913, 64, 12342, false));
    expect(r.latch.pin.pinned).toBe(true);
    expect(restStep({ ...quiet, pinned: r.latch.pin.pinned, gap: 64 })).toBe("end");
  });

  it("scrollStep is the inference it was when the event carries no fall", () => {
    const pin = { pinned: true, touch: 0 as const };
    const r = scrollStep(pin, scrollStart(KEY, 3977, 76), KEY, { y: 3913, gap: 64, at: 1 });
    expect(r.pin.pinned).toBe(true);
    const told = scrollStep(pin, scrollStart(KEY, 3977, 76), KEY, { y: 3913, gap: 64, at: 1, fall: 64 });
    expect(told.pin.pinned).toBe(false);
    const clamp = scrollStep(pin, scrollStart(KEY, 3977, 0), KEY, { y: 3913, gap: 0, at: 1, fall: 0 });
    expect(clamp.pin.pinned).toBe(true);
  });

  it("a fall of any size from any source leaves the end, with the end moving under it by any amount", () => {
    let seed = 11;
    const random = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    for (let i = 0; i < 400; i++) {
      const fall = 20 + Math.floor(random() * 380);
      // the baseline gap is stale by anything from nothing to a whole screen (a row below changed size and fired no event); the event's gap is the truth
      const stale = Math.floor(random() * 300);
      const r = scrollLatch(atEnd(END, stale), KEY, ev(END - fall, fall, 100 + i));
      expect(r.latch.pin.pinned, `fall ${fall} stale ${stale}`).toBe(false);
    }
  });

  it("PageUp, an arrow key, the D-pad and an accessibility page scroll leave the end the same way", () => {
    for (const fall of [Math.round(VIEW * 0.9), 40, 40, VIEW - 48]) {
      const r = scrollLatch(atEnd(END, 76), KEY, ev(END - fall, fall - 12, 100));
      expect(r.latch.pin.pinned, `${fall}`).toBe(false);
    }
  });

  it("the scroll view's clamp to a shorter content is no fall of the reader's, and spends no declaration", () => {
    // a row above shrank by 72 while the list stood at its end: the view clamped the offset (-76), the gap stays 0
    let s = atEnd(4141.7, 0);
    s = { ...s, writes: shiftIssued(s.writes, -71.6, 3455) };
    const clamp = scrollLatch(s, KEY, ev(4066, 0, 3474));
    expect(clamp.latch.pin.pinned).toBe(true);
    expect(shiftsLeft(clamp.latch.writes)).toBe(shiftsLeft(s.writes));
    // then the declared keeping of the place moved it by the declared -72: the gap is 71
    const kept = scrollLatch(clamp.latch, KEY, ev(3995, 71, 3581));
    expect(kept.latch.pin.pinned).toBe(true);
    expect(kept.latch.intent).toBe(0);
    expect(Math.abs(shiftsLeft(kept.latch.writes))).toBeLessThan(1);
  });

  it("a clamp and a declared shift in ONE event are the list's: nothing of it is the reader's", () => {
    const s = { ...atEnd(4141.7, 0), writes: shiftIssued(noWrites(), -71.6, 100) };
    const r = scrollLatch(s, KEY, ev(4141.7 - 75.7 - 71.6, 71.6, 120));
    expect(r.latch.pin.pinned).toBe(true);
    expect(r.latch.mem.fall).toBe(0);
  });

  it("the list's own scroll to the end it believes in, declared, is the list's (the twin's jump trace)", () => {
    const s: Latch = { ...atEnd(4274, 0) };
    const said = { ...s, writes: writeIssued(s.writes, s.intent, 4267.8, 4242.9) };
    const r = scrollLatch(said, KEY, ev(4243, 31, 6059));
    expect(r.latch.pin.pinned).toBe(true);
    expect(r.latch.intent).toBe(0);
    // and a reader's notch from there still leaves the end
    expect(scrollLatch(r.latch, KEY, ev(4243 - 64, 31 + 64, 6200)).latch.pin.pinned).toBe(false);
  });

  it("run 4 (rig h4-pin-fix1-wheel run 5): the list's own scrollTo issued while the list stood at the end lands after the reader's notch over it: an echo, written back, never a move into the end", () => {
    // the list asked the scroll view for the end it stood at (3887, a command that moves nothing from where it stood), and the reader's notch (3779) reached the view first
    let s = atEnd(3887, 0);
    s = { ...s, writes: writeIssued(s.writes, s.intent, 3887, 3887, false, null, true) };
    s = scrollLatch(s, KEY, ev(3779, 107, 100)).latch;
    expect(s.pin.pinned).toBe(false);
    // the command lands: the offset is back at the end, over the reader
    const landed = scrollLatch(s, KEY, ev(3887, 0, 160));
    expect(landed.latch.pin.pinned).toBe(false);
    expect(landed.restore).toBe(3779);
    // without the declaration of a command that moved nothing the same event is the reader's move into the end, and re-pins
    const bare = scrollLatch({ ...s, writes: noWrites() }, KEY, ev(3887, 0, 160));
    expect(bare.latch.pin.pinned).toBe(true);
    // and a write that moves nothing and is not in flight is still no record (nothing would ever consume it)
    expect(writeIssued(noWrites(), 0, 3887, 3887).list).toEqual([]);
  });

  it("what the list declared is explained and what a person adds to it is theirs", () => {
    const s = { ...atEnd(), writes: shiftIssued(noWrites(), -18, 100) };
    const r = scrollLatch(s, KEY, ev(END - 18 - 64, 82, 120));
    expect(r.latch.pin.pinned).toBe(false);
    expect(r.latch.mem.fall).toBe(64);
  });

  it("a declaration older than DECLARE_MS explains nothing", () => {
    const s = { ...atEnd(), writes: shiftIssued(noWrites(), -64, 100) };
    const r = scrollLatch(s, KEY, ev(END - 64, 64, 100 + DECLARE_MS + 1));
    expect(r.latch.pin.pinned).toBe(false);
  });

  it("an unpinned list stays where the reader put it: its fall is the intent that makes an older write an echo", () => {
    let s = scrollLatch(atEnd(END, 76), KEY, ev(END - 64, 64, 100)).latch;
    expect(s.pin.pinned).toBe(false);
    expect(s.intent).toBe(1);
    // the reader goes on up; the intent goes up with each step, so a write of the app's still in flight can never land over it
    s = scrollLatch(s, KEY, ev(END - 128, 128, 200)).latch;
    expect(s.pin.pinned).toBe(false);
    expect(s.intent).toBe(2);
  });

  it("run 4 (rig h4-pin-diag-wheel3): the list's own initial scroll to the end does not run on a list the reader holds, at any of its sources, in both builds of the package", () => {
    const node = globalThis as unknown as { process: { getBuiltinModule(name: string): unknown } };
    const fs = node.process.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
    const patch = fs.readFileSync(new URL("../../../../../patches/@legendapp__list@3.6.0.patch", import.meta.url), "utf8");
    const transcript = fs.readFileSync(new URL("./Transcript.tsx", import.meta.url), "utf8");
    // the check itself, taken from the patch and run: only after the placement is over, only when the app says the reader holds the list
    const helper = patch.match(/\+function readerHoldsTheList\(ctx\) \{\n((?:\+.*\n)+?)\+\}/);
    expect(helper).not.toBeNull();
    const body = (helper?.[1] ?? "").replace(/^\+/gm, "");
    // the patch's own function body, run to prove its truth table
    const holds = new Function("ctx", body) as (ctx: { state: Record<string, unknown> }) => boolean;
    expect(holds({ state: { didFinishInitialScroll: true, readerHoldsCheck: () => true } })).toBe(true);
    expect(holds({ state: { didFinishInitialScroll: true, readerHoldsCheck: () => false } })).toBe(false);
    expect(holds({ state: { didFinishInitialScroll: false, readerHoldsCheck: () => true } })).toBe(false);
    expect(holds({ state: { didFinishInitialScroll: true } })).toBe(false);
    // every source of the list's own end-following asks it, in both builds (react-native.js and react-native.mjs)
    for (const [fn, veto] of [
      ["handleBootstrapInitialScrollDataChange", /if \(readerHoldsTheList\(ctx\)\) \{\n\+\s+clearBootstrapInitialScrollSession\(state\);/],
      ["evaluateBootstrapInitialScroll", /if \(readerHoldsTheList\(ctx\)\) \{\n\+\s+clearBootstrapInitialScrollSession\(state\);/],
      ["handleBootstrapInitialScrollLayoutChange", /if \(readerHoldsTheList\(ctx\)\) \{\n\+\s+return;/],
      ["getPreservedEndAnchorOffsetDiff", /!state\.didFinishInitialScroll \|\| readerHoldsTheList\(ctx\) \|\|/],
      ["handleBootstrapInitialScrollFooterLayout", /shouldProcessFooterLayout = !readerHoldsTheList\(ctx\) && /],
      // the watchdog that brings an initial scroll back to its target every 100 ms: it fought the reader's offset that the app wrote back (h4-pin-fix2-wheel runs 9 and 13)
      ["checkFinishedScrollFallback", /isStillScrollingTo\.isInitialScroll && readerHoldsTheList\(ctx\)\) \{\n\+\s+finishScrollTo\(ctx\);/],
    ] as const) {
      expect(patch.match(veto)?.length ?? 0, fn).toBeGreaterThan(0);
    }
    expect(patch.match(/readerHoldsTheList\(ctx\)/g)?.length).toBe(2 * 7);
    expect(patch.match(/\+\s+yieldWhen,/g)?.length).toBe(2);
    // and the thread hands it the UI thread's pin
    expect(transcript).toMatch(/list\?\.yieldWhen\?\.\(\(\) => !followerHeld\(\)\)/);
    expect(transcript).toMatch(/if \(Platform\.OS !== "android" \|\| !hasList\) return;/);
  });

  it("the wiring: only the phone's Android latch declares, and only scrollLatch hands scrollStep a fall", () => {
    const node = globalThis as unknown as { process: { getBuiltinModule(name: string): unknown } };
    const fs = node.process.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
    const hook = fs.readFileSync(new URL("./useEndFollower.ts", import.meta.url), "utf8");
    const web = fs.readFileSync(new URL("./Transcript.web.tsx", import.meta.url), "utf8");
    const rule = fs.readFileSync(new URL("./end-follow.ts", import.meta.url), "utf8");
    expect(hook).toMatch(/declared: Platform\.OS === "android"/);
    expect(web).not.toMatch(/declared/);
    expect(rule).toMatch(/declaredFall\(s\.mem, e, hit\.writes\)/);
    expect(rule).toMatch(/e\.declared === true && known/);
  });
});

describe("a cut across rows the list is not drawing asks for them first", () => {
  const far = { cut: true, distance: 53_000, target: 63_374, windowedTo: undefined };

  it("asks the list for the destination's rows when the cut crosses more than a drawn range", () => {
    expect(moveRoute(far)).toBe("window");
    expect(moveRoute({ ...far, distance: -(CUT_PREP_PT + 1) })).toBe("window");
  });

  it("is the follower's cut when it is short, or is not a cut", () => {
    expect(moveRoute({ ...far, distance: CUT_PREP_PT })).toBe("follower");
    expect(moveRoute({ ...far, distance: 0 })).toBe("follower");
    expect(moveRoute({ ...far, cut: false })).toBe("follower");
  });

  it("makes the cut once the rows were asked for, in a later frame: the same end is not asked twice", () => {
    expect(moveRoute({ ...far, windowedTo: 63_374 })).toBe("follower");
    // the end moved a little as the rows were measured: still the rows that were asked for
    expect(moveRoute({ ...far, target: 63_374 + CUT_PREP_PT - 1, windowedTo: 63_374 })).toBe("follower");
    // the end moved far again (a page of history arrived): its rows are asked for
    expect(moveRoute({ ...far, windowedTo: 40_000 })).toBe("window");
  });
});

describe("the aim waits for the sizes of the rows a window brought", () => {
  const sizedUpTo = (n: number) => (index: number) => index < n;
  it("holds while a new row is still at its estimate, then lets go", () => {
    expect(newRowsUnsized({ firstNew: 10, count: 12, sized: sizedUpTo(10), elapsedMs: 0 })).toBe(true);
    expect(newRowsUnsized({ firstNew: 10, count: 12, sized: sizedUpTo(11), elapsedMs: 40 })).toBe(true);
    expect(newRowsUnsized({ firstNew: 10, count: 12, sized: sizedUpTo(12), elapsedMs: 40 })).toBe(false);
  });
  it("never holds past SIZE_WAIT_MS, nor for rows that were there already", () => {
    expect(newRowsUnsized({ firstNew: 10, count: 12, sized: sizedUpTo(10), elapsedMs: SIZE_WAIT_MS })).toBe(false);
    expect(newRowsUnsized({ firstNew: 12, count: 12, sized: sizedUpTo(0), elapsedMs: 0 })).toBe(false);
  });
});
