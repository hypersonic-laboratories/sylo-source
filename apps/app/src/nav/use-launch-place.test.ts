import { beforeEach, describe, expect, it, vi } from "vitest";

// The seam the root layout uses: the segments the router reports, render by render, and what the launch screen's hold is told. React's own
// effects are collected and run by hand (as features/chat/cards/hold.test.ts does), so a render is the hook body, then its effects whose
// dependencies changed.
const { world } = vi.hoisted(() => ({
  world: {
    segments: [] as string[],
    sent: [] as unknown[],
    revealListeners: [] as ((by: string) => void)[],
    records: [] as { event: string; fields: unknown }[],
    logs: [] as string[],
    screen: undefined as string | undefined,
    effects: [] as { run: () => unknown; deps: readonly unknown[] }[],
    os: "android",
    held: 0,
  },
}));

vi.mock("react", () => ({ useEffect: (run: () => unknown, deps: readonly unknown[]) => void world.effects.push({ run, deps }) }));
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return world.os;
    },
  },
}));
vi.mock("expo-router", () => ({ useSegments: () => world.segments }));
vi.mock("@/core/chat/first-frame", () => ({
  firstFrame: {
    send: (event: unknown) => void world.sent.push(event),
    heldMs: () => world.held,
    onReveal: (listener: (by: string) => void) => {
      world.revealListeners.push(listener);
      return () => {};
    },
  },
}));
vi.mock("@/core/diagnostics/app-log", () => ({ appLog: { record: (event: string, fields: unknown) => void world.records.push({ event, fields }) } }));
vi.mock("@/core/diagnostics/route-pattern", () => ({ currentScreen: () => world.screen }));

import { filePathOf } from "../../test-support/file-path";
import { recordReveal, useLaunchPlace } from "./use-launch-place.ts";

// the app's tests have no Node types: the one call this makes, typed here (as layout-source.guard.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };

/** One render of the root layout's hook with these segments, and its effects as React would run them (every one on the first render, then those whose deps changed). */
let previous: Map<number, readonly unknown[]>;
function render(segments: string[], started = true) {
  world.segments = segments;
  world.effects = [];
  // biome-ignore lint/correctness/useHookAtTopLevel: the test's own stand-in for a render, with React's hooks mocked
  useLaunchPlace(started);
  world.effects.forEach((effect, index) => {
    const before = previous.get(index);
    if (before === undefined || effect.deps.length !== before.length || effect.deps.some((dep, i) => dep !== before[i])) effect.run();
    previous.set(index, effect.deps);
  });
}

beforeEach(() => {
  previous = new Map();
  world.sent = [];
  world.revealListeners = [];
  world.records = [];
  world.logs = [];
  world.screen = undefined;
  world.os = "android";
  world.held = 0;
  vi.spyOn(console, "log").mockImplementation((line?: unknown) => void world.logs.push(String(line)));
});

describe("the root layout's launch-screen wiring", () => {
  it("sends no away on a plain launch: the entry route, then the app with no tab yet, then the chat", () => {
    render([]);
    render(["(app)"]);
    render(["(app)", "chat"]);
    render(["(app)", "chat"]);
    expect(world.sent).toEqual([]);
  });

  it("sends away once on a cold link to the Hub, with the entry route before it", () => {
    render([]);
    render(["(app)", "hub", "page"]);
    render(["(app)", "hub", "page"]);
    expect(world.sent).toEqual([{ kind: "away" }]);
  });

  it("iOS order: the link's route is known at the first render, with the session still being read: no away until the routes are rendered", () => {
    render(["(app)", "hub", "page"], false);
    render(["(app)", "hub", "page"], false);
    expect(world.sent).toEqual([]);
    // the session was read: the stack draws the Hub in this commit, and the cover may go with it
    render(["(app)", "hub", "page"], true);
    expect(world.sent).toEqual([{ kind: "away" }]);
  });

  it("iOS order, plain launch: the chat's route known early and not started sends nothing, and nothing once started", () => {
    render(["(app)", "chat"], false);
    render(["(app)", "chat"], true);
    expect(world.sent).toEqual([]);
  });

  it("sends nothing and writes nothing on the web, where no hold ever began", () => {
    world.os = "web";
    render(["(app)", "hub"]);
    world.revealListeners[0]?.("away");
    expect(world.sent).toEqual([]);
    expect(world.revealListeners).toEqual([]);
    expect(world.records).toEqual([]);
  });

  it("sends away on a link to Feed and to Drive, and again for a later move off the chat", () => {
    render(["(app)", "feed"]);
    expect(world.sent).toEqual([{ kind: "away" }]);
    render(["(app)", "drive"]);
    expect(world.sent).toEqual([{ kind: "away" }]);
    render(["(app)", "chat"]);
    render(["(app)", "hub"]);
    expect(world.sent).toEqual([{ kind: "away" }, { kind: "away" }]);
  });

  it("writes down why the launch screen left, and on which screen", () => {
    render([]);
    world.screen = "hub.page";
    world.held = 1234.6;
    world.revealListeners[0]?.("away");
    // the hold's own length, not the device's clock
    expect(world.records).toEqual([{ event: "launch.cover", fields: { by: "away", route: "hub.page", ms: 1235 } }]);
    expect(world.logs[0]).toBe("SYLO_LAUNCH reveal away hub.page 1235");
  });

  it("writes the hard cap down as a warning of its own, naming the route", () => {
    recordReveal("stuck", "task._id_", 8012);
    expect(world.records).toEqual([{ event: "launch.cover_stuck", fields: { by: "stuck", route: "task._id_", ms: 8012 } }]);
    recordReveal("capped", "chat", 2600);
    expect(world.records[1]?.event).toBe("launch.cover");
  });
});

describe("the root layout", () => {
  const layout = fs.readFileSync(filePathOf(new URL("../app/_layout.tsx", import.meta.url)), "utf8");
  // comments are not code: a call that is only written about must not satisfy the guard
  const code = layout.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  it("calls the hook with `started`, and reads no navigation state for it (from the root layout that state is the slot's, wrapped in __root)", () => {
    expect(code).toMatch(/\buseLaunchPlace\(started\)/);
    expect(code).not.toMatch(/useRootNavigationState/);
  });
});
