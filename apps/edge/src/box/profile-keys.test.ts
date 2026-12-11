// A scope's keys asked of the devices: a wait that ran out is not repeated at once, and the request stays open for a device to answer.
import type { IntentRequestFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import type { LiveIntent } from "../sylo-keys.ts";
import { PROFILE_COOLDOWN_MS, PROFILE_WAIT_MS, ScopeKeys } from "./profile-keys.ts";

function setup() {
  const clock = { now: 1_000 };
  const timers: (() => void)[] = [];
  const frames: IntentRequestFrame[] = [];
  const intent = { scopes: [{ scope: "files", epoch: 1 }] } as unknown as LiveIntent;
  let live: LiveIntent | undefined;
  const keys = new ScopeKeys("files", {
    liveFor: () => live,
    register: async () => true,
    broadcast: (frame) => frames.push(frame),
    newId: () => `request-${frames.length}`,
    log: () => undefined,
    wait: () => new Promise<void>((resolve) => timers.push(resolve)),
    now: () => clock.now,
  });
  return {
    keys,
    clock,
    frames,
    intent,
    timers,
    hold: (held: LiveIntent | undefined) => {
      live = held;
    },
  };
}

describe("a scope's keys asked of the devices", () => {
  it("waits the whole time once, then answers at once for a minute, the request staying open", async () => {
    const world = setup();
    const first = world.keys.intent();
    await Promise.resolve();
    world.clock.now += PROFILE_WAIT_MS;
    world.timers[0]?.();
    expect(await first).toBeUndefined();
    expect(world.frames).toHaveLength(1);
    expect(world.keys.syncFrames()).toHaveLength(1);
    expect(await world.keys.intent()).toBeUndefined();
    expect(world.timers).toHaveLength(1);
    expect(world.frames).toHaveLength(1);
    world.clock.now += PROFILE_COOLDOWN_MS;
    const again = world.keys.intent();
    await Promise.resolve();
    expect(world.timers).toHaveLength(2);
    world.timers[1]?.();
    expect(await again).toBeUndefined();
  });

  it("goes on with a device's sub-intent that comes later, and waits again after one that came", async () => {
    const world = setup();
    const first = world.keys.intent();
    await Promise.resolve();
    world.timers[0]?.();
    expect(await first).toBeUndefined();
    world.keys.intentOpened(world.intent);
    expect(world.keys.syncFrames()).toEqual([]);
    world.hold(world.intent);
    expect(await world.keys.intent()).toBe(world.intent);
    world.hold(undefined);
    const next = world.keys.intent();
    await Promise.resolve();
    expect(world.timers).toHaveLength(2);
    world.timers[1]?.();
    expect(await next).toBeUndefined();
  });
});
