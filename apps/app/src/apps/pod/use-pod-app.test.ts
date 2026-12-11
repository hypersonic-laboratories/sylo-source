/** The route's phase for a browser companion (refused every pod app frame) and for a full device, by the hook run once on the server renderer with its effects run after. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { usageFixtureChat } from "./fixture";
import { resetPodFetch } from "./index";
import { heldReach, type PodAppState, type PodChat, stableBy, usePodApp } from "./use-pod-app";

const effects: Array<() => unknown> = [];
const external: { subscribe?: (listener: () => void) => () => void; read?: () => unknown } = {};
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  // records what the hook follows, so a test can change the chat and see what a re-render would read
  useSyncExternalStore: (subscribe: (listener: () => void) => () => void, read: () => unknown) => {
    external.subscribe = subscribe;
    external.read = read;
    return read();
  },
  useEffect: (run: () => unknown) => {
    effects.push(run);
  },
}));

function phaseOf(chat: PodChat): PodAppState {
  let state: PodAppState = { phase: "loading" };
  const Probe = () => {
    state = usePodApp(chat, "usage");
    return null;
  };
  renderToStaticMarkup(createElement(Probe));
  for (const run of effects.splice(0)) run();
  return state;
}

describe("the pod app route's first phase", () => {
  beforeEach(() => resetPodFetch());

  it("says at once that apps open on a phone or computer for a browser companion, and sends no bundle_get", () => {
    const chat = usageFixtureChat();
    const bundleGet = vi.spyOn(chat, "bundleGet");
    const state = phaseOf({
      ...chat,
      bundles: chat.bundles,
      onBundles: chat.onBundles,
      onPodApp: chat.onPodApp,
      bundleGet,
      getSnapshot: () => ({ isCompanion: true }),
    } as PodChat);
    expect(state).toEqual({ phase: "needs_device", title: "Usage" });
    expect(bundleGet).not.toHaveBeenCalled();
  });

  it("treats a browser companion as a device when the welcome named pod_apps_any_client: no needs_device, and the files are asked for", () => {
    const chat = usageFixtureChat();
    const bundleGet = vi.spyOn(chat, "bundleGet");
    const state = phaseOf({
      ...chat,
      bundles: chat.bundles,
      onBundles: chat.onBundles,
      onPodApp: chat.onPodApp,
      bundleGet,
      takesPodAppsAnyClient: true,
      getSnapshot: () => ({ isCompanion: true }),
    } as PodChat);
    expect(state.phase).not.toBe("needs_device");
    expect(bundleGet).toHaveBeenCalledWith("usage");
  });

  it("keeps needs_device for a browser companion whose welcome did not name it (an older edge)", () => {
    const chat = usageFixtureChat();
    const state = phaseOf({
      ...chat,
      bundles: chat.bundles,
      onBundles: chat.onBundles,
      onPodApp: chat.onPodApp,
      takesPodAppsAnyClient: false,
      getSnapshot: () => ({ isCompanion: true }),
    } as PodChat);
    expect(state.phase).toBe("needs_device");
  });

  it("still asks the pod for the files on a full device", () => {
    const chat = usageFixtureChat();
    const bundleGet = vi.spyOn(chat, "bundleGet");
    const state = phaseOf(Object.assign(chat, { getSnapshot: () => ({}) }) as PodChat);
    expect(state.phase).not.toBe("needs_device");
    expect(bundleGet).toHaveBeenCalledWith("usage");
  });

  it("follows the welcome: a companion opened before it arrived leaves needs_device once the chat tells it named pod_apps_any_client", () => {
    const chat = usageFixtureChat();
    const listeners = new Set<() => void>();
    const live = {
      ...chat,
      bundles: chat.bundles,
      onBundles: chat.onBundles,
      onPodApp: chat.onPodApp,
      takesPodAppsAnyClient: false,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getSnapshot: () => ({ isCompanion: true }),
    };
    expect(phaseOf(live as PodChat).phase).toBe("needs_device");
    external.subscribe?.(() => undefined);
    expect(listeners.size).toBe(1);
    expect(external.read?.()).toBe("no");
    live.takesPodAppsAnyClient = true;
    expect(external.read?.()).toBe("yes");
    expect(phaseOf(live as PodChat).phase).not.toBe("needs_device");
  });
});

describe("what the route keeps the same while the registry says the same thing again", () => {
  it("gives back the first object for an equal key, and the new one when the key changes", () => {
    const keep = stableBy<{ hash: string }>();
    const first = { hash: "a" };
    expect(keep({ hash: "a" }, "a")).toEqual(first);
    expect(keep(first, "a")).toBe(keep({ hash: "a" }, "a"));
    const next = { hash: "b" };
    expect(keep(next, "b")).toBe(next);
    expect(keep({ hash: "b" }, "b")).toBe(next);
  });

  it("keeps an app open through a drop and reconnect of a companion that named the capability", () => {
    expect(heldReach("waiting", true)).toBe("yes");
    expect(heldReach("waiting", false)).toBe("waiting");
    expect(heldReach("no", true)).toBe("no");
  });

  it("shows loading, never needs_device, while a companion's connection is reconnecting, and needs_device only once an open one lacks the capability", () => {
    const chat = usageFixtureChat();
    const bundleGet = vi.spyOn(chat, "bundleGet");
    const base = { ...chat, bundles: chat.bundles, onBundles: chat.onBundles, onPodApp: chat.onPodApp, bundleGet, takesPodAppsAnyClient: false };
    expect(phaseOf({ ...base, getSnapshot: () => ({ isCompanion: true, isOpen: false }) } as PodChat)).toEqual({ phase: "loading" });
    expect(bundleGet).not.toHaveBeenCalled();
    expect(phaseOf({ ...base, getSnapshot: () => ({ isCompanion: true, isOpen: true }) } as PodChat).phase).toBe("needs_device");
  });
});

describe("an update of an app from the Hub that waits for the person (capability pod_app_update)", () => {
  beforeEach(() => resetPodFetch());
  const waiting = {
    version: 2,
    adds: [
      { kind: "use", what: "notify" },
      { kind: "reach", what: "https://example.org" },
    ],
  } as const;

  it("opens the update sheet before anything of the app, and Update sends the grant for the waiting version with what the person holds and what it adds", () => {
    const chat = usageFixtureChat();
    const appGrant = vi.spyOn(chat, "appGrant");
    const items = chat.bundles?.items.map((item) => (item.id === "usage" ? { ...item, update: waiting } : item)) ?? [];
    const state = phaseOf({ ...chat, bundles: { type: "bundles", on: true, items }, onBundles: chat.onBundles, onPodApp: chat.onPodApp, appGrant } as PodChat);
    expect(state).toMatchObject({ phase: "update", update: waiting });
    if (state.phase !== "update") throw new Error("not the update sheet");
    state.accept();
    expect(appGrant).toHaveBeenCalledTimes(1);
    expect(appGrant.mock.calls[0]?.[1]).toBe(2);
    expect(appGrant.mock.calls[0]?.[2]).toContain("notify");
  });

  it("opens the installed app when there is nothing waiting", () => {
    expect(phaseOf(usageFixtureChat() as unknown as PodChat).phase).not.toBe("update");
  });
});
