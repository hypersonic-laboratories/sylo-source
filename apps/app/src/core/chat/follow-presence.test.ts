// How the chat follows the app's presence: when the grace in the background ends, the views close first (while the connection can carry their goodbye) and the
// chat is let go of after; and a connection that closes inside the grace ends it, so the return is a start.

import { ADVERTISED_CAPS } from "@sylo/protocol/client/caps";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { SESSION_MINOR } from "@sylo/protocol/client/session";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BACKGROUND_GRACE_MS, createAppPresence, RECHECK_MS } from "../app-presence.ts";
import { AT, FakeSocket } from "./fake-edge.ts";
import { followPresence, followWake, type PresenceChat } from "./follow-presence.ts";
import { ChatStore } from "./store.ts";

function setup(
  options: {
    holding?: boolean;
    ready?: boolean;
    open?: boolean;
    unconfirmed?: boolean;
    staysConnected?: boolean | undefined;
    keepsOpenWhileHidden?: boolean;
  } = {},
) {
  let appState: (state: string) => void = () => undefined;
  const keeperWords: boolean[] = [];
  const presence = createAppPresence({
    keeper: { setHolding: (held) => void keeperWords.push(held), onOver: () => () => undefined },
    onState: (listener) => {
      appState = listener;
      return () => undefined;
    },
    later: (ms, run) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  });
  presence.keep(() => options.holding ?? true);
  const log: string[] = [];
  const fronts: boolean[] = [];
  const closed = new Set<() => void>();
  const changed = new Set<() => void>();
  // a connection that can be told the app is hidden is an open one; one that can't may be open (an older server) or not
  const fake: { -readonly [K in keyof PresenceChat]: PresenceChat[K] } = {
    isOpen: options.open ?? options.ready ?? true,
    hasUnconfirmed: options.unconfirmed ?? false,
    start: () => void log.push("chat.start"),
    stop: () => void log.push("chat.stop"),
    retryNow: (quick) => void log.push(`chat.retryNow ${quick === true}`),
    setHidden: (hidden) => void log.push(`chat.setHidden ${hidden}`),
    setInFront: (inFront) => void fronts.push(inFront),
    takesVisibility: options.ready ?? true,
    subscribe: (listener) => {
      changed.add(listener);
      return () => changed.delete(listener);
    },
    onClosed: (listener) => {
      closed.add(listener);
      return () => closed.delete(listener);
    },
  };
  const chat: PresenceChat = fake;
  const tellChanged = () => {
    for (const listener of [...changed]) {
      listener();
    }
  };
  // what linkBrowser registers: the views say their goodbye when the grace ends
  presence.beforeAway(() => log.push("views.closeAll"));
  const platform = {
    ...(options.staysConnected === undefined ? {} : { staysConnected: options.staysConnected }),
    ...(options.keepsOpenWhileHidden === undefined ? {} : { keepsOpenWhileHidden: options.keepsOpenWhileHidden }),
  };
  followPresence(chat, presence, Object.keys(platform).length === 0 ? undefined : platform);
  return {
    presence,
    keeperWords,
    log,
    fronts,
    state: appState,
    close: () => {
      for (const listener of closed) {
        listener();
      }
    },
    setState: (state: string) => appState(state),
    /** The connection becomes able (or unable) to be told the app is hidden, as it does when it opens or closes. */
    takes: (value: boolean) => {
      (chat as { takesVisibility: boolean }).takesVisibility = value;
      fake.isOpen = value;
      tellChanged();
    },
    /** The connection opens, on a server that can be told the app is hidden or not. */
    opens: (takes: boolean) => {
      (chat as { takesVisibility: boolean }).takesVisibility = takes;
      fake.isOpen = true;
      tellChanged();
    },
    /** The message waiting for its ack is acknowledged (or another is written). */
    unconfirmed: (value: boolean) => {
      fake.hasUnconfirmed = value;
      tellChanged();
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the chat following the app's presence", () => {
  it("is told each time the app leaves the front and comes back to it, whether or not its connection was kept", () => {
    const t = setup();
    t.setState("background");
    t.setState("active");
    expect(t.fronts).toEqual([false, true]);
    t.setState("background");
    vi.advanceTimersByTime(BACKGROUND_GRACE_MS);
    t.setState("active");
    expect(t.fronts).toEqual([false, true, false, false, true]);
  });

  it("closes the views before it lets go of the chat when the grace ends", () => {
    const t = setup();
    t.setState("background");
    expect(t.log).toEqual(["chat.setHidden true"]);
    vi.advanceTimersByTime(BACKGROUND_GRACE_MS);
    expect(t.log).toEqual(["chat.setHidden true", "views.closeAll", "chat.stop"]);
  });

  it("closes the views first with nothing held too, where the chat is let go of at once", () => {
    const t = setup({ holding: false });
    t.setState("background");
    expect(t.log).toEqual(["views.closeAll", "chat.stop"]);
  });

  it("ends the grace when the connection closes inside it, and starts the chat at once on the return rather than asking a dead socket", () => {
    const t = setup();
    t.setState("background");
    vi.advanceTimersByTime(5_800);
    t.close();
    expect(t.log).toEqual(["chat.setHidden true", "views.closeAll", "chat.stop"]);
    t.setState("active");
    expect(t.log.slice(3)).toEqual(["chat.setHidden false", "chat.start"]);
  });

  it("hears a connection closing in front as nothing to end", () => {
    const t = setup();
    t.close();
    expect(t.log).toEqual([]);
    expect(t.presence.isAway()).toBe(false);
  });
  it("tells the keeper a view is held when the connection becomes able to be told the app is hidden, not only at the next change of the app's state", () => {
    const t = setup({ ready: false });
    // a view is held but the connection is not open: nothing can be kept
    expect(t.keeperWords.at(-1)).toBe(false);
    t.takes(true);
    expect(t.keeperWords.at(-1)).toBe(true);
    t.takes(false);
    expect(t.keeperWords.at(-1)).toBe(false);
  });
});

describe("the desktop app's chat while its window is out of sight", () => {
  it("never lets go of the chat, nor tells the server it is hidden, when the window is hidden with a view held", () => {
    const t = setup({ staysConnected: true });
    t.setState("background");
    vi.advanceTimersByTime(BACKGROUND_GRACE_MS * 3);
    expect(t.log).toEqual(["views.closeAll"]);
    expect(t.log).not.toContain("chat.stop");
    expect(t.log).not.toContain("chat.setHidden true");
  });

  it("never lets go of the chat when the window is hidden with nothing held, where a phone's would be let go of at once", () => {
    const t = setup({ holding: false, staysConnected: true });
    t.setState("background");
    expect(t.presence.isAway()).toBe(true);
    expect(t.log).toEqual(["views.closeAll"]);
  });

  it("starts the chat when the window is shown again (a running connection ignores it)", () => {
    const t = setup({ holding: false, staysConnected: true });
    t.setState("background");
    vi.advanceTimersByTime(5_000);
    t.setState("active");
    expect(t.log).toEqual(["views.closeAll", "chat.setHidden false", "chat.start"]);
  });

  it("leaves a phone's behaviour exactly as it was, with the exception off or unsaid", () => {
    for (const staysConnected of [false, undefined]) {
      const t = setup({ staysConnected });
      t.setState("background");
      vi.advanceTimersByTime(BACKGROUND_GRACE_MS);
      expect(t.log).toEqual(["chat.setHidden true", "views.closeAll", "chat.stop"]);
      const none = setup({ holding: false, staysConnected });
      none.setState("background");
      expect(none.log).toEqual(["views.closeAll", "chat.stop"]);
    }
  });
});

describe("a message that waits for its ack when the app leaves the screen", () => {
  // breaks if nothing holds the connection for an unconfirmed message: it is let go of at once, and your Sylo hears nothing until the person is back
  it("keeps an open connection through the grace, told hidden, though no view is held; lets go a moment after the ack", () => {
    const t = setup({ holding: false, unconfirmed: true });
    t.setState("background");
    expect(t.log).toEqual(["chat.setHidden true"]);
    vi.advanceTimersByTime(5_000);
    expect(t.log).toEqual(["chat.setHidden true"]);
    t.unconfirmed(false);
    vi.advanceTimersByTime(RECHECK_MS);
    expect(t.log).toEqual(["chat.setHidden true", "views.closeAll", "chat.stop"]);
  });

  // breaks if only an open connection can be held: a send while reconnecting is the case that needs it most
  it("keeps a connection that is not open yet through the grace, so it can open and send the message while the phone is locked", () => {
    const t = setup({ holding: false, ready: false, open: false, unconfirmed: true });
    t.setState("background");
    expect(t.log).toEqual(["chat.setHidden true"]);
    vi.advanceTimersByTime(BACKGROUND_GRACE_MS - 1);
    expect(t.log).not.toContain("chat.stop");
    vi.advanceTimersByTime(1);
    expect(t.log).toEqual(["chat.setHidden true", "views.closeAll", "chat.stop"]);
  });

  // breaks if a waiting message tells the device's native keeper: on iOS it covers the window whenever the app goes inactive (Control Center, Face ID, the
  // app switcher), and on Android it runs a service; both are a live view's, not a message's
  it("never tells the device's keeper it holds anything, open or opening, in front or away", () => {
    for (const open of [true, false]) {
      const t = setup({ holding: false, ready: open, open, unconfirmed: true });
      t.unconfirmed(true);
      t.setState("background");
      vi.advanceTimersByTime(5_000);
      t.setState("active");
      t.unconfirmed(false);
      expect(t.keeperWords.length).toBeGreaterThan(0);
      expect(t.keeperWords.every((held) => !held)).toBe(true);
    }
  });

  it("tells the keeper of a view as it did, by the view and the connection alone, a message waiting or not", () => {
    const t = setup({ holding: true, ready: false, open: false, unconfirmed: true });
    expect(t.keeperWords.at(-1)).toBe(false);
    t.opens(true);
    expect(t.keeperWords.at(-1)).toBe(true);
  });

  it("lets go at once, as before, of an open connection whose server can't be told it is hidden", () => {
    const t = setup({ holding: false, ready: false, open: true, unconfirmed: true });
    t.setState("background");
    expect(t.log).toEqual(["views.closeAll", "chat.stop"]);
  });

  it("lets go a moment after the connection it kept opens on a server that can't be told", () => {
    const t = setup({ holding: false, ready: false, open: false, unconfirmed: true });
    t.setState("background");
    expect(t.log).toEqual(["chat.setHidden true"]);
    // it opened below minor 189, the message not acknowledged yet
    t.opens(false);
    vi.advanceTimersByTime(RECHECK_MS);
    expect(t.log).toEqual(["chat.setHidden true", "views.closeAll", "chat.stop"]);
  });
});

describe("the web's chat when its tab is hidden", () => {
  // breaks if the web lets go of its connection at every hide: each return is then a new connection and a whole sync
  it("keeps an open connection through the grace, told hidden, and a return inside it only asks the connection", () => {
    const t = setup({ holding: false, keepsOpenWhileHidden: true });
    t.setState("background");
    expect(t.log).toEqual(["chat.setHidden true"]);
    vi.advanceTimersByTime(5_000);
    t.setState("active");
    expect(t.log).toEqual(["chat.setHidden true", "chat.setHidden false", "chat.retryNow true"]);
    expect(t.log).not.toContain("chat.stop");
  });

  it("lets go when the grace ends, as a phone does with a view held", () => {
    const t = setup({ holding: false, keepsOpenWhileHidden: true });
    t.setState("background");
    vi.advanceTimersByTime(BACKGROUND_GRACE_MS);
    expect(t.log).toEqual(["chat.setHidden true", "views.closeAll", "chat.stop"]);
  });

  it("lets go at once of a connection that isn't open, or whose server can't be told", () => {
    const closed = setup({ holding: false, keepsOpenWhileHidden: true, ready: false, open: false });
    closed.setState("background");
    expect(closed.log).toEqual(["views.closeAll", "chat.stop"]);
    const older = setup({ holding: false, keepsOpenWhileHidden: true, ready: false, open: true });
    older.setState("background");
    expect(older.log).toEqual(["views.closeAll", "chat.stop"]);
  });
});

/** A chat store on sockets the test opens, followed by the app's presence as the app follows it: the real store, the real presence. */
function followedChat(platform: { readonly keepsOpenWhileHidden?: boolean } = {}) {
  const sockets: FakeSocket[] = [];
  const synced = new Set<FakeSocket>();
  let next = 0;
  const store = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: () => {
      const socket = new FakeSocket();
      // a reachable server answers each ping on an open connection at once (the sync's barrier is answered with the sync)
      const send = socket.send.bind(socket);
      socket.send = (data: string) => {
        send(data);
        if (socket.sent.at(-1)?.type === "ping" && socket.readyState === 1 && socket.sent.some((frame) => frame.type === "hello") && synced.has(socket)) {
          queueMicrotask(() => socket.receive({ type: "pong" }));
        }
      };
      sockets.push(socket);
      return socket;
    },
    newId: () => {
      next += 1;
      return `msg-${next}`;
    },
    random: () => 0.5,
    now: () => AT,
  });
  let appState: (state: string) => void = () => undefined;
  const presence = createAppPresence({
    onState: (listener) => {
      appState = listener;
      return () => undefined;
    },
    later: (ms, run) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  });
  followPresence(store, presence, platform);
  const welcome: ServerFrame[] = [
    { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR, caps: ADVERTISED_CAPS.filter((cap) => cap !== "guest_view") },
    { type: "presence", state: "idle", since: AT },
    { type: "pong" },
  ];
  /** The server answers as a reachable one does: each socket the chat made and the server has not answered yet is accepted and synced. */
  const answer = async () => {
    for (let n = 0; n < 50; n += 1) {
      await Promise.resolve();
    }
    for (const socket of sockets) {
      if (socket.readyState === 0) {
        socket.accept();
        socket.receive(...welcome);
        synced.add(socket);
      }
    }
  };
  const sent = () => sockets.flatMap((socket) => socket.sent);
  return { store, sockets, answer, sent, state: (state: string) => appState(state) };
}

describe("the chat, its connection and the app's presence, end to end", () => {
  // the count the brief asks for: full syncs (a `hello` each) over ten hides of the tab
  it("runs no new sync for ten short hides of a web tab", async () => {
    const t = followedChat({ keepsOpenWhileHidden: true });
    t.store.start();
    await t.answer();
    expect(t.sent().filter((frame) => frame.type === "hello")).toHaveLength(1);
    for (let hide = 0; hide < 10; hide += 1) {
      t.state("background");
      await vi.advanceTimersByTimeAsync(5_000);
      t.state("active");
      await t.answer();
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(t.sent().filter((frame) => frame.type === "hello")).toHaveLength(1);
    expect(t.sockets).toHaveLength(1);
    t.store.stop();
  });

  // breaks if the phone's connection is let go of with a message unconfirmed: your Sylo would hear it only when the person is back
  it("sends a message written while reconnecting once the connection opens with the phone locked, then lets go after the ack", async () => {
    const t = followedChat();
    t.store.start();
    for (let n = 0; n < 50; n += 1) {
      await Promise.resolve();
    }
    expect(t.sockets).toHaveLength(1);
    t.store.send("Tell Ana I'm late");
    t.state("background");
    vi.advanceTimersByTime(2_000);
    // the server is reachable again, the phone still locked
    await t.answer();
    expect(t.sent().filter((frame) => frame.type === "send")).toEqual([{ type: "send", clientMessageId: "msg-1", text: "Tell Ana I'm late" }]);
    expect(t.sent().filter((frame) => frame.type === "visibility")).toEqual([{ type: "visibility", hidden: true }]);
    expect(t.store.getSnapshot().isOpen).toBe(true);
    t.sockets[0]?.receive({ type: "ack", clientMessageId: "msg-1", seq: 1, at: AT });
    vi.advanceTimersByTime(RECHECK_MS);
    expect(t.store.getSnapshot().isOpen).toBe(false);
  });
});

describe("a wake of the running desktop app", () => {
  it("connects now when the connection is not there, and only asks quickly when it is", () => {
    const log: string[] = [];
    const heard = new Set<() => void>();
    const stop = followWake({ retryNow: (quick) => void log.push(`chat.retryNow ${quick === true}`) }, (listener) => {
      heard.add(listener);
      return () => heard.delete(listener);
    });
    expect(log).toEqual([]);
    for (const listener of heard) {
      listener();
    }
    expect(log).toEqual(["chat.retryNow true"]);
    stop();
    expect(heard.size).toBe(0);
  });
});
