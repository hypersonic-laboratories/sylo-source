// The service worker's link to the edge: however a pairing ends, Sylo's work in this Chrome ends first (the debugger lets go, its tabs close), and
// only then does the link, the key and the pairing go; a close the edge means to be retried keeps all of it.
import type { SyloCrypto } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { desiredFrame } from "@sylo/protocol/box/desired";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Calls } from "../../browser/src/broker/calls.ts";
import { forgetLink, type Link, type LinkStore } from "../src/link.ts";
import { LinkRunner, startLink } from "../src/link-run.ts";
import { type OwnAddress, ownAddresses, type PairBuild, pairBuild } from "../src/pair-build.ts";
import type { PairHost } from "../src/pair-host.ts";
import type { LinkWriter } from "../src/view-wire.ts";

const NOW = Date.UTC(2026, 9, 22, 12, 0, 0);
const ACCOUNT = new Uint8Array(32).fill(1);
const GRANT = new Uint8Array(32).fill(2);
const HEAD = new Uint8Array(32).fill(5);
const ACTIVATION = new Uint8Array(32).fill(6);
const CHALLENGE = new Uint8Array(32).fill(7);
/** The id the Sylo app keeps for the account: 16 bytes. */
const MACHINE = encodeBase64url(new Uint8Array(16).fill(8));

class FakeSocket {
  static readonly instances: FakeSocket[] = [];
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  /** What the socket has taken and not sent on. */
  bufferedAmount = 0;
  readonly sent: string[] = [];
  closedWith: number | undefined;
  readonly #listeners = new Map<string, ((event: never) => void)[]>();

  readonly url: string;
  readonly protocols: string[];

  constructor(url: string, protocols: string[]) {
    this.url = url;
    this.protocols = protocols;
    FakeSocket.instances.push(this);
  }

  addEventListener(type: string, listener: (event: never) => void): void {
    this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener]);
  }

  send(text: string): void {
    this.sent.push(text);
  }

  close(code?: number): void {
    this.closedWith = code;
    this.readyState = 3;
  }

  open(): void {
    this.readyState = 1;
    this.#emit("open", {});
  }

  say(text: string): void {
    this.#emit("message", { data: text });
  }

  shut(code: number, reason = ""): void {
    this.readyState = 3;
    this.#emit("close", { code, reason });
  }

  #emit(type: string, event: unknown): void {
    for (const listener of this.#listeners.get(type) ?? []) {
      listener(event as never);
    }
  }
}

/** A core that decodes what the pairing kept as what it is, and makes a proof; the real core's checks are the app's and the edge's tests. */
const core = {
  decodeObject: (type: string) => {
    if (type === "bundle") {
      return { ok: true, id: HEAD, object: { type: "bundle" } };
    }
    if (type === "intent") {
      return { ok: true, id: GRANT, object: { account: ACCOUNT, bundle: HEAD } };
    }
    return { ok: true, id: ACTIVATION, object: {} };
  },
  prepareHands: () => ({ ok: true, body: new Uint8Array(1), message: new Uint8Array(1) }),
  finishHands: () => ({ ok: true, proof: new Uint8Array([1, 2, 3]) }),
} as unknown as SyloCrypto;

const WELCOME = JSON.stringify({ v: 1, type: "box_welcome", activation: encodeBase64url(ACTIVATION), challenge: encodeBase64url(CHALLENGE) });
const WELCOME_WITH_MACHINE = JSON.stringify({
  v: 1,
  type: "box_welcome",
  activation: encodeBase64url(ACTIVATION),
  challenge: encodeBase64url(CHALLENGE),
  machine: true,
});

const WELCOME_WITH_VIEWS = JSON.stringify({ ...JSON.parse(WELCOME_WITH_MACHINE), views: true });

const paired = (exp = NOW + 604_800_000): Link => ({
  edge: "wss://edge.example.com/box",
  token: "token",
  hostId: encodeBase64url(GRANT),
  grant: encodeBase64url(new Uint8Array([4, 4])),
  label: "Work Mac",
  exp,
});

/** The build these tests run as, unless one says another: its edge is the one `paired` names. */
const OWN: readonly OwnAddress[] = [{ edge: paired().edge, api: "https://api.example.com" }];

interface Setup {
  readonly runner: LinkRunner;
  readonly events: string[];
  readonly items: Map<string, unknown>;
  readonly socket: () => FakeSocket;
  readonly resumed: () => number;
  /** What the sealed view's end of the link was told: a chunk it received, a way to write given (`link`) or taken away (`unlink`), or the connection closing (`suspend`). */
  readonly views: string[];
  /** The views and the windows the extension had when each state arrived, as each application was told them. */
  readonly seen: { readonly views: (readonly string[] | undefined)[]; readonly windows: (readonly string[] | undefined)[] };
  /** Whether each way to write the views were given said the edge reads a view's end (`Welcome.sync`). */
  readonly ends: boolean[];
  /** The ways to write the views were given. */
  readonly writers: LinkWriter[];
  /** The store the runner was given: a test may swap one of its calls to hold it at an await. */
  readonly store: LinkStore;
  readonly pair: PairHost;
  /** A pairing of this build keeps its login, as `PairHost.#keep` does: it says so (`keeps`), then writes the link, the pin and the account. */
  keep(link: Link): void;
}

/** Every runner a test made: each is ended after the test, so no timer of one test's runner (a retry waits a real two seconds) opens a socket in another's. */
const runners: LinkRunner[] = [];

function setup(
  options: {
    readonly link?: Link;
    readonly head?: boolean;
    /** false: the key store answers it holds no key; "unreadable": the key store fails to open just now. */
    readonly key?: false | "unreadable";
    readonly machine?: (account: string) => Promise<string | undefined>;
    readonly clock?: { now: number };
    /** false: the extension holds no view (the default is one held). */
    readonly held?: boolean;
    /** The names of the windows the driver has (none: the runner is given no way to list them). */
    readonly windows?: string[];
    /** The views the extension keeps, asked each time (overrides `held`). */
    readonly kept?: () => string[];
    /** The names of the windows the driver has, asked each time (overrides `windows`). */
    readonly windowsNow?: () => string[];
    /** Holds each application of the views' desired state at an await until it resolves. */
    readonly slowApply?: () => Promise<void>;
    readonly awake?: () => void;
    readonly connected?: () => void;
    readonly random?: () => number;
    readonly config?: (frame: string) => void;
    /** This build's own edges and backends (`OWN` unless said). */
    readonly own?: readonly OwnAddress[];
    /** A development build's link file. */
    readonly devLink?: Link;
    /** Runs while Sylo's work in Chrome is being ended, and while the key is being dropped. */
    readonly endAll?: () => void;
    readonly dropKey?: () => void;
  } = {},
): Setup {
  const events: string[] = [];
  const views: string[] = [];
  const seenViews: (readonly string[] | undefined)[] = [];
  const seenWindows: (readonly string[] | undefined)[] = [];
  const told: boolean[] = [];
  const writers: LinkWriter[] = [];
  let resumed = 0;
  const items = new Map<string, unknown>([
    ["link", options.link ?? paired()],
    ["pairing.account", encodeBase64url(ACCOUNT)],
  ]);
  if (options.head !== false) {
    items.set("pairing.head", encodeBase64url(new Uint8Array([9, 9])));
  }
  items.set("sites", ["shop.example.com"]);
  items.set("linkSeen", { hostId: "old", at: NOW });
  const store: LinkStore = {
    get: async (keys) => Object.fromEntries(keys.map((key) => [key, items.get(key)])),
    set: async (values) => {
      for (const [key, value] of Object.entries(values)) {
        items.set(key, value);
      }
    },
    remove: async (keys) => {
      events.push("remove");
      for (const key of keys) {
        items.delete(key);
      }
    },
  };
  let keeps = 0;
  const pair = {
    adopt: vi.fn(),
    connection: vi.fn(),
    undoable: vi.fn(),
    leaving: vi.fn(),
    forgetLocal: vi.fn(),
    keeps: () => keeps,
    dropKey: async () => {
      events.push("dropKey");
      options.dropKey?.();
    },
    sessionKey: async () => {
      if (options.key === "unreadable") {
        throw new Error("couldn't open the browser's key store");
      }
      return options.key === false ? undefined : { publicKey: new Uint8Array(65), sign: async () => new Uint8Array(64) };
    },
  } as unknown as PairHost;
  const calls = { opened: () => 1, closed: () => undefined, receive: () => undefined } as unknown as Calls;
  const windowsOf = options.windowsNow ?? (options.windows === undefined ? undefined : () => options.windows as string[]);
  const runner = new LinkRunner({
    calls: () => calls,
    start: "AAAAAAAAAAAAAAAAAAAAAA",
    store,
    own: options.own ?? OWN,
    pair,
    crypto: async () => core,
    devLink: async () => options.devLink,
    stopCall: () => void events.push("stopCall"),
    endAll: async () => {
      events.push("endAll");
      options.endAll?.();
    },
    resume: () => {
      resumed += 1;
    },
    views: {
      receive: (text) => void views.push(`receive ${text.slice(0, 40)}`),
      link: (send, ends) => {
        views.push(send === undefined ? "unlink" : "link");
        if (send !== undefined) {
          told.push(ends === true);
          writers.push(send);
        }
      },
      suspend: () => void views.push("suspend"),
      kept: () => options.kept?.() ?? (options.held === false ? [] : ["c-held"]),
      admitted: () => void views.push("admitted"),
      apply: async (listed: readonly { id: string; holder: string; shape?: string }[], seen?: readonly string[]) => {
        views.push(`apply ${listed.map((each) => `${each.id}:${each.holder}${each.shape === undefined ? "" : `:${each.shape}`}`).join(",")}`);
        seenViews.push(seen);
        await options.slowApply?.();
      },
    },
    applyWindows: (names: readonly string[], seen?: readonly string[]) => {
      views.push(`applyWindows ${names.join(",")}`);
      seenWindows.push(seen);
    },
    applyAsking: (names: readonly string[] | undefined) => void views.push(`ask ${names === undefined ? "keep" : names.join(",")}`),
    log: () => undefined,
    ...(windowsOf === undefined ? {} : { windows: windowsOf }),
    ...(options.config === undefined ? {} : { config: options.config }),
    ...(options.awake === undefined ? {} : { awake: options.awake }),
    ...(options.connected === undefined ? {} : { connected: options.connected }),
    ...(options.machine === undefined ? {} : { machine: options.machine }),
    now: () => options.clock?.now ?? NOW,
    random: options.random ?? (() => 0.5),
  });
  runners.push(runner);
  return {
    runner,
    events,
    items,
    socket: () => FakeSocket.instances.at(-1) as FakeSocket,
    resumed: () => resumed,
    views,
    seen: { views: seenViews, windows: seenWindows },
    ends: told,
    writers,
    store,
    pair,
    keep: (link) => {
      keeps += 1;
      items.set("link", link);
      items.set("pairing.head", encodeBase64url(new Uint8Array([7, 7])));
      items.set("pairing.account", encodeBase64url(ACCOUNT));
    },
  };
}

const admitted = async (s: Setup): Promise<FakeSocket> => {
  s.runner.connect();
  await vi.waitFor(() => expect(FakeSocket.instances.length).toBeGreaterThan(0));
  s.socket().open();
  return s.socket();
};

/**
 * What must hold however the pairing ended: the running call stopped first, the stored link went before any tab closed, Sylo's work ended once, and the
 * key, the head and the leftovers of the old allowed sites went.
 */
function ended(s: Setup): void {
  expect(s.events[0]).toBe("stopCall");
  expect(s.events.indexOf("remove")).toBeGreaterThan(0);
  expect(s.events.indexOf("remove")).toBeLessThan(s.events.indexOf("endAll"));
  expect(s.events.filter((event) => event === "endAll")).toHaveLength(1);
  expect(s.events).toContain("dropKey");
  expect(s.items.has("link")).toBe(false);
  expect(s.items.has("pairing.head")).toBe(false);
  expect(s.items.has("sites")).toBe(false);
  expect(s.items.has("linkSeen")).toBe(false);
}

/** What a Disconnect leaves once it stands: Sylo's work ended, the key dropped and nothing of the pairing kept. */
function gone(s: Setup): void {
  expect(s.events).toContain("endAll");
  expect(s.events).toContain("dropKey");
  expect(s.items.has("link")).toBe(false);
  expect(s.items.has("link.held")).toBe(false);
  expect(s.items.has("pairing.head")).toBe(false);
}

beforeEach(() => {
  FakeSocket.instances.length = 0;
  vi.stubGlobal("WebSocket", FakeSocket);
});

afterEach(async () => {
  await Promise.all(runners.splice(0).map((runner) => runner.end("test over")));
  vi.unstubAllGlobals();
});

describe("a link that ends", () => {
  it("ends Sylo's work in Chrome first when the edge says box_end", async () => {
    const s = setup();
    const socket = await admitted(s);
    socket.say('{"v":1,"type":"box_end","reason":"cancelled"}');
    await vi.waitFor(() => ended(s));
  });

  it("hands the edge's admission, and no other frame, to the settings it may carry", async () => {
    const frames: string[] = [];
    const s = setup({ config: (frame) => void frames.push(frame) });
    const socket = await admitted(s);
    socket.say('{"v":1,"type":"box_welcome","challenge":"x"}');
    socket.say('{"v":1,"type":"box_open","box":"b"}');
    expect(frames).toEqual([]);
    const admission = '{"v":1,"type":"box_admitted","exp":1,"config":{"group":{"title":"Hello"}}}';
    socket.say(admission);
    expect(frames).toEqual([admission]);
  });

  it("ends Sylo's work in Chrome first when the edge says host_end", async () => {
    const s = setup();
    const socket = await admitted(s);
    socket.say('{"v":1,"type":"host_end","reason":"unlinked"}');
    await vi.waitFor(() => ended(s));
  });

  it("tells the edge the person declined this Chrome when they cancel or close Chrome's bar, keeps the pairing and the connection, and lets the debugger attach again only once the edge says the tasks went", async () => {
    const s = setup();
    const socket = await admitted(s);
    socket.say('{"v":1,"type":"box_admitted","exp":1}');
    const resumedBefore = s.resumed();
    const stopsBefore = s.events.filter((event) => event === "stopCall").length;
    s.runner.cancelled();
    expect(socket.sent).toContain('{"v":1,"type":"box_declined"}');
    // The running call is stopped at once: nothing of it reaches this Chrome after the Cancel.
    expect(s.events.filter((event) => event === "stopCall")).toHaveLength(stopsBefore + 1);
    // The connection stays: no close, no new one, and nothing of the pairing goes.
    expect(socket.closedWith).toBeUndefined();
    expect(FakeSocket.instances).toHaveLength(1);
    expect(s.events).not.toContain("remove");
    expect(s.events).not.toContain("dropKey");
    expect(s.items.get("link")).toEqual(paired());
    expect(s.items.has("link.ended")).toBe(false);
    // Nothing attaches again until the edge has moved the tasks off this Chrome.
    expect(s.resumed()).toBe(resumedBefore);
    socket.say('{"v":1,"type":"box_declined"}');
    expect(s.resumed()).toBe(resumedBefore + 1);
  });

  it("sends nothing when the person cancels with no admitted connection: no task works here to move", async () => {
    const s = setup();
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    s.socket().open();
    s.runner.cancelled();
    expect(s.socket().sent.filter((text) => text.includes("box_declined"))).toEqual([]);
    expect(s.items.has("link")).toBe(true);
  });

  it("ends Sylo's work in Chrome first when the grant has run out by this computer's clock", async () => {
    const s = setup({ link: paired(NOW - 1) });
    s.runner.connect();
    await vi.waitFor(() => ended(s));
    expect(FakeSocket.instances).toHaveLength(0);
  });

  it("cuts the link at once when the person disconnects, telling the edge nothing yet, and keeps the pairing and a marker for an Undo", async () => {
    const s = setup();
    const socket = await admitted(s);
    await s.runner.disconnect();
    // The edge ends a grant the moment it hears the leave, and could not take it back: it hears nothing inside the window.
    expect(socket.sent).not.toContain('{"v":1,"type":"box_leave"}');
    expect(socket.closedWith).toBe(1000);
    expect(s.events).toContain("endAll");
    expect(s.pair.undoable).toHaveBeenLastCalledWith(NOW + 10_000);
    // Nothing is deleted yet: the grant, the key and the link wait for the Undo, and the marker says whose leave is owed.
    expect(s.items.has("link")).toBe(true);
    expect(s.items.has("pairing.head")).toBe(true);
    expect(s.items.get("link.held")).toEqual({ at: NOW, id: `${encodeBase64url(GRANT)}|${paired().grant}` });
    expect(s.events).not.toContain("dropKey");
  });

  it("holds a second press that comes while the first reads the link", async () => {
    const s = setup();
    await admitted(s);
    await Promise.all([s.runner.disconnect(), s.runner.disconnect()]);
    expect(s.events.filter((event) => event === "endAll")).toHaveLength(1);
  });

  /** Lets every pending step of a try run (the token, the link reads), so a connection that was going to open has opened. */
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 50));

  it("opens no connection for a wake in the same tick as the press, before the marker is written", async () => {
    const s = setup();
    await admitted(s);
    expect(FakeSocket.instances).toHaveLength(1);
    const press = s.runner.disconnect();
    await s.runner.ensure();
    await press;
    await settle();
    expect(FakeSocket.instances).toHaveLength(1);
    expect(s.items.has("link.held")).toBe(true);
  });

  it("opens no connection for a wake that began before the press and was still reading when it came", async () => {
    const s = setup();
    await admitted(s);
    const wake = s.runner.ensure();
    const press = s.runner.disconnect();
    await Promise.all([wake, press]);
    await settle();
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("opens no connection for a wake whose read of the link the press overtook", async () => {
    // A Chrome that is up but has no connection yet.
    const s = setup();
    // The wake has found no marker and asks for the link; storage is slow to answer it while the press comes.
    const read = s.store.get;
    let release: (() => void) | undefined;
    let slow = true;
    s.store.get = async (keys) => {
      if (slow && keys.includes("link") && !keys.includes("link.held")) {
        slow = false;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return read(keys);
    };
    const wake = s.runner.ensure();
    await vi.waitFor(() => expect(release).toBeDefined());
    await s.runner.disconnect();
    release?.();
    await wake;
    await settle();
    expect(FakeSocket.instances).toHaveLength(0);
  });

  it("opens no connection for a connect in the same tick as the press, and does not clear the press", async () => {
    const s = setup();
    await admitted(s);
    const press = s.runner.disconnect();
    s.runner.connect();
    await press;
    await vi.waitFor(() => expect(s.pair.undoable).toHaveBeenLastCalledWith(NOW + 10_000));
    await settle();
    expect(FakeSocket.instances).toHaveLength(1);
    expect(s.items.has("link.held")).toBe(true);
  });

  it("does not tell the edge a pairing made inside the window is leaving, though no change was announced before the timer fired", async () => {
    vi.useFakeTimers();
    try {
      const clock = { now: NOW };
      const s = setup({ clock });
      await admitted(s);
      await s.runner.disconnect();
      const fresh: Link = { ...paired(), hostId: encodeBase64url(new Uint8Array(32).fill(9)), grant: encodeBase64url(new Uint8Array([7, 7])) };
      s.items.set("link", fresh);
      clock.now += 10_000;
      await vi.advanceTimersByTimeAsync(10_000);
      // No leave was opened for the old pairing, and the new one is neither deleted nor signed out.
      expect(FakeSocket.instances).toHaveLength(1);
      expect(s.items.get("link")).toEqual(fresh);
      expect(s.items.has("link.held")).toBe(false);
      expect(s.events).not.toContain("dropKey");
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves a pairing made while the edge was being told alone", async () => {
    vi.useFakeTimers();
    try {
      const clock = { now: NOW };
      const s = setup({ clock });
      await admitted(s);
      await s.runner.disconnect();
      clock.now += 10_000;
      await vi.advanceTimersByTimeAsync(10_000);
      const leave = await edgeHearsLeave(s, false);
      const fresh: Link = { ...paired(), hostId: encodeBase64url(new Uint8Array(32).fill(9)), grant: encodeBase64url(new Uint8Array([7, 7])) };
      s.items.set("link", fresh);
      leave.shut(1000, "left");
      await vi.waitFor(() => expect(s.items.has("link.held")).toBe(false));
      expect(s.items.get("link")).toEqual(fresh);
      expect(s.events).not.toContain("dropKey");
    } finally {
      vi.useRealTimers();
    }
  });

  it("connects again on Undo, with the pairing it kept, and opens no leave", async () => {
    const clock = { now: NOW };
    const s = setup({ clock });
    await admitted(s);
    await s.runner.disconnect();
    clock.now += 500;
    const before = FakeSocket.instances.length;
    await s.runner.undo();
    await vi.waitFor(() => expect(FakeSocket.instances.length).toBe(before + 1));
    expect(s.pair.undoable).toHaveBeenLastCalledWith(undefined);
    expect(s.items.has("link")).toBe(true);
    expect(s.items.has("link.held")).toBe(false);
    expect(s.socket().sent).not.toContain('{"v":1,"type":"box_leave"}');
  });

  it("ignores an Undo tapped right after the press, as a double tap on the button that Undo took the place of", async () => {
    const clock = { now: NOW };
    const s = setup({ clock });
    await admitted(s);
    await s.runner.disconnect();
    const before = FakeSocket.instances.length;
    clock.now += 299;
    await s.runner.undo();
    expect(FakeSocket.instances.length).toBe(before);
    expect(s.items.has("link.held")).toBe(true);
    clock.now += 1;
    await s.runner.undo();
    await vi.waitFor(() => expect(FakeSocket.instances.length).toBe(before + 1));
  });

  /** Plays the edge on the socket a leave opened: its welcome, the admission and the close that follows the leave. */
  const edgeHearsLeave = async (s: Setup, closes = true, sockets = 2): Promise<FakeSocket> => {
    await vi.waitFor(() => expect(FakeSocket.instances.length).toBe(sockets));
    const leave = s.socket();
    leave.open();
    leave.say(WELCOME);
    await vi.waitFor(() => expect(leave.sent.some((text) => text.includes('"box_admit"'))).toBe(true));
    leave.say('{"v":1,"type":"box_admitted","exp":1}');
    await vi.waitFor(() => expect(leave.sent).toContain('{"v":1,"type":"box_leave"}'));
    if (closes) {
      leave.shut(1000, "left");
    }
    return leave;
  };

  it("tells the edge it is leaving when the Undo time passes, and then deletes the grant, the key and the link", async () => {
    vi.useFakeTimers();
    try {
      const clock = { now: NOW };
      const s = setup({ clock });
      await admitted(s);
      await s.runner.disconnect();
      await vi.advanceTimersByTimeAsync(9_999);
      expect(s.items.has("link")).toBe(true);
      expect(FakeSocket.instances).toHaveLength(1);
      clock.now += 10_000;
      await vi.advanceTimersByTimeAsync(1);
      // The pairing is kept until the edge has heard: nothing is deleted before the leave arrives.
      const leave = await edgeHearsLeave(s, false);
      expect(s.items.has("link")).toBe(true);
      expect(s.events).not.toContain("dropKey");
      leave.shut(1000, "left");
      await vi.waitFor(() => expect(s.events).toContain("dropKey"));
      expect(s.items.has("link")).toBe(false);
      expect(s.items.has("pairing.head")).toBe(false);
      expect(s.items.has("link.held")).toBe(false);
      await s.runner.undo();
      expect(FakeSocket.instances).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  /** A store that fails to write the Disconnect's marker (quota, a storage error) and writes everything else. */
  const failMarker = (s: Setup): void => {
    const write = s.store.set;
    s.store.set = async (values) => {
      if ("link.held" in values) {
        throw new Error("QUOTA_BYTES");
      }
      return write(values);
    };
  };

  it("completes the leave at once when the marker can't be written, with no Undo, and the link does not come back after the window", async () => {
    vi.useFakeTimers();
    try {
      const clock = { now: NOW };
      const s = setup({ clock });
      const first = await admitted(s);
      const close = vi.spyOn(first, "close");
      failMarker(s);
      await s.runner.disconnect();
      // No Undo is offered: nothing could keep the window through a stopped worker.
      expect(s.pair.undoable).not.toHaveBeenCalledWith(expect.any(Number));
      expect(close).toHaveBeenCalledTimes(1);
      await s.runner.undo();
      await edgeHearsLeave(s, true, 2);
      await vi.waitFor(() => gone(s));
      expect(s.items.has("link.held")).toBe(false);
      expect(s.pair.leaving).toHaveBeenLastCalledWith(false);
      // The window's end, and a wake after it: the Disconnect stands.
      clock.now += 11_000;
      await vi.advanceTimersByTimeAsync(11_000);
      await s.runner.ensure();
      await vi.advanceTimersByTimeAsync(0);
      expect(FakeSocket.instances).toHaveLength(2);
      expect(close).toHaveBeenCalledTimes(1);
      expect(s.items.has("link")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens no connection for a wake while the leave of a press with no marker is on its way", async () => {
    vi.useFakeTimers();
    try {
      const s = setup({ clock: { now: NOW } });
      await admitted(s);
      failMarker(s);
      await s.runner.disconnect();
      await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(2));
      await s.runner.ensure();
      await vi.advanceTimersByTimeAsync(100);
      expect(FakeSocket.instances).toHaveLength(2);
      await edgeHearsLeave(s, true, 2);
      await vi.waitFor(() => gone(s));
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens no connection for a wake right after a press whose marker can't be written, before its leave has started", async () => {
    vi.useFakeTimers();
    try {
      const s = setup({ clock: { now: NOW } });
      await admitted(s);
      failMarker(s);
      await s.runner.disconnect();
      // No wait between the press and the wake: the leave has not read the link yet.
      await s.runner.ensure();
      await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(2));
      await vi.advanceTimersByTimeAsync(100);
      expect(FakeSocket.instances).toHaveLength(2);
      await edgeHearsLeave(s, true, 2);
      await vi.waitFor(() => gone(s));
    } finally {
      vi.useRealTimers();
    }
  });

  it("deletes the link after one try when the marker can't be written and the edge can't be reached, as nothing could try again", async () => {
    vi.useFakeTimers();
    try {
      const s = setup({ clock: { now: NOW } });
      await admitted(s);
      failMarker(s);
      await s.runner.disconnect();
      await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(2));
      s.socket().shut(1006);
      await vi.waitFor(() => gone(s));
      await vi.advanceTimersByTimeAsync(60_000);
      await s.runner.ensure();
      expect(FakeSocket.instances).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends the Disconnect at the window's end from the press in memory when its marker is gone from storage", async () => {
    vi.useFakeTimers();
    try {
      const clock = { now: NOW };
      const s = setup({ clock });
      const first = await admitted(s);
      const close = vi.spyOn(first, "close");
      await s.runner.disconnect();
      expect(s.items.has("link.held")).toBe(true);
      s.items.delete("link.held");
      clock.now += 10_000;
      await vi.advanceTimersByTimeAsync(10_000);
      await edgeHearsLeave(s, true, 2);
      await vi.waitFor(() => gone(s));
      await s.runner.ensure();
      await vi.advanceTimersByTimeAsync(0);
      expect(FakeSocket.instances).toHaveLength(2);
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the pairing and the marker when the edge can't be reached for the leave, and tries again", async () => {
    vi.useFakeTimers();
    try {
      const clock = { now: NOW };
      const s = setup({ clock });
      await admitted(s);
      await s.runner.disconnect();
      clock.now += 10_000;
      await vi.advanceTimersByTimeAsync(10_000);
      await vi.waitFor(() => expect(FakeSocket.instances.length).toBe(2));
      s.socket().shut(1006);
      await vi.advanceTimersByTimeAsync(0);
      expect(s.items.has("link")).toBe(true);
      expect(s.items.has("link.held")).toBe(true);
      expect(s.events).not.toContain("dropKey");
      // The popup says the Chrome is disconnecting (no Disconnect button, no Undo) for as long as the edge is yet to hear.
      expect(s.pair.leaving).toHaveBeenLastCalledWith(true);
      expect(s.pair.undoable).toHaveBeenLastCalledWith(undefined);
      // No Undo any more, though the pairing is still here.
      await s.runner.undo();
      expect(FakeSocket.instances).toHaveLength(2);
      clock.now += 2_000;
      await vi.advanceTimersByTimeAsync(2_000);
      await edgeHearsLeave(s, true, 3);
      await vi.waitFor(() => expect(s.events).toContain("dropKey"));
      expect(s.items.has("link.held")).toBe(false);
      expect(s.pair.leaving).toHaveBeenLastCalledWith(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the pairing as disconnecting when the worker starts after the window with the edge out of reach", async () => {
    const s = setup();
    s.items.set("link.held", { at: NOW - 12_000, id: `${encodeBase64url(GRANT)}|${paired().grant}` });
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    expect(s.pair.adopt).toHaveBeenCalled();
    expect(s.pair.leaving).toHaveBeenLastCalledWith(true);
  });

  it("deletes the pairing without a leave once a day has passed since the press and the edge was never reached", async () => {
    const clock = { now: NOW };
    const s = setup({ clock });
    s.items.set("link.held", { at: NOW - 24 * 3_600_000, id: `${encodeBase64url(GRANT)}|${paired().grant}` });
    s.runner.connect();
    await vi.waitFor(() => ended(s));
    expect(FakeSocket.instances).toHaveLength(0);
  });

  it("does not connect when the worker starts inside a Disconnect's time, and shows the Undo that is left", async () => {
    const s = setup();
    s.items.set("link.held", { at: NOW - 4_000, id: `${encodeBase64url(GRANT)}|${paired().grant}` });
    s.runner.connect();
    await vi.waitFor(() => expect(s.pair.undoable).toHaveBeenLastCalledWith(NOW + 6_000));
    expect(FakeSocket.instances).toHaveLength(0);
    expect(s.items.has("link")).toBe(true);
  });

  it("tells the edge at the next start when the browser was closed inside the window, and does not bring the link back", async () => {
    const clock = { now: NOW };
    const s = setup({ clock });
    s.items.set("link.held", { at: NOW - 5_000, id: `${encodeBase64url(GRANT)}|${paired().grant}` });
    await s.runner.ensure();
    expect(FakeSocket.instances).toHaveLength(0);
    expect(s.items.has("link")).toBe(true);
    const later = setup({ clock });
    later.items.set("link.held", { at: NOW - 10_000, id: `${encodeBase64url(GRANT)}|${paired().grant}` });
    later.runner.connect();
    await edgeHearsLeave(later, true, 1);
    await vi.waitFor(() => ended(later));
  });

  it("leaves a pairing made inside the window alone: the Disconnect it overtook is dropped, and the new link connects", async () => {
    vi.useFakeTimers();
    try {
      const clock = { now: NOW };
      const s = setup({ clock });
      await admitted(s);
      await s.runner.disconnect();
      const fresh: Link = { ...paired(), hostId: encodeBase64url(new Uint8Array(32).fill(9)), grant: encodeBase64url(new Uint8Array([7, 7])) };
      s.items.set("link", fresh);
      await s.runner.linkChanged(fresh);
      await vi.waitFor(() => expect(FakeSocket.instances.length).toBe(2));
      expect(s.items.has("link.held")).toBe(false);
      // The window's timer would have deleted the link: it finds the Disconnect gone.
      clock.now += 10_000;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(s.items.get("link")).toEqual(fresh);
      expect(s.events).not.toContain("dropKey");
      expect(FakeSocket.instances).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("signs the session out when the grant ends right after an Undo, as the Disconnect meant to", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(String(url));
      return new Response("{}", { status: 200 });
    });
    const clock = { now: NOW };
    const link = { ...paired(), session: encodeBase64url(new Uint8Array(32)), api: "https://api.example.com", tokenExpires: NOW + 600_000 };
    const s = setup({ clock, link });
    await admitted(s);
    await s.runner.disconnect();
    clock.now += 500;
    await s.runner.undo();
    await vi.waitFor(() => expect(FakeSocket.instances.length).toBe(2));
    s.socket().open();
    s.socket().say('{"v":1,"type":"box_end","reason":"ended"}');
    await vi.waitFor(() => expect(urls.some((url) => url.includes("sign-out") || url.includes("signout") || url.includes("signOut"))).toBe(true));
  });

  it("ends Sylo's work in Chrome first when the session key is gone", async () => {
    const s = setup({ key: false });
    const socket = await admitted(s);
    socket.say(WELCOME);
    await vi.waitFor(() => ended(s));
  });

  it("tells the edge the key is gone before it forgets the pairing, so the edge marks this Chrome lost and not offline", async () => {
    const s = setup({ key: false });
    const socket = await admitted(s);
    socket.say(WELCOME);
    await vi.waitFor(() => ended(s));
    const lost = socket.sent.filter((text) => text.includes("box_lost"));
    expect(lost.map((text) => JSON.parse(text))).toEqual([{ v: 1, type: "box_lost", hostId: expect.any(String), reason: "key_gone" }]);
    expect(socket.sent.filter((text) => text.includes("box_admit"))).toEqual([]);
    expect(s.items.has("link")).toBe(false);
  });

  it("tells the edge nothing of a key store that can't be read just now", async () => {
    const s = setup({ key: "unreadable" });
    const socket = await admitted(s);
    socket.say(WELCOME);
    await vi.waitFor(() => expect(socket.closedWith).toBe(1000));
    expect(socket.sent.filter((text) => text.includes("box_lost"))).toEqual([]);
  });

  it("keeps the pairing and its key when the key store can't be read just now, and tries again", async () => {
    const s = setup({ key: "unreadable" });
    const socket = await admitted(s);
    socket.say(WELCOME);
    // The connection closes to be tried again; nothing of the pairing goes.
    await vi.waitFor(() => expect(socket.closedWith).toBe(1000));
    expect(socket.sent.filter((text) => text.includes("box_admit"))).toEqual([]);
    expect(s.events).toEqual([]);
    expect(s.items.has("link")).toBe(true);
    expect(s.items.has("pairing.head")).toBe(true);
    expect(s.items.has("link.ended")).toBe(false);
  });

  it("keeps the pairing when the pinned head can't be read just now, and tries again", async () => {
    const s = setup();
    const read = s.store.get;
    s.store.get = async (keys) => (keys.includes("pairing.head") ? Promise.reject(new Error("storage is busy")) : read(keys));
    const socket = await admitted(s);
    socket.say(WELCOME);
    await vi.waitFor(() => expect(socket.closedWith).toBe(1000));
    s.store.get = read;
    expect(s.events).toEqual([]);
    expect(s.items.has("link")).toBe(true);
    expect(s.items.has("pairing.head")).toBe(true);
    expect(s.items.has("link.ended")).toBe(false);
  });

  it("ends Sylo's work in Chrome first when the backend no longer takes the session", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401 }));
    const s = setup({ link: { ...paired(), session: encodeBase64url(new Uint8Array(32)), api: "https://api.example.com", tokenExpires: NOW - 1 } });
    s.runner.connect();
    await vi.waitFor(() => ended(s));
    expect(FakeSocket.instances).toHaveLength(0);
  });

  it("ends the pairing, never proving anything, when the pinned head is gone", async () => {
    const s = setup({ head: false });
    const socket = await admitted(s);
    socket.say(WELCOME);
    await vi.waitFor(() => ended(s));
    expect(socket.sent.filter((text) => text.includes("box_admit"))).toEqual([]);
  });

  it("keeps the pairing, the key and Sylo's tabs when the connection drops or the edge says to try again", async () => {
    const s = setup();
    const socket = await admitted(s);
    for (const code of [1006, 1013]) {
      socket.shut(code);
    }
    expect(s.events).toEqual([]);
    expect(s.items.has("link")).toBe(true);
  });

  it("refuses a grant that names an end beyond the longest a grant lasts, forgetting the pairing without connecting", async () => {
    const s = setup({ link: paired(NOW + 3650 * 86_400_000 + 6 * 60_000) });
    s.runner.connect();
    await vi.waitFor(() => ended(s));
    expect(FakeSocket.instances).toHaveLength(0);
  });

  it("connects on a grant that lasts months or years, not only a week", async () => {
    for (const days of [8, 40, 400, 3000]) {
      FakeSocket.instances.length = 0;
      const s = setup({ link: paired(NOW + days * 86_400_000) });
      s.runner.connect();
      await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
      expect(s.events).toEqual([]);
      expect(s.items.has("link")).toBe(true);
    }
  });

  it("stays connected however long it has sat idle, until the person ends it", async () => {
    const clock = { now: NOW };
    const s = setup({ link: paired(NOW + 3000 * 86_400_000), clock });
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    clock.now = NOW + 800 * 86_400_000;
    await s.runner.linkChanged({ ...paired(NOW + 3000 * 86_400_000), token: "renewed", tokenExpires: clock.now + 900_000 });
    expect(s.events).toEqual([]);
    expect(s.items.has("link")).toBe(true);
  });

  it("forgets the old per-site list and first-seen record along with the link", async () => {
    const store = new Map<string, unknown>([
      ["link", paired()],
      ["sites", ["shop.example.com"]],
      ["linkSeen", { hostId: "old", at: NOW }],
    ]);
    const kept: LinkStore = {
      get: async (keys) => Object.fromEntries(keys.map((key) => [key, store.get(key)])),
      set: async (values) => {
        for (const [key, value] of Object.entries(values)) {
          store.set(key, value);
        }
      },
      remove: async (keys) => {
        for (const key of keys) {
          store.delete(key);
        }
      },
    };
    await forgetLink(kept);
    expect(store.has("link")).toBe(false);
    expect(store.has("sites")).toBe(false);
    expect(store.has("linkSeen")).toBe(false);
  });

  it("proves the grant to a welcome when the pin holds", async () => {
    const s = setup();
    const socket = await admitted(s);
    socket.say(WELCOME);
    await vi.waitFor(() => expect(socket.sent.some((text) => text.includes('"box_admit"') && text.includes('"proof"'))).toBe(true));
    expect(s.events).toEqual([]);
  });

  // Which computer this is (the client protocol, rule 825): said in the admission only when the edge's welcome says it reads one.
  describe("which computer this is", () => {
    const admitOf = (socket: FakeSocket): Record<string, unknown> => {
      const text = socket.sent.find((sent) => sent.includes('"box_admit"'));
      return text === undefined ? {} : (JSON.parse(text) as Record<string, unknown>);
    };

    it("says the Sylo app's id for the paired account to an edge that reads it, and asks only that", async () => {
      const asked: string[] = [];
      const s = setup({
        machine: async (account) => {
          asked.push(account);
          return MACHINE;
        },
      });
      const socket = await admitted(s);
      socket.say(WELCOME_WITH_MACHINE);
      await vi.waitFor(() => expect(admitOf(socket).proof).toBeTypeOf("string"));
      expect(admitOf(socket).machine).toBe(MACHINE);
      expect(asked).toEqual([encodeBase64url(ACCOUNT)]);
    });

    it("never asks, and never says one, to an edge that does not say it reads one", async () => {
      const machine = vi.fn(async () => MACHINE);
      for (const welcome of [WELCOME, JSON.stringify({ ...JSON.parse(WELCOME_WITH_MACHINE), machine: "yes" })]) {
        FakeSocket.instances.length = 0;
        const s = setup({ machine });
        const socket = await admitted(s);
        socket.say(welcome);
        await vi.waitFor(() => expect(admitOf(socket).proof).toBeTypeOf("string"));
        expect(Object.keys(admitOf(socket))).not.toContain("machine");
      }
      expect(machine).not.toHaveBeenCalled();
    });

    it("is admitted without one when the app gives none", async () => {
      const s = setup({ machine: async () => undefined });
      const socket = await admitted(s);
      socket.say(WELCOME_WITH_MACHINE);
      await vi.waitFor(() => expect(admitOf(socket).proof).toBeTypeOf("string"));
      expect(Object.keys(admitOf(socket))).not.toContain("machine");
    });

    it("says none when the extension was built with no way to ask", async () => {
      const s = setup();
      const socket = await admitted(s);
      socket.say(WELCOME_WITH_MACHINE);
      await vi.waitFor(() => expect(admitOf(socket).proof).toBeTypeOf("string"));
      expect(Object.keys(admitOf(socket))).not.toContain("machine");
    });
  });
});

const BOX_OPEN = '{"v":1,"type":"box_open"}';
const BOX_ADMITTED = '{"v":1,"type":"box_admitted","exp":1}';
const VIEW_MSG = '{"v":1,"type":"view_msg","start":"AAAAAAAAAAAAAAAAAAAAAA","chunk":"x"}';

describe("the sealed view's end of the link", () => {
  it("is given a way to write once the box opens, is handed the view's chunks and not the box's, and is paused when the connection closes", async () => {
    const s = setup();
    const socket = await admitted(s);
    socket.readyState = 1;
    // (the edge said in its welcome that it keeps the views of a link that dropped)
    socket.say(WELCOME_WITH_VIEWS);
    await vi.waitFor(() => expect(socket.sent.some((text) => text.includes('"box_admit"'))).toBe(true));
    s.views.length = 0;
    socket.say(BOX_OPEN);
    expect(s.views).toEqual(["link"]);
    socket.say(VIEW_MSG);
    expect(s.views).toEqual(["link", `receive ${VIEW_MSG.slice(0, 40)}`]);
    // a connection that only closed pauses the views; it does not end them
    socket.shut(1006);
    expect(s.views.at(-1)).toBe("suspend");
    expect(s.views).not.toContain("unlink");
  });

  it("tells the views how much the connection has taken that it has not sent on, so the pictures wait for a slow uplink", async () => {
    const s = setup();
    const socket = await admitted(s);
    socket.readyState = 1;
    socket.say(WELCOME_WITH_VIEWS);
    await vi.waitFor(() => expect(socket.sent.some((text) => text.includes('"box_admit"'))).toBe(true));
    socket.say(BOX_OPEN);
    const write = s.writers.at(-1);
    expect(write?.backlog?.()).toBe(0);
    socket.bufferedAmount = 300_000;
    expect(write?.backlog?.()).toBe(300_000);
  });

  // The review's M1 on the extension's side of the link: the edge ends or forgets a view while the Chrome is away, and has to be told which ones the extension
  // kept; and an edge that does not keep views must not leave the extension waiting for ones it ended.
  it("lists the views it holds in its answer to an edge that keeps the views of a link that dropped, and to no other", async () => {
    const admitOf = (link: FakeSocket): Record<string, unknown> =>
      JSON.parse(link.sent.find((sent) => sent.includes('"box_admit"')) ?? "{}") as Record<string, unknown>;
    const s = setup();
    const socket = await admitted(s);
    socket.say(WELCOME_WITH_VIEWS);
    await vi.waitFor(() => expect(admitOf(socket).proof).toBeTypeOf("string"));
    expect(admitOf(socket).views).toEqual(["c-held"]);
    FakeSocket.instances.length = 0;
    const older = setup();
    const other = await admitted(older);
    other.say(WELCOME_WITH_MACHINE);
    await vi.waitFor(() => expect(admitOf(other).proof).toBeTypeOf("string"));
    expect(Object.keys(admitOf(other))).not.toContain("views");
  });

  it("ends its views when the connection closes if the edge did not say it keeps them, as the edge ends its own", async () => {
    const s = setup();
    const socket = await admitted(s);
    socket.readyState = 1;
    socket.say(WELCOME_WITH_MACHINE);
    await vi.waitFor(() => expect(socket.sent.some((text) => text.includes('"box_admit"'))).toBe(true));
    s.views.length = 0;
    socket.shut(1006);
    expect(s.views).toContain("unlink");
    expect(s.views).not.toContain("suspend");
  });

  it("is told when the edge admits the link, so the account's newest head is read ahead of any view, and not before", async () => {
    const s = setup();
    const socket = await admitted(s);
    s.views.length = 0;
    // Connected and open, but not admitted by the edge yet: nothing is read.
    expect(s.views).toEqual([]);
    socket.say(BOX_ADMITTED);
    // a way to write comes with the admission (a view kept through a drop is served again before the edge's box opens), then the heads are read
    expect(s.views).toEqual(["link", "admitted"]);
  });

  it("is taken away with the link, ahead of the socket's own close", async () => {
    const s = setup();
    const socket = await admitted(s);
    socket.say(BOX_OPEN);
    s.views.length = 0;
    socket.say('{"v":1,"type":"box_end","reason":"cancelled"}');
    await vi.waitFor(() => ended(s));
    expect(s.views[0]).toBe("unlink");
  });
});

describe("a link that was working comes back at once", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("tries again within half a second of the close of an admitted link that stood a while, then by the doubling wait when it does not get through", async () => {
    const clock = { now: NOW };
    const s = setup({ clock });
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    s.socket().open();
    s.socket().say(BOX_ADMITTED);
    clock.now = NOW + 60_000;
    s.socket().shut(1006);
    await vi.advanceTimersByTimeAsync(450);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(2));
    // the new connection never gets through: the next wait is the first of the doubling ones
    s.socket().open();
    s.socket().shut(1006);
    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeSocket.instances).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(3));
  });

  it("does not hurry a link that was admitted and lost again in a moment", async () => {
    const s = setup();
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    s.socket().open();
    s.socket().say(BOX_ADMITTED);
    s.socket().shut(1006);
    await vi.advanceTimersByTimeAsync(600);
    expect(FakeSocket.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1500);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(2));
  });

  it("asks the Sylo app for this computer's id once, not on every reconnect", async () => {
    const asked: string[] = [];
    const clock = { now: NOW };
    const s = setup({
      clock,
      machine: async (account) => {
        asked.push(account);
        return MACHINE;
      },
    });
    s.runner.connect();
    for (let round = 0; round < 3; round++) {
      await vi.waitFor(() => expect(FakeSocket.instances.length).toBeGreaterThan(round));
      s.socket().open();
      s.socket().say(WELCOME_WITH_MACHINE);
      await vi.waitFor(() => expect(s.socket().sent.some((sent) => sent.includes('"box_admit"'))).toBe(true));
      const text = s.socket().sent.find((sent) => sent.includes('"box_admit"')) ?? "{}";
      expect((JSON.parse(text) as Record<string, unknown>).machine).toBe(MACHINE);
      s.socket().say(BOX_ADMITTED);
      clock.now += 60_000;
      s.socket().shut(1006);
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(asked).toEqual([encodeBase64url(ACCOUNT)]);
  });
});

describe("a link made again", () => {
  it("ends the work of the old one first, keeps the link, and connects anew", async () => {
    const s = setup();
    const socket = await admitted(s);
    socket.say(BOX_OPEN);
    const before = FakeSocket.instances.length;
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances.length).toBe(before + 1));
    expect(s.events).toEqual(["stopCall", "endAll"]);
    expect(s.items.has("link")).toBe(true);
    expect(socket.closedWith).toBe(1000);
  });

  it("ends no work when the box was never opened on the old one", async () => {
    const s = setup();
    await admitted(s);
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances.length).toBe(2));
    expect(s.events).toEqual([]);
  });

  it("leaves only the newest of two quick connects standing", async () => {
    const s = setup();
    s.runner.connect();
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances.length).toBeGreaterThan(0));
    await new Promise((done) => setTimeout(done, 20));
    expect(FakeSocket.instances).toHaveLength(1);
  });
});

describe("the kept link changing in storage", () => {
  const another = (): Link => ({ ...paired(), hostId: encodeBase64url(new Uint8Array(32).fill(3)) });

  it("connects anew to a link of another pairing, ending the old one's work first", async () => {
    const s = setup();
    const socket = await admitted(s);
    socket.say(BOX_OPEN);
    await s.runner.linkChanged(another());
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(2));
    expect(s.events).toEqual(["stopCall", "endAll"]);
    expect(socket.closedWith).toBe(1000);
  });

  it("does nothing for the same pairing's renewed token, which the runner writes itself", async () => {
    const s = setup();
    const socket = await admitted(s);
    socket.say(BOX_OPEN);
    await s.runner.linkChanged({ ...paired(), token: "renewed", tokenExpires: NOW + 900_000 });
    expect(FakeSocket.instances).toHaveLength(1);
    expect(s.events).toEqual([]);
    expect(socket.closedWith).toBeUndefined();
  });

  it("ends the work and connects to nothing when the link was taken away, keeping nothing the runner had no hand in", async () => {
    const s = setup();
    const socket = await admitted(s);
    socket.say(BOX_OPEN);
    s.items.delete("link");
    await s.runner.linkChanged(undefined);
    expect(s.events).toEqual(["stopCall", "endAll"]);
    expect(socket.closedWith).toBe(1000);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("does nothing when the link goes with the runner's own forgetting of it", async () => {
    const s = setup();
    const socket = await admitted(s);
    socket.say('{"v":1,"type":"box_end","reason":"cancelled"}');
    await vi.waitFor(() => ended(s));
    const events = [...s.events];
    await s.runner.linkChanged(undefined);
    expect(s.events).toEqual(events);
  });

  it("forgets a link that names no end, has ended, or names one beyond the longest a grant lasts", async () => {
    for (const value of [{ ...paired(), exp: undefined }, paired(NOW - 1), paired(NOW + 4000 * 86_400_000)]) {
      FakeSocket.instances.length = 0;
      const s = setup();
      await admitted(s);
      await s.runner.linkChanged(value);
      ended(s);
      expect(FakeSocket.instances).toHaveLength(1);
    }
  });
});

describe("a link another build made", () => {
  // A build pairs with one environment; Chrome keeps the extension's storage through an update in place, so a build of one environment can find
  // another's link. Addresses are the builds' own, as `pairBuild` makes them.
  const production = pairBuild({ env: "production" });
  const staging = pairBuild({ env: "staging", apiUrl: "https://api.staging.example.com" });
  /** A link a pairing of `build` kept, with a session whose token has run out, so a runner that used it would renew at its backend first. */
  const linkOf = (build: PairBuild): Link => ({
    ...paired(),
    edge: build.endpoints.connectUrl,
    session: encodeBase64url(new Uint8Array(32).fill(3)),
    tokenExpires: NOW - 1,
    ...(build.endpoints.apiOrigin === undefined ? {} : { api: build.endpoints.apiOrigin }),
  });
  /** Every address a request was made to, with a backend that renews whatever it is asked. */
  const fetches = (): string[] => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ backendToken: "b", edgeToken: `renewed-${urls.length}`, expires: NOW + 300_000 }), { status: 200 });
    });
    return urls;
  };
  const turns = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30));
  /** What a pairing keeps beside the link, set so their going can be seen. */
  const keepAll = (s: Setup): void => {
    s.items.set("link.refused", { count: 2, since: NOW - 60_000 });
    s.items.set("pairing.newest", encodeBase64url(new Uint8Array([8, 8])));
  };
  const pairingKeys = ["link", "link.refused", "link.held", "pairing.head", "pairing.account", "pairing.newest", "sites", "linkSeen"];

  it("forgets a staging link under a production build updated in place over it, before anything connects, and sends nothing to staging", async () => {
    const urls = fetches();
    const s = setup({ link: linkOf(staging), own: ownAddresses(production.endpoints) });
    keepAll(s);
    await s.runner.settle();
    ended(s);
    s.runner.connect();
    await s.runner.ensure();
    await turns();
    expect(FakeSocket.instances).toHaveLength(0);
    expect(urls).toEqual([]);
    for (const key of pairingKeys) {
      expect(s.items.has(key), key).toBe(false);
    }
    expect(s.items.get("link.ended")).toMatchObject({ reason: "other_edge" });
    expect(s.pair.forgetLocal).toHaveBeenCalledWith("other_edge");
  });

  it("forgets a production link under a staging build put back over it, the same way", async () => {
    const urls = fetches();
    const s = setup({ link: linkOf(production), own: ownAddresses(staging.endpoints) });
    keepAll(s);
    await s.runner.settle();
    s.runner.connect();
    await turns();
    ended(s);
    expect(FakeSocket.instances).toHaveLength(0);
    expect(urls).toEqual([]);
    for (const key of pairingKeys) {
      expect(s.items.has(key), key).toBe(false);
    }
    expect(s.items.get("link.ended")).toMatchObject({ reason: "other_edge" });
  });

  it("sends nothing to the other environment before it is forgotten: a wake or a connect that comes first finds no link", async () => {
    const urls = fetches();
    const s = setup({ link: linkOf(staging), own: ownAddresses(production.endpoints) });
    s.runner.connect();
    await s.runner.ensure();
    await s.runner.disconnect();
    await turns();
    expect(FakeSocket.instances).toHaveLength(0);
    expect(urls).toEqual([]);
    expect(s.items.has("link.held")).toBe(false);
    await s.runner.settle();
    expect(s.items.has("link")).toBe(false);
    expect(FakeSocket.instances).toHaveLength(0);
    expect(urls).toEqual([]);
  });

  it("drops a Disconnect the other build held, inside its time to undo or after it, without the leave or the sign-out it owed", async () => {
    for (const ago of [4_000, 12_000]) {
      FakeSocket.instances.length = 0;
      const urls = fetches();
      const s = setup({ link: linkOf(staging), own: ownAddresses(production.endpoints) });
      s.items.set("link.held", { at: NOW - ago, id: `${encodeBase64url(GRANT)}|${paired().grant}` });
      await s.runner.settle();
      s.runner.connect();
      await turns();
      ended(s);
      expect(FakeSocket.instances, `${ago}`).toHaveLength(0);
      expect(urls, `${ago}`).toEqual([]);
      expect(s.items.has("link.held")).toBe(false);
      expect(s.items.get("link.ended")).toMatchObject({ reason: "other_edge" });
      expect(s.pair.undoable).not.toHaveBeenCalledWith(expect.any(Number));
    }
  });

  it("forgets a link written while it runs whose edge is not the build's, ending the work first and connecting to nothing", async () => {
    const urls = fetches();
    const s = setup({ link: linkOf(production), own: ownAddresses(production.endpoints) });
    s.items.set("link", { ...linkOf(production), tokenExpires: NOW + 600_000 });
    const socket = await admitted(s);
    socket.say(BOX_OPEN);
    const foreign = linkOf(staging);
    s.items.set("link", foreign);
    await s.runner.linkChanged(foreign);
    ended(s);
    expect(socket.closedWith).toBe(1000);
    await turns();
    expect(FakeSocket.instances).toHaveLength(1);
    expect(urls).toEqual([]);
    expect(s.items.get("link.ended")).toMatchObject({ reason: "other_edge" });
  });

  it("forgets a grantless link planted at an edge no build of its names, never sending the secret it carries", async () => {
    const s = setup({
      link: { edge: "wss://planted.example.invalid/connect", token: "t", hostId: "dev-host", secret: "s".repeat(43), exp: NOW + 604_800_000 },
      own: ownAddresses(production.endpoints),
    });
    s.runner.connect();
    await turns();
    expect(FakeSocket.instances).toHaveLength(0);
    await s.runner.settle();
    expect(s.items.has("link")).toBe(false);
    expect(s.items.get("link.ended")).toMatchObject({ reason: "other_edge" });
    expect(FakeSocket.instances).toHaveLength(0);
  });

  it("keeps a link of its own at the start, however its edge's host case or default port was written, and connects with it", async () => {
    const own = { ...paired(), edge: "wss://EDGE.example.com:443/box" };
    const s = setup({ link: own });
    await s.runner.settle();
    expect(s.items.get("link")).toEqual(own);
    expect(s.events).toEqual([]);
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    expect(s.socket().url).toBe(own.edge);
  });

  it("renews its token and signs its session out at the build's own backend, whatever backend the kept link names", async () => {
    const urls = fetches();
    const clock = { now: NOW };
    const kept: Link = { ...paired(), session: encodeBase64url(new Uint8Array(32).fill(3)), api: "https://elsewhere.example.invalid", tokenExpires: NOW - 1 };
    const s = setup({ link: kept, clock });
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    expect(urls.length).toBeGreaterThan(0);
    // The Disconnect undone, and then the grant ended: the session is signed out, as the Disconnect meant.
    s.socket().open();
    await s.runner.disconnect();
    clock.now += 500;
    await s.runner.undo();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(2));
    s.socket().open();
    s.socket().say('{"v":1,"type":"box_end","reason":"ended"}');
    await vi.waitFor(() => expect(urls.some((url) => /sign-?out/i.test(url))).toBe(true));
    expect(urls.every((url) => url.startsWith(`${OWN[0]?.api}/`))).toBe(true);
  });

  it("works with a development build's link at its link file's edge, which is not the edge a pairing of the build names", async () => {
    const local = pairBuild({ env: "local" });
    const dev: Link = { edge: "ws://127.0.0.1:20871/", token: "token", hostId: "dev-host", secret: "s".repeat(43), exp: NOW + 604_800_000 };
    expect(dev.edge).not.toBe(local.endpoints.connectUrl);
    const renewed = { ...dev, token: "renewed" };
    const s = setup({ link: renewed, own: ownAddresses(local.endpoints, dev), devLink: dev });
    await s.runner.settle();
    expect(s.items.get("link")).toEqual(renewed);
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    expect(s.socket().url).toBe(dev.edge);
    expect(s.socket().protocols).toContain("sylo.bearer.renewed");
  });

  it("forgets a stored value that is no link, or names no edge, the same way, and sends nothing", async () => {
    for (const value of ["a link", 7, null, { token: "t", hostId: "h", exp: NOW + 604_800_000 }]) {
      FakeSocket.instances.length = 0;
      const urls = fetches();
      const s = setup({ own: ownAddresses(production.endpoints) });
      s.items.set("link", value);
      await s.runner.settle();
      s.runner.connect();
      await turns();
      expect(s.items.has("link"), JSON.stringify(value)).toBe(false);
      expect(s.items.get("link.ended")).toMatchObject({ reason: "other_edge" });
      expect(FakeSocket.instances).toHaveLength(0);
      expect(urls).toEqual([]);
    }
  });

  it("leaves a pairing that keeps its login just after the forgetting read the link its link, pin and key", async () => {
    const s = setup({ link: linkOf(staging), own: ownAddresses(production.endpoints) });
    const fresh = { ...linkOf(production), hostId: encodeBase64url(new Uint8Array(32).fill(9)) };
    const read = s.store.get;
    s.store.get = async (keys) => {
      const got = await read(keys);
      // The pairing's write lands after the value the forgetting decided on was read.
      if (keys.includes("link")) {
        s.keep(fresh);
      }
      return got;
    };
    await s.runner.settle();
    expect(s.items.get("link")).toEqual(fresh);
    expect(s.items.get("pairing.account")).toBeDefined();
    expect(s.events).not.toContain("dropKey");
    expect(s.pair.forgetLocal).not.toHaveBeenCalled();
  });

  it("leaves a pairing that keeps its login while the forgetting closes Sylo's tabs its link and key, and says nothing over it", async () => {
    let during = (): void => undefined;
    const s = setup({ link: linkOf(staging), own: ownAddresses(production.endpoints), endAll: () => during() });
    const fresh = { ...linkOf(production), hostId: encodeBase64url(new Uint8Array(32).fill(9)) };
    during = () => s.keep(fresh);
    await s.runner.settle();
    expect(s.items.get("link")).toEqual(fresh);
    expect(s.events).not.toContain("dropKey");
    expect(s.pair.forgetLocal).not.toHaveBeenCalled();
    expect(s.pair.connection).not.toHaveBeenCalledWith("ended");
  });

  it("does not say a pairing that keeps its login while the key is dropped is gone", async () => {
    let during = (): void => undefined;
    const s = setup({ link: linkOf(staging), own: ownAddresses(production.endpoints), dropKey: () => during() });
    during = () => s.keep({ ...linkOf(production), hostId: encodeBase64url(new Uint8Array(32).fill(9)) });
    await s.runner.settle();
    expect(s.pair.forgetLocal).not.toHaveBeenCalled();
    expect(s.pair.connection).not.toHaveBeenCalledWith("ended");
  });

  it("leaves a pairing that keeps its login while another build's link written at run time is forgotten its link and key", async () => {
    const urls = fetches();
    let during = (): void => undefined;
    const s = setup({
      link: { ...linkOf(production), tokenExpires: NOW + 600_000 },
      own: ownAddresses(production.endpoints),
      endAll: () => during(),
    });
    await admitted(s);
    const fresh = { ...linkOf(production), hostId: encodeBase64url(new Uint8Array(32).fill(9)) };
    during = () => s.keep(fresh);
    const foreign = linkOf(staging);
    s.items.set("link", foreign);
    await s.runner.linkChanged(foreign);
    expect(s.items.get("link")).toEqual(fresh);
    expect(s.events).not.toContain("dropKey");
    expect(urls).toEqual([]);
  });

  it("renews a link file's link at the build's own backend when the file names the build's edge with another backend", async () => {
    const urls = fetches();
    const local = pairBuild({ env: "local" });
    const file: Link = {
      edge: local.endpoints.connectUrl,
      token: "file-token",
      hostId: "dev-host",
      secret: "s".repeat(43),
      exp: NOW + 604_800_000,
      session: encodeBase64url(new Uint8Array(32).fill(3)),
      api: "https://file.example.invalid",
      tokenExpires: NOW - 1,
    };
    const s = setup({ own: ownAddresses(local.endpoints, file), devLink: file });
    s.items.delete("link");
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.every((url) => url.startsWith(`${local.endpoints.apiOrigin}/`))).toBe(true);
  });
});

describe("the worker's start", () => {
  it("forgets another build's link before the runner is handed out, the storage listener added or anything connects", async () => {
    const calls: string[] = [];
    let settled: () => void = () => undefined;
    const runner = {
      settle: () =>
        new Promise<void>((resolve) => {
          calls.push("settle");
          settled = () => {
            calls.push("settled");
            resolve();
          };
        }),
      connect: () => void calls.push("connect"),
      linkChanged: async (value: unknown) => void calls.push(`changed ${String(value)}`),
    };
    let heard: ((value: unknown) => void) | undefined;
    const started = startLink(runner, {
      set: () => void calls.push("set"),
      listen: (changed) => {
        calls.push("listen");
        heard = changed;
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls).toEqual(["settle"]);
    settled();
    await started;
    expect(calls).toEqual(["settle", "settled", "set", "listen", "connect"]);
    heard?.("v");
    expect(calls.at(-1)).toBe("changed v");
  });
});

describe("trying again", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const shutAndWait = async (s: Setup, code: number, wait: number): Promise<void> => {
    const count = FakeSocket.instances.length;
    s.socket().shut(code);
    await vi.advanceTimersByTimeAsync(wait - 1);
    expect(FakeSocket.instances).toHaveLength(count);
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(count + 1));
    s.socket().open();
  };

  it("waits two seconds, then double that after each close that did not get through, never over a minute", async () => {
    const s = setup({ held: false });
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    s.socket().open();
    for (const wait of [2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000]) {
      await shutAndWait(s, 1006, wait);
    }
  });

  it("spreads each wait by half either way, so Chromes dropped together do not come back together", async () => {
    for (const [random, wait] of [
      [0, 1000],
      [0.99, 2980],
    ] as const) {
      FakeSocket.instances.length = 0;
      const s = setup({ held: false, random: () => random });
      s.runner.connect();
      await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
      s.socket().open();
      await shutAndWait(s, 1006, wait);
    }
  });

  it("starts the wait over once the edge admits the link", async () => {
    const s = setup({ held: false });
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    s.socket().open();
    await shutAndWait(s, 1006, 2000);
    await shutAndWait(s, 1013, 4000);
    s.socket().say(BOX_ADMITTED);
    await shutAndWait(s, 1006, 2000);
  });

  it("stays down and keeps the link when another connection took its place (4001 replaced)", async () => {
    const s = setup();
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    s.socket().open();
    s.socket().shut(4001, "replaced");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(s.events).toEqual([]);
    expect(s.items.has("link")).toBe(true);
  });

  it("ends the link when its end comes by this computer's clock while connected", async () => {
    const clock = { now: NOW };
    const s = setup({ link: paired(NOW + 90_000), clock });
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    s.socket().open();
    clock.now = NOW + 89_000;
    await vi.advanceTimersByTimeAsync(89_000);
    expect(s.events).toEqual([]);
    clock.now = NOW + 90_500;
    await vi.advanceTimersByTimeAsync(1_500);
    await vi.waitFor(() => ended(s));
  });

  it("keeps watching a far-off end in steps a timer can hold, and ends it only when it comes", async () => {
    const clock = { now: NOW };
    const days = 100;
    const s = setup({ link: paired(NOW + days * 86_400_000), clock });
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    s.socket().open();
    // 100 days is more than a timer holds (about 24.8 days): the first step fires early and must not end the link.
    for (const step of [2 ** 31 - 1, 2 ** 31 - 1, 2 ** 31 - 1]) {
      clock.now += step;
      await vi.advanceTimersByTimeAsync(step);
      expect(s.events).toEqual([]);
      expect(s.items.has("link")).toBe(true);
    }
    clock.now = NOW + days * 86_400_000 + 500;
    await vi.advanceTimersByTimeAsync(days * 86_400_000 - 3 * (2 ** 31 - 1) + 1_000);
    await vi.waitFor(() => ended(s));
  });
});

describe("a link that lasts", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const refuse = async (s: Setup, wait: number): Promise<void> => {
    const count = FakeSocket.instances.length;
    s.socket().shut(1008, "refused");
    await vi.advanceTimersByTimeAsync(wait - 1);
    expect(FakeSocket.instances).toHaveLength(count);
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(count + 1));
    s.socket().open();
  };

  it("keeps the link when the edge refuses it with no word that the grant ended, and tries again after a minute, five, fifteen and fifteen", async () => {
    const s = setup();
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    s.socket().open();
    for (const wait of [60_000, 300_000, 900_000, 900_000]) {
      await refuse(s, wait);
      expect(s.items.has("link")).toBe(true);
      expect(s.items.has("pairing.head")).toBe(true);
      expect(s.events).toEqual([]);
    }
  });

  it("keeps the link through a fifth refusal and more while the run is younger than a day (an edge deploy, a chain that can't be had)", async () => {
    const clock = { now: NOW };
    const s = setup({ clock });
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    s.socket().open();
    for (const wait of [60_000, 300_000, 900_000, 900_000, 900_000, 900_000]) {
      await refuse(s, wait);
      clock.now += wait;
    }
    expect(s.events).toEqual([]);
    expect(s.items.has("link")).toBe(true);
    expect(s.items.has("link.ended")).toBe(false);
    expect(s.items.get("link.refused")).toEqual({ count: 6, since: NOW });
  });

  it("ends the link once refusals in a row have gone on for a day, and says why", async () => {
    const s = setup();
    s.items.set("link.refused", { count: 40, since: NOW - 24 * 3_600_000 });
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    s.socket().open();
    s.socket().shut(1008, "refused");
    await vi.waitFor(() => ended(s));
    expect(s.items.get("link.ended")).toMatchObject({ reason: "refused", at: NOW });
  });

  it("counts the refusals across a restart of the worker, and an admission starts the count over", async () => {
    // The worker stopped after one refusal and starts again: its runner reads the count from storage.
    const s = setup();
    // (a count an earlier version kept alone is taken to start its run now)
    s.items.set("link.refused", 3);
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    s.socket().open();
    s.socket().shut(1008, "refused");
    await vi.waitFor(() => expect(s.items.get("link.refused")).toEqual({ count: 4, since: NOW }));
    await vi.advanceTimersByTimeAsync(900_000);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(2));
    s.socket().open();
    s.socket().say(BOX_ADMITTED);
    await vi.waitFor(() => expect(s.items.has("link.refused")).toBe(false));
    // and a refusal after that is the first of a new run
    s.socket().shut(1008, "refused");
    await vi.waitFor(() => expect(s.items.get("link.refused")).toEqual({ count: 1, since: NOW }));
    expect(s.items.has("link")).toBe(true);
  });

  it("lets go of a Chrome the person forgot in the app at once, on its open connection: the edge's box_end before its 1008, no refusal counted and no try after", async () => {
    const s = setup();
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    s.socket().open();
    s.socket().say(BOX_ADMITTED);
    s.socket().say('{"v":1,"type":"box_end","reason":"removed"}');
    s.socket().shut(1008, "grant ended");
    await vi.waitFor(() => ended(s));
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(s.items.has("link.refused")).toBe(false);
    expect(s.items.get("link.ended")).toMatchObject({ reason: "ended" });
  });

  it("lets go of a forgotten Chrome within one try: the edge closed it while it was away, and its first try after is told removed", async () => {
    const s = setup();
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    s.socket().open();
    s.socket().shut(1006);
    await vi.advanceTimersByTimeAsync(4000);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(2));
    s.socket().open();
    s.socket().say(WELCOME);
    s.socket().say('{"v":1,"type":"box_end","reason":"removed"}');
    s.socket().shut(1008, "refused");
    await vi.waitFor(() => ended(s));
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(FakeSocket.instances).toHaveLength(2);
    expect(s.items.has("link.refused")).toBe(false);
  });

  it("writes no refusal count and makes no try after the link ended while the count was being read (its end came by the clock meanwhile)", async () => {
    const clock = { now: NOW };
    const s = setup({ link: paired(NOW + 90_000), clock });
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    s.socket().open();
    // The count's read of storage is held, as a slow storage would, while the grant runs out.
    const read = s.store.get;
    let release: (() => void) | undefined;
    s.store.get = async (keys) => {
      if (keys.includes("link.refused") && release === undefined) {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return read(keys);
    };
    clock.now = NOW + 89_000;
    s.socket().shut(1008, "refused");
    await vi.waitFor(() => expect(release).toBeDefined());
    clock.now = NOW + 90_500;
    await vi.advanceTimersByTimeAsync(91_000);
    await vi.waitFor(() => ended(s));
    release?.();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(s.items.has("link.refused")).toBe(false);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(s.items.get("link.ended")).toMatchObject({ reason: "expired" });
  });

  it("starts the refusal count over for a link of another pairing", async () => {
    const s = setup();
    s.items.set("link.refused", 4);
    await admitted(s);
    await s.runner.linkChanged({ ...paired(), hostId: encodeBase64url(new Uint8Array(32).fill(8)), grant: "another-grant" });
    expect(s.items.has("link.refused")).toBe(false);
  });

  it("tries again just after the edge's 30 seconds when the edge says open elsewhere (the link's own connection a moment ago)", async () => {
    const s = setup();
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    s.socket().open();
    s.socket().shut(4001, "open elsewhere");
    await vi.advanceTimersByTimeAsync(34_000);
    expect(FakeSocket.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2000);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(2));
    expect(s.items.has("link")).toBe(true);
    expect(s.events).toEqual([]);
  });

  it("keeps trying open elsewhere, every five minutes once it has failed a few times", async () => {
    const s = setup();
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    s.socket().open();
    for (let tries = 1; tries <= 8; tries += 1) {
      s.socket().shut(4001, "open elsewhere");
      await vi.advanceTimersByTimeAsync(tries >= 4 ? 300_000 : 70_000);
      await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(tries + 1));
      s.socket().open();
    }
    expect(s.items.has("link")).toBe(true);
  });

  it("makes the connection again on a wake when a link is kept and nothing holds one, and leaves a connection, a try that waits and no link alone", async () => {
    const s = setup();
    await s.runner.ensure();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    s.socket().open();
    // a connection that stands is left alone, and so is a try that waits
    await vi.advanceTimersByTimeAsync(10_000);
    await s.runner.ensure();
    expect(FakeSocket.instances).toHaveLength(1);
    s.socket().shut(1006);
    await vi.advanceTimersByTimeAsync(1000);
    await s.runner.ensure();
    expect(FakeSocket.instances).toHaveLength(1);
    // no link kept: nothing is asked of the edge
    const none = setup();
    none.items.delete("link");
    FakeSocket.instances.length = 0;
    await none.runner.ensure();
    expect(FakeSocket.instances).toHaveLength(0);
  });

  it("does not make a connection on a wake for a link another connection took the place of", async () => {
    const s = setup();
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    s.socket().open();
    s.socket().shut(4001, "replaced");
    await vi.advanceTimersByTimeAsync(60_000);
    await s.runner.ensure();
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("records why a link ended, and what it keeps of the link goes with it", async () => {
    const s = setup();
    await admitted(s);
    await s.runner.end("cancelled");
    expect(s.items.get("link.ended")).toMatchObject({ reason: "cancelled" });
  });

  const renewing = (calls: { n: number }, status = 200) =>
    vi.fn(async () => {
      calls.n += 1;
      return new Response(
        JSON.stringify(
          status === 200
            ? { backendToken: "b", edgeToken: `renewed-${calls.n}`, expires: NOW + 300_000 }
            : { error: status === 401 ? "unauthenticated" : "unavailable" },
        ),
        {
          status,
        },
      );
    });
  const sessioned = (tokenExpires: number): Link => ({
    ...paired(),
    token: "kept-token",
    session: encodeBase64url(new Uint8Array(32).fill(3)),
    api: "https://api.example.com",
    tokenExpires,
  });

  it("renews the edge token after a long gap with no connection, before it connects, and goes on with the renewed one", async () => {
    const calls = { n: 0 };
    vi.stubGlobal("fetch", renewing(calls));
    // the link was made 30 days ago: its token ran out long before, and the grant lasts ten years
    const clock = { now: NOW + 30 * 86_400_000 };
    const s = setup({ link: { ...sessioned(NOW + 300_000), exp: NOW + 3650 * 86_400_000 }, clock });
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    expect(calls.n).toBe(1);
    expect(s.socket().protocols).toContain("sylo.bearer.renewed-1");
    expect((s.items.get("link") as Link).token).toBe("renewed-1");
    expect(s.items.has("link")).toBe(true);
  });

  it("keeps the link, and tries again, while the backend can't be reached or answers an error that is not 'unauthenticated'", async () => {
    const calls = { n: 0 };
    vi.stubGlobal("fetch", renewing(calls, 503));
    const s = setup({ link: sessioned(NOW - 1) });
    s.runner.connect();
    await vi.waitFor(() => expect(calls.n).toBe(1));
    await vi.advanceTimersByTimeAsync(2000);
    await vi.waitFor(() => expect(calls.n).toBeGreaterThanOrEqual(2));
    expect(s.items.has("link")).toBe(true);
    expect(FakeSocket.instances).toHaveLength(0);
  });

  it("ends the link when the backend says the session is over", async () => {
    const calls = { n: 0 };
    vi.stubGlobal("fetch", renewing(calls, 401));
    const s = setup({ link: sessioned(NOW - 1) });
    s.runner.connect();
    await vi.waitFor(() => ended(s));
    expect(s.items.get("link.ended")).toMatchObject({ reason: "session_ended" });
  });

  it("renews first when a connection closed before it was admitted, though the clock says the token still stands (a clock that was wrong)", async () => {
    const calls = { n: 0 };
    vi.stubGlobal("fetch", renewing(calls));
    const s = setup({ link: sessioned(NOW + 10 * 86_400_000) });
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    expect(calls.n).toBe(0);
    s.socket().open();
    s.socket().shut(1006);
    await vi.advanceTimersByTimeAsync(2000);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(2));
    expect(calls.n).toBe(1);
    expect(s.socket().protocols).toContain("sylo.bearer.renewed-1");
  });

  it("is a link a year and a half on (a grant that lasts) and still kept when it connects", async () => {
    const clock = { now: NOW + 548 * 86_400_000 };
    const s = setup({ link: paired(NOW + 3650 * 86_400_000), clock });
    s.runner.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    expect(s.items.has("link")).toBe(true);
    expect(s.events).toEqual([]);
  });
});

describe("telling the worker the link is up", () => {
  it("says so once the edge admits the link, and not before", async () => {
    const connected = vi.fn();
    const s = setup({ connected });
    const socket = await admitted(s);
    expect(connected).not.toHaveBeenCalled();
    socket.say('{"v":1,"type":"box_admitted","exp":1}');
    expect(connected).toHaveBeenCalledTimes(1);
  });
});

describe("keeping the worker awake", () => {
  const Admitted = '{"v":1,"type":"box_admitted"}';

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const Ping = '{"v":1,"type":"ping"}';

  /** Time passing: the timers run and this computer's clock moves as they do (a ping is due by the clock). */
  async function elapse(clock: { now: number }, ms: number): Promise<void> {
    for (let at = 0; at < ms; at += 1000) {
      clock.now += 1000;
      await vi.advanceTimersByTimeAsync(1000);
    }
  }

  it("pings the edge every 20 seconds once admitted, with no box open, so an idle link is not stopped after 30 seconds", async () => {
    const clock = { now: NOW };
    const s = setup({ held: false, clock });
    const socket = await admitted(s);
    socket.say(Admitted);
    await elapse(clock, 20_000);
    expect(socket.sent.filter((text) => text === Ping)).toHaveLength(1);
    await elapse(clock, 40_000);
    expect(socket.sent.filter((text) => text === Ping)).toHaveLength(3);
  });

  it("pings a development link as well, which no frame of the edge admits: it speaks first", async () => {
    const dev: Link = { edge: "wss://edge.example.com/box", token: "token", hostId: "dev-host", secret: "s".repeat(43), exp: NOW + 604_800_000 };
    const clock = { now: NOW };
    const s = setup({ link: dev, held: false, clock });
    const socket = await admitted(s);
    await elapse(clock, 20_000);
    expect(socket.sent.filter((text) => text === Ping)).toHaveLength(1);
  });

  it("sends no ping before the edge has admitted the link, which would be read as a bad admission", async () => {
    const s = setup({ held: false });
    const socket = await admitted(s);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(socket.sent.filter((text) => text === Ping)).toHaveLength(0);
  });

  it("touches the worker every 20 seconds while a link is kept, in the wait before a new try too, and stops when the link ends", async () => {
    let touched = 0;
    const s = setup({
      awake: () => {
        touched += 1;
      },
    });
    const socket = await admitted(s);
    socket.say(Admitted);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(touched).toBe(1);
    // the connection drops and the next try is 2 seconds off, then 4: the beat goes on between them
    socket.shut(1006);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(touched).toBeGreaterThanOrEqual(2);
    const before = touched;
    await s.runner.end("test over");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(touched).toBe(before);
  });

  it("stops the beat when a new try finds no link, so the worker is not held up for nothing", async () => {
    let touched = 0;
    const s = setup({
      awake: () => {
        touched += 1;
      },
    });
    const socket = await admitted(s);
    socket.say(Admitted);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(touched).toBe(1);
    // the connection drops, and the link is gone from storage by the time the try is made (no change was heard)
    socket.shut(1006);
    s.items.delete("link");
    await vi.advanceTimersByTimeAsync(2000);
    const before = touched;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(touched).toBe(before);
  });

  it("lets the worker rest when the edge says no try will do (4001)", async () => {
    let touched = 0;
    const s = setup({
      awake: () => {
        touched += 1;
      },
    });
    const socket = await admitted(s);
    socket.say(Admitted);
    socket.shut(4001, "replaced");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(touched).toBe(0);
  });
});

// diag-3, F1: whether the edge's link is alive is judged by the edge's silence as by its close, and the edge counts the same silence. A connection that stalls
// closes nothing by itself, so the extension closes it: its views wait for the next connection as they do for any close.
describe("a link that stalls", () => {
  const Admitted = '{"v":1,"type":"box_admitted"}';
  const Ping = '{"v":1,"type":"ping"}';
  const Pong = '{"v":1,"type":"pong"}';

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The second-by-second passage of time, with this computer's clock moving as the timers do. */
  async function pass(clock: { now: number }, seconds: number, each?: (second: number) => void): Promise<void> {
    for (let second = 1; second <= seconds; second++) {
      clock.now += 1000;
      await vi.advanceTimersByTimeAsync(1000);
      each?.(second);
    }
  }

  /** An admitted connection of an edge that keeps the views of a link that dropped, with a view held. */
  async function viewing(options: { readonly held?: boolean } = {}) {
    const clock = { now: NOW };
    const s = setup({ clock, ...options });
    const socket = await admitted(s);
    socket.readyState = 1;
    socket.say(WELCOME_WITH_VIEWS);
    await vi.waitFor(() => expect(socket.sent.some((text) => text.includes('"box_admit"'))).toBe(true));
    socket.say(Admitted);
    s.views.length = 0;
    return { s, socket, clock };
  }

  it("asks the edge every two seconds while a view is held, and stays up while the edge answers", async () => {
    const { s, socket, clock } = await viewing();
    let answered = 0;
    await pass(clock, 20, () => {
      for (const pings = socket.sent.filter((text) => text === Ping).length; answered < pings; answered++) {
        socket.say(Pong);
      }
    });
    expect(socket.sent.filter((text) => text === Ping)).toHaveLength(10);
    expect(socket.readyState).toBe(1);
    expect(s.views).toEqual([]);
  });

  it("takes five seconds without a word of the edge as the connection gone while a view is held: closes it, suspends the views (not ends them) and connects again", async () => {
    const { s, socket, clock } = await viewing();
    await pass(clock, 4);
    expect(socket.readyState).toBe(1);
    const before = FakeSocket.instances.length;
    await pass(clock, 2);
    expect(socket.readyState).toBe(3);
    expect(s.views).toEqual(["suspend"]);
    // the connection's own close, if it ever comes, is not a second end
    socket.shut(1006);
    expect(s.views).toEqual(["suspend"]);
    // the next try is made at once, as for any close of a link that stood: the worker is not waiting out a doubling wait
    await pass(clock, 1);
    expect(FakeSocket.instances.length).toBe(before + 1);
  });

  it("is not closed by any silence when no view is held: it asks every twenty seconds, as it always did", async () => {
    const { s, socket, clock } = await viewing({ held: false });
    await pass(clock, 60);
    expect(socket.readyState).toBe(1);
    expect(s.views).toEqual([]);
    expect(socket.sent.filter((text) => text === Ping)).toHaveLength(3);
  });
});

// A view waits 60 seconds for its link (VIEW_GRACE_MS). While the network is gone every try fails at once, and the doubling wait (2, 4, 8, 16, 32 s)
// soon tries less often than the grace can spare: a network back after 30 seconds is used only half a minute later, after the views ended.
describe("a link that stalls and whose network stays gone", () => {
  const Admitted = '{"v":1,"type":"box_admitted"}';

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps trying every two seconds while it holds views waiting for the link, so a network that is back within their grace is used at once", async () => {
    const clock = { now: NOW };
    const s = setup({ clock });
    const socket = await admitted(s);
    socket.readyState = 1;
    socket.say(WELCOME_WITH_VIEWS);
    await vi.waitFor(() => expect(socket.sent.some((text) => text.includes('"box_admit"'))).toBe(true));
    socket.say(Admitted);
    // the edge goes silent: closed after five seconds, the views kept
    let seen = FakeSocket.instances.length;
    const tries: number[] = [];
    // for 35 seconds every connection fails before it opens, as one does with no network
    for (let second = 1; second <= 40; second++) {
      clock.now += 1000;
      await vi.advanceTimersByTimeAsync(1000);
      while (FakeSocket.instances.length > seen) {
        const next = FakeSocket.instances[seen] as FakeSocket;
        seen += 1;
        tries.push(second);
        if (second <= 40) {
          next.shut(1006);
        }
      }
    }
    expect(tries.length).toBeGreaterThan(0);
    // every gap between two tries is two seconds, spread by half either way (the spread of a wait, `spread`), never more than three while the views wait
    expect(Math.max(...tries.slice(1).map((at, index) => at - (tries[index] as number)))).toBeLessThanOrEqual(3);
    // the network is back at 40 s: the next try comes within three seconds
    let back: number | undefined;
    for (let second = 41; second <= 43 && back === undefined; second++) {
      clock.now += 1000;
      await vi.advanceTimersByTimeAsync(1000);
      if (FakeSocket.instances.length > seen) {
        back = second;
      }
    }
    expect({ tries, back }).toEqual({ tries, back: expect.any(Number) });
  });

  it("keeps the doubling wait when no view waits for the link", async () => {
    const clock = { now: NOW };
    const s = setup({ clock, held: false });
    const socket = await admitted(s);
    socket.readyState = 1;
    socket.say(WELCOME_WITH_VIEWS);
    await vi.waitFor(() => expect(socket.sent.some((text) => text.includes('"box_admit"'))).toBe(true));
    socket.say(Admitted);
    let seen = FakeSocket.instances.length;
    const tries: number[] = [];
    socket.shut(1006);
    for (let second = 1; second <= 40; second++) {
      clock.now += 1000;
      await vi.advanceTimersByTimeAsync(1000);
      while (FakeSocket.instances.length > seen) {
        (FakeSocket.instances[seen] as FakeSocket).shut(1006);
        seen += 1;
        tries.push(second);
      }
    }
    // (a blink at 0.3 s, then 2, 4, 8, 16 s between tries, each spread by half either way: far fewer than one every two seconds)
    expect(tries.length).toBeLessThanOrEqual(8);
    expect(tries.length).toBeGreaterThan(2);
  });
});

describe("what the extension tells an edge that reads it", () => {
  const admitOf = (link: FakeSocket): Record<string, unknown> =>
    JSON.parse(link.sent.find((sent) => sent.includes('"box_admit"')) ?? "{}") as Record<string, unknown>;
  const welcomeSync = JSON.stringify({ ...JSON.parse(WELCOME_WITH_VIEWS), sync: true });

  it("lists the windows its driver has in the answer to an edge that reads them, and to no other", async () => {
    const s = setup({ windows: ["w1", "w2"] });
    const socket = await admitted(s);
    socket.say(welcomeSync);
    await vi.waitFor(() => expect(admitOf(socket).proof).toBeTypeOf("string"));
    expect(admitOf(socket).windows).toEqual(["w1", "w2"]);
    FakeSocket.instances.length = 0;
    const older = setup({ windows: ["w1"] });
    const other = await admitted(older);
    other.say(WELCOME_WITH_VIEWS);
    await vi.waitFor(() => expect(admitOf(other).proof).toBeTypeOf("string"));
    expect(Object.keys(admitOf(other))).not.toContain("windows");
  });

  it("lists no window as an empty list: a worker with a new driver has none, which the edge must hear", async () => {
    const s = setup({ windows: [] });
    const socket = await admitted(s);
    socket.say(welcomeSync);
    await vi.waitFor(() => expect(admitOf(socket).proof).toBeTypeOf("string"));
    expect(admitOf(socket).windows).toEqual([]);
  });

  it("gives the views the word that the edge reads a view's end only when its welcome said so", async () => {
    const s = setup();
    const socket = await admitted(s);
    socket.readyState = 1;
    socket.say(welcomeSync);
    await vi.waitFor(() => expect(socket.sent.some((text) => text.includes('"box_admit"'))).toBe(true));
    s.ends.length = 0;
    socket.say(BOX_OPEN);
    expect(s.ends).toEqual([true]);
    FakeSocket.instances.length = 0;
    const older = setup();
    const other = await admitted(older);
    other.readyState = 1;
    other.say(WELCOME_WITH_VIEWS);
    await vi.waitFor(() => expect(other.sent.some((text) => text.includes('"box_admit"'))).toBe(true));
    older.ends.length = 0;
    other.say(BOX_OPEN);
    expect(older.ends).toEqual([false]);
  });
});

describe("what the extension tells an edge that asks a call again by its id", () => {
  const admitOf = (link: FakeSocket): Record<string, unknown> =>
    JSON.parse(link.sent.find((sent) => sent.includes('"box_admit"')) ?? "{}") as Record<string, unknown>;

  it("says it keeps the answer to each call by its id, to an edge that said it reads it, and to no other", async () => {
    const s = setup();
    const socket = await admitted(s);
    socket.say(JSON.stringify({ ...JSON.parse(WELCOME_WITH_VIEWS), sync: true, calls: true }));
    await vi.waitFor(() => expect(admitOf(socket).proof).toBeTypeOf("string"));
    expect(admitOf(socket).calls).toBe(true);
    FakeSocket.instances.length = 0;
    const older = setup();
    const other = await admitted(older);
    other.say(JSON.stringify({ ...JSON.parse(WELCOME_WITH_VIEWS), sync: true }));
    await vi.waitFor(() => expect(admitOf(other).proof).toBeTypeOf("string"));
    // (an older edge refuses a member it does not know)
    expect(Object.keys(admitOf(other))).not.toContain("calls");
  });

  it("says it applies the desired state, to an edge that said it sends one, and to no other (an older edge refuses a member it does not know)", async () => {
    const s = setup();
    const socket = await admitted(s);
    socket.say(JSON.stringify({ ...JSON.parse(WELCOME_WITH_VIEWS), sync: true, calls: true, resumes: true, desired: true }));
    await vi.waitFor(() => expect(admitOf(socket).proof).toBeTypeOf("string"));
    expect(admitOf(socket).desired).toBe(true);
    FakeSocket.instances.length = 0;
    const older = setup();
    const other = await admitted(older);
    other.say(JSON.stringify({ ...JSON.parse(WELCOME_WITH_VIEWS), sync: true, calls: true, resumes: true }));
    await vi.waitFor(() => expect(admitOf(other).proof).toBeTypeOf("string"));
    expect(Object.keys(admitOf(other))).not.toContain("desired");
  });

  it("says it lets go of a hold the edge did not resume, to an edge that said it reads that, and to no other", async () => {
    const s = setup();
    const socket = await admitted(s);
    socket.say(JSON.stringify({ ...JSON.parse(WELCOME_WITH_VIEWS), sync: true, calls: true, resumes: true }));
    await vi.waitFor(() => expect(admitOf(socket).proof).toBeTypeOf("string"));
    expect(admitOf(socket).resumes).toBe(true);
    FakeSocket.instances.length = 0;
    const older = setup();
    const other = await admitted(older);
    other.say(JSON.stringify({ ...JSON.parse(WELCOME_WITH_VIEWS), sync: true, calls: true }));
    await vi.waitFor(() => expect(admitOf(other).proof).toBeTypeOf("string"));
    // (an older edge refuses a member it does not know)
    expect(Object.keys(admitOf(other))).not.toContain("resumes");
  });

  // The edge says the whole desired state, at every admission and whenever a task or a lease ends, and the extension applies it as written.
  it("gives the views and the runtime the desired state of the admission, and of each box_desired frame after it", async () => {
    const desired = {
      views: [
        { id: "c-held", holder: "person", shape: "390x844" },
        { id: "other", holder: "sylo" },
      ],
      windows: ["w2"],
    };
    const s = setup();
    const socket = await admitted(s);
    socket.say(JSON.stringify({ v: 1, type: "box_admitted", desired }));
    await vi.waitFor(() => expect(s.views).toContain("applyWindows w2"));
    expect(s.views).toContain("apply c-held:person:390x844,other:sylo");
    // the views are told before the windows, so a hold let go of is not still holding a window the runtime closes
    expect(s.views.indexOf("apply c-held:person:390x844,other:sylo")).toBeLessThan(s.views.indexOf("applyWindows w2"));
    // a frame on its own: a task ended, so no window and no view is listed
    s.views.length = 0;
    socket.say(desiredFrame({ views: [], windows: [] }));
    await vi.waitFor(() => expect(s.views).toContain("applyWindows "));
    expect(s.views).toContain("apply ");
    // it is the extension's own frame: it never reaches the box's wire as a call
    expect(s.views.some((each) => each.startsWith("receive"))).toBe(false);
  });

  // A state is applied after the one before it, the newest of those that waited is the one applied, and an older one never comes
  // after a newer.
  it("applies one desired state at a time, and of those that wait for it only the newest, never an older after a newer", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const s = setup({ slowApply: () => gate });
    const socket = await admitted(s);
    socket.say(JSON.stringify({ v: 1, type: "box_admitted", desired: { seq: 1, views: [{ id: "a", holder: "sylo" }], windows: ["w1"] } }));
    await vi.waitFor(() => expect(s.views).toContain("apply a:sylo"));
    // two more arrive while the first is being applied
    socket.say(desiredFrame({ seq: 2, views: [{ id: "b", holder: "sylo" }], windows: ["w2"] }));
    socket.say(desiredFrame({ seq: 3, views: [{ id: "c", holder: "sylo" }], windows: ["w3"] }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(s.views.filter((each) => each.startsWith("apply"))).toEqual(["apply a:sylo"]);
    release();
    await vi.waitFor(() => expect(s.views).toContain("applyWindows w3"));
    expect(s.views.filter((each) => each.startsWith("apply"))).toEqual(["apply a:sylo", "applyWindows w1", "apply c:sylo", "applyWindows w3"]);
  });

  // A task that asks for the person: the edge names the windows (`asking`); a state that says nothing of it leaves them as they are; a link that stays gone ends none.
  it("gives the runtime the windows that ask for the person when a state carries the member, empty included, and nothing when it does not", async () => {
    const s = setup();
    const socket = await admitted(s);
    socket.say(JSON.stringify({ v: 1, type: "box_admitted", desired: { seq: 1, views: [], windows: ["w1", "w2"], asking: ["w2"] } }));
    await vi.waitFor(() => expect(s.views).toContain("applyWindows w1,w2"));
    expect(s.views.filter((each) => each.startsWith("ask "))).toEqual(["ask w2"]);
    // a state that cannot say leaves what the runtime holds (it is told the windows that state lists, which trim the set)
    socket.say(desiredFrame({ seq: 2, views: [], windows: ["w1", "w2"] }));
    await vi.waitFor(() => expect(s.views.filter((each) => each.startsWith("applyWindows")).length).toBe(2));
    expect(s.views.filter((each) => each.startsWith("ask "))).toEqual(["ask w2", "ask keep"]);
    // an older state never changes it
    socket.say(desiredFrame({ seq: 1, views: [], windows: ["w1"], asking: [] }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(s.views.filter((each) => each.startsWith("ask "))).toEqual(["ask w2", "ask keep"]);
    // the task is answered: present and empty hands it back
    socket.say(desiredFrame({ seq: 3, views: [], windows: ["w1", "w2"], asking: [] }));
    await vi.waitFor(() => expect(s.views.filter((each) => each.startsWith("ask "))).toEqual(["ask w2", "ask keep", "ask "]));
  });

  it("never hands the asked windows back because the link is gone: ten minutes down end no ask, and an admission restates them", async () => {
    vi.useFakeTimers();
    try {
      const s = setup();
      const socket = await admitted(s);
      socket.say(JSON.stringify({ v: 1, type: "box_admitted", desired: { seq: 1, views: [], windows: ["w1"], asking: ["w1"] } }));
      await vi.waitFor(() => expect(s.views).toContain("ask w1"));
      s.views.length = 0;
      socket.shut(1006);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      // (an empty set is what handed the tabs back: nothing says it, however long the link is down)
      expect(s.views.filter((each) => each.startsWith("ask "))).toEqual([]);
      // the edge restates the asks at the admission that follows
      socket.say(JSON.stringify({ v: 1, type: "box_admitted", desired: { seq: 1, views: [], windows: ["w1"], asking: ["w1"] } }));
      await vi.advanceTimersByTimeAsync(10);
      expect(s.views.filter((each) => each.startsWith("ask "))).toEqual(["ask w1"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores a box_desired frame whose seq is not above the newest it has applied", async () => {
    const s = setup();
    const socket = await admitted(s);
    socket.say(JSON.stringify({ v: 1, type: "box_admitted", desired: { seq: 5, views: [], windows: ["w5"] } }));
    await vi.waitFor(() => expect(s.views).toContain("applyWindows w5"));
    socket.say(desiredFrame({ seq: 4, views: [], windows: ["w4"] }));
    socket.say(desiredFrame({ seq: 5, views: [], windows: ["w5b"] }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(s.views).not.toContain("applyWindows w4");
    expect(s.views).not.toContain("applyWindows w5b");
    socket.say(desiredFrame({ seq: 6, views: [], windows: ["w6"] }));
    await vi.waitFor(() => expect(s.views).toContain("applyWindows w6"));
    // an admission starts the count again: the edge may have been restarted with a record that lost it
    socket.say(JSON.stringify({ v: 1, type: "box_admitted", desired: { seq: 1, views: [], windows: ["w1"] } }));
    await vi.waitFor(() => expect(s.views).toContain("applyWindows w1"));
  });

  it("tells the views and the runtime what it had when the state arrived, so what opened after is not closed by it", async () => {
    let views = ["c-old"];
    let windows = ["w1"];
    const s = setup({ kept: () => views, windowsNow: () => windows });
    const socket = await admitted(s);
    socket.say(JSON.stringify({ v: 1, type: "box_admitted", desired: { seq: 1, views: [], windows: [] } }));
    await vi.waitFor(() => expect(s.views).toContain("applyWindows "));
    expect(s.seen.views.at(-1)).toEqual(["c-old"]);
    expect(s.seen.windows.at(-1)).toEqual(["w1"]);
    views = ["c-old", "c-new"];
    windows = ["w1", "w2"];
    socket.say(desiredFrame({ seq: 2, views: [], windows: [] }));
    await vi.waitFor(() => expect(s.seen.windows).toHaveLength(2));
    expect(s.seen.views.at(-1)).toEqual(["c-old", "c-new"]);
    expect(s.seen.windows.at(-1)).toEqual(["w1", "w2"]);
  });

  it("reads a state with one bad name in it as the rest of it, and still applies it", async () => {
    const s = setup();
    const socket = await admitted(s);
    socket.say(JSON.stringify({ v: 1, type: "box_admitted", desired: { views: [{ id: "ok", holder: "sylo" }], windows: ["w1", "w 2"] } }));
    await vi.waitFor(() => expect(s.views).toContain("applyWindows w1"));
    expect(s.views).toContain("apply ok:sylo");
  });

  it("ignores a desired state that is not well formed, whole, and changes nothing when the admission has none", async () => {
    const bad = [{ views: "c-held", windows: [] }, { views: [] }, "desired"];
    for (const desired of bad) {
      FakeSocket.instances.length = 0;
      const s = setup();
      const socket = await admitted(s);
      socket.say(JSON.stringify({ v: 1, type: "box_admitted", desired }));
      await vi.waitFor(() => expect(s.views).toContain("admitted"));
      expect(s.views.some((each) => each.startsWith("apply"))).toBe(false);
    }
    // an older edge says none
    FakeSocket.instances.length = 0;
    const older = setup();
    const other = await admitted(older);
    other.say('{"v":1,"type":"box_admitted","resumed":["c-held"]}');
    await vi.waitFor(() => expect(older.views).toContain("admitted"));
    expect(older.views.some((each) => each.startsWith("apply"))).toBe(false);
    // and a frame that is no state is none either
    other.say('{"v":1,"type":"box_desired","desired":{"views":"x","windows":[]}}');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(older.views.some((each) => each.startsWith("apply"))).toBe(false);
  });

  // D1: silence is not the end of a session. The views wait for the link whether or not the edge asks calls again by their id: their one fallback is the session's
  // ten minutes (`ScreencastViews.suspend`), and the edge's desired state at the next admission says which still stand.
  it("pauses the views, with no word of how long, whether or not the edge asks calls again by their id", async () => {
    const asked = setup();
    const socket = await admitted(asked);
    socket.readyState = 1;
    socket.say(JSON.stringify({ ...JSON.parse(WELCOME_WITH_VIEWS), sync: true, calls: true }));
    await vi.waitFor(() => expect(admitOf(socket).proof).toBeTypeOf("string"));
    socket.say('{"v":1,"type":"box_admitted"}');
    socket.shut(1006);
    expect(asked.views.at(-1)).toBe("suspend");
    FakeSocket.instances.length = 0;
    const plain = setup();
    const other = await admitted(plain);
    other.readyState = 1;
    other.say(JSON.stringify({ ...JSON.parse(WELCOME_WITH_VIEWS), sync: true }));
    await vi.waitFor(() => expect(admitOf(other).proof).toBeTypeOf("string"));
    other.say('{"v":1,"type":"box_admitted"}');
    other.shut(1006);
    expect(plain.views.at(-1)).toBe("suspend");
  });
});

// A 75 s freeze while only watching. The views' 60 s grace ends on the extension's own clock, after which its reconnect used to fall
// back to the doubling wait (2, 4, 8, 16 s ...), though the tasks' windows in this Chrome were still there and the edge still has them. The session is alive as
// long as this worker has windows of tasks, so a network back at 75 s is used within a few seconds, as it was within the grace.
describe("a link whose network is gone longer than the views' grace", () => {
  const Admitted = '{"v":1,"type":"box_admitted"}';

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function outage(options: { readonly windows: string[] }): Promise<{ readonly tries: number[]; readonly back: number | undefined }> {
    const clock = { now: NOW };
    const start = NOW;
    // one view kept until its 60 s grace ends (the extension's VIEW_GRACE_MS), then none; the task's window stays the whole time when it has one
    const s = setup({ clock, kept: () => (clock.now - start < 65_000 ? ["c-held"] : []), windowsNow: () => options.windows });
    const socket = await admitted(s);
    socket.readyState = 1;
    socket.say(WELCOME_WITH_VIEWS);
    await vi.waitFor(() => expect(socket.sent.some((text) => text.includes('"box_admit"'))).toBe(true));
    socket.say(Admitted);
    let seen = FakeSocket.instances.length;
    const tries: number[] = [];
    // the edge goes silent at once; for 75 s every connection fails before it opens, as one does with no network
    for (let second = 1; second <= 75; second++) {
      clock.now += 1000;
      await vi.advanceTimersByTimeAsync(1000);
      while (FakeSocket.instances.length > seen) {
        const next = FakeSocket.instances[seen] as FakeSocket;
        seen += 1;
        tries.push(second);
        next.shut(1006);
      }
    }
    // the network is back at 75 s: the next try comes within three seconds
    let back: number | undefined;
    for (let second = 76; second <= 78 && back === undefined; second++) {
      clock.now += 1000;
      await vi.advanceTimersByTimeAsync(1000);
      if (FakeSocket.instances.length > seen) {
        back = second;
      }
    }
    return { tries: tries.filter((at) => at > 55), back };
  }

  it("keeps trying every few seconds while the worker still has windows of tasks, so a network back at 75 s is used at once", async () => {
    const { tries, back } = await outage({ windows: ["w1"] });
    expect(back).toBeDefined();
    expect(back).toBeLessThanOrEqual(78);
    // after the views' grace there is still a try about every two seconds (spread), not the doubling wait
    expect(tries.filter((at) => at > 65).length).toBeGreaterThanOrEqual(3);
  });

  it("falls back to the doubling wait when the worker has no window at all and no view", async () => {
    const { back } = await outage({ windows: [] });
    // (no window: nothing of a task is waiting here, and the doubling stands, so a network back at 75 s is used later)
    expect(back).toBeUndefined();
  });
});

// The fast tries (every 2 s) while this Chrome holds a window of a task's last as long as the session the
// edge holds, the ten minutes from when the link was lost; after that the doubling stands, so a window a task left behind does not keep an offline Chrome, or an
// edge that is down, at one try in two seconds for hours.
describe("a network gone with a task's window open", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The seconds (from the loss) at which the runner tried the link, for `seconds` seconds of a network that is gone. */
  async function triesIn(seconds: number): Promise<number[]> {
    const clock = { now: NOW };
    const s = setup({ clock, kept: () => [], windowsNow: () => ["w1"] });
    const socket = await admitted(s);
    socket.readyState = 1;
    socket.say(WELCOME_WITH_VIEWS);
    await vi.waitFor(() => expect(socket.sent.some((text) => text.includes('"box_admit"'))).toBe(true));
    socket.say('{"v":1,"type":"box_admitted"}');
    socket.shut(1006);
    let seen = FakeSocket.instances.length;
    const tries: number[] = [];
    for (let second = 1; second <= seconds; second++) {
      clock.now += 1000;
      await vi.advanceTimersByTimeAsync(1000);
      while (FakeSocket.instances.length > seen) {
        const next = FakeSocket.instances[seen] as FakeSocket;
        seen += 1;
        tries.push(second);
        next.shut(1006);
      }
    }
    return tries;
  }

  it("tries every 2 s for the ten minutes the edge holds the session, and then by the doubling wait, not for hours", async () => {
    const tries = await triesIn(3600);
    // the first ten minutes are tried about every 2 s (spread), the rest at most once a minute
    expect(tries.filter((at) => at <= 600).length).toBeGreaterThan(200);
    const late = tries.filter((at) => at > 1800).length;
    expect(late).toBeLessThanOrEqual(60);
    expect(tries.filter((at) => at > 660).length).toBeLessThanOrEqual(80);
  }, 120_000);

  it("still tries every 2 s inside the ten minutes (control)", async () => {
    const tries = await triesIn(300);
    expect(tries.length).toBeGreaterThan(100);
  }, 60_000);
});
