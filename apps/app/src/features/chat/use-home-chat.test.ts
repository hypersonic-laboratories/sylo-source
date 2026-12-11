// The computer's name the chat screen and every message's foot read: it draws them again when the name changes, not with each change of the device list
// (a host listing that says the same, a notice, a refresh), which the chat does not draw (perf-audit, render churn).
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { type HookRoot, hookRoot } from "../../fx/test-hook-root";

const world = vi.hoisted(() => ({
  snapshot: { devices: [{ id: "mac-1", name: "Jack's MacBook Air on macOS 27", isThis: false }] as { id: string; name: string; isThis: boolean }[] },
  listeners: new Set<() => void>(),
  home: { device: "mac-1" } as { device?: string } | undefined,
}));

vi.mock("@/api", () => ({ MOCK: false }));
vi.mock("@/core/home/copy", () => ({ thisComputer: () => "this Mac" }));
vi.mock("@/features/onboarding/where/host", () => ({ thisSystem: "mac" }));
vi.mock("./store", () => ({ useChat: <T>(pick: (state: { home: typeof world.home }) => T) => pick({ home: world.home }) }));
// the device list's own hook, as it reads the core (a screen that takes the whole list is drawn again with each change of it)
vi.mock("@/core/devices/use-devices", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useDevices: (core: { subscribe: (l: () => void) => () => void; getSnapshot: () => object }) =>
      useSyncExternalStore(core.subscribe, core.getSnapshot, core.getSnapshot),
  };
});
vi.mock("@/session/session", () => {
  const core = {
    subscribe: (listener: () => void) => {
      world.listeners.add(listener);
      return () => world.listeners.delete(listener);
    },
    // like DevicesCore, a new snapshot object for each change
    getSnapshot: () => world.snapshot,
  };
  return { useSession: <T>(pick: (state: { devices: typeof core }) => T) => pick({ devices: core }) };
});

const { useComputerName } = await import("./use-home-chat");

let root: HookRoot;
const names: string[] = [];

/** The device list changes, as `DevicesCore` tells its screens; `devices` is what it now lists. */
function listChanges(devices = world.snapshot.devices) {
  world.snapshot = { devices };
  for (const listener of world.listeners) listener();
  root.flush();
}

beforeEach(() => {
  names.length = 0;
  root = hookRoot();
  root.render(
    createElement(() => {
      names.push(useComputerName());
      return null;
    }),
  );
});
afterEach(() => root.unmount());

describe("useComputerName", () => {
  test("names the computer the Sylo lives on", () => {
    expect(names.at(-1)).toBe("Jack's MacBook Air");
  });

  test("draws 0 times for changes of the device list that leave the name alone", () => {
    const draws = names.length;
    for (let i = 0; i < 5; i += 1) listChanges([...world.snapshot.devices]);
    expect(names.length).toBe(draws);
  });

  test("draws again when the computer is renamed", () => {
    const draws = names.length;
    listChanges([{ id: "mac-1", name: "Studio Mac on macOS 27", isThis: false }]);
    expect(names.length).toBe(draws + 1);
    expect(names.at(-1)).toBe("Studio Mac");
  });
});
