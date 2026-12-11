// The person's hold in their own Chrome, end to end through `ExtensionRuntime.run`: the extension's runtime, its views and the box's driver over a
// scripted Chrome of several windows. While a view's person holds the first window, a call there is refused `person_active` and another task's window
// goes on (rule 51); a fill is decided by its pending fill's own tab, a tab of another window in the person's Chrome window counts as theirs, and a
// new window opens beside theirs without taking the front.
import type { ViewDown } from "@sylo/protocol/box/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserDriver, type FillPlace } from "../../browser/src/broker/browser.ts";
import type { RunningCall } from "../../browser/src/broker/calls.ts";
import type { CdpEvent } from "../../browser/src/broker/cdp.ts";
import { FakeChrome } from "../../browser/src/broker/windows.fixtures.ts";
import type { DebuggerCdp } from "../src/debugger-cdp.ts";
import { ExtensionRuntime } from "../src/runtime.ts";
import { ScreencastViews, type ViewChannel } from "../src/views.ts";

const SHOP = "https://shop.example.com/";

let counter = 0;
const call = (op: string, args: Record<string, unknown> = {}): RunningCall =>
  ({ callId: `c${++counter}`, op, args, deadline: Date.now() + 20_000, cancelled: new AbortController().signal, connection: 1, minor: 21 }) as RunningCall;

/** What a call came to: its text, or the outcome and code it ended with. */
type Came = { readonly text: string } | { readonly outcome: string; readonly code?: string };
type Run = (op: string, args?: Record<string, unknown>) => Promise<Came>;

async function world() {
  const fake = new FakeChrome();
  /** How many times the runtime ended all of Sylo's work in this Chrome (`DebuggerCdp.endAll`). */
  const finished = { count: 0 };
  const listeners: ((event: CdpEvent) => void)[] = [];
  // The fake Chrome as the extension's debugger port: the same commands, and the few calls the runtime makes of the port itself.
  const cdp = Object.assign(fake, {
    offSize: async () => undefined,
    count: () => undefined,
    note: () => undefined,
    begin: () => undefined,
    applied: () => undefined,
    closedBy: () => undefined,
    between: async (apply: () => Promise<void>) => apply(),
    end: () => undefined,
    tabOfSession: () => 7,
    commitsOf: () => 0,
    drawnScaleOf: () => 1,
    restoreViewport: async () => undefined,
    deviceMetricsOf: () => undefined,
    hold: () => undefined,
    selfFront: () => undefined,
    stageUpload: () => "token",
    dropUpload: () => undefined,
    endAll: async () => {
      finished.count += 1;
    },
  });
  const base = cdp.on.bind(cdp);
  cdp.on = (listener: (event: CdpEvent) => void) => {
    listeners.push(listener);
    return base(listener);
  };
  const send = cdp.send.bind(cdp);
  cdp.send = async (method: string, params: Record<string, unknown> = {}, options = {}) =>
    method === "Page.captureScreenshot" ? { data: "/9j//gAC/8AACwgAUABkAQERAP/Z" } : send(method, params, options);
  const sent: ViewDown[] = [];
  const channel: ViewChannel = {
    pinned: async () => true,
    expect: () => undefined,
    forget: () => undefined,
    send: (_, down) => {
      sent.push(down);
      return true;
    },
    listed: async () => true,
  };
  const views = new ScreencastViews(cdp as unknown as DebuggerCdp, channel, undefined, { width: 100, height: 80 });
  const filler = { makeKey: () => ({ key: new Uint8Array(32), open: () => ({ ok: false as const, code: "none" }), drop: () => undefined }) };
  const runtime = new ExtensionRuntime({
    cdp: cdp as unknown as DebuggerCdp,
    views,
    start: "AAAAAAAAAAAAAAAAAAAAAA",
    log: () => undefined,
    filler,
  });
  const run = async (op: string, args: Record<string, unknown> = {}): Promise<Came> => {
    try {
      return { text: await runtime.run(call(op, args)) };
    } catch (error) {
      const { outcome, code } = error as { outcome: string; code?: string };
      return { outcome, ...(code === undefined ? {} : { code }) };
    }
  };
  /** The tab a window shows, as the fake Chrome has it. */
  const tabOf = (window: number): string => {
    const found = [...fake.targets.values()].find((each) => each.window === window);
    if (found === undefined) {
      throw new Error(`no tab in window ${window}`);
    }
    return found.id;
  };
  const sessionOf = (window: number): string => fake.targets.get(tabOf(window))?.session ?? "";
  /** The person's device draws a picture of the view's tab and asks for the browser, then your Sylo hands it over. */
  const give = async (view: string, window: number, args: Record<string, unknown> = {}): Promise<void> => {
    expect(await run("view_open", { view, run: "r1", ...args })).toHaveProperty("text");
    await views.opened(view);
    for (const listener of listeners) {
      listener({
        method: "Page.screencastFrame",
        params: { data: "/9j//gAC/8AACwgAUABkAQERAP/Z", sessionId: 1, metadata: { deviceWidth: 100, deviceHeight: 80 } },
        sessionId: sessionOf(window),
      });
    }
    await vi.waitFor(() => expect(sent.some((down) => down.kind === "frame")).toBe(true));
    const seq = sent.filter((down): down is Extract<ViewDown, { kind: "frame" }> => down.kind === "frame").at(-1)?.seq ?? 0;
    await views.input(view, { kind: "take", seen: seq });
    expect(await run("view_control", { view, control: "person" })).toHaveProperty("text");
    expect(views.control).toBe("person");
  };
  const back = async (view: string): Promise<void> => {
    expect(await run("view_control", { view, control: "sylo" })).toHaveProperty("text");
    expect(views.control).toBe("sylo");
  };
  // task A works in w1, task B in w2, each in a Chrome window of its own
  expect(await run("open", { url: `${SHOP}held` })).toHaveProperty("text");
  expect(await run("window_new", { url: `${SHOP}other` })).toHaveProperty("text");
  return { fake, run, give, back, tabOf, views, runtime, finished };
}

describe("the person's hold in their own Chrome, through ExtensionRuntime.run", () => {
  beforeEach(() => {
    const store: Record<string, unknown> = {};
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        session: {
          get: async (keys: string[]) => Object.fromEntries(keys.map((key) => [key, store[key]])),
          set: async (items: Record<string, unknown>) => void Object.assign(store, items),
        },
      },
      tabs: { get: async () => ({ windowId: 1 }), update: async () => undefined, onActivated: { addListener: () => undefined } },
      windows: { update: async () => undefined },
    };
  });
  afterEach(() => {
    vi.restoreAllMocks();
    (globalThis as { chrome?: unknown }).chrome = undefined;
  });

  it("refuses a call in the held window, named or not, and runs the same call in another task's window", async () => {
    const { run, give, back } = await world();
    await give("v1", 1);
    expect(await run("press", { keys: "tab" })).toMatchObject({ outcome: "refused", code: "person_active" });
    expect(await run("press", { window: "w1", keys: "tab" })).toMatchObject({ outcome: "refused", code: "person_active" });
    expect(await run("press", { window: "w2", keys: "tab" })).toHaveProperty("text");
    await back("v1");
    expect(await run("press", { keys: "tab" })).toHaveProperty("text");
  });

  it("holds the window a view was opened on, and lets the first window's task go on", async () => {
    const { run, give, back } = await world();
    await give("v1", 2, { window: "w2" });
    expect(await run("press", { window: "w2", keys: "tab" })).toMatchObject({ outcome: "refused", code: "person_active" });
    expect(await run("press", { keys: "tab" })).toHaveProperty("text");
    expect(await run("press", { window: "w1", keys: "tab" })).toHaveProperty("text");
    await back("v1");
    expect(await run("press", { window: "w2", keys: "tab" })).toHaveProperty("text");
  });

  it("opens a window beside the person's, unfocused, and closes another task's, but not theirs", async () => {
    const { fake, run, give } = await world();
    await give("v1", 1);
    const before = fake.active;
    expect(await run("window_new", { url: `${SHOP}third` })).toMatchObject({ text: expect.stringContaining('"window":"w3"') });
    expect(fake.sentOf("Target.createTarget").at(-1)?.params).toMatchObject({ newWindow: true, background: true });
    expect(fake.active).toBe(before);
    expect(await run("window_close", { window: "w1" })).toMatchObject({ outcome: "refused", code: "person_active" });
    expect(await run("window_close", { window: "w3" })).toHaveProperty("text");
  });

  it("lets go of a hold the edge's desired state does not list: the window closes and a view opens, where before nothing but a hand-back did", async () => {
    const { run, give, views } = await world();
    await give("v1", 2, { window: "w2" });
    expect(await run("window_close", { window: "w2" })).toMatchObject({ outcome: "refused", code: "person_active" });
    await views.apply([]);
    expect(views.control).toBe("sylo");
    expect(await run("view_open", { view: "v2", run: "r1", window: "w2" })).toHaveProperty("text");
    expect(await run("window_close", { window: "w2" })).toHaveProperty("text");
  });

  // The edge lists the windows live tasks work in, at every admission and after every task end; every other window Sylo made is closed.
  it("Admission desired windows [] closes w1 and w2 that Sylo made", async () => {
    const { runtime, finished } = await world();
    expect(runtime.windows()).toEqual(["w1", "w2"]);
    await runtime.applyWindows([]);
    expect(finished.count).toBe(1);
    // the driver that knew the windows is let go of: a later call attaches a new one in a window of its own
    expect(runtime.windows()).toEqual([]);
  });

  it("lets the window names go with the work: the driver let go of names its windows again, and none of the names is an earlier run's", async () => {
    const { runtime, views, finished } = await world();
    const forget = vi.spyOn(views, "forgetWindows");
    await runtime.applyWindows([]);
    expect(finished.count).toBe(1);
    expect(forget).toHaveBeenCalledTimes(1);
  });

  it("closes only the windows it had when the state arrived, when told which: a window a task opened since is the edge's newer word", async () => {
    const { runtime, finished } = await world();
    expect(runtime.windows()).toEqual(["w1", "w2"]);
    await runtime.applyWindows([], ["w1"]);
    expect(runtime.windows()).toEqual(["w2"]);
    expect(finished.count).toBe(0);
  });

  it("closes the windows the edge does not list, w1 included, and never one it lists", async () => {
    const { fake, runtime, run, finished } = await world();
    await runtime.applyWindows(["w2"]);
    expect(runtime.windows()).toEqual(["w2"]);
    expect([...fake.targets.values()].map((each) => each.window)).toEqual([2]);
    expect(finished.count).toBe(0);
    // the same state again closes nothing more, and a window that is listed and not there is no reason to close one that is
    await runtime.applyWindows(["w2"]);
    await runtime.applyWindows(["w2", "w9"]);
    expect(runtime.windows()).toEqual(["w2"]);
    expect(await run("tabs_list", { window: "w2" })).toHaveProperty("text");
  });

  it("does not close the window the person holds, nor finish while they hold it", async () => {
    const { runtime, give, finished } = await world();
    await give("v1", 2, { window: "w2" });
    // w2 is held and listed by nobody: it stays, and w1 (not theirs) closes; Sylo's work is not over while they hold a window
    await runtime.applyWindows(["w1"]);
    expect(runtime.windows()).toEqual(["w1", "w2"]);
    await runtime.applyWindows([]);
    expect(runtime.windows()).toEqual(["w2"]);
    expect(finished.count).toBe(0);
  });

  it("opens a view for another task's window while the person holds the first, and closes that window", async () => {
    const { run, give } = await world();
    await give("v1", 1, { window: "w1" });
    expect(await run("view_open", { view: "v2", run: "r1", window: "w1" })).toMatchObject({ outcome: "refused", code: "person_active" });
    expect(await run("view_open", { view: "v3", run: "r2", window: "w2" })).toHaveProperty("text");
    expect(await run("window_close", { window: "w2" })).toHaveProperty("text");
  });

  it("refuses another window's call once a link of its page opened a tab in the person's Chrome window", async () => {
    const { fake, run, give, back, tabOf } = await world();
    await give("v1", 1);
    expect(await run("press", { window: "w2", keys: "tab" })).toHaveProperty("text");
    // a pop-up of w2's page opens a link, which Chrome puts in the tabbed window it last had active: the person's
    fake.linkInto(tabOf(2), 1);
    await vi.waitFor(async () => expect(await run("press", { window: "w2", keys: "tab" })).toMatchObject({ outcome: "refused", code: "person_active" }));
    // what only looks still runs, and the window's call runs again once the hand-back is made
    expect(await run("tabs_list", { window: "w2" })).toHaveProperty("text");
    await back("v1");
    expect(await run("press", { window: "w2", keys: "tab" })).toHaveProperty("text");
  });

  describe("a fill", () => {
    /** A password field in the tab of `target` offered for `run`: the pending fill whose id the fill names. */
    const offered = async (run: Run, target: string, runId: string): Promise<string> => {
      vi.spyOn(BrowserDriver.prototype, "fillPlace").mockResolvedValue({
        field: { key: "k", targetId: target, frameId: target, loaderId: `L${target}`, backendNodeId: 1, session: "S1" },
        username: undefined,
        kind: "password",
        origin: "https://shop.example.com",
        top: "https://shop.example.com",
        topLoader: `L${target}`,
      } satisfies FillPlace);
      const offer = await run("fill_offer", { run: runId });
      if (!("text" in offer)) {
        throw new Error("the offer was refused");
      }
      return String(JSON.parse(offer.text).fill);
    };

    it("is refused when its pending fill is in a tab of the held window, and not when it is in another window's", async () => {
      const { run, give, tabOf } = await world();
      const inHeld = await offered(run, tabOf(1), "r1");
      const inOther = await offered(run, tabOf(2), "r2");
      await give("v1", 1);
      // the fill names no window (rule 121): its pending fill's tab says whose it is
      expect(await run("fill", { run: "r1", fill: inHeld, sealed: "AAAA" })).toMatchObject({ outcome: "refused", code: "person_active" });
      expect(await run("fill", { run: "r2", fill: inOther, sealed: "AAAA" })).not.toMatchObject({ code: "person_active" });
    });

    it("is refused when its pending fill is in the tab of a view opened on another window, which a fill's missing window would have read as the first", async () => {
      const { run, give, tabOf } = await world();
      const inHeld = await offered(run, tabOf(2), "r2");
      const inFirst = await offered(run, tabOf(1), "r1");
      await give("v1", 2, { window: "w2" });
      expect(await run("fill", { run: "r2", fill: inHeld, sealed: "AAAA" })).toMatchObject({ outcome: "refused", code: "person_active" });
      expect(await run("fill", { run: "r1", fill: inFirst, sealed: "AAAA" })).not.toMatchObject({ code: "person_active" });
    });

    it("is refused when its pending fill's tab can't be found, and when none is pending", async () => {
      const { fake, run, give, tabOf } = await world();
      const gone = await offered(run, tabOf(2), "r2");
      await give("v1", 1);
      fake.destroy(tabOf(2));
      await vi.waitFor(async () =>
        expect(await run("fill", { run: "r2", fill: gone, sealed: "AAAA" })).toMatchObject({ outcome: "refused", code: "person_active" }),
      );
      expect(await run("fill", { run: "r3", fill: "unknown", sealed: "AAAA" })).toMatchObject({ outcome: "refused", code: "person_active" });
    });

    it("is refused when its pending fill is in a tab of another window that sits in the person's Chrome window", async () => {
      const { fake, run, give, tabOf } = await world();
      await give("v1", 1);
      // a pop-up of w2's page opens a link in the person's Chrome window: the tab is w2's, and the person's
      const linked = fake.linkInto(tabOf(2), 1);
      const place = await offered(run, linked.id, "r2");
      await vi.waitFor(async () =>
        expect(await run("fill", { run: "r2", fill: place, sealed: "AAAA" })).toMatchObject({ outcome: "refused", code: "person_active" }),
      );
    });
  });
});
