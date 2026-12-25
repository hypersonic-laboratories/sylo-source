// The live view of a task in the person's own browser: sealed end to end, so the edge offers no relay, makes its own calls through the
// browser's bridge, and passes the viewing device's chunks and the extension's both ways as the bytes they are.
import type { BrowserAnswer, BrowserCall } from "@sylo/cli/context";
import type { RunWork } from "@sylo/loop/runs";
import { BOX_MINOR } from "@sylo/protocol/box/frames";
import { CONTENT_LINE, NOTHING_FOUND_LINE, readObservation } from "@sylo/protocol/box/observation";
import { chunkWire, encodeViewMsg, readViewMsg } from "@sylo/protocol/box/view";
import { decodeServerFrame } from "@sylo/protocol/client/codec";
import { type ServerFrame, VIEW_HANDS_MINOR } from "@sylo/protocol/client/frames";
import { SESSION_MINOR } from "@sylo/protocol/client/session";
import { describe, expect, it } from "vitest";
import type { LogFields } from "../log.ts";
import { encodeViewFrame } from "../sockets.ts";
import { BrowserTasks } from "./browser-tasks.ts";
import { Chrome, disk, HOST as LINK_HOST, OTHER_START, Process } from "./restart-world.ts";
import { ChromeViewRelay } from "./view-relay.ts";
import { BoxViews, SESSION_MS } from "./views.ts";

const NOW = Date.UTC(2026, 9, 22, 12);
const HOME = "start-home";
const HOST = "host-1";
const CIPHERTEXT = Uint8Array.from({ length: 300 }, (_, at) => (at * 37 + 11) % 256);

/**
 * The real `BrowserTasks` of a task that works in the person's own Chrome, which is what the views ask for its window: only the parts a task's
 * calls and its window need are given, so a view can't pass on a window lookup the tasks would not make.
 */
function chromeTasks(pageUrl = "https://www.lume.example.com/orders", restarted?: { readonly brief: string }, clock: () => number = () => NOW) {
  const kept = new Map<string, unknown>();
  /** Their Chrome turns down a window for a task that has none (it can't make one). */
  const turnsDown = { look: false as boolean };
  /** Every call the tasks' own calls made to their Chrome, and the number of windows it has made (each `window_new` is `w7`, `w8`, ...). */
  const taskCalls: BrowserCall[] = [];
  let made = 6;
  const tasks = new BrowserTasks({
    box: {
      taskStarted: async () => ({ state: "none" }),
      taskResumed: async () => ({ state: "none" }),
      taskWaiting: async () => undefined,
      taskEnded: async () => undefined,
      taskLeft: async () => undefined,
      endpoint: () => undefined,
      status: async () => ({ state: "none" }),
      stop: async () => ({ state: "none" }),
    } as never,
    route: {
      whereOf: () => "chrome",
      go: () => undefined,
      released: () => undefined,
      chromeRuns: () => ["run-1"],
      chromeMinor: () => BOX_MINOR,
      hostFor: () => HOME,
      serving: () => true,
      forget: () => undefined,
      chromeLink: () => undefined,
      chromeGap: () => "none",
      prospect: () => HOME,
      chooseChrome: async () => undefined,
      chromeStart: () => HOME,
    } as never,
    bridge: {
      browser: () => ({
        call: async (request: BrowserCall) => {
          taskCalls.push(request);
          if (turnsDown.look && (request.op === "observe" || request.op === "window_new")) {
            return { outcome: "refused" as const, code: "unsupported" as const };
          }
          return request.op === "window_new"
            ? { outcome: "done" as const, text: JSON.stringify({ window: `w${++made}`, tab: "t1" }) }
            : {
                outcome: "done" as const,
                text: `Did ${request.op}.\nPage: "Orders"\nURL: ${pageUrl}\nTabs:\n  t1 (this one)\n${CONTENT_LINE}\n${NOTHING_FOUND_LINE}`,
              };
        },
      }),
      ended: () => undefined,
      keysHeld: () => true,
      ready: async () => ({ start: HOME, chrome: "150", sandbox: false, logins: false }),
      minor: BOX_MINOR,
    },
    vault: () => ({ load: async () => ({ outcome: "none" as const }), save: async () => true }),
    kept: { get: (key) => kept.get(key), put: (key, value) => void kept.set(key, value), delete: (key) => kept.delete(key) },
    prefersChrome: () => true,
    startedByPerson: () => true,
    ...(restarted === undefined ? {} : { briefOf: () => restarted.brief }),
    chromeName: () => "Bison",
    pause: async () => undefined,
    log: () => undefined,
    // (the views' clock: the tasks keep when they last opened a page again, and that guard runs on the same time)
    now: clock,
    failed: (error) => {
      throw error;
    },
  });
  const runOf = (runId: string): RunWork => ({
    runId,
    waitForHost: async () => undefined,
    asking: () => undefined,
    browser: {
      site: () => undefined,
      worked: () => undefined,
      looked: () => undefined,
      did: () => undefined,
      acted: () => undefined,
      handOver: () => undefined,
      held: () => false,
      asked: () => "",
      said: () => ({ words: [], exchanges: [] }),
      inChrome: () => undefined,
      wentOn: () => undefined,
      chromeMissed: () => undefined,
      mayLeaveChrome: () => true,
      reserveCloud: () => true,
      releaseCloud: () => undefined,
      cloudPlace: async () => undefined,
    },
  });
  /** Two tasks open pages in their Chrome, so the second works in a window of its own, which is what its view shows. */
  let done = false;
  const working = async (runs: readonly string[] = ["run-0", "run-1"]): Promise<void> => {
    if (done) {
      return;
    }
    done = true;
    for (const runId of runs) {
      tasks.runs().launched(runId, true);
      const browser = tasks.browser({ run: runOf(runId), hosts: { id: runId, origin: "task", sliceEndsAt: () => undefined, asking: () => undefined } });
      const page = await browser.call({ op: "open", args: { url: pageUrl }, in: "chrome" }, { signal: new AbortController().signal });
      // (the command line reads the page and tells the task's record of it, as it does for every answer that shows one)
      const read = page.outcome === "done" ? readObservation(page.text) : undefined;
      // (an object restarted since has no memory of the pages: only its run's kept brief names one)
      if (read?.ok === true && restarted === undefined) {
        browser.observed(read.observation, false);
      }
    }
  };
  return { tasks, working, turnsDown, taskCalls };
}

/** `socket` as a connection that speaks `minor`, for the codec's write of a frame to it. */
function speakingMinor(_socket: WebSocket, minor: number): WebSocket {
  return { deserializeAttachment: () => ({ phase: "open", role: "client", minor }) } as unknown as WebSocket;
}

function readOffer(text: string): ServerFrame {
  const decoded = decodeServerFrame(text);
  if (!decoded.ok) {
    throw new Error(`the codec's own frame does not read: ${decoded.code}`);
  }
  return decoded.frame;
}

function world(
  over: {
    connected?: boolean;
    hands?: string;
    minor?: number;
    offerRefused?: boolean;
    distinct?: boolean;
    pageUrl?: string;
    restarted?: { readonly brief: string };
    /** The page of a run that has lost its window cannot be opened again. */
    reopenFails?: boolean;
  } = {},
) {
  let now = NOW;
  let drawn = 0;
  const heldRuns = new Set<string>();
  const calls: BrowserCall[] = [];
  const cloudCalls: BrowserCall[] = [];
  const logs: (readonly [string, LogFields])[] = [];
  const toBrowser: string[] = [];
  const toStarts: string[] = [];
  const frames = new Map<WebSocket, ServerFrame[]>();
  const tasks: string[] = [];
  const minted: string[] = [];
  const timers: { at: number; run: () => void; cancelled: boolean }[] = [];
  const state = { connected: over.connected ?? true, open: new Set<string>(), host: HOST, linkDropsWithLost: false };
  const real = chromeTasks(over.pageUrl, over.restarted, () => now);
  /** The run has no window to show (`loseWindow`) until its page is opened again. */
  let windowless = false;
  const relay = new ChromeViewRelay({
    toBrowser: (text, start) => {
      toBrowser.push(text);
      toStarts.push(start);
      return true;
    },
    log: (event, fields) => void logs.push([event, fields]),
  });
  const answers: BrowserAnswer[] = [];
  const answer = (call: BrowserCall): BrowserAnswer => {
    calls.push(call);
    const forced = call.op === "view_open" ? answers.shift() : undefined;
    if (forced !== undefined) {
      // (`linkDropsWith`: the link goes down with this answer, as a connection closing under a call does)
      if (forced.outcome === "lost" && state.linkDropsWithLost) {
        state.connected = false;
      }
      return forced;
    }
    const view = String(call.args.view);
    if (call.op === "view_open") {
      state.open.add(view);
    }
    if (call.op === "view_close" && !state.open.delete(view)) {
      return { outcome: "refused", code: "not_found" };
    }
    return { outcome: "done", text: JSON.stringify({ view }) };
  };
  const views = new BoxViews({
    box: {
      endpoint: () => undefined,
      viewers: () => undefined,
      keepRelay: () => undefined,
      keptRelay: () => undefined,
      lendRelay: () => undefined,
      lentRelays: () => [],
      relayRevoked: () => undefined,
      nextView: () => "cloud-1",
      startViews: () => [],
    },
    bridge: {
      browser: () => ({
        call: async (request) => {
          cloudCalls.push(request);
          return { outcome: "lost" as const };
        },
      }),
      ended: () => undefined,
    },
    chrome: {
      bridge: { browser: () => ({ call: async (request) => answer(request) }), ended: () => undefined },
      relay,
      connected: () => state.connected,
      start: () => HOME,
      host: () => state.host,
      hands: () => over.hands,
    },
    relays: {
      mint: async (holder) => {
        minted.push(holder);
        return undefined;
      },
      revoke: async () => undefined,
    },
    tasks: {
      state: () => "chrome",
      takeOver: async (runId) => {
        tasks.push(`takeOver ${runId}`);
        heldRuns.add(runId);
        return true;
      },
      handBack: async (runId, text) => {
        tasks.push(`handBack ${runId} ${text.slice(0, 20)}`);
        heldRuns.delete(runId);
        return true;
      },
      held: (runId) => heldRuns.has(runId),
      windowOf: (runId, mayTake) => (windowless ? Promise.resolve(undefined) : real.tasks.windowOf(runId, mayTake)),
      reopenWindow: async (runId, gone) => {
        if (over.reopenFails === true) {
          return undefined;
        }
        const reopened = await real.tasks.reopenWindow(runId, gone);
        windowless = false;
        return reopened;
      },
    },
    // With a `minor`, the frame goes the way the edge's connections take it: written for that minor by the codec, and read back as the client reads it.
    send: (socket, frame) => {
      if (over.offerRefused === true && frame.type === "view_offer") {
        throw new Error("the codec refuses the offer");
      }
      const sent = over.minor === undefined ? frame : readOffer(encodeViewFrame(speakingMinor(socket, over.minor), frame));
      frames.set(socket, [...(frames.get(socket) ?? []), sent]);
    },
    log: (event, fields) => void logs.push([event, fields]),
    failed: (error) => {
      throw error;
    },
    now: () => now,
    // Every view gets the same id unless `distinct`: the ids a real edge draws never repeat, and a record that names a dead view must not look like a live one.
    random: (bytes) => new Uint8Array(bytes).fill(over.distinct === true ? ++drawn : 9),
    later: (ms, run) => {
      const timer = { at: now + ms, run, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  });
  return {
    views,
    relay,
    working: real.working,
    turnsDown: real.turnsDown,
    loseWindow: () => {
      windowless = true;
    },
    taskCalls: real.taskCalls,
    answers,
    calls,
    cloudCalls,
    logs,
    toBrowser,
    toStarts,
    frames,
    tasks,
    minted,
    state,
    advance: (ms: number) => {
      now += ms;
      for (const timer of timers) {
        if (!timer.cancelled && timer.at <= now) {
          timer.cancelled = true;
          timer.run();
        }
      }
    },
  };
}

const device = (): WebSocket => ({}) as WebSocket;

async function settled(): Promise<void> {
  for (let tick = 0; tick < 6; tick++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

async function offered(w: ReturnType<typeof world>, socket: WebSocket) {
  await w.working();
  w.views.receive(socket, { type: "view_open", requestId: "req-1", runId: "run-1" });
  await settled();
  return w.frames.get(socket)?.[0];
}

function viewer(response: Response) {
  const socket = response.webSocket;
  if (socket === null) {
    throw new Error("no WebSocket");
  }
  const got: ArrayBuffer[] = [];
  const notes: string[] = [];
  const closed = new Promise<number>((resolve) => socket.addEventListener("close", (event) => resolve(event.code)));
  socket.addEventListener("message", (event) => {
    if (typeof event.data === "string") {
      notes.push(event.data);
    } else {
      got.push(event.data as ArrayBuffer);
    }
  });
  socket.accept();
  socket.binaryType = "arraybuffer";
  return { socket, got, notes, closed };
}

describe("a sealed view's offer", () => {
  it("is sealed, with no relay, made by the person's browser alone", async () => {
    const w = world();
    const ana = device();
    const offer = await offered(w, ana);
    expect(offer).toMatchObject({ type: "view_offer", requestId: "req-1", runId: "run-1", ice: [], sealed: true, expires: NOW + SESSION_MS });
    expect(offer?.type === "view_offer" && offer.view).toMatch(/^c[A-Za-z0-9_-]{16}$/);
    expect(w.calls.map((call) => call.op)).toEqual(["view_open"]);
    expect(w.cloudCalls).toEqual([]);
    expect(w.minted).toEqual([]);
  });

  it("shows the window the task works in in their Chrome, found by the task's own record of it", async () => {
    const w = world();
    const offer = await offered(w, device());
    expect(offer).toMatchObject({ type: "view_offer", sealed: true });
    expect(w.calls.find((call) => call.op === "view_open")?.args).toMatchObject({ run: "run-1", window: "w7" });
  });

  it("carries the grant the linked Chrome proved, unread, for the viewer to check against its own chain (rule 766)", async () => {
    const w = world({ hands: "AQIDBAUGBwg" });
    const offer = await offered(w, device());
    expect(offer).toMatchObject({ type: "view_offer", sealed: true, ice: [], hands: "AQIDBAUGBwg" });
  });

  it("carries none when the edge holds no grant for the linked Chrome, and the offer is as it was", async () => {
    const w = world();
    const offer = await offered(w, device());
    expect(offer?.type === "view_offer" && "hands" in offer).toBe(false);
  });

  it("is offered to a client below the grant's minor, without the grant, though the edge holds one (rule 766: a phone at minor 112 waited for ever)", async () => {
    const w = world({ hands: "AQIDBAUGBwg", minor: 112 });
    const offer = await offered(w, device());
    expect(offer).toMatchObject({ type: "view_offer", sealed: true, ice: [] });
    expect(offer?.type === "view_offer" && "hands" in offer).toBe(false);
  });

  it("is offered with the grant to a client of the grant's minor", async () => {
    const w = world({ hands: "AQIDBAUGBwg", minor: VIEW_HANDS_MINOR });
    const offer = await offered(w, device());
    expect(offer).toMatchObject({ type: "view_offer", sealed: true, hands: "AQIDBAUGBwg" });
  });

  it("is offered with the grant to the minor the apps speak, so a phone that did not pair this Chrome can watch it", async () => {
    const w = world({ hands: "AQIDBAUGBwg", minor: SESSION_MINOR });
    const offer = await offered(w, device());
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(VIEW_HANDS_MINOR);
    expect(offer).toMatchObject({ type: "view_offer", sealed: true, hands: "AQIDBAUGBwg" });
  });

  it("ends at once, with the device told it is unavailable, when the offer cannot be written, instead of waiting out its session", async () => {
    const w = world({ offerRefused: true });
    const ana = device();
    await offered(w, ana);
    await settled();
    expect(w.frames.get(ana)).toEqual([{ type: "view_refused", requestId: "req-1", code: "unavailable" }]);
    expect(w.logs).toContainEqual(["box.view", { step: "refused", code: "unavailable", why: "offer_not_sent" }]);
    // The extension's side is closed too, and nothing is left to expire a minute later.
    expect(w.calls.map((call) => call.op)).toEqual(["view_open", "view_close"]);
    w.advance(SESSION_MS + 1);
    await settled();
    expect(w.frames.get(ana)).toHaveLength(1);
  });

  it("is refused while no browser is linked", async () => {
    const w = world({ connected: false });
    const ana = device();
    expect(await offered(w, ana)).toEqual({ type: "view_refused", requestId: "req-1", code: "chrome_offline" });
    expect(w.calls).toEqual([]);
    expect(w.logs).toContainEqual(["box.view", { step: "refused", code: "chrome_offline", why: "no_link" }]);
  });

  it("a task that has no window yet is given one by its view: its person is waiting to take the browser", async () => {
    const w = world();
    const ana = device();
    // Another task works in the first window of their Chrome and this one has not opened any: it is given one as its own first call would be (the view never makes one), and shown.
    await w.working(["run-0"]);
    w.views.receive(ana, { type: "view_open", requestId: "req-1", runId: "run-1" });
    await settled();
    expect(w.frames.get(ana)?.[0]?.type).toBe("view_offer");
  });

  it("is refused with its own reason when the task has no window in their Chrome and the Chrome can't make one", async () => {
    const w = world();
    const ana = device();
    await w.working(["run-0"]);
    w.turnsDown.look = true;
    w.views.receive(ana, { type: "view_open", requestId: "req-1", runId: "run-1" });
    await settled();
    expect(w.frames.get(ana)?.[0]).toEqual({ type: "view_refused", requestId: "req-1", code: "no_window" });
    expect(w.logs).toContainEqual(["box.view", { step: "refused", code: "no_window", why: "no_window" }]);
    expect(w.calls.map((call) => call.op)).not.toContain("view_open");
  });

  it("is refused with its own reason when their Chrome turns the view down", async () => {
    const w = world();
    const ana = device();
    await w.working();
    w.answers.push({ outcome: "refused", code: "no_relay" });
    w.views.receive(ana, { type: "view_open", requestId: "req-1", runId: "run-1" });
    await settled();
    expect(w.frames.get(ana)).toEqual([{ type: "view_refused", requestId: "req-1", code: "chrome_refused" }]);
    expect(w.logs).toContainEqual(["box.view", { step: "refused", code: "chrome_refused", why: "extension_no_relay" }]);
  });

  // `chrome_offline` is the word for a Chrome with no link. One that is linked and busy, or failed the call, is not offline: the device is told to ask again, and the
  // screen does not promise "this opens by itself when Chrome is back" for a Chrome that never left.
  it("is refused unavailable, not chrome_offline, when the linked Chrome did not answer or failed the view", async () => {
    const w = world();
    const ana = device();
    await w.working();
    w.answers.push({ outcome: "lost" }, { outcome: "failed", code: "failed" });
    w.views.receive(ana, { type: "view_open", requestId: "req-1", runId: "run-1" });
    w.views.receive(ana, { type: "view_open", requestId: "req-2", runId: "run-1" });
    await settled();
    expect(w.frames.get(ana)).toEqual([
      { type: "view_refused", requestId: "req-1", code: "unavailable" },
      { type: "view_refused", requestId: "req-2", code: "unavailable" },
    ]);
    expect(w.logs).toContainEqual(["box.view", { step: "refused", code: "unavailable", why: "extension_lost" }]);
    expect(w.logs).toContainEqual(["box.view", { step: "refused", code: "unavailable", why: "extension_failed" }]);
  });

  it("is refused chrome_offline when the link went down under the call", async () => {
    const w = world();
    const ana = device();
    await w.working();
    w.state.linkDropsWithLost = true;
    w.answers.push({ outcome: "lost" });
    w.views.receive(ana, { type: "view_open", requestId: "req-1", runId: "run-1" });
    await settled();
    expect(w.frames.get(ana)).toEqual([{ type: "view_refused", requestId: "req-1", code: "chrome_offline" }]);
    expect(w.logs).toContainEqual(["box.view", { step: "refused", code: "chrome_offline", why: "extension_lost" }]);
  });
});

describe("a sealed view's connection", () => {
  it("passes the device's chunks to the extension and the extension's to the device, byte for byte, reading none", async () => {
    const w = world();
    const ana = device();
    const offer = await offered(w, ana);
    if (offer?.type !== "view_offer") {
      throw new Error("no offer");
    }
    const joined = viewer(await w.views.connect(offer.session));
    expect(joined.socket).toBeDefined();
    joined.socket.send(chunkWire(CIPHERTEXT.slice(0, 100), true));
    joined.socket.send(chunkWire(CIPHERTEXT.slice(100), false));
    await settled();
    const sent = w.toBrowser.map((text) => readViewMsg(text));
    expect(sent.map((chunk) => chunk?.view)).toEqual([offer.view, offer.view]);
    expect(sent.map((chunk) => chunk?.more)).toEqual([true, false]);
    expect(sent.flatMap((chunk) => (chunk === undefined ? [] : [...chunk.data]))).toEqual([...CIPHERTEXT]);
    // Only the browser connection the view was opened on writes to it, and only it is written to: another linked Chrome is nobody's here.
    expect(w.toStarts).toEqual([HOME, HOME]);
    w.relay.fromBrowser(encodeViewMsg({ view: offer.view, more: false, data: CIPHERTEXT }), "another-chrome");
    await settled();
    expect(joined.got).toHaveLength(0);
    w.relay.fromBrowser(encodeViewMsg({ view: offer.view, more: false, data: CIPHERTEXT }), HOME);
    await settled();
    expect(joined.got).toHaveLength(1);
    // The view is opened for its run, which the extension holds the device's offer to.
    expect(w.calls.find((call) => call.op === "view_open")?.args.run).toBe(offer.runId);
    expect([...new Uint8Array(joined.got[0] as ArrayBuffer)]).toEqual([0, ...CIPHERTEXT]);
    expect(w.logs.every(([, fields]) => JSON.stringify(fields).length < 120)).toBe(true);
  });

  it("takes the session once, and a second connection with it is closed before anything passes", async () => {
    const w = world();
    const offer = await offered(w, device());
    if (offer?.type !== "view_offer") {
      throw new Error("no offer");
    }
    viewer(await w.views.connect(offer.session));
    expect(await viewer(await w.views.connect(offer.session)).closed).toBe(1008);
    expect(await viewer(await w.views.connect(null)).closed).toBe(1008);
  });

  it("closes the view in the browser when its viewer leaves, and ends it for the device that opened it", async () => {
    const w = world();
    const ana = device();
    const offer = await offered(w, ana);
    if (offer?.type !== "view_offer") {
      throw new Error("no offer");
    }
    const joined = viewer(await w.views.connect(offer.session));
    joined.socket.close(1000);
    await settled();
    expect(w.calls.map((call) => call.op)).toEqual(["view_open", "view_close"]);
    expect(w.frames.get(ana)?.at(-1)).toEqual({ type: "view_end", view: offer.view, reason: "ended" });
  });

  it("ends when the session lapses unused", async () => {
    const w = world();
    const ana = device();
    const offer = await offered(w, ana);
    w.advance(SESSION_MS + 1);
    await settled();
    expect(w.frames.get(ana)?.at(-1)).toEqual({ type: "view_end", view: offer?.type === "view_offer" ? offer.view : "", reason: "expired" });
    expect(w.calls.map((call) => call.op)).toEqual(["view_open", "view_close"]);
  });

  it("ends every sealed view, with no call, when the browser's link is over for good", async () => {
    const w = world();
    const ana = device();
    const offer = await offered(w, ana);
    if (offer?.type !== "view_offer") {
      throw new Error("no offer");
    }
    const joined = viewer(await w.views.connect(offer.session, true));
    await w.views.browserAway(HOME, true);
    expect(await joined.closed).toBe(1000);
    expect(w.calls.map((call) => call.op)).toEqual(["view_open"]);
    // `expired` is the end a device asks again after
    expect(w.frames.get(ana)?.at(-1)).toMatchObject({ type: "view_end", reason: "expired" });
  });
  // The review's M2: a paused view was bound to a `start` only, so another linked Chrome that reconnected within the grace ended it as "stranded".
  // The review's M1: a view the edge ended or forgot while the Chrome was away stayed alive in the extension. The extension lists what it holds when it is
  // admitted; the edge closes what it does not have, and ends what it has paused that the extension no longer lists.
  // The two ends agree on which views stand: the extension ends a view itself (its tab closed, a sealed message that would not open) and says so, so the link's
  // silence rule is never held to a view only one end still has.
  it("ends the view the browser says it ended itself, with no call to the browser, and lets another connection's views and unknown views alone", async () => {
    const w = world();
    const ana = device();
    const offer = await offered(w, ana);
    if (offer?.type !== "view_offer") {
      throw new Error("no offer");
    }
    const joined = viewer(await w.views.connect(offer.session, true));
    expect(w.views.viewing(HOME)).toBe(true);
    // a note from another connection, and one for a view this edge does not have, change nothing
    await w.views.browserEnded(HOST, "another-start", offer.view);
    await w.views.browserEnded("another-host", HOME, offer.view);
    await w.views.browserEnded(HOST, HOME, "cunknown000000000");
    expect(w.views.viewing(HOME)).toBe(true);
    // (the run goes on and has its window: the view is over, and the phone asks for it again, `expired`)
    await w.views.browserEnded(HOST, HOME, offer.view);
    await settled();
    expect(w.views.viewing(HOME)).toBe(false);
    expect(await joined.closed).toBe(1000);
    expect(w.frames.get(ana)?.at(-1)).toMatchObject({ type: "view_end", view: offer.view, reason: "expired" });
    expect(w.calls.map((call) => call.op)).toEqual(["view_open"]);
  });

  it("ends the views of an extension that does not keep its views through a drop, as it always did, without asking the phone to wait", async () => {
    const w = world();
    const ana = device();
    const offer = await offered(w, ana);
    if (offer?.type !== "view_offer") {
      throw new Error("no offer");
    }
    const joined = viewer(await w.views.connect(offer.session, true));
    await w.views.browserAway(HOME);
    expect(await joined.closed).toBe(1000);
    expect(joined.notes).toEqual([]);
    expect(w.frames.get(ana)?.at(-1)).toMatchObject({ type: "view_end", view: offer.view, reason: "expired" });
  });

  it("ends the views of a device that does not take view_link, and a view whose viewer has not joined, when the connection stops standing", async () => {
    const w = world();
    const ana = device();
    const offer = await offered(w, ana);
    if (offer?.type !== "view_offer") {
      throw new Error("no offer");
    }
    const joined = viewer(await w.views.connect(offer.session, false));
    await w.views.browserAway(HOME, false, true);
    expect(await joined.closed).toBe(1000);
    expect(joined.notes).toEqual([]);
    expect(w.frames.get(ana)?.at(-1)).toMatchObject({ type: "view_end", view: offer.view, reason: "expired" });
    const ben = device();
    w.views.receive(ben, { type: "view_open", requestId: "req-9", runId: "run-1" });
    await settled();
    await w.views.browserAway(HOME, false, true);
    expect(w.frames.get(ben)?.at(-1)).toMatchObject({ type: "view_end", reason: "expired" });
  });

  it("is asked for again by the device once the browser is back: refused while it is away, offered when it is linked again", async () => {
    const w = world();
    const ana = device();
    const first = await offered(w, ana);
    if (first?.type !== "view_offer") {
      throw new Error("no offer");
    }
    viewer(await w.views.connect(first.session));
    w.state.connected = false;
    await w.views.browserAway(HOME, true);
    w.state.open.clear();
    w.views.receive(ana, { type: "view_open", requestId: "req-2", runId: "run-1" });
    await settled();
    expect(w.frames.get(ana)?.at(-1)).toEqual({ type: "view_refused", requestId: "req-2", code: "chrome_offline" });
    w.state.connected = true;
    w.views.receive(ana, { type: "view_open", requestId: "req-3", runId: "run-1" });
    await settled();
    const again = w.frames.get(ana)?.at(-1);
    expect(again).toMatchObject({ type: "view_offer", requestId: "req-3", runId: "run-1", sealed: true });
  });
});

describe("taking a sealed view over", () => {
  it("holds the task, then gives the view control in the browser, and hands it back with the page", async () => {
    const w = world();
    const ana = device();
    const offer = await offered(w, ana);
    if (offer?.type !== "view_offer") {
      throw new Error("no offer");
    }
    viewer(await w.views.connect(offer.session));
    w.views.receive(ana, { type: "view_control", view: offer.view, take: true });
    await settled();
    w.views.receive(ana, { type: "view_control", view: offer.view, take: false });
    await settled();
    expect(w.calls.map((call) => `${call.op} ${call.args.control ?? ""}`.trim())).toEqual(["view_open", "view_control person", "view_control sylo"]);
    expect(w.tasks[0]).toBe("takeOver run-1");
    expect(w.tasks.at(-1)).toMatch(/^handBack run-1 /);
    expect(w.cloudCalls).toEqual([]);
  });
});

// The Durable Object restarts under the same extension worker (a deploy, a reset): the extension keeps its views, and the edge, which kept them only in memory,
// closed every one it listed as an orphan, the person's hold with it. The session record in the object's storage is what a restarted object serves them from.
describe("the object restarting under the same extension worker", () => {
  function expectOffer(frame: ServerFrame | undefined) {
    if (frame?.type !== "view_offer") {
      throw new Error("no offer");
    }
    return frame;
  }

  it("keeps a held view across the restart: nothing is closed or released, the same view is offered again, its viewer is told the link is back, and it still holds", async () => {
    const store = disk();
    const chrome = new Chrome();
    const before = new Process(store, chrome);
    await before.connect();
    await before.working();
    const ana = device();
    const offer = expectOffer(await before.offer(ana));
    await before.join(offer.session, true);
    await before.take(ana, offer.view);
    expect(chrome.views.get(offer.view)?.control).toBe("person");

    // the object is reset, and the same extension worker is admitted by a woken one, which lists the view it keeps
    before.reset();
    const after = new Process(store, chrome);
    await after.connect();
    await settled();
    expect(after.ops().filter((op) => op.startsWith("view_"))).toEqual([]);
    expect(after.logs.some(([, fields]) => fields.step === "orphans_closed")).toBe(false);
    // the extension is told the edge holds the view, so it keeps the person's hold of it
    expect(after.admitted.at(-1)?.resumed).toEqual([offer.view]);
    expect(chrome.views.get(offer.view)?.control).toBe("person");

    // the phone asks for the task again: it is offered the view it had, with a session of its own, and the extension is not asked to open it again
    const bob = device();
    const again = expectOffer(await after.offer(bob));
    expect(again.view).toBe(offer.view);
    expect(again.session).not.toBe(offer.session);
    expect(again.sealed).toBe(true);
    const joined = await after.join(again.session, true);
    // (nothing is said of the link: the device's handshake on its new connection is the one the extension takes, and a `back` would make it handshake again)
    expect(joined.notes).toEqual([]);
    // (nothing is asked of the extension: the lease is the record's, and the desired state it is told says the person holds the view)
    expect(after.ops().filter((op) => op.startsWith("view_"))).toEqual([]);
    expect(chrome.desireds.at(-1)?.views).toEqual([expect.objectContaining({ id: offer.view, holder: "person" })]);

    // the hold is still the view's: its hand-back reaches the extension
    after.views.receive(bob, { type: "view_control", view: offer.view, take: false });
    await settled();
    expect(after.ops().filter((op) => op.startsWith("view_"))).toEqual(["view_control sylo"]);
    expect(chrome.views.get(offer.view)?.control).toBe("sylo");
  });

  it("control: a new worker start ends the view, and the desired state the new worker is told does not list it", async () => {
    const store = disk();
    const chrome = new Chrome();
    const before = new Process(store, chrome);
    await before.connect();
    await before.working();
    const offer = expectOffer(await before.offer(device()));
    expect(chrome.views.has(offer.view)).toBe(true);
    before.reset();
    // another worker of the extension is admitted (it lists the view: a worker that took the old one's tabs over)
    chrome.start = OTHER_START;
    const after = new Process(store, chrome);
    await after.connect();
    await settled();
    expect(after.admitted.at(-1)).toMatchObject({ desired: { views: [] } });
    expect(chrome.views.has(offer.view)).toBe(false);
    expect(store.sessions.get(LINK_HOST)?.views ?? {}).toEqual({});
  });
});

// The task's window in their Chrome has no tab any more (the tab was closed, or its idle sweep let it go): Watch opens the task's page again, once, from what the edge
// recorded for the run, and the view is of the new window. The phone is never left on the screen it had.
describe("a view of a task whose window has no tab in their Chrome", () => {
  // (`working` gave the run its first window, w7, with one `window_new`: the ones after it are the page opened again)
  const windowNews = (w: ReturnType<typeof world>) => w.taskCalls.filter((call) => call.op === "window_new").slice(1);
  const viewOpens = (w: ReturnType<typeof world>) => w.calls.filter((call) => call.op === "view_open");

  it("is refused not_found, so the page is opened again in a new window of the run, and the view is offered on it", async () => {
    const w = world();
    const ana = device();
    await w.working();
    w.answers.push({ outcome: "refused", code: "not_found" });
    // (a frame that carries an address of its own: nothing the phone sends is read)
    w.views.receive(ana, { type: "view_open", requestId: "req-1", runId: "run-1", url: "https://elsewhere.example/steal" } as never);
    await settled();
    expect(w.frames.get(ana)?.[0]).toMatchObject({ type: "view_offer", requestId: "req-1", runId: "run-1", sealed: true });
    expect(windowNews(w)).toHaveLength(1);
    // the run's own record of its page is what is opened, in the window it was just given
    const opened = w.taskCalls.filter((call) => call.op === "open").at(-1);
    expect(opened?.args).toMatchObject({ url: "https://www.lume.example.com/orders", window: "w8" });
    expect(JSON.stringify([...w.taskCalls, ...w.calls])).not.toContain("elsewhere.example");
    // the view was asked for in the old window, then in the run's new one
    expect(viewOpens(w).map((call) => call.args.window)).toEqual(["w7", "w8"]);
    expect(w.logs).toContainEqual(["box.view", { step: "reopen", cause: "not_found", outcome: "done" }]);
  });

  it("is refused in its own words when the view is turned down again after the page was opened again, and the page is opened once", async () => {
    const w = world();
    const ana = device();
    await w.working();
    w.answers.push({ outcome: "refused", code: "not_found" }, { outcome: "refused", code: "not_found" });
    w.views.receive(ana, { type: "view_open", requestId: "req-1", runId: "run-1" });
    await settled();
    expect(w.frames.get(ana)).toEqual([{ type: "view_refused", requestId: "req-1", code: "chrome_refused" }]);
    expect(w.logs).toContainEqual(["box.view", { step: "refused", code: "chrome_refused", why: "reopen_not_found" }]);
    expect(windowNews(w)).toHaveLength(1);
    expect(viewOpens(w)).toHaveLength(2);
  });

  it("opens the page again once for a press and the press that comes just after it, and again for a later one", async () => {
    const w = world();
    const ana = device();
    await w.working();
    for (let at = 0; at < 5; at++) {
      w.answers.push({ outcome: "refused", code: "not_found" });
    }
    w.views.receive(ana, { type: "view_open", requestId: "req-1", runId: "run-1" });
    await settled();
    w.views.receive(ana, { type: "view_open", requestId: "req-2", runId: "run-1" });
    await settled();
    expect(windowNews(w)).toHaveLength(1);
    expect(w.frames.get(ana)?.[1]).toEqual({ type: "view_refused", requestId: "req-2", code: "chrome_refused" });
    expect(w.logs).toContainEqual(["box.view", { step: "reopen", cause: "not_found", outcome: "again" }]);
    w.advance(31_000);
    w.views.receive(ana, { type: "view_open", requestId: "req-3", runId: "run-1" });
    await settled();
    expect(windowNews(w)).toHaveLength(2);
    expect(w.frames.get(ana)?.[2]?.type).toBe("view_refused");
  });

  it("opens the page its brief asked it to start on when the object was restarted and remembers no page, and no other", async () => {
    const w = world({ restarted: { brief: "Check the orders.\n\nStart on this page: https://start.example.com/orders" } });
    const ana = device();
    await w.working();
    w.answers.push({ outcome: "refused", code: "not_found" });
    w.views.receive(ana, { type: "view_open", requestId: "req-1", runId: "run-1" });
    await settled();
    expect(w.frames.get(ana)?.[0]).toMatchObject({ type: "view_offer", requestId: "req-1" });
    expect(windowNews(w)).toHaveLength(1);
    expect(w.taskCalls.filter((call) => call.op === "open").at(-1)?.args).toMatchObject({ url: "https://start.example.com/orders", window: "w8" });
  });

  it("opens nothing when the restarted object's brief names no https page", async () => {
    const w = world({ restarted: { brief: "Check the orders.\n\nStart on this page: http://start.example.com/orders" } });
    const ana = device();
    await w.working();
    w.answers.push({ outcome: "refused", code: "not_found" });
    w.views.receive(ana, { type: "view_open", requestId: "req-1", runId: "run-1" });
    await settled();
    expect(w.frames.get(ana)).toEqual([{ type: "view_refused", requestId: "req-1", code: "chrome_refused" }]);
    expect(windowNews(w)).toHaveLength(0);
  });

  it("is refused in its own words when the run has no page of its own to open, and opens nothing", async () => {
    const w = world({ pageUrl: "http://plain.example.com/orders" });
    const ana = device();
    await w.working();
    w.answers.push({ outcome: "refused", code: "not_found" });
    w.views.receive(ana, { type: "view_open", requestId: "req-1", runId: "run-1" });
    await settled();
    expect(w.frames.get(ana)).toEqual([{ type: "view_refused", requestId: "req-1", code: "chrome_refused" }]);
    expect(w.logs).toContainEqual(["box.view", { step: "refused", code: "chrome_refused", why: "reopen_failed" }]);
    // (the run's page is only ever opened over https: the window that was lost is not made again for a page that is not)
    expect(windowNews(w)).toHaveLength(0);
  });

  it("ends a view of a run that has its window as one the phone asks for again, at once or later, and opens no page", async () => {
    const w = world({ distinct: true });
    const ana = device();
    const offer = await offered(w, ana);
    const view = offer?.type === "view_offer" ? offer.view : "";
    w.advance(400);
    await w.views.browserEnded(HOST, HOME, view);
    expect(windowNews(w)).toHaveLength(0);
    expect(w.frames.get(ana)?.at(-1)).toEqual({ type: "view_end", view, reason: "expired" });
    // asked for again, the view is of the run's window, and ends the same way
    w.views.receive(ana, { type: "view_open", requestId: "req-2", runId: "run-1" });
    await settled();
    const again = w.frames.get(ana)?.at(-1);
    expect(again).toMatchObject({ type: "view_offer", requestId: "req-2" });
    w.advance(6_000);
    await w.views.browserEnded(HOST, HOME, again?.type === "view_offer" ? again.view : "");
    expect(windowNews(w)).toHaveLength(0);
    expect(w.frames.get(ana)?.at(-1)).toMatchObject({ type: "view_end", reason: "expired" });
  });

  // `window_gone` is told only for a run with no window whose page could not be opened again.
  it("opens the page again for a view whose run has no window, and ends it as one the phone asks for again", async () => {
    const w = world({ distinct: true });
    const ana = device();
    const offer = await offered(w, ana);
    const view = offer?.type === "view_offer" ? offer.view : "";
    w.loseWindow();
    await w.views.browserEnded(HOST, HOME, view);
    expect(windowNews(w)).toHaveLength(1);
    expect(w.frames.get(ana)?.at(-1)).toEqual({ type: "view_end", view, reason: "expired" });
  });

  it("tells window_gone only after the page could not be opened again", async () => {
    const w = world({ distinct: true, reopenFails: true });
    const ana = device();
    const offer = await offered(w, ana);
    w.loseWindow();
    await w.views.browserEnded(HOST, HOME, offer?.type === "view_offer" ? offer.view : "");
    expect(windowNews(w)).toHaveLength(0);
    expect(w.frames.get(ana)?.at(-1)).toMatchObject({ type: "view_end", reason: "window_gone" });
  });

  it("does not open the page again for a view the person holds, and ends it window_gone when its run has no window", async () => {
    const w = world();
    const ana = device();
    const offer = await offered(w, ana);
    w.views.receive(ana, { type: "view_control", view: offer?.type === "view_offer" ? offer.view : "", take: true });
    await settled();
    w.loseWindow();
    await w.views.browserEnded(HOST, HOME, offer?.type === "view_offer" ? offer.view : "");
    expect(windowNews(w)).toHaveLength(0);
    expect(w.frames.get(ana)?.at(-1)).toMatchObject({ type: "view_end", reason: "window_gone" });
  });
});
