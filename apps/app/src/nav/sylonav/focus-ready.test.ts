import { describe, expect, it } from "vitest";

import { focusWhenReady } from "./focus-ready";

/** A frame clock a test steps by hand. */
function clock() {
  const queue: (() => void)[] = [];
  return {
    schedule: (cb: () => void) => {
      queue.push(cb);
      return () => void queue.splice(queue.indexOf(cb), 1);
    },
    tick: () => queue.shift()?.(),
    pending: () => queue.length,
  };
}

describe("focusWhenReady", () => {
  it("is done at once when the control takes focus on the first try", () => {
    const c = clock();
    let tries = 0;
    focusWhenReady(() => {
      tries++;
      return true;
    }, c.schedule);
    expect(tries).toBe(1);
    expect(c.pending()).toBe(0);
  });

  it("keeps trying each frame while the control is hidden, and stops once focus has landed", () => {
    const c = clock();
    let visible = false;
    let tries = 0;
    focusWhenReady(() => {
      tries++;
      return visible;
    }, c.schedule);
    c.tick();
    c.tick();
    expect(tries).toBe(3);
    visible = true;
    c.tick();
    expect(tries).toBe(4);
    expect(c.pending()).toBe(0);
  });

  it("stops asking when the panel is put away first", () => {
    const c = clock();
    let tries = 0;
    const cancel = focusWhenReady(() => {
      tries++;
      return false;
    }, c.schedule);
    c.tick();
    cancel();
    expect(c.pending()).toBe(0);
    expect(tries).toBe(2);
  });

  it("gives up on a control that never shows", () => {
    const c = clock();
    let tries = 0;
    focusWhenReady(
      () => {
        tries++;
        return false;
      },
      c.schedule,
      5,
    );
    while (c.pending()) c.tick();
    expect(tries).toBe(5);
  });
});
