// The view of a task's tab with the DevTools port and the sealed channel stood in for: what a picture carries, and which inputs the extension
// lets through to the page. An input is made on a picture the viewer drew; it is dropped, and the viewer told, if that picture is one the
// extension never sent, is older than a moment, shows another document than the page now holds, or is from before the browser changed hands.
import { RESULT_KEPT_MS } from "@sylo/protocol/box/ops";
import { MAX_COPIED_CHARS, MAX_VIEW_TABS, type ViewDown, type ViewUp } from "@sylo/protocol/box/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserDriver } from "../../browser/src/broker/browser.ts";
import type { RunningCall } from "../../browser/src/broker/calls.ts";
import type { CdpEvent } from "../../browser/src/broker/cdp.ts";
import type { DebuggerCdp } from "../src/debugger-cdp.ts";
import { StaleInput } from "../src/input-gate.ts";
import { SELECTED_SOURCE } from "../src/page-copy.ts";
import { COPY_POLL_MS, COPY_WATCH_MS, NO_PICTURE_MS, ScreencastViews, type ViewChannel } from "../src/views.ts";

const SESSION = "s1";

/** What the fake page answers to a `Runtime.evaluate`: the copy hook, the take of its note, or the selection; nothing for any other script. */
// biome-ignore lint/security/noSecrets: a piece of the page hook's source, not a secret.
const HOOK_PIECE = "Object.defineProperty(globalThis, key";

function pageAnswers(page: { copied: string | undefined; selected: string; hooks: number }, method: string, script: string): object | undefined {
  if (method !== "Runtime.evaluate") {
    return undefined;
  }
  if (script.includes(HOOK_PIECE)) {
    page.hooks += 1;
    return { result: { type: "number", value: 1 } };
  }
  if (script.includes("var text = box.text;")) {
    const taken = page.copied;
    page.copied = undefined;
    return taken === undefined ? { result: { type: "object", subtype: "null", value: null } } : { result: { type: "string", value: taken } };
  }
  if (script === SELECTED_SOURCE) {
    return { result: { type: "string", value: page.selected } };
  }
  return undefined;
}

/** What Chrome runs in a tab's renderer, and so only after a pending navigation commits (measured: the lane's nav-probe). */
const RENDERER_COMMANDS: ReadonlySet<string> = new Set([
  "Page.getFrameTree",
  "Page.getLayoutMetrics",
  "Emulation.setDeviceMetricsOverride",
  "Page.setInterceptFileChooserDialog",
  "Runtime.evaluate",
]);

/** A JPEG of the size the fake page's pictures are labelled with (100 by 80), with `tag` in a comment segment so two pictures can be told apart: its start, the comment, a start-of-frame segment, its end. */
function pictureBytes(mark = ""): Uint8Array {
  const comment = new TextEncoder().encode(mark);
  const length = comment.length + 2;
  return Uint8Array.from([
    0xff,
    0xd8,
    0xff,
    0xfe,
    length >> 8,
    length & 0xff,
    ...comment,
    0xff,
    0xc0,
    0x00,
    0x0b,
    0x08,
    0x00,
    0x50,
    0x00,
    0x64,
    0x01,
    0x01,
    0x11,
    0x00,
    0xff,
    0xd9,
  ]);
}
/** The picture as a screencast frame carries it (base64) and as a view sends it again: told apart by its tag. */
const tag = (name = ""): string => btoa(String.fromCharCode(...pictureBytes(name)));
const tagOf = (jpeg: Uint8Array | undefined): string =>
  jpeg === undefined ? "" : new TextDecoder().decode(jpeg.subarray(6, 6 + ((jpeg[4] ?? 0) * 256 + (jpeg[5] ?? 0)) - 2));
const JPEG_BASE64 = tag();

function setup() {
  const listeners = new Set<(event: CdpEvent) => void>();
  const calls: { method: string; params: Record<string, unknown>; options?: { sessionId?: string; person?: boolean } }[] = [];
  const state = {
    loader: "L1",
    /** The tab each DevTools session is of; a session not listed is of tab 7. */
    tabs: {} as Record<string, number>,
    /** The session of the window's current tab, as the box's driver says it. */
    front: SESSION,
    /** What the box's driver opens, as the window's tab, for a take-over of a window with no tab left (`reopenForTakeover`); none when it has no page to open. */
    reopened: undefined as string | undefined,
    reopens: 0,
    /** A window's own front tab session, when a test has several windows; else every window has `front`. */
    fronts: {} as Record<string, string>,
    listed: true,
    asked: [] as (boolean | undefined)[],
    metrics: { cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 100, clientHeight: 80 } } as Record<string, unknown>,
    /** Chrome is slow to answer the size command while this is on: it stays unanswered until a `sized` wake is called. */
    holdSize: false as boolean,
    sized: [] as (() => void)[],
    /** Chrome is slow to answer a key's down while this is on: it stays unanswered until a `downs` wake is called. */
    holdDown: false as boolean,
    downs: [] as (() => void)[],
    /** How long a picture of the page takes to be made, in ms. */
    slow: 0,
    /** Whether the link to the edge holds more than it has sent on (a slow uplink): pictures wait for it. */
    congested: false,
    /** The tab's page is navigating to a slow server: its renderer's commands wait for the page to commit (what Chrome does), the browser's own answer at once. */
    stall: false as boolean,
    stalled: [] as (() => void)[],
    /** Only the copy hook's `Runtime.evaluate` waits (as it does for a page that is slow to answer), until `stalled` is woken; no other command is held. */
    hookStall: false as boolean,
    /** Runs just after Chrome answered the next command of this `type`, before its sender goes on (a page that commits between a key's down and its up). */
    afterAnswer: undefined as { type: unknown; run: () => void } | undefined,
    /** How many documents the tab has committed (`DebuggerCdp.commitsOf`): a commit event moves it before the event is heard. */
    commits: 0,
    /** The person's input waits where the debugger holds it (the picture gate, the guard) until a `released` wake is called; the commit fence is after that wait. */
    /** The page's copy hook (the first look at the page a tap's wait begins with) stays unanswered until a `hooked` wake is called. */
    holdHook: false as boolean,
    hooked: [] as (() => void)[],
    /** Chrome is slow to answer `Page.stopScreencast` (the wait of a view leaving a tab): it stays unanswered until the `stops` wakes are called. */
    holdStop: false as boolean,
    stops: [] as (() => void)[],
    /** Chrome is slow to answer the file chooser interception's end: it stays unanswered until the `choosers` wakes are called. */
    holdChooser: false as boolean,
    choosers: [] as (() => void)[],
    holdInput: undefined as string | undefined,
    released: [] as (() => void)[],
    /** The input the fence refused, which never reached the page; and whether a button was pressed and not let up. */
    refused: [] as string[],
    down: false as boolean,
    /** The next press of the left button fails before it reaches the page (a picture that did not finish, a refusal, no answer), with this message. */
    failPress: undefined as string | undefined,
    /** Chrome never answers the first release (`failRelease`) or key up (`failKeyUp`) of an input, after its press or key down went: the release the view lets go with is answered. */
    failRelease: undefined as string | undefined,
    failKeyUp: undefined as string | undefined,
    /** The next command of this `type` reaches Chrome (a press is then down) but is never answered: the command times out. */
    noAnswer: undefined as string | undefined,
    /** The person's releases the debugger dropped for want of a press recorded down. */
    dropped: 0,
    /** The tabs held for the person (`DebuggerCdp.hold`) and the tabs brought to the front by Sylo. */
    holding: new Set<number>(),
    fronted: [] as { tab: number; window: number }[],
    reasserted: [] as number[],
    /** The size the views take for the page's own (the real one is 1280x800). */
    pageSize: { width: 100, height: 80 },
    /** The page's copy: what it has put on the clipboard since the last look, what is selected in it, and how many times the hook went in. */
    page: { copied: undefined as string | undefined, selected: "", hooks: 0 },
  };
  /** What the page reports of its layout. */
  const layoutMetrics = (): Record<string, unknown> => state.metrics;
  const plainAnswer = (method: string): object => {
    if (method === "Page.getNavigationHistory") {
      return { currentIndex: 0, entries: [{ id: 5 }] };
    }
    return method === "Page.getFrameTree" ? { frameTree: { frame: { loaderId: state.loader } } } : {};
  };
  /** A renderer command waits for the page to commit while the tab navigates to a slow server (`state.stall`). */
  const renderer = async (method: string, params: Record<string, unknown>): Promise<void> => {
    const hook = state.hookStall && method === "Runtime.evaluate" && String(params.expression).includes(HOOK_PIECE);
    if ((state.stall && RENDERER_COMMANDS.has(method)) || hook) {
      await new Promise<void>((wake) => state.stalled.push(wake));
    }
    if (state.holdHook && method === "Runtime.evaluate") {
      state.holdHook = false;
      await new Promise<void>((wake) => state.hooked.push(wake));
    }
  };
  /** Where the debugger holds the person's input, and its fence after every wait: an input aimed at a page the tab has left is refused, the release of a press that went is not. */
  const fence = async (method: string, params: Record<string, unknown>, aimed: number | undefined, person: boolean): Promise<"send" | "drop"> => {
    // (a release waits behind the press at the same gate: the gate keeps the order the input came in)
    const behind = state.holdInput === "mousePressed" && params.type === "mouseReleased";
    if (state.holdInput === "all" || behind || (state.holdInput !== undefined && state.holdInput === params.type)) {
      await new Promise<void>((wake) => state.released.push(wake));
    }
    if (aimed !== undefined && aimed !== state.commits && !(state.down && params.type === "mouseReleased")) {
      state.refused.push(method);
      throw new StaleInput(method);
    }
    return button(params, person);
  };
  /** The left button as the debugger keeps it: the person's release is sent only for a press recorded down, and a press can be made to fail before it goes. */
  const button = (params: Record<string, unknown>, person: boolean): "send" | "drop" => {
    if (person && params.type === "mouseReleased" && !state.down) {
      state.dropped += 1;
      return "drop";
    }
    if (params.type === "mousePressed" && state.failPress !== undefined) {
      const failure = state.failPress;
      state.failPress = undefined;
      throw new Error(failure);
    }
    if (params.type === "mouseReleased" && state.failRelease !== undefined) {
      const failure = state.failRelease;
      state.failRelease = undefined;
      throw new Error(failure);
    }
    if (params.type === "mousePressed" || params.type === "mouseReleased") {
      state.down = params.type === "mousePressed";
    }
    return "send";
  };
  /** Chrome is slow to answer the screencast's stop (`state.holdStop`) and a key's down (`state.holdDown`): they stay unanswered until the test wakes them. */
  const heldBack = async (method: string, params: Record<string, unknown>): Promise<void> => {
    if (method === "Page.setInterceptFileChooserDialog" && params.enabled === false && state.holdChooser) {
      await new Promise<void>((wake) => state.choosers.push(wake));
    }
    if (method === "Page.stopScreencast" && state.holdStop) {
      await new Promise<void>((wake) => state.stops.push(wake));
    }
    if (method === "Input.dispatchKeyEvent" && params.type === "keyUp" && state.failKeyUp !== undefined) {
      const failure = state.failKeyUp;
      state.failKeyUp = undefined;
      throw new Error(failure);
    }
    if (method === "Input.dispatchKeyEvent" && state.holdDown && params.type === "keyDown") {
      await new Promise<void>((wake) => state.downs.push(wake));
    }
  };
  /** What Chrome answers to a command once it has it. */
  const answered = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
    await heldBack(method, params);
    if (method === "Page.captureScreenshot") {
      if (state.slow > 0) {
        await new Promise((wake) => setTimeout(wake, state.slow));
      }
      return { data: tag("shot") };
    }
    if (method === "Page.getLayoutMetrics") {
      return layoutMetrics();
    }
    const evaluated = pageAnswers(state.page, method, String(params.expression));
    if (evaluated !== undefined) {
      return evaluated;
    }
    return plainAnswer(method);
  };
  /** Whether the debugger dropped the input instead of sending it (a release with no press recorded down). */
  const dropped = async (method: string, params: Record<string, unknown>, options?: { person?: boolean; commit?: number }): Promise<boolean> =>
    (await fence(method, params, options?.commit, options?.person === true)) === "drop";
  const cdp = {
    open: true,
    on: (each: (event: CdpEvent) => void) => {
      listeners.add(each);
      return () => listeners.delete(each);
    },
    tabOfSession: (session: string) => state.tabs[session] ?? 7,
    commitsOf: () => state.commits,
    /** The tabs the person holds the browser through now (`DebuggerCdp.hold`), and the tabs Sylo brought to the front itself. */
    hold: (tab: number, on: boolean) => {
      if (on) {
        state.holding.add(tab);
      } else {
        state.holding.delete(tab);
      }
    },
    selfFront: (tab: number, window: number) => void state.fronted.push({ tab, window }),
    offSize: async (tab: number) => void state.reasserted.push(tab),
    count: () => undefined,
    note: () => undefined,
    send: async (method: string, params: Record<string, unknown> = {}, options?: { sessionId?: string; person?: boolean; commit?: number }) => {
      if (method.startsWith("Input.") && (await dropped(method, params, options))) {
        return {};
      }
      calls.push({ method, params, ...(options === undefined ? {} : { options }) });
      timeline.push(`${method}:${options?.sessionId ?? ""}`);
      await renderer(method, params);
      if (state.noAnswer !== undefined && state.noAnswer === params.type) {
        state.noAnswer = undefined;
        throw new Error(`${method}: no answer`);
      }
      const answer = await answered(method, params);
      if (state.afterAnswer !== undefined && state.afterAnswer.type === params.type) {
        const run = state.afterAnswer.run;
        state.afterAnswer = undefined;
        run();
      }
      return answer;
    },
  } as unknown as DebuggerCdp;
  const sent: ViewDown[] = [];
  /** What the extension did, in order: each command to a session (`method:session`) and each note to the device (its kind). */
  const timeline: string[] = [];
  const byView: { view: string; down: ViewDown }[] = [];
  const open = new Set<string>();
  /** The views the extension told the edge it ended itself. */
  const ended: string[] = [];
  const channel: ViewChannel = {
    pinned: async () => true,
    expect: (view) => {
      open.add(view);
    },
    forget: (view) => {
      open.delete(view);
    },
    send: (view, down) => {
      timeline.push(down.kind);
      sent.push(down);
      byView.push({ view, down });
      return true;
    },
    congested: () => state.congested,
    listed: async (_, fresh) => {
      state.asked.push(fresh);
      return state.listed;
    },
    ended: (view) => {
      ended.push(view);
    },
  };
  const driver = {
    sessionOf: async (window?: string) => (window ? state.fronts[window] : undefined) ?? state.front,
    streamSession: (window?: string) => ((window ? state.fronts[window] : undefined) ?? state.front) || undefined,
    tabSessions: (window?: string) => {
      const front = (window ? state.fronts[window] : undefined) ?? state.front;
      return front ? [front] : [];
    },
    homeWindow: () => "w1",
    showWindow: async () => undefined,
    reopenForTakeover: async () => {
      state.reopens += 1;
      if (state.reopened !== undefined) {
        state.front = state.reopened;
      }
      return (state.front as string) || undefined;
    },
  } as unknown as BrowserDriver;
  const views = new ScreencastViews(cdp, channel, undefined, state.pageSize);
  const emit = (event: CdpEvent): void => {
    for (const each of [...listeners]) {
      each(event);
    }
  };
  const call = (op: string, args: Record<string, unknown>): RunningCall =>
    ({ callId: "c", op, args, deadline: Date.now() + 10_000, cancelled: new AbortController().signal, connection: 1, minor: 1 }) as RunningCall;
  const frame = (data = JPEG_BASE64): void =>
    emit({
      method: "Page.screencastFrame",
      params: { data, sessionId: 1, metadata: { deviceWidth: 100, deviceHeight: 80 } },
      sessionId: SESSION,
    });
  const navigate = (loader: string): void => {
    state.loader = loader;
    state.commits += 1;
    emit({ method: "Page.frameNavigated", params: { frame: { loaderId: loader } }, sessionId: SESSION });
  };
  const silently = (loader: string): void => {
    state.loader = loader;
  };
  const frames = () => sent.filter((down): down is Extract<ViewDown, { kind: "frame" }> => down.kind === "frame");
  const stale = () => sent.filter((down) => down.kind === "stale").length;
  const dispatched = () => calls.filter((each) => each.method.startsWith("Input.")).length;
  return {
    views,
    driver,
    call,
    frame,
    emit,
    navigate,
    silently,
    calls,
    frames,
    stale,
    dispatched,
    sent,
    timeline,
    byView,
    ended,
    state,
    listener: (event: CdpEvent) => emit(event),
  };
}

async function opened() {
  const s = setup();
  await s.views.run(s.call("view_open", { view: "v1", run: "r" }), s.driver);
  await s.views.opened("v1");
  return s;
}
/** The first picture of a view is taken without being waited for: lets it finish (the page's size and the picture are a few answers deep) before a test sends its own. */
async function firstPicture(_s: Awaited<ReturnType<typeof opened>>): Promise<void> {
  for (let turn = 0; turn < 40; turn += 1) {
    await Promise.resolve();
  }
}
/** What the device does to be given the browser: its sealed `take`, made on the picture it sees, then the edge's `view_control person`. */
async function give(s: Awaited<ReturnType<typeof opened>>): Promise<void> {
  if (s.frames().length === 0) {
    s.frame();
  }
  // the page is photographed afresh after each change of hands: the take is made on the picture the device would be looking at
  await vi.advanceTimersByTimeAsync(10);
  await s.views.input("v1", { kind: "take", seen: s.frames().at(-1)?.seq ?? 0 });
  await s.views.run(s.call("view_control", { view: "v1", control: "person" }), s.driver);
}
const tap = (seen: number): ViewUp => ({ kind: "tap", x: 1, y: 2, seen });

const reload = vi.fn(async () => undefined);

describe("the person's window in their own Chrome", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    (globalThis as { chrome?: unknown }).chrome = {
      tabs: { get: async () => ({ windowId: 1 }), update: async () => undefined, reload, onActivated: { addListener: () => undefined } },
      windows: { update: async () => undefined },
    };
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A driver that knows the windows `w1` to `w3`, the first being `home`, each in a Chrome window of its own: what `reaches` is asked is what is recorded. */
  const driverWith = (s: ReturnType<typeof setup>, home: string | undefined) => {
    const asked: { held: string; where: unknown }[] = [];
    const driver = {
      ...s.driver,
      homeWindow: () => home,
      reaches: async (held: string, where: { window?: string }) => {
        asked.push({ held, where });
        return held === where.window;
      },
    } as unknown as BrowserDriver;
    return { driver, asked };
  };

  it("holds only the window of the view they drive: another task's window goes on, theirs and an unknown one wait (rule 51)", async () => {
    const s = await opened();
    const { driver, asked } = driverWith(s, "w1");
    // nobody holds control: no call meets anybody's hands, and the driver is not asked
    expect(await s.views.meetsHands(driver, { window: undefined })).toBe(false);
    expect(await s.views.meetsHands(driver, { window: "w2" })).toBe(false);
    expect(asked).toEqual([]);
    await give(s);
    // v1 was opened on the first window: a call there, named or not, meets the person's hands
    expect(await s.views.meetsHands(driver, { window: undefined })).toBe(true);
    expect(await s.views.meetsHands(driver, { window: "w1" })).toBe(true);
    // another task's window, a tab group of its own, goes on unless the driver finds it reaches theirs
    expect(await s.views.meetsHands(driver, { window: "w2", inPage: true })).toBe(false);
    expect(asked.at(-1)).toEqual({ held: "w1", where: { window: "w2", inPage: true } });
    // with the first window gone, a call in a window that can't be told waits
    expect(await s.views.meetsHands(driverWith(s, undefined).driver, { window: undefined })).toBe(true);
    await s.views.run(s.call("view_control", { view: "v1", control: "sylo" }), s.driver);
    expect(await s.views.meetsHands(driver, { window: undefined })).toBe(false);
  });

  it("holds the named window of a view opened on one, and lets the first window's task go on", async () => {
    const s = setup();
    const { driver } = driverWith(s, "w1");
    await s.views.run(s.call("view_open", { view: "v1", run: "r", window: "w3" }), s.driver);
    await s.views.opened("v1");
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    await s.views.input("v1", { kind: "take", seen: s.frames().at(-1)?.seq ?? 0 });
    await s.views.run(s.call("view_control", { view: "v1", control: "person" }), s.driver);
    expect(await s.views.meetsHands(driver, { window: "w3" })).toBe(true);
    expect(await s.views.meetsHands(driver, { window: undefined })).toBe(false);
    expect(await s.views.meetsHands(driver, { window: "w1" })).toBe(false);
  });

  // A phone was gone for 8 minutes and the extension sent 5,854 pictures into a view nobody watched.
  it("sends no picture of a view the edge says no phone is attached to, and sends one again the moment it says one is", async () => {
    const s = await opened();
    s.frame();
    await vi.advanceTimersByTimeAsync(300);
    expect(s.frames().length).toBeGreaterThan(0);
    await s.views.apply([{ id: "v1", holder: "sylo", attached: false }]);
    await vi.advanceTimersByTimeAsync(300);
    const before = s.sent.length;
    for (let each = 0; each < 20; each++) {
      s.frame();
      await vi.advanceTimersByTimeAsync(300);
    }
    expect(s.sent.length).toBe(before);
    await s.views.apply([{ id: "v1", holder: "sylo" }]);
    await vi.advanceTimersByTimeAsync(600);
    s.frame();
    await vi.advanceTimersByTimeAsync(300);
    expect(s.sent.length).toBeGreaterThan(before);
  });

  it("lets go of a hold the edge's desired state does not list, so a view for the window is not refused person_active", async () => {
    const s = setup();
    await s.views.run(s.call("view_open", { view: "v1", run: "r1", window: "w1" }), s.driver);
    await s.views.opened("v1");
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    await s.views.input("v1", { kind: "take", seen: s.frames().at(-1)?.seq ?? 0 });
    await s.views.run(s.call("view_control", { view: "v1", control: "person" }), s.driver);
    expect(s.views.control).toBe("person");
    await expect(s.views.run(s.call("view_open", { view: "v2", run: "r1", window: "w1" }), s.driver)).rejects.toMatchObject({ code: "person_active" });
    // the admission's desired state lists no view: v1 is no lease of the edge's, so it is let go of and closed
    await s.views.apply([]);
    expect(s.views.control).toBe("sylo");
    expect(s.views.holds("v1")).toBe(false);
    expect(s.views.kept()).toEqual([]);
    await expect(s.views.run(s.call("view_open", { view: "v2", run: "r1", window: "w1" }), s.driver)).resolves.toContain("v2");
  });

  // The edge's desired state is applied as written, with no guess about which connection was lost first. It keeps or removes a hold, and never grants one.
  /** Opens a view, makes its picture and has its person take the browser from it, as the person's own take does. */
  async function taken(s: ReturnType<typeof setup>, view: string, run: string, window: string): Promise<void> {
    await s.views.run(s.call("view_open", { view, run, window }), s.driver);
    await s.views.opened(view);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    await s.views.input(view, { kind: "take", seen: s.frames().at(-1)?.seq ?? 0 });
    await s.views.run(s.call("view_control", { view, control: "person" }), s.driver);
  }

  it("Applying the desired state closes unlisted views and keeps or removes the hold of the listed ones", async () => {
    const s = setup();
    await s.views.run(s.call("view_open", { view: "v1", run: "r1", window: "w1" }), s.driver);
    await s.views.opened("v1");
    await taken(s, "v2", "r2", "w2");
    await s.views.run(s.call("view_open", { view: "v3", run: "r3", window: "w3" }), s.driver);
    await s.views.opened("v3");
    expect(s.views.holds("v2")).toBe(true);
    // the edge lists v2 with the person holding it, and v3 not held: v1 is not a lease of the edge, so it closes, and the hold of v2 stays
    await s.views.apply([
      { id: "v2", holder: "person" },
      { id: "v3", holder: "sylo" },
    ]);
    expect(s.views.kept()).toEqual(["v2", "v3"]);
    expect(s.views.control).toBe("person");
    expect(s.views.holds("v2")).toBe(true);
    expect(s.views.holds("v1")).toBe(false);
    // the edge lists v3 as the person's and v2 as not: the hold of v2 is removed, and v3 is NOT given it (only the person's own take gives a hold)
    await s.views.apply([
      { id: "v2", holder: "sylo" },
      { id: "v3", holder: "person" },
    ]);
    expect(s.views.holds("v2")).toBe(false);
    expect(s.views.holds("v3")).toBe(false);
    expect(s.views.control).toBe("sylo");
    // a view the extension lacks is ignored
    await s.views.apply([
      { id: "ghost", holder: "person" },
      { id: "v2", holder: "sylo" },
    ]);
    expect(s.views.kept()).toEqual(["v2"]);
    // nothing listed closes every view; the same state applied again changes nothing
    await s.views.apply([]);
    await s.views.apply([]);
    expect(s.views.kept()).toEqual([]);
    expect(s.views.control).toBe("sylo");
  });

  it("a state that arrived before the person's take does not remove the hold that take gave: it is older than the take", async () => {
    const s = setup();
    await s.views.run(s.call("view_open", { view: "v1", run: "r1", window: "w1" }), s.driver);
    await s.views.opened("v1");
    // the state arrived while the person held nothing (held: null), and is applied after their take
    const arrived = s.views.holding() ?? null;
    expect(arrived).toBeNull();
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    await s.views.input("v1", { kind: "take", seen: s.frames().at(-1)?.seq ?? 0 });
    await s.views.run(s.call("view_control", { view: "v1", control: "person" }), s.driver);
    expect(s.views.holds("v1")).toBe(true);
    await s.views.apply([{ id: "v1", holder: "sylo" }], ["v1"], arrived);
    expect(s.views.holds("v1")).toBe(true);
    // a state that arrived to find the hold takes it away
    await s.views.apply([{ id: "v1", holder: "sylo" }], ["v1"], s.views.holding() ?? null);
    expect(s.views.holds("v1")).toBe(false);
  });

  it("never grants a hold: a view listed as the person's that the person did not take is not held, and a stale holder on an older view is not promoted when the newer is handed back", async () => {
    const s = setup();
    await s.views.run(s.call("view_open", { view: "v1", run: "r1", window: "w1" }), s.driver);
    await s.views.opened("v1");
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    s.sent.length = 0;
    await s.views.apply([{ id: "v1", holder: "person" }]);
    expect(s.views.holds("v1")).toBe(false);
    expect(s.views.control).toBe("sylo");
    // the person takes v2 while an older v1 is still listed as theirs in a state that is stale: handing v2 back does not give v1 the browser
    await taken(s, "v2", "r2", "w2");
    expect(s.views.holds("v2")).toBe(true);
    await s.views.apply([
      { id: "v1", holder: "person" },
      { id: "v2", holder: "sylo" },
    ]);
    expect(s.views.holds("v1")).toBe(false);
    expect(s.views.holds("v2")).toBe(false);
    expect(s.views.control).toBe("sylo");
  });

  it("closes only the views it had when the state arrived, when told which: a view opened after is the edge's newer word", async () => {
    const s = setup();
    await s.views.run(s.call("view_open", { view: "v1", run: "r1", window: "w1" }), s.driver);
    await s.views.opened("v1");
    await s.views.run(s.call("view_open", { view: "v2", run: "r2", window: "w2" }), s.driver);
    await s.views.opened("v2");
    await s.views.apply([], ["v1"]);
    expect(s.views.kept()).toEqual(["v2"]);
  });

  it("keeps a hold the edge lists as the person's, however often the same state is applied", async () => {
    const s = setup();
    await s.views.run(s.call("view_open", { view: "v1", run: "r1", window: "w1" }), s.driver);
    await s.views.opened("v1");
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    await s.views.input("v1", { kind: "take", seen: s.frames().at(-1)?.seq ?? 0 });
    await s.views.run(s.call("view_control", { view: "v1", control: "person" }), s.driver);
    await s.views.apply([{ id: "v1", holder: "person" }]);
    expect(s.views.holds("v1")).toBe(true);
    await s.views.apply([{ id: "v1", holder: "person" }]);
    expect(s.views.holds("v1")).toBe(true);
    expect(s.views.kept()).toEqual(["v1"]);
  });

  it("reports the hold on the new handshake of a device that reconnects after the edge restarted, and drops it when the edge's desired state no longer has the person holding it", async () => {
    const s = setup();
    await s.views.run(s.call("view_open", { view: "v1", run: "r1", window: "w1" }), s.driver);
    await s.views.opened("v1");
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    await s.views.input("v1", { kind: "take", seen: s.frames().at(-1)?.seq ?? 0 });
    await s.views.run(s.call("view_control", { view: "v1", control: "person" }), s.driver);
    // the edge restarted: the link dropped, the view is paused, and the same worker is admitted again with the view listed, held by the person
    s.views.suspend();
    await s.views.apply([{ id: "v1", holder: "person" }]);
    await vi.advanceTimersByTimeAsync(RESULT_KEPT_MS - 1000);
    expect(s.views.kept()).toEqual(["v1"]);
    // the device makes its channel again for the same view: it is told the hold is still its own, and a picture follows
    s.sent.length = 0;
    await s.views.opened("v1");
    await vi.advanceTimersByTimeAsync(10);
    expect(s.sent[0]).toMatchObject({ kind: "control", control: "person" });
    expect(s.views.holds("v1")).toBe(true);
    expect(s.frames().length).toBeGreaterThan(0);
    // a view the edge no longer lists as the person's is told sylo holds it, on the same handshake
    s.views.suspend();
    await s.views.apply([{ id: "v1", holder: "sylo" }]);
    s.sent.length = 0;
    await s.views.opened("v1");
    expect(s.sent[0]).toMatchObject({ kind: "control", control: "sylo" });
    expect(s.views.control).toBe("sylo");
  });

  it("answers a hand-over to the person for a view that already holds the browser with done, whatever the take, and sends the device nothing", async () => {
    const s = setup();
    await s.views.run(s.call("view_open", { view: "v1", run: "r1", window: "w1" }), s.driver);
    await s.views.opened("v1");
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    await s.views.input("v1", { kind: "take", seen: s.frames().at(-1)?.seq ?? 0 });
    await s.views.run(s.call("view_control", { view: "v1", control: "person" }), s.driver);
    expect(s.views.holds("v1")).toBe(true);
    // the edge restarted and probes the view it finds: no fresh take came with it, and the device is not there
    s.views.suspend();
    await s.views.apply([{ id: "v1", holder: "person" }]);
    await vi.advanceTimersByTimeAsync(5000);
    s.sent.length = 0;
    const probe = s.views.run(s.call("view_control", { view: "v1", control: "person" }), s.driver);
    const answered = expect(probe).resolves.toContain('"holder":"v1"');
    await vi.advanceTimersByTimeAsync(5000);
    await answered;
    expect(s.views.holds("v1")).toBe(true);
    expect(s.sent).toEqual([]);
    // a view that does not hold the browser keeps the rules: refused unless the device asked, and a view that is not open is not found
    await s.views.run(s.call("view_open", { view: "v2", run: "r2", window: "w2" }), s.driver);
    await s.views.opened("v2");
    const other = s.views.run(s.call("view_control", { view: "v2", control: "person" }), s.driver);
    const refused = expect(other).rejects.toMatchObject({ code: "not_found" });
    await vi.advanceTimersByTimeAsync(5000);
    await refused;
    expect(s.views.holds("v1")).toBe(true);
    await expect(s.views.run(s.call("view_control", { view: "v9", control: "person" }), s.driver)).rejects.toMatchObject({ code: "not_found" });
  });

  it("opens a view for another window while the person holds one, and refuses one for the held window itself", async () => {
    const s = setup();
    await s.views.run(s.call("view_open", { view: "v1", run: "r1", window: "w1" }), s.driver);
    await s.views.opened("v1");
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    await s.views.input("v1", { kind: "take", seen: s.frames().at(-1)?.seq ?? 0 });
    await s.views.run(s.call("view_control", { view: "v1", control: "person" }), s.driver);
    expect(s.views.control).toBe("person");
    await expect(s.views.run(s.call("view_open", { view: "v3", run: "r1", window: "w1" }), s.driver)).rejects.toMatchObject({ code: "person_active" });
    await expect(s.views.run(s.call("view_open", { view: "v2", run: "r2", window: "w2" }), s.driver)).resolves.toContain("v2");
    // the person still holds their own window
    expect(s.views.holds("v1")).toBe(true);
  });

  it("asks the driver about a fill by its tab", async () => {
    const s = await opened();
    await give(s);
    const reaching = new Map([["held-tab", true]]);
    const driver = {
      ...s.driver,
      homeWindow: () => "w1",
      reaches: async (_: string, where: { target?: string }) => reaching.get(String(where.target)) ?? false,
    } as unknown as BrowserDriver;
    expect(await s.views.meetsHands(driver, { target: "held-tab" })).toBe(true);
    expect(await s.views.meetsHands(driver, { target: "other-tab" })).toBe(false);
  });
});

describe("a view's pictures and the input made on them", () => {
  let activated: ((info: { windowId: number }) => void) | undefined;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(1_790_000_000_000);
    (globalThis as { chrome?: unknown }).chrome = {
      tabs: {
        get: async () => ({ windowId: 1 }),
        update: async () => undefined,
        reload,
        onActivated: { addListener: (each: (info: { windowId: number }) => void) => (activated = each) },
      },
      windows: { update: async () => undefined },
    };
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("numbers each picture from 1 and names the document and the time", async () => {
    const s = await opened();
    await firstPicture(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(150);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    expect(
      s
        .frames()
        .map((f) => f.seq)
        .slice(0, 2),
    ).toEqual([1, 2]);
    expect(s.frames()[0]).toMatchObject({ doc: "L1", at: 1_790_000_000_000, width: 100, height: 80 });
  });

  it("sends the newest frame of a burst late and never drops it, and draws a still page again from a new capture", async () => {
    const s = await opened();
    await firstPicture(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(20);
    s.frame(tag("second"));
    await vi.advanceTimersByTimeAsync(20);
    s.frame(tag("third"));
    // The pacing gap is not over: only the first has gone.
    expect(s.frames().map((f) => f.seq)).toEqual([1]);
    await vi.advanceTimersByTimeAsync(100);
    // The newest one went when the gap ended, the middle one was replaced by it.
    expect(s.frames().map((f) => f.seq)).toEqual([1, 2]);
    expect(tagOf(s.frames()[1]?.jpeg)).toBe("third");
    // A page that stands still is taken again about each second: a capture made then, not the old image sent again.
    await vi.advanceTimersByTimeAsync(1500);
    const again = s.frames().at(-1);
    expect(again?.seq).toBeGreaterThan(2);
    expect(tagOf(again?.jpeg)).toBe("shot");
    expect(s.calls.some((c) => c.method === "Page.captureScreenshot")).toBe(true);
  });

  it("keeps only the newest picture while the link has not sent on what it holds, and sends it when the link has caught up", async () => {
    const s = await opened();
    await firstPicture(s);
    s.frame(tag("first"));
    await vi.advanceTimersByTimeAsync(10);
    expect(s.frames().map((f) => f.seq)).toEqual([1]);
    s.state.congested = true;
    for (const name of ["second", "third", "fourth"]) {
      await vi.advanceTimersByTimeAsync(60);
      s.frame(tag(name));
    }
    // Nothing more is sealed while the link is behind: not a queue of pictures that would show the page late.
    await vi.advanceTimersByTimeAsync(500);
    expect(s.frames().map((f) => f.seq)).toEqual([1]);
    s.state.congested = false;
    await vi.advanceTimersByTimeAsync(100);
    // The newest went and the ones before it were dropped unsent; the numbers run on with none skipped.
    expect(s.frames().map((f) => f.seq)).toEqual([1, 2]);
    expect(tagOf(s.frames()[1]?.jpeg)).toBe("fourth");
  });

  it("sends the first picture of a view at once even when the link holds more than it has sent on, and holds the pictures after it", async () => {
    const s = await opened();
    s.state.congested = true;
    s.frame(tag("first"));
    await vi.advanceTimersByTimeAsync(10);
    expect(s.frames().map((f) => f.seq)).toEqual([1]);
    await vi.advanceTimersByTimeAsync(60);
    s.frame(tag("second"));
    await vi.advanceTimersByTimeAsync(300);
    expect(s.frames().map((f) => f.seq)).toEqual([1]);
    s.state.congested = false;
    await vi.advanceTimersByTimeAsync(100);
    expect(s.frames().map((f) => f.seq)).toEqual([1, 2]);
  });

  it("does not send a picture held for a congested link to a view that ended or whose page moved on", async () => {
    const s = await opened();
    s.frame(tag("first"));
    await vi.advanceTimersByTimeAsync(10);
    s.state.congested = true;
    await vi.advanceTimersByTimeAsync(60);
    s.frame(tag("held"));
    await vi.advanceTimersByTimeAsync(10);
    s.navigate("L2");
    s.state.congested = false;
    await vi.advanceTimersByTimeAsync(200);
    expect(s.frames().some((f) => tagOf(f.jpeg) === "held")).toBe(false);
  });

  it("does not let an input land on the state of the page before a burst: the frame that burst ended on is the one a hand over is after", async () => {
    const s = await opened();
    s.frame();
    await vi.advanceTimersByTimeAsync(20);
    s.frame(tag("after the act"));
    const before = s.frames().at(-1)?.seq ?? 0;
    // The edge hands the browser over inside the gap: the person gets a new capture, and an input naming the picture before it is stale.
    await give(s);
    await vi.advanceTimersByTimeAsync(10);
    expect(await s.views.input("v1", tap(before))).toBe(false);
    expect(s.stale()).toBe(1);
    const latest = s.frames().at(-1);
    expect(tagOf(latest?.jpeg)).toBe("shot");
    expect(await s.views.input("v1", tap(latest?.seq ?? 0))).toBe(true);
  });

  describe("the answer to each numbered input", () => {
    const acks = (s: Awaited<ReturnType<typeof opened>>) => s.sent.filter((down) => down.kind === "ack");
    const counted = (seen: number, n: number): ViewUp => ({ kind: "tap", x: 1, y: 2, seen, n });

    it("says an input reached the page after Chrome took it, and says nothing for one that carries no number", async () => {
      const s = await opened();
      await give(s);
      await vi.advanceTimersByTimeAsync(10);
      const seq = s.frames().at(-1)?.seq ?? 0;
      expect(await s.views.input("v1", counted(seq, 4))).toBe(true);
      expect(acks(s)).toEqual([{ kind: "ack", n: 4, result: "landed" }]);
      expect(s.calls.filter((each) => each.method === "Input.dispatchMouseEvent").length).toBeGreaterThan(0);
      expect(await s.views.input("v1", tap(seq))).toBe(true);
      expect(await s.views.input("v1", { kind: "key", key: "Enter", seen: seq, n: 5 })).toBe(true);
      expect(await s.views.input("v1", { kind: "text", text: "a", seen: seq, n: 6 })).toBe(true);
      expect(acks(s)).toEqual([
        { kind: "ack", n: 4, result: "landed" },
        { kind: "ack", n: 5, result: "landed" },
        { kind: "ack", n: 6, result: "landed" },
      ]);
    });

    it("says a person who does not hold the browser was not heard, and no event reached the page", async () => {
      const s = await opened();
      s.frame();
      await vi.advanceTimersByTimeAsync(10);
      expect(await s.views.input("v1", counted(1, 1))).toBe(false);
      expect(acks(s)).toEqual([{ kind: "ack", n: 1, result: "not_held" }]);
      expect(s.dispatched()).toBe(0);
    });

    it("says an input made on a picture of a page that moved on was dropped as stale, with the stale note as before", async () => {
      const s = await opened();
      await give(s);
      await vi.advanceTimersByTimeAsync(10);
      const seq = s.frames().at(-1)?.seq ?? 0;
      s.navigate("L2");
      expect(await s.views.input("v1", counted(seq, 2))).toBe(false);
      expect(acks(s)).toEqual([{ kind: "ack", n: 2, result: "stale" }]);
      expect(s.stale()).toBe(1);
    });

    it("says an input the page left while it waited at the debugger's gate was dropped as stale, and no event of it reached the page", async () => {
      const s = await opened();
      await give(s);
      await vi.advanceTimersByTimeAsync(10);
      const seq = s.frames().at(-1)?.seq ?? 0;
      s.state.holdInput = "all";
      const pending = s.views.input("v1", counted(seq, 7));
      await vi.advanceTimersByTimeAsync(10);
      s.navigate("L2");
      s.state.holdInput = undefined;
      for (const wake of s.state.released.splice(0)) {
        wake();
      }
      expect(await pending).toBe(false);
      expect(acks(s)).toEqual([{ kind: "ack", n: 7, result: "stale" }]);
      expect(s.state.refused.length).toBeGreaterThan(0);
    });

    it("says an input Chrome would not take failed, and still reports the failure", async () => {
      const s = await opened();
      await give(s);
      await vi.advanceTimersByTimeAsync(10);
      const seq = s.frames().at(-1)?.seq ?? 0;
      s.state.failPress = "Input.dispatchMouseEvent: No target with given id";
      await expect(s.views.input("v1", counted(seq, 3))).rejects.toThrow();
      expect(acks(s)).toEqual([{ kind: "ack", n: 3, result: "failed" }]);
    });

    it("says a tap whose press went is landed even when its release fails: the click happened, and the release is let go", async () => {
      const s = await opened();
      await give(s);
      await vi.advanceTimersByTimeAsync(10);
      const seq = s.frames().at(-1)?.seq ?? 0;
      s.state.failRelease = "Input.dispatchMouseEvent: no answer";
      await expect(s.views.input("v1", counted(seq, 8))).rejects.toThrow();
      expect(acks(s)).toEqual([{ kind: "ack", n: 8, result: "landed" }]);
      expect(s.state.down).toBe(false);
    });

    it("says a key whose key down went is landed even when its key up fails", async () => {
      const s = await opened();
      await give(s);
      await vi.advanceTimersByTimeAsync(10);
      const seq = s.frames().at(-1)?.seq ?? 0;
      s.state.failKeyUp = "Input.dispatchKeyEvent: no answer";
      await expect(s.views.input("v1", { kind: "key", key: "Enter", seen: seq, n: 9 })).rejects.toThrow();
      expect(acks(s)).toEqual([{ kind: "ack", n: 9, result: "landed" }]);
    });

    it("says an Enter whose key down submitted the form is landed when the page changed and Chrome refuses the key up", async () => {
      const s = await opened();
      await give(s);
      await vi.advanceTimersByTimeAsync(10);
      const seq = s.frames().at(-1)?.seq ?? 0;
      s.state.holdInput = "keyUp";
      const pending = s.views.input("v1", { kind: "key", key: "Enter", seen: seq, n: 11 });
      await vi.advanceTimersByTimeAsync(50);
      s.navigate("L2");
      s.state.holdInput = undefined;
      for (const wake of s.state.released.splice(0)) {
        wake();
      }
      await pending.catch(() => undefined);
      expect(acks(s)).toEqual([{ kind: "ack", n: 11, result: "landed" }]);
    });

    it("says a hold lost while the input went was not held, not stale", async () => {
      const s = await opened();
      await give(s);
      await vi.advanceTimersByTimeAsync(10);
      const seq = s.frames().at(-1)?.seq ?? 0;
      s.state.holdInput = "all";
      const pending = s.views.input("v1", counted(seq, 10));
      await vi.advanceTimersByTimeAsync(10);
      await s.views.run(s.call("view_control", { view: "v1", control: "sylo" }), s.driver);
      s.state.holdInput = undefined;
      for (const wake of s.state.released.splice(0)) {
        wake();
      }
      await pending.catch(() => undefined);
      expect(acks(s)).toEqual([{ kind: "ack", n: 10, result: "not_held" }]);
    });
  });

  it("shares one screencast between two views of a tab: ending one leaves the other its pictures and its file chooser interception", async () => {
    const s = await opened();
    await s.views.run(s.call("view_open", { view: "v2", run: "r" }), s.driver);
    await s.views.opened("v2");
    const starts = () => s.calls.filter((c) => c.method === "Page.startScreencast").length;
    expect(starts()).toBe(1);
    await s.views.run(s.call("view_close", { view: "v1" }), s.driver);
    expect(s.calls.some((c) => c.method === "Page.stopScreencast")).toBe(false);
    expect(s.calls.some((c) => c.method === "Page.setInterceptFileChooserDialog" && c.params.enabled === false)).toBe(false);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    expect(s.frames().length).toBeGreaterThan(0);
    await s.views.run(s.call("view_close", { view: "v2" }), s.driver);
    expect(s.calls.some((c) => c.method === "Page.stopScreencast")).toBe(true);
    expect(s.calls.some((c) => c.method === "Page.setInterceptFileChooserDialog" && c.params.enabled === false)).toBe(true);
  });

  it("opens no view that names no run, since an offer for any run could answer it", async () => {
    const s = setup();
    await expect(s.views.run(s.call("view_open", { view: "v1" }), s.driver)).rejects.toMatchObject({ code: "invalid_args" });
    expect(s.views.count).toBe(0);
  });

  it("opens no view of a window that another run has used, and lets a window go once it is closed or the link ends", async () => {
    const s = setup();
    await s.views.run(s.call("view_open", { view: "v1", run: "r1", window: "w2" }), s.driver);
    // An offer signed for another run cannot open a view of that window.
    await expect(s.views.run(s.call("view_open", { view: "v2", run: "r2", window: "w2" }), s.driver)).rejects.toMatchObject({ code: "not_found" });
    expect(s.views.count).toBe(1);
    // The same run may open another view of its own window, and another run its own window.
    await s.views.run(s.call("view_open", { view: "v3", run: "r1", window: "w2" }), s.driver);
    await s.views.run(s.call("view_open", { view: "v4", run: "r2", window: "w3" }), s.driver);
    // A window that a fill of one run named first is that run's.
    s.views.noteWindow("w4", "r1");
    await expect(s.views.run(s.call("view_open", { view: "v5", run: "r2", window: "w4" }), s.driver)).rejects.toMatchObject({ code: "not_found" });
    s.views.forgetWindow("w4");
    await s.views.run(s.call("view_open", { view: "v5", run: "r2", window: "w4" }), s.driver);
    await s.views.closeAll();
    await s.views.run(s.call("view_open", { view: "v6", run: "r2", window: "w2" }), s.driver);
  });

  it("forgets every window's run when the work is over, so a later driver's window of the same name is open to any run", async () => {
    const s = setup();
    await s.views.run(s.call("view_open", { view: "v1", run: "r1", window: "w2" }), s.driver);
    await expect(s.views.run(s.call("view_open", { view: "v2", run: "r2", window: "w2" }), s.driver)).rejects.toMatchObject({ code: "not_found" });
    await s.views.forgetWindows();
    // (the views end with the names: none keeps a window name that a later driver gives to another run)
    expect(s.views.count).toBe(0);
    await s.views.run(s.call("view_open", { view: "v2", run: "r2", window: "w2" }), s.driver);
  });

  it("is given no hands before its sealed channel is open", async () => {
    const s = setup();
    await s.views.run(s.call("view_open", { view: "v1", run: "r" }), s.driver);
    await expect(s.views.run(s.call("view_control", { view: "v1", control: "person" }), s.driver)).rejects.toMatchObject({ code: "not_found" });
    expect(s.views.control).toBe("sylo");
  });

  it("gives the person the browser only on the device's sealed take, made on a picture just drawn, and once per take", async () => {
    const s = await opened();
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    // The edge's word alone gives nothing: after the wait for the device's note, the hands are refused.
    const refused = s.views.run(s.call("view_control", { view: "v1", control: "person" }), s.driver);
    const outcome = expect(refused).rejects.toMatchObject({ code: "not_found" });
    await vi.advanceTimersByTimeAsync(3500);
    await outcome;
    expect(s.views.control).toBe("sylo");
    // The refusal reaches the device on its sealed channel, so it stops waiting on the answer.
    expect(s.sent.filter((down) => down.kind === "control").at(-1)).toEqual({
      kind: "control",
      control: "sylo",
      gestures: true,
      shape: true,
      tabs: true,
      copy: true,
      acks: true,
      refused: true,
    });
    // A take on a picture that was never sent gives nothing either (and says nothing of the page: it is not an input on a point).
    expect(await s.views.input("v1", { kind: "take", seen: 4_000_000_000 })).toBe(false);
    expect(s.stale()).toBe(0);
    const late = s.views.run(s.call("view_control", { view: "v1", control: "person" }), s.driver);
    const lateOutcome = expect(late).rejects.toMatchObject({ code: "not_found" });
    await vi.advanceTimersByTimeAsync(3500);
    await lateOutcome;
    // A take on the picture the person sees, arriving just after the edge's word, is enough; and it is spent by being used.
    const seq = s.frames().at(-1)?.seq ?? 0;
    const given = s.views.run(s.call("view_control", { view: "v1", control: "person" }), s.driver);
    await s.views.input("v1", { kind: "take", seen: seq });
    await vi.advanceTimersByTimeAsync(100);
    await given;
    expect(s.views.control).toBe("person");
    await s.views.run(s.call("view_control", { view: "v1", control: "sylo" }), s.driver);
    const again = s.views.run(s.call("view_control", { view: "v1", control: "person" }), s.driver);
    const againOutcome = expect(again).rejects.toMatchObject({ code: "not_found" });
    await vi.advanceTimersByTimeAsync(3500);
    await againOutcome;
  });

  it("tells its views the picture is stale when the page's renderer crashes, and reloads that tab", async () => {
    const s = await opened();
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    reload.mockClear();
    const before = s.stale();
    s.emit({ method: "Inspector.targetCrashed", params: {}, sessionId: SESSION });
    await vi.advanceTimersByTimeAsync(10);
    expect(s.stale()).toBe(before + 1);
    expect(reload).toHaveBeenCalledWith(7);
  });

  it("opens the window's last page for a take-over when the window has no tab left, and refuses it only when there is no page to open", async () => {
    const s = await opened();
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const seq = s.frames().at(-1)?.seq ?? 0;
    s.state.front = "";
    s.state.reopened = "again";
    await s.views.input("v1", { kind: "take", seen: seq });
    await s.views.run(s.call("view_control", { view: "v1", control: "person" }), s.driver);
    expect(s.state.reopens).toBe(1);
    expect(s.views.control).toBe("person");
    await s.views.run(s.call("view_control", { view: "v1", control: "sylo" }), s.driver);
    s.state.front = "";
    s.state.reopened = undefined;
    await s.views.input("v1", { kind: "take", seen: seq });
    const refused = expect(s.views.run(s.call("view_control", { view: "v1", control: "person" }), s.driver)).rejects.toMatchObject({ code: "not_found" });
    await vi.advanceTimersByTimeAsync(3500);
    await refused;
  });

  it("lets through only an input made on the picture of the page as it still is, in the stretch of control it was drawn in", async () => {
    const s = await opened();
    await firstPicture(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    // Before the hand over, the picture was drawn when Sylo held the browser: no hands, no input.
    expect(await s.views.input("v1", tap(1))).toBe(false);
    await give(s);
    await vi.advanceTimersByTimeAsync(10);
    // The picture of the old stretch is no ground; the same page drawn again in the new stretch is.
    expect(await s.views.input("v1", tap(1))).toBe(false);
    expect(s.stale()).toBe(1);
    const again = s.frames().at(-1);
    expect(again?.seq).toBe(2);
    expect(await s.views.input("v1", tap(again?.seq ?? 0))).toBe(true);
    expect(s.dispatched()).toBe(3);
  });

  it("sends the person's tap, text and keys as the person's own, so the guard does not take them for Sylo acting", async () => {
    const s = await opened();
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const seen = s.frames().at(-1)?.seq ?? 0;
    expect(await s.views.input("v1", tap(seen))).toBe(true);
    expect(await s.views.input("v1", { kind: "text", text: "hi", seen })).toBe(true);
    const inputs = s.calls.filter((each) => each.method.startsWith("Input."));
    expect(inputs.length).toBeGreaterThanOrEqual(3);
    expect(inputs.every((each) => each.options?.person === true && each.options.sessionId === SESSION)).toBe(true);
  });

  it("keeps when the person's hands were last on a view they hold, so a page's move waits for them (nothing of what they did)", async () => {
    const s = await opened();
    expect(s.views.quietFor()).toBe(Number.POSITIVE_INFINITY);
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const seen = s.frames().at(-1)?.seq ?? 0;
    expect(await s.views.input("v1", tap(seen))).toBe(true);
    expect(s.views.quietFor()).toBeLessThan(1000);
    await vi.advanceTimersByTimeAsync(7000);
    expect(s.views.quietFor()).toBeGreaterThanOrEqual(7000);
    // a view that does not hold the browser sets nothing
    const other = await opened();
    expect(await other.views.input("v1", tap(1))).toBe(false);
    expect(other.views.quietFor()).toBe(Number.POSITIVE_INFINITY);
  });

  it("tells the device in its control notes that it takes scrolls and drags, so a device never sends one to an extension that ends the view on it", async () => {
    const s = await opened();
    expect(s.sent.filter((down) => down.kind === "control")).toEqual([
      { kind: "control", control: "sylo", gestures: true, shape: true, tabs: true, copy: true, acks: true },
    ]);
    await give(s);
    expect(s.sent.filter((down) => down.kind === "control").at(-1)).toEqual({
      kind: "control",
      control: "person",
      gestures: true,
      shape: true,
      tabs: true,
      copy: true,
      acks: true,
    });
  });

  /** A window of three tabs the driver knows, the second in front; `listing` is what a look at them gives, and `chosen` the tabs the person chose. */
  const withTabs = (s: ReturnType<typeof setup>) => {
    const listing = [
      { id: "t1", current: false, title: "Shop", url: "https://shop.example.com/cart?x=1" },
      { id: "t2", current: true, title: "", url: "https://login.example.com/" },
    ];
    const chosen: (string | undefined)[] = [];
    const driver = {
      ...s.driver,
      tabList: async () => listing.map((tab) => ({ ...tab })),
      chooseTab: async (_: string | undefined, id: string) => {
        chosen.push(id);
        return listing.some((tab) => tab.id === id);
      },
    } as unknown as BrowserDriver;
    return { driver, listing, chosen };
  };
  const tabNotes = (s: ReturnType<typeof setup>) => s.sent.filter((down): down is Extract<ViewDown, { kind: "tabs" }> => down.kind === "tabs");

  it("tells the viewer which tabs its window has once it asks, and again only when a tab comes, goes or is renamed", async () => {
    const s = setup();
    const { driver, listing } = withTabs(s);
    await s.views.run(s.call("view_open", { view: "v1", run: "r" }), driver);
    await s.views.opened("v1");
    // a device that has not asked (an older app, which would end the view on a note it cannot read) is sent none, whatever changes
    s.listener({ method: "Target.targetCreated", params: {} });
    await vi.advanceTimersByTimeAsync(400);
    expect(tabNotes(s)).toEqual([]);
    await s.views.input("v1", { kind: "tabs" });
    await vi.advanceTimersByTimeAsync(400);
    // the host only: the address is the page's own
    expect(tabNotes(s)).toEqual([
      {
        kind: "tabs",
        tabs: [
          { id: "t1", title: "Shop", host: "shop.example.com", current: false },
          { id: "t2", title: "", host: "login.example.com", current: true },
        ],
      },
    ]);
    // nothing changed: a look sends nothing
    s.listener({ method: "Target.targetInfoChanged", params: {} });
    await vi.advanceTimersByTimeAsync(400);
    expect(tabNotes(s)).toHaveLength(1);
    // a title changes a dozen times as a page loads: one note
    listing[1] = { id: "t2", current: true, title: "Sign in", url: "https://login.example.com/" };
    for (let n = 0; n < 12; n++) {
      s.listener({ method: "Target.targetInfoChanged", params: {} });
    }
    await vi.advanceTimersByTimeAsync(400);
    expect(tabNotes(s)).toHaveLength(2);
    expect(tabNotes(s)[1]?.tabs[1]).toEqual({ id: "t2", title: "Sign in", host: "login.example.com", current: true });
    listing.push({ id: "t3", current: false, title: "New tab", url: "about:blank" });
    s.listener({ method: "Target.targetCreated", params: {} });
    await vi.advanceTimersByTimeAsync(400);
    expect(tabNotes(s)).toHaveLength(3);
    expect(tabNotes(s)[2]?.tabs.map((tab) => tab.id)).toEqual(["t1", "t2", "t3"]);
    // the viewer's channel made again after a pause is told the list afresh (it asks again on the new channel; the ask is kept for the view)
    await s.views.opened("v1");
    await vi.advanceTimersByTimeAsync(400);
    expect(tabNotes(s)).toHaveLength(4);
  });

  it("sends at most as many tabs as the device reads, the front one among them: a longer note would end the view on the device", async () => {
    const s = setup();
    const { driver, listing } = withTabs(s);
    for (let n = 3; n <= MAX_VIEW_TABS + 1; n += 1) {
      listing.push({ id: `t${n}`, current: false, title: `Tab ${n}`, url: `https://t${n}.example/` });
    }
    expect(listing.length).toBe(MAX_VIEW_TABS + 1);
    await s.views.run(s.call("view_open", { view: "v1", run: "r" }), driver);
    await s.views.opened("v1");
    await s.views.input("v1", { kind: "tabs" });
    await vi.advanceTimersByTimeAsync(400);
    const notes = tabNotes(s);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.tabs).toHaveLength(MAX_VIEW_TABS);
    expect(notes[0]?.tabs.some((tab) => tab.current)).toBe(true);
  });

  it("sends no tabs to a view whose channel is not open, and none for a driver that cannot list", async () => {
    const s = setup();
    const { driver } = withTabs(s);
    await s.views.run(s.call("view_open", { view: "v1", run: "r" }), driver);
    s.listener({ method: "Target.targetCreated", params: {} });
    await vi.advanceTimersByTimeAsync(400);
    expect(tabNotes(s)).toEqual([]);
    const plain = await opened();
    await plain.views.input("v1", { kind: "tabs" });
    plain.listener({ method: "Target.targetCreated", params: {} });
    await vi.advanceTimersByTimeAsync(400);
    expect(tabNotes(plain)).toEqual([]);
  });

  it("chooses the tab the person taps while they hold the browser, and nothing while Sylo holds it or for a tab the window does not have", async () => {
    const s = setup();
    const { driver, chosen } = withTabs(s);
    await s.views.run(s.call("view_open", { view: "v1", run: "r" }), driver);
    await s.views.opened("v1");
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    // Sylo holds the browser: the choice is the person's to make only with it
    expect(await s.views.input("v1", { kind: "tab", id: "t1" })).toBe(false);
    expect(chosen).toEqual([]);
    await s.views.input("v1", { kind: "take", seen: s.frames().at(-1)?.seq ?? 0 });
    await s.views.run(s.call("view_control", { view: "v1", control: "person" }), driver);
    await s.views.input("v1", { kind: "tab", id: "t1" });
    expect(chosen).toEqual(["t1"]);
    await s.views.input("v1", { kind: "tab", id: "t9" });
    expect(chosen).toEqual(["t1", "t9"]);
    // and the view still stands: the choice ends nothing
    expect(s.views.holds("v1")).toBe(true);
  });

  it("moves the pointer to a tap's point before the press, and presses and releases the left button there", async () => {
    const s = await opened();
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const seen = s.frames().at(-1)?.seq ?? 0;
    expect(await s.views.input("v1", { kind: "tap", x: 40, y: 25, seen })).toBe(true);
    const mouse = s.calls.filter((each) => each.method === "Input.dispatchMouseEvent").map((each) => each.params);
    expect(mouse).toEqual([
      { type: "mouseMoved", x: 40, y: 25, button: "none", buttons: 0 },
      { type: "mousePressed", x: 40, y: 25, button: "left", buttons: 1, clickCount: 1 },
      { type: "mouseReleased", x: 40, y: 25, button: "left", buttons: 0, clickCount: 1 },
    ]);
  });

  it("scrolls the page with the wheel at the point the finger is, as the person's own input", async () => {
    const s = await opened();
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const seen = s.frames().at(-1)?.seq ?? 0;
    expect(await s.views.input("v1", { kind: "scroll", x: 50, y: 30, dx: 0, dy: 360, seen })).toBe(true);
    const wheel = s.calls.filter((each) => each.method === "Input.dispatchMouseEvent");
    expect(wheel.map((each) => each.params)).toEqual([{ type: "mouseWheel", x: 50, y: 30, deltaX: 0, deltaY: 360 }]);
    expect(wheel[0]?.options).toEqual({ sessionId: SESSION, person: true, commit: 0 });
    // An old picture is no ground for a scroll either.
    await vi.advanceTimersByTimeAsync(2500);
    expect(await s.views.input("v1", { kind: "scroll", x: 50, y: 30, dx: 0, dy: 360, seen })).toBe(false);
    expect(s.stale()).toBe(1);
  });

  it("holds the left button for a drag, in order, and lets it go at the end at the point the end names", async () => {
    const s = await opened();
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const seen = s.frames().at(-1)?.seq ?? 0;
    const sent = [
      s.views.input("v1", { kind: "drag", phase: "start", x: 10, y: 10, seen }),
      s.views.input("v1", { kind: "drag", phase: "move", x: 20, y: 12, seen }),
      s.views.input("v1", { kind: "drag", phase: "move", x: 30, y: 14, seen }),
    ];
    expect(await Promise.all(sent)).toEqual([true, true, true]);
    expect(await s.views.input("v1", { kind: "drag", phase: "end", x: 35, y: 16, seen })).toBe(true);
    const mouse = s.calls.filter((each) => each.method === "Input.dispatchMouseEvent").map((each) => each.params);
    expect(mouse).toEqual([
      { type: "mousePressed", x: 10, y: 10, button: "left", buttons: 1, clickCount: 1 },
      { type: "mouseMoved", x: 20, y: 12, button: "left", buttons: 1 },
      { type: "mouseMoved", x: 30, y: 14, button: "left", buttons: 1 },
      { type: "mouseReleased", x: 35, y: 16, button: "left", buttons: 0, clickCount: 1 },
    ]);
  });

  it("lets the button up where it stands, and never at the device's point, when a drag's end is made on a page that has changed", async () => {
    const s = await opened();
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const seen = s.frames().at(-1)?.seq ?? 0;
    await s.views.input("v1", { kind: "drag", phase: "start", x: 10, y: 10, seen });
    await s.views.input("v1", { kind: "drag", phase: "move", x: 30, y: 14, seen });
    // The page moved on (a navigation): the end is not made on this page, so it lets go where the button already is, and the device is told.
    s.navigate("L2");
    expect(await s.views.input("v1", { kind: "drag", phase: "end", x: 99, y: 98, seen })).toBe(false);
    expect(s.stale()).toBe(1);
    const mouse = s.calls.filter((each) => each.method === "Input.dispatchMouseEvent").map((each) => each.params);
    expect(mouse.at(-1)).toEqual({ type: "mouseReleased", x: 30, y: 14, button: "left", buttons: 0, clickCount: 1 });
    expect(mouse.filter((each) => each?.type === "mouseReleased")).toHaveLength(1);
    // Nothing is down now, so a later end releases nothing more.
    expect(await s.views.input("v1", { kind: "drag", phase: "end", x: 99, y: 98, seen })).toBe(false);
    expect(s.calls.filter((each) => each.method === "Input.dispatchMouseEvent")).toHaveLength(mouse.length);
  });

  it("lets an old press up where it stands before a tap or a second drag start presses again", async () => {
    const s = await opened();
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const seen = s.frames().at(-1)?.seq ?? 0;
    const types = () =>
      s.calls
        .filter((each) => each.method === "Input.dispatchMouseEvent")
        .map((each) => `${(each.params as { type: string }).type}@${(each.params as { x: number }).x}`);
    await s.views.input("v1", { kind: "drag", phase: "start", x: 10, y: 10, seen });
    expect(await s.views.input("v1", { kind: "tap", x: 40, y: 25, seen })).toBe(true);
    expect(types()).toEqual(["mousePressed@10", "mouseReleased@10", "mouseMoved@40", "mousePressed@40", "mouseReleased@40"]);
    const before = types().length;
    await s.views.input("v1", { kind: "drag", phase: "start", x: 11, y: 11, seen });
    await s.views.input("v1", { kind: "drag", phase: "start", x: 50, y: 50, seen });
    expect(types().slice(before)).toEqual(["mousePressed@11", "mouseReleased@11", "mousePressed@50"]);
    // The view ends: only the press that is down now is let up, once, at its own point.
    await s.views.input("v1", { kind: "end" });
    expect(types().slice(before + 3)).toEqual(["mouseReleased@50"]);
  });

  it("moves or releases nothing for a drag whose press never landed", async () => {
    const s = await opened();
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const seen = s.frames().at(-1)?.seq ?? 0;
    expect(await s.views.input("v1", { kind: "drag", phase: "move", x: 20, y: 12, seen })).toBe(false);
    expect(await s.views.input("v1", { kind: "drag", phase: "end", x: 20, y: 12, seen })).toBe(false);
    expect(s.dispatched()).toBe(0);
  });

  it.each([
    ["a tap after it", "tap"],
    ["the browser going back to Sylo", "sylo"],
    ["the view's end", "end"],
    ["the page's commit", "navigate"],
  ] as const)("sends no release to the page when a drag's press never went, whatever comes next: %s", async (_, next) => {
    const s = await opened();
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const seen = s.frames().at(-1)?.seq ?? 0;
    // the press fails before it reaches Chrome, in a way that is not the page having changed
    s.state.failPress = "Input.dispatchMouseEvent: a picture of the tab did not finish";
    await s.views.input("v1", { kind: "drag", phase: "start", x: 10, y: 10, seen }).catch(() => undefined);
    const released = (): number => s.calls.filter((each) => each.params.type === "mouseReleased").length;
    expect(released()).toBe(0);
    await afterwards(s, next);
    // (a tap's own press and release are the only releases a page may see)
    expect(released()).toBe(next === "tap" ? 1 : 0);
    expect(s.state.down).toBe(false);
  });

  const afterwards = async (s: Awaited<ReturnType<typeof opened>>, next: "tap" | "sylo" | "end" | "navigate"): Promise<void> => {
    if (next === "navigate") {
      s.navigate("L2");
    } else if (next === "tap") {
      s.frame();
      await vi.advanceTimersByTimeAsync(10);
      await s.views.input("v1", tap(s.frames().at(-1)?.seq ?? 0));
    } else if (next === "sylo") {
      await s.views.run(s.call("view_control", { view: "v1", control: "sylo" }), s.driver);
    } else {
      await s.views.input("v1", { kind: "end" });
    }
  };

  const gone = (s: Awaited<ReturnType<typeof opened>>, type: string): number => s.calls.filter((each) => each.params.type === type).length;

  it("sends no drag move after a failed start: the view holds nothing, so the phone's next moves are dropped, not sent with a button that is not down", async () => {
    const s = await opened();
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const seen = s.frames().at(-1)?.seq ?? 0;
    s.state.failPress = "Input.dispatchMouseEvent: a picture of the tab did not finish";
    await s.views.input("v1", { kind: "drag", phase: "start", x: 10, y: 10, seen }).catch(() => undefined);
    const before = s.calls.length;
    await s.views.input("v1", { kind: "drag", phase: "move", x: 20, y: 20, seen }).catch(() => undefined);
    expect(s.calls.slice(before).filter((each) => each.params.type === "mouseMoved")).toEqual([]);
  });

  it.each([
    ["control going back to Sylo", "sylo"],
    ["the view's end", "end"],
  ] as const)("lets up a tap's press that went but was never answered, once, on %s", async (_, then) => {
    const s = await opened();
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const seen = s.frames().at(-1)?.seq ?? 0;
    s.state.noAnswer = "mousePressed";
    await s.views.input("v1", tap(seen)).catch(() => undefined);
    expect(s.state.down).toBe(false);
    expect(gone(s, "mouseReleased")).toBe(1);
    if (then === "sylo") {
      await s.views.run(s.call("view_control", { view: "v1", control: "sylo" }), s.driver);
    } else {
      await s.views.input("v1", { kind: "end" });
    }
    // (one release, and none more: nothing is held any more)
    expect(gone(s, "mouseReleased")).toBe(1);
  });

  it("lets up a key whose down went but was never answered, once, with the count of the page it went to", async () => {
    const s = await opened();
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const seen = s.frames().at(-1)?.seq ?? 0;
    s.state.noAnswer = "rawKeyDown";
    await s.views.input("v1", { kind: "key", key: "Tab", seen }).catch(() => undefined);
    expect(gone(s, "keyUp")).toBe(1);
    expect(s.calls.find((each) => each.params.type === "keyUp")?.options).toMatchObject({ person: true, commit: s.state.commits });
    await s.views.input("v1", { kind: "end" });
    expect(gone(s, "keyUp")).toBe(1);
  });

  it("lets up the key of an Enter whose down was never answered", async () => {
    const s = await opened();
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const seen = s.frames().at(-1)?.seq ?? 0;
    s.state.noAnswer = "keyDown";
    await s.views.input("v1", { kind: "key", key: "Enter", seen }).catch(() => undefined);
    await s.views.input("v1", { kind: "end" });
    expect(gone(s, "keyUp")).toBe(1);
  });

  const wakeAll = (s: Awaited<ReturnType<typeof opened>>): void => {
    for (const wake of s.state.released.splice(0)) {
      wake();
    }
  };
  const ready = async () => {
    const s = await opened();
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    return { s, seen: s.frames().at(-1)?.seq ?? 0 };
  };

  it("a drag start that waits for the copy hook is not sent once the person no longer holds the browser: nothing is left down", async () => {
    for (const then of ["sylo", "end"] as const) {
      const { s, seen } = await ready();
      await s.views.input("v1", { kind: "copies" });
      s.state.hookStall = true;
      const pending = s.views.input("v1", { kind: "drag", phase: "start", x: 10, y: 10, seen });
      await vi.advanceTimersByTimeAsync(20);
      expect(s.calls.filter((c) => c.method === "Runtime.evaluate").length).toBeGreaterThan(0);
      const left = then === "end" ? s.views.input("v1", { kind: "end" }) : s.views.run(s.call("view_control", { view: "v1", control: "sylo" }), s.driver);
      await vi.advanceTimersByTimeAsync(10);
      s.state.hookStall = false;
      for (const wake of s.state.stalled.splice(0)) {
        wake();
      }
      await pending.catch(() => undefined);
      await left.catch(() => undefined);
      await vi.advanceTimersByTimeAsync(10);
      expect(s.state.down).toBe(false);
      expect(gone(s, "mousePressed")).toBe(0);
    }
  });

  it("a tap or a key that waits for the copy hook is not sent once the person no longer holds the browser", async () => {
    for (const input of [(seen: number) => tap(seen), (seen: number) => ({ kind: "key" as const, key: "Enter", seen })]) {
      const { s, seen } = await ready();
      await s.views.input("v1", { kind: "copies" });
      s.state.hookStall = true;
      const pending = s.views.input("v1", input(seen));
      await vi.advanceTimersByTimeAsync(20);
      await s.views.run(s.call("view_control", { view: "v1", control: "sylo" }), s.driver);
      s.state.hookStall = false;
      for (const wake of s.state.stalled.splice(0)) {
        wake();
      }
      expect(await pending.catch(() => undefined)).toBe(false);
      await vi.advanceTimersByTimeAsync(10);
      expect(s.dispatched()).toBe(0);
      expect(s.state.down).toBe(false);
    }
  });

  it("a tap that waits for the copy hook is not sent while the view's end is still letting up what the person held", async () => {
    const { s, seen } = await ready();
    await s.views.input("v1", { kind: "copies" });
    expect(await s.views.input("v1", { kind: "drag", phase: "start", x: 10, y: 10, seen })).toBe(true);
    s.state.hookStall = true;
    const pending = s.views.input("v1", tap(seen));
    await vi.advanceTimersByTimeAsync(20);
    // (the end deletes the view first and lets the button up; that release waits at the gate, and the hook answers meanwhile)
    s.state.holdInput = "mouseReleased";
    const ended = s.views.input("v1", { kind: "end" });
    await vi.advanceTimersByTimeAsync(10);
    s.state.hookStall = false;
    for (const wake of s.state.stalled.splice(0)) {
      wake();
    }
    await vi.advanceTimersByTimeAsync(10);
    s.state.holdInput = undefined;
    wakeAll(s);
    expect(await pending.catch(() => undefined)).toBe(false);
    await ended;
    expect(gone(s, "mousePressed")).toBe(1);
    expect(s.state.down).toBe(false);
  });

  it("a tap or key made on a picture of one tab, waiting for the copy hook while the window's front tab changes, is not sent to the new tab", async () => {
    for (const kind of ["tap", "key"] as const) {
      const { s, seen } = await ready();
      await s.views.input("v1", { kind: "copies" });
      s.state.hookStall = true;
      const pending = s.views.input("v1", kind === "tap" ? tap(seen) : { kind: "key", key: "Enter", seen });
      await vi.advanceTimersByTimeAsync(5);
      s.state.tabs.second = 8;
      s.state.front = "second";
      await vi.advanceTimersByTimeAsync(600);
      expect(s.calls.some((c) => c.method === "Page.startScreencast" && c.options?.sessionId === "second")).toBe(true);
      s.state.hookStall = false;
      for (const wake of s.state.stalled.splice(0)) {
        wake();
      }
      expect(await pending.catch(() => undefined)).toBe(false);
      await vi.advanceTimersByTimeAsync(10);
      expect(s.dispatched()).toBe(0);
      expect(s.stale()).toBe(1);
    }
  });

  /** v1 holds the browser with a drag down; v2 is another view of the same person. */
  const twoViews = async () => {
    const { s, seen } = await ready();
    expect(await s.views.input("v1", { kind: "drag", phase: "start", x: 10, y: 10, seen })).toBe(true);
    expect(s.state.down).toBe(true);
    await s.views.run(s.call("view_open", { view: "v2", run: "r2" }), s.driver);
    await s.views.opened("v2");
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    return { s, seen };
  };
  const toldSylo = (s: Awaited<ReturnType<typeof twoViews>>["s"], view: string): boolean => {
    const notes = s.byView.filter((each) => each.view === view && each.down.kind === "control");
    const last = notes.at(-1)?.down;
    return last?.kind === "control" && last.control === "sylo";
  };

  it("the person's hold moving from one view to another lets up the first view's button, and tells it control is back with Sylo", async () => {
    const { s, seen } = await twoViews();
    await s.views.input("v2", { kind: "take", seen: s.frames().at(-1)?.seq ?? 0 });
    await s.views.run(s.call("view_control", { view: "v2", control: "person" }), s.driver);
    expect(s.views.holds("v1")).toBe(false);
    expect(s.views.holds("v2")).toBe(true);
    expect(s.state.down).toBe(false);
    expect(gone(s, "mouseReleased")).toBe(1);
    expect(toldSylo(s, "v1")).toBe(true);
    // (what the first view's phone sends after is dropped: it holds nothing now)
    const before = s.dispatched();
    expect(await s.views.input("v1", { kind: "drag", phase: "end", x: 10, y: 10, seen })).toBe(false);
    expect(s.dispatched()).toBe(before);
  });

  it("a view given the browser takes no input on a picture from before it, while the view that lost it is still letting up its button", async () => {
    const { s } = await twoViews();
    const picture = s.frames().at(-1)?.seq ?? 0;
    await s.views.input("v2", { kind: "take", seen: picture });
    s.state.holdInput = "mouseReleased";
    const giving = s.views.run(s.call("view_control", { view: "v2", control: "person" }), s.driver);
    await vi.advanceTimersByTimeAsync(20);
    expect(s.views.holds("v2")).toBe(true);
    const before = s.dispatched();
    expect(await s.views.input("v2", tap(picture))).toBe(false);
    s.state.holdInput = undefined;
    wakeAll(s);
    await giving;
    expect(s.dispatched()).toBe(before + 1);
    expect(s.state.down).toBe(false);
  });

  it("the edge's state that removes the person's hold lets up the button the view holds, and tells it control is back with Sylo", async () => {
    const { s } = await twoViews();
    await s.views.apply([
      { id: "v1", holder: "sylo" },
      { id: "v2", holder: "sylo" },
    ]);
    expect(s.views.holds("v1")).toBe(false);
    expect(s.state.down).toBe(false);
    expect(gone(s, "mouseReleased")).toBe(1);
    expect(toldSylo(s, "v1")).toBe(true);
  });

  it("the edge's state that no longer lists the view the person holds ends it with its button let up", async () => {
    const { s } = await twoViews();
    await s.views.apply([{ id: "v2", holder: "sylo" }]);
    expect(s.views.holds("v1")).toBe(false);
    expect(s.state.down).toBe(false);
    expect(gone(s, "mouseReleased")).toBe(1);
  });

  it("a tap whose move waits at the gate does not press once the person no longer holds the browser", async () => {
    const { s, seen } = await ready();
    s.state.holdInput = "mouseMoved";
    const pending = s.views.input("v1", tap(seen));
    await vi.advanceTimersByTimeAsync(50);
    await s.views.run(s.call("view_control", { view: "v1", control: "sylo" }), s.driver);
    s.state.holdInput = undefined;
    wakeAll(s);
    expect(await pending.catch(() => undefined)).toBe(false);
    await vi.advanceTimersByTimeAsync(10);
    expect(gone(s, "mousePressed")).toBe(0);
    expect(s.state.down).toBe(false);
  });

  it("an input in flight when control goes back is let up behind it: a button it puts down goes up when it settles", async () => {
    const { s, seen } = await ready();
    s.state.holdInput = "mousePressed";
    const pending = s.views.input("v1", { kind: "drag", phase: "start", x: 10, y: 10, seen });
    await vi.advanceTimersByTimeAsync(50);
    const control = s.views.run(s.call("view_control", { view: "v1", control: "sylo" }), s.driver);
    await vi.advanceTimersByTimeAsync(10);
    s.state.holdInput = undefined;
    wakeAll(s);
    await pending.catch(() => undefined);
    await control.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(10);
    expect(gone(s, "mousePressed")).toBe(1);
    expect(s.state.down).toBe(false);
  });

  it("an input in flight when the view ends is let up behind it, and a key it puts down goes up", async () => {
    const { s, seen } = await ready();
    s.state.holdInput = "mousePressed";
    const drag = s.views.input("v1", { kind: "drag", phase: "start", x: 10, y: 10, seen });
    await vi.advanceTimersByTimeAsync(50);
    const ended = s.views.input("v1", { kind: "end" });
    await vi.advanceTimersByTimeAsync(10);
    s.state.holdInput = undefined;
    wakeAll(s);
    await drag.catch(() => undefined);
    await ended;
    await vi.advanceTimersByTimeAsync(10);
    expect(s.state.down).toBe(false);
    const again = await ready();
    again.s.state.holdInput = "rawKeyDown";
    const key = again.s.views.input("v1", { kind: "key", key: "Tab", seen: again.seen });
    await vi.advanceTimersByTimeAsync(50);
    const over = again.s.views.input("v1", { kind: "end" });
    await vi.advanceTimersByTimeAsync(10);
    again.s.state.holdInput = undefined;
    wakeAll(again.s);
    await key.catch(() => undefined);
    await over;
    await vi.advanceTimersByTimeAsync(10);
    const order = again.s.calls.filter((c) => c.method === "Input.dispatchKeyEvent").map((c) => c.params.type);
    expect(order.at(-1)).toBe("keyUp");
  });

  it("a key typed in the middle of a drag leaves the drag held: its end lets the button up", async () => {
    const { s, seen } = await ready();
    expect(await s.views.input("v1", { kind: "drag", phase: "start", x: 10, y: 10, seen })).toBe(true);
    await s.views.input("v1", { kind: "key", key: "Tab", seen });
    expect(s.state.down).toBe(true);
    await s.views.input("v1", { kind: "drag", phase: "end", x: 12, y: 12, seen });
    expect(gone(s, "mouseReleased")).toBe(1);
    expect(s.state.down).toBe(false);
  });

  it("a key typed in the middle of a drag leaves the drag held: losing control lets the button up", async () => {
    const { s, seen } = await ready();
    expect(await s.views.input("v1", { kind: "drag", phase: "start", x: 10, y: 10, seen })).toBe(true);
    await s.views.input("v1", { kind: "key", key: "Tab", seen });
    await s.views.run(s.call("view_control", { view: "v1", control: "sylo" }), s.driver);
    expect(gone(s, "mouseReleased")).toBe(1);
    expect(s.state.down).toBe(false);
  });

  it("a drag's end clears what is held: a move after it is dropped, not sent as a held-button move", async () => {
    const { s, seen } = await ready();
    expect(await s.views.input("v1", { kind: "drag", phase: "start", x: 10, y: 10, seen })).toBe(true);
    expect(await s.views.input("v1", { kind: "drag", phase: "end", x: 12, y: 12, seen })).toBe(true);
    const before = s.calls.length;
    expect(await s.views.input("v1", { kind: "drag", phase: "move", x: 30, y: 30, seen })).toBe(false);
    expect(s.calls.length).toBe(before);
  });

  it("a key whose page commits between its down and its up: the up is refused, and the phone is told to look again", async () => {
    const { s, seen } = await ready();
    s.state.holdInput = "keyUp";
    const pending = s.views.input("v1", { kind: "key", key: "Enter", seen });
    await vi.advanceTimersByTimeAsync(50);
    expect(gone(s, "keyDown")).toBe(1);
    s.navigate("L2");
    s.state.holdInput = undefined;
    wakeAll(s);
    expect(await pending.catch(() => undefined)).toBe(false);
    await s.views.input("v1", { kind: "end" });
    // (neither the key's own up nor the let-go behind it reaches the new page)
    expect(gone(s, "keyUp")).toBe(0);
    expect(s.stale()).toBe(1);
  });

  it("a key whose page commits the moment its down is answered: the up is made on the page the down went to, and refused", async () => {
    const { s, seen } = await ready();
    s.state.afterAnswer = { type: "rawKeyDown", run: () => s.navigate("L2") };
    const pending = s.views.input("v1", { kind: "key", key: "Tab", seen });
    await vi.advanceTimersByTimeAsync(50);
    expect(await pending.catch(() => undefined)).toBe(false);
    expect(gone(s, "keyUp")).toBe(0);
    expect(s.stale()).toBe(1);
  });

  it("a drag held across a commit is let up on the page it was on: a move named after the new picture does not reach the new page", async () => {
    const { s, seen } = await ready();
    expect(await s.views.input("v1", { kind: "drag", phase: "start", x: 10, y: 10, seen })).toBe(true);
    s.navigate("L2");
    await vi.advanceTimersByTimeAsync(150);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const after = s.frames().at(-1)?.seq ?? 0;
    const before = s.calls.length;
    expect(await s.views.input("v1", { kind: "drag", phase: "move", x: 30, y: 30, seen: after })).toBe(false);
    expect(s.calls.slice(before).filter((each) => each.params.type === "mouseMoved")).toEqual([]);
    expect(s.state.down).toBe(false);
    expect(s.stale()).toBeGreaterThan(0);
  });

  it("clears the drag when its start fails for any reason, and lets up a press that did go", async () => {
    const s = await opened();
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const seen = s.frames().at(-1)?.seq ?? 0;
    expect(await s.views.input("v1", { kind: "drag", phase: "start", x: 10, y: 10, seen })).toBe(true);
    expect(s.state.down).toBe(true);
    // the next start is refused for a reason of its own: the held button is let up, once, and nothing is left held
    s.state.failPress = "no answer";
    await s.views.input("v1", { kind: "drag", phase: "start", x: 20, y: 20, seen }).catch(() => undefined);
    expect(s.state.down).toBe(false);
    const releases = s.calls.filter((each) => each.params.type === "mouseReleased");
    expect(releases).toHaveLength(1);
    await s.views.input("v1", { kind: "end" });
    expect(s.calls.filter((each) => each.params.type === "mouseReleased")).toHaveLength(1);
  });

  it("lets go of a button a drag holds when the browser goes back to Sylo, or the view ends", async () => {
    const s = await opened();
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const seen = s.frames().at(-1)?.seq ?? 0;
    await s.views.input("v1", { kind: "drag", phase: "start", x: 10, y: 10, seen });
    await s.views.run(s.call("view_control", { view: "v1", control: "sylo" }), s.driver);
    const last = () => s.calls.filter((each) => each.method === "Input.dispatchMouseEvent").at(-1)?.params;
    expect(last()).toEqual({ type: "mouseReleased", x: 10, y: 10, button: "left", buttons: 0, clickCount: 1 });
    // And a view that ends with the button down lets it up too.
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const again = s.frames().at(-1)?.seq ?? 0;
    await s.views.input("v1", { kind: "drag", phase: "start", x: 11, y: 12, seen: again });
    await s.views.input("v1", { kind: "end" });
    expect(last()).toEqual({ type: "mouseReleased", x: 11, y: 12, button: "left", buttons: 0, clickCount: 1 });
  });

  it("sends Enter as a real key press: a keyDown that carries its character, then a keyUp, so a form submits, and Backspace without one", async () => {
    const s = await opened();
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const seen = s.frames().at(-1)?.seq ?? 0;
    expect(await s.views.input("v1", { kind: "key", key: "Enter", seen })).toBe(true);
    expect(await s.views.input("v1", { kind: "key", key: "Backspace", seen })).toBe(true);
    const keys = s.calls.filter((each) => each.method === "Input.dispatchKeyEvent").map((each) => each.params);
    expect(keys).toEqual([
      { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r", unmodifiedText: "\r" },
      { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 },
      { type: "rawKeyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
      { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
    ]);
  });

  it("drops an input that names an unknown picture or one older than a moment", async () => {
    const s = await opened();
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const seq = s.frames().at(-1)?.seq ?? 0;
    expect(await s.views.input("v1", tap(4_000_000_000))).toBe(false);
    expect(s.stale()).toBe(1);
    await vi.advanceTimersByTimeAsync(2500);
    // The page stood still, so newer pictures came; the old one is named all the same.
    expect(await s.views.input("v1", tap(seq))).toBe(false);
    expect(s.stale()).toBe(2);
    expect(await s.views.input("v1", tap(s.frames().at(-1)?.seq ?? 0))).toBe(true);
    expect(s.dispatched()).toBe(3);
  });

  it("drops an input made on a picture a newer one has stood in front of for more than a moment, and takes it inside that moment", async () => {
    const s = await opened();
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const older = s.frames().at(-1)?.seq ?? 0;
    await vi.advanceTimersByTimeAsync(150);
    s.frame(tag("changed"));
    await vi.advanceTimersByTimeAsync(10);
    const newer = s.frames().at(-1)?.seq ?? 0;
    expect(newer).toBeGreaterThan(older);
    // The device may not have drawn the newer picture yet: the older one is taken.
    await vi.advanceTimersByTimeAsync(300);
    expect(await s.views.input("v1", tap(older))).toBe(true);
    expect(s.stale()).toBe(0);
    // A moment later the person was looking at the newer picture, and a tap named after the older one would land on a page that has changed.
    await vi.advanceTimersByTimeAsync(500);
    expect(await s.views.input("v1", tap(older))).toBe(false);
    expect(s.stale()).toBe(1);
    // Named after the newer picture it is taken, and so is the newest the page has been drawn as since.
    expect(await s.views.input("v1", tap(newer))).toBe(true);
  });

  it("keeps no take of a device the account no longer lists, so its view is never given the browser", async () => {
    const s = await opened();
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    s.state.listed = false;
    await s.views.input("v1", { kind: "take", seen: s.frames().at(-1)?.seq ?? 0 });
    const asked = s.views.run(s.call("view_control", { view: "v1", control: "person" }), s.driver);
    const outcome = expect(asked).rejects.toMatchObject({ code: "not_found" });
    await vi.advanceTimersByTimeAsync(3500);
    await outcome;
    expect(s.views.control).toBe("sylo");
  });

  it("does not give the browser to a device the account removed after its take, and reads the list afresh to know", async () => {
    const s = await opened();
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    await s.views.input("v1", { kind: "take", seen: s.frames().at(-1)?.seq ?? 0 });
    // The take was kept while the device was listed (read from a head of the last minute); the account removes it before the edge hands over.
    expect(s.state.asked).toEqual([undefined]);
    s.state.listed = false;
    const given = s.views.run(s.call("view_control", { view: "v1", control: "person" }), s.driver);
    const outcome = expect(given).rejects.toMatchObject({ code: "not_found" });
    await vi.advanceTimersByTimeAsync(100);
    await outcome;
    expect(s.state.asked).toEqual([undefined, true]);
    expect(s.views.control).toBe("sylo");
    // Nothing the device sends lands: it never held the browser.
    s.frame();
    await vi.advanceTimersByTimeAsync(150);
    expect(await s.views.input("v1", tap(s.frames().at(-1)?.seq ?? 0))).toBe(false);
    expect(s.dispatched()).toBe(0);
  });

  it("says who holds control after each control call, so a take-back for another view leaves the holder named (rule 50)", async () => {
    const s = await opened();
    await s.views.run(s.call("view_open", { view: "v2", run: "r" }), s.driver);
    await s.views.opened("v2");
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    // v1's picture is the first one sent (the mock keeps both views' pictures in one list)
    await s.views.input("v1", { kind: "take", seen: s.frames()[0]?.seq ?? 0 });
    expect(JSON.parse(await s.views.run(s.call("view_control", { view: "v1", control: "person" }), s.driver))).toEqual({
      view: "v1",
      control: "person",
      holder: "v1",
      holders: {},
    });
    // v2 never held it: its take-back changes nothing of v1's
    expect(JSON.parse(await s.views.run(s.call("view_control", { view: "v2", control: "sylo" }), s.driver))).toEqual({
      view: "v2",
      control: "sylo",
      holder: "v1",
      holders: {},
    });
    expect(s.views.control).toBe("person");
    expect(JSON.parse(await s.views.run(s.call("view_close", { view: "v2" }), s.driver))).toMatchObject({ view: "v2", closed: true, holder: "v1" });
    expect(JSON.parse(await s.views.run(s.call("view_control", { view: "v1", control: "sylo" }), s.driver))).toEqual({
      view: "v1",
      control: "sylo",
      holder: null,
      holders: {},
    });
  });

  describe("each window is held on its own", () => {
    /** Two windows' views, each of the tab its own DevTools session shows; the first picture of each is made. */
    async function twoWindows() {
      const s = setup();
      s.state.tabs = { s1: 7, s2: 8, s3: 9 };
      const shoot = (session: string): void =>
        s.listener({
          method: "Page.screencastFrame",
          params: { data: JPEG_BASE64, sessionId: 1, metadata: { deviceWidth: 100, deviceHeight: 80 } },
          sessionId: session,
        });
      const open = async (view: string, window: string, session: string): Promise<void> => {
        s.state.fronts[window] = session;
        await s.views.run(s.call("view_open", { view, run: `r-${window}`, window }), s.driver);
        await s.views.opened(view);
        shoot(session);
        await vi.advanceTimersByTimeAsync(10);
      };
      await open("v1", "w1", "s1");
      await open("v2", "w2", "s2");
      await open("v3", "w1", "s1");
      const seen = (view: string): number => {
        const last = s.byView.filter((each) => each.view === view && each.down.kind === "frame").at(-1)?.down;
        return last?.kind === "frame" ? last.seq : 0;
      };
      const take = async (view: string): Promise<{ holder: string | null; holders: Record<string, string> }> => {
        await s.views.input(view, { kind: "take", seen: seen(view) });
        return JSON.parse(await s.views.run(s.call("view_control", { view, control: "person" }), s.driver));
      };
      const notes = (view: string) => s.byView.filter((each) => each.view === view && each.down.kind === "control").map((each) => each.down);
      return { s, seen, take, notes, shoot };
    }

    it("holds a second window while the first is held: both are held, and each one's input reaches its own tab alone", async () => {
      const { s, seen, take } = await twoWindows();
      expect(await take("v1")).toEqual({ view: "v1", control: "person", holder: "v1", holders: { w1: "v1" } });
      expect(await take("v2")).toEqual({ view: "v2", control: "person", holder: "v2", holders: { w1: "v1", w2: "v2" } });
      expect(s.views.holds("v1")).toBe(true);
      expect(s.views.holds("v2")).toBe(true);
      expect(s.state.holding).toEqual(new Set([7, 8]));
      expect(await s.views.input("v1", tap(seen("v1")))).toBe(true);
      expect(await s.views.input("v2", tap(seen("v2")))).toBe(true);
      const inputs = s.calls.filter((each) => each.method.startsWith("Input.")).map((each) => each.options?.sessionId);
      expect(new Set(inputs)).toEqual(new Set(["s1", "s2"]));
      expect(inputs.filter((each) => each === "s1").length).toBe(inputs.filter((each) => each === "s2").length);
      // a view that does not hold its window sends nothing, whoever holds another one
      const before = s.dispatched();
      expect(await s.views.input("v3", tap(seen("v3")))).toBe(false);
      expect(s.dispatched()).toBe(before);
      // handing one window back leaves the other held
      expect(JSON.parse(await s.views.run(s.call("view_control", { view: "v1", control: "sylo" }), s.driver))).toEqual({
        view: "v1",
        control: "sylo",
        holder: null,
        holders: { w2: "v2" },
      });
      expect(s.views.control).toBe("person");
      expect(await s.views.input("v1", tap(seen("v1")))).toBe(false);
      expect(await s.views.input("v2", tap(seen("v2")))).toBe(true);
      expect(JSON.parse(await s.views.run(s.call("view_close", { view: "v2" }), s.driver))).toMatchObject({ closed: true, holder: null, holders: {} });
      expect(s.views.control).toBe("sylo");
    });

    it("a take of a window another view holds takes it from that view first, and tells it control moved", async () => {
      const { s, seen, take, notes, shoot } = await twoWindows();
      await take("v1");
      await take("v2");
      s.sent.length = 0;
      expect(await take("v3")).toEqual({ view: "v3", control: "person", holder: "v3", holders: { w1: "v3", w2: "v2" } });
      expect(notes("v1").at(-1)).toMatchObject({ kind: "control", control: "sylo", moved: true });
      // (the note comes before the answer, and is the only one v1 got for the move)
      expect(s.views.holds("v1")).toBe(false);
      expect(s.views.holds("v3")).toBe(true);
      expect(s.views.holds("v2")).toBe(true);
      expect(await s.views.input("v1", tap(seen("v1")))).toBe(false);
      // (the page is shown afresh to the view that gained the window, and its tap is made on that picture)
      shoot("s1");
      await vi.advanceTimersByTimeAsync(10);
      expect(await s.views.input("v3", tap(seen("v3")))).toBe(true);
      // a plain hand-back is not a move
      await s.views.run(s.call("view_control", { view: "v3", control: "sylo" }), s.driver);
      expect(notes("v3").at(-1)).toEqual(expect.not.objectContaining({ moved: true }));
    });

    it("opens a view of a held window refused, and one of any other window not", async () => {
      const { s, take } = await twoWindows();
      await take("v1");
      await expect(s.views.run(s.call("view_open", { view: "v4", run: "r-w1", window: "w1" }), s.driver)).rejects.toMatchObject({ code: "person_active" });
      s.state.front = "s3";
      await expect(s.views.run(s.call("view_open", { view: "v5", run: "r-w3", window: "w3" }), s.driver)).resolves.toContain("v5");
    });

    it("lets the edge's state take a hold away one window at a time", async () => {
      const { s, take } = await twoWindows();
      await take("v1");
      await take("v2");
      const arrived = s.views.holding() ?? null;
      await s.views.apply(
        [
          { id: "v1", holder: "person" },
          { id: "v2", holder: "sylo" },
          { id: "v3", holder: "sylo" },
        ],
        ["v1", "v2", "v3"],
        arrived,
      );
      expect(s.views.holds("v1")).toBe(true);
      expect(s.views.holds("v2")).toBe(false);
      // a state older than a take since is not applied
      const older = s.views.holding() ?? null;
      await take("v2");
      await s.views.apply(
        [
          { id: "v1", holder: "sylo" },
          { id: "v2", holder: "sylo" },
          { id: "v3", holder: "sylo" },
        ],
        ["v1", "v2", "v3"],
        older,
      );
      expect(s.views.holds("v1")).toBe(true);
      expect(s.views.holds("v2")).toBe(true);
    });
  });

  it("takes the person's hands back when the view ends on its own, such as a device removed while it held them", async () => {
    const s = await opened();
    await give(s);
    expect(s.views.control).toBe("person");
    await s.views.failed("v1");
    expect(s.views.control).toBe("sylo");
    expect(s.views.count).toBe(0);
    expect(await s.views.input("v1", tap(s.frames().at(-1)?.seq ?? 0))).toBe(false);
    expect(s.dispatched()).toBe(0);
  });

  it("holds the view's tab for the person while they have the browser through it, and hands it back when Sylo has it again", async () => {
    const s = await opened();
    expect(s.state.holding.size).toBe(0);
    await give(s);
    expect(s.state.holding.size).toBe(1);
    await s.views.run(s.call("view_control", { view: "v1", control: "sylo" }), s.driver);
    expect(s.state.holding.size).toBe(0);
  });

  it("tells the debugger about the activation before it brings the view's tab to the front itself, so Sylo's own focus is not a take", async () => {
    const s = await opened();
    await give(s);
    expect(s.state.fronted.length).toBeGreaterThan(0);
    expect(s.state.fronted.every((each) => each.tab > 0 && each.window > 0)).toBe(true);
  });

  it("answers a hand-over for a view the person already holds with done, and brings the window forward no more with it", async () => {
    const s = await opened();
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    await s.views.input("v1", { kind: "take", seen: s.frames().at(-1)?.seq ?? 0 });
    const fronted = vi.spyOn((globalThis as unknown as { chrome: { windows: { update: () => Promise<void> } } }).chrome.windows, "update");
    const sent = s.sent.length;
    await expect(s.views.run(s.call("view_control", { view: "v1", control: "person" }), s.driver)).resolves.toContain('"holder":"v1"');
    expect(fronted).not.toHaveBeenCalled();
    expect(s.sent).toHaveLength(sent);
    expect(s.views.holds("v1")).toBe(true);
  });

  it("keeps no take over a hand back to Sylo: one that came and was not spent is gone", async () => {
    const s = await opened();
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    await s.views.input("v1", { kind: "take", seen: s.frames().at(-1)?.seq ?? 0 });
    await s.views.run(s.call("view_control", { view: "v1", control: "sylo" }), s.driver);
    const later = s.views.run(s.call("view_control", { view: "v1", control: "person" }), s.driver);
    const outcome = expect(later).rejects.toMatchObject({ code: "not_found" });
    await vi.advanceTimersByTimeAsync(3500);
    await outcome;
    expect(s.views.control).toBe("sylo");
  });

  it("drops an input made on a page the tab has since left, and draws the next page as a new document", async () => {
    const s = await opened();
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const before = s.frames().at(-1);
    // The tab's document changed and the event has not come yet: the extension asks the page itself which document it holds.
    s.silently("L2");
    expect(await s.views.input("v1", tap(before?.seq ?? 0))).toBe(false);
    expect(s.stale()).toBe(1);
    s.navigate("L2");
    expect(await s.views.input("v1", tap(before?.seq ?? 0))).toBe(false);
    expect(s.stale()).toBe(2);
    await vi.advanceTimersByTimeAsync(150);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const after = s.frames().at(-1);
    expect(after?.doc).toBe("L2");
    expect(await s.views.input("v1", tap(after?.seq ?? 0))).toBe(true);
  });

  it("sends nothing of a tap whose check passed when the page commits a new document while it waits, and tells the phone to look again", async () => {
    const s = await opened();
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const seen = s.frames().at(-1)?.seq ?? 0;
    // the tap passes its check on the picture of the page it sees, then waits where the debugger holds a press (a picture being taken, the guard's look)
    s.state.holdInput = "all";
    let answer: boolean | undefined;
    const pending = s.views.input("v1", tap(seen)).then((landed) => {
      answer = landed;
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(answer).toBeUndefined();
    expect(s.state.released).toHaveLength(1);
    // the page commits, and the wait is over
    s.navigate("L2");
    s.state.holdInput = undefined;
    for (const wake of s.state.released.splice(0)) {
      wake();
    }
    await pending;
    expect(answer).toBe(false);
    expect(s.dispatched()).toBe(0);
    expect(s.state.refused).toEqual(["Input.dispatchMouseEvent"]);
    expect(s.stale()).toBe(1);
    // a tap on the picture of the page that is there now goes, and names that page
    await vi.advanceTimersByTimeAsync(150);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    expect(await s.views.input("v1", tap(s.frames().at(-1)?.seq ?? 0))).toBe(true);
    expect(s.dispatched()).toBe(3);
    expect(s.state.refused).toHaveLength(1);
    for (const each of s.calls.filter((call) => call.method.startsWith("Input."))) {
      expect(each.options).toMatchObject({ person: true, commit: s.state.commits });
    }
  });

  it("lets the release of a press that went reach the page whatever it committed meanwhile, so the button is never left down", async () => {
    const s = await opened();
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const seen = s.frames().at(-1)?.seq ?? 0;
    s.state.holdInput = "mouseReleased";
    const pending = s.views.input("v1", tap(seen));
    await vi.advanceTimersByTimeAsync(50);
    expect(s.dispatched()).toBe(2);
    expect(s.state.down).toBe(true);
    s.navigate("L2");
    s.state.holdInput = undefined;
    for (const wake of s.state.released.splice(0)) {
      wake();
    }
    expect(await pending).toBe(true);
    expect(s.dispatched()).toBe(3);
    expect(s.state.down).toBe(false);
    expect(s.state.refused).toEqual([]);
    expect(s.stale()).toBe(0);
  });

  it("lets a drag that the page's commit cut off up where it stands, and presses nothing on the new page", async () => {
    const s = await opened();
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const seen = s.frames().at(-1)?.seq ?? 0;
    expect(await s.views.input("v1", { kind: "drag", phase: "start", x: 10, y: 10, seen })).toBe(true);
    expect(s.state.down).toBe(true);
    // the next move passes its check, then waits where the debugger holds it, and the page commits meanwhile
    s.state.holdInput = "all";
    const moved = s.views.input("v1", { kind: "drag", phase: "move", x: 20, y: 20, seen });
    await vi.advanceTimersByTimeAsync(50);
    s.navigate("L2");
    s.state.holdInput = undefined;
    for (const wake of s.state.released.splice(0)) {
      wake();
    }
    expect(await moved).toBe(false);
    expect(s.state.refused).toEqual(["Input.dispatchMouseEvent"]);
    expect(s.state.down).toBe(false);
    expect(s.stale()).toBe(1);
  });

  it("stops the screencast and the file chooser interception when a view ends, and takes the hands back", async () => {
    const s = await opened();
    expect(s.calls.some((c) => c.method === "Page.setInterceptFileChooserDialog" && c.params.enabled === true)).toBe(true);
    await give(s);
    expect(await s.views.input("v1", { kind: "end" })).toBe(false);
    expect(s.views.control).toBe("sylo");
    expect(s.views.count).toBe(0);
    expect(s.calls.some((c) => c.method === "Page.setInterceptFileChooserDialog" && c.params.enabled === false)).toBe(true);
    expect(s.calls.some((c) => c.method === "Page.stopScreencast")).toBe(true);
  });
});

/** The bytes of a JPEG's start, enough for its size to be read: what a screencast frame of a given pixel size looks like to the extension. */
function jpegOf(width: number, height: number): string {
  const bytes = [0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  return btoa(String.fromCharCode(...bytes));
}

describe("a view and its link, and the pictures of its window", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(1_790_000_000_000);
    (globalThis as { chrome?: unknown }).chrome = {
      tabs: { get: async () => ({ windowId: 1 }), update: async () => undefined, onActivated: { addListener: () => undefined } },
      windows: { update: async () => undefined },
    };
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the tab and who holds the browser through a pause of the link, and ends the view after the session's ten minutes", async () => {
    const s = await opened();
    await give(s);
    s.views.suspend();
    await vi.advanceTimersByTimeAsync(RESULT_KEPT_MS - 1000);
    expect(s.views.holds("v1")).toBe(true);
    expect(s.views.count).toBe(1);
    // the channel is made again for the same view: the device is told who holds the browser, and a fresh picture goes
    s.sent.length = 0;
    await s.views.opened("v1");
    await vi.advanceTimersByTimeAsync(1500);
    expect(s.sent.filter((down) => down.kind === "control")).toEqual([
      { kind: "control", control: "person", gestures: true, shape: true, tabs: true, copy: true, acks: true },
    ]);
    expect(s.frames().length).toBeGreaterThan(0);
    // its re-key was its end of the pause: nothing of the fallback is left
    await vi.advanceTimersByTimeAsync(RESULT_KEPT_MS * 2);
    expect(s.views.count).toBe(1);
    // a link that never comes back and no word of the edge: the view ends after the ten minutes, the person's hands with it
    s.views.suspend();
    await vi.advanceTimersByTimeAsync(RESULT_KEPT_MS + 1000);
    expect(s.views.count).toBe(0);
    expect(s.views.holds("v1")).toBe(false);
  });

  // Silence ends no view here; the views wait for the session's ten minutes, and the edge's desired state, said when the link is admitted,
  // ends the rest. There is one fallback and it is that.
  it("keeps a view past a minute of silence, and ends it with the session's ten minutes", async () => {
    const s = await opened();
    await give(s);
    s.views.suspend();
    await vi.advanceTimersByTimeAsync(75_000);
    expect(s.views.count).toBe(1);
    expect(s.views.holds("v1")).toBe(true);
    // the same worker is admitted at 75 s and the device makes its channel again: the same view, the same hold
    s.sent.length = 0;
    await s.views.opened("v1");
    await vi.advanceTimersByTimeAsync(10);
    expect(s.frames().length).toBeGreaterThan(0);
    expect(s.views.holds("v1")).toBe(true);
    // a link that never comes back: the session's ten minutes end it
    s.views.suspend();
    await vi.advanceTimersByTimeAsync(10 * 60_000 - 1000);
    expect(s.views.count).toBe(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(s.views.count).toBe(0);
    expect(s.views.holds("v1")).toBe(false);
  });

  // A view waiting for its link has nobody to show a picture to: the page was photographed every 250 ms for the whole minute, and all of it thrown away.
  it("takes no picture of the page while its link is away, and one at once when the device has made its channel again, on a page that never changes", async () => {
    const s = await opened();
    s.frame();
    await vi.advanceTimersByTimeAsync(1200);
    const shots = (): number => s.calls.filter((each) => each.method === "Page.captureScreenshot").length;
    s.views.suspend();
    await vi.advanceTimersByTimeAsync(10);
    const before = shots();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(shots()).toBe(before);
    // the page stands still (no screencast frame comes): the first picture after the channel is made again is taken by the re-key itself, inside a second and a half
    s.sent.length = 0;
    await s.views.opened("v1");
    await vi.advanceTimersByTimeAsync(1500);
    expect(s.frames().length).toBeGreaterThan(0);
    expect(shots()).toBeGreaterThan(before);
  });

  it("tells the edge when it ends a view itself (the tab closed, a message that would not open), and not for a view the device closed", async () => {
    const s = await opened();
    await s.views.failed("v1");
    expect(s.ended).toEqual(["v1"]);
    const t = await opened();
    await t.views.run(t.call("view_close", { view: "v1" }), t.driver);
    expect(t.ended).toEqual([]);
  });

  it("ends every view with the edge's word when the work is over, so a view of a run that goes on is asked for again", async () => {
    const s = await opened();
    await s.views.forgetWindows();
    expect(s.ended).toEqual(["v1"]);
    expect(s.sent.some((down) => down.kind === "closed")).toBe(true);
    expect(s.views.count).toBe(0);
  });

  it("shows no picture taken at a size other than the page's, and has the tab looked at (the debugger put back), never its size written", async () => {
    const s = await opened();
    await firstPicture(s);
    const before = s.frames().length;
    s.state.reasserted.length = 0;
    s.listener({
      method: "Page.screencastFrame",
      params: { data: JPEG_BASE64, sessionId: 2, metadata: { deviceWidth: 90, deviceHeight: 50 } },
      sessionId: SESSION,
    });
    await vi.advanceTimersByTimeAsync(50);
    // (the picture sent is the fresh capture the drop asked for, never the mislabelled one)
    expect(
      s
        .frames()
        .slice(before)
        .every((sent) => tagOf(sent.jpeg) === "shot"),
    ).toBe(true);
    expect(s.state.reasserted.length).toBeGreaterThan(0);
    s.frame();
    await vi.advanceTimersByTimeAsync(50);
    expect(s.frames().length).toBeGreaterThan(before);
  });

  it("has a fresh capture of the page taken when it drops a picture for its size", async () => {
    const s = await opened();
    await firstPicture(s);
    await vi.advanceTimersByTimeAsync(1500);
    const shots = (): number => s.calls.filter((each) => each.method === "Page.captureScreenshot").length;
    s.frame();
    await vi.advanceTimersByTimeAsync(50);
    const before = shots();
    s.listener({
      method: "Page.screencastFrame",
      params: { data: JPEG_BASE64, sessionId: 2, metadata: { deviceWidth: 90, deviceHeight: 50 } },
      sessionId: SESSION,
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(shots()).toBeGreaterThan(before);
  });

  it("shows a picture Chrome labelled with the size it scaled the page to, as the page's whole", async () => {
    const s = await opened();
    await firstPicture(s);
    const before = s.frames().length;
    const scaled = pictureBytes();
    // the picture's own pixels are 50 by 40: half the page's 100 by 80, in the same shape
    const at = scaled.findIndex((byte, n) => byte === 0xff && scaled[n + 1] === 0xc0);
    scaled.set([0x00, 0x28, 0x00, 0x32], at + 5);
    s.listener({
      method: "Page.screencastFrame",
      params: { data: btoa(String.fromCharCode(...scaled)), sessionId: 2, metadata: { deviceWidth: 50, deviceHeight: 40 } },
      sessionId: SESSION,
    });
    await vi.advanceTimersByTimeAsync(300);
    expect(s.frames().length).toBeGreaterThan(before);
    expect(s.frames().at(-1)).toMatchObject({ width: 100, height: 80 });
  });

  it("brings a minimised window back, without focusing it, when no picture was shown in time", async () => {
    const s = await opened();
    const chromeStub = (globalThis as unknown as { chrome: { tabs: Record<string, unknown>; windows: Record<string, unknown> } }).chrome;
    const update = vi.fn(async () => undefined);
    chromeStub.windows.get = async () => ({ state: "minimized" });
    chromeStub.windows.update = update;
    // the page's renderer never answers a capture, as a hidden window's does not
    s.state.slow = 120_000;
    await vi.advanceTimersByTimeAsync(NO_PICTURE_MS + 100);
    expect(s.frames()).toHaveLength(0);
    expect(update).toHaveBeenCalledWith(1, { state: "normal", focused: false });
  });

  it("does not take a picture a scrollbar made a few pixels narrower for one taken without the page's size", async () => {
    const s = await opened();
    await firstPicture(s);
    s.state.reasserted.length = 0;
    s.listener({
      method: "Page.screencastFrame",
      params: { data: JPEG_BASE64, sessionId: 2, metadata: { deviceWidth: 85, deviceHeight: 80 } },
      sessionId: SESSION,
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(s.state.reasserted).toEqual([]);
  });

  it("labels every picture it sends with the page's own size, so a tap is mapped through one size only", async () => {
    const s = await opened();
    await firstPicture(s);
    s.listener({
      method: "Page.screencastFrame",
      params: { data: JPEG_BASE64, sessionId: 2, metadata: { deviceWidth: 85, deviceHeight: 80 } },
      sessionId: SESSION,
    });
    await vi.advanceTimersByTimeAsync(300);
    expect(s.frames().length).toBeGreaterThan(0);
    for (const frame of s.frames()) {
      expect([frame.width, frame.height]).toEqual([100, 80]);
    }
  });

  // The orphan the review measured: shape, give control, drop, the link back with no re-key and no close, and ten minutes later the view was still open, holding
  // the person's hands and the phone's size. A link that is back says nothing of a view: only its own re-key or its own grace ends its pause.
  it("ends a view that is not re-keyed at its own grace, the link back or not, and hands the browser back", async () => {
    const s = await opened();
    await give(s);
    s.views.suspend();
    // (the link comes back: nothing about it touches the view)
    await vi.advanceTimersByTimeAsync(RESULT_KEPT_MS + 1000);
    expect(s.views.count).toBe(0);
    expect(s.views.holds("v1")).toBe(false);
    expect(s.views.control).toBe("sylo");
  });

  it("ends each paused view by its own re-key or its own grace: a second drop does not give the first more time, and one view's re-key spares only itself", async () => {
    const s = await opened();
    await s.views.run(s.call("view_open", { view: "v2", run: "r" }), s.driver);
    await s.views.opened("v2");
    s.views.suspend();
    await vi.advanceTimersByTimeAsync(RESULT_KEPT_MS / 2);
    // the link is back for a moment, v1 makes its channel again, and the link drops once more
    await s.views.opened("v1");
    s.views.suspend();
    await vi.advanceTimersByTimeAsync(RESULT_KEPT_MS / 2 + 1000);
    // v2 has been away since the first drop: its ten minutes are over; v1 was re-keyed and its pause began again with the second drop
    expect(s.views.kept()).toEqual(["v1"]);
    await vi.advanceTimersByTimeAsync(RESULT_KEPT_MS);
    expect(s.views.kept()).toEqual([]);
  });

  it("lists the views it holds, for the edge to end the ones it has forgotten", async () => {
    const s = await opened();
    expect(s.views.kept()).toEqual(["v1"]);
    await s.views.run(s.call("view_close", { view: "v1" }), s.driver);
    expect(s.views.kept()).toEqual([]);
  });

  it("tells the device it takes a shape, so an older extension never meets one", async () => {
    const s = await opened();
    expect(s.sent.find((down) => down.kind === "control")).toMatchObject({ gestures: true, shape: true, tabs: true, acks: true });
  });

  it("takes the pictures of the page itself when the screencast shows only a corner of it", async () => {
    const s = await opened();
    // a frame of 450 by 350 pixels for a page of 1000 by 800: not the page's shape, so a crop of it
    s.state.pageSize.width = 1000;
    s.state.pageSize.height = 800;
    s.state.metrics = { cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 1000, clientHeight: 800 } };
    s.listener({
      method: "Page.screencastFrame",
      params: { data: jpegOf(450, 700), sessionId: 1, metadata: { deviceWidth: 1000, deviceHeight: 800 } },
      sessionId: SESSION,
    });
    await vi.advanceTimersByTimeAsync(300);
    const sentFrames = s.frames();
    expect(sentFrames.length).toBeGreaterThan(0);
    // every picture sent is a capture ("shot"), none is the screencast's own
    for (const picture of sentFrames) {
      expect(tagOf(picture.jpeg)).toBe("shot");
      expect(picture).toMatchObject({ width: 1000, height: 800 });
    }
  });

  it("keeps a screencast whose pictures show the whole page, small or not", async () => {
    const s = await opened();
    s.frame(jpegOf(100, 80));
    await vi.advanceTimersByTimeAsync(10);
    expect(new TextDecoder().decode(s.frames()[0]?.jpeg).length).toBeGreaterThan(0);
    expect(s.frames()[0]).toMatchObject({ width: 100, height: 80 });
    expect(s.frames()[0]?.jpeg[1]).toBe(0xd8);
  });
});

describe("a view stays bound to the task's own tab", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    (globalThis as { chrome?: unknown }).chrome = {
      tabs: {
        get: async () => ({ windowId: 1 }),
        update: async () => undefined,
      },
      windows: { update: async () => undefined },
    };
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits with the view open when the window has no Sylo tab, shows nothing of any other tab, and goes on when the window has one again", async () => {
    const s = await opened();
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    expect(s.frames().length).toBeGreaterThan(0);
    const pictures = s.frames().length;
    // the task's tab closed: the window has no tab that is Sylo's
    s.state.front = "";
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.sent.some((down) => down.kind === "closed")).toBe(false);
    expect(s.ended).toEqual([]);
    expect(s.views.count).toBe(1);
    expect(s.frames()).toHaveLength(pictures);
    // a blank tab the box makes for the window's next call is in front: the view picks it up and goes on, on the same view
    s.state.tabs.blank = 9;
    s.state.front = "blank";
    await vi.advanceTimersByTimeAsync(1500);
    expect(s.calls.some((each) => each.method === "Page.startScreencast" && each.options?.sessionId === "blank")).toBe(true);
    expect(s.views.count).toBe(1);
    expect(s.ended).toEqual([]);
  });

  /** The view is on its first tab with the person holding the browser and the device taking copies; a second tab is in front of the window's calls when `moveToSecond` runs. */
  const holdingTwoTabs = async () => {
    const s = await opened();
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    await s.views.input("v1", { kind: "copies" });
    const moveToSecond = async (): Promise<void> => {
      s.state.tabs.second = 8;
      s.state.front = "second";
      await vi.advanceTimersByTimeAsync(1000);
    };
    return { s, seen: s.frames().at(-1)?.seq ?? 0, moveToSecond };
  };
  const reachedSecond = (s: Awaited<ReturnType<typeof opened>>): boolean =>
    s.calls.some((each) => each.options?.sessionId === "second" && each.method.startsWith("Input."));

  it("sends the input of a tap to no tab but the one its picture was of: a view that moves while the tap waits for the copy hook is answered stale", async () => {
    const { s, seen, moveToSecond } = await holdingTwoTabs();
    s.state.holdHook = true;
    const tapped = s.views.input("v1", tap(seen));
    await vi.advanceTimersByTimeAsync(10);
    expect(s.dispatched()).toBe(0);
    await moveToSecond();
    expect(s.calls.some((each) => each.method === "Page.startScreencast" && each.options?.sessionId === "second")).toBe(true);
    for (const wake of s.state.hooked.splice(0)) {
      wake();
    }
    expect(await tapped).toBe(false);
    expect(s.dispatched()).toBe(0);
    expect(reachedSecond(s)).toBe(false);
    expect(s.stale()).toBe(1);
  });

  it("sends the keys of a person to no tab but the one their picture was of, and a tap made on the new tab's picture goes to that tab", async () => {
    const { s, seen, moveToSecond } = await holdingTwoTabs();
    s.state.holdHook = true;
    const typed = s.views.input("v1", { kind: "key", key: "Enter", seen });
    await vi.advanceTimersByTimeAsync(10);
    await moveToSecond();
    for (const wake of s.state.hooked.splice(0)) {
      wake();
    }
    expect(await typed).toBe(false);
    expect(s.dispatched()).toBe(0);
    // (the new tab's picture, and a tap on it)
    s.listener({
      method: "Page.screencastFrame",
      params: { data: JPEG_BASE64, sessionId: 1, metadata: { deviceWidth: 100, deviceHeight: 80 } },
      sessionId: "second",
    });
    await vi.advanceTimersByTimeAsync(100);
    const now = s.frames().at(-1)?.seq ?? 0;
    expect(now).toBeGreaterThan(seen);
    expect(await s.views.input("v1", tap(now))).toBe(true);
    const sent = s.calls.filter((each) => each.method.startsWith("Input."));
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((each) => each.options?.sessionId === "second")).toBe(true);
  });

  it("answers an input made on a picture of the tab the view has left stale, even when the new tab has the same count of commits", async () => {
    const { s, seen, moveToSecond } = await holdingTwoTabs();
    await moveToSecond();
    expect(s.state.commits).toBe(0);
    expect(await s.views.input("v1", tap(seen))).toBe(false);
    expect(s.dispatched()).toBe(0);
    expect(s.stale()).toBe(1);
  });

  it("lets a button the person has down up on the tab it was pressed on when the view moves to another", async () => {
    const { s, seen, moveToSecond } = await holdingTwoTabs();
    expect(await s.views.input("v1", { kind: "drag", phase: "start", x: 10, y: 10, seen })).toBe(true);
    expect(s.state.down).toBe(true);
    await moveToSecond();
    const releases = s.calls.filter((each) => each.params.type === "mouseReleased");
    expect(releases).toHaveLength(1);
    expect(releases[0]?.options?.sessionId).toBe(SESSION);
    expect(s.state.down).toBe(false);
  });

  it("drops the later moves and end of a drag whose view moved to another tab: nothing reaches the new tab", async () => {
    const { s, seen, moveToSecond } = await holdingTwoTabs();
    expect(await s.views.input("v1", { kind: "drag", phase: "start", x: 10, y: 10, seen })).toBe(true);
    await moveToSecond();
    expect(await s.views.input("v1", { kind: "drag", phase: "move", x: 12, y: 10, seen })).toBe(false);
    expect(await s.views.input("v1", { kind: "drag", phase: "end", x: 12, y: 10, seen })).toBe(false);
    expect(reachedSecond(s)).toBe(false);
    expect(s.state.down).toBe(false);
  });

  /** Per tab's session: the left button pressed minus let up, and the keys down minus up. */
  const balance = (s: Awaited<ReturnType<typeof opened>>) => {
    const change: Record<string, { button: number; key: number }> = {
      mousePressed: { button: 1, key: 0 },
      mouseReleased: { button: -1, key: 0 },
      rawKeyDown: { button: 0, key: 1 },
      keyDown: { button: 0, key: 1 },
      keyUp: { button: 0, key: -1 },
    };
    const out: Record<string, { button: number; key: number }> = {};
    for (const each of s.calls) {
      const mine = out[String(each.options?.sessionId)] ?? { button: 0, key: 0 };
      const by = change[String(each.params.type)] ?? { button: 0, key: 0 };
      out[String(each.options?.sessionId)] = { button: mine.button + by.button, key: mine.key + by.key };
    }
    return out;
  };

  it("leaves no button down on the tab it left when a drag starts on the old picture while the view is moving: the cut is made before the move waits for anything", async () => {
    const { s, seen } = await holdingTwoTabs();
    s.state.holdStop = true;
    // (the move releases the tab it leaves: Chrome is slow to stop its screencast, and the move waits there)
    s.state.tabs.second = 8;
    s.state.front = "second";
    await vi.advanceTimersByTimeAsync(400);
    expect(s.state.stops.length).toBeGreaterThan(0);
    await s.views.input("v1", { kind: "drag", phase: "start", x: 5, y: 5, seen }).catch(() => undefined);
    s.state.holdStop = false;
    for (const wake of s.state.stops.splice(0)) {
      wake();
    }
    await vi.advanceTimersByTimeAsync(1500);
    expect(reachedSecond(s)).toBe(false);
    expect(Object.values(balance(s)).every((each) => each.button <= 0)).toBe(true);
    expect(s.state.down).toBe(false);
  });

  it("lets up a key held across a move on the tab it went down on, and sends nothing of it to the tab the view moved to", async () => {
    const { s, seen, moveToSecond } = await holdingTwoTabs();
    // (the key's down is sent and Chrome has not answered it when the view moves)
    s.state.holdDown = true;
    const typed = s.views.input("v1", { kind: "key", key: "Enter", seen }).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(10);
    expect(s.state.downs).toHaveLength(1);
    await moveToSecond();
    s.state.holdDown = false;
    for (const wake of s.state.downs.splice(0)) {
      wake();
    }
    await typed;
    await vi.advanceTimersByTimeAsync(1500);
    const keys = s.calls.filter((each) => each.method === "Input.dispatchKeyEvent");
    expect(keys.some((each) => each.params.type === "keyUp" && each.options?.sessionId === SESSION)).toBe(true);
    expect(keys.some((each) => each.options?.sessionId === "second")).toBe(false);
    expect(balance(s)[SESSION]?.key ?? 0).toBeLessThanOrEqual(0);
    expect(reachedSecond(s)).toBe(false);
  });

  it("does nothing for a tab the person chose if control was handed back while the driver was choosing it", async () => {
    const s = await opened();
    let finish: (chosen: boolean) => void = () => undefined;
    Object.assign(s.driver, { tabList: async () => [], chooseTab: () => new Promise<boolean>((done) => (finish = done)) });
    await give(s);
    const choosing = s.views.input("v1", { kind: "tab", id: "t2" });
    await vi.advanceTimersByTimeAsync(10);
    await s.views.run(s.call("view_control", { view: "v1", control: "sylo" }), s.driver);
    // the tab came to the front while Sylo had the browser back
    s.state.tabs.second = 8;
    s.state.front = "second";
    finish(true);
    await choosing;
    await vi.advanceTimersByTimeAsync(1000);
    // the view follows the window to it, but the person holds nothing: no tab is held for them and no input goes anywhere
    expect(s.views.holds("v1")).toBe(false);
    expect(s.state.holding.size).toBe(0);
    expect(s.dispatched()).toBe(0);
  });

  it("follows the window to the tab the task moved to and goes on when the tab it left closes", async () => {
    const s = await opened();
    s.state.tabs.second = 8;
    s.state.front = "second";
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.calls.some((each) => each.method === "Page.startScreencast" && each.options?.sessionId === "second")).toBe(true);
    expect(s.views.count).toBe(1);
    expect(s.sent.some((down) => down.kind === "closed")).toBe(false);
  });

  // `view_open` runs beside the call that opens the task's tab (a page that loads slowly): the tab comes to the front before the device's channel is made, and the
  // picture starts on it, not on the tab that was in front when the view was made.
  it("starts its picture on the tab in front when that tab changed before the device's channel opened", async () => {
    const s = setup();
    await s.views.run(s.call("view_open", { view: "v1", run: "r" }), s.driver);
    s.state.tabs.second = 8;
    s.state.front = "second";
    await vi.advanceTimersByTimeAsync(100);
    await s.views.opened("v1");
    await vi.advanceTimersByTimeAsync(100);
    const starts = s.calls.filter((each) => each.method === "Page.startScreencast");
    expect(starts.map((each) => each.options?.sessionId)).toEqual(["second"]);
    expect(s.views.count).toBe(1);
  });

  it("moves one tab at a time: a second change of the front tab while the first move waits watches each tab once and lets the newest go when it ends", async () => {
    const s = setup();
    await s.views.run(s.call("view_open", { view: "v1", run: "r" }), s.driver);
    await s.views.opened("v1");
    await vi.advanceTimersByTimeAsync(2000);
    s.state.holdStop = true;
    s.state.tabs.second = 8;
    s.state.front = "second";
    await vi.advanceTimersByTimeAsync(400);
    expect(s.state.stops).toHaveLength(1);
    // the front tab changes again while the first move still waits for Chrome to stop the screencast of the tab it left
    s.state.tabs.third = 9;
    s.state.front = "third";
    await vi.advanceTimersByTimeAsync(400);
    s.state.holdStop = false;
    for (const wake of s.state.stops.splice(0)) {
      wake();
    }
    await vi.advanceTimersByTimeAsync(2000);
    const stopped = s.calls.filter((each) => each.method === "Page.stopScreencast").map((each) => each.options?.sessionId);
    expect(stopped.filter((session) => session === SESSION)).toHaveLength(1);
    expect(stopped.filter((session) => session === "second")).toHaveLength(1);
    expect(s.calls.filter((each) => each.method === "Page.startScreencast" && each.options?.sessionId === "third")).toHaveLength(1);
    // the view holds the newest tab once: ending it lets the tab's screencast go
    await s.views.run(s.call("view_close", { view: "v1" }), s.driver);
    expect(s.calls.some((each) => each.method === "Page.stopScreencast" && each.options?.sessionId === "third")).toBe(true);
  });

  it("opens no view of a window the task has no tab left in", async () => {
    const s = setup();
    const driver = {
      sessionOf: async () => Promise.reject(Object.assign(new Error("not_found"), { outcome: "refused", code: "not_found" })),
    } as unknown as BrowserDriver;
    await expect(s.views.run(s.call("view_open", { view: "v1", run: "r" }), driver)).rejects.toMatchObject({ code: "not_found" });
    expect(s.views.count).toBe(0);
  });
});

// A take is the person's ask for the browser, not an input on a point; a phone a moment behind a moving page must still be given it.
describe("a take on a moving page", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    (globalThis as { chrome?: unknown }).chrome = {
      tabs: { get: async () => ({ windowId: 1 }), update: async () => undefined, onActivated: { addListener: () => undefined } },
      windows: { update: async () => undefined },
    };
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  for (const lagMs of [300, 800, 1500]) {
    it(`gives the browser on a take made on a picture a newer one replaced ${lagMs} ms before the take arrived`, async () => {
      const s = await opened();
      s.frame(tag("jpeg-a"));
      await vi.advanceTimersByTimeAsync(150);
      const seen = s.frames().at(-1)?.seq ?? 0;
      expect(seen).toBeGreaterThan(0);
      // the page moves: a newer picture leaves while the phone still shows `seen`
      s.frame(tag("jpeg-b"));
      await vi.advanceTimersByTimeAsync(10);
      expect(s.frames().at(-1)?.seq ?? 0).toBeGreaterThan(seen);
      await vi.advanceTimersByTimeAsync(lagMs);
      // what the phone does on Take control: its sealed take on the picture it shows, then the edge's view_control person
      await s.views.input("v1", { kind: "take", seen });
      const given = s.views.run(s.call("view_control", { view: "v1", control: "person" }), s.driver);
      const settled = given.then(
        () => "given",
        (error: { code?: string }) => `refused ${error.code}`,
      );
      await vi.advanceTimersByTimeAsync(3500);
      expect({ lagMs, outcome: await settled, stale: s.stale() }).toEqual({ lagMs, outcome: "given", stale: 0 });
    });
  }
});

describe("the first picture of a view while a task's call runs", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(1_790_000_000_000);
    (globalThis as { chrome?: unknown }).chrome = {
      tabs: { get: async () => ({ windowId: 1 }), update: async () => undefined, onActivated: { addListener: () => undefined } },
      windows: { update: async () => undefined },
    };
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows its first picture within a few seconds of opening, not at the end of a `wait --seconds 30` or a slow load", async () => {
    const s = setup(1500);
    await s.views.run(s.call("view_open", { view: "v1", run: "r" }), s.driver);
    s.state.running = 1;
    await s.views.opened("v1");
    await vi.advanceTimersByTimeAsync(3000);
    expect(s.frames().length).toBeGreaterThan(0);
    expect(s.calls.some((each) => each.method.startsWith("Emulation."))).toBe(false);
  });

  it("shows its first picture at once when no call runs, and a device that says a shape changes nothing about it", async () => {
    const s = setup(1500);
    await s.views.run(s.call("view_open", { view: "v1", run: "r" }), s.driver);
    await s.views.opened("v1");
    await s.views.input("v1", { kind: "shape", width: 391, height: 612 });
    await vi.advanceTimersByTimeAsync(1500);
    expect(s.frames().length).toBeGreaterThan(0);
    expect(s.calls.some((each) => each.method === "Emulation.setDeviceMetricsOverride")).toBe(false);
  });
});

describe("what the person copies in the page they hold", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    (globalThis as { chrome?: unknown }).chrome = {
      tabs: { get: async () => ({ windowId: 1 }), update: async () => undefined, onActivated: { addListener: () => undefined } },
      windows: { update: async () => undefined },
    };
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const copied = (s: Awaited<ReturnType<typeof opened>>) => s.sent.filter((down) => down.kind === "copied");
  async function holding(says = true) {
    const s = await opened();
    await give(s);
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    if (says) {
      await s.views.input("v1", { kind: "copies" });
    }
    return { s, seen: s.frames().at(-1)?.seq ?? 0 };
  }

  it("sends the text the page copied in answer to the person's tap to their device, once, and puts the hook in before the tap", async () => {
    const { s, seen } = await holding();
    expect(await s.views.input("v1", tap(seen))).toBe(true);
    const order = s.calls.map((each) => each.method);
    expect(order.indexOf("Runtime.evaluate")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("Runtime.evaluate")).toBeLessThan(order.indexOf("Input.dispatchMouseEvent"));
    expect(s.state.page.hooks).toBe(1);
    s.state.page.copied = "sk-fixture-1234";
    await vi.advanceTimersByTimeAsync(COPY_POLL_MS);
    expect(copied(s)).toEqual([{ kind: "copied", text: "sk-fixture-1234" }]);
    // taken once: the next look finds nothing
    await vi.advanceTimersByTimeAsync(COPY_POLL_MS * 3);
    expect(copied(s)).toHaveLength(1);
  });

  it("looks at the page only for a moment after the person's own input: a page that copies on its own later sends nothing", async () => {
    const { s, seen } = await holding();
    await s.views.input("v1", tap(seen));
    await vi.advanceTimersByTimeAsync(COPY_WATCH_MS + COPY_POLL_MS * 2);
    s.state.page.copied = "sk-fixture-on-its-own";
    const looks = s.calls.filter((each) => String(each.params.expression).includes("var text = box.text;")).length;
    await vi.advanceTimersByTimeAsync(COPY_POLL_MS * 10);
    expect(s.calls.filter((each) => String(each.params.expression).includes("var text = box.text;"))).toHaveLength(looks);
    expect(copied(s)).toEqual([]);
  });

  it("sends nothing to a device that has not said it takes copies, and looks at no page for it", async () => {
    const { s, seen } = await holding(false);
    await s.views.input("v1", tap(seen));
    s.state.page.copied = "sk-fixture-1234";
    await vi.advanceTimersByTimeAsync(COPY_POLL_MS * 4);
    expect(copied(s)).toEqual([]);
    expect(s.calls.some((each) => each.method === "Runtime.evaluate")).toBe(false);
  });

  it("sends nothing once the person no longer holds the browser", async () => {
    const { s, seen } = await holding();
    await s.views.input("v1", tap(seen));
    await s.views.run(s.call("view_control", { view: "v1", control: "sylo" }), s.driver);
    s.state.page.copied = "sk-fixture-1234";
    await vi.advanceTimersByTimeAsync(COPY_POLL_MS * 4);
    expect(copied(s)).toEqual([]);
  });

  it("says a text past the cap is too long and carries none of it", async () => {
    const { s, seen } = await holding();
    await s.views.input("v1", tap(seen));
    s.state.page.copied = "x".repeat(MAX_COPIED_CHARS + 1);
    await vi.advanceTimersByTimeAsync(COPY_POLL_MS);
    expect(copied(s)).toEqual([{ kind: "copied", tooLong: true }]);
  });

  it("copies what is selected when the person asks, and nothing when nothing is, and not when they do not hold the browser", async () => {
    const { s } = await holding();
    await s.views.input("v1", { kind: "copy" });
    expect(copied(s)).toEqual([]);
    s.state.page.selected = "selected words";
    await s.views.input("v1", { kind: "copy" });
    expect(copied(s)).toEqual([{ kind: "copied", text: "selected words" }]);
    await s.views.run(s.call("view_control", { view: "v1", control: "sylo" }), s.driver);
    await s.views.input("v1", { kind: "copy" });
    expect(copied(s)).toHaveLength(1);
  });

  it("forgets that the device takes copies when its channel is made again, until it says so again", async () => {
    const { s, seen } = await holding();
    await s.views.opened("v1");
    await s.views.input("v1", tap(seen));
    s.state.page.copied = "sk-fixture-1234";
    await vi.advanceTimersByTimeAsync(COPY_POLL_MS * 2);
    expect(copied(s)).toEqual([]);
  });

  describe("while the page's renderer waits for a navigation to a slow server", () => {
    it("shows the page within 3 s, gives the browser, lands the person's taps, and drops them once the new page committed", async () => {
      const s = setup();
      s.state.stall = true;
      await s.views.run(s.call("view_open", { view: "v1", run: "r" }), s.driver);
      const opening = s.views.opened("v1");
      await vi.advanceTimersByTimeAsync(500);
      s.frame();
      // (the renderer is waited for 400 ms; the page is seen long before the 3 s the person waits, and a still page is taken again only each second after)
      await vi.advanceTimersByTimeAsync(600);
      await opening;
      // the pictures are the page the tab shows, named by the tab's history entry: no renderer answered
      expect(s.frames().length).toBeGreaterThanOrEqual(1);
      expect(s.frames().every((each) => each.doc === "nav-5")).toBe(true);
      await vi.advanceTimersByTimeAsync(10);
      const seen = s.frames().at(-1)?.seq ?? 0;
      await s.views.input("v1", { kind: "take", seen });
      await s.views.run(s.call("view_control", { view: "v1", control: "person" }), s.driver);
      await vi.advanceTimersByTimeAsync(50);
      const after = s.frames().at(-1)?.seq ?? 0;
      await s.views.input("v1", tap(after));
      expect(s.dispatched()).toBe(3);
      expect(s.stale()).toBe(0);
      // the page commits: the queued renderer commands answer and the new document is the one a tap must be made on
      s.state.stall = false;
      for (const wake of s.state.stalled.splice(0)) {
        wake();
      }
      s.navigate("L2");
      await s.views.input("v1", tap(after));
      expect(s.stale()).toBe(1);
      expect(s.dispatched()).toBe(3);
    });
  });
});

describe("every route that ends the hold or the view, while an input waits for the copy hook", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    (globalThis as { chrome?: unknown }).chrome = {
      tabs: {
        get: async () => ({ windowId: 1 }),
        update: async () => undefined,
      },
      windows: { update: async () => undefined },
    };
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const of = (s: Awaited<ReturnType<typeof opened>>, type: string) => s.calls.filter((each) => each.params.type === type);
  type S = Awaited<ReturnType<typeof opened>>;
  const routes: Record<string, (s: S) => Promise<unknown>> = {
    windowMovesOn: async (s) => {
      s.state.front = "s9";
    },
    windowLosesItsTab: async (s) => {
      s.state.front = "";
    },
    edgeDropsView: async (s) => s.views.apply([], ["v1"], "v1"),
    edgeDropsHold: async (s) => s.views.apply([{ id: "v1", holder: "sylo" } as never], ["v1"], "v1"),
    channelFailed: async (s) => s.views.failed("v1"),
    linkGoneForGood: async (s) => s.views.closeAll(),
    viewClose: async (s) => s.views.run(s.call("view_close", { view: "v1" }), s.driver),
    deviceEnd: async (s) => s.views.input("v1", { kind: "end" }),
    takeBack: async (s) => s.views.run(s.call("view_control", { view: "v1", control: "sylo" }), s.driver),
    channelMadeAgain: async (s) => s.views.opened("v1"),
    linkPausedOnly: async (s) => s.views.suspend(),
  };
  const inputOf = (kind: "tap" | "drag" | "key", seen: number): ViewUp => {
    const inputs: Record<typeof kind, ViewUp> = {
      tap: tap(seen),
      key: { kind: "key", key: "Enter", seen },
      drag: { kind: "drag", phase: "start", x: 1, y: 2, seen } as ViewUp,
    };
    return inputs[kind];
  };
  const countsOf = (s: S) => ({
    presses: of(s, "mousePressed").length + of(s, "rawKeyDown").length + of(s, "keyDown").length,
  });
  for (const [route, act] of Object.entries(routes)) {
    for (const kind of ["tap", "drag", "key"] as const) {
      it(`${route} while a ${kind} waits for the copy hook`, async () => {
        const s = await opened();
        await give(s);
        s.frame();
        await vi.advanceTimersByTimeAsync(10);
        const seen = s.frames().at(-1)?.seq ?? 0;
        await s.views.input("v1", { kind: "copies" });
        s.state.hookStall = true;
        const pending = s.views.input("v1", inputOf(kind, seen));
        await vi.advanceTimersByTimeAsync(5);
        const acted = act(s).catch((e) => String(e));
        await vi.advanceTimersByTimeAsync(5);
        s.state.hookStall = false;
        for (const wake of s.state.stalled.splice(0)) {
          wake();
        }
        await pending.catch((e) => String(e));
        await acted;
        await vi.advanceTimersByTimeAsync(50);
        if (route === "linkPausedOnly") {
          // A link paused only keeps the hold and the page, so the person's input is sent by design.
          expect(countsOf(s).presses).toBeGreaterThan(0);
          return;
        }
        expect(countsOf(s).presses).toBe(0);
        expect(s.state.down).toBe(false);
      });
    }
  }
});

describe("a view follows its run's window", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(1_790_000_000_000);
    (globalThis as { chrome?: unknown }).chrome = {
      tabs: { get: async () => ({ windowId: 1 }), update: async () => undefined, onActivated: { addListener: () => undefined } },
      windows: { update: async () => undefined },
    };
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows nothing of a tab the window has let go of, even a picture that is still on its way", async () => {
    const s = await opened();
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    const pictures = s.frames().length;
    expect(pictures).toBeGreaterThan(0);
    s.state.front = "";
    await vi.advanceTimersByTimeAsync(400);
    s.frame();
    s.frame();
    await vi.advanceTimersByTimeAsync(3000);
    expect(s.frames()).toHaveLength(pictures);
    expect(s.calls.some((each) => each.method === "Page.stopScreencast")).toBe(true);
  });

  it("lets go of the file chooser interception it took, never of the tab it was moving to, when it ends while it moves", async () => {
    const s = await opened();
    s.frame();
    await vi.advanceTimersByTimeAsync(10);
    expect(s.calls.some((c) => c.method === "Page.setInterceptFileChooserDialog" && c.params.enabled === true && c.options?.sessionId === "s1")).toBe(true);
    s.state.holdChooser = true;
    s.state.front = "s2";
    s.state.tabs = { s1: 7, s2: 8 };
    s.listener({
      method: "Page.screencastFrame",
      params: { data: JPEG_BASE64, sessionId: 1, metadata: { deviceWidth: 100, deviceHeight: 80 } },
      sessionId: "s2",
    });
    await vi.advanceTimersByTimeAsync(400);
    // (the view is moving: the end of the first tab's interception is not answered yet) and the view ends
    await s.views.closeAll();
    for (const wake of s.state.choosers.splice(0)) {
      wake();
    }
    await vi.advanceTimersByTimeAsync(10);
    const ended = s.calls.filter((c) => c.method === "Page.setInterceptFileChooserDialog" && c.params.enabled === false);
    expect(ended.map((c) => c.options?.sessionId)).toEqual(["s1"]);
  });

  it("is not moved into a window another view of the person's holds, nor to one another run took, while the move waits for the driver", async () => {
    const s = setup();
    s.state.fronts = { w1: "s1", w2: "s2" };
    s.state.tabs = { s1: 7, s2: 8 };
    await s.views.run(s.call("view_open", { view: "v1", run: "r", window: "w1" }), s.driver);
    await s.views.opened("v1");
    s.listener({
      method: "Page.screencastFrame",
      params: { data: JPEG_BASE64, sessionId: 1, metadata: { deviceWidth: 100, deviceHeight: 80 } },
      sessionId: "s1",
    });
    await vi.advanceTimersByTimeAsync(10);
    // the driver is slow to answer for w2; meanwhile another run makes use of w2
    let answer: (session: string) => void = () => undefined;
    const slow = {
      ...s.driver,
      sessionOf: () =>
        new Promise<string>((resolve) => {
          answer = resolve;
        }),
    } as unknown as typeof s.driver;
    const moving = s.views.run(s.call("view_open", { view: "v1", run: "r", window: "w2" }), slow);
    s.views.noteWindow("w2", "other");
    answer("s2");
    await expect(moving).rejects.toMatchObject({ code: "not_found" });
    expect(s.views.windowOf("v1")).toBe("w1");
  });

  it("goes with its run to the window the edge says it works in now, and takes the person's hold with it", async () => {
    const s = setup();
    s.state.fronts = { w1: "s1", w2: "s2" };
    s.state.tabs = { s1: 7, s2: 8 };
    await s.views.run(s.call("view_open", { view: "v1", run: "r", window: "w1" }), s.driver);
    await s.views.opened("v1");
    s.listener({
      method: "Page.screencastFrame",
      params: { data: JPEG_BASE64, sessionId: 1, metadata: { deviceWidth: 100, deviceHeight: 80 } },
      sessionId: "s1",
    });
    await vi.advanceTimersByTimeAsync(10);
    await s.views.input("v1", { kind: "take", seen: s.frames().at(-1)?.seq ?? 0 });
    await s.views.run(s.call("view_control", { view: "v1", control: "person" }), s.driver);
    expect(s.views.holds("v1")).toBe(true);
    const before = s.frames().at(-1)?.seq ?? 0;
    // the edge opened the run's page again in another window: the same view is asked for there
    const moved = await s.views.run(s.call("view_open", { view: "v1", run: "r", window: "w2" }), s.driver);
    expect(JSON.parse(moved)).toEqual({ view: "v1" });
    expect(s.views.windowOf("v1")).toBe("w2");
    expect(s.views.holds("v1")).toBe(true);
    s.listener({
      method: "Page.screencastFrame",
      params: { data: tag("second"), sessionId: 1, metadata: { deviceWidth: 100, deviceHeight: 80 } },
      sessionId: "s2",
    });
    await vi.advanceTimersByTimeAsync(300);
    const now = s.frames().at(-1);
    expect(now?.seq).toBeGreaterThan(before);
    expect(tagOf(now?.jpeg)).toBe("second");
    // an input made on a picture of the window it left reaches nothing; one made on the new window's goes to the new window's tab alone
    expect(await s.views.input("v1", tap(before))).toBe(false);
    expect(await s.views.input("v1", tap(now?.seq ?? 0))).toBe(true);
    const sent = s.calls.filter((each) => each.method.startsWith("Input."));
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((each) => each.options?.sessionId === "s2")).toBe(true);
  });

  it("is moved only for its own run, into a window no other run has used, and never by an open of the window it is on", async () => {
    const s = setup();
    s.state.fronts = { w1: "s1", w2: "s2", w3: "s3" };
    s.state.tabs = { s1: 7, s2: 8, s3: 9 };
    await s.views.run(s.call("view_open", { view: "v1", run: "r", window: "w1" }), s.driver);
    await s.views.run(s.call("view_open", { view: "v2", run: "other", window: "w3" }), s.driver);
    await expect(s.views.run(s.call("view_open", { view: "v1", run: "r", window: "w1" }), s.driver)).rejects.toMatchObject({ code: "exists" });
    await expect(s.views.run(s.call("view_open", { view: "v1", run: "other", window: "w2" }), s.driver)).rejects.toMatchObject({ code: "exists" });
    await expect(s.views.run(s.call("view_open", { view: "v1", run: "r", window: "w3" }), s.driver)).rejects.toMatchObject({ code: "not_found" });
    expect(s.views.windowOf("v1")).toBe("w1");
  });
});
