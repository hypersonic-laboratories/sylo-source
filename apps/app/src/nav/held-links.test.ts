import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { holdLinksUntilReady, type LinkQueue } from "./held-links";

/** expo-router's queue in miniature: `run` takes what is queued and runs it on a container. */
function fakeQueue() {
  const ran: unknown[] = [];
  const woken = { count: 0 };
  const queue: LinkQueue = {
    queue: [],
    subscribers: new Set(),
    run(ref) {
      const events = queue.queue;
      queue.queue = [];
      for (const event of events) {
        if (ref.current === null) continue;
        ran.push(event);
      }
    },
  };
  queue.subscribers.add(() => {
    woken.count += 1;
  });
  return { queue, ran, woken };
}

describe("links held until the navigator is ready", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("runs the queue at once when the container is ready", () => {
    const { queue, ran } = fakeQueue();
    holdLinksUntilReady(queue, () => true, 10);
    queue.queue.push("chat");
    queue.run({ current: {} });
    expect(ran).toEqual(["chat"]);
  });

  it("keeps a link queued in the first commit, and runs it once the container is ready", () => {
    const { queue, ran, woken } = fakeQueue();
    let ready = false;
    holdLinksUntilReady(queue, () => ready, 10);
    const ref = { current: {} };
    queue.queue.push("chat");
    queue.run(ref);
    expect(ran).toEqual([]);
    expect(queue.queue).toEqual(["chat"]);
    ready = true;
    vi.advanceTimersByTime(10);
    expect(woken.count).toBe(1);
    // the wake is a new array, so the container's effect runs again
    queue.run(ref);
    expect(ran).toEqual(["chat"]);
  });

  it("looks once for any number of runs while not ready", () => {
    const { queue, woken } = fakeQueue();
    holdLinksUntilReady(queue, () => false, 10);
    const ref = { current: {} };
    queue.queue.push("a");
    queue.run(ref);
    queue.run(ref);
    vi.advanceTimersByTime(10);
    expect(woken.count).toBe(1);
  });

  it("runs an empty queue as it did, so the queue takes a new identity and the next link wakes the container", () => {
    const { queue } = fakeQueue();
    holdLinksUntilReady(queue, () => false, 10);
    const rendered = queue.queue;
    queue.run({ current: {} });
    expect(queue.queue).not.toBe(rendered);
  });

  it("leaves an unmounted container's queue to expo-router, which drops it", () => {
    const { queue, ran } = fakeQueue();
    holdLinksUntilReady(queue, () => false, 10);
    queue.queue.push("chat");
    queue.run({ current: null });
    expect(ran).toEqual([]);
    expect(queue.queue).toEqual([]);
  });
});
