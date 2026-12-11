import { describe, expect, it } from "vitest";
import { InOrder, InOrderBySender, PlacesInOrder } from "./in-order.ts";

describe("InOrder", () => {
  it("finishes each task before the next starts, however long its awaits take", async () => {
    const inOrder = new InOrder();
    const events: string[] = [];
    const task = (name: string, ms: number) => async () => {
      events.push(`${name} start`);
      await scheduler.wait(ms);
      events.push(`${name} end`);
      return name;
    };
    const results = await Promise.all([inOrder.run(task("a", 30)), inOrder.run(task("b", 0)), inOrder.run(task("c", 10))]);
    expect(results).toEqual(["a", "b", "c"]);
    expect(events).toEqual(["a start", "a end", "b start", "b end", "c start", "c end"]);
  });

  it("keeps that order within the hold limit", async () => {
    const inOrder = new InOrder({ holdMs: 200 });
    const events: string[] = [];
    const task = (name: string, ms: number) => async () => {
      events.push(`${name} start`);
      await scheduler.wait(ms);
      events.push(`${name} end`);
    };
    await Promise.all([inOrder.run(task("a", 40)), inOrder.run(task("b", 0))]);
    expect(events).toEqual(["a start", "a end", "b start", "b end"]);
  });

  it("rejects a failed task to its caller and runs the next", async () => {
    const inOrder = new InOrder();
    const failed = inOrder.run(() => Promise.reject(new Error("broken")));
    const next = inOrder.run(() => Promise.resolve("ran"));
    await expect(failed).rejects.toThrow("broken");
    await expect(next).resolves.toBe("ran");
  });

  it("runs the next task when one throws before it awaits", async () => {
    const inOrder = new InOrder({ holdMs: 1000 });
    const failed = inOrder.run((): Promise<string> => {
      throw new Error("at once");
    });
    await expect(failed).rejects.toThrow("at once");
    await expect(inOrder.run(() => Promise.resolve("ran"))).resolves.toBe("ran");
    expect(inOrder.head()).toBeUndefined();
  });

  it("lets the tasks after a stalled one start once it has held the queue for the limit, and says which it was", async () => {
    const held: { name: string; ms: number }[] = [];
    const inOrder = new InOrder({ holdMs: 100, held: (name, ms) => held.push({ name, ms }) });
    const never = Promise.withResolvers<string>();
    const stalled = inOrder.run(() => never.promise, "frame:messages_around");
    const started = Date.now();
    await expect(inOrder.run(() => Promise.resolve("after"), "frame:hello")).resolves.toBe("after");
    expect(Date.now() - started).toBeGreaterThanOrEqual(90);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(held).toEqual([{ name: "frame:messages_around", ms: expect.any(Number) }]);
    expect(held[0]?.ms).toBeGreaterThanOrEqual(90);
    // The stalled task goes on, and its caller still gets its result.
    never.resolve("late");
    await expect(stalled).resolves.toBe("late");
    expect(inOrder.head()).toBeUndefined();
  });

  it("lets the queue go on when the log of a held task throws", async () => {
    const inOrder = new InOrder({
      holdMs: 50,
      held: () => {
        throw new Error("log down");
      },
    });
    void inOrder.run(() => new Promise<void>(() => undefined), "frame:stuck");
    await expect(inOrder.run(() => Promise.resolve("after"))).resolves.toBe("after");
  });

  it("names the task holding the queue, read when asked", async () => {
    const inOrder = new InOrder({ holdMs: 1000 });
    let kind = "frame";
    const gate = Promise.withResolvers<void>();
    const running = inOrder.run(
      () => gate.promise,
      () => `frame:${kind}`,
    );
    await scheduler.wait(0);
    kind = "session";
    expect(inOrder.head()?.name).toBe("frame:session");
    gate.resolve();
    await running;
    expect(inOrder.head()).toBeUndefined();
  });

  it("ends a wait between the queue and another lock whose holder needs the queue", async () => {
    // A frame in the queue waits for a lock; the lock's holder writes through the queue before it lets go. Without a hold limit neither ever ends.
    const held: string[] = [];
    const inOrder = new InOrder({ holdMs: 100, held: (name) => held.push(name) });
    let lock: Promise<unknown> = Promise.resolve();
    const exclusively = <T>(task: () => Promise<T>): Promise<T> => {
      const result = lock.then(task);
      lock = result.catch(() => undefined);
      return result;
    };
    const holding = Promise.withResolvers<void>();
    const holder = exclusively(async () => {
      await holding.promise;
      await inOrder.run(async () => undefined, "serialize:runs");
      return "holder";
    });
    const frame = inOrder.run(() => exclusively(async () => "frame"), "frame:delete_message");
    holding.resolve();
    await expect(Promise.all([holder, frame])).resolves.toEqual(["holder", "frame"]);
    expect(held).toEqual(["frame:delete_message"]);
  });
  it("starts a task marked to go ahead out of turn once the holder has held the queue that long, and keeps its place for the tasks after it", async () => {
    const inOrder = new InOrder({ holdMs: 5000 });
    const events: string[] = [];
    const stalled = Promise.withResolvers<void>();
    const holder = inOrder.run(() => stalled.promise, "frame:messages_around");
    const started = Date.now();
    const hello = inOrder.run(
      async () => {
        events.push("hello start");
        await scheduler.wait(20);
        events.push("hello end");
        return "welcome";
      },
      "frame:hello",
      { aheadAfterMs: 100 },
    );
    const after = inOrder.run(async () => {
      events.push("session");
    }, "frame:session");
    await expect(hello).resolves.toBe("welcome");
    expect(Date.now() - started).toBeGreaterThanOrEqual(90);
    expect(Date.now() - started).toBeLessThan(1000);
    // The frame after the hello still waits for the holder: only the hello went ahead.
    expect(events).toEqual(["hello start", "hello end"]);
    stalled.resolve();
    await Promise.all([holder, after]);
    expect(events).toEqual(["hello start", "hello end", "session"]);
  });

  it("runs a task marked to go ahead in its turn when the queue moves on in time", async () => {
    const inOrder = new InOrder({ holdMs: 5000 });
    const events: string[] = [];
    const first = inOrder.run(async () => {
      await scheduler.wait(20);
      events.push("first");
    });
    const hello = inOrder.run(
      async () => {
        events.push("hello");
      },
      "frame:hello",
      { aheadAfterMs: 200 },
    );
    await Promise.all([first, hello]);
    expect(events).toEqual(["first", "hello"]);
  });
});

describe("a queue kept in order per sender as well", () => {
  /** Tasks that note when they start and end, and how many ran at once. */
  function tracked() {
    const events: string[] = [];
    let running = 0;
    let most = 0;
    const task = (name: string, wait: () => Promise<unknown>) => async () => {
      running += 1;
      most = Math.max(most, running);
      events.push(`${name} start`);
      await wait();
      events.push(`${name} end`);
      running -= 1;
    };
    return { events, task, most: () => most };
  }

  it("runs a sender's back-to-back tasks in the queue, one at a time with the others' tasks", async () => {
    const queue = new InOrder({ holdMs: 5000 });
    const bySender = new InOrderBySender<object>(queue);
    const [a, b] = [{}, {}];
    const { events, task, most } = tracked();
    await Promise.all([
      bySender.run(
        a,
        task("a1", () => scheduler.wait(10)),
      ),
      bySender.run(
        a,
        task("a2", () => scheduler.wait(10)),
      ),
      bySender.run(
        b,
        task("b1", () => scheduler.wait(10)),
      ),
      queue.run(task("write", () => scheduler.wait(10))),
    ]);
    expect(most()).toBe(1);
    expect(events).toEqual(["a1 start", "a1 end", "a2 start", "a2 end", "b1 start", "b1 end", "write start", "write end"]);
  });

  it("keeps a sender's task after its task let go past the hold limit, and back in the queue once that one ends", async () => {
    const queue = new InOrder({ holdMs: 50 });
    const bySender = new InOrderBySender<object>(queue);
    const [a, b] = [{}, {}];
    const { events, task } = tracked();
    const stalled = Promise.withResolvers<void>();
    const a1 = bySender.run(
      a,
      task("a1", () => stalled.promise),
    );
    const a2 = bySender.run(
      a,
      task("a2", () => scheduler.wait(0)),
    );
    const b1 = bySender.run(
      b,
      task("b1", () => scheduler.wait(0)),
    );
    await b1;
    // The other sender's task went on past the hold limit; the stalled sender's next one did not.
    expect(events).toEqual(["a1 start", "b1 start", "b1 end"]);
    // A task that holds the queue when the stalled one ends: the sender's next task waits for it rather than run beside it.
    const writing = Promise.withResolvers<void>();
    const write = queue.run(task("write", () => writing.promise));
    await scheduler.wait(0);
    stalled.resolve();
    await a1;
    await scheduler.wait(20);
    expect(events).toEqual(["a1 start", "b1 start", "b1 end", "write start", "a1 end"]);
    writing.resolve();
    await Promise.all([write, a2]);
    expect(events).toEqual(["a1 start", "b1 start", "b1 end", "write start", "a1 end", "write end", "a2 start", "a2 end"]);
  });

  it("runs a sender's next task beside its held task after the sender hold, not after the queue's hold limit, and keeps others in order", async () => {
    const queue = new InOrder({ holdMs: 60_000 });
    const bySender = new InOrderBySender<object>(queue);
    const [a, b] = [{}, {}];
    const { events, task } = tracked();
    const stalled = Promise.withResolvers<void>();
    // A frame that waits on something that never comes (a lock held by a browser task's step): the queue's own hold limit is a minute away.
    const a1 = bySender.run(
      a,
      task("takeover", () => stalled.promise),
    );
    const startedAt = performance.now();
    const a2 = bySender.run(
      a,
      task("send", () => scheduler.wait(0)),
      "send",
      { holdMs: 60 },
    );
    await a2;
    expect(performance.now() - startedAt).toBeLessThan(400);
    expect(events).toEqual(["takeover start", "send start", "send end"]);
    // The same sender's frame after that goes on at once: the held one is not in its way for good.
    await bySender.run(
      a,
      task("send2", () => scheduler.wait(0)),
      "send",
      { holdMs: 60 },
    );
    expect(events).toContain("send2 end");
    // Another connection's frame is let through too, within the same bound, while the held one still runs.
    const otherAt = performance.now();
    await bySender.run(
      b,
      task("other", () => scheduler.wait(0)),
      "send",
      { holdMs: 60 },
    );
    expect(performance.now() - otherAt).toBeLessThan(400);
    expect(events).toContain("other end");
    expect(events).not.toContain("takeover end");
    stalled.resolve();
    await a1;
  });

  it("keeps a frame that is not given a hold in order behind its sender's held frame and the queue's holder", async () => {
    const queue = new InOrder({ holdMs: 60_000 });
    const bySender = new InOrderBySender<object>(queue);
    const a = {};
    const { events, task } = tracked();
    const stalled = Promise.withResolvers<void>();
    const a1 = bySender.run(
      a,
      task("takeover", () => stalled.promise),
    );
    const a2 = bySender.run(
      a,
      task("switch", () => scheduler.wait(0)),
    );
    await scheduler.wait(300);
    expect(events).toEqual(["takeover start"]);
    stalled.resolve();
    await Promise.all([a1, a2]);
    expect(events).toEqual(["takeover start", "takeover end", "switch start", "switch end"]);
  });

  it("still waits for a sender's earlier task when it ends within the sender hold", async () => {
    const queue = new InOrder({ holdMs: 60_000 });
    const bySender = new InOrderBySender<object>(queue);
    const a = {};
    const { events, task } = tracked();
    await Promise.all([
      bySender.run(
        a,
        task("a1", () => scheduler.wait(20)),
      ),
      bySender.run(
        a,
        task("a2", () => scheduler.wait(0)),
        "send",
        { holdMs: 500 },
      ),
    ]);
    expect(events).toEqual(["a1 start", "a1 end", "a2 start", "a2 end"]);
  });

  it("goes on with a sender's next task when one fails", async () => {
    const bySender = new InOrderBySender<object>(new InOrder({ holdMs: 1000 }));
    const sender = {};
    const failed = bySender.run(sender, () => Promise.reject(new Error("broken")));
    const next = bySender.run(sender, () => Promise.resolve());
    await expect(failed).rejects.toThrow("broken");
    await expect(next).resolves.toBeUndefined();
  });
});

describe("places in the order messages arrived", () => {
  it("lets each place's turn come once every place taken before it was left, in whatever order they leave", async () => {
    const places = new PlacesInOrder();
    const [first, second, third] = [places.take(), places.take(), places.take()];
    const turns: string[] = [];
    void second.turn().then(() => turns.push("second"));
    void third.turn().then(() => turns.push("third"));
    await first.turn();
    third.leave();
    second.leave();
    await scheduler.wait(0);
    expect(turns).toEqual([]);
    first.leave();
    await third.turn();
    expect(turns).toEqual(["second", "third"]);
  });

  it("takes a place left twice as left once, and one left before its turn holds nothing after it", async () => {
    const places = new PlacesInOrder();
    const first = places.take();
    const second = places.take();
    second.leave();
    first.leave();
    first.leave();
    await second.turn();
    await places.take().turn();
  });
});
