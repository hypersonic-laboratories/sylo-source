import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PRODUCTION_APP_ORIGIN, PRODUCTION_KEY_PAGE, STAGING_APP_ORIGIN } from "@sylo/protocol/deployments";
import { DEV_APP_ORIGIN, DEV_KEY_PAGE } from "@sylo/protocol/deployments-dev";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ADD_SCRIPT, GATE_WORLD, INSTALL_SCRIPT, onScript, REMOVE_SCRIPT } from "../../browser/src/broker/key-gate.ts";
import { refusedOrigins } from "../src/app-origins.ts";
import { DebuggerCdp } from "../src/debugger-cdp.ts";
import { closeOut } from "../src/ending.ts";
import { SELF_ACT_MS, SELF_INPUT_MS } from "../src/ownership.ts";
import { DEFAULT_SETTINGS, type Settings } from "../src/remote-config.ts";
import { type NetworkRule, SYLO_RULE } from "../src/rules.ts";

const event = () => ({ addListener: () => undefined });
// A listener the test calls itself, as the browser would.
const heard = <T extends unknown[]>() => {
  const listeners: ((...args: T) => void)[] = [];
  return {
    addListener: (listener: (...args: T) => void) => void listeners.push(listener),
    call: (...args: T) => {
      for (const each of listeners) {
        each(...args);
      }
    },
  };
};

// Just enough of the browser for the class to start: a store, the listeners it adds, and a record of what it closed and what rules it wrote.
/** The person presses or types in a tab's page: its hand watch notes the time, as a page of Sylo's does for an input the browser marks as the person's. */
function hand(seen: { handNotes: number[] }): void {
  seen.handNotes.push(Date.now());
}

/** The hand watch is on the tab's page: the extension put its script there. */
async function watchOn(seen: { handScripts: { count: number } }): Promise<void> {
  await vi.waitFor(() => expect(seen.handScripts.count).toBeGreaterThan(0));
  for (let tick = 0; tick < 10; tick++) {
    await Promise.resolve();
  }
}

/** The extension has read the hand watch's notes, and what it decided from them is done. */
async function handsRead(seen: { handNotes: number[] }): Promise<void> {
  await vi.waitFor(() => expect(seen.handNotes).toHaveLength(0), { timeout: 3000 });
  for (let tick = 0; tick < 10; tick++) {
    await Promise.resolve();
  }
}

function browser(
  stored: unknown,
  tabs: number[] = [],
  failing: (write: { removeRuleIds?: number[]; addRules?: unknown[] }) => boolean = () => false,
  held?: { readonly method: string; readonly until: Promise<unknown> },
) {
  const closed: number[] = [];
  /** The hand watch's notes in the page, read (and emptied) by the extension. */
  const handNotes: number[] = [];
  /** How many times the hand watch's script was put on a page. */
  const handScripts = { count: 0 };
  const groups: { title?: string; color?: string }[] = [];
  const detached: number[] = [];
  const ruleWrites: { removeRuleIds?: number[]; addRules?: unknown[] }[] = [];
  const onDebugger = heard<[{ tabId?: number; sessionId?: string }, string, Record<string, unknown>]>();
  const onDetach = heard<[{ tabId?: number }, string]>();
  const attached: number[] = [];
  const commands: string[] = [];
  /** The same commands with what they carried, and the windows and tab changes the extension asked Chrome for. */
  const sent: { method: string; params?: Record<string, unknown> }[] = [];
  /** The sessions a command to skip service workers went to (the tab's own is undefined), and what it said. */
  const bypassed: { session: string | undefined; bypass: unknown }[] = [];
  /** The order commands reached Chrome in (a held one included, from the moment it is sent), a pointer event with its type. */
  const arrived: string[] = [];
  const windowsMade: Record<string, unknown>[] = [];
  const tabsMade: Record<string, unknown>[] = [];
  const tabUpdates: { tabId: number; properties: Record<string, unknown> }[] = [];
  /** What `chrome.system.display.getInfo` answers (the person's displays), and what Chrome says their focused window is. */
  const displays: { workArea: { left: number; top: number; width: number; height: number } }[] = [];
  const focusedWindow: { value?: { left: number; top: number; width: number; height: number } } = {};
  /** What the debugger and the rules did, in order (`attach`, `detach`, `rules` with the tabs they cover). */
  const order: string[] = [];
  /** Commands that never answer (a page holding a dialog open), and attaches that fail. */
  const hang = new Set<string>();
  /** Commands Chrome answers only once the promise here is settled (a test sets one to hold a command's answer back), whatever tab they are for. */
  const delays = new Map<string, Promise<unknown>>();
  /** What Chrome answers to chosen commands, by the tab and session they go to (undefined: the usual answer). */
  const answers = new Map<string, (target: { tabId?: number; sessionId?: string }, params?: Record<string, unknown>) => unknown>();
  const failAttach = { times: 0 };
  /** An attach held until the test lets it go on (Chrome slow to attach). */
  const holdAttach: { next: Promise<void> | undefined } = { next: undefined };
  /** Rule writes Chrome rejects, while on. */
  const failRules = { on: false };
  /** What the window gives a tab, in CSS pixels, as the window's front tab reports it, less the 40 px the debugging bar takes (the fit is measured from it). */
  const layout: { value?: { width: number; height: number } } = {};
  const onBounds = heard<[{ id?: number }]>();
  /** What Chrome tells of the person's hand: a tab became the front tab of a window, a window gained the focus. */
  const onActivated = heard<[{ tabId: number; windowId: number }]>();
  /** A tab Chrome says was made, and the tabs the extension put in a tab group. */
  const onCreated = heard<[{ id?: number; windowId: number; openerTabId?: number; active: boolean; groupId: number }]>();
  const grouped: number[] = [];
  const onFocus = heard<[number]>();
  /** The window the person is working in now (Chrome's `focused`), and the tab in front of each window; absent: the tab is in front, in a window that is not focused. */
  const person: { focusedWindow: number | undefined; front: Set<number>; groupOf: Map<number, number> } = {
    focusedWindow: undefined,
    front: new Set(),
    groupOf: new Map(),
  };
  /** Tabs Chrome no longer lists (closed under the extension's feet). */
  const gone = new Set<number>();
  /** Windows Chrome closed without the extension being told: a tab made in one fails, and so does asking for it. */
  const goneWindows = new Set<number>();
  let made = 0;
  let windowIds = 2;
  /** The hand watch's side of the page: its script put on, its world made, its notes read. */
  const handWatch = (method: string, params: Record<string, unknown> | undefined): unknown => {
    if (params?.worldName === "sylo-hand") {
      handScripts.count += method === ADD_SCRIPT ? 1 : 0;
      return method === "Page.createIsolatedWorld" ? { executionContextId: 77 } : undefined;
    }
    return method === "Runtime.evaluate" && String(params?.expression).includes("__syloHands") ? { result: { value: handNotes.splice(0) } } : undefined;
  };
  const answerCommand = async (target: { sessionId?: string }, method: string, params?: Record<string, unknown>): Promise<unknown> => {
    if (method === "Network.setBypassServiceWorker") {
      bypassed.push({ session: target.sessionId, bypass: params?.bypass });
    }
    arrived.push(typeof params?.type === "string" ? `${method} ${params.type}` : method);
    if (held?.method === method) {
      await held.until;
    }
    await delays.get(method);
    commands.push(method);
    sent.push({ method, ...(params === undefined ? {} : { params }) });
    const readyState = method === "Runtime.evaluate" && params?.expression === "document.readyState";
    if (hang.has(method) || (readyState && hang.has("readyState"))) {
      return new Promise(() => undefined);
    }
    return readyState ? { result: { value: "complete" } } : {};
  };
  vi.stubGlobal("chrome", {
    storage: {
      session: { get: async () => ({ owned: stored }), set: async () => undefined },
      local: { get: async () => ({ sites: ["shop.example.com"] }), set: async () => undefined, remove: async () => undefined },
      onChanged: event(),
    },
    debugger: {
      onEvent: onDebugger,
      onDetach,
      attach: async ({ tabId }: { tabId: number }) => {
        if (failAttach.times > 0) {
          failAttach.times -= 1;
          throw new Error("Cannot attach");
        }
        const slow = holdAttach.next;
        if (slow !== undefined) {
          holdAttach.next = undefined;
          await slow;
        }
        order.push("attach");
        attached.push(tabId);
      },
      sendCommand: async (target: { tabId?: number; sessionId?: string }, method: string, params?: Record<string, unknown>) => {
        const answer = await answerCommand(target, method, params);
        return answers.get(method)?.(target, params) ?? handWatch(method, params) ?? answer;
      },
      detach: async ({ tabId }: { tabId: number }) => {
        order.push("detach");
        detached.push(tabId);
      },
      getTargets: async () => tabs.map((tabId) => ({ id: `target-${tabId}`, type: "page", tabId, url: "about:blank", title: "" })),
    },
    tabs: {
      onCreated,
      onUpdated: event(),
      onRemoved: event(),
      onAttached: event(),
      onDetached: event(),
      onActivated,
      remove: async (tabId: number) => void closed.push(tabId),
      group: async ({ tabIds }: { tabIds: number[] }) => {
        grouped.push(...tabIds);
        return 9;
      },
      create: async (properties: Record<string, unknown>) => {
        if (goneWindows.has(Number(properties.windowId))) {
          throw new Error(`No window with id: ${String(properties.windowId)}.`);
        }
        tabsMade.push(properties);
        return { id: tabs[Math.min(made++, tabs.length - 1)], windowId: properties.windowId };
      },
      update: async (tabId: number, properties: Record<string, unknown>) => void tabUpdates.push({ tabId, properties }),
      get: async (tabId: number) => {
        if (gone.has(tabId)) {
          throw new Error(`No tab with id: ${tabId}.`);
        }
        return {
          id: tabId,
          active: person.front.has(tabId),
          windowId: 3,
          groupId: person.groupOf.get(tabId) ?? 9,
          ...(layout.value === undefined ? {} : { width: layout.value.width, height: layout.value.height + 40 }),
        };
      },
      query: async () => [],
    },
    system: { display: { getInfo: async () => displays } },
    tabGroups: { update: async (_group: number, properties: { title?: string; color?: string }) => void groups.push(properties) },
    windows: {
      onRemoved: event(),
      onFocusChanged: onFocus,
      onBoundsChanged: onBounds,
      getLastFocused: async () => focusedWindow.value ?? {},
      get: async (id: number) => {
        if (goneWindows.has(id)) {
          throw new Error(`No window with id: ${id}.`);
        }
        return { id, focused: person.focusedWindow === id };
      },
      create: async (properties: Record<string, unknown>) => {
        windowsMade.push(properties);
        const id = tabs[Math.min(made++, tabs.length - 1)];
        const window = ++windowIds;
        return { id: window, tabs: id === undefined ? [] : [{ id, windowId: window }] };
      },
    },
    declarativeNetRequest: {
      updateSessionRules: async (write: { removeRuleIds?: number[]; addRules?: unknown[] }) => {
        if (failing(write) || failRules.on) {
          throw new Error("rejected");
        }
        ruleWrites.push(write);
        order.push(
          `rules ${JSON.stringify((write.addRules as { condition?: { tabIds?: number[]; resourceTypes?: string[] } }[] | undefined)?.[0]?.condition ?? {})}`,
        );
      },
    },
  });
  return {
    closed,
    handNotes,
    handScripts,
    groups,
    detached,
    ruleWrites,
    tabs,
    onDebugger,
    onDetach,
    attached,
    commands,
    order,
    hang,
    delays,
    answers,
    failAttach,
    holdAttach,
    failRules,
    layout,
    onBounds,
    sent,
    bypassed,
    arrived,
    windowsMade,
    tabsMade,
    tabUpdates,
    displays,
    focusedWindow,
    goneWindows,
    onActivated,
    onCreated,
    onFocus,
    grouped,
    person,
    gone,
  };
}

afterEach(() => vi.unstubAllGlobals());

/** Lets the work a link's end still has to do (each tab is looked at in Chrome before it is closed) run to its end, so none of it reaches the next test's browser. */
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("a worker that starts again", () => {
  it("closes the tabs the one before it left, not only lets go of them: letting go would send out a navigation paused at a gate that is gone", async () => {
    const seen = browser([
      { tabId: 11, windowId: 3, groupId: 9 },
      { tabId: 12, windowId: 3, groupId: 9 },
    ]);
    new DebuggerCdp({ log: () => undefined });
    await vi.waitFor(() => expect(seen.closed.sort()).toEqual([11, 12]));
    expect(seen.detached.sort()).toEqual([11, 12]);
    // The rules from before are cleared.
    expect(seen.ruleWrites.length).toBeGreaterThan(0);
    expect(seen.ruleWrites[0]?.addRules).toEqual([]);
  });

  it("closes every tab it holds and lets go of the debugger when the link ends", async () => {
    const seen = browser([], [21]);
    const cdp = new DebuggerCdp({ log: () => undefined });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    expect(cdp.owns(21)).toBe(true);
    seen.closed.length = 0;
    await cdp.endAll();
    expect(seen.closed).toEqual([21]);
    expect(seen.detached).toContain(21);
    expect(cdp.owns(21)).toBe(false);
  });
});

describe("whether Sylo is working", () => {
  it("is true while it holds a tab, so a self-reload waits, and false once its tabs are gone", async () => {
    browser([], [21]);
    const cdp = new DebuggerCdp({ log: () => undefined });
    expect(cdp.working).toBe(false);
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    expect(cdp.working).toBe(true);
    await cdp.endAll();
    expect(cdp.working).toBe(false);
  });
});

describe("the commands the box's eyes and hands send", () => {
  // The look, the pointer, the history and the extract (browser-box rules 183 to 185, 198 and 200) reach only a tab Sylo made: a session of any other tab, the
  // person's own, is refused before the guard sees it, and nothing of it reaches Chrome.
  it("reach a tab of Sylo's, and are refused for any other before anything reaches Chrome", async () => {
    const seen = browser([], [21]);
    const cdp = new DebuggerCdp({ log: () => undefined, idleDetachMs: 1_000_000 });
    const made = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId: made.targetId, flatten: true });
    const sends: [string, Record<string, unknown>][] = [
      ["Page.reload", {}],
      ["Page.getNavigationHistory", {}],
      ["Page.captureScreenshot", { format: "jpeg" }],
      ["DOM.getNodeForLocation", { x: 20, y: 30 }],
      ["DOMDebugger.getEventListeners", { objectId: "o1" }],
      ["Input.dispatchMouseEvent", { type: "mouseMoved", x: 20, y: 30 }],
    ];
    await cdp.send("Page.reload", {}, { sessionId });
    expect(seen.commands).toContain("Page.reload");
    seen.commands.length = 0;
    for (const [method, params] of sends) {
      await expect(cdp.send(method, params, { sessionId: "tab-99" }), method).rejects.toThrow("not Sylo's tab");
    }
    expect(seen.commands).toEqual([]);
    await cdp.endAll();
  });

  // A view and an upload through a page's own button (the browser-box spec, rule 142) each turn the chooser's interception on and off; Chrome has one
  // switch for the tab, so the upload's off never leaves a watching view with the computer's own file dialog.
  it("turn a tab's chooser interception on with the first who asks and off with the last", async () => {
    const seen = browser([], [21]);
    const cdp = new DebuggerCdp({ log: () => undefined, idleDetachMs: 1_000_000 });
    const made = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId: made.targetId, flatten: true });
    const turns = (): unknown[] => seen.sent.filter((each) => each.method === "Page.setInterceptFileChooserDialog").map((each) => each.params?.enabled);
    await cdp.send("Page.setInterceptFileChooserDialog", { enabled: true }, { sessionId });
    await cdp.send("Page.setInterceptFileChooserDialog", { enabled: true }, { sessionId });
    await cdp.send("Page.setInterceptFileChooserDialog", { enabled: false }, { sessionId });
    expect(turns()).toEqual([true]);
    await cdp.send("Page.setInterceptFileChooserDialog", { enabled: false }, { sessionId });
    expect(turns()).toEqual([true, false]);
    // An on that Chrome refused counts no holder: the next one is sent, not taken as already on.
    seen.hang.add("Page.setInterceptFileChooserDialog");
    await expect(cdp.send("Page.setInterceptFileChooserDialog", { enabled: true }, { sessionId, timeoutMs: 50 })).rejects.toThrow();
    seen.hang.delete("Page.setInterceptFileChooserDialog");
    await cdp.send("Page.setInterceptFileChooserDialog", { enabled: true }, { sessionId });
    expect(turns()).toEqual([true, false, true, true]);
    await cdp.endAll();
  });

  it("count two holders whose ons are out at once: one on reaches Chrome, and one off leaves the other's on", async () => {
    const seen = browser([], [21]);
    const cdp = new DebuggerCdp({ log: () => undefined, idleDetachMs: 1_000_000 });
    const made = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId: made.targetId, flatten: true });
    const turns = (): unknown[] => seen.sent.filter((each) => each.method === "Page.setInterceptFileChooserDialog").map((each) => each.params?.enabled);
    await Promise.all([
      cdp.send("Page.setInterceptFileChooserDialog", { enabled: true }, { sessionId }),
      cdp.send("Page.setInterceptFileChooserDialog", { enabled: true }, { sessionId }),
    ]);
    await cdp.send("Page.setInterceptFileChooserDialog", { enabled: false }, { sessionId });
    expect(turns()).toEqual([true]);
    await cdp.send("Page.setInterceptFileChooserDialog", { enabled: false }, { sessionId });
    expect(turns()).toEqual([true, false]);
    // An on Chrome refuses fails every holder that waited for it, and counts none of them.
    seen.hang.add("Page.setInterceptFileChooserDialog");
    const both = [true, true].map(() => cdp.send("Page.setInterceptFileChooserDialog", { enabled: true }, { sessionId, timeoutMs: 50 }));
    await expect(both[0]).rejects.toThrow();
    await expect(both[1]).rejects.toThrow();
    seen.hang.delete("Page.setInterceptFileChooserDialog");
    await cdp.send("Page.setInterceptFileChooserDialog", { enabled: true }, { sessionId });
    expect(turns()).toEqual([true, false, true, true]);
    await cdp.endAll();
  });

  // What a settle waits on (rule 40) reaches the driver by ids and a request's type: never an address, a header, a body or where a navigation goes.
  it("tell the driver of a tab's requests and asked navigations with ids and a type alone", async () => {
    const seen = browser([], [21]);
    const cdp = new DebuggerCdp({ log: () => undefined, idleDetachMs: 1_000_000 });
    const made = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
    await cdp.send("Target.attachToTarget", { targetId: made.targetId, flatten: true });
    const told: { method: string; params: Record<string, unknown> }[] = [];
    cdp.on((each) => told.push({ method: each.method, params: each.params }));
    const request = { url: "https://shop.example.com/api?token=abc", headers: { cookie: "a=b" }, postData: "card=4242424242424242" };
    seen.onDebugger.call({ tabId: 21 }, "Network.requestWillBeSent", {
      requestId: "r1",
      type: "Fetch",
      frameId: "target-21",
      request,
      // biome-ignore lint/style/useNamingConvention: a DevTools field name
      documentURL: request.url,
    });
    seen.onDebugger.call({ tabId: 21 }, "Network.loadingFinished", { requestId: "r1", encodedDataLength: 120 });
    seen.onDebugger.call({ tabId: 21 }, "Page.frameRequestedNavigation", {
      frameId: "target-21",
      url: "https://shop.example.com/next",
      reason: "formSubmissionPost",
    });
    expect(told.filter((each) => each.method !== "Page.frameStoppedLoading" && !each.method.startsWith("Target."))).toEqual([
      { method: "Network.requestWillBeSent", params: { requestId: "r1", type: "Fetch", frameId: "target-21" } },
      { method: "Network.loadingFinished", params: { requestId: "r1" } },
      { method: "Page.frameRequestedNavigation", params: { frameId: "target-21" } },
    ]);
    await cdp.endAll();
  });
});

describe("the debugger bar being closed", () => {
  it("ends the link, closes what Sylo holds, and lets nothing be made or attached again until the link is made again", async () => {
    const seen = browser([], [31, 32]);
    let cancelled = 0;
    const logs: string[] = [];
    const cdp = new DebuggerCdp({
      log: (_event, fields) => logs.push(JSON.stringify(fields)),
      onCancelled: () => {
        cancelled += 1;
      },
    });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    expect(cdp.owns(31)).toBe(true);
    // Chrome reports the cancel once for each tab it was on.
    seen.onDetach.call({ tabId: 31 }, "canceled_by_user");
    seen.onDetach.call({ tabId: 32 }, "canceled_by_user");
    await vi.waitFor(() => expect(cdp.owns(31)).toBe(false));
    expect(cancelled).toBe(1);
    expect(seen.closed).toContain(31);
    expect(logs.join()).toContain("bar_closed");
    await expect(cdp.send("Target.createTarget", { url: "about:blank", newWindow: true })).rejects.toThrow("bar was closed");
    expect(cdp.owns(32)).toBe(false);
    cdp.resume();
    await expect(cdp.send("Target.createTarget", { url: "about:blank", newWindow: true })).resolves.toBeDefined();
    await settled();
  });

  it("logs how long the bar had been up and how long since a tab opened, as numbers alone: a bar gone within a second of its first showing was closed by Chrome", async () => {
    const seen = browser([], [51]);
    const logs: { event: string; fields: Record<string, unknown> }[] = [];
    const cdp = new DebuggerCdp({ log: (name, fields) => logs.push({ event: name, fields }) });
    const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
    await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    await new Promise((resolve) => setTimeout(resolve, 50));
    seen.onDetach.call({ tabId: 51 }, "canceled_by_user");
    await vi.waitFor(() => expect(cdp.owns(51)).toBe(false));
    const closed = logs.find((line) => line.fields.guard === "bar_closed");
    expect(closed?.event).toBe("box.chrome");
    expect(closed?.fields.barMs).toEqual(expect.any(Number));
    expect(closed?.fields.barMs as number).toBeGreaterThanOrEqual(0);
    expect(closed?.fields.barMs as number).toBeLessThan(1000);
    expect(Object.keys(closed?.fields ?? {}).sort()).toEqual(["barMs", "guard"]);
    expect(logs.some((line) => line.fields.guard === "cancelled_by_person")).toBe(false);
    await settled();
  });

  it("counts a bar from the first attach after none was attached for over five seconds, not from a re-attach of the bar still up", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const seen = browser([], [52, 53]);
      const logs: Record<string, unknown>[] = [];
      const cdp = new DebuggerCdp({ log: (_event, fields) => logs.push(fields) });
      const first = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
      await cdp.send("Target.attachToTarget", { targetId: first.targetId, flatten: true });
      vi.setSystemTime(Date.now() + 20_000);
      const second = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
      await cdp.send("Target.attachToTarget", { targetId: second.targetId, flatten: true });
      vi.setSystemTime(Date.now() + 10_000);
      seen.onDetach.call({ tabId: 52 }, "canceled_by_user");
      await vi.waitFor(() => expect(logs.some((fields) => fields.guard === "bar_closed")).toBe(true));
      // The first tab's attach began the bar; the second tab joined a bar already up, so it did not restart the count.
      expect(logs.find((fields) => fields.guard === "bar_closed")?.barMs).toBe(30_000);
      await vi.waitFor(() => expect(cdp.working).toBe(false));
      await settled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("is not triggered by a tab that closed or a DevTools that took the tab", async () => {
    const seen = browser([], [41]);
    let cancelled = 0;
    const cdp = new DebuggerCdp({
      log: () => undefined,
      onCancelled: () => {
        cancelled += 1;
      },
    });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    seen.onDetach.call({ tabId: 41 }, "target_closed");
    seen.onDetach.call({ tabId: 41 }, "replaced_with_devtools");
    expect(cancelled).toBe(0);
    await expect(cdp.send("Target.createTarget", { url: "about:blank", newWindow: true })).resolves.toBeDefined();
  });
});

describe("the settings the cloud sent", () => {
  const settings = (change: Partial<Settings>): (() => Settings) => {
    return () => ({ ...DEFAULT_SETTINGS, ...change });
  };

  it("name the tab group Sylo works in, and colour it, when it is made", async () => {
    const seen = browser([], [61]);
    const cdp = new DebuggerCdp({ log: () => undefined, settings: settings({ group: { title: "Sylo at work", color: "green" } }) });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    expect(seen.groups).toEqual([{ title: "Sylo at work", color: "green" }]);
  });

  it("with none, name it as this build does", async () => {
    const seen = browser([], [62]);
    const cdp = new DebuggerCdp({ log: () => undefined });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    expect(seen.groups).toEqual([{ title: "Sylo", color: "blue" }]);
  });

  it("forget a window Chrome closed unannounced, and make the next tab in a window of its own rather than fail every call after it", async () => {
    const seen = browser([], [91, 92, 93]);
    const cdp = new DebuggerCdp({ log: () => undefined });
    await cdp.send("Target.createTarget", { url: "about:blank" });
    expect(seen.windowsMade).toHaveLength(1);
    seen.goneWindows.add(3);
    await expect(cdp.send("Target.createTarget", { url: "about:blank" })).resolves.toBeDefined();
    expect(seen.windowsMade).toHaveLength(2);
    // a window that is there is the one the next tab is made in
    await expect(cdp.send("Target.createTarget", { url: "about:blank" })).resolves.toBeDefined();
    expect(seen.windowsMade).toHaveLength(2);
    expect(seen.tabsMade.at(-1)).toMatchObject({ windowId: 4 });
  });

  it("make the tab of a window Chrome closed unannounced in a window of its own, never in another task's window", async () => {
    const seen = browser([], [95, 96, 97, 98]);
    const cdp = new DebuggerCdp({ log: () => undefined });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    expect(seen.windowsMade).toHaveLength(2);
    // the first window is gone and the second is another task's
    seen.goneWindows.add(3);
    await cdp.send("Target.createTarget", { url: "about:blank" });
    expect(seen.windowsMade).toHaveLength(3);
    expect(seen.tabsMade.filter((made) => made.windowId === 4)).toHaveLength(0);
  });

  it("lower the most tabs held, and refuse the tab past it", async () => {
    browser([], [71, 72]);
    const cdp = new DebuggerCdp({ log: () => undefined, settings: settings({ tabs: { ...DEFAULT_SETTINGS.tabs, max: 1 } }) });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    await expect(cdp.send("Target.createTarget", { url: "about:blank", newWindow: true })).rejects.toThrow("too_many_tabs");
  });

  it("lower the tabs made in a minute", async () => {
    browser([], [81, 82]);
    const cdp = new DebuggerCdp({ log: () => undefined, settings: settings({ tabs: { ...DEFAULT_SETTINGS.tabs, opensPerMinute: 1 } }) });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    await expect(cdp.send("Target.createTarget", { url: "about:blank", newWindow: true })).rejects.toThrow("too_many_opens");
  });
});

describe("the network rules that back the gate", () => {
  it("are the same for every site: block everything, let public https through, block local names and the Sylo app and key page, in one write that takes the old ones away", async () => {
    const seen = browser([], [52]);
    const cdp = new DebuggerCdp({ log: () => undefined });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    await vi.waitFor(() => expect(seen.ruleWrites.length).toBeGreaterThan(0));
    const write = seen.ruleWrites.find((one) => (one.addRules ?? []).length > 0);
    const rules = (write?.addRules ?? []) as { id: number; action: { type: string }; condition: { regexFilter?: string; tabIds?: number[] } }[];
    expect(rules.map((rule) => rule.action.type)).toEqual(["block", "allow", "block", "block"]);
    expect(rules.every((rule) => rule.condition.tabIds?.includes(52))).toBe(true);
    expect(write?.removeRuleIds?.length).toBeGreaterThan(1);
    // No rule names a site: nothing the person lists or answers changes them.
    expect(JSON.stringify(rules)).not.toContain("shop.example.com");
  });

  it("are written once for a tab, not again for a site Sylo goes to", async () => {
    const seen = browser([], [54]);
    const cdp = new DebuggerCdp({ log: () => undefined });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    await vi.waitFor(() => expect(seen.ruleWrites.length).toBeGreaterThan(0));
    const count = seen.ruleWrites.length;
    await cdp.send("Page.navigate", { url: "https://anywhere.example.org/" }, { sessionId: "tab-54" }).catch(() => undefined);
    expect(seen.ruleWrites).toHaveLength(count);
  });

  it("fail without taking the worker down, and say so", async () => {
    browser([], [53], () => true);
    const logs: string[] = [];
    const cdp = new DebuggerCdp({ log: (_event, fields) => logs.push(JSON.stringify(fields)) });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    await vi.waitFor(() => expect(logs.join()).toContain("failed"));
  });
});

describe("input as the link ends", () => {
  it("a press that is being looked at when the link ends never reaches Chrome", async () => {
    let answer: ((value: unknown) => void) | undefined;
    const looking = new Promise<unknown>((resolve) => {
      answer = resolve;
    });
    const seen = browser([], [61], () => false, { method: "DOM.getNodeForLocation", until: looking });
    const cdp = new DebuggerCdp({ log: () => undefined });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    const call = { callId: "c1", op: "click", args: {}, deadline: Date.now() + 60_000, cancelled: new AbortController().signal, connection: 1, minor: 11 };
    cdp.begin(call);
    const pressed = cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: 5, y: 5, button: "left", clickCount: 1 }, { sessionId: "tab-61" });
    // The cloud ends the link right behind the click; the look at the page under it comes back afterwards.
    const ended = cdp.endAll();
    answer?.(undefined);
    await expect(pressed).rejects.toBeDefined();
    await ended;
    expect(seen.commands).not.toContain("Input.dispatchMouseEvent");
  });
});

describe("the viewer's layout change between the task's calls", () => {
  const running = (op: string) => ({
    callId: `c-${op}`,
    op,
    args: {},
    deadline: Date.now() + 60_000,
    cancelled: new AbortController().signal,
    connection: 1,
    minor: 11,
  });

  it("is applied at once while the task only waits, and after a click that is running", async () => {
    browser([], []);
    const cdp = new DebuggerCdp({ log: () => undefined });
    const waiting = running("wait");
    cdp.begin(waiting);
    let applied = 0;
    await cdp.between(async () => {
      applied += 1;
    });
    expect(applied).toBe(1);
    cdp.end(waiting);
    const clicking = running("click");
    cdp.begin(clicking);
    let later = false;
    const queued = cdp.between(async () => {
      later = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(later).toBe(false);
    cdp.end(clicking);
    await queued;
    expect(later).toBe(true);
  });

  it("applies one change at a time: a second change waits for the first to end, whether or not a call runs", async () => {
    browser([], []);
    const cdp = new DebuggerCdp({ log: () => undefined });
    // (the viewer's size writes of two tabs overlap when a view moves twice in a row: the second must not begin inside the first, whose answer it may be waiting on)
    const order: string[] = [];
    let finish = (): void => undefined;
    const first = cdp.between(async () => {
      order.push("first begins");
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      order.push("first ends");
    });
    const second = cdp.between(async () => {
      order.push("second begins");
    });
    const third = cdp.between(async () => {
      order.push("third begins");
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(order).toEqual(["first begins"]);
    finish();
    await Promise.all([first, second, third]);
    expect(order.slice(0, 2)).toEqual(["first begins", "first ends"]);
    expect(order).toHaveLength(4);
    // each change ends before the next begins, with a call running between them too
    const clicking = running("click");
    cdp.begin(clicking);
    const during: string[] = [];
    let wake = (): void => undefined;
    const held = cdp.between(async () => {
      during.push("a begins");
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
      during.push("a ends");
    });
    const next = cdp.between(async () => {
      during.push("b begins");
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(during).toEqual([]);
    cdp.end(clicking);
    await vi.waitFor(() => expect(during).toEqual(["a begins"]));
    wake();
    await Promise.all([held, next]);
    expect(during).toEqual(["a begins", "a ends", "b begins"]);
  });

  it("tells a call about to begin what is being applied, until it ends", async () => {
    browser([], []);
    const cdp = new DebuggerCdp({ log: () => undefined });
    expect(cdp.applied()).toBeUndefined();
    let finish = (): void => undefined;
    const change = cdp.between(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    expect(cdp.applied()).toBeDefined();
    finish();
    await change;
    expect(cdp.applied()).toBeUndefined();
  });
});

describe("a press and a picture of its tab", () => {
  const call = () => ({
    callId: "c1",
    op: "click",
    args: {},
    deadline: Date.now() + 60_000,
    cancelled: new AbortController().signal,
    connection: 1,
    minor: 11,
  });
  const quick = (): Settings => ({ ...DEFAULT_SETTINGS, debugger: { ...DEFAULT_SETTINGS.debugger, commandTimeoutMs: 150 } });

  it("looks at a press of Sylo's (the guard's floors) only once the picture being taken has come", async () => {
    let answer = (): void => undefined;
    const picture = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const seen = browser([], [61], () => false, { method: "Page.captureScreenshot", until: picture });
    const cdp = new DebuggerCdp({ log: () => undefined });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    cdp.begin(call());
    seen.arrived.length = 0;
    const shot = cdp.send("Page.captureScreenshot", { format: "jpeg" }, { sessionId: "tab-61" });
    await vi.waitFor(() => expect(seen.arrived).toEqual(["Page.captureScreenshot"]));
    const pressed = cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: 5, y: 5, button: "left", clickCount: 1 }, { sessionId: "tab-61" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    // The floor's look at the page under the press waits with the press: what it sees is the page as the press will find it.
    expect(seen.arrived).toEqual(["Page.captureScreenshot"]);
    answer();
    await shot;
    await pressed.catch(() => undefined);
    expect(seen.arrived.indexOf("DOM.getNodeForLocation")).toBeGreaterThan(0);
  });

  /** A picture of tab 61 that Chrome never answers, in flight, and the debugger that sent it. */
  async function hung() {
    // Measured on the rig's worker: a picture in flight as the page commits a new document is never answered (until the debugger leaves the tab), and the
    // first tap after Take control waited behind it for the gate's ceiling, 2 x the picture's wait.
    const seen = browser([], [61], () => false, { method: "Page.captureScreenshot", until: new Promise(() => undefined) });
    const cdp = new DebuggerCdp({ log: () => undefined });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    cdp.begin(call());
    seen.arrived.length = 0;
    const shot = cdp.send("Page.captureScreenshot", { format: "jpeg" }, { sessionId: "tab-61", timeoutMs: 4000 }).catch((error: unknown) => error);
    await vi.waitFor(() => expect(seen.arrived).toEqual(["Page.captureScreenshot"]));
    const commit = (loader = "L2"): void =>
      seen.onDebugger.call({ tabId: 61 }, "Page.frameNavigated", { frame: { id: "target-61", loaderId: loader, url: "https://shop.example.com/" } });
    return { seen, cdp, shot, commit };
  }
  const moveTo = (x = 5, y = 5) => ({ type: "mouseMoved", x, y, button: "none", buttons: 0 });

  it("refuses the person's press aimed at the page a picture was being taken of when that page gives way to a new one, sends nothing of it, and lets the next one go at once", async () => {
    const { seen, cdp, shot, commit } = await hung();
    const aimed = cdp.commitsOf(61);
    const moved = cdp.send("Input.dispatchMouseEvent", moveTo(), { sessionId: "tab-61", person: true, commit: aimed }).catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(seen.arrived).toEqual(["Page.captureScreenshot"]);
    // a frame inside the page that navigates changes nothing: the picture is of the page, which is still there
    seen.onDebugger.call({ tabId: 61 }, "Page.frameNavigated", {
      frame: { id: "F2", parentId: "target-61", loaderId: "L5", url: "https://widgets.example.net/" },
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(seen.arrived).toEqual(["Page.captureScreenshot"]);
    expect(cdp.commitsOf(61)).toBe(aimed);
    // the page commits a new document: the picture is over, and the press that was aimed at the page before it is refused, not sent
    commit();
    expect(cdp.commitsOf(61)).toBe(aimed + 1);
    // the picture never ends by itself and the press would wait for it twice the picture's wait (8 s, beyond this test's time): the press being refused at all is the commit letting it go
    expect(await moved).toMatchObject({ name: "StaleInput" });
    expect(seen.arrived).not.toContain("Input.dispatchMouseEvent mouseMoved");
    expect(String(await shot)).toMatch(/gave way to a new one/);
    // one aimed at the new page (a picture taken after the commit) goes at once
    await cdp.send("Input.dispatchMouseEvent", moveTo(), { sessionId: "tab-61", person: true, commit: cdp.commitsOf(61) });
    expect(seen.arrived).toContain("Input.dispatchMouseEvent mouseMoved");
  });

  it("refuses the person's input aimed at a page that is gone however it waited, and sends a key or text the same", async () => {
    const seen = browser([], [61]);
    const cdp = new DebuggerCdp({ log: () => undefined });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    cdp.begin(call());
    const aimed = cdp.commitsOf(61);
    seen.onDebugger.call({ tabId: 61 }, "Page.frameNavigated", { frame: { id: "target-61", loaderId: "L2", url: "https://shop.example.com/" } });
    seen.arrived.length = 0;
    const text = await cdp.send("Input.insertText", { text: "a" }, { sessionId: "tab-61", person: true, commit: aimed }).catch((error: unknown) => error);
    const key = await cdp
      .send("Input.dispatchKeyEvent", { type: "keyDown", key: "a" }, { sessionId: "tab-61", person: true, commit: aimed })
      .catch((error: unknown) => error);
    const wheel = await cdp
      .send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 5, y: 5, deltaX: 0, deltaY: 40 }, { sessionId: "tab-61", person: true, commit: aimed })
      .catch((error: unknown) => error);
    expect([text, key, wheel]).toEqual([
      expect.objectContaining({ name: "StaleInput" }),
      expect.objectContaining({ name: "StaleInput" }),
      expect.objectContaining({ name: "StaleInput" }),
    ]);
    expect(seen.arrived).toEqual([]);
  });

  it("fails a pointer event of Sylo's that waits behind a picture when the page gives way, rather than aim it at the new page", async () => {
    const { seen, cdp, shot, commit } = await hung();
    const pressed = cdp.send("Input.dispatchMouseEvent", moveTo(), { sessionId: "tab-61" }).catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(seen.arrived).toEqual(["Page.captureScreenshot"]);
    commit();
    expect(String(await pressed)).toMatch(/page changed/);
    await shot;
    expect(seen.arrived).not.toContain("Input.dispatchMouseEvent mouseMoved");
    // asked after the commit, it goes
    await cdp.send("Input.dispatchMouseEvent", moveTo(), { sessionId: "tab-61" });
    expect(seen.arrived).toContain("Input.dispatchMouseEvent mouseMoved");
  });

  const pressAt = { type: "mousePressed", x: 5, y: 5, button: "left", buttons: 1, clickCount: 1 };
  const releaseAt = { type: "mouseReleased", x: 5, y: 5, button: "left", buttons: 0, clickCount: 1 };
  const navigate = (seen: { onDebugger: { call: (...args: never[]) => void } }, loader = "L2"): void =>
    (seen.onDebugger.call as (...args: unknown[]) => void)({ tabId: 61 }, "Page.frameNavigated", {
      frame: { id: "target-61", loaderId: loader, url: "https://shop.example.com/" },
    });

  it("sends the release of a press to the page it was pressed on, once", async () => {
    const seen = browser([], [61]);
    const cdp = new DebuggerCdp({ log: () => undefined });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    cdp.begin(call());
    const person = { sessionId: "tab-61", person: true, commit: cdp.commitsOf(61) };
    await cdp.send("Input.dispatchMouseEvent", pressAt, person);
    await cdp.send("Input.dispatchMouseEvent", releaseAt, person);
    expect(seen.arrived).toContain("Input.dispatchMouseEvent mouseReleased");
    // the button is up now: another release aimed at the same page is not one to send
    seen.arrived.length = 0;
    await expect(cdp.send("Input.dispatchMouseEvent", releaseAt, { ...person, commit: cdp.commitsOf(61) - 1 })).rejects.toMatchObject({ name: "StaleInput" });
    expect(seen.arrived).toEqual([]);
  });

  it("drops the release of a press whose page gave way, the person's or Sylo's, so the new page never sees a mouseup for a press it did not get", async () => {
    const seen = browser([], [61]);
    const cdp = new DebuggerCdp({ log: () => undefined });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    cdp.begin(call());
    const person = { sessionId: "tab-61", person: true, commit: cdp.commitsOf(61) };
    // a tap whose page gave way between its press and its release
    await cdp.send("Input.dispatchMouseEvent", pressAt, person);
    navigate(seen);
    seen.arrived.length = 0;
    await expect(cdp.send("Input.dispatchMouseEvent", releaseAt, person)).resolves.toEqual({});
    // a drag that ends on the new page (the view lets the button up with no picture's count, as it does when it loses control)
    await cdp.send("Input.dispatchMouseEvent", pressAt, { ...person, commit: cdp.commitsOf(61) });
    navigate(seen, "L3");
    await expect(cdp.send("Input.dispatchMouseEvent", releaseAt, { sessionId: "tab-61", person: true })).resolves.toEqual({});
    // Sylo's own press and release
    await cdp.send("Input.dispatchMouseEvent", pressAt, { sessionId: "tab-61" });
    navigate(seen, "L4");
    await expect(cdp.send("Input.dispatchMouseEvent", releaseAt, { sessionId: "tab-61" })).resolves.toEqual({});
    expect(seen.arrived.filter((each) => each.startsWith("Input."))).toEqual([
      "Input.dispatchMouseEvent mousePressed",
      "Input.dispatchMouseEvent mousePressed",
    ]);
    // the mark went with the drop: a press on the new page is let up there
    seen.arrived.length = 0;
    await cdp.send("Input.dispatchMouseEvent", pressAt, { sessionId: "tab-61" });
    await cdp.send("Input.dispatchMouseEvent", releaseAt, { sessionId: "tab-61" });
    expect(seen.arrived.filter((each) => each.startsWith("Input."))).toEqual([
      "Input.dispatchMouseEvent mousePressed",
      "Input.dispatchMouseEvent mouseReleased",
    ]);
  });

  it("drops the person's release when no press of theirs is recorded down, on the page it was aimed at or after a commit, so a page never sees a pointerup for no pointerdown", async () => {
    const seen = browser([], [61]);
    const cdp = new DebuggerCdp({ log: () => undefined });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    cdp.begin(call());
    const person = { sessionId: "tab-61", person: true };
    // (the reviewer's probe) a release with no press and no count, after a navigation
    navigate(seen);
    seen.arrived.length = 0;
    await expect(cdp.send("Input.dispatchMouseEvent", releaseAt, person)).resolves.toEqual({});
    // and with the page's count, before any navigation
    await expect(cdp.send("Input.dispatchMouseEvent", releaseAt, { ...person, commit: cdp.commitsOf(61) })).resolves.toEqual({});
    // a press that was refused before it reached Chrome records nothing to let up
    const dbg = (globalThis as unknown as { chrome: { debugger: { sendCommand: (...a: unknown[]) => Promise<unknown> } } }).chrome.debugger;
    const original = dbg.sendCommand;
    dbg.sendCommand = async () => {
      throw new Error("Cannot access a chrome:// URL");
    };
    await expect(cdp.send("Input.dispatchMouseEvent", pressAt, { ...person, commit: cdp.commitsOf(61) })).rejects.toThrow();
    dbg.sendCommand = original;
    await expect(cdp.send("Input.dispatchMouseEvent", releaseAt, person)).resolves.toEqual({});
    expect(seen.arrived.filter((each) => each.startsWith("Input."))).toEqual([]);
    // a press that went is still let up where it is
    await cdp.send("Input.dispatchMouseEvent", pressAt, { ...person, commit: cdp.commitsOf(61) });
    await cdp.send("Input.dispatchMouseEvent", releaseAt, person);
    expect(seen.arrived.filter((each) => each.startsWith("Input."))).toEqual([
      "Input.dispatchMouseEvent mousePressed",
      "Input.dispatchMouseEvent mouseReleased",
    ]);
  });

  it("keeps the mark of a person's press that was never answered: its release goes to that page, and is dropped once the page has given way", async () => {
    for (const commits of [false, true]) {
      const seen = browser([], [61]);
      const cdp = new DebuggerCdp({ log: () => undefined, settings: quick });
      await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
      cdp.begin(call());
      const person = { sessionId: "tab-61", person: true };
      const dbg = (globalThis as unknown as { chrome: { debugger: { sendCommand: (...a: unknown[]) => Promise<unknown> } } }).chrome.debugger;
      const original = dbg.sendCommand;
      dbg.sendCommand = async (...a: unknown[]) => {
        const params = a[2] as Record<string, unknown> | undefined;
        if (params?.type === "mousePressed") {
          seen.arrived.push("PRESS");
          return new Promise(() => undefined);
        }
        return original(...a);
      };
      seen.arrived.length = 0;
      await expect(cdp.send("Input.dispatchMouseEvent", pressAt, { ...person, commit: cdp.commitsOf(61) })).rejects.toThrow(/no answer/);
      dbg.sendCommand = original;
      if (commits) {
        navigate(seen);
      }
      await cdp.send("Input.dispatchMouseEvent", releaseAt, person);
      expect(seen.arrived.filter((each) => each.startsWith("Input.") || each === "PRESS")).toEqual(
        commits ? ["PRESS"] : ["PRESS", "Input.dispatchMouseEvent mouseReleased"],
      );
    }
  });

  it("counts a debugger that was lost as a commit: an input aimed at a picture from before it is refused, and one aimed at the count after it goes", async () => {
    const seen = browser([], [61]);
    const cdp = new DebuggerCdp({ log: () => undefined });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    cdp.begin(call());
    const aimed = cdp.commitsOf(61);
    // (the person's Cancel on the bar, DevTools) the page may commit while nothing watches
    seen.onDetach.call({ tabId: 61 }, "replaced_with_devtools");
    expect(cdp.commitsOf(61)).toBe(aimed + 1);
    seen.arrived.length = 0;
    await expect(cdp.send("Input.dispatchMouseEvent", moveTo(), { sessionId: "tab-61", person: true, commit: aimed })).rejects.toMatchObject({
      name: "StaleInput",
    });
    expect(seen.arrived).toEqual([]);
  });

  it("does not count a navigation inside the same document: an input aimed at the page before it still goes", async () => {
    const seen = browser([], [61]);
    const cdp = new DebuggerCdp({ log: () => undefined });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    cdp.begin(call());
    const aimed = cdp.commitsOf(61);
    seen.onDebugger.call({ tabId: 61 }, "Page.navigatedWithinDocument", { frameId: "target-61", url: "https://shop.example.com/#step-2" });
    expect(cdp.commitsOf(61)).toBe(aimed);
    seen.arrived.length = 0;
    await cdp.send("Input.dispatchMouseEvent", moveTo(), { sessionId: "tab-61", person: true, commit: aimed });
    expect(seen.arrived).toEqual(["Input.dispatchMouseEvent mouseMoved"]);
  });

  it("lets the pictures go when the guard's look at a press never answers, and never sends that press", async () => {
    const seen = browser([], [61], () => false, { method: "DOM.getNodeForLocation", until: new Promise(() => undefined) });
    const cdp = new DebuggerCdp({ log: () => undefined, settings: quick });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    cdp.begin(call());
    void cdp
      .send("Input.dispatchMouseEvent", { type: "mousePressed", x: 5, y: 5, button: "left", clickCount: 1 }, { sessionId: "tab-61" })
      .catch(() => undefined);
    await vi.waitFor(() => expect(seen.arrived).toContain("DOM.getNodeForLocation"));
    // the look never answers: the picture being taken at all is the press letting go of the gate
    await cdp.send("Page.captureScreenshot", { format: "jpeg" }, { sessionId: "tab-61" });
    expect(seen.arrived).not.toContain("Input.dispatchMouseEvent mousePressed");
  });
});

describe("the key gate's scripts", () => {
  // Every `type` and every `press` of a key that edits puts the driver's key gate in the tab first (the browser-box spec, rule 70.4): both commands
  // reach Chrome through the debugger, and a script that is not the driver's does not.
  it("reach the debugger, and no other script does", async () => {
    const seen = browser([], [71]);
    const cdp = new DebuggerCdp({ log: () => undefined });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    await cdp.send(ADD_SCRIPT, { source: INSTALL_SCRIPT, worldName: GATE_WORLD, runImmediately: true }, { sessionId: "tab-71" });
    await cdp.send(ADD_SCRIPT, { source: onScript(1_790_000_000_000), worldName: GATE_WORLD, runImmediately: true }, { sessionId: "tab-71" });
    await cdp.send(REMOVE_SCRIPT, { identifier: "1" }, { sessionId: "tab-71" });
    expect(seen.commands.filter((each) => each === ADD_SCRIPT || each === REMOVE_SCRIPT)).toEqual([ADD_SCRIPT, ADD_SCRIPT, REMOVE_SCRIPT]);
    await expect(cdp.send(ADD_SCRIPT, { source: "1", worldName: GATE_WORLD }, { sessionId: "tab-71" })).rejects.toThrow("not a script");
    expect(seen.commands.filter((each) => each === ADD_SCRIPT)).toHaveLength(2);
  });
});

describe("limits", () => {
  it("makes no more than ten tabs, and no more than twenty in a minute", async () => {
    const ids = Array.from({ length: 12 }, (_, at) => 70 + at);
    const seen = browser([], ids);
    const logs: string[] = [];
    const cdp = new DebuggerCdp({ log: (_event, fields) => logs.push(JSON.stringify(fields)) });
    for (let at = 0; at < 10; at++) {
      await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    }
    await expect(cdp.send("Target.createTarget", { url: "about:blank", newWindow: true })).rejects.toThrow("too_many_tabs");
    expect(logs.join()).toContain("too_many_tabs");
    expect(seen.tabs).toHaveLength(12);
  });
});

describe("idle tabs", () => {
  afterEach(() => vi.useRealTimers());

  it("close after twenty minutes of their own, though calls that touch no tab go on meanwhile", async () => {
    vi.useFakeTimers();
    const seen = browser([], [81, 82]);
    const cdp = new DebuggerCdp({ log: () => undefined });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    const call = { callId: "c1", op: "health", args: {}, deadline: Date.now() + 60_000, cancelled: new AbortController().signal, connection: 1, minor: 11 };
    // A health call every nineteen minutes touches no tab.
    for (let minute = 19; minute <= 57; minute += 19) {
      await vi.advanceTimersByTimeAsync(19 * 60_000);
      cdp.begin(call);
      cdp.end(call);
    }
    expect([...new Set(seen.closed)].sort()).toEqual([81, 82]);
  });

  it("stay open while commands touch them", async () => {
    vi.useFakeTimers();
    const seen = browser([], [91, 92]);
    const cdp = new DebuggerCdp({ log: () => undefined });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    for (let at = 0; at < 3; at++) {
      await vi.advanceTimersByTimeAsync(19 * 60_000);
      await cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId: "tab-91" });
    }
    expect([...new Set(seen.closed)]).toEqual([92]);
  });
});

describe("forgetting the link", () => {
  // The order of the stored link being removed and a tab being closed, with the same pieces the extension's worker joins.
  const ordered = (tabs: number[]) => {
    const seen = browser([], tabs);
    const order: string[] = [];
    const chromeNow = globalThis.chrome as unknown as {
      storage: { local: { remove: (keys: string[]) => Promise<void> } };
      tabs: { remove: (id: number) => Promise<void> };
    };
    chromeNow.storage.local.remove = async () => void order.push("link removed");
    chromeNow.tabs.remove = async (id: number) => void order.push(`tab ${id} closed`);
    return { seen, order, store: chromeNow.storage.local };
  };

  it("removes the stored link before the first tab is closed, when the link ends", async () => {
    const { order, store } = ordered([101]);
    const cdp = new DebuggerCdp({ log: () => undefined });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    await closeOut(true, store, cdp);
    expect(order).toEqual(["link removed", "tab 101 closed"]);
  });

  it("removes it before the first tab is closed on the person's Cancel", async () => {
    const { seen, order, store } = ordered([111]);
    let cdp: DebuggerCdp | undefined;
    cdp = new DebuggerCdp({
      log: () => undefined,
      onCancelled: () => void closeOut(true, store, cdp as DebuggerCdp),
    });
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    seen.onDetach.call({ tabId: 111 }, "canceled_by_user");
    await vi.waitFor(() => expect(order).toContain("tab 111 closed"));
    expect(order[0]).toBe("link removed");
  });
});

describe("service workers", () => {
  const opened: DebuggerCdp[] = [];
  afterEach(() => {
    for (const cdp of opened.splice(0)) {
      cdp.close();
    }
  });
  async function working(idleDetachMs: number) {
    const seen = browser([], [21]);
    const cdp = new DebuggerCdp({ log: () => undefined, idleDetachMs });
    opened.push(cdp);
    const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    await cdp.send("Page.enable", {}, { sessionId });
    return { seen, cdp, sessionId };
  }

  it("are skipped by a tab the moment the debugger is on it", async () => {
    const { seen } = await working(5000);
    expect(seen.bypassed).toEqual([{ session: undefined, bypass: true }]);
  });

  it("are skipped by a frame that joins the tab in a process of its own, whenever it does", async () => {
    const { seen } = await working(5000);
    seen.onDebugger.call({ tabId: 21 }, "Target.attachedToTarget", {
      sessionId: "child-1",
      targetInfo: { targetId: "F2", url: "https://widgets.example.net/", type: "iframe" },
    });
    await vi.waitFor(() => expect(seen.bypassed).toContainEqual({ session: "child-1", bypass: true }));
    // A page that moved on to another site meanwhile changes nothing: the next frame is told too.
    seen.onDebugger.call({ tabId: 21 }, "Page.frameNavigated", {
      frame: { id: "target-21", loaderId: "L9", url: "https://other.example.org/", securityOrigin: "https://other.example.org" },
    });
    seen.onDebugger.call({ tabId: 21 }, "Target.attachedToTarget", {
      sessionId: "child-2",
      targetInfo: { targetId: "F3", url: "https://ads.example.net/", type: "iframe" },
    });
    await vi.waitFor(() => expect(seen.bypassed).toContainEqual({ session: "child-2", bypass: true }));
  });

  it("are skipped again when the debugger is put back after an idle let-go", async () => {
    const { seen, cdp, sessionId } = await working(40);
    await vi.waitFor(() => expect(seen.detached).toEqual([21]));
    seen.bypassed.length = 0;
    await cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId });
    expect(seen.bypassed).toEqual([{ session: undefined, bypass: true }]);
  });

  it("cannot be switched back on by the driver", async () => {
    const { seen, cdp, sessionId } = await working(5000);
    seen.bypassed.length = 0;
    await cdp.send("Network.setBypassServiceWorker", { bypass: false }, { sessionId });
    expect(seen.bypassed).toEqual([{ session: undefined, bypass: true }]);
  });
});

describe("the debugger bar", () => {
  // A worker's timers outlive its test: each is closed, or its wait would let go of the next test's tab.
  const opened: DebuggerCdp[] = [];
  afterEach(() => {
    for (const cdp of opened.splice(0)) {
      cdp.close();
    }
  });
  // The driver's own steps: a tab made, a session on it, what it turns on.
  async function session(idleDetachMs: number, wakeStepMs?: number, loadHoldMs?: number) {
    const seen = browser([], [21]);
    const logs: string[] = [];
    const cdp = new DebuggerCdp({
      log: (_e, fields) => logs.push(JSON.stringify(fields)),
      idleDetachMs,
      ...(wakeStepMs === undefined ? {} : { wakeStepMs }),
      ...(loadHoldMs === undefined ? {} : { loadHoldMs }),
    });
    opened.push(cdp);
    const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    return { seen, cdp, sessionId, logs };
  }

  it("is up while the driver works in a tab, and let go of once the tab has been idle for the wait: Chrome shows the bar for as long as the debugger is on", async () => {
    const { seen, cdp, sessionId } = await session(40);
    await cdp.send("Page.enable", {}, { sessionId });
    expect(seen.attached).toEqual([21]);
    expect(seen.detached).toEqual([]);
    await vi.waitFor(() => expect(seen.detached).toEqual([21]));
    expect(cdp.owns(21)).toBe(true);
  });

  it("counts the debugger let go of for idleness as a commit: the page may commit while nothing watches, so an input aimed at a picture from before is refused", async () => {
    const { seen, cdp, sessionId } = await session(40);
    await cdp.send("Page.enable", {}, { sessionId });
    const aimed = cdp.commitsOf(21);
    await vi.waitFor(() => expect(seen.detached).toEqual([21]));
    expect(cdp.commitsOf(21)).toBe(aimed + 1);
    await expect(
      cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5, button: "none", buttons: 0 }, { sessionId, person: true, commit: aimed }),
    ).rejects.toMatchObject({
      name: "StaleInput",
    });
    // one aimed at the count after the loss goes (the wake that puts the debugger back is not a commit)
    await cdp.send(
      "Input.dispatchMouseEvent",
      { type: "mouseMoved", x: 5, y: 5, button: "none", buttons: 0 },
      { sessionId, person: true, commit: cdp.commitsOf(21) },
    );
    expect(cdp.commitsOf(21)).toBe(aimed + 1);
  });

  it("stays up while a command a moment ago keeps the tab in use", async () => {
    const { seen, cdp, sessionId } = await session(80);
    for (let at = 0; at < 4; at += 1) {
      await cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId });
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    expect(seen.detached).toEqual([]);
  });

  it("is put back when the next command comes, with what the driver had turned on, and the driver is told whether the page is loading", async () => {
    const { seen, cdp, sessionId } = await session(150);
    const told: string[] = [];
    cdp.on((each) => told.push(each.method));
    await cdp.send("Page.enable", {}, { sessionId });
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, { sessionId });
    await vi.waitFor(() => expect(seen.detached).toEqual([21]));
    seen.commands.length = 0;
    await cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId });
    expect(seen.attached).toEqual([21, 21]);
    expect(seen.commands).toContain("Emulation.setFocusEmulationEnabled");
    expect(seen.commands.indexOf("Emulation.setFocusEmulationEnabled")).toBeLessThan(seen.commands.lastIndexOf("Runtime.evaluate"));
    expect(told).toContain("Page.frameStoppedLoading");
  });

  it("stays up while a call is running and while a view's screencast runs", async () => {
    const { seen, cdp, sessionId } = await session(30);
    const running = { callId: "c", op: "wait", args: {}, deadline: Date.now() + 60_000, cancelled: new AbortController().signal, connection: 1, minor: 11 };
    cdp.begin(running);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(seen.detached).toEqual([]);
    cdp.end(running);
    await cdp.send("Page.startScreencast", { format: "jpeg" }, { sessionId, person: true });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(seen.detached).toEqual([]);
    await cdp.send("Page.stopScreencast", {}, { sessionId, person: true });
    await vi.waitFor(() => expect(seen.detached).toEqual([21]));
  });

  it("covers the tab with the network rules, frames as well as pages, before it lets go of the debugger", async () => {
    const { seen, cdp, sessionId } = await session(40);
    await cdp.send("Page.enable", {}, { sessionId });
    await vi.waitFor(() => expect(seen.detached).toEqual([21]));
    const detach = seen.order.lastIndexOf("detach");
    const covered = seen.order.findLastIndex((each) => each.startsWith("rules") && each.includes("[21]"));
    expect(covered).toBeGreaterThan(-1);
    expect(covered).toBeLessThan(detach);
    expect(seen.order[covered]).toContain('"sub_frame"');
  });

  it("is put back, and the command goes on, when the page never says whether it is loading (a dialog it holds open)", async () => {
    const { seen, cdp, sessionId } = await session(40, 200);
    await cdp.send("Page.enable", {}, { sessionId });
    await vi.waitFor(() => expect(seen.detached).toEqual([21]));
    seen.hang.add("readyState");
    await expect(cdp.send("Page.handleJavaScriptDialog", { accept: true }, { sessionId, person: true })).resolves.toBeDefined();
    expect(seen.attached).toEqual([21, 21]);
  }, 10_000);

  it("fails the command and lets go of the debugger when a step of putting it back never answers, and the next command tries again", async () => {
    const { seen, cdp, sessionId } = await session(40, 200);
    await cdp.send("Page.enable", {}, { sessionId });
    await vi.waitFor(() => expect(seen.detached).toEqual([21]));
    seen.hang.add("Page.getFrameTree");
    // the step never answers: the command failing at all is the step having a time of its own
    await expect(cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId })).rejects.toThrow("no answer");
    expect(seen.detached).toEqual([21, 21]);
    seen.hang.delete("Page.getFrameTree");
    await expect(cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId })).resolves.toBeDefined();
    expect(seen.attached).toEqual([21, 21, 21]);
  }, 10_000);

  it("changes nothing for a wake that gave up when its stuck step fails at last: the tab let go of stays covered by the rules", async () => {
    const { seen, cdp, sessionId } = await session(40, 200);
    await cdp.send("Page.enable", {}, { sessionId });
    await vi.waitFor(() => expect(seen.detached).toEqual([21]));
    const dbg = (globalThis as unknown as { chrome: { debugger: { sendCommand: (...a: unknown[]) => Promise<unknown> } } }).chrome.debugger;
    const original = dbg.sendCommand;
    let fail: ((error: Error) => void) | undefined;
    dbg.sendCommand = async (target: unknown, method: unknown, params?: unknown) => {
      if (method === "Page.getFrameTree" && fail === undefined) {
        return new Promise((_resolve, reject) => {
          fail = reject;
        });
      }
      return original(target, method, params);
    };
    await expect(cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId })).rejects.toThrow("no answer");
    expect(seen.detached).toEqual([21, 21]);
    // Chrome fails a command still pending when the debugger comes off.
    fail?.(new Error("Detached while handling command."));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const last = seen.order.filter((each) => each.startsWith("rules")).at(-1) ?? "";
    expect(last).toContain("[21]");
    expect(seen.detached).toEqual([21, 21]);
  }, 10_000);

  it("fails the command when Chrome takes the debugger off while the driver's settings are being put back", async () => {
    const { seen, cdp, sessionId } = await session(40, 200);
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, { sessionId });
    await vi.waitFor(() => expect(seen.detached).toEqual([21]));
    const dbg = (globalThis as unknown as { chrome: { debugger: { sendCommand: (...a: unknown[]) => Promise<unknown> } } }).chrome.debugger;
    const original = dbg.sendCommand;
    dbg.sendCommand = async (target: unknown, method: unknown, params?: unknown) => {
      if (method === "Emulation.setFocusEmulationEnabled") {
        // DevTools opened on the tab, say: Chrome detaches Sylo's debugger.
        seen.onDetach.call({ tabId: 21 }, "replaced_with_devtools");
      }
      return original(target, method, params);
    };
    await expect(cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId })).rejects.toThrow("given up");
  }, 10_000);

  it("takes the debugger off again when the attach of a wake that gave up comes late, and the tab stays covered by the rules", async () => {
    const { seen, cdp, sessionId } = await session(40, 200);
    await cdp.send("Page.enable", {}, { sessionId });
    await vi.waitFor(() => expect(seen.detached).toEqual([21]));
    let attach: (() => void) | undefined;
    seen.holdAttach.next = new Promise<void>((resolve) => {
      attach = resolve;
    });
    await expect(cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId })).rejects.toThrow("no answer");
    const writes = seen.ruleWrites.length;
    const before = seen.order.length;
    attach?.();
    await vi.waitFor(() => expect(seen.order.slice(before)).toEqual(["attach", "detach"]));
    expect(seen.ruleWrites).toHaveLength(writes);
    expect(seen.order.filter((each) => each.startsWith("rules")).at(-1)).toContain("[21]");
    // and the next command puts it back as usual
    await expect(cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId })).resolves.toBeDefined();
  }, 10_000);

  it("is not let go of while the page it acted on is still loading a document (a slow answer to a click), and is once it has loaded", async () => {
    const { seen, cdp, sessionId } = await session(40);
    await cdp.send("Page.enable", {}, { sessionId });
    // The click's navigation is under way: Chrome says the main frame started loading, and its answer has not come.
    seen.onDebugger.call({ tabId: 21 }, "Page.frameStartedLoading", { frameId: "target-21" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(seen.detached).toEqual([]);
    seen.onDebugger.call({ tabId: 21 }, "Page.frameStoppedLoading", { frameId: "target-21" });
    await vi.waitFor(() => expect(seen.detached).toEqual([21]));
  });

  it("is let go of when the loading document's request failed (a download, an aborted load), and when a loading frame went", async () => {
    const { seen, cdp, sessionId } = await session(40);
    await cdp.send("Page.enable", {}, { sessionId });
    seen.onDebugger.call({ tabId: 21 }, "Page.frameStartedLoading", { frameId: "target-21" });
    seen.onDebugger.call({ tabId: 21 }, "Network.requestWillBeSent", { requestId: "R1", frameId: "target-21", type: "Document" });
    seen.onDebugger.call({ tabId: 21, sessionId: "child" }, "Page.frameStartedLoading", { frameId: "F2" });
    seen.onDebugger.call({ tabId: 21 }, "Network.loadingFailed", { requestId: "R1", type: "Document", errorText: "net::ERR_ABORTED" });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(seen.detached).toEqual([]);
    seen.onDebugger.call({ tabId: 21, sessionId: "child" }, "Page.frameDetached", { frameId: "F2" });
    await vi.waitFor(() => expect(seen.detached).toEqual([21]));
  });

  it("holds a slow click's load even when another frame has been loading for longer than the hold", async () => {
    const { seen, cdp, sessionId } = await session(40, undefined, 300);
    await cdp.send("Page.enable", {}, { sessionId });
    seen.onDebugger.call({ tabId: 21, sessionId: "child" }, "Page.frameStartedLoading", { frameId: "F9" });
    for (let at = 0; at < 12; at += 1) {
      await cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId });
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    seen.onDebugger.call({ tabId: 21 }, "Page.frameStartedLoading", { frameId: "target-21" });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(seen.detached).toEqual([]);
  });

  it("is let go of at the cap while a page keeps starting loads in the same frame", async () => {
    const { seen, cdp, sessionId } = await session(40, undefined, 200);
    await cdp.send("Page.enable", {}, { sessionId });
    const timer = setInterval(() => seen.onDebugger.call({ tabId: 21 }, "Page.frameStartedLoading", { frameId: "target-21" }), 20);
    try {
      await vi.waitFor(() => expect(seen.detached).toEqual([21]));
    } finally {
      clearInterval(timer);
    }
  });

  it("is let go of in the end while a page never stops loading", async () => {
    const { seen, cdp, sessionId } = await session(40, undefined, 150);
    await cdp.send("Page.enable", {}, { sessionId });
    seen.onDebugger.call({ tabId: 21 }, "Page.frameStartedLoading", { frameId: "target-21" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(seen.detached).toEqual([]);
    await vi.waitFor(() => expect(seen.detached).toEqual([21]));
  });

  it("keeps the debugger, and the gate, on a tab whose rules could not be written, and lets go once they are", async () => {
    const { seen, cdp, sessionId } = await session(40);
    seen.failRules.on = true;
    await cdp.send("Page.enable", {}, { sessionId });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(seen.detached).toEqual([]);
    seen.failRules.on = false;
    await vi.waitFor(() => expect(seen.detached).toEqual([21]));
    expect(seen.order.filter((each) => each.startsWith("rules")).at(-1)).toContain("[21]");
  });

  it("fails the command when the debugger can't be put back, and the next command tries again", async () => {
    const { seen, cdp, sessionId } = await session(40, 200);
    await cdp.send("Page.enable", {}, { sessionId });
    await vi.waitFor(() => expect(seen.detached).toEqual([21]));
    seen.failAttach.times = 1;
    await expect(cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId })).rejects.toThrow("Cannot attach");
    await expect(cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId })).resolves.toBeDefined();
    expect(seen.attached).toEqual([21, 21]);
  });

  it("is not let go of under a command still under way, however long it takes", async () => {
    const { seen, cdp, sessionId } = await session(40);
    await cdp.send("Page.enable", {}, { sessionId });
    seen.hang.add("Runtime.evaluate");
    const slow = cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId, timeoutMs: 300 }).catch(() => "timed out");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(seen.detached).toEqual([]);
    await expect(slow).resolves.toBe("timed out");
    await vi.waitFor(() => expect(seen.detached).toEqual([21]));
  });

  it("is not attached by a tab that is only made, navigated by the tabs API or closed", async () => {
    const seen = browser([], [21]);
    const cdp = new DebuggerCdp({ log: () => undefined, idleDetachMs: 30 });
    opened.push(cdp);
    const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
    await cdp.send("Target.getTargets");
    expect(seen.attached).toEqual([]);
    await cdp.send("Target.closeTarget", { targetId });
    expect(seen.attached).toEqual([]);
  });
});

describe("a tab of Sylo's is a screen of its own", () => {
  const opened: DebuggerCdp[] = [];
  afterEach(() => {
    for (const cdp of opened.splice(0)) {
      cdp.close();
    }
  });
  const metrics = (sent: { method: string; params?: Record<string, unknown> }[]) => sent.filter((each) => each.method === "Emulation.setDeviceMetricsOverride");
  async function working(idleDetachMs = 10_000) {
    const seen = browser([], [21, 22]);
    seen.displays.push({ workArea: { left: 0, top: 25, width: 1512, height: 944 } }, { workArea: { left: 1512, top: 0, width: 2560, height: 1415 } });
    seen.focusedWindow.value = { left: 0, top: 25, width: 1512, height: 944 };
    const cdp = new DebuggerCdp({ log: () => undefined, idleDetachMs });
    opened.push(cdp);
    const made = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId: made.targetId, flatten: true });
    return { seen, cdp, sessionId };
  }

  /** The one size of every page of Sylo's: written whole, with no scale. */
  const Page = { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false, screenWidth: 1280, screenHeight: 800 };
  const cleared = (sent: { method: string }[]) => sent.filter((each) => each.method === "Emulation.clearDeviceMetricsOverride");
  const named = (cdp: DebuggerCdp, window: string) => cdp.windowOf((session) => (session.startsWith("tab-21") ? window : undefined));

  it("is laid out at 1280x800 at a scale of 1, whatever the displays and the window are, and drawn whether or not it is the front tab", async () => {
    const { seen } = await working();
    expect(metrics(seen.sent).map((each) => each.params)).toEqual([Page]);
    expect(seen.sent.some((each) => each.method === "Emulation.setFocusEmulationEnabled" && each.params?.enabled === true)).toBe(true);
    // Neither is a tab switch or a window raise.
    expect(seen.tabUpdates.every((each) => !("active" in each.properties) && !("highlighted" in each.properties))).toBe(true);
  });

  it("has the same size on a small display and a window of any size: nothing is measured, nothing is scaled", async () => {
    const seen = browser([], [21]);
    seen.displays.push({ workArea: { left: 0, top: 0, width: 1024, height: 640 } });
    seen.layout.value = { width: 300, height: 200 };
    const cdp = new DebuggerCdp({ log: () => undefined, idleDetachMs: 10_000 });
    opened.push(cdp);
    const made = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
    await cdp.send("Target.attachToTarget", { targetId: made.targetId, flatten: true });
    expect(metrics(seen.sent).map((each) => each.params)).toEqual([Page]);
  });

  it("is written once for each time the debugger comes on, never because pictures come at another size", async () => {
    const { seen, cdp, sessionId } = await working(40);
    const tab = cdp.tabOfSession(sessionId) as number;
    await vi.waitFor(() => expect(seen.detached).toEqual([21]));
    // (the debugger is put back by the first of fifty off-size pictures, which writes the size with the attach)
    for (let each = 0; each < 50; each++) {
      await cdp.offSize(tab);
    }
    expect(metrics(seen.sent)).toHaveLength(2);
    await vi.waitFor(() => expect(seen.detached).toEqual([21, 21]));
    for (let each = 0; each < 50; each++) {
      await cdp.offSize(tab);
    }
    expect(metrics(seen.sent)).toHaveLength(3);
  });

  it("is set again, identically, whenever the debugger comes back after an idle let-go, because Chrome drops it with the debugger", async () => {
    const { seen, cdp, sessionId } = await working(40);
    await vi.waitFor(() => expect(seen.detached).toEqual([21]));
    seen.sent.length = 0;
    await cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId });
    expect(metrics(seen.sent).map((each) => each.params)).toEqual([Page]);
    expect(seen.sent.some((each) => each.method === "Emulation.setFocusEmulationEnabled")).toBe(true);
  });

  it("sends the driver's own size commands for the tab nowhere: it has one size, set and cleared by nothing else", async () => {
    const { seen, cdp, sessionId } = await working(40);
    seen.sent.length = 0;
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 500, height: 900, deviceScaleFactor: 2, mobile: true }, { sessionId });
    await cdp.send("Emulation.clearDeviceMetricsOverride", {}, { sessionId });
    expect(metrics(seen.sent)).toEqual([]);
    expect(cleared(seen.sent)).toEqual([]);
    // and none is replayed when the debugger comes back
    await vi.waitFor(() => expect(seen.detached).toEqual([21]));
    seen.sent.length = 0;
    await cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId });
    expect(metrics(seen.sent).map((each) => each.params)).toEqual([Page]);
  });

  describe("the debugger on a live task's tabs", () => {
    const idle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    it("stays on a tab of a window the edge lists as a live task's, however long it is idle, and parks a tab of a window it does not list", async () => {
      const { seen, cdp } = await working(40);
      named(cdp, "w1");
      cdp.askWindows(undefined, ["w1"]);
      // (3 idle waits and more, with no command)
      await idle(200);
      expect(seen.detached).toEqual([]);
      // the window is no longer a live task's: the tab is idle like any other
      cdp.askWindows(undefined, []);
      await vi.waitFor(() => expect(seen.detached).toEqual([21]));
    });

    it("parks a tab whose window another task holds, and never one listed after the park timer was set", async () => {
      const { seen, cdp } = await working(40);
      named(cdp, "w1");
      cdp.askWindows(undefined, ["w2"]);
      await vi.waitFor(() => expect(seen.detached).toEqual([21]));
      // woken by a command, then listed: it stays on
      await cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId: "tab-21" });
      cdp.askWindows(undefined, ["w1"]);
      seen.detached.length = 0;
      await idle(200);
      expect(seen.detached).toEqual([]);
    });
  });

  it("keeps one size through attach, park, re-attach, a view, a phone's size, a take and hand back, a resize and a focus: every write is the same, none is a clear", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const seen = browser([], [21]);
    seen.displays.push({ workArea: { left: 0, top: 0, width: 1920, height: 1200 } });
    seen.layout.value = { width: 900, height: 557 };
    const cdp = new DebuggerCdp({ log: () => undefined, idleDetachMs: 40 });
    opened.push(cdp);
    const made = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId: made.targetId, flatten: true });
    vi.setSystemTime(Date.now() + 2 * SELF_ACT_MS);
    // park (no live task lists the window), re-attach
    await vi.waitFor(() => expect(seen.detached).toEqual([21]));
    await cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId });
    // a view opens and closes, with the old writers' commands for a phone's shape
    const screencast = { format: "jpeg", quality: 60, maxWidth: 1024, maxHeight: 1024, everyNthFrame: 1 };
    for (const phone of [{ width: 512, height: 1024 }, { width: 1136, height: 512 }, undefined]) {
      await cdp.send("Page.startScreencast", screencast, { sessionId });
      if (phone !== undefined) {
        await cdp.send("Emulation.setDeviceMetricsOverride", { ...phone, deviceScaleFactor: 1, mobile: false }, { sessionId });
      } else {
        await cdp.send("Emulation.clearDeviceMetricsOverride", {}, { sessionId });
      }
      await cdp.send("Page.stopScreencast", {}, { sessionId });
    }
    // a take and a hand back, the window resized, and focused
    cdp.hold(21, true);
    seen.person.focusedWindow = 3;
    seen.person.front.add(21);
    seen.onFocus.call(3);
    seen.onActivated.call({ tabId: 21, windowId: 3 });
    seen.onBounds.call({ id: 3 });
    cdp.hold(21, false);
    seen.onFocus.call(3);
    seen.onBounds.call({ id: 3 });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(cdp.owns(21) || seen.detached.length > 0).toBe(true);
    // two attaches, two identical writes; nothing else ever reached Chrome about the size
    expect(metrics(seen.sent).map((each) => each.params)).toEqual([Page, Page]);
    expect(cleared(seen.sent)).toEqual([]);
  });

  it("opens in a small window in the corner of the display the person is not on, unfocused, and keeps the tab from being discarded", async () => {
    const { seen } = await working();
    // (the page's 1280x800 and the room Chrome's own tab strip, toolbar and debugging bar take, in the bottom-right corner of the larger display)
    expect(seen.windowsMade).toEqual([{ url: "about:blank", focused: false, type: "normal", left: 2776, top: 474, width: 1280, height: 925 }]);
    expect(seen.tabUpdates).toContainEqual({ tabId: 21, properties: { autoDiscardable: false } });
  });

  it("opens the next tab of a window behind the front tab: it takes the front from nobody", async () => {
    const { seen, cdp } = await working();
    await cdp.send("Target.createTarget", { url: "about:blank" });
    expect(seen.tabsMade).toEqual([{ windowId: 3, url: "about:blank", active: false }]);
  });

  it("is still opened, in Chrome's own window, when the browser will not say where the displays are or refuses the bounds", async () => {
    const seen = browser([], [21]);
    const cdp = new DebuggerCdp({ log: () => undefined, idleDetachMs: 10_000 });
    opened.push(cdp);
    await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    expect(seen.windowsMade).toEqual([{ url: "about:blank", focused: false, type: "normal" }]);
  });
});

// Whose a tab is. Sylo's tabs are the ones it made and the ones a page of its own opened in answer to a command of its; the moment the person uses one it is theirs, and
// no path of Sylo's closes it (`#closeOwned`, the one place a tab is removed).
describe("a tab the person uses", () => {
  const opened: DebuggerCdp[] = [];
  const logs: Record<string, unknown>[] = [];
  afterEach(() => {
    vi.useRealTimers();
    for (const cdp of opened.splice(0)) {
      cdp.close();
    }
    logs.length = 0;
  });
  /** Sylo's tab in a window it made; with `past` the moment of its own act (the window it made) is over, so what Chrome reports next is the person's. */
  const own = async (seen: ReturnType<typeof browser>, past = true) => {
    if (!vi.isFakeTimers()) {
      vi.useFakeTimers({ toFake: ["Date"] });
    }
    const cdp = new DebuggerCdp({ log: (_event, fields) => logs.push(fields), idleDetachMs: 1_000_000 });
    opened.push(cdp);
    const made = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId: made.targetId, flatten: true });
    seen.closed.length = 0;
    seen.detached.length = 0;
    if (past) {
      vi.setSystemTime(Date.now() + 2 * SELF_ACT_MS);
    }
    return { cdp, sessionId, targetId: made.targetId };
  };
  /** The person clicks on the tab in the window Sylo made: it becomes the front tab of a window that has the focus. */
  const take = async (seen: ReturnType<typeof browser>, tabId: number) => {
    await watchOn(seen);
    seen.person.focusedWindow = 3;
    seen.person.front.add(tabId);
    hand(seen);
    seen.onFocus.call(3);
    seen.onActivated.call({ tabId, windowId: 3 });
    await handsRead(seen);
  };
  const Idle = 21 * 60_000;

  it("fails the requests Chrome holds paused for it before the debugger comes off, so a take lets none out", async () => {
    vi.useFakeTimers();
    const seen = browser([], [21, 22]);
    const { cdp, sessionId } = await own(seen);
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] }, { sessionId });
    seen.onDebugger.call({ tabId: 21 }, "Fetch.requestPaused", {
      requestId: "pay-1",
      resourceType: "XHR",
      request: { url: "https://shop.example.com/pay", method: "POST" },
      frameId: "target-21",
    });
    seen.onDebugger.call({ tabId: 21 }, "Fetch.requestPaused", {
      requestId: "pay-2",
      resourceType: "XHR",
      request: { url: "https://shop.example.com/pay2", method: "POST" },
      frameId: "target-21",
    });
    await cdp.send("Fetch.continueRequest", { requestId: "pay-2" }, { sessionId });
    seen.sent.length = 0;
    const dbg = (globalThis as unknown as { chrome: { debugger: { detach: (target: { tabId: number }) => Promise<void> } } }).chrome.debugger;
    const original = dbg.detach;
    let failedBeforeDetach: string[] = [];
    dbg.detach = async (target) => {
      failedBeforeDetach = seen.sent.filter((each) => each.method === "Fetch.failRequest").map((each) => (each.params as { requestId: string }).requestId);
      return original(target);
    };
    await take(seen, 21);
    await vi.waitFor(() => expect(seen.detached).toEqual([21]));
    dbg.detach = original;
    expect(failedBeforeDetach).toEqual(["pay-1"]);
  });

  it("is not closed by the idle wait, by the link ending, by the debugger bar being closed or by the driver closing its page, and the debugger comes off it", async () => {
    vi.useFakeTimers();
    const seen = browser([], [21, 22, 23, 24]);
    const { cdp, targetId } = await own(seen);
    await take(seen, 21);
    expect(cdp.owns(21)).toBe(false);
    expect(seen.detached).toContain(21);
    await vi.advanceTimersByTimeAsync(Idle);
    await expect(cdp.send("Target.closeTarget", { targetId })).resolves.toEqual({ success: false });
    await cdp.endAll();
    seen.onDetach.call({ tabId: 21 }, "canceled_by_user");
    await vi.advanceTimersByTimeAsync(10);
    expect(seen.closed).toEqual([]);
  });

  it("is not closed by a worker that starts again and finds its id stored, and the debugger comes off it", async () => {
    const seen = browser([{ tabId: 21, windowId: 3, groupId: 9 }]);
    seen.person.focusedWindow = 3;
    seen.person.front.add(21);
    new DebuggerCdp({ log: () => undefined });
    await vi.waitFor(() => expect(seen.detached).toEqual([21]));
    expect(seen.closed).toEqual([]);
  });

  it("is believed by a worker that starts again only where it was stored: a tab in another tab group, or another window, is the person's", async () => {
    const seen = browser([
      { tabId: 21, windowId: 3, groupId: 9 },
      { tabId: 22, windowId: 3, groupId: 4 },
      { tabId: 23, windowId: 8, groupId: 9 },
      { tabId: 24, windowId: 3 },
      "25",
      25,
    ]);
    seen.person.groupOf.set(22, 77);
    new DebuggerCdp({ log: () => undefined });
    await vi.waitFor(() => expect(seen.closed.sort()).toEqual([21, 24]));
    expect(seen.detached).not.toContain(25);
  });

  it("is not closed on the strength of what Sylo knows alone: one in front in a focused window that no event told of is let go of, not closed", async () => {
    vi.useFakeTimers();
    const seen = browser([], [21, 22]);
    const { cdp } = await own(seen);
    // (the worker slept through the events)
    seen.person.focusedWindow = 3;
    seen.person.front.add(21);
    await vi.advanceTimersByTimeAsync(Idle + 60_000);
    expect(seen.closed).toEqual([]);
    expect(seen.detached).toContain(21);
    expect(cdp.owns(21)).toBe(false);
    expect(logs).toContainEqual(expect.objectContaining({ guard: "kept_person_tab", why: "idle_close", because: "in_use" }));
  });

  it("is closed, not let go of, when it is in front of a focused window only because Sylo brought it there for a view", async () => {
    vi.useFakeTimers();
    const seen = browser([], [21, 22]);
    const { cdp } = await own(seen);
    cdp.selfFront(21, 3);
    seen.person.focusedWindow = 3;
    seen.person.front.add(21);
    await vi.advanceTimersByTimeAsync(Idle + 60_000);
    expect(seen.closed).toContain(21);
    expect(logs).not.toContainEqual(expect.objectContaining({ guard: "kept_person_tab", because: "in_use" }));
  });

  it("is not closed when it is no longer in Sylo's tab group of its window: the person moved it", async () => {
    vi.useFakeTimers();
    const seen = browser([], [21, 22]);
    const { cdp } = await own(seen);
    seen.person.groupOf.set(21, 55);
    await vi.advanceTimersByTimeAsync(Idle + 60_000);
    expect(seen.closed).toEqual([]);
    expect(cdp.owns(21)).toBe(false);
  });

  it("is closed when it is Sylo's and nobody has used it (the control of the cases above)", async () => {
    vi.useFakeTimers();
    const seen = browser([], [21, 22]);
    await own(seen);
    await vi.advanceTimersByTimeAsync(Idle + 60_000);
    expect([...new Set(seen.closed)]).toEqual([21]);
  });

  it("is not a window the next task opens in: after the person works in Sylo's window the next task tab gets a window of its own", async () => {
    const seen = browser([], [21, 22, 23]);
    const { cdp } = await own(seen);
    await cdp.send("Target.createTarget", { url: "about:blank" });
    expect(seen.tabsMade).toHaveLength(1);
    expect(seen.windowsMade).toHaveLength(1);
    await take(seen, 21);
    await cdp.send("Target.createTarget", { url: "about:blank" });
    expect(seen.windowsMade).toHaveLength(2);
    expect(seen.tabsMade).toHaveLength(1);
  });

  it("is not made so by what Sylo does itself: a window it made unfocused, a tab it activates for the driver", async () => {
    const seen = browser([], [21, 22]);
    const { cdp, targetId } = await own(seen, false);
    // Chrome reports the focus and the front tab right behind Sylo's own make of the window
    seen.person.focusedWindow = 3;
    seen.person.front.add(21);
    seen.onFocus.call(3);
    seen.onActivated.call({ tabId: 21, windowId: 3 });
    expect(cdp.owns(21)).toBe(true);
    await cdp.send("Target.activateTarget", { targetId });
    seen.onActivated.call({ tabId: 21, windowId: 3 });
    expect(cdp.owns(21)).toBe(true);
  });

  describe("a tab a page of Sylo's opens", () => {
    const child = { id: 30, windowId: 3, openerTabId: 21, active: false, groupId: -1 };

    it("is the person's when no command of Sylo's was acting on its opener: it is never grouped, attached or closed", async () => {
      const seen = browser([], [21, 30]);
      const { cdp } = await own(seen);
      seen.onCreated.call(child);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(cdp.owns(30)).toBe(false);
      expect(seen.grouped).not.toContain(30);
      expect(seen.attached).not.toContain(30);
      await cdp.endAll();
      expect(seen.closed).not.toContain(30);
    });

    it("is Sylo's when it opens while a command acts on its opener, or just after one", async () => {
      const seen = browser([], [21, 30]);
      const { cdp, sessionId } = await own(seen);
      await cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId });
      seen.onCreated.call(child);
      await vi.waitFor(() => expect(cdp.owns(30)).toBe(true));
      await vi.waitFor(() => expect(seen.grouped).toContain(30));
      await cdp.endAll();
      expect(seen.closed).toContain(30);
    });

    it("is the person's when it opens long after the last command, though it comes from a page of Sylo's", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const seen = browser([], [21, 30]);
      const { cdp, sessionId } = await own(seen);
      await cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId });
      vi.setSystemTime(Date.now() + 5_000);
      seen.onCreated.call(child);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(cdp.owns(30)).toBe(false);
    });

    it("is not Sylo's when it comes up in front of the window the person is working in", async () => {
      const seen = browser([], [21, 30]);
      const { cdp, sessionId } = await own(seen);
      await cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId });
      seen.person.focusedWindow = 3;
      seen.onFocus.call(99);
      seen.onFocus.call(3);
      seen.onCreated.call({ ...child, active: true });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(cdp.owns(30)).toBe(false);
    });
  });

  describe("a look at it is not a take", () => {
    /** Sylo's tab with its hand watch on: the page tells the extension of the person's keys and presses. */
    const watched = async (seen: ReturnType<typeof browser>) => {
      const owned = await own(seen);
      await vi.waitFor(() =>
        expect(seen.sent).toContainEqual(expect.objectContaining({ method: ADD_SCRIPT, params: expect.objectContaining({ worldName: "sylo-hand" }) })),
      );
      await new Promise((resolve) => setTimeout(resolve, 5));
      return owned;
    };
    /** The person clicks on the task's window, or Chrome hands it the focus: its tab comes to the front of the window that has the focus, and nothing is pressed. */
    const look = (seen: ReturnType<typeof browser>, tabId: number) => {
      seen.person.focusedWindow = 3;
      seen.person.front.add(tabId);
      seen.onFocus.call(3);
      seen.onActivated.call({ tabId, windowId: 3 });
    };

    it("keeps the tab Sylo's when its window is focused and it comes to the front, and the tab closes with its task though it is in front of the focused window", async () => {
      const seen = browser([], [21, 22]);
      const { cdp, targetId } = await watched(seen);
      look(seen, 21);
      expect(cdp.owns(21)).toBe(true);
      expect(seen.detached).not.toContain(21);
      expect(logs).not.toContainEqual(expect.objectContaining({ guard: "person_took_tab" }));
      await expect(cdp.send("Target.closeTarget", { targetId })).resolves.toEqual({ success: true });
      expect(seen.closed).toContain(21);
    });

    it("leaves the window one a task tab may be made in after a look", async () => {
      const seen = browser([], [21, 22, 23]);
      const { cdp } = await watched(seen);
      await cdp.send("Target.createTarget", { url: "about:blank" });
      look(seen, 21);
      await cdp.send("Target.createTarget", { url: "about:blank" });
      expect(seen.windowsMade).toHaveLength(1);
      expect(seen.tabsMade).toHaveLength(2);
    });

    it("hands the tab to the person on a key or a press in its page, never on Sylo's own press, and the person's tab is never closed", async () => {
      const seen = browser([], [21, 22]);
      const { cdp, sessionId, targetId } = await watched(seen);
      look(seen, 21);
      // (a command of Sylo's that acts on the page, then the page reports an input just after it: Sylo's own press is a trusted event too)
      await cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId });
      hand(seen);
      await handsRead(seen);
      expect(cdp.owns(21)).toBe(true);
      vi.setSystemTime(Date.now() + 2 * SELF_INPUT_MS);
      hand(seen);
      await handsRead(seen);
      expect(cdp.owns(21)).toBe(false);
      expect(logs).toContainEqual(expect.objectContaining({ guard: "person_took_tab", by: "input" }));
      await vi.waitFor(() => expect(seen.detached).toContain(21));
      await expect(cdp.send("Target.closeTarget", { targetId })).resolves.toEqual({ success: false });
      expect(seen.closed).toEqual([]);
    });

    it("hands the tab to the person on a navigation from Chrome's address bar, not on a page's own or on the tab's first page", async () => {
      const seen = browser([], [21, 22]);
      const history = { value: { currentIndex: 0, entries: [{ transitionType: "typed" }] } };
      const dbg = (globalThis as unknown as { chrome: { debugger: { sendCommand: (...a: unknown[]) => Promise<unknown> } } }).chrome.debugger;
      const original = dbg.sendCommand;
      dbg.sendCommand = async (target: unknown, method: unknown, params?: unknown) =>
        method === "Page.getNavigationHistory" ? history.value : original(target, method, params);
      const { cdp } = await watched(seen);
      const commit = () =>
        seen.onDebugger.call({ tabId: 21 }, "Page.frameNavigated", { frame: { id: "target-21", loaderId: "l", url: "https://example.com/" } });
      commit();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(cdp.owns(21)).toBe(true);
      history.value = { currentIndex: 1, entries: [{ transitionType: "typed" }, { transitionType: "link" }] };
      commit();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(cdp.owns(21)).toBe(true);
      history.value = { currentIndex: 2, entries: [{ transitionType: "typed" }, { transitionType: "link" }, { transitionType: "typed" }] };
      commit();
      await vi.waitFor(() => expect(cdp.owns(21)).toBe(false));
      expect(logs).toContainEqual(expect.objectContaining({ guard: "person_took_tab", by: "navigation" }));
      dbg.sendCommand = original;
    });

    it("sends Sylo's own navigations as links, and takes no tab when its page steps back through its history to an entry that reads as typed", async () => {
      const seen = browser([], [21, 22]);
      const history = {
        value: { currentIndex: 0, entries: [{ id: 1, transitionType: "typed" }] } as {
          currentIndex: number;
          entries: { id: number; transitionType: string }[];
        },
      };
      const dbg = (globalThis as unknown as { chrome: { debugger: { sendCommand: (...a: unknown[]) => Promise<unknown> } } }).chrome.debugger;
      const original = dbg.sendCommand;
      dbg.sendCommand = async (target: unknown, method: unknown, params?: unknown) =>
        method === "Page.getNavigationHistory" ? history.value : original(target, method, params);
      const { cdp, sessionId } = await watched(seen);
      await cdp.send("Page.navigate", { url: "https://example.com/a" }, { sessionId });
      expect(seen.sent).toContainEqual({ method: "Page.navigate", params: { url: "https://example.com/a", transitionType: "link" } });
      const commit = () =>
        seen.onDebugger.call({ tabId: 21 }, "Page.frameNavigated", { frame: { id: "target-21", loaderId: "l", url: "https://example.com/" } });
      // (two entries seen while watched, both as Chrome tells them, the second typed: an older Chrome, or one Sylo navigated before this)
      history.value = {
        currentIndex: 1,
        entries: [
          { id: 1, transitionType: "typed" },
          { id: 2, transitionType: "link" },
        ],
      };
      commit();
      await new Promise((resolve) => setTimeout(resolve, 10));
      history.value = {
        currentIndex: 2,
        entries: [
          { id: 1, transitionType: "typed" },
          { id: 2, transitionType: "link" },
          { id: 3, transitionType: "link" },
        ],
      };
      commit();
      await new Promise((resolve) => setTimeout(resolve, 10));
      // the page's history.back(), twice: to an entry that is not the last, and then forward again to one already seen
      history.value = {
        currentIndex: 1,
        entries: [
          { id: 1, transitionType: "typed" },
          { id: 2, transitionType: "typed" },
          { id: 3, transitionType: "link" },
        ],
      };
      commit();
      await new Promise((resolve) => setTimeout(resolve, 10));
      history.value = {
        currentIndex: 2,
        entries: [
          { id: 1, transitionType: "typed" },
          { id: 2, transitionType: "typed" },
          { id: 3, transitionType: "typed" },
        ],
      };
      commit();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(cdp.owns(21)).toBe(true);
      expect(logs).not.toContainEqual(expect.objectContaining({ guard: "person_took_tab" }));
      dbg.sendCommand = original;
    });

    it("keeps Sylo's own press Sylo's after many more of its commands than a read's worth, while its window is not the person's, and a look after it takes nothing", async () => {
      const seen = browser([], [21, 22]);
      const { cdp, sessionId } = await watched(seen);
      // (Sylo's own click, which the page notes as trusted)
      await cdp.send("Runtime.evaluate", { expression: "document.body.click()" }, { sessionId });
      hand(seen);
      for (let each = 0; each < 24; each++) {
        vi.setSystemTime(Date.now() + 3 * SELF_INPUT_MS);
        await cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId });
      }
      vi.setSystemTime(Date.now() + 3 * SELF_INPUT_MS);
      look(seen, 21);
      await handsRead(seen);
      expect(cdp.owns(21)).toBe(true);
      expect(logs).not.toContainEqual(expect.objectContaining({ guard: "person_took_tab" }));
    });

    /** Sylo's watched tab whose page has a frame below its top one, in its own process: what the frame's notes say, or a frame that can't be read. */
    const framed = async (frame: "pressed" | "unreadable") => {
      const seen = browser([], [21, 22]);
      const dbg = (globalThis as unknown as { chrome: { debugger: { sendCommand: (...a: unknown[]) => Promise<unknown> } } }).chrome.debugger;
      const original = dbg.sendCommand;
      const inFrame: number[] = [];
      // (the frame below the top one: its own world, 78, and its own notes)
      const innerWorld = () => (frame === "pressed" ? { executionContextId: 78 } : Promise.reject(new Error("No frame")));
      const answers: Record<string, (p: { frameId?: string; contextId?: number }) => unknown> = {
        "Page.getFrameTree": () => ({ frameTree: { frame: { id: "target-21" }, childFrames: [{ frame: { id: "inner" } }] } }),
        "Page.createIsolatedWorld": (p) => (p.frameId === "inner" ? innerWorld() : undefined),
        "Runtime.evaluate": (p) => (p.contextId === 78 ? { result: { value: inFrame.splice(0) } } : undefined),
      };
      dbg.sendCommand = async (target: unknown, method: unknown, params?: unknown) =>
        (await answers[String(method)]?.((params ?? {}) as { frameId?: string; contextId?: number })) ?? original(target, method, params);
      return { seen, inFrame, ...(await watched(seen)) };
    };

    it("reads every frame of the page: a press in a frame of its own process is the person's", async () => {
      const { seen, cdp, inFrame } = await framed("pressed");
      look(seen, 21);
      inFrame.push(Date.now());
      await vi.waitFor(() => expect(cdp.owns(21)).toBe(false), { timeout: 3000 });
      expect(logs).toContainEqual(expect.objectContaining({ guard: "person_took_tab", by: "input" }));
    });

    it("keeps a tab in front of the focused window open when a frame of its page can't be read", async () => {
      const { seen, cdp, targetId } = await framed("unreadable");
      look(seen, 21);
      await expect(cdp.send("Target.closeTarget", { targetId })).resolves.toEqual({ success: false });
      expect(seen.closed).toEqual([]);
      expect(logs).toContainEqual(expect.objectContaining({ guard: "kept_person_tab", because: "in_use" }));
    });

    it("treats a page that was loaded before its watch went on as unwatched for a close, until its next document", async () => {
      const seen = browser([], [21, 22]);
      const dbg = (globalThis as unknown as { chrome: { debugger: { sendCommand: (...a: unknown[]) => Promise<unknown> } } }).chrome.debugger;
      const original = dbg.sendCommand;
      const history = { value: { currentIndex: 0, entries: [{ id: 1, url: "https://example.com/", transitionType: "link" }] } };
      dbg.sendCommand = async (target: unknown, method: unknown, params?: unknown) =>
        method === "Page.getNavigationHistory" ? history.value : original(target, method, params);
      const { cdp, targetId } = await watched(seen);
      look(seen, 21);
      // (a look still takes nothing)
      expect(cdp.owns(21)).toBe(true);
      await expect(cdp.send("Target.closeTarget", { targetId })).resolves.toEqual({ success: false });
      expect(logs).toContainEqual(expect.objectContaining({ guard: "kept_person_tab", because: "in_use" }));
      dbg.sendCommand = original;

      logs.length = 0;
      const again = browser([], [21, 22]);
      const dbg2 = (globalThis as unknown as { chrome: { debugger: { sendCommand: (...a: unknown[]) => Promise<unknown> } } }).chrome.debugger;
      const original2 = dbg2.sendCommand;
      dbg2.sendCommand = async (target: unknown, method: unknown, params?: unknown) =>
        method === "Page.getNavigationHistory" ? history.value : original2(target, method, params);
      const second = await watched(again);
      history.value = {
        currentIndex: 1,
        entries: [history.value.entries[0], { id: 2, url: "https://example.com/next", transitionType: "link" }],
      } as typeof history.value;
      again.onDebugger.call({ tabId: 21 }, "Page.frameNavigated", { frame: { id: "target-21", loaderId: "l2", url: "https://example.com/next" } });
      await new Promise((resolve) => setTimeout(resolve, 10));
      look(again, 21);
      await expect(second.cdp.send("Target.closeTarget", { targetId: second.targetId })).resolves.toEqual({ success: true });
      expect(again.closed).toContain(21);
      dbg2.sendCommand = original2;
    });

    it("lets a look take the tab, as before, when its page can't tell of the person's input", async () => {
      const seen = browser([], [21, 22]);
      const dbg = (globalThis as unknown as { chrome: { debugger: { sendCommand: (...a: unknown[]) => Promise<unknown> } } }).chrome.debugger;
      const original = dbg.sendCommand;
      dbg.sendCommand = async (target: unknown, method: unknown, params?: unknown) => {
        if (method === ADD_SCRIPT && (params as { worldName?: string } | undefined)?.worldName === "sylo-hand") {
          throw new Error("no script here");
        }
        return original(target, method, params);
      };
      const { cdp } = await own(seen);
      await new Promise((resolve) => setTimeout(resolve, 10));
      look(seen, 21);
      expect(cdp.owns(21)).toBe(false);
      expect(logs).toContainEqual(expect.objectContaining({ hands: "unwatched" }));
      dbg.sendCommand = original;
    });

    it("lets a worker that starts again close a watched tab the person only looked at, in front of the focused window, once its page's notes tell of nothing", async () => {
      const seen = browser([{ tabId: 21, windowId: 3, groupId: 9, watched: true }], [21]);
      seen.person.focusedWindow = 3;
      seen.person.front.add(21);
      const cdp = new DebuggerCdp({ log: () => undefined });
      await vi.waitFor(() => expect(seen.closed).toEqual([21]));
      expect(seen.sent).toContainEqual(
        expect.objectContaining({ method: "Page.createIsolatedWorld", params: expect.objectContaining({ worldName: "sylo-hand" }) }),
      );
      cdp.close();
    });

    it("keeps, on a worker that starts again, a watched tab in front of the focused window whose page noted a key or a press the old worker never read", async () => {
      const seen = browser([{ tabId: 21, windowId: 3, groupId: 9, watched: true }], [21]);
      seen.person.focusedWindow = 3;
      seen.person.front.add(21);
      // (the person typed in it after the old worker stopped)
      hand(seen);
      const cdp = new DebuggerCdp({ log: (_event, fields) => void logs.push(fields as Record<string, unknown>) });
      await vi.waitFor(() => expect(logs).toContainEqual(expect.objectContaining({ guard: "kept_person_tab", because: "in_use" })));
      expect(seen.handNotes).toEqual([]);
      expect(seen.closed).toEqual([]);
      cdp.close();
    });

    it("keeps, on a worker that starts again, a watched tab in front of the focused window whose notes can't be read", async () => {
      for (const answer of ["fails", "fresh world"]) {
        logs.length = 0;
        const seen = browser([{ tabId: 21, windowId: 3, groupId: 9, watched: true }], [21]);
        seen.person.focusedWindow = 3;
        seen.person.front.add(21);
        const dbg = (globalThis as unknown as { chrome: { debugger: { sendCommand: (...a: unknown[]) => Promise<unknown> } } }).chrome.debugger;
        const original = dbg.sendCommand;
        dbg.sendCommand = async (target: unknown, method: unknown, params?: unknown) => {
          if (method === "Runtime.evaluate" && String((params as { expression?: unknown } | undefined)?.expression).includes("__syloHands")) {
            if (answer === "fails") {
              throw new Error("No frame with given id found");
            }
            return { result: { value: null } };
          }
          return original(target, method, params);
        };
        const cdp = new DebuggerCdp({ log: (_event, fields) => void logs.push(fields as Record<string, unknown>) });
        await vi.waitFor(() => expect(logs).toContainEqual(expect.objectContaining({ guard: "kept_person_tab", because: "in_use" })));
        expect(seen.closed, answer).toEqual([]);
        cdp.close();
        dbg.sendCommand = original;
      }
    });
  });

  it("is never removed by any path but the one: the source holds one chrome.tabs.remove, inside #closeOwned, and no chrome.windows.remove", () => {
    const dir = fileURLToPath(new URL("../src/", import.meta.url));
    const found = readdirSync(dir)
      .filter((name) => name.endsWith(".ts"))
      .map((name) => ({ name, source: readFileSync(`${dir}${name}`, "utf8") }));
    const removes = found.flatMap(({ name, source }) => [...source.matchAll(/chrome\.tabs\.remove\(/g)].map((hit) => ({ name, at: hit.index ?? 0, source })));
    expect(removes).toHaveLength(1);
    const [only] = removes;
    expect(only?.name).toBe("debugger-cdp.ts");
    const start = only?.source.indexOf("async #closeOwned(") ?? -1;
    const end = only?.source.indexOf("\n  }\n", start) ?? -1;
    expect(start).toBeGreaterThan(0);
    expect(only?.at).toBeGreaterThan(start);
    expect(only?.at).toBeLessThan(end);
    expect(found.some(({ source }) => source.includes("chrome.windows.remove"))).toBe(false);
  });
});

// Take control. In Chrome itself, a tab the person holds for the task is not let go of when they work in it: no path closes it, its page keeps Sylo's one size (a window
// smaller than the page shows its top-left corner), and it goes back to the task on the hand back.
describe("a tab the person holds for the task", () => {
  const opened: DebuggerCdp[] = [];
  afterEach(() => {
    vi.useRealTimers();
    for (const cdp of opened.splice(0)) {
      cdp.close();
    }
  });
  const metrics = (sent: { method: string; params?: Record<string, unknown> }[]) => sent.filter((each) => each.method === "Emulation.setDeviceMetricsOverride");
  const cleared = (sent: { method: string }[]) => sent.filter((each) => each.method === "Emulation.clearDeviceMetricsOverride");
  async function held() {
    if (!vi.isFakeTimers()) {
      vi.useFakeTimers({ toFake: ["Date"] });
    }
    const seen = browser([], [21, 22]);
    seen.displays.push({ workArea: { left: 0, top: 0, width: 1920, height: 1200 } });
    seen.layout.value = { width: 900, height: 557 };
    const cdp = new DebuggerCdp({ log: () => undefined, idleDetachMs: 1_000_000 });
    opened.push(cdp);
    const made = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId: made.targetId, flatten: true });
    // (the moment of Sylo's own act, the window it made, is over)
    vi.setSystemTime(Date.now() + 2 * SELF_ACT_MS);
    return { seen, cdp, sessionId, targetId: made.targetId };
  }
  const person = async (seen: ReturnType<typeof browser>) => {
    await watchOn(seen);
    seen.person.focusedWindow = 3;
    seen.person.front.add(21);
    hand(seen);
    seen.onFocus.call(3);
    seen.onActivated.call({ tabId: 21, windowId: 3 });
    await handsRead(seen);
  };

  it("stays Sylo's when the person works in it in Chrome, with the page's size untouched when they take it, resize the window and hand it back", async () => {
    const { seen, cdp } = await held();
    cdp.hold(21, true);
    seen.sent.length = 0;
    await person(seen);
    seen.onBounds.call({ id: 3 });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(cdp.owns(21)).toBe(true);
    expect(seen.detached).not.toContain(21);
    // the hand back
    cdp.hold(21, false);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(metrics(seen.sent)).toEqual([]);
    expect(cleared(seen.sent)).toEqual([]);
    expect(cdp.owns(21)).toBe(true);
  });

  it("is never closed while the person holds it: not by the idle wait, nor by the driver closing its page", async () => {
    vi.useFakeTimers();
    const { seen, cdp, targetId } = await held();
    cdp.hold(21, true);
    seen.closed.length = 0;
    await vi.advanceTimersByTimeAsync(21 * 60_000 + 60_000);
    expect(seen.closed).toEqual([]);
    expect(cdp.owns(21)).toBe(true);
    await expect(cdp.send("Target.closeTarget", { targetId })).resolves.toEqual({ success: false });
    expect(seen.closed).toEqual([]);
  });

  it("is let go of, not closed, when the link ends while the person holds it", async () => {
    const { seen, cdp } = await held();
    cdp.hold(21, true);
    seen.closed.length = 0;
    await cdp.endAll();
    expect(seen.closed).toEqual([]);
    expect(seen.detached).toContain(21);
  });

  it("is not a take when Sylo brought it to the front itself for the person's view", async () => {
    const { seen, cdp } = await held();
    cdp.hold(21, true);
    seen.sent.length = 0;
    cdp.selfFront(21, 3);
    await person(seen);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(cleared(seen.sent)).toEqual([]);
    expect(cdp.owns(21)).toBe(true);
  });

  it("is let go of like any other tab once nobody holds it", async () => {
    const { seen, cdp } = await held();
    cdp.hold(21, true);
    cdp.hold(21, false);
    await person(seen);
    expect(cdp.owns(21)).toBe(false);
    expect(seen.detached).toContain(21);
  });
});

// A task that asks for the person (`Desired.asking`, the edge's word): the tabs of its window are held for it, as Take control in a view holds one. The person who focuses such a
// tab in Chrome keeps it for the task, with the page's size untouched; nothing closes it; and when the ask ends it goes back to the task.
describe("a tab whose task asks for the person", () => {
  const opened: DebuggerCdp[] = [];
  afterEach(() => {
    vi.useRealTimers();
    for (const cdp of opened.splice(0)) {
      cdp.close();
    }
  });
  const metrics = (sent: { method: string; params?: Record<string, unknown> }[]) => sent.filter((each) => each.method === "Emulation.setDeviceMetricsOverride");
  const cleared = (sent: { method: string }[]) => sent.filter((each) => each.method === "Emulation.clearDeviceMetricsOverride");
  async function asked(window = "w1") {
    if (!vi.isFakeTimers()) {
      vi.useFakeTimers({ toFake: ["Date"] });
    }
    const seen = browser([], [21, 22]);
    seen.displays.push({ workArea: { left: 0, top: 0, width: 1920, height: 1200 } });
    seen.layout.value = { width: 900, height: 557 };
    const cdp = new DebuggerCdp({ log: () => undefined, idleDetachMs: 1_000_000 });
    opened.push(cdp);
    const made = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId: made.targetId, flatten: true });
    // (the driver says which window the tab is in: `w1`)
    cdp.windowOf((session) => (session === sessionId ? "w1" : undefined));
    cdp.askWindows([window]);
    vi.setSystemTime(Date.now() + 2 * SELF_ACT_MS);
    return { seen, cdp, sessionId, targetId: made.targetId };
  }
  const person = async (seen: ReturnType<typeof browser>) => {
    await watchOn(seen);
    seen.person.focusedWindow = 3;
    seen.person.front.add(21);
    hand(seen);
    seen.onFocus.call(3);
    seen.onActivated.call({ tabId: 21, windowId: 3 });
    await handsRead(seen);
  };

  it("is kept when the person focuses it in Chrome, with the page's size untouched, and goes back to the task when the ask ends", async () => {
    const { seen, cdp } = await asked();
    seen.sent.length = 0;
    await person(seen);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(cdp.owns(21)).toBe(true);
    expect(seen.detached).not.toContain(21);
    expect(seen.closed).toEqual([]);
    // the ask ends: nothing is written
    cdp.askWindows([]);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(metrics(seen.sent)).toEqual([]);
    expect(cleared(seen.sent)).toEqual([]);
    expect(cdp.owns(21)).toBe(true);
    // and it is the person's like any other tab once nothing holds it: the next time they take it, Sylo lets go
    hand(seen);
    seen.onActivated.call({ tabId: 21, windowId: 3 });
    await handsRead(seen);
    expect(cdp.owns(21)).toBe(false);
  });

  it("is let go of like any other tab when the window that asks is another one, or none asks", async () => {
    const other = await asked("w2");
    await person(other.seen);
    expect(other.cdp.owns(21)).toBe(false);
    expect(other.seen.detached).toContain(21);
  });

  it("is never closed while its task asks: not by the idle wait, nor by the driver closing its page", async () => {
    vi.useFakeTimers();
    const { seen, cdp, targetId } = await asked();
    seen.closed.length = 0;
    await vi.advanceTimersByTimeAsync(21 * 60_000 + 60_000);
    expect(seen.closed).toEqual([]);
    expect(cdp.owns(21)).toBe(true);
    await expect(cdp.send("Target.closeTarget", { targetId })).resolves.toEqual({ success: false });
    expect(seen.closed).toEqual([]);
  });

  it("survives the idle sweeps however long it was unused while its task asks, and is not closed in the first sweep after the ask ends, only one idle wait later", async () => {
    vi.useFakeTimers();
    const { seen, cdp } = await asked();
    seen.closed.length = 0;
    // (two hours of sweeps with the last command of the task two hours old)
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
    expect(seen.closed).toEqual([]);
    expect(cdp.owns(21)).toBe(true);
    // the ask ends: the idle clock starts again at that moment, so the next sweeps do not close it
    cdp.askWindows([]);
    await vi.advanceTimersByTimeAsync(18 * 60_000);
    expect(seen.closed).toEqual([]);
    expect(cdp.owns(21)).toBe(true);
    // and an idle wait after that it is closed like any tab of Sylo's
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(seen.closed).toContain(21);
  });

  it("starts its idle clock again when Take control hands it back, even though its window never asked", async () => {
    vi.useFakeTimers();
    const { seen, cdp } = await asked("w2");
    cdp.hold(21, true);
    seen.closed.length = 0;
    await vi.advanceTimersByTimeAsync(25 * 60_000);
    expect(seen.closed).toEqual([]);
    cdp.hold(21, false);
    await vi.advanceTimersByTimeAsync(18 * 60_000);
    expect(seen.closed).toEqual([]);
    expect(cdp.owns(21)).toBe(true);
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(seen.closed).toContain(21);
  });

  it("keeps the asked set, less the windows a state with no word on the asks no longer lists", async () => {
    const { seen, cdp } = await asked();
    cdp.askWindows(undefined, ["w1"]);
    await person(seen);
    expect(cdp.owns(21)).toBe(true);
    // the task ended while the edge could not say: the next state no longer lists its window, so the tab goes back, and is the person's like any other
    cdp.askWindows(undefined, []);
    hand(seen);
    seen.onActivated.call({ tabId: 21, windowId: 3 });
    await handsRead(seen);
    expect(cdp.owns(21)).toBe(false);
  });

  it("is closed like any tab of Sylo's when the link ends, as the ask ends with it, unless the person worked in it", async () => {
    const { seen, cdp } = await asked();
    seen.closed.length = 0;
    await cdp.endAll();
    expect(seen.closed).toContain(21);
    const kept = await asked();
    await person(kept.seen);
    expect(kept.cdp.owns(21)).toBe(true);
    // (they are in another tab by now: the live check would not save this one)
    kept.seen.person.front.delete(21);
    kept.seen.person.front.add(22);
    kept.seen.closed.length = 0;
    await kept.cdp.endAll();
    expect(kept.seen.closed).toEqual([]);
    expect(kept.seen.detached).toContain(21);
  });

  it("stays held while Take control in a view still holds it after the ask ends, with nothing written, and is the person's once nothing holds it", async () => {
    const { seen, cdp } = await asked();
    cdp.hold(21, true);
    await person(seen);
    seen.sent.length = 0;
    cdp.askWindows([]);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(cdp.owns(21)).toBe(true);
    cdp.hold(21, false);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(metrics(seen.sent)).toEqual([]);
    expect(cleared(seen.sent)).toEqual([]);
    hand(seen);
    seen.onActivated.call({ tabId: 21, windowId: 3 });
    await handsRead(seen);
    expect(cdp.owns(21)).toBe(false);
  });
});

// Every way the debugger comes off a tab fails the requests Chrome holds paused for it first: a payment hold or a navigation of Sylo's never continues because the debugger left.
describe("requests held paused when the debugger comes off a tab", () => {
  const opened: DebuggerCdp[] = [];
  afterEach(() => {
    vi.useRealTimers();
    for (const cdp of opened.splice(0)) {
      cdp.close();
    }
  });
  async function paused(idleDetachMs = 1_000_000) {
    const seen = browser([], [21, 22]);
    const cdp = new DebuggerCdp({ log: () => undefined, idleDetachMs });
    opened.push(cdp);
    const made = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId: made.targetId, flatten: true });
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] }, { sessionId });
    seen.onDebugger.call({ tabId: 21 }, "Fetch.requestPaused", {
      requestId: "pay-1",
      resourceType: "XHR",
      request: { url: "https://shop.example.com/pay", method: "POST" },
      frameId: "target-21",
    });
    seen.sent.length = 0;
    // what had been failed when the debugger came off the tab
    const failed: { at: string[] } = { at: [] };
    const dbg = (globalThis as unknown as { chrome: { debugger: { detach: (target: { tabId: number }) => Promise<void> } } }).chrome.debugger;
    const original = dbg.detach;
    dbg.detach = async (target) => {
      failed.at = seen.sent.filter((each) => each.method === "Fetch.failRequest").map((each) => (each.params as { requestId: string }).requestId);
      return original(target);
    };
    return {
      seen,
      cdp,
      failed,
      restore: () => {
        dbg.detach = original;
      },
    };
  }

  it("when the worker closes its debugger", async () => {
    const { seen, cdp, failed, restore } = await paused();
    cdp.close();
    await vi.waitFor(() => expect(seen.detached).toContain(21));
    restore();
    expect(failed.at).toEqual(["pay-1"]);
  });

  it("is not parked while a young request is held paused, and is parked, the request failed, once it is older than the payment hold", async () => {
    vi.useFakeTimers();
    const { seen, failed, restore } = await paused(1000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(seen.detached).toEqual([]);
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(seen.detached).toEqual([21]);
    restore();
    expect(failed.at).toEqual(["pay-1"]);
  });

  it("when the link ends and the tab is kept for the person", async () => {
    const { seen, cdp, failed, restore } = await paused();
    cdp.hold(21, true);
    await cdp.endAll();
    await vi.waitFor(() => expect(seen.detached).toContain(21));
    restore();
    expect(failed.at).toEqual(["pay-1"]);
  });
});

describe("the debugger comes off a tab in one place", () => {
  it("holds one chrome.debugger.detach in src, inside #detach, which fails what is paused first", () => {
    const dir = fileURLToPath(new URL("../src/", import.meta.url));
    const found = readdirSync(dir)
      .filter((name) => name.endsWith(".ts"))
      .map((name) => ({ name, source: readFileSync(`${dir}${name}`, "utf8") }));
    const detaches = found.flatMap(({ name, source }) =>
      [...source.matchAll(/chrome\.debugger\.detach\(/g)].map((hit) => ({ name, at: hit.index ?? 0, source })),
    );
    expect(detaches).toHaveLength(1);
    const [only] = detaches;
    expect(only?.name).toBe("debugger-cdp.ts");
    const start = only?.source.indexOf("async #detach(") ?? -1;
    const end = only?.source.indexOf("\n  }\n", start) ?? -1;
    expect(start).toBeGreaterThan(0);
    expect(only?.at).toBeGreaterThan(start);
    expect(only?.at).toBeLessThan(end);
    expect(only?.source.slice(start, only.at)).toContain("Fetch.failRequest");
  });
});

// The browser-box spec, change `no-sylo-origins`: a tab of Sylo's, one it made or one a page of its own opened that it adopted (`ADOPT_MS`), loads neither the
// Sylo app nor its key page from its first load; the person's own tabs are never touched.
describe("the Sylo app and its key page in Sylo's tabs", () => {
  const opened: DebuggerCdp[] = [];
  afterEach(() => {
    for (const cdp of opened.splice(0)) {
      cdp.close();
    }
  });
  const refused = refusedOrigins({ env: "staging" });
  // Whether the rules a write made let a document to `url` load in `tabId` (RE2 and JavaScript read these patterns alike; the highest priority decides).
  const loadsIn = (rules: readonly NetworkRule[], tabId: number, url: string): boolean => {
    const matching = rules.filter(
      (rule) => rule.condition.tabIds.includes(tabId) && (rule.condition.regexFilter === undefined || new RegExp(rule.condition.regexFilter, "i").test(url)),
    );
    if (matching.length === 0) {
      return true;
    }
    const top = Math.max(...matching.map((rule) => rule.priority));
    return matching.filter((rule) => rule.priority === top).every((rule) => rule.action.type === "allow");
  };
  const covering = (seen: ReturnType<typeof browser>, tabId: number): NetworkRule[] | undefined =>
    seen.ruleWrites.map((write) => (write.addRules ?? []) as NetworkRule[]).find((rules) => rules.some((rule) => rule.condition.tabIds.includes(tabId)));
  const own = async () => {
    const cdp = new DebuggerCdp({ log: () => undefined, idleDetachMs: 1_000_000, syloOrigins: refused });
    opened.push(cdp);
    const made = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId: made.targetId, flatten: true });
    return { cdp, sessionId };
  };
  const popup = { id: 30, windowId: 3, openerTabId: 21, active: false, groupId: -1 };

  it("are refused by the network rules to a pop-up Sylo adopts before the debugger is on it, and to every frame of it", async () => {
    const seen = browser([], [21, 30]);
    const { cdp, sessionId } = await own();
    await cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId });
    // Chrome is slow to put the debugger on the pop-up: the rules are on it meanwhile, as its first load starts.
    let attach: () => void = () => undefined;
    seen.holdAttach.next = new Promise<void>((resolve) => {
      attach = resolve;
    });
    seen.onCreated.call(popup);
    await vi.waitFor(() => expect(covering(seen, 30)).toBeDefined());
    expect(seen.attached).not.toContain(30);
    const rules = covering(seen, 30);
    expect(rules?.find((rule) => rule.id === SYLO_RULE)?.condition.tabIds).toContain(30);
    for (const origin of refused) {
      expect(loadsIn(rules ?? [], 30, `${origin}/`), origin).toBe(false);
    }
    expect(loadsIn(rules ?? [], 30, "https://shop.example.com/")).toBe(true);
    attach();
    await vi.waitFor(() => expect(seen.grouped).toContain(30));
  });

  it("shut a pop-up whose first load was one, before the guard was on it, and send it nothing to load or read", async () => {
    const seen = browser([], [21, 30]);
    seen.answers.set("Page.getNavigationHistory", (target) =>
      target.tabId === 30 ? { currentIndex: 0, entries: [{ url: `${PRODUCTION_APP_ORIGIN}/`, transitionType: "link" }] } : undefined,
    );
    const { cdp, sessionId } = await own();
    await cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId });
    const before = seen.sent.length;
    seen.onCreated.call(popup);
    await vi.waitFor(() => expect(seen.closed).toContain(30));
    expect(seen.sent.slice(before).some((each) => each.method === "Page.navigate")).toBe(false);
    // (what the adoption still has to do runs out before the browser goes)
    await new Promise((resolve) => setTimeout(resolve, 50));
  });

  it("hold a frame of the key page before its document runs, and never let it run: the tab is shut, and the driver hears nothing of it", async () => {
    const seen = browser([], [21]);
    const { cdp } = await own();
    const told: string[] = [];
    cdp.on((each) => told.push(each.method));
    seen.onDebugger.call({ tabId: 21 }, "Target.attachedToTarget", {
      sessionId: "keys-1",
      targetInfo: { targetId: "F9", url: `${DEV_KEY_PAGE}/`, type: "iframe" },
      waitingForDebugger: true,
    });
    await vi.waitFor(() => expect(seen.closed).toContain(21));
    expect(seen.sent.some((each) => each.method === "Runtime.runIfWaitingForDebugger")).toBe(false);
    expect(seen.bypassed.some((each) => each.session === "keys-1")).toBe(false);
    expect(told).not.toContain("Target.attachedToTarget");
  });

  it("let any other frame Chrome held run once its gate is on", async () => {
    const seen = browser([], [21]);
    await own();
    seen.onDebugger.call({ tabId: 21 }, "Target.attachedToTarget", {
      sessionId: "w-1",
      targetInfo: { targetId: "F2", url: "https://widgets.example.net/", type: "iframe" },
      waitingForDebugger: true,
    });
    await vi.waitFor(() => expect(seen.sent.some((each) => each.method === "Runtime.runIfWaitingForDebugger")).toBe(true));
    expect(seen.closed).not.toContain(21);
  });

  it("are not refused in a tab of the person's: it is never covered by the rules nor attached, though a page of Sylo's opened it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const seen = browser([], [21, 30]);
      const { cdp, sessionId } = await own();
      await cdp.send("Runtime.evaluate", { expression: "1" }, { sessionId });
      // Long after Sylo's last command: the person's own tab, whatever it loads.
      vi.setSystemTime(Date.now() + 60_000);
      seen.onCreated.call(popup);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(cdp.owns(30)).toBe(false);
      expect(seen.attached).not.toContain(30);
      expect(covering(seen, 30)).toBeUndefined();
      // Sylo's own tab is covered, and the rule names its tab alone.
      const sylo = seen.ruleWrites.flatMap((write) => (write.addRules ?? []) as NetworkRule[]).filter((rule) => rule.id === SYLO_RULE);
      expect(sylo.length).toBeGreaterThan(0);
      for (const rule of sylo) {
        expect(rule.condition.tabIds).toEqual([21]);
      }
      for (const origin of [STAGING_APP_ORIGIN, DEV_APP_ORIGIN, PRODUCTION_KEY_PAGE]) {
        expect(loadsIn(covering(seen, 30) ?? [], 30, `${origin}/`), origin).toBe(true);
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
