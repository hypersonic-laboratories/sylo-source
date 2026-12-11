// The wiring from "Add" on a Hub tool app to the session (the apps spec, rule 21): `addHub` sends the record's change with the hash of the manifest the
// person was shown, `shown`, so the person's Sylo grants from it. A change without it holds the app with nothing granted, so this wiring must not lose it.
import { DEFAULT_APPS } from "@sylo/protocol/client/apps";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const setApps = vi.fn();
const store = {
  takesApps: true,
  subscribe: () => () => undefined,
  getSnapshot: () => ({ hasSynced: true }),
  setApps,
  // nothing here is a limit the session refuses; the record asks before it sends
  refusesApps: () => undefined,
};

// The hooks run once, in place: this is a call to the hook's body, with no screen to hold state.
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
// The device's own places is a zustand store; a plain one with the same shape stands in for it.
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
// the window's dock is a phone's bar here (nav/use-dock.ts reads the window, which this test has none of)
vi.mock("@/nav/use-dock", () => ({ useDock: () => ({ room: 5, draws: 5 }) }));
vi.mock("@/core/chat/use-chat", () => ({ useAppsView: () => ({ apps: DEFAULT_APPS, saved: [] }), useHubStatus: () => undefined }));

import { useAppsRecord } from "./record";

const HASH = "d".repeat(64);

describe("adding a Hub tool app from the record", () => {
  beforeEach(() => setApps.mockClear());

  test("sends the app with the hash of the manifest the person was shown", () => {
    const record = useAppsRecord();
    expect(record.ready).toBe(true);
    expect(record.addHub("meeting-notes", HASH)).toBe(true);
    expect(setApps).toHaveBeenCalledTimes(1);
    const sent = setApps.mock.calls[0]?.[0] as { apps: { app: string }[]; shown?: Record<string, string> };
    expect(sent.apps.some((entry) => entry.app === "meeting-notes")).toBe(true);
    expect(sent.shown).toEqual({ "meeting-notes": HASH });
  });

  test("updates an app already added by sending the same apps with the new hash, a change that otherwise changes nothing", () => {
    const record = useAppsRecord();
    expect(record.refreshHub("meeting-notes", HASH)).toBe(true);
    const sent = setApps.mock.calls[0]?.[0] as { apps: { app: string }[]; shown?: Record<string, string> };
    expect(sent.apps.map((entry) => entry.app)).toEqual(DEFAULT_APPS.map((entry) => entry.app));
    expect(sent.shown).toEqual({ "meeting-notes": HASH });
  });
});

describe("whether the record is the person's own word", () => {
  const was = { getSnapshot: store.getSnapshot, takesApps: store.takesApps };
  afterEach(() => {
    store.getSnapshot = was.getSnapshot;
    store.takesApps = was.takesApps;
  });

  test("a device that has met no Sylo yet is not ready until the first sync: its defaults say nothing is added", () => {
    store.takesApps = false;
    store.getSnapshot = () => ({ hasSynced: false });
    const before = useAppsRecord();
    store.getSnapshot = () => ({ hasSynced: true });
    const after = useAppsRecord();
    expect([before.ready, after.ready]).toEqual([false, true]);
  });
});
