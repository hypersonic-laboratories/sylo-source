// The person's own Chrome watched while the task works (browser-box rule 17): the real call queue and the real runtime, with the DevTools port and
// the page's driver stood in for. A view call runs in a line of its own beside the task's: `view_open` is answered at once while the task's `wait` of
// 30 seconds runs, the view calls still go one at a time among themselves, and a hand-over to the person still never starts beside a call that acts
// in a page. Time here is fake (vitest's timers): "at once" is measured in the fake clock, so a call that waited for the 30 seconds shows as 30000.
import { decodeFromBox, encodeFromSylo, type FromBoxFrame } from "@sylo/protocol/box/frames";
import { BOX_HAND_OVER_MS } from "@sylo/protocol/box/ops";
import type { ViewDown } from "@sylo/protocol/box/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserDriver } from "../../browser/src/broker/browser.ts";
import { Calls, type RunningCall } from "../../browser/src/broker/calls.ts";
import type { CdpEvent } from "../../browser/src/broker/cdp.ts";
import type { DebuggerCdp } from "../src/debugger-cdp.ts";
import { ExtensionRuntime } from "../src/runtime.ts";
import { ScreencastViews, type ViewChannel } from "../src/views.ts";

const START = "AAAAAAAAAAAAAAAAAAAAAA";
const VIEW = "bbbbbbbbbbbbbbbbbbbbbb";
const RUN = "cccccccccccccccccccccc";
const SESSION = "s1";
const MINOR = 27;

type Result = Extract<FromBoxFrame, { type: "host_result" }>;

function setup() {
  const store = new Map<string, unknown>();
  (globalThis as { chrome?: unknown }).chrome = {
    storage: {
      session: {
        get: async (keys: string[]) => Object.fromEntries(keys.filter((key) => store.has(key)).map((key) => [key, store.get(key)])),
        set: async (items: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(items)) {
            store.set(key, value);
          }
        },
      },
    },
    tabs: { get: async () => ({ windowId: 1 }), update: async () => undefined, onActivated: { addListener: () => undefined } },
    windows: { update: async () => undefined },
  };
  const answers: Record<string, unknown> = {
    "Page.captureScreenshot": { data: "/9j//gAC/8AACwgAUABkAQERAP/Z" },
    "Page.getFrameTree": { frameTree: { frame: { loaderId: "L1" } } },
  };
  const begun: string[] = [];
  const ended: string[] = [];
  let listener: ((event: CdpEvent) => void) | undefined;
  const cdp = {
    on: (each: (event: CdpEvent) => void) => {
      listener = each;
      return () => undefined;
    },
    tabOfSession: () => 7,
    commitsOf: () => 0,
    drawnScaleOf: () => 1,
    restoreViewport: async () => undefined,
    deviceMetricsOf: () => undefined,
    hold: () => undefined,
    selfFront: () => undefined,
    begin: (call: RunningCall) => void begun.push(call.op),
    applied: () => undefined,
    closedBy: () => undefined,
    between: async (apply: () => Promise<void>) => apply(),
    end: (call: RunningCall) => void ended.push(call.op),
    send: async (method: string) => answers[method] ?? {},
    close: () => undefined,
    endAll: async () => undefined,
    offSize: async () => undefined,
    count: () => undefined,
    note: () => undefined,
    open: true,
  } as unknown as DebuggerCdp;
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
  /** What the page's driver is held on: a task's `wait` runs its 30 seconds on the clock; a call that acts in a page runs until the test lets it go. */
  const held: { release: (() => void)[]; sessionOf: Promise<void> | undefined } = { release: [], sessionOf: undefined };
  const driver = {
    watchMoves: () => undefined,
    wait: () => new Promise<string>((resolve) => setTimeout(() => resolve("waited"), 30_000)),
    act: () =>
      new Promise<string>((resolve) => {
        held.release.push(() => resolve("acted"));
      }),
    observe: async () => "observed",
    windowNew: () =>
      new Promise<string>((resolve) => {
        held.release.push(() => resolve("window"));
      }),
    sessionOf: async () => {
      await held.sessionOf;
      return SESSION;
    },
    streamSession: () => SESSION,
    tabSessions: () => [SESSION],
    showWindow: async () => undefined,
    homeWindow: () => "w1",
    // windows are apart: a call reaches the held window only by naming it
    reaches: () => true,
    reachesNow: (hand: string, where: { readonly window?: string }) => where.window === hand,
    tabCount: 1,
    windowNames: () => ["w2"],
  } as unknown as BrowserDriver;
  vi.spyOn(BrowserDriver, "attach").mockResolvedValue(driver);
  const views = new ScreencastViews(cdp, channel, undefined, { width: 100, height: 80 });
  const logged: Record<string, unknown>[] = [];
  const runtime = new ExtensionRuntime({
    cdp,
    start: START,
    views,
    log: (_name: string, fields?: Record<string, unknown>) => void logged.push(fields ?? {}),
  } as never);
  const calls = new Calls({ start: START, ops: runtime, log: () => undefined });
  const results: { readonly frame: Result; readonly at: number }[] = [];
  const id = calls.opened({
    send: (text) => {
      const decoded = decodeFromBox(text);
      if (decoded.ok && decoded.frame.type === "host_result") {
        results.push({ frame: decoded.frame, at: Date.now() });
      }
    },
    close: () => undefined,
  });
  calls.receive(id, encodeFromSylo({ type: "welcome", minor: MINOR }));
  /** The edge's call, sent when it chooses; the line it goes in is the box's to decide. */
  const send = (callId: string, op: string, args: Record<string, unknown>, budgetMs = 15_000): number => {
    calls.receive(id, encodeFromSylo({ type: "host_call", callId, op, args, budgetMs, origin: "task", work: "run1" } as never));
    return Date.now();
  };
  const result = (callId: string) => results.find((each) => each.frame.callId === callId);
  const frame = (): void =>
    listener?.({
      method: "Page.screencastFrame",
      params: { data: "/9j//gAC/8AACwgAUABkAQERAP/Z", sessionId: 1, metadata: { deviceWidth: 100, deviceHeight: 80 } },
      sessionId: SESSION,
    });
  const letGo = (): void => {
    for (const release of held.release.splice(0)) {
      release();
    }
  };
  return { letGo, views, calls, send, result, results, begun, ended, held, frame, sent, runtime, logged };
}

/** The device's sealed channel opens and its person asks for the browser (rule 150): what the edge's `view_control person` then finds. */
async function readyToGive(s: ReturnType<typeof setup>): Promise<void> {
  await s.views.opened(VIEW);
  s.frame();
  await vi.advanceTimersByTimeAsync(10);
  const seen = s.sent.filter((down) => down.kind === "frame").at(-1);
  await s.views.input(VIEW, { kind: "take", seen: seen?.kind === "frame" ? seen.seq : 0 });
}

describe("a view of the person's own Chrome beside the task's calls", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(1_790_000_000_000);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("opens in under a second (fake clock) while the task's wait of 30 seconds runs, and the wait still ends on its own", async () => {
    const s = setup();
    const sentAt = s.send("w1", "wait", { seconds: 30 }, 45_000);
    await vi.advanceTimersByTimeAsync(100);
    expect(s.result("w1")).toBeUndefined();
    const openAt = s.send("v1", "view_open", { view: VIEW, run: RUN });
    await vi.advanceTimersByTimeAsync(100);
    const opened = s.result("v1");
    expect(opened?.frame).toMatchObject({ outcome: "done", text: JSON.stringify({ view: VIEW }) });
    expect((opened?.at ?? Number.POSITIVE_INFINITY) - openAt).toBeLessThan(1000);
    // The task's wait is untouched by it.
    expect(s.result("w1")).toBeUndefined();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(s.result("w1")?.frame).toMatchObject({ outcome: "done", text: "waited" });
    expect((s.result("w1")?.at ?? 0) - sentAt).toBeGreaterThanOrEqual(30_000);
  });

  it("takes the view's calls as the views' line: the guard's running call stays the task's, and a view call does not begin or end one", async () => {
    const s = setup();
    s.send("c1", "click", { ref: "e1", role: "button" });
    await vi.advanceTimersByTimeAsync(10);
    s.send("v1", "view_open", { view: VIEW, run: RUN });
    await vi.advanceTimersByTimeAsync(10);
    expect(s.result("v1")?.frame.outcome).toBe("done");
    // Beside a click the view opened, and only the click began a call under the guard.
    expect(s.begun).toEqual(["click"]);
    expect(s.ended).toEqual([]);
    s.letGo();
    await vi.advanceTimersByTimeAsync(10);
    expect(s.result("c1")?.frame).toMatchObject({ outcome: "done" });
    expect(s.ended).toEqual(["click"]);
  });

  it("still takes the view calls one at a time, in the order they came, even with a task's call running", async () => {
    const s = setup();
    s.send("w1", "wait", { seconds: 30 }, 45_000);
    let open!: () => void;
    s.held.sessionOf = new Promise<void>((resolve) => {
      open = resolve;
    });
    s.send("v1", "view_open", { view: VIEW, run: RUN });
    s.send("v2", "view_close", { view: VIEW });
    await vi.advanceTimersByTimeAsync(500);
    // The close waits for the open before it: it is not run beside it (it would find no such view).
    expect(s.result("v1")).toBeUndefined();
    expect(s.result("v2")).toBeUndefined();
    open();
    await vi.advanceTimersByTimeAsync(50);
    expect(s.results.map((each) => each.frame.callId)).toEqual(["v1", "v2"]);
    expect(s.result("v1")?.frame.outcome).toBe("done");
    expect(s.result("v2")?.frame).toMatchObject({ outcome: "done" });
    expect(s.result("w1")).toBeUndefined();
  });

  // A task's page open in the person's Chrome may take a minute (a login page behind a challenge): the person who taps Watch meanwhile is shown the view in seconds, not
  // after the page loads, and not refused after the edge's 45 seconds. The view follows the window's front tab when the page's tab comes forward.
  it("opens in under a second beside a call that opens a tab, and the task's call is untouched", async () => {
    for (const [op, args] of [
      ["tabs_new", {}],
      ["open", { new: true, url: "https://example.com/slow" }],
    ] as const) {
      const s = setup();
      s.send("t1", op, args, 60_000);
      await vi.advanceTimersByTimeAsync(10);
      const openAt = s.send("v1", "view_open", { view: VIEW, run: RUN });
      await vi.advanceTimersByTimeAsync(1000);
      expect(s.result("v1")?.frame.outcome, op).toBe("done");
      expect((s.result("v1")?.at ?? Number.POSITIVE_INFINITY) - openAt, op).toBeLessThan(1000);
      expect(s.result("t1"), op).toBeUndefined();
      s.letGo();
      await vi.advanceTimersByTimeAsync(10);
      expect(s.result("t1")?.frame.outcome, op).toBe("done");
    }
  });

  it("holds a view that opens behind a call that opens a window, which it decides by, and then opens", async () => {
    for (const [op, args] of [["window_new", {}]] as const) {
      const s = setup();
      s.send("t1", op, args);
      await vi.advanceTimersByTimeAsync(10);
      s.send("v1", "view_open", { view: VIEW, run: RUN });
      await vi.advanceTimersByTimeAsync(2000);
      expect(s.result("v1"), op).toBeUndefined();
      s.letGo();
      await vi.advanceTimersByTimeAsync(10);
      expect(s.result("t1")?.frame.outcome, op).toBe("done");
      expect(s.result("v1")?.frame.outcome, op).toBe("done");
    }
  });

  it("gives the person the browser beside a wait, but never beside a call that acts in a page: that one is waited for", async () => {
    const s = setup();
    s.send("v1", "view_open", { view: VIEW, run: RUN });
    await vi.advanceTimersByTimeAsync(10);
    await readyToGive(s);
    s.send("c1", "click", { ref: "e1", role: "button" });
    await vi.advanceTimersByTimeAsync(10);
    s.send("g1", "view_control", { view: VIEW, control: "person" });
    await vi.advanceTimersByTimeAsync(3000);
    // The click is still in the page; the hands are not given, and control is still Sylo's.
    expect(s.result("g1")).toBeUndefined();
    expect(s.views.control).toBe("sylo");
    s.letGo();
    await vi.advanceTimersByTimeAsync(10);
    expect(s.result("c1")?.frame.outcome).toBe("done");
    expect(s.result("g1")?.frame.outcome).toBe("done");
    expect(s.views.control).toBe("person");
    // From now a call that acts in a page is refused, as ever.
    s.send("c2", "click", { ref: "e1", role: "button" });
    await vi.advanceTimersByTimeAsync(10);
    expect(s.result("c2")?.frame).toMatchObject({ outcome: "refused", code: "person_active" });
  });

  it("gives the person the browser beside a typing in another window, which it does not hold up, but waits for one in the window of the view", async () => {
    const s = setup();
    s.send("v1", "view_open", { view: VIEW, run: RUN, window: "w2" });
    await vi.advanceTimersByTimeAsync(10);
    await readyToGive(s);
    // another task's typing, in a window of its own, is in the page
    s.send("c1", "type", { window: "w3", ref: "e1", role: "textbox", text: "hello" });
    await vi.advanceTimersByTimeAsync(10);
    s.send("g1", "view_control", { view: VIEW, control: "person" });
    await vi.advanceTimersByTimeAsync(10);
    expect(s.result("g1")?.frame.outcome).toBe("done");
    expect(s.views.control).toBe("person");
    expect(s.result("c1")).toBeUndefined();
    s.letGo();
    await vi.advanceTimersByTimeAsync(10);
    expect(s.result("c1")?.frame.outcome).toBe("done");
  });

  it("waits for a click, a press or an open of a tab in another window before it gives the person the browser, as such a call may open a tab in the window of the view (rule 51)", async () => {
    for (const [op, args] of [
      ["click", { ref: "e1", role: "button" }],
      ["press", { keys: "enter" }],
      ["open", { url: "https://a.example.com/", new: true }],
    ] as const) {
      const s = setup();
      s.send("v1", "view_open", { view: VIEW, run: RUN, window: "w2" });
      await vi.advanceTimersByTimeAsync(10);
      await readyToGive(s);
      s.send("c1", op, { window: "w3", ...args });
      await vi.advanceTimersByTimeAsync(10);
      s.send("g1", "view_control", { view: VIEW, control: "person" });
      await vi.advanceTimersByTimeAsync(3000);
      expect(s.result("g1"), op).toBeUndefined();
      expect(s.views.control, op).toBe("sylo");
      s.letGo();
      await vi.advanceTimersByTimeAsync(10);
      expect(s.result("g1")?.frame.outcome, op).toBe("done");
    }
  });

  it("still waits for a click in the window of the view before it gives the person the browser", async () => {
    const s = setup();
    s.send("v1", "view_open", { view: VIEW, run: RUN, window: "w2" });
    await vi.advanceTimersByTimeAsync(10);
    await readyToGive(s);
    s.send("c1", "click", { window: "w2", ref: "e1", role: "button" });
    await vi.advanceTimersByTimeAsync(10);
    s.send("g1", "view_control", { view: VIEW, control: "person" });
    await vi.advanceTimersByTimeAsync(3000);
    expect(s.result("g1")).toBeUndefined();
    expect(s.views.control).toBe("sylo");
    s.letGo();
    await vi.advanceTimersByTimeAsync(10);
    expect(s.result("g1")?.frame.outcome).toBe("done");
  });

  it("gives the person the browser at once beside a wait, and takes it back beside the wait too", async () => {
    const s = setup();
    s.send("v1", "view_open", { view: VIEW, run: RUN });
    await vi.advanceTimersByTimeAsync(10);
    await readyToGive(s);
    const waitAt = s.send("w1", "wait", { seconds: 30 }, 45_000);
    await vi.advanceTimersByTimeAsync(10);
    const giveAt = s.send("g1", "view_control", { view: VIEW, control: "person" });
    await vi.advanceTimersByTimeAsync(100);
    expect(s.result("g1")?.frame.outcome).toBe("done");
    expect((s.result("g1")?.at ?? Number.POSITIVE_INFINITY) - giveAt).toBeLessThan(1000);
    expect(s.views.control).toBe("person");
    const backAt = s.send("g2", "view_control", { view: VIEW, control: "sylo" });
    await vi.advanceTimersByTimeAsync(100);
    expect(s.result("g2")?.frame.outcome).toBe("done");
    expect((s.result("g2")?.at ?? Number.POSITIVE_INFINITY) - backAt).toBeLessThan(1000);
    expect(s.views.control).toBe("sylo");
    expect(s.result("w1")).toBeUndefined();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(s.result("w1")?.frame.outcome).toBe("done");
    expect(s.result("w1")?.at ?? 0).toBeGreaterThanOrEqual(waitAt + 30_000);
  });

  it("ends a hand-over still waiting behind a click as cancelled when the take-back comes after it, and gives the person nothing", async () => {
    const s = setup();
    s.send("v1", "view_open", { view: VIEW, run: RUN });
    await vi.advanceTimersByTimeAsync(10);
    await readyToGive(s);
    s.send("c1", "click", { ref: "e1", role: "button" });
    await vi.advanceTimersByTimeAsync(10);
    s.send("g1", "view_control", { view: VIEW, control: "person" });
    await vi.advanceTimersByTimeAsync(10);
    s.send("g2", "view_control", { view: VIEW, control: "sylo" });
    await vi.advanceTimersByTimeAsync(10);
    expect(s.result("g1")?.frame.outcome).toBe("cancelled");
    expect(s.views.control).toBe("sylo");
    s.letGo();
    await vi.advanceTimersByTimeAsync(10);
    expect(s.result("c1")?.frame.outcome).toBe("done");
    expect(s.views.control).toBe("sylo");
  });

  it("gives the person the browser after a hand-over waited 12 seconds behind a click, within the hand-over's 40 seconds (rule 20)", async () => {
    const s = setup();
    s.send("v1", "view_open", { view: VIEW, run: RUN });
    await vi.advanceTimersByTimeAsync(10);
    await readyToGive(s);
    s.send("c1", "click", { ref: "e1", role: "button" });
    await vi.advanceTimersByTimeAsync(10);
    s.send("g1", "view_control", { view: VIEW, control: "person" }, BOX_HAND_OVER_MS);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(s.result("g1")).toBeUndefined();
    expect(s.views.control).toBe("sylo");
    s.letGo();
    await vi.advanceTimersByTimeAsync(100);
    expect(s.result("c1")?.frame.outcome).toBe("done");
    expect(s.result("g1")?.frame.outcome).toBe("done");
    expect(s.views.control).toBe("person");
  });

  it("ends a hand-over that waited past its 40 seconds as refused for its budget, which the task sees, and gives the person nothing", async () => {
    const s = setup();
    s.send("v1", "view_open", { view: VIEW, run: RUN });
    await vi.advanceTimersByTimeAsync(10);
    await readyToGive(s);
    s.send("c1", "click", { ref: "e1", role: "button" }, 120_000);
    await vi.advanceTimersByTimeAsync(10);
    const sentAt = s.send("g1", "view_control", { view: VIEW, control: "person" }, BOX_HAND_OVER_MS);
    await vi.advanceTimersByTimeAsync(BOX_HAND_OVER_MS + 2000);
    expect(s.result("g1")).toBeUndefined();
    // The click ahead of it ends past the hand-over's budget: the box does not start it then.
    s.letGo();
    await vi.advanceTimersByTimeAsync(100);
    expect(s.result("c1")?.frame.outcome).toBe("done");
    expect(s.result("g1")?.frame).toMatchObject({ outcome: "refused", code: "budget" });
    expect((s.result("g1")?.at ?? 0) - sentAt).toBeGreaterThanOrEqual(BOX_HAND_OVER_MS);
    expect(s.views.control).toBe("sylo");
  });

  it("does not start a click while the hand-over is still running, and refuses it once the person has the browser", async () => {
    const s = setup();
    s.send("v1", "view_open", { view: VIEW, run: RUN });
    await vi.advanceTimersByTimeAsync(10);
    // Open and streaming, but the device has not asked for the browser yet: the hand-over waits for its ask.
    await s.views.opened(VIEW);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const seen = s.sent.filter((down) => down.kind === "frame").at(-1);
    s.send("g1", "view_control", { view: VIEW, control: "person" });
    await vi.advanceTimersByTimeAsync(100);
    s.send("c1", "click", { ref: "e1", role: "button" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.result("g1")).toBeUndefined();
    expect(s.begun).toEqual([]);
    await s.views.input(VIEW, { kind: "take", seen: seen?.kind === "frame" ? seen.seq : 0 });
    await vi.advanceTimersByTimeAsync(200);
    expect(s.result("g1")?.frame.outcome).toBe("done");
    expect(s.views.control).toBe("person");
    expect(s.result("c1")?.frame).toMatchObject({ outcome: "refused", code: "person_active" });
  });

  it("does not start a click while a take-back is still running, and runs it once control is back", async () => {
    const s = setup();
    s.send("v1", "view_open", { view: VIEW, run: RUN });
    await vi.advanceTimersByTimeAsync(10);
    await readyToGive(s);
    s.send("g1", "view_control", { view: VIEW, control: "person" });
    await vi.advanceTimersByTimeAsync(100);
    expect(s.views.control).toBe("person");
    // The take-back is held where it runs.
    const original = s.views.run.bind(s.views);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(s.views, "run").mockImplementation(async (call, driver) => {
      await gate;
      return original(call, driver);
    });
    s.send("g2", "view_control", { view: VIEW, control: "sylo" });
    await vi.advanceTimersByTimeAsync(10);
    s.send("c1", "click", { ref: "e1", role: "button" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(s.result("g2")).toBeUndefined();
    expect(s.begun).toEqual([]);
    release();
    await vi.advanceTimersByTimeAsync(100);
    expect(s.result("g2")?.frame.outcome).toBe("done");
    expect(s.views.control).toBe("sylo");
    expect(s.begun).toEqual(["click"]);
    s.letGo();
    await vi.advanceTimersByTimeAsync(10);
    expect(s.result("c1")?.frame.outcome).toBe("done");
  });
});

describe("the edge's windows word, when a call is still running in a window it no longer lists", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(1_790_000_000_000);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("leaves the window while the call runs in it, and closes it when the call ends (the edge sends no other word once its task has ended)", async () => {
    const s = setup();
    s.send("w1", "wait", { seconds: 30, window: "w2" }, 45_000);
    await vi.advanceTimersByTimeAsync(100);
    await s.runtime.applyWindows([], ["w2"]);
    expect(s.logged.some((each) => each.windows === "finished")).toBe(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(s.result("w1")?.frame).toMatchObject({ outcome: "done", text: "waited" });
    await vi.advanceTimersByTimeAsync(10);
    expect(s.logged.some((each) => each.windows === "finished")).toBe(true);
  });

  it("does not close it when a newer word lists the window again before the call ends", async () => {
    const s = setup();
    s.send("w1", "wait", { seconds: 30, window: "w2" }, 45_000);
    await vi.advanceTimersByTimeAsync(100);
    await s.runtime.applyWindows([], ["w2"]);
    await s.runtime.applyWindows(["w2"], ["w2"]);
    await vi.advanceTimersByTimeAsync(30_010);
    expect(s.logged.some((each) => each.windows === "finished")).toBe(false);
  });
});
