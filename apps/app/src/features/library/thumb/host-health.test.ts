// Whether the thumbnailer's hidden view is alive (./host-health.ts): a lost view is made again at once; a new one lost too is given a rest, and no job waits for it.
import { describe, expect, it } from "vitest";

import { createHostHealth, HOST_COOL_MS } from "./host-health";

function clock() {
  let now = 1_000;
  return { now: () => now, advance: (ms: number) => void (now += ms) };
}

describe("the view that draws thumbnails", () => {
  it("takes jobs when it is new, and after one view was lost: the next job goes into a fresh one", () => {
    const c = clock();
    const health = createHostHealth(c.now);
    expect(health.ready()).toBe(true);
    health.lost();
    expect(health.ready()).toBe(true);
  });

  it("is given a rest when the fresh view is lost too, so a queue of tiles is not made to wait for it one by one", () => {
    const c = clock();
    const health = createHostHealth(c.now);
    health.lost();
    health.lost();
    expect(health.ready()).toBe(false);
    c.advance(HOST_COOL_MS - 1);
    expect(health.ready()).toBe(false);
    c.advance(1);
    expect(health.ready()).toBe(true);
  });

  it("forgets a loss once the view has answered a job: losses far apart are not two in a row", () => {
    const c = clock();
    const health = createHostHealth(c.now);
    health.lost();
    health.alive();
    health.lost();
    expect(health.ready()).toBe(true);
    health.alive();
    health.lost();
    health.lost();
    expect(health.ready()).toBe(false);
  });

  it("tries again with one loss on the record after its rest, not two", () => {
    const c = clock();
    const health = createHostHealth(c.now);
    health.lost();
    health.lost();
    c.advance(HOST_COOL_MS);
    health.lost();
    expect(health.ready()).toBe(true);
  });
});
