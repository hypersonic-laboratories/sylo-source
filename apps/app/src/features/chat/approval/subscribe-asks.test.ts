// The one subscription the dots, the badge and "Needs you" share: made once per chat, and it hears browser tasks that start after it subscribed.
import { describe, expect, it, vi } from "vitest";

const live = vi.hoisted(() => ({ tasks: undefined as { subscribe: (l: () => void) => () => void } | undefined, link: new Set<() => void>() }));

// the app's native modules sit behind these; only the subscription is under test
vi.mock("@/session/session", () => ({ useSession: Object.assign(() => undefined, { getState: () => ({}) }) }));
vi.mock("@/features/sidechats/store", () => ({ useSideChats: Object.assign(() => null, { getState: () => ({ current: null }) }) }));
vi.mock("../../things/run-link", () => ({ useRuns: { subscribe: () => () => {}, getState: () => ({ book: { going: [], ended: [] } }) } }));
vi.mock("../browser/live/handoffs", () => ({ handoffsNow: () => [] }));
vi.mock("../browser/live/use-task", () => ({ browserTasksNow: () => live.tasks }));
vi.mock("../browser/live/live", () => ({
  onBrowserLinked: (listener: () => void) => {
    live.link.add(listener);
    return () => live.link.delete(listener);
  },
}));

import type { ChatStore } from "@/core/chat/store";
import { subscribeAsks } from "./source";

function tasksOf() {
  const listeners = new Set<() => void>();
  return { subscribe: (l: () => void) => (listeners.add(l), () => listeners.delete(l)), listeners };
}

describe("subscribeAsks", () => {
  const chat = { subscribe: () => () => {} } as unknown as ChatStore;

  it("is one function per chat, so a hook does not resubscribe each render", () => {
    expect(subscribeAsks(chat)).toBe(subscribeAsks(chat));
    expect(subscribeAsks(undefined)).toBe(subscribeAsks(undefined));
  });

  it("hears the tasks of a chat linked after it subscribed, and lets go of them", () => {
    live.tasks = undefined;
    const heard = vi.fn();
    const stop = subscribeAsks(chat)(heard);
    const later = tasksOf();
    live.tasks = later;
    for (const link of live.link) link();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(later.listeners.size).toBe(1);
    for (const l of later.listeners) l();
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
    expect(later.listeners.size).toBe(0);
    expect(live.link.size).toBe(0);
  });
});
