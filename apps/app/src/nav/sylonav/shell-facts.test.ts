// The badges the bar draws on its first frame, and when they stop being the last run's (nav/sylonav/shell-facts.ts): the hooks run in place, a render at a time.
import { beforeEach, describe, expect, test, vi } from "vitest";

const world = vi.hoisted(() => ({
  runs: { hasSynced: false, isSealed: false },
  chat: { drewSynced: false },
  kept: undefined as { chat: string | null; tasks: string | null; dot: boolean } | undefined,
  refs: [] as { current: unknown }[],
  at: 0,
  kept_apps: [] as unknown[],
  keptBadges: [] as unknown[],
}));

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    useMemo: (fn: () => unknown) => fn(),
    useEffect: () => undefined,
    useRef: (initial: unknown) => {
      world.refs[world.at] ??= { current: initial };
      return world.refs[world.at++];
    },
    useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
  };
});
vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) } }));
vi.mock("@/features/chat/store", () => ({ useChat: (select: (s: typeof world.chat) => unknown) => select(world.chat) }));
vi.mock("@/features/things/run-link", () => ({ useRuns: (select: (s: typeof world.runs) => unknown) => select(world.runs) }));
vi.mock("@/state/shell", () => ({
  shell: {
    badges: () => world.kept,
    subscribe: () => () => undefined,
    keepApps: (entries: unknown) => world.kept_apps.push(entries),
    keepBadges: (badges: unknown) => world.keptBadges.push(badges),
    flush: () => undefined,
  },
}));

import { useShownBadges } from "./shell-facts";

/** One render of the hook, with the refs it holds kept from the render before, as React keeps them. */
function render(live: { chat: string | null; tasks: string | null; dot: boolean }) {
  world.at = 0;
  // biome-ignore lint/correctness/useHookAtTopLevel: the hooks run in place here, with React's own stood in (above), as the other hook tests do
  return useShownBadges(live);
}

const NONE = { chat: null, tasks: null, dot: false };

beforeEach(() => {
  world.runs = { hasSynced: false, isSealed: false };
  world.chat = { drewSynced: false };
  world.kept = { chat: null, tasks: "2", dot: true };
  world.refs = [];
});

describe("the bar's badges", () => {
  test("the first frame draws the Tasks badge and the dot the last run left, with nothing live yet", () => {
    expect(render(NONE)).toEqual({ chat: null, tasks: "2", dot: true });
  });

  test("when the sync names the same two runs the badge is the same value, so nothing in the bar changes or re-mounts", () => {
    const first = render(NONE);
    world.runs = { hasSynced: true, isSealed: false };
    world.chat = { drewSynced: true };
    const after = render({ chat: null, tasks: "2", dot: true });
    expect(after).toEqual(first);
    expect(after.tasks).toBe(first.tasks);
  });

  test("when the sync names different runs the badge changes to theirs, once", () => {
    render(NONE);
    world.runs = { hasSynced: true, isSealed: false };
    world.chat = { drewSynced: true };
    expect(render({ chat: null, tasks: "1", dot: false })).toEqual({ chat: null, tasks: "1", dot: false });
  });

  test("when the sync names none the badge goes: a synced session never shows what the last run left", () => {
    render(NONE);
    world.runs = { hasSynced: true, isSealed: false };
    world.chat = { drewSynced: true };
    expect(render(NONE)).toEqual(NONE);
  });

  test("a connection that drops after the sync does not bring the last run's badge back", () => {
    render(NONE);
    world.runs = { hasSynced: true, isSealed: false };
    world.chat = { drewSynced: true };
    render(NONE);
    world.runs = { hasSynced: false, isSealed: false };
    expect(render(NONE)).toEqual(NONE);
  });

  test("a sealed Sylo's sync that read nothing is not a sync: the last run's badges stay", () => {
    world.runs = { hasSynced: true, isSealed: true };
    expect(render(NONE)).toEqual({ chat: null, tasks: "2", dot: true });
  });

  test("the sync is in and the run book names the tasks, but the chat has not drawn it yet: the last run's badges stay whole, the live ones counting up or missing change nothing", () => {
    render(NONE);
    world.runs = { hasSynced: true, isSealed: false };
    // the Chat tab's count reads none while the first sync's draw is held, and the tasks may be named a few at a time
    expect(render({ chat: null, tasks: "1", dot: false })).toEqual({ chat: null, tasks: "2", dot: true });
    expect(render({ chat: null, tasks: "2", dot: false })).toEqual({ chat: null, tasks: "2", dot: true });
    // drawn: the live badges, once
    world.chat = { drewSynced: true };
    expect(render({ chat: "2", tasks: "6", dot: false })).toEqual({ chat: "2", tasks: "6", dot: false });
  });

  test("a restored chat is not a draw of the sync: drewSynced stays false until the sync's own snapshot is drawn", () => {
    world.runs = { hasSynced: false, isSealed: false };
    world.chat = { drewSynced: false };
    expect(render({ chat: "5", tasks: null, dot: false })).toEqual({ chat: null, tasks: "2", dot: true });
  });

  test("with nothing kept the live badges are drawn as they are", () => {
    world.kept = undefined;
    expect(render({ chat: "1", tasks: null, dot: false })).toEqual({ chat: "1", tasks: null, dot: false });
  });
});
