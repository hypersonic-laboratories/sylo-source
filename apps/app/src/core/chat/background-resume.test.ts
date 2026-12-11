// A short trip to the background while a live browser view is open, driven through the real chat store, the real browser views and the real presence,
// against an edge that is only a model: it answers `hello` with `welcome` and `view_open` with `view_offer`, each after a round trip, and takes a
// socket a few round trips to open (TLS and the upgrade). What it measures is how long after the person is back the view is in hand again,
// in virtual milliseconds; the stream's own handshake and first picture come after that point in both cases, and are not in the number.
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { SESSION_MINOR } from "@sylo/protocol/client/session";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BACKGROUND_GRACE_MS, createAppPresence, RECHECK_MS } from "../app-presence.ts";
import type { Peer, ViewSocket } from "../browser/neko.ts";
import { BrowserViews, type ViewHandle } from "../browser/views.ts";
import type { SocketLike } from "./connection.ts";
import { followPresence } from "./follow-presence.ts";
import { ChatStore } from "./store.ts";

const AT = Date.UTC(2026, 10, 3, 12, 0, 0);
/** One way over the network, in ms: a phone on a good mobile link (about 100 ms to the edge and back). */
const ONE_WAY = 50;
const SOCKET_OPENS_AFTER = 4 * ONE_WAY;

class EdgeSocket implements SocketLike {
  readyState = 0;
  /** The system took the socket without a word (iOS suspending the app): nothing is answered, nothing is closed. */
  dead: boolean = false;
  protocol = "";
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  readonly edge: Edge;
  constructor(edge: Edge) {
    this.edge = edge;
    setTimeout(() => {
      if (this.readyState === 0) {
        this.readyState = 1;
        this.protocol = "sylo";
        this.onopen?.({});
      }
    }, SOCKET_OPENS_AFTER);
  }
  send(data: string): void {
    if (this.dead) {
      return;
    }
    const decoded = decodeClientFrame(data);
    if (!decoded.ok) {
      throw new Error(`refused: ${decoded.code}`);
    }
    this.edge.heard(this, decoded.frame);
  }
  close(): void {
    this.readyState = 3;
  }
  /** The system destroyed the socket (Android 15 blocks a backgrounded app's network a few seconds after its activity stops): the app hears it close. */
  destroy(): void {
    this.readyState = 3;
    this.onclose?.({ code: 1006 });
  }
  receive(frame: ServerFrame): void {
    if (this.readyState === 1 && !this.dead) {
      this.onmessage?.({ data: encodeServerFrame(frame, SESSION_MINOR) });
    }
  }
}

class Edge {
  readonly sockets: EdgeSocket[] = [];
  readonly uplink: ClientFrame["type"][] = [];
  /** What the edge makes of each connection: hidden since the `visibility` frame that said so (rule 1018), a new connection starting in front. */
  readonly hidden = new Map<EdgeSocket, boolean>();
  readonly minor: number;
  constructor(minor: number = SESSION_MINOR) {
    this.minor = minor;
  }
  /** The connections the edge counts as somebody looking through. */
  looking(): number {
    return this.sockets.filter((socket) => socket.readyState === 1 && this.hidden.get(socket) !== true).length;
  }
  heard(socket: EdgeSocket, frame: ClientFrame): void {
    this.uplink.push(frame.type);
    if (frame.type === "visibility") {
      this.hidden.set(socket, frame.hidden);
    } else if (frame.type === "hello") {
      this.answer(socket, { type: "welcome", minor: this.minor, latestSeq: 0, serverMinor: this.minor }, { type: "presence", state: "idle", since: AT });
    } else if (frame.type === "ping") {
      this.answer(socket, { type: "pong" });
    } else if (frame.type === "view_open") {
      this.answer(socket, {
        type: "view_offer",
        requestId: frame.requestId,
        runId: frame.runId,
        view: `view-${this.uplink.length}`,
        session: "s".repeat(43),
        expires: AT + 600_000,
        ice: [{ urls: ["turns:relay.example.com:443"], username: "viewer", credential: "secret" }],
        iceExpires: AT + 7_200_000,
      });
    }
  }
  answer(socket: EdgeSocket, ...frames: ServerFrame[]): void {
    setTimeout(() => {
      for (const frame of frames) {
        socket.receive(frame);
      }
    }, 2 * ONE_WAY);
  }
}

function app(keepsThroughTrips: boolean, edgeMinor: number = SESSION_MINOR) {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
  const edge = new Edge(edgeMinor);
  let appState: (state: string) => void = () => undefined;
  // the native keeper's side, as far as the presence tells it: every word on whether a live view is held (the keeper reads the last one as the activity leaves)
  const keeperWords: boolean[] = [];
  const presence = createAppPresence({
    onState: (listener) => {
      appState = listener;
      return () => undefined;
    },
    keeper: { setHolding: (holding) => void keeperWords.push(holding), onOver: () => () => undefined },
    later: (ms, run) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  });
  const store = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: () => {
      const socket = new EdgeSocket(edge);
      edge.sockets.push(socket);
      return socket;
    },
    newId: (() => {
      let next = 0;
      return () => `id-${++next}`;
    })(),
    random: () => 0.5,
    now: () => Date.now(),
  });
  let ids = 0;
  const views = new BrowserViews(store, {
    newId: () => `req-${++ids}`,
    socket: () => ({ readyState: 0, onopen: null, onmessage: null, onclose: null, onerror: null, send: () => undefined, close: () => undefined }) as ViewSocket,
    peer: () => ({}) as Peer,
    hidden: presence.isHidden,
    holding: presence.recheck,
    later: (ms, run) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  });
  // (before the grace, nothing was kept: the same presence with no screen holding anything lets go at the first word of the background)
  if (keepsThroughTrips) {
    presence.keep(() => views.holdsScreen());
  }
  followPresence(store, presence);
  // what linkBrowser does (features/chat/browser/live/live.ts): the views say their goodbye first when the grace ends, whatever ends it
  presence.beforeAway(() => views.closeAll());
  // what `useLiveView` does with the app's place (features/chat/browser/live/use-live.ts): the screen's view is held while the app is in front
  let handle: ViewHandle | undefined;
  const hold = (): void => {
    if (!presence.isAway() && handle === undefined) {
      handle = views.use("run-1", "deliberate");
    } else if (presence.isAway() && handle !== undefined) {
      handle.release();
      handle = undefined;
    }
  };
  presence.subscribe(hold);
  store.start();
  return { edge, presence, store, views, keeperWords, state: appState, go: (state: string) => appState(state), screen: () => handle, hold };
}

async function showing(t: ReturnType<typeof app>): Promise<void> {
  await vi.advanceTimersByTimeAsync(SOCKET_OPENS_AFTER + 4 * ONE_WAY);
  t.hold();
  await vi.advanceTimersByTimeAsync(4 * ONE_WAY);
  expect(t.screen()?.getState().phase).toBe("connecting");
}

/** Virtual milliseconds from the return until the screen's view is in hand (offered) again. */
async function timeToView(t: ReturnType<typeof app>): Promise<number> {
  const back = Date.now();
  for (let waited = 0; waited <= 10_000; waited += 10) {
    if (t.screen()?.getState().phase === "connecting" && t.edge.sockets.at(-1)?.readyState === 1) {
      return Date.now() - back;
    }
    await vi.advanceTimersByTimeAsync(10);
  }
  throw new Error("the view never came back");
}

afterEach(() => {
  vi.useRealTimers();
});

describe("a second in the background with a live browser view open", () => {
  it("tells the keeper a view is held as the view opens, before the app leaves the front, with nothing but the views and the presence in play", async () => {
    const t = app(true);
    await vi.advanceTimersByTimeAsync(SOCKET_OPENS_AFTER + 4 * ONE_WAY);
    // the connection is up and no view is open: the keeper's last word is that nothing is held
    expect(t.keeperWords.at(-1)).toBe(false);
    t.hold();
    await vi.advanceTimersByTimeAsync(4 * ONE_WAY);
    expect(t.screen()?.getState().phase).toBe("connecting");
    // no recheck, no state change: the open view said so by itself, so a keeper that reads this as the activity leaves starts on the first trip
    expect(t.keeperWords.at(-1)).toBe(true);
    t.screen()?.release();
    expect(t.keeperWords.at(-1)).toBe(false);
  });

  it("keeps the connection and the view: it only says it is hidden and in front, and the view is in hand at the instant of the return", async () => {
    const t = app(true);
    await showing(t);
    const view = t.screen();
    const sockets = t.edge.sockets.length;
    const sent = t.edge.uplink.length;
    expect(t.edge.looking()).toBe(1);
    t.go("background");
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.presence.isAway()).toBe(false);
    expect(t.screen()).toBe(view);
    // the edge counts the connection as nobody looking through it, so it asks for a notification as with the connection closed (rule 1018)
    expect(t.edge.looking()).toBe(0);
    t.go("active");
    const ms = await timeToView(t);
    await vi.advanceTimersByTimeAsync(2000);
    expect(t.edge.looking()).toBe(1);
    // the trip says it is hidden and in front, and the return asks the open connection whether it is still there, and says and asks nothing more
    expect(t.edge.uplink.slice(sent).filter((type) => type !== "ping")).toEqual(["visibility", "visibility"]);
    expect(t.edge.sockets).toHaveLength(sockets);
    expect(t.screen()).toBe(view);
    expect(ms).toBe(0);
    // biome-ignore lint/suspicious/noConsole: the rig reports its number
    console.log(`RESUME after 1 s in the background, with the grace: ${ms} ms`);
  });

  it("without the grace (the app as it was) lets go of the connection and the view, and asks for both again on the return", async () => {
    const t = app(false);
    await showing(t);
    const sockets = t.edge.sockets.length;
    t.go("background");
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.presence.isAway()).toBe(true);
    expect(t.edge.looking()).toBe(0);
    t.go("active");
    const sent = t.edge.uplink.length;
    const ms = await timeToView(t);
    expect(t.edge.sockets).toHaveLength(sockets + 1);
    expect(t.edge.uplink.slice(sent)).toContain("view_open");
    // biome-ignore lint/suspicious/noConsole: the rig reports its number
    console.log(`RESUME after 1 s in the background, as before: ${ms} ms (one new connection, hello, view_open)`);
    expect(ms).toBeGreaterThan(0);
  });

  it("lets go once the grace is over, and the return then connects and asks for the view again", async () => {
    const t = app(true);
    await showing(t);
    const sockets = t.edge.sockets.length;
    t.go("background");
    await vi.advanceTimersByTimeAsync(BACKGROUND_GRACE_MS + 1);
    expect(t.presence.isAway()).toBe(true);
    expect(t.screen()).toBeUndefined();
    t.go("active");
    await timeToView(t);
    expect(t.edge.sockets).toHaveLength(sockets + 1);
    // the new connection starts in front, whatever the one before was
    expect(t.edge.looking()).toBe(1);
  });

  it("tells the keeper a view is held again after a trip that ended past the grace, before the next trip, so the trip after a long one is kept too", async () => {
    const t = app(true);
    await showing(t);
    t.go("background");
    await vi.advanceTimersByTimeAsync(BACKGROUND_GRACE_MS + 1);
    expect(t.presence.isAway()).toBe(true);
    // the views said goodbye and the grace ended: nothing is held
    expect(t.keeperWords.at(-1)).toBe(false);
    t.go("active");
    await timeToView(t);
    // the connection is back and the view is asked for again (no screen event, no state change after it): that is a held view, and the keeper is told
    expect(t.keeperWords.at(-1)).toBe(true);
  });

  it("lets go at once with no view on screen, so your Sylo still knows no one is looking", async () => {
    const t = app(true);
    await vi.advanceTimersByTimeAsync(SOCKET_OPENS_AFTER + 4 * ONE_WAY);
    t.go("background");
    expect(t.presence.isAway()).toBe(true);
    expect(t.store.getSnapshot().isOpen).toBe(false);
  });

  it("lets go at once to an edge that cannot be told the app is hidden, so it never counts a hidden connection as looked through", async () => {
    const t = app(true, 185);
    await showing(t);
    t.go("background");
    expect(t.presence.isAway()).toBe(true);
    expect(t.store.getSnapshot().isOpen).toBe(false);
    expect(t.edge.uplink).not.toContain("visibility");
  });

  it("lets go of the connection when the held view ends inside the grace, so the app does not stay hidden for a view that is gone", async () => {
    const t = app(true);
    await showing(t);
    t.go("background");
    await vi.advanceTimersByTimeAsync(2000);
    expect(t.presence.isHidden()).toBe(true);
    t.screen()?.release();
    await vi.advanceTimersByTimeAsync(RECHECK_MS + 100);
    expect(t.presence.isAway()).toBe(true);
    expect(t.store.getSnapshot().isOpen).toBe(false);
  });

  it("starts again whole when the system suspended the app past the grace: whichever of the held-back timer and the return is heard first", async () => {
    const t = app(true);
    await showing(t);
    const sockets = t.edge.sockets.length;
    t.go("background");
    // the app is suspended: its clock goes on, its timers do not
    vi.setSystemTime(Date.now() + BACKGROUND_GRACE_MS + 10_000);
    t.go("active");
    expect(t.presence.isAway()).toBe(false);
    await timeToView(t);
    expect(t.edge.sockets).toHaveLength(sockets + 1);
    expect(t.edge.looking()).toBe(1);
  });

  it("finds a socket the system took in a few seconds away, and connects and asks for the view again without waiting out an idle check", async () => {
    const t = app(true);
    await showing(t);
    const sockets = t.edge.sockets.length;
    t.go("background");
    // iOS took the socket without a word
    const taken = t.edge.sockets.at(-1);
    if (taken !== undefined) {
      taken.dead = true;
    }
    await vi.advanceTimersByTimeAsync(5000);
    t.go("active");
    expect(t.screen()).toBeDefined();
    const ms = await timeToView(t);
    expect(t.edge.sockets).toHaveLength(sockets + 1);
    // biome-ignore lint/suspicious/noConsole: the rig reports its number
    console.log(`RESUME after 5 s in the background with the socket taken by the system: ${ms} ms`);
    expect(ms).toBeLessThan(2500);
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.edge.uplink.filter((type) => type === "view_open")).toHaveLength(2);
    expect(t.edge.looking()).toBe(1);
  });

  it("ends the grace when the system destroys the sockets inside it, says goodbye to the view first, and asks for the view in the tick the connection is back", async () => {
    const t = app(true);
    await showing(t);
    const sockets = t.edge.sockets.length;
    t.go("background");
    await vi.advanceTimersByTimeAsync(5800);
    const destroyed = t.edge.sockets.at(-1);
    destroyed?.destroy();
    await vi.advanceTimersByTimeAsync(0);
    // the grace is over: nothing is kept, the view is closed and the chat is let go of, with no timer of the app having run
    expect(t.presence.isAway()).toBe(true);
    expect(t.store.getSnapshot().isOpen).toBe(false);
    expect(t.views.heldRuns()).toEqual([]);
    // (this harness's view never plays, so it is not one that was live: that it is reconnecting is views.test.ts's)
    expect(t.views.stateOf("run-1")?.phase).toBe("ended");
    await vi.advanceTimersByTimeAsync(4000);
    expect(t.edge.sockets).toHaveLength(sockets);
    // the return is a start (never a question to a dead socket), and the view is asked for the moment the connection welcomes, with no reopen wait
    t.go("active");
    const sent = t.edge.uplink.length;
    const ms = await timeToView(t);
    expect(t.edge.sockets).toHaveLength(sockets + 1);
    expect(t.edge.uplink.slice(sent)).toContain("view_open");
    // biome-ignore lint/suspicious/noConsole: the rig reports its number
    console.log(`RESUME after 10 s in the background with the sockets destroyed at 5.8 s: view offered ${ms} ms after the return`);
    expect(ms).toBeLessThan(1500);
  });
});
