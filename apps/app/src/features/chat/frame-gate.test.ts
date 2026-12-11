import { describe, expect, it } from "vitest";

import { noWrites, writeIssued } from "./end-follow";
import { followerHasWork, restStep, wakeStep } from "./frame-gate";

// The follower's frame loop sleeps when it has no work and is woken by whatever begins some (./frame-gate.ts). The protocol is two threads and two queues; the
// first group holds the pure steps, the second runs the protocol under every ordering a seeded scheduler can make of it.

describe("when the loop has work", () => {
  it("has none with the spring still and no write or shift in flight", () => {
    expect(followerHasWork(0, noWrites())).toBe(false);
  });
  it("has some while the spring moves", () => {
    expect(followerHasWork(1, noWrites())).toBe(true);
  });
  it("has some while a write of the app's is in flight: it ages by the loop's frames and is given up only by them", () => {
    expect(followerHasWork(0, writeIssued(noWrites(), 0, 0, 100))).toBe(true);
  });
  it("has none for a move of the list's own that it declared: that expires by the clock, so a sleeping loop loses nothing", () => {
    expect(followerHasWork(0, { ...noWrites(), shifts: [{ delta: 5, at: 0 }] })).toBe(false);
  });
  it("has none once the writes have aged out", () => {
    expect(followerHasWork(0, { ...noWrites(), frame: 9, list: [], shifts: [] })).toBe(false);
  });
});

describe("the steps", () => {
  it("wakes a sleeping loop once and tells the JS thread", () => {
    expect(wakeStep(0)).toEqual({ awake: 1, tell: true });
    expect(wakeStep(1)).toEqual({ awake: 1, tell: false });
  });
  it("lets a loop with work run on, and puts an idle one to sleep once", () => {
    expect(restStep(1, true)).toEqual({ awake: 1, tell: false });
    expect(restStep(1, false)).toEqual({ awake: 0, tell: true });
    expect(restStep(0, false)).toEqual({ awake: 0, tell: false });
  });
});

/** A small seeded generator: the same orderings every run. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type ToUi = { kind: "set"; hook: number; on: boolean } | { kind: "work" } | { kind: "mount-wake" };
type ToJs = "activate" | "deactivate";

/**
 * Both threads, as the hook runs them. UI: `awake` and `work` (the spring or an app write in flight), the registry's active set; its frame runs `rest`. JS: the followers'
 * setActive (each one a message to the UI thread), a JS thread that handles the UI thread's messages in order, and the entry points that rouse the loop at once and
 * queue the worklet that makes work and wakes (`rouse` in ./useEndFollower.ts reads `awake` from the JS thread, which may be behind).
 */
function world(hooks: number) {
  let awake = 0;
  let work = false;
  const uiActive = Array.from({ length: hooks }, () => false);
  const toUi: ToUi[] = [];
  const toJs: ToJs[] = [];
  const history: number[] = [0];
  const setAwake = (v: number) => {
    awake = v;
    history.push(v);
  };
  const wake = () => {
    const g = wakeStep(awake);
    if (g.tell) {
      setAwake(g.awake);
      toJs.push("activate");
    }
  };
  const rest = () => {
    const g = restStep(awake, work);
    if (g.tell) {
      setAwake(g.awake);
      toJs.push("deactivate");
    }
  };
  const setAll = (on: boolean) => {
    for (let hook = 0; hook < hooks; hook += 1) toUi.push({ kind: "set", hook, on });
  };
  return {
    state: () => ({ awake, work, uiActive: [...uiActive], toUi: toUi.length, toJs: toJs.length }),
    /** The JS thread handles the oldest message from the UI thread. */
    jsStep(): boolean {
      const m = toJs.shift();
      if (m === undefined) return false;
      setAll(m === "activate");
      return true;
    },
    /** The UI thread handles the oldest message from the JS thread. */
    uiStep(): boolean {
      const m = toUi.shift();
      if (m === undefined) return false;
      if (m.kind === "set") uiActive[m.hook] = m.on;
      else if (m.kind === "work") {
        work = true;
        wake();
      } else wake();
      return true;
    },
    /** A UI frame: every active callback runs `rest`; the work may be over by it. */
    frame(workEnds: boolean) {
      if (!uiActive.some(Boolean)) return false;
      if (workEnds) work = false;
      for (let hook = 0; hook < hooks; hook += 1) if (uiActive[hook]) rest();
      return true;
    },
    /** An entry point on the JS thread (a send's begin, a retarget): rouse (reading `awake` as the JS thread may see it), then the worklet. */
    entry(seesAwake: number) {
      if (seesAwake === 0) setAll(true);
      toUi.push({ kind: "work" });
    },
    /** A follower mounts: active at once, and the wake. */
    mount() {
      setAll(true);
      toUi.push({ kind: "mount-wake" });
    },
    /** What the JS thread reads of `awake`: now, or a value it had a moment ago. */
    seen(pick: () => number): number {
      return history[Math.max(0, history.length - 1 - Math.floor(pick() * 3))] as number;
    },
    /** Starts work on the UI thread directly (a worklet of the UI thread's own: a keyboard ride's write, a shift). */
    uiWork() {
      work = true;
      wake();
    },
    endWork() {
      work = false;
    },
  };
}

describe("the two threads", () => {
  for (const hooks of [1, 2]) {
    it(`leave the frame callbacks active exactly while the loop is awake, whatever the order the two threads run in (${hooks} follower${hooks === 1 ? "" : "s"})`, () => {
      for (let seed = 1; seed <= 400; seed += 1) {
        const r = rng(seed * 7919 + hooks);
        const w = world(hooks);
        const steps = 20 + Math.floor(r() * 60);
        for (let i = 0; i < steps; i += 1) {
          const roll = r();
          if (roll < 0.14) w.entry(w.seen(r));
          else if (roll < 0.17) w.mount();
          else if (roll < 0.22) w.uiWork();
          else if (roll < 0.4) w.jsStep();
          else if (roll < 0.62) w.uiStep();
          else w.frame(r() < 0.35);
        }
        // the threads catch up, the work still going: the loop is awake and every frame callback runs
        for (let guard = 0; guard < 500 && (w.jsStep() || w.uiStep()); guard += 1);
        const busy = w.state();
        if (busy.work) {
          expect(busy.awake, `seed ${seed}: work with the loop asleep`).toBe(1);
          expect(busy.uiActive.every(Boolean), `seed ${seed}: work with a frame callback inactive`).toBe(true);
        }
        // the work is over: the loop sleeps, and no frame callback is left running
        w.endWork();
        for (let guard = 0; guard < 500; guard += 1) {
          const moved = w.frame(false);
          if (!w.jsStep() && !w.uiStep() && !moved) break;
        }
        const end = w.state();
        expect(end.awake, `seed ${seed}`).toBe(0);
        expect(end.uiActive.some(Boolean), `seed ${seed}: a frame callback runs on an idle loop`).toBe(false);
      }
    });
  }

  it("recovers an eager activation that a stale deactivation undoes (the wake behind it activates again)", () => {
    const w = world(1);
    // a first send: the loop works and rests, its deactivation waits on a JS thread that is busy
    w.entry(0);
    while (w.jsStep() || w.uiStep());
    w.endWork();
    w.frame(false);
    expect(w.state()).toMatchObject({ awake: 0, toJs: 1 });
    // before the JS thread handles it, a second send comes: rouse (it reads 0), then the worklet
    w.entry(0);
    // the JS thread now catches up: the stale deactivation first, then what was sent after it
    while (w.jsStep() || w.uiStep());
    expect(w.state()).toMatchObject({ awake: 1, uiActive: [true] });
  });
});
