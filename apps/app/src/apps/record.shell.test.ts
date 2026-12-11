// The first frame of the bar draws the last run's order (core/cache/shell-snapshot.ts) until the sync has brought the person's own record, and that order is
// only drawn: nothing is sent from it and no change is worked out from it (apps/record.ts `writeTarget` refuses every one before the record has come in).
import { DEFAULT_APPS } from "@sylo/protocol/client/apps";
import { beforeEach, describe, expect, test, vi } from "vitest";

const world = vi.hoisted(() => ({
  setApps: undefined as unknown as ReturnType<typeof import("vitest").vi.fn>,
  hasSynced: false,
  isSyncHeld: false,
  takesApps: true,
  refuses: undefined as "device_required" | undefined,
  view: undefined as { apps?: { app: string; place: "tab" | "sidebar" | "hidden" }[]; saved: string[] } | undefined,
  kept: undefined as { app: string; place: "tab" | "sidebar" | "hidden" }[] | undefined,
}));
world.setApps = vi.fn();

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    useCallback: (fn: unknown) => fn,
    useMemo: (fn: () => unknown) => fn(),
    useEffect: () => undefined,
    useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
    useRef: (current: unknown) => ({ current }),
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
vi.mock("@/session/session", () => ({
  useSession: (select: (s: { chat: unknown }) => unknown) =>
    select({
      chat: {
        get takesApps() {
          return world.takesApps;
        },
        subscribe: () => () => undefined,
        getSnapshot: () => ({ hasSynced: world.hasSynced, isSyncHeld: world.isSyncHeld }),
        setApps: world.setApps,
        refusesApps: () => world.refuses,
      },
    }),
}));
vi.mock("@/nav/use-dock", () => ({ useDock: () => ({ room: 5, draws: 5 }) }));
vi.mock("@/core/chat/use-chat", () => ({ useAppsView: () => world.view, useHubStatus: () => undefined }));
vi.mock("@/state/shell", () => ({ shell: { entries: () => world.kept, subscribe: () => () => undefined } }));

import { useAppsRecord, useLocalPlaces } from "./record";

// the person moved Feed out of the bar and Ideas up: an order the build's defaults do not have
const CUSTOM = [
  { app: "chat", place: "tab" as const },
  { app: "ideas", place: "tab" as const },
  { app: "tasks", place: "tab" as const },
  { app: "mepedia", place: "tab" as const },
  { app: "feed", place: "sidebar" as const },
  { app: "library", place: "sidebar" as const },
];
const ids = (apps: readonly { id: string }[]) => apps.map((app) => app.id);

beforeEach(() => {
  world.setApps.mockClear();
  world.hasSynced = false;
  world.isSyncHeld = false;
  world.takesApps = true;
  world.refuses = undefined;
  world.view = undefined;
  world.kept = CUSTOM;
  // this device has met a Sylo that keeps the record (so it shows the session's, not its own places)
  useLocalPlaces.getState().setModern();
});

describe("before the sync", () => {
  test("the bar draws the last run's order, not the build's defaults", () => {
    const record = useAppsRecord();
    expect(ids(record.tab)).toEqual(["chat", "ideas", "tasks", "mepedia"]);
    expect(ids(record.sidebar)).toEqual(["feed", "library"]);
    expect(ids(record.tab)).not.toEqual(ids(useDefaults()));
    expect(record.live).toBe(false);
  });

  test("with no snapshot it draws the defaults, as it always did", () => {
    world.kept = undefined;
    expect(ids(useAppsRecord().tab)).toEqual(ids(useDefaults()));
  });

  test("nothing is sent from it and no change is taken: pin, move, place, add, uninstall and replace are refused", () => {
    const record = useAppsRecord();
    expect(record.ready).toBe(false);
    expect(record.pin("feed")).toBe(false);
    expect(record.keep("feed")).toBe(false);
    expect(record.move("mepedia", 1)).toBe(false);
    expect(record.place("mepedia", "hidden")).toBe(false);
    expect(record.add("remote")).toBe(false);
    expect(record.uninstall("remote")).toBe(false);
    expect(record.replace(CUSTOM.slice().reverse())).toBe(false);
    expect(record.refreshHub("some-hub-app", "d".repeat(64))).toBe(false);
    expect(world.setApps).not.toHaveBeenCalled();
  });

  test("a record the session already holds wins over the snapshot", () => {
    world.view = { apps: [...DEFAULT_APPS], saved: [] };
    expect(ids(useAppsRecord().tab)).toEqual(ids(useDefaults()));
  });
});

describe("after the sync", () => {
  test("the person's own record is drawn and is live; the snapshot is not", () => {
    world.hasSynced = true;
    world.view = {
      apps: [
        { app: "chat", place: "tab" },
        { app: "feed", place: "tab" },
        { app: "tasks", place: "tab" },
        { app: "ideas", place: "sidebar" },
        { app: "mepedia", place: "sidebar" },
        { app: "library", place: "sidebar" },
      ],
      saved: [],
    };
    const record = useAppsRecord();
    expect(ids(record.tab)).toEqual(["chat", "feed", "tasks"]);
    expect(record.ready).toBe(true);
    expect(record.live).toBe(true);
  });

  test("a change is taken once the record has come in", () => {
    world.hasSynced = true;
    world.view = { apps: [...CUSTOM], saved: [] };
    expect(useAppsRecord().move("mepedia", 1)).toBe(true);
    expect(world.setApps).toHaveBeenCalledTimes(1);
  });

  test("a synced session whose Sylo holds no record yet is not live: the defaults are not kept for the next launch", () => {
    world.hasSynced = true;
    world.view = { saved: [] };
    expect(useAppsRecord().live).toBe(false);
  });

  test("but it is empty: the sync read that there is no record, so the next launch draws the build's own order and still keeps the badges", () => {
    world.hasSynced = true;
    world.view = { saved: [] };
    const record = useAppsRecord();
    expect(record.empty).toBe(true);
    expect(ids(record.tab)).toEqual(ids(useDefaults()));
  });

  test("a sync held for keys (a sealed Sylo's) read nothing: neither live nor empty, whatever the last run left stands", () => {
    world.hasSynced = true;
    world.isSyncHeld = true;
    world.view = undefined;
    const record = useAppsRecord();
    expect(record.live).toBe(false);
    expect(record.empty).toBe(false);
  });

  test("before the sync it is not empty, and with a record it is not empty either", () => {
    expect(useAppsRecord().empty).toBe(false);
    world.hasSynced = true;
    world.view = { apps: [...CUSTOM], saved: [] };
    expect(useAppsRecord().empty).toBe(false);
  });
});

function useDefaults() {
  world.kept = undefined;
  const defaults = useAppsRecord().tab;
  world.kept = CUSTOM;
  return defaults;
}

describe("a write the connection refuses", () => {
  test("is not a taken change: add returns false and nothing is handed to the session; one it takes is written once", () => {
    world.hasSynced = true;
    world.view = { apps: [...DEFAULT_APPS], saved: [] };
    world.refuses = "device_required";
    const barred = useAppsRecord();
    expect(barred.bar("remote")).toBe("device_required");
    expect(barred.add("remote")).toBe(false);
    expect(barred.keep("remote")).toBe(false);
    expect(world.setApps).not.toHaveBeenCalled();
    world.refuses = undefined;
    const open = useAppsRecord();
    expect(open.bar("music")).toBeUndefined();
    expect(open.add("music")).toBe(true);
    expect(world.setApps).toHaveBeenCalledTimes(1);
  });
});
