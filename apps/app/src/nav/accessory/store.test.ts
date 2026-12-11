// What floats over a list: Tasks says what is going and what is done in its own rows, so the capsule leaves Working and News to it there.
import { afterEach, describe, expect, it, vi } from "vitest";

import { NEWS_MS, NEWS_MS_VO } from "./resting";

const screenReader = vi.hoisted(() => ({ on: false }));
const goToNeed = vi.hoisted(() => vi.fn());

// the store's imports reach the whole app (native modules among them): only the pure derivation and the News timer are under test
vi.mock("expo-router", () => ({ router: {} }));
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => {} }));
vi.mock("@/design", () => ({ haptic: () => {} }));
vi.mock("@/design/useReducedMotion", () => ({ isScreenReaderOn: () => screenReader.on }));
vi.mock("@/features/chat/approval/source", () => ({ subscribeAsks: () => () => () => {}, useApprovalsChat: () => ({}), useAsksOutside: () => null }));
// the browser tasks' hand-overs live behind the app's native modules: the badge reads them as a list of facts
vi.mock("@/features/chat/browser/live/handoffs", () => ({ handoffsNow: () => [] }));
// the real words for a chat that asks away from the one on screen (pure)
vi.mock("@/features/chat/approval/live", async () => await import("../../features/chat/approval/live.ts"));
vi.mock("@/features/chat/store", () => ({ turnNeedsYou: () => false, useChat: { getState: () => ({}), subscribe: () => () => {} } }));
// the real finder (pure), under the app's alias; going to the card is the app's navigation, which these tests do not run
vi.mock("@/features/chat/need-find", async () => await import("../../features/chat/need-find.ts"));
vi.mock("@/features/chat/needs", () => ({ goToNeed: (...args: unknown[]) => goToNeed(...args) }));
vi.mock("@/features/sidechats/store", () => ({ settleSeen: () => {}, useSideChats: { getState: () => ({}), subscribe: () => () => {} } }));
vi.mock("@/features/things/in-flight", () => ({ useTasksInFlight: () => 0 }));
vi.mock("@/presence", () => ({
  moodFor: () => "idle",
  snapshotForMood: () => ({}),
  unlockPod: () => {},
  usePresence: Object.assign(() => ({}), { getState: () => ({ snapshot: { agentName: "Sylo" }, setSnapshot: () => {} }), subscribe: () => () => {} }),
}));
vi.mock("@/state/onboarding", () => ({
  UNNAMED: "Sylo",
  useOnboarding: Object.assign(() => ({}), { getState: () => ({ agentName: "Sylo" }), subscribe: () => () => {} }),
}));

import { askFacts } from "../../core/chat/asks.fixtures.ts";
import { asksOf, elsewhereOf } from "../../core/chat/asks-by-chat.ts";
import { deriveAccessory, pressAccessory, useShell } from "./store";

vi.stubGlobal("__DEV__", false);

const turn = { kind: "assistant", id: "t1", trigger: "user", phase: "writing", steps: [], cards: [] } as never;
const inputs: Parameters<typeof deriveAccessory>[0] = {
  name: "Sylo",
  mood: "working",
  items: [turn],
  activeTurnId: "t1",
  undo: null,
  news: null,
  dev: undefined,
};
const news = { label: "Done: a new reply in Chat", turnId: "t1" };

describe("the capsule on Tasks", () => {
  it("says Working on every tab but Tasks", () => {
    expect(deriveAccessory({ ...inputs, tab: "chat" }).kind).toBe("working");
    expect(deriveAccessory({ ...inputs, tab: "things" }).kind).toBe("idle");
  });

  it("lets a running task's steps show over a browser that was only offered, or has closed (never Needs you)", () => {
    const offered = {
      kind: "assistant",
      id: "b1",
      trigger: "task",
      phase: "done",
      steps: [],
      cards: [],
      requests: [{ request: { kind: "handoff", id: "r1", reason: "x", opened: true, site: { domain: "google.com" } }, answer: undefined }],
    } as never;
    const closed = {
      kind: "assistant",
      id: "b2",
      trigger: "task",
      phase: "done",
      steps: [],
      cards: [],
      browser: { closedAt: 1 },
      requests: [{ request: { kind: "handoff", id: "r2", reason: "x", site: { domain: "x-kom.pl" } }, answer: undefined }],
    } as never;
    expect(deriveAccessory({ ...inputs, items: [offered, closed, turn], tab: "chat" }).kind).toBe("working");
  });

  it("says News on every tab but Tasks", () => {
    const base: Parameters<typeof deriveAccessory>[0] = { ...inputs, items: [], activeTurnId: null, mood: "idle", news };
    expect(deriveAccessory({ ...base, tab: "feed" }).kind).toBe("news");
    expect(deriveAccessory({ ...base, tab: "things" }).kind).toBe("idle");
  });

  it("still says what the person must know or can undo, on Tasks too", () => {
    const sealed = deriveAccessory({ ...inputs, items: [], activeTurnId: null, mood: "sealed", tab: "things" });
    expect(sealed.kind).toBe("presence");
    const undo = { id: 1, label: "Moved", run: () => {} } as never;
    expect(deriveAccessory({ ...inputs, items: [], activeTurnId: null, undo, tab: "things" }).kind).toBe("undo");
  });
});

describe("News", () => {
  afterEach(() => {
    useShell.getState().setNews(null);
    vi.useRealTimers();
    screenReader.on = false;
  });

  it("lets go by itself after NEWS_MS, and a newer News restarts the wait", () => {
    vi.useFakeTimers();
    useShell.getState().setNews(news);
    vi.advanceTimersByTime(NEWS_MS - 1);
    expect(useShell.getState().news).toBe(news);
    const newer = { label: "Done: 2 options to compare", turnId: "t2" };
    useShell.getState().setNews(newer);
    vi.advanceTimersByTime(NEWS_MS - 1);
    expect(useShell.getState().news).toBe(newer);
    vi.advanceTimersByTime(2);
    expect(useShell.getState().news).toBeNull();
  });

  it("waits as long as Undo does when a screen reader is on", () => {
    vi.useFakeTimers();
    screenReader.on = true;
    useShell.getState().setNews(news);
    vi.advanceTimersByTime(NEWS_MS + 1);
    expect(useShell.getState().news).toBe(news);
    vi.advanceTimersByTime(NEWS_MS_VO);
    expect(useShell.getState().news).toBeNull();
  });
});

// ───────────────────────────────────────── Needs you: the oldest ask, named, and a tap that goes to it

const waiting = (id: string, requests: unknown[]) =>
  ({ kind: "assistant", id, trigger: "message", phase: "done", steps: [], requests: requests as never }) as never;
const handoff = { kind: "handoff", id: "handover-1", reason: "Take control for the next step on justworks.com.", site: { domain: "justworks.com" } };
const choice = { kind: "choice", id: "q-1", question: "Which one?", options: [] };

describe("Needs you", () => {
  const base: Parameters<typeof deriveAccessory>[0] = { ...inputs, activeTurnId: null, mood: "needsYou", tab: "feed" };

  it("names a hand-over by its site, not just 'for a moment'", () => {
    const view = deriveAccessory({ ...base, items: [waiting("t1", [{ request: handoff, at: 1 }])] });
    expect(view.kind).toBe("needs");
    expect(view.line).toBe("Sylo needs you on justworks.com");
    expect(view.a11yHint).toBe("Goes to it in Chat");
  });

  it("is about the oldest ask, not the newest", () => {
    const view = deriveAccessory({ ...base, items: [waiting("t1", [{ request: handoff, at: 1 }]), waiting("t2", [{ request: choice, at: 2 }])] });
    expect(view.line).toContain("justworks.com");
  });

  it("is not drawn for an ask that was answered (Not now clears it)", () => {
    const answered = [{ request: handoff, at: 1, answer: { outcome: "declined", at: 2 } }];
    expect(deriveAccessory({ ...base, items: [waiting("t1", answered)] }).kind).not.toBe("needs");
  });

  it("is never drawn when the mood alone says so: it needs an ask in the chat", () => {
    expect(deriveAccessory({ ...base, items: [] }).kind).not.toBe("needs");
  });

  it("is drawn off Chat for a question waiting in another chat, named by that chat, and goes there on a tap", () => {
    const view = deriveAccessory({ ...base, items: [], elsewhere: { thread: "side-1", count: 1, title: "Lisbon trip" } });
    expect(view.kind).toBe("needs");
    expect(view.line).toBe("Sylo needs your answer in “Lisbon trip”");
    expect(view.a11yHint).toBe("Opens that chat");
    goToNeed.mockClear();
    useShell.setState({ tab: "feed", guardUntil: 0 });
    pressAccessory(view);
    expect(goToNeed).toHaveBeenCalledWith({ from: "feed" });
  });

  it("leaves a question in another chat to the dock and the sidebar on Chat itself, and an ask on screen first", () => {
    expect(deriveAccessory({ ...base, tab: "chat", items: [], elsewhere: { thread: null, count: 1 } }).kind).not.toBe("needs");
    const here = deriveAccessory({ ...base, items: [waiting("t1", [{ request: handoff, at: 1 }])], elsewhere: { thread: "side-1", count: 1 } });
    expect(here.line).toBe("Sylo needs you on justworks.com");
  });

  it("never covers a running task's steps for an approval already answered: one with its decision on its way is not waiting", () => {
    const running = { ...inputs, items: [turn], activeTurnId: "t1", mood: "working" as const, tab: "feed" as const };
    const approvals = [{ cardId: "a1", thread: "side-1" }];
    // what the chat's own snapshot says: the person declined in side-1 (the decision is on its way) and the main chat is on screen
    const away = (settled: string[]) => elsewhereOf(asksOf(askFacts({ approvals, settled, chats: ["side-1"] }), null), null);
    expect(deriveAccessory({ ...running, elsewhere: away(["a1"]) }).kind).toBe("working");
    // the same approval before it was answered, or once the decision is refused, does ask
    expect(deriveAccessory({ ...running, elsewhere: away([]) }).kind).toBe("needs");
  });

  it("goes to the ask on a tap, from the tab it was pressed on", () => {
    goToNeed.mockClear();
    useShell.setState({ tab: "feed", guardUntil: 0 });
    pressAccessory(deriveAccessory({ ...base, items: [waiting("t1", [{ request: handoff, at: 1 }])] }));
    expect(goToNeed).toHaveBeenCalledWith({ from: "feed" });
  });
});
