// When a phone looks at its account's talk keys (./talk-keeper.ts), with a look that stands in: by itself once until the account is ready, no sooner than
// the last one's wait, at once when asked, one at a time; and what a screen reads of it. The look itself: ./talk-keys.test.ts.
import { describe, expect, test } from "vitest";
import type { BackendTarget } from "../recovery/backend.ts";
import { TalkKeeper } from "./talk-keeper.ts";
import type { TalkLook } from "./talk-keys.ts";

const TARGET: BackendTarget = { origin: "https://api.example.com", backendToken: async () => "token" };
const READY: TalkLook = {
  state: "ready",
  number: { rotations: 0, n: 1 },
  card: new Uint8Array(1),
  record: { id: "a", version: 1, envelope: new Uint8Array(1) },
};
const MINUTE = 60_000;

/** A keeper whose looks come to `answers` in turn, the last one again and again, on a clock the test moves. */
function rig(...answers: (TalkLook | undefined | Error)[]) {
  const clock = { now: 1_000_000 };
  const looks: object[] = [];
  const told: string[] = [];
  const keeper = new TalkKeeper<object>({
    look: async (device) => {
      looks.push(device);
      const answer = answers[Math.min(looks.length, answers.length) - 1];
      if (answer instanceof Error) {
        throw answer;
      }
      return answer;
    },
    report: (code) => told.push(code),
    now: () => clock.now,
  });
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
    }
  };
  return { clock, looks, told, keeper, settle };
}

describe("a look by itself", () => {
  test("runs once, one at a time, and not again once the account is ready", async () => {
    const { keeper, looks, settle, clock } = rig(READY);
    const phone = {};
    keeper.look(phone, TARGET);
    keeper.look(phone, TARGET);
    await settle();
    clock.now += 100 * MINUTE;
    keeper.look(phone, TARGET);
    await settle();
    expect(looks).toHaveLength(1);
    expect(keeper.seen(phone)).toBe(READY);
  });

  test("one that didn't finish waits five minutes, or as long as it says, and goes at once when what it waited for is there", async () => {
    const { keeper, looks, settle, clock } = rig({ state: "waiting", why: "no_line" }, { state: "waiting", why: "rate_limited", again: 20 * MINUTE }, READY);
    const phone = {};
    const after = async (minutes: number): Promise<number> => {
      clock.now += minutes * MINUTE;
      keeper.look(phone, TARGET);
      await settle();
      return looks.length;
    };
    expect(await after(0)).toBe(1);
    expect(await after(4)).toBe(1);
    expect(await after(1)).toBe(2);
    expect(await after(19)).toBe(2);
    keeper.again();
    expect(await after(0)).toBe(3);
  });

  test("the device that takes this one's place, as after a lock-out, is looked at at once", async () => {
    const { keeper, looks, settle } = rig(READY);
    const [before, next] = [{}, {}];
    keeper.look(before, TARGET);
    await settle();
    keeper.look(next, TARGET);
    await settle();
    expect(looks).toEqual([before, next]);
    expect(keeper.seen(before)).toBeUndefined();
  });

  test("a look that throws is told once by its class, and tried again after its wait", async () => {
    const { keeper, told, settle, clock } = rig(new TypeError("the words of an error are never told"));
    const phone = {};
    keeper.look(phone, TARGET);
    await settle();
    clock.now += 5 * MINUTE;
    keeper.look(phone, TARGET);
    await settle();
    expect(told).toEqual(["threw:TypeError"]);
    expect(keeper.seen(phone)).toEqual({ state: "waiting", why: "threw:TypeError" });
  });
});

describe("a look asked for", () => {
  test("runs whatever the wait, shares the one that runs, and is told to who listens", async () => {
    const { keeper, looks, told } = rig({ state: "waiting", why: "network" }, { state: "lock_out" });
    const phone = {};
    let heard = 0;
    const stop = keeper.subscribe(() => {
      heard += 1;
    });
    keeper.look(phone, TARGET);
    expect(await keeper.lookNow(phone, TARGET)).toEqual({ state: "waiting", why: "network" });
    expect(looks).toHaveLength(1);
    expect(await keeper.lookNow(phone, TARGET)).toEqual({ state: "lock_out" });
    expect(told).toEqual(["lock_out"]);
    stop();
    await keeper.lookNow(phone, TARGET);
    expect(heard).toBe(2);
  });

  test("one of another device than runs now waits for that one, and runs its own", async () => {
    const { keeper, looks } = rig(READY);
    const [before, next] = [{}, {}];
    keeper.look(before, TARGET);
    expect(await keeper.lookNow(next, TARGET)).toBe(READY);
    expect(looks).toEqual([before, next]);
  });

  test("a device with no part in talk keys comes to nothing", async () => {
    const { keeper } = rig(undefined);
    expect(await keeper.lookNow({}, TARGET)).toBeUndefined();
  });
});

describe("where a browser's chats keep the looks going (./talk-wraps.ts)", () => {
  /** A keeper whose looks are ready, and keep going for the devices `keeps` says. */
  function keeping(keeps: (device: object) => boolean) {
    const clock = { now: 1_000_000 };
    const looks: object[] = [];
    const keeper = new TalkKeeper<object>({
      look: async (device) => {
        looks.push(device);
        return READY;
      },
      now: () => clock.now,
      keepsLooking: keeps,
    });
    return { clock, looks, keeper };
  }
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
    }
  };

  test("a device with a browser listed is looked at again an hour after it was ready, and one with none is not", async () => {
    for (const listed of [true, false]) {
      const { clock, looks, keeper } = keeping(() => listed);
      const phone = {};
      keeper.look(phone, TARGET);
      await settle();
      clock.now += 30 * MINUTE;
      keeper.look(phone, TARGET);
      await settle();
      expect(looks).toHaveLength(1);
      clock.now += 31 * MINUTE;
      keeper.look(phone, TARGET);
      await settle();
      expect(looks).toHaveLength(listed ? 2 : 1);
    }
  });

  test("lookAfter never answers with a look under way: it waits for that one, then begins its own", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const looks: number[] = [];
    const keeper = new TalkKeeper<object>({
      look: async () => {
        looks.push(looks.length);
        if (looks.length === 1) {
          await held;
        }
        return { ...READY, number: { rotations: 0, n: looks.length } };
      },
    });
    const phone = {};
    const running = keeper.lookNow(phone, TARGET);
    const now = keeper.lookNow(phone, TARGET);
    const after = keeper.lookAfter(phone, TARGET);
    release();
    expect(await running).toMatchObject({ number: { n: 1 } });
    expect(await now).toMatchObject({ number: { n: 1 } });
    expect(await after).toMatchObject({ number: { n: 2 } });
    expect(looks).toEqual([0, 1]);
  });
});
