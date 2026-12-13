// The plan as your Sylo keeps it: read from the backend at a bounded rate, the last answer kept through an outage and a restart, and nothing kept for a
// read that never answered, so the next one still happens.
import { describe, expect, it, vi } from "vitest";
import type { LogEvent } from "./log.ts";
import { PLAN_ASKED_FRESH_MS, PLAN_READ_EVERY_MS, PLAN_RETRY_MS, PLAN_WAIT_MS, PlanRead, type PlanReadHost } from "./plan-read.ts";

type Answer = Awaited<ReturnType<PlanReadHost["read"]>>;

const MAX: Answer = { ok: true, body: { plan: "max" } };
const PLUS: Answer = { ok: true, body: { plan: "plus" } };
const DOWN: Answer = { ok: false, status: 0, code: "unreachable" };

function rig(answers: readonly (Answer | Error)[], values = new Map<string, unknown>()) {
  const clock = { at: 1_000_000 };
  const logs: { event: LogEvent; fields: unknown }[] = [];
  const pending: Promise<unknown>[] = [];
  let reads = 0;
  const changes = { count: 0 };
  const host: PlanReadHost = {
    storage: {
      kv: {
        get: (key: string) => values.get(key),
        put: (key: string, value: unknown) => {
          values.set(key, value);
        },
      },
    } as unknown as PlanReadHost["storage"],
    now: () => clock.at,
    read: () => {
      const answer = answers[Math.min(reads, answers.length - 1)];
      reads += 1;
      return answer === undefined || answer instanceof Error ? Promise.reject(answer ?? new Error("no answer")) : Promise.resolve(answer);
    },
    waitUntil: (work) => {
      pending.push(work);
    },
    log: (event, fields) => {
      logs.push({ event, fields });
    },
    changed: () => {
      changes.count += 1;
    },
  };
  return { plan: new PlanRead(host), clock, logs, values, changes, reads: () => reads, settle: () => Promise.all(pending) };
}

describe("the plan your Sylo keeps", () => {
  it("knows no plan until one is read, then keeps it and says when it changed", async () => {
    const { plan, settle, logs, values } = rig([MAX]);
    expect(plan.known()).toBeUndefined();
    plan.due();
    expect(plan.known()).toBeUndefined();
    await settle();
    expect(plan.known()).toBe("max");
    expect(values.get("plan.known")).toEqual({ plan: "max", at: 1_000_000 });
    expect(logs).toEqual([{ event: "plan.changed", fields: { plan: "max", was: "none" } }]);
  });

  it("tells its host when the plan it holds changes, the first read included, and not for the same plan again", async () => {
    const { plan, settle, clock, changes } = rig([MAX, MAX, PLUS]);
    plan.due();
    await settle();
    expect(changes.count).toBe(1);
    clock.at += PLAN_READ_EVERY_MS;
    plan.due();
    await settle();
    expect(changes.count).toBe(1);
    clock.at += PLAN_READ_EVERY_MS;
    plan.due();
    await settle();
    expect([plan.known(), changes.count]).toEqual(["plus", 2]);
  });

  it("reads again only once the last read is old, while paid work keeps asking", async () => {
    const { plan, settle, clock, reads, logs } = rig([MAX, PLUS]);
    plan.due();
    await settle();
    clock.at += PLAN_READ_EVERY_MS - 1;
    plan.due();
    expect(reads()).toBe(1);
    clock.at += 1;
    plan.due();
    plan.due();
    expect(reads()).toBe(2);
    await settle();
    expect(plan.known()).toBe("plus");
    expect(logs.at(-1)).toEqual({ event: "plan.changed", fields: { plan: "plus", was: "max" } });
  });

  it("keeps the last plan through a read that fails, and tries again no sooner than the retry time", async () => {
    const { plan, settle, clock, reads, logs } = rig([MAX, DOWN, new Error("lost"), PLUS]);
    plan.due();
    await settle();
    clock.at += PLAN_READ_EVERY_MS;
    plan.due();
    await settle();
    expect(plan.known()).toBe("max");
    expect(logs.at(-1)).toEqual({ event: "plan.unread", fields: { code: "unreachable" } });
    plan.due();
    clock.at += PLAN_RETRY_MS - 1;
    plan.due();
    expect(reads()).toBe(2);
    clock.at += 1;
    plan.due();
    await settle();
    expect(plan.known()).toBe("max");
    expect(reads()).toBe(3);
    clock.at += PLAN_RETRY_MS;
    plan.due();
    await settle();
    expect(plan.known()).toBe("plus");
  });

  it("stores nothing for a read that never answered, so the next read still happens", async () => {
    const { plan, settle, clock, values, reads } = rig([DOWN, MAX]);
    plan.due();
    await settle();
    expect(plan.known()).toBeUndefined();
    expect(values.has("plan.known")).toBe(false);
    clock.at += PLAN_RETRY_MS;
    plan.due();
    await settle();
    expect(reads()).toBe(2);
    expect(plan.known()).toBe("max");
  });

  it("reads when a session opens whatever the plan's age, at most once in the retry time", async () => {
    const { plan, settle, clock, reads } = rig([MAX, PLUS]);
    plan.due();
    await settle();
    clock.at += 1000;
    plan.opened();
    expect(reads()).toBe(1);
    clock.at += PLAN_RETRY_MS;
    plan.opened();
    plan.opened();
    expect(reads()).toBe(2);
    await settle();
    expect(plan.known()).toBe("plus");
  });

  it("starts with what the object stored, read when that is old, and ignores what it can't read", async () => {
    const values = new Map<string, unknown>([["plan.known", { plan: "plus", at: 999_000 }]]);
    const held = rig([MAX], values);
    expect(held.plan.known()).toBe("plus");
    held.plan.due();
    expect(held.reads()).toBe(0);
    held.clock.at += PLAN_READ_EVERY_MS;
    held.plan.due();
    await held.settle();
    expect(held.plan.known()).toBe("max");

    for (const bad of ["max", { plan: "gold", at: 1 }, { plan: "max" }, { plan: "max", at: Number.NaN }, null]) {
      expect(rig([MAX], new Map<string, unknown>([["plan.known", bad]])).plan.known()).toBeUndefined();
    }
  });

  it("makes an answer wait for the read going on, but no longer than the wait", async () => {
    const { plan } = rig([MAX]);
    await plan.settled();
    expect(plan.known()).toBe("max");

    vi.useFakeTimers();
    try {
      const slow = rig([]);
      let release: (answer: Answer) => void = () => undefined;
      const host = {
        storage: { kv: { get: () => undefined, put: () => undefined } } as unknown as PlanReadHost["storage"],
        now: () => 1,
        read: () =>
          new Promise<Answer>((resolve) => {
            release = resolve;
          }),
        waitUntil: () => undefined,
        log: () => undefined,
      } satisfies PlanReadHost;
      const hanging = new PlanRead(host);
      let done = false;
      const waiting = hanging.settled().then(() => {
        done = true;
      });
      await vi.advanceTimersByTimeAsync(PLAN_WAIT_MS - 1);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await waiting;
      expect(done).toBe(true);
      expect(hanging.known()).toBeUndefined();
      release(MAX);
      await vi.advanceTimersByTimeAsync(0);
      expect(hanging.known()).toBe("max");
      expect(slow.reads()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("doesn't wait when nothing is due or going on", async () => {
    const { plan, settle, reads } = rig([MAX]);
    plan.due();
    await settle();
    await plan.settled();
    expect(reads()).toBe(1);
  });
});

describe("the plan a screen asks for", () => {
  it("is read again once the plan held is 10 seconds old, long before paid work would, and the answer tells the new one", async () => {
    const { plan, settle, clock, reads } = rig([MAX, PLUS]);
    plan.due();
    await settle();
    clock.at += PLAN_ASKED_FRESH_MS;
    plan.due();
    expect(reads()).toBe(1);
    await plan.asked();
    expect(reads()).toBe(2);
    expect(plan.known()).toBe("plus");
  });

  it("is not read again while the plan held is younger than 10 seconds", async () => {
    const { plan, settle, clock, reads } = rig([MAX, PLUS]);
    plan.due();
    await settle();
    clock.at += PLAN_ASKED_FRESH_MS - 1;
    await plan.asked();
    expect(reads()).toBe(1);
    expect(plan.known()).toBe("max");
  });

  it("is read when none is known, and then at most once in 10 seconds after a read that answered", async () => {
    const { plan, clock, reads } = rig([MAX, PLUS]);
    await plan.asked();
    expect([reads(), plan.known()]).toEqual([1, "max"]);
    clock.at += PLAN_ASKED_FRESH_MS - 1;
    await plan.asked();
    await plan.asked();
    expect(reads()).toBe(1);
    clock.at += 1;
    await plan.asked();
    expect([reads(), plan.known()]).toEqual([2, "plus"]);
  });

  it("is not tried again within the retry time of a read that failed, whether the backend refused or the read threw", async () => {
    for (const failure of [DOWN, new Error("lost")]) {
      for (const first of [[MAX], []]) {
        const { plan, clock, reads } = rig([...first, failure, PLUS]);
        if (first.length > 0) {
          await plan.asked();
          clock.at += PLAN_ASKED_FRESH_MS;
        }
        await plan.asked();
        const failedAt = reads();
        expect(plan.known()).toBe(first.length > 0 ? "max" : undefined);
        clock.at += PLAN_ASKED_FRESH_MS;
        await plan.asked();
        clock.at += PLAN_RETRY_MS - PLAN_ASKED_FRESH_MS - 1;
        await plan.asked();
        expect(reads()).toBe(failedAt);
        clock.at += 1;
        await plan.asked();
        expect([reads(), plan.known()]).toEqual([failedAt + 1, "plus"]);
      }
    }
  });

  it("counts a read whose plan could not be stored as failed", async () => {
    const full = new (class extends Map<string, unknown> {
      override set(): this {
        throw new Error("storage full");
      }
    })();
    const { plan, clock, reads, logs } = rig([MAX, PLUS], full);
    await plan.asked();
    expect(logs.at(-1)).toEqual({ event: "plan.unread", fields: { code: "error" } });
    clock.at += PLAN_ASKED_FRESH_MS;
    await plan.asked();
    expect(reads()).toBe(1);
    clock.at += PLAN_RETRY_MS - PLAN_ASKED_FRESH_MS;
    await plan.asked();
    expect(reads()).toBe(2);
  });

  it("makes the answer wait for the read going on, never starts a second beside it, and waits no longer than the wait", async () => {
    vi.useFakeTimers();
    try {
      const clock = { at: 1 };
      let reads = 0;
      let release: (answer: Answer) => void = () => undefined;
      const host = {
        storage: { kv: { get: () => undefined, put: () => undefined } } as unknown as PlanReadHost["storage"],
        now: () => clock.at,
        read: () => {
          reads += 1;
          return new Promise<Answer>((resolve) => {
            release = resolve;
          });
        },
        waitUntil: () => undefined,
        log: () => undefined,
      } satisfies PlanReadHost;
      const hanging = new PlanRead(host);
      let done = false;
      const waiting = hanging.asked().then(() => {
        done = true;
      });
      await vi.advanceTimersByTimeAsync(PLAN_WAIT_MS - 1);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await waiting;
      expect(done).toBe(true);
      expect(hanging.known()).toBeUndefined();

      clock.at += PLAN_RETRY_MS;
      const again = hanging.asked();
      expect(reads).toBe(1);
      release(MAX);
      await again;
      expect(hanging.known()).toBe("max");
      expect(reads).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
