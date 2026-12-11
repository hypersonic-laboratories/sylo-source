// The sample-data build's "What Sylo keeps" (./sample): the sample choices behind the interface the signed-in build's setting fills.
import type { KeepingSetting } from "@sylo/protocol/client/keeping";
import { describe, expect, it } from "vitest";

import { SampleKeeping } from "./sample";
import type { KeepingShown } from "./source";

/** Choices kept in memory, as the sample store keeps them on the device. */
function choices(start: KeepingSetting = { remember: true, say: true, leaveOut: [] }) {
  let kept = start;
  const listeners = new Set<() => void>();
  const set = (setting: KeepingSetting) => {
    kept = setting;
    for (const listener of [...listeners]) listener();
  };
  return {
    get: () => kept,
    set,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    watchers: () => listeners.size,
  };
}

const shownOf = (sample: SampleKeeping): KeepingShown => {
  const shown = sample.getState().shown;
  if (shown === undefined) throw new Error("no setting is shown");
  return shown;
};

describe("the sample choices", () => {
  it("shows the choices as they are kept, ready", () => {
    const sample = new SampleKeeping(choices({ remember: false, say: true, leaveOut: ["my health"] }));
    expect(sample.getState()).toEqual({ status: "ready", shown: { setting: { remember: false, say: true, leaveOut: ["my health"] } } });
  });

  it("reads nothing until it is looked at: a build that never draws it never reads the choices kept on the device", () => {
    const kept = choices({ remember: false, say: false, leaveOut: ["my health"] });
    let reads = 0;
    const sample = new SampleKeeping({ ...kept, get: () => (++reads, kept.get()) });
    // made where the app's sources are picked, in every build: nothing is read, watched or written by that
    expect(reads).toBe(0);
    expect(kept.watchers()).toBe(0);
    sample.does.settle();
    expect(reads).toBe(0);
    // and a press with nothing drawn asks nothing
    sample.does.change({ setting: kept.get() }, { kind: "remember", on: true });
    expect(reads).toBe(0);
    expect(kept.get().remember).toBe(false);
    expect(sample.getState().shown?.setting).toEqual({ remember: false, say: false, leaveOut: ["my health"] });
    expect(reads).toBeGreaterThan(0);
  });

  it("makes a change at once, keeps it where the choices are kept, and says it was made", () => {
    const kept = choices();
    const sample = new SampleKeeping(kept);
    const told: number[] = [];
    sample.subscribe(() => told.push(1));
    sample.does.change(shownOf(sample), { kind: "remember", on: false });
    sample.does.change(shownOf(sample), { kind: "leave", topic: " my   health " });
    expect(kept.get()).toEqual({ remember: false, say: true, leaveOut: ["my health"] });
    expect(sample.getState()).toEqual({
      status: "ready",
      shown: { setting: { remember: false, say: true, leaveOut: ["my health"] } },
      said: { seq: 2, kind: "done", change: { kind: "leave", topic: " my   health " } },
    });
    expect(told.length).toBeGreaterThanOrEqual(2);
    sample.does.change(shownOf(sample), { kind: "allow", topic: "my health" });
    expect(kept.get().leaveOut).toEqual([]);
  });

  it("holds a topic to the checks a real setting is held to, and keeps nothing it refuses", () => {
    const kept = choices({ remember: true, say: true, leaveOut: ["my health"] });
    const sample = new SampleKeeping(kept);
    sample.does.change(shownOf(sample), { kind: "leave", topic: "My Health" });
    expect(sample.getState().failed).toEqual({ change: { kind: "leave", topic: "My Health" }, why: "topic_twice" });
    sample.does.change(shownOf(sample), { kind: "leave", topic: "Dr. Patel" });
    expect(sample.getState().failed?.why).toBe("topic_characters");
    expect(kept.get().leaveOut).toEqual(["my health"]);
    sample.does.settle();
    expect(sample.getState().failed).toBeUndefined();
  });

  it("takes a press only on the choices as drawn, and never sets anything again", () => {
    const kept = choices();
    const sample = new SampleKeeping(kept);
    const drawn = shownOf(sample);
    sample.does.change(drawn, { kind: "say", on: false });
    // the same object again: it names the choices before that change
    sample.does.change(drawn, { kind: "remember", on: false });
    expect(kept.get()).toEqual({ remember: true, say: false, leaveOut: [] });
    sample.does.change(shownOf(sample), { kind: "again" });
    expect(sample.getState().said).toEqual({ seq: 1, kind: "done", change: { kind: "say", on: false } });
  });

  it("reads the choices again when the sample chat's dev states change them, while anyone is looking", () => {
    const kept = choices();
    const sample = new SampleKeeping(kept);
    expect(kept.watchers()).toBe(0);
    let told = 0;
    const stop = sample.subscribe(() => {
      told += 1;
    });
    expect(kept.watchers()).toBe(1);
    kept.set({ remember: false, say: false, leaveOut: ["work gossip"] });
    expect(told).toBe(1);
    expect(sample.getState().shown?.setting).toEqual({ remember: false, say: false, leaveOut: ["work gossip"] });
    stop();
    expect(kept.watchers()).toBe(0);
    // and what changed while nobody looked is read when someone does
    kept.set({ remember: true, say: true, leaveOut: [] });
    sample.subscribe(() => undefined);
    expect(sample.getState().shown?.setting).toEqual({ remember: true, say: true, leaveOut: [] });
  });
});
