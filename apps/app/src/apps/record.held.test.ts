// The record's list of apps is one array for one record: the bar, the sidebar's apps and every screen that reads a placement are drawn from it, and a
// connection's steps (closed, welcomed, synced) each read the same record again.
import { DEFAULT_APPS } from "@sylo/protocol/client/apps";
import { describe, expect, test, vi } from "vitest";

const store = vi.hoisted(() => ({
  takesApps: true,
  subscribe: () => () => undefined,
  getSnapshot: () => ({ hasSynced: true }),
  setApps: () => undefined,
  refusesApps: () => undefined,
}));
// One ref for the life of the file stands for one mounted reader: the hook's body is called once per "draw", with no screen to hold its state.
const refs = vi.hoisted(() => ({ made: [] as { current: unknown }[], at: 0 }));

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    useCallback: (fn: unknown) => fn,
    useMemo: (fn: () => unknown) => fn(),
    useEffect: () => undefined,
    useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
    useRef: (current: unknown) => {
      refs.made[refs.at] ??= { current };
      const ref = refs.made[refs.at] as { current: unknown };
      refs.at += 1;
      return ref;
    },
  };
});
vi.mock("zustand", () => ({
  create: () => (init: (set: (patch: object) => void) => object) => {
    let state: object = {};
    state = init((patch) => {
      state = { ...state, ...patch };
    });
    return Object.assign((select: (s: object) => unknown) => select(state), {
      getState: () => state,
      setState: (patch: object) => void (state = { ...state, ...patch }),
      subscribe: () => () => undefined,
    });
  },
}));
vi.mock("@/state/storage", () => ({ zustandStorage: undefined }));
vi.mock("zustand/middleware", () => ({ persist: (init: unknown) => init }));
vi.mock("@/session/session", () => ({ useSession: (select: (s: { chat: unknown }) => unknown) => select({ chat: store }) }));
vi.mock("@/nav/use-dock", () => ({ useDock: () => ({ room: 5, draws: 5 }) }));
vi.mock("@/core/chat/use-chat", () => ({ useAppsView: () => ({ apps: DEFAULT_APPS, saved: [] }), useHubStatus: () => undefined }));

import { sameEntries, useAppsRecord } from "./record";

/** One draw of the one mounted reader: named as a hook, since it calls one, though here the hooks are the stand-ins above. */
function useDraw() {
  refs.at = 0;
  return useAppsRecord();
}

describe("the record's list of apps", () => {
  test("is the same array across a connection's close and its welcome, which read the same record", () => {
    store.takesApps = true;
    const open = useDraw().entries;
    store.takesApps = false;
    const closed = useDraw().entries;
    store.takesApps = true;
    const back = useDraw().entries;
    expect(closed).toBe(open);
    expect(back).toBe(open);
  });

  test("is held by what it says: the same apps in the same places and order", () => {
    const held = DEFAULT_APPS.map((entry) => ({ ...entry }));
    expect(
      sameEntries(
        held,
        DEFAULT_APPS.map((entry) => ({ ...entry })),
      ),
    ).toBe(held);
    const moved = [...held.slice(1), held[0] as (typeof held)[number]];
    expect(sameEntries(held, moved)).toBe(moved);
    const placed = held.map((entry, i) => (i === 1 ? { ...entry, place: "sidebar" as const } : entry));
    expect(sameEntries(held, placed)).toBe(placed);
  });
});
