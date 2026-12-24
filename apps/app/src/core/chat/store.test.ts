import { ADVERTISED_CAPS, CAPS_MINOR } from "@sylo/protocol/client/caps";
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import {
  BROWSER_VIEW_MINOR,
  CHAT_SEARCH_MINOR,
  type ClientFrame,
  FEED_VISUALS_MINOR,
  GREETING_MINOR,
  IDEAS_MINOR,
  KEEPING_MINOR,
  LABELS_MINOR,
  MAX_ARTICLE_BYTES,
  MESSAGES_NEWEST_MINOR,
  NOTE_SUBJECTS_MINOR,
  NOTES_MINOR,
  type NoteSubject,
  PAGE_RECEIPTS_MINOR,
  PAGES_MINOR,
  REPLY_MINOR,
  type ServerFrame,
  SOURCE_IMPORT_MINOR,
  SOURCES_MINOR,
  SPARKS_BREAKDOWN_MINOR,
  SPARKS_MINOR,
  TASK_KEY_MINOR,
} from "@sylo/protocol/client/frames";
import { RECEIPTS_MINOR } from "@sylo/protocol/client/receipts";
import { SESSION_MINOR, type SessionSigner } from "@sylo/protocol/client/session";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../../../app.json";
import { ConnectCore } from "../connect/connect-core.ts";
import type { DeviceSigner } from "../device/app-device.ts";
import { PeersReleases } from "../device/peers-release.ts";
import { appLog } from "../diagnostics/app-log.ts";
import type { ApprovalSigned } from "./approval.ts";
import { NoCredentials, type SocketLike } from "./connection.ts";
import {
  type AutonomyEvent,
  ChatStore,
  type ChatStoreOptions,
  type FeedEvent,
  type GreetingEvent,
  HELD_KEPT,
  type IdeasEvent,
  type KeepingEvent,
  type NoteEvent,
  type PageEvent,
  type ReceiptEvent,
  type RoutineEvent,
  type SigninEvent,
  type SourceEvent,
  type ViewEvent,
  viewUrlOf,
} from "./store.ts";

const AT = Date.UTC(2026, 9, 6, 12, 0, 0);
const AT_ISO = new Date(AT).toISOString();
const TOKEN = "t".repeat(40);

/** A WebSocket that never touches the network: the test opens it, feeds it frames and closes it, as the edge would. */
class FakeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  readonly sent: ClientFrame[] = [];
  readonly url: string;
  readonly protocols: string[];
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  closedWith: number | undefined;
  /** The link is dead without a close: nothing is answered. */
  mute = false;

  constructor(url: string, protocols: string[]) {
    this.url = url;
    this.protocols = protocols;
  }

  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (!decoded.ok) {
      throw new Error(`the app wrote a frame the server would refuse: ${decoded.code}`);
    }
    this.sent.push(decoded.frame);
    // the edge's runtime answers a ping without waking anyone: a socket that stays unanswered is `mute`
    if (decoded.frame.type === "ping" && !this.mute) {
      setTimeout(() => {
        if (this.readyState === 1 && !this.mute) {
          this.receive({ type: "pong" });
        }
      }, 50);
    }
  }

  close(code?: number): void {
    this.closedWith = code;
    this.readyState = 3;
  }

  accept(protocol = "sylo"): void {
    this.readyState = 1;
    this.protocol = protocol;
    this.onopen?.({});
  }

  receive(...frames: ServerFrame[]): void {
    for (const frame of frames) {
      this.onmessage?.({ data: encodeServerFrame(frame, SESSION_MINOR) });
    }
  }

  /** Frames said to a connection that named capabilities in its welcome, as a server that speaks them says them. */
  receiveWith(caps: readonly string[], ...frames: ServerFrame[]): void {
    for (const frame of frames) {
      this.onmessage?.({ data: encodeServerFrame(frame, { minor: CAPS_MINOR, caps: new Set(caps) }) });
    }
  }

  /** Frames said at a connection's minor above what the session speaks yet (a server that speaks ahead of the global minor). */
  receiveAt(minor: number, ...frames: ServerFrame[]): void {
    for (const frame of frames) {
      this.onmessage?.({ data: encodeServerFrame(frame, minor) });
    }
  }

  drop(code: number, reason?: string): void {
    this.readyState = 3;
    const event = reason === undefined ? { code } : { code, reason };
    this.onclose?.(event);
  }
}

function setup(
  token: () => Promise<string> = () => Promise.resolve(TOKEN),
  more: Pick<ChatStoreOptions, "signer" | "heldToken" | "zone" | "locale" | "now" | "reportError"> = {},
) {
  const sockets: FakeSocket[] = [];
  let next = 0;
  const store = new ChatStore({
    ...more,
    url: "wss://edge.example.com/connect",
    token,
    socket: (url, protocols) => {
      const socket = new FakeSocket(url, protocols);
      sockets.push(socket);
      return socket;
    },
    newId: () => {
      next += 1;
      return `msg-${next}`;
    },
    random: () => 0.5,
    now: () => AT,
    ...(more.now === undefined ? {} : { now: more.now }),
  });
  return { store, sockets, latest: () => sockets.at(-1) };
}

async function opened(t: ReturnType<typeof setup>, latestSeq = 0): Promise<FakeSocket> {
  t.store.start();
  await vi.waitFor(() => expect(t.latest()).toBeDefined());
  const socket = t.latest();
  if (socket === undefined) {
    throw new Error("no socket");
  }
  socket.accept();
  socket.receive({ type: "welcome", minor: 0, latestSeq }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
  return socket;
}

/** Lets what the device answers come back: its presence key asks the person first, so an approval arrives after `approve` returns. */
const settled = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("connecting", () => {
  it("offers the sylo subprotocol with the token beside it, and says hello once the socket opens", async () => {
    const t = setup(undefined, { zone: () => "Europe/Lisbon", locale: () => "pt-PT" });
    const socket = await opened(t);
    expect(socket.url).toBe("wss://edge.example.com/connect");
    expect(socket.protocols).toEqual(["sylo", `sylo.bearer.${TOKEN}`]);
    // the highest minor the shared session speaks: named there, in the protocol, and nowhere in the app
    expect(socket.sent[0]).toEqual({
      type: "hello",
      minor: SESSION_MINOR,
      afterSeq: 0,
      client: `sylo-app/${app.expo.version}+literal+home-back+acts-first`,
      zone: "Europe/Lisbon",
      locale: "pt-PT",
      caps: ADVERTISED_CAPS.filter((name) => name !== "signin_answers"),
    });
    expect(t.store.getSnapshot().isOpen).toBe(true);
  });

  it("names builtin_skills in its hello, hears the built-in skills, and sends a switch only where the connection speaks it", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    expect(socket.sent[0]).toMatchObject({ type: "hello", caps: expect.arrayContaining(["builtin_skills"]) });
    expect(t.store.builtinSkillSet("brief", false)).toBe(false);
    const heard: unknown[] = [];
    t.store.onBuiltinSkills((frame) => heard.push(frame));
    const items = [{ id: "brief", title: "Brief", subtitle: "A short morning read", asks: ["What should it cover?"], needs: [] }];
    socket.receiveWith(
      ["builtin_skills"],
      { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["builtin_skills"] },
      { type: "builtin_skills", on: true, items },
      { type: "pong" },
    );
    expect(heard).toEqual([{ type: "builtin_skills", on: true, items }]);
    expect(t.store.builtinSkills).toEqual({ type: "builtin_skills", on: true, items });
    expect(t.store.builtinSkillSet("brief", false)).toBe(true);
    expect(socket.sent.at(-1)).toEqual({ type: "builtin_skill_set", id: "brief", on: false });
  });

  it("makes a new connection that names signin_answers once the device can answer a sign-in, and not again for the same word", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    expect(socket.sent[0]).toMatchObject({ type: "hello", caps: ADVERTISED_CAPS.filter((name) => name !== "signin_answers") });
    // a welcome of the minor that takes caps, so the next hello names them again
    socket.receive(
      { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: [] },
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    );
    t.store.answersSignins(false);
    expect(t.sockets).toHaveLength(1);
    t.store.answersSignins(true);
    await vi.waitFor(() => expect(t.sockets).toHaveLength(2));
    const again = await accepted(t);
    expect(again.sent[0]).toMatchObject({ type: "hello", caps: ADVERTISED_CAPS });
    t.store.answersSignins(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.sockets).toHaveLength(2);
  });

  it("stops at a server that answers another subprotocol", async () => {
    const t = setup();
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    t.latest()?.accept("other");
    expect(t.store.getSnapshot().status).toEqual({ kind: "wrong_protocol" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.sockets).toHaveLength(1);
  });

  it("asks for a token on every attempt and reconnects after a drop, waiting longer after each failure", async () => {
    const token = vi.fn(() => Promise.resolve(TOKEN));
    const t = setup(token);
    const first = await opened(t);
    first.drop(1006);
    expect(t.store.getSnapshot().status).toEqual({ kind: "retrying", attempt: 1, delayMs: 500, wasOpened: true });
    expect(t.store.getSnapshot().isOpen).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(t.sockets).toHaveLength(2);
    t.latest()?.drop(1006);
    expect(t.store.getSnapshot().status).toMatchObject({ kind: "retrying", attempt: 2, delayMs: 1000, wasOpened: false });
    expect(token).toHaveBeenCalledTimes(2);
  });

  it("comes back quickly after a restart", async () => {
    const t = setup();
    const socket = await opened(t);
    socket.drop(1001);
    // within two seconds, at a moment of its own (the tests' random is a half)
    expect(t.store.getSnapshot().status).toMatchObject({ kind: "retrying", delayMs: 1125 });
  });

  // Breaks if a restart of the person's own Sylo (moved to their computer, an import taken, a fresh start), which they wait on, waits out the
  // spread meant for a restart every client hears at once.
  for (const reason of ["moved", "imported", "reset"]) {
    it(`comes back after a quarter of a second from its own Sylo's restart, closed as ${reason}`, async () => {
      const t = setup();
      const socket = await opened(t);
      socket.drop(1001, reason);
      expect(t.store.getSnapshot().status).toMatchObject({ kind: "retrying", delayMs: 250 });
    });
  }

  it("has the history only once the replay after the welcome has landed, and keeps it through a reconnect", async () => {
    const t = setup();
    expect(t.store.getSnapshot().hasSynced).toBe(false);
    t.store.start();
    const socket = await accepted(t);
    socket.receive({ type: "welcome", minor: 0, latestSeq: 1 }, { type: "presence", state: "idle", since: AT });
    expect(t.store.getSnapshot().hasSynced).toBe(false);
    socket.receive({ type: "message", seq: 1, at: AT, from: "sylo", text: "Morning!", messageId: "m-1" }, { type: "pong" });
    expect(t.store.getSnapshot().hasSynced).toBe(true);
    socket.drop(1006);
    await vi.advanceTimersByTimeAsync(500);
    (await accepted(t)).receive({ type: "welcome", minor: 0, latestSeq: 1 });
    expect(t.store.getSnapshot().hasSynced).toBe(true);
  });

  it("stops asking when there are no credentials to connect with", async () => {
    const t = setup(() => Promise.reject(new NoCredentials("no_account")));
    t.store.start();
    await vi.waitFor(() => expect(t.store.getSnapshot().status).toEqual({ kind: "no_credentials", reason: "no_account" }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.sockets).toHaveLength(0);
  });

  it("opens one socket when the app comes back while a token is on its way", async () => {
    const tokens: ((token: string) => void)[] = [];
    const t = setup(() => new Promise<string>((resolve) => tokens.push(resolve)));
    t.store.start();
    // back from Face ID or Control Center: inactive, then active, with the first attempt still asking for its token
    t.store.retryNow();
    t.store.retryNow();
    for (const resolve of tokens) {
      resolve(TOKEN);
    }
    await settled();
    expect(tokens).toHaveLength(1);
    expect(t.sockets).toHaveLength(1);
  });

  it("lets a token asked for before a stop open nothing, and the attempt after the next start open the one socket", async () => {
    const tokens: ((token: string) => void)[] = [];
    const t = setup(() => new Promise<string>((resolve) => tokens.push(resolve)));
    t.store.start();
    // to the background while the token is on its way, and back before it comes
    t.store.stop();
    t.store.start();
    expect(tokens).toHaveLength(2);
    tokens[0]?.(TOKEN);
    await settled();
    expect(t.sockets).toHaveLength(0);
    tokens[1]?.(TOKEN);
    await settled();
    expect(t.sockets).toHaveLength(1);
    t.latest()?.accept();
    expect(t.store.getSnapshot().isOpen).toBe(false);
    t.latest()?.receive({ type: "welcome", minor: 0, latestSeq: 0 });
    expect(t.store.getSnapshot().isOpen).toBe(true);
  });

  it("starts nothing more when started twice", async () => {
    const t = setup();
    t.store.start();
    t.store.start();
    await settled();
    expect(t.sockets).toHaveLength(1);
  });

  it("asks an idle connection after a second of quiet, and gives up on one whose ping stays unanswered for three", async () => {
    const t = setup();
    const socket = await opened(t);
    socket.mute = true;
    const pings = () => socket.sent.filter((frame) => frame.type === "ping").length;
    const barrier = pings();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pings()).toBe(barrier);
    await vi.advanceTimersByTimeAsync(500);
    expect(pings()).toBe(barrier + 1);
    // said down within a second of the ping, though the socket is kept for the rest of its wait
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.store.getSnapshot().isLinkDown).toBe(true);
    expect(socket.closedWith).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(socket.closedWith).toBe(1000);
    expect(t.store.getSnapshot().status).toMatchObject({ kind: "retrying", wasOpened: true });
  });

  it("tries to reach your Sylo at once when a message is written while the connection is away", async () => {
    const t = setup();
    const socket = await opened(t);
    // three failed attempts: the next waits four seconds
    socket.drop(1006);
    for (const wait of [500, 1000, 2000]) {
      await vi.advanceTimersByTimeAsync(wait);
      t.latest()?.drop(1006);
    }
    expect(t.store.getSnapshot().status).toMatchObject({ kind: "retrying", delayMs: 4000 });
    const before = t.sockets.length;
    t.store.send("are you there?");
    await settled();
    expect(t.sockets).toHaveLength(before + 1);
    t.latest()?.accept();
    t.latest()?.receive({ type: "welcome", minor: 0, latestSeq: 0 });
    expect(t.latest()?.sent.some((frame) => frame.type === "send")).toBe(true);
  });

  it("keeps a connection whose pings are answered", async () => {
    const t = setup();
    const socket = await opened(t);
    for (let round = 0; round < 8; round += 1) {
      await vi.advanceTimersByTimeAsync(2_500);
      expect(socket.sent.at(-1)).toEqual({ type: "ping" });
    }
    await vi.advanceTimersByTimeAsync(20_000);
    expect(socket.closedWith).toBeUndefined();
    expect(t.store.getSnapshot().isLinkDown).toBeUndefined();
  });

  it("asks an open connection whether it's still there when the app comes back, and lets it go when nothing answers", async () => {
    const t = setup();
    const socket = await opened(t);
    socket.mute = true;
    await vi.advanceTimersByTimeAsync(1_000);
    const sent = socket.sent.length;
    t.store.retryNow();
    expect(socket.sent.slice(sent)).toEqual([{ type: "ping" }]);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(socket.closedWith).toBe(1000);
    expect(t.store.getSnapshot().status).toMatchObject({ kind: "retrying", wasOpened: true });
  });

  it("gives up within seconds on a socket that goes silent mid-reply, and connects again", async () => {
    const t = setup();
    const socket = await opened(t);
    await vi.advanceTimersByTimeAsync(1_000);
    socket.receive({ type: "delta", messageId: "m-1", text: "Built it, it's at" });
    const sent = socket.sent.length;
    // the network went away under the socket: nothing more comes, and nothing says so
    socket.mute = true;
    await vi.advanceTimersByTimeAsync(2_500);
    expect(socket.sent.slice(sent)).toEqual([{ type: "ping" }]);
    // five and a half seconds after its last words the socket is given up on, and another is on its way within the second
    await vi.advanceTimersByTimeAsync(3_000);
    expect(socket.closedWith).toBe(1000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.sockets).toHaveLength(2);
  });

  it("keeps a socket that answers while your Sylo is quiet mid-turn, and lets a cut-off reply's silence be", async () => {
    const t = setup();
    const socket = await opened(t);
    let answered = socket.sent.length;
    /** `ms` pass a second at a time, each ping answered as the edge's runtime answers it; how many pings went out. */
    const pass = async (ms: number): Promise<number> => {
      let pings = 0;
      for (let at = 0; at < ms; at += 1_000) {
        await vi.advanceTimersByTimeAsync(1_000);
        const fresh = socket.sent.slice(answered).filter((frame) => frame.type === "ping").length;
        answered = socket.sent.length;
        pings += fresh;
        if (fresh > 0) {
          socket.receive({ type: "pong" });
        }
      }
      return pings;
    };
    socket.receive({ type: "presence", state: "thinking", since: AT }, { type: "delta", messageId: "m-1", text: "On it" });
    // a command takes ten seconds: the connection is asked after every few quiet seconds, and kept
    expect(await pass(10_000)).toBeGreaterThanOrEqual(2);
    expect(socket.closedWith).toBeUndefined();
    // the turn is over and its words stopped without their message: asked after the same quiet as any, and kept while it answers
    socket.receive({ type: "presence", state: "idle", since: AT });
    expect(await pass(25_000)).toBeGreaterThanOrEqual(2);
    expect(socket.closedWith).toBeUndefined();
  });

  /** Your Sylo's rows as the screen has them: the words, and whether they are still being written. */
  const replies = (t: ReturnType<typeof setup>) =>
    t.store.getSnapshot().items.flatMap((item) => (item.kind === "sylo" ? [{ text: item.text, streaming: item.isStreaming === true }] : []));

  it("keeps a reply on screen while the connection comes back, and its catch-up goes on from it word for word", async () => {
    const t = setup();
    const socket = await opened(t);
    socket.receive({ type: "presence", state: "thinking", since: AT }, { type: "delta", messageId: "m-1", text: "Built it, it's at" });
    const shown: string[] = [];
    const unsubscribe = t.store.subscribe(() => {
      shown.push(
        replies(t)
          .map((reply) => reply.text)
          .join("|"),
      );
    });
    // the network goes away under the socket: it is given up on, and another opens; all the while the reply stays as it stood
    socket.mute = true;
    await vi.advanceTimersByTimeAsync(6_600);
    expect(socket.closedWith).toBe(1000);
    const second = t.latest();
    expect(second).not.toBe(socket);
    second?.accept();
    // the sync's catch-up is the reply's text so far (rule 22, sync item 5): it takes the place of what was shown, never adds to it
    second?.receive(
      { type: "welcome", minor: 0, latestSeq: 0 },
      { type: "presence", state: "thinking", since: AT },
      { type: "delta", messageId: "m-1", text: "Built it, it's at ~/Sylo/map" },
      { type: "pong" },
    );
    second?.receive({ type: "delta", messageId: "m-1", text: ".html" });
    unsubscribe();
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.every((text) => text.startsWith("Built it, it's at"))).toBe(true);
    expect(replies(t)).toEqual([{ text: "Built it, it's at ~/Sylo/map.html", streaming: true }]);
  });

  it("shows a reply cut off by a dropped connection once, whole, when it was finished while the connection was away", async () => {
    const t = setup();
    const socket = await opened(t);
    socket.receive({ type: "presence", state: "thinking", since: AT }, { type: "delta", messageId: "m-1", text: "Built it" });
    socket.readyState = 3;
    socket.onclose?.({ code: 1006 });
    expect(replies(t)).toEqual([{ text: "Built it", streaming: true }]);
    await vi.advanceTimersByTimeAsync(1_000);
    const second = t.latest();
    second?.accept();
    second?.receive(
      { type: "welcome", minor: 0, latestSeq: 1 },
      { type: "message", seq: 1, at: AT, from: "sylo", text: "Built it, it's at ~/Sylo/map.html", messageId: "m-1" },
      { type: "presence", state: "idle", since: AT },
    );
    expect(replies(t)).toEqual([{ text: "Built it, it's at ~/Sylo/map.html", streaming: false }]);
    second?.receive({ type: "pong" });
    expect(replies(t)).toEqual([{ text: "Built it, it's at ~/Sylo/map.html", streaming: false }]);
  });

  it("lets go of a cut-off reply once the sync says nothing more of it", async () => {
    const t = setup();
    const socket = await opened(t);
    socket.receive({ type: "presence", state: "thinking", since: AT }, { type: "delta", messageId: "m-1", text: "Built it" });
    socket.readyState = 3;
    socket.onclose?.({ code: 1006 });
    await vi.advanceTimersByTimeAsync(1_000);
    const second = t.latest();
    second?.accept();
    second?.receive({ type: "welcome", minor: 0, latestSeq: 0 }, { type: "presence", state: "idle", since: AT });
    expect(replies(t)).toEqual([{ text: "Built it", streaming: true }]);
    second?.receive({ type: "pong" });
    expect(replies(t)).toEqual([]);
  });

  it("gives a new socket's sync its time, whatever the socket before it was waiting on", async () => {
    const t = setup();
    const socket = await opened(t);
    socket.receive({ type: "presence", state: "thinking", since: AT }, { type: "delta", messageId: "m-1", text: "Built" });
    socket.mute = true;
    await vi.advanceTimersByTimeAsync(6_600);
    const second = t.latest();
    expect(second).not.toBe(socket);
    second?.accept();
    // a cold or busy edge, or a weak link: the welcome takes six seconds, and the socket is kept for it
    await vi.advanceTimersByTimeAsync(6_000);
    expect(second?.closedWith).toBeUndefined();
    second?.receive({ type: "welcome", minor: 0, latestSeq: 0 }, { type: "presence", state: "thinking", since: AT }, { type: "pong" });
    expect(t.sockets).toHaveLength(2);
  });

  it("asks a slow but live link at its own pace: a minute of a turn's tool calls opens at most one more socket", async () => {
    const t = setup();
    const first = await opened(t);
    first.receive({ type: "presence", state: "thinking", since: AT });
    const answered = new Map<FakeSocket, number>([[first, first.sent.length]]);
    for (let ms = 0; ms < 60_000; ms += 500) {
      await vi.advanceTimersByTimeAsync(500);
      const socket = t.latest();
      if (socket === undefined) {
        continue;
      }
      if (socket.readyState === 0) {
        socket.accept();
        answered.set(socket, socket.sent.length);
        // every answer of this link takes four seconds: the sync's barrier too
        setTimeout(() => {
          if (socket.readyState === 1) {
            socket.receive({ type: "welcome", minor: 0, latestSeq: 0 }, { type: "presence", state: "thinking", since: AT }, { type: "pong" });
          }
        }, 4_000);
        continue;
      }
      const from = answered.get(socket) ?? 0;
      if (socket.sent.slice(from).some((frame) => frame.type === "ping")) {
        answered.set(socket, socket.sent.length);
        setTimeout(() => {
          if (socket.readyState === 1) {
            socket.receive({ type: "pong" });
          }
        }, 4_000);
      }
    }
    expect(t.sockets.length).toBeLessThanOrEqual(2);
  });

  it("keeps an open connection that answers when the app comes back", async () => {
    const t = setup();
    const socket = await opened(t);
    t.store.retryNow();
    socket.receive({ type: "pong" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(socket.closedWith).toBeUndefined();
    expect(t.sockets).toHaveLength(1);
  });
});

describe("the thread never blocks", () => {
  it("takes messages while offline and while your Sylo replies, and sends them in order once open", async () => {
    const t = setup();
    t.store.send("first");
    t.store.send("second");
    expect(t.store.getSnapshot().items.map((item) => item.kind === "person" && item.status)).toEqual(["sending", "sending"]);
    const socket = await opened(t);
    expect(socket.sent.filter((frame) => frame.type === "send")).toEqual([
      { type: "send", clientMessageId: "msg-1", text: "first" },
      { type: "send", clientMessageId: "msg-2", text: "second" },
    ]);
    socket.receive({ type: "presence", state: "thinking", since: AT }, { type: "delta", messageId: "m-1", text: "On" });
    expect(t.store.getSnapshot().isReplying).toBe(true);
    t.store.send("third, mid-reply");
    expect(socket.sent.at(-1)).toEqual({ type: "send", clientMessageId: "msg-3", text: "third, mid-reply" });
  });

  it("keeps a refused message in the thread and sends it again on a press, in its thread and with its quote", async () => {
    const t = setup();
    const socket = await opened(t);
    t.store.send("where is it?", { thread: "side-1", replyTo: { messageId: "m-7", quote: "the order" } });
    socket.receive({ type: "error", code: "invalid_frame", version: "1.21", clientMessageId: "msg-1" });
    // not dropped: it stays, as not sent
    expect(t.store.getSnapshot().items.map((item) => item.kind === "person" && item.status)).toEqual(["not_sent"]);
    expect(t.store.resend("p:msg-1")).toBe(true);
    // (this test's connection is of a minor below replies: the frame leaves the quote out, the row still holds it)
    expect(socket.sent.at(-1)).toEqual({ type: "send", clientMessageId: "msg-2", text: "where is it?", thread: "side-1" });
    // the refused row is replaced by the new one, never shown twice
    expect(t.store.getSnapshot().items.map((item) => item.kind === "person" && [item.key, item.status, item.replyToId])).toEqual([
      ["p:msg-2", "sending", "m-7"],
    ]);
    expect(t.store.resend("p:msg-1")).toBe(false);
  });

  it("Delete under a refused message takes its row out of the thread, and does nothing for one that was not refused", async () => {
    const t = setup();
    const socket = await opened(t);
    t.store.send("never mind");
    expect(t.store.discardRefused("p:msg-1")).toBe(false);
    socket.receive({ type: "error", code: "invalid_frame", version: "1.21", clientMessageId: "msg-1" });
    expect(t.store.getSnapshot().items.map((item) => item.kind === "person" && item.status)).toEqual(["not_sent"]);
    expect(t.store.discardRefused("p:msg-1")).toBe(true);
    expect(t.store.getSnapshot().items.filter((item) => item.kind === "person")).toEqual([]);
    expect(t.store.resend("p:msg-1")).toBe(false);
  });

  it("keeps the refused row when the send again is turned away, so the words are never lost, and drops it once the new send is queued", async () => {
    const t = setup();
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    const first = t.latest();
    first?.accept();
    first?.receive({ type: "welcome", minor: 43, latestSeq: 0, serverMinor: 43 }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
    t.store.sendAttached("look at this", ["att-1"]);
    first?.receive({ type: "error", code: "invalid_frame", version: "1.21", clientMessageId: "msg-1" });
    const rows = () => t.store.getSnapshot().items.map((item) => item.kind === "person" && [item.key, item.status, item.text]);
    expect(rows()).toEqual([["p:msg-1", "not_sent", "look at this"]]);
    // the connection comes back to a Sylo older than attachments: the session turns the new send away and queues nothing
    first?.drop(1006);
    await vi.advanceTimersByTimeAsync(500);
    t.latest()?.accept();
    t.latest()?.receive({ type: "welcome", minor: 0, latestSeq: 0 }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
    expect(t.store.resend("p:msg-1")).toBe(true);
    expect(rows()).toEqual([["p:msg-1", "not_sent", "look at this"]]);
    // and it can be pressed again: nothing was taken out of the thread
    expect(t.store.resend("p:msg-1")).toBe(true);
    expect(rows()).toEqual([["p:msg-1", "not_sent", "look at this"]]);
  });

  it("sends a refused steer to the chat, where a message always starts a turn, and a message that was never refused is not sent twice", async () => {
    const t = setup();
    const socket = await opened(t);
    t.store.steer("run-1", "yes, go on");
    expect(t.store.resend("p:msg-1")).toBe(false);
    socket.receive({ type: "error", code: "invalid_frame", version: "1.21", clientMessageId: "msg-1" });
    expect(t.store.resend("p:msg-1")).toBe(true);
    expect(socket.sent.at(-1)).toEqual({ type: "send", clientMessageId: "msg-2", text: "yes, go on" });
  });

  it("stops the reply, and a run, without stopping the other", async () => {
    const t = setup();
    const socket = await opened(t);
    socket.receive({ type: "run_start", runId: "run-1", title: "Finding dentists", at: AT }, { type: "presence", state: "thinking", since: AT });
    t.store.stopTurn();
    t.store.stopRun("run-1");
    expect(socket.sent.slice(-2)).toEqual([{ type: "stop" }, { type: "stop", runId: "run-1" }]);
  });

  it("erases a side thread, asking until it's done, and tells which threads are erased", async () => {
    const t = setup();
    const socket = await opened(t, 2);
    t.store.eraseThread("side-1");
    expect(socket.sent.at(-1)).toEqual({ type: "erase_thread", thread: "side-1" });
    expect(t.store.getSnapshot()).toMatchObject({ erasing: ["side-1"], erased: [] });
    socket.receive({ type: "thread_erased", seq: 3, at: AT, thread: "side-1" });
    expect(t.store.getSnapshot()).toMatchObject({ erasing: [], erased: ["side-1"] });
    socket.receive({ type: "message", seq: 4, at: AT, from: "person", text: "Back again", clientMessageId: "other-4", thread: "side-1" });
    expect(t.store.getSnapshot().erased).toEqual([]);
  });

  it("deletes a message: hidden at once, sent at minor 52, asked again after a welcome, gone for good when your Sylo says so", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receive(
      { type: "welcome", minor: SESSION_MINOR, latestSeq: 2, serverMinor: SESSION_MINOR },
      { type: "message", seq: 1, at: AT, from: "person", text: "Mine", clientMessageId: "c-1" },
      { type: "message", seq: 2, at: AT, from: "sylo", text: "Yours", messageId: "m-2" },
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    );
    const words = () => t.store.getSnapshot().items.map((item) => (item.kind === "gap" ? "gap" : item.text));
    expect(t.store.canDeleteMessages).toBe(true);
    t.store.deleteMessage(2);
    expect(socket.sent.at(-1)).toEqual({ type: "delete_message", seq: 2 });
    expect(words()).toEqual(["Mine"]);
    socket.receive({ type: "message_deleted", seq: 3, at: AT, message: 2 });
    expect(words()).toEqual(["Mine"]);
    expect(t.store.getSnapshot().deletedMessages).toEqual([{ id: "m-2", words: "Yours" }]);
    // the other device deletes the person's: gone without this one asking
    socket.receive({ type: "message_deleted", seq: 4, at: AT, message: 1 });
    expect(words()).toEqual([]);
  });

  it("offers no deletion to a connection of a lower minor", async () => {
    const t = setup();
    const socket = await opened(t, 0);
    expect(t.store.canDeleteMessages).toBe(false);
    t.store.deleteMessage(2);
    expect(socket.sent.some((frame) => frame.type === "delete_message")).toBe(false);
  });

  it("steers a run and answers a card", async () => {
    const t = setup();
    const socket = await opened(t);
    socket.receive(
      { type: "run_start", runId: "run-1", title: "Finding dentists", at: AT },
      {
        type: "card",
        cardId: "card-1",
        kind: "choice",
        state: "open",
        title: "Which day?",
        options: [
          { id: "sat", label: "Saturday" },
          { id: "sun", label: "Sunday" },
        ],
        multiple: false,
        runId: "run-1",
      },
    );
    expect(t.store.getSnapshot().runs.map((run) => run.title)).toEqual(["Finding dentists"]);
    expect(t.store.getSnapshot().cards.map((card) => card.title)).toEqual(["Which day?"]);
    t.store.steer("run-1", "only near the office");
    t.store.answer("card-1", ["sun"]);
    expect(socket.sent.slice(-2)).toEqual([
      { type: "steer", clientMessageId: "msg-1", runId: "run-1", text: "only near the office" },
      { type: "card_answer", clientMessageId: "msg-2", cardId: "card-1", chosen: ["sun"] },
    ]);
  });

  it("steers a run from the side thread it was written in", async () => {
    const t = setup();
    const socket = await opened(t);
    socket.receive({ type: "run_start", runId: "run-1", title: "Finding dentists", at: AT, thread: "side-1" });
    t.store.steer("run-1", "only near the office", { thread: "side-1" });
    expect(socket.sent.at(-1)).toEqual({ type: "steer", clientMessageId: "msg-1", runId: "run-1", text: "only near the office", thread: "side-1" });
  });

  it("tells how each run started, changed and ended, before the snapshot that shows it", async () => {
    const t = setup();
    const socket = await opened(t);
    const heard: string[] = [];
    const stop = t.store.onRuns((event) => {
      const listed = t.store.getSnapshot().runs.some((run) => run.runId === event.run.runId);
      heard.push(`${event.kind} ${event.run.runId} ${event.kind === "run_end" ? event.outcome : event.run.state}${listed ? " listed" : ""}`);
    });
    socket.receive(
      { type: "run_start", runId: "run-1", title: "Finding dentists", at: AT },
      { type: "run_update", runId: "run-1", state: "waiting", label: "Which day?" },
      { type: "run_end", runId: "run-1", outcome: "failed", at: AT },
    );
    // each is heard while the snapshot still shows what was there before it
    expect(heard).toEqual(["run_start run-1 running", "run_update run-1 waiting listed", "run_end run-1 failed listed"]);
    expect(t.store.getSnapshot().runs).toEqual([]);
    // an end for a run this device never heard of says nothing, and nothing is heard once the listener is let go
    socket.receive({ type: "run_end", runId: "run-9", outcome: "done", at: AT });
    stop();
    socket.receive({ type: "run_start", runId: "run-2", title: "Booking", at: AT });
    expect(heard).toHaveLength(3);
  });

  it("tells the person once about input it couldn't send", async () => {
    const t = setup();
    await opened(t);
    t.store.send("");
    expect(t.store.getSnapshot().notice).toEqual({ kind: "not_sent", problem: "empty", id: 1 });
    t.store.send("x".repeat(16_001));
    expect(t.store.getSnapshot().notice).toEqual({ kind: "not_sent", problem: "too_long", id: 2 });
  });

  it("reads the notes frames of a Sylo that sends them and keeps nothing of them: no word in what it shows, nothing sent in answer", async () => {
    const t = setup();
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    const socket = t.latest();
    if (socket === undefined) {
      throw new Error("no socket");
    }
    socket.accept();
    // No screen lists notes yet (client protocol, rules 137 to 153): the frames come all the same, to every connection of minor 7.
    const canaries = ["cn-4c1e", "ct-8a2f", "cw-7d3b", "cv-2e9a"] as const;
    const [text, topic, was, wasTopic] = canaries;
    socket.receive(
      { type: "welcome", minor: 7, latestSeq: 0 },
      { type: "presence", state: "idle", since: AT },
      { type: "notes", store: "store-a", count: 2, changed: 100 },
      { type: "pong" },
    );
    const sent = socket.sent.length;
    const frames: ServerFrame[] = [
      { type: "note", note: 3, version: 1, at: AT, by: "sylo", text, topic, cause: "turn", seq: 1 },
      { type: "notes", store: "store-a", count: 3, changed: 200, after: 100 },
      { type: "note", note: 3, version: 2, at: AT, by: "sylo", text: `${text} again`, changed: AT, cause: "turn", was: { text: was, topic: wasTopic } },
      { type: "notes", store: "store-a", count: 3, changed: 300, after: 200 },
      { type: "note", note: 2, version: 2, gone: AT, cause: "run", runId: "run-1", was: { text: was } },
      { type: "notes", store: "store-a", count: 2, changed: 400, after: 300 },
      { type: "notes", store: "store-a", count: 0, changed: 500, after: 400, removed: { through: 3 } },
      // Frames only a client that asked would get: dropped too.
      { type: "notes_page", requestId: "never-asked", notes: [{ note: 9, version: 1, at: AT, by: "you", text }], more: false, store: "store-a" },
      { type: "note_result", opId: "never-sent", outcome: "done", notes: [9] },
      // Another store's marker, which makes a client that lists drop its list and ask again: this one lists nothing, and asks nothing.
      { type: "notes", store: "store-b", count: 5, changed: 0 },
    ];
    for (const frame of frames) {
      socket.receive(frame);
      const shown = JSON.stringify(t.store.getSnapshot());
      for (const canary of canaries) {
        expect(shown).not.toContain(canary);
      }
    }
    expect(socket.sent).toHaveLength(sent);
    expect(socket.closedWith).toBeUndefined();
    expect(t.store.getSnapshot()).toMatchObject({ isOpen: true, items: [] });
    expect(t.store.getSnapshot()).not.toHaveProperty("notes");
  });

  it("gives React a new snapshot only when something changed", async () => {
    const t = setup();
    const listener = vi.fn();
    t.store.subscribe(listener);
    const before = t.store.getSnapshot();
    expect(t.store.getSnapshot()).toBe(before);
    await opened(t);
    expect(listener).toHaveBeenCalled();
    expect(t.store.getSnapshot()).not.toBe(before);
  });
});

describe("a streamed reply costs the chat only what it changed", () => {
  const Choice: ServerFrame = {
    type: "card",
    cardId: "card-1",
    kind: "choice",
    state: "open",
    title: "Which day?",
    options: [
      { id: "sat", label: "Saturday" },
      { id: "sun", label: "Sunday" },
    ],
    multiple: false,
    runId: "run-1",
  };

  it("keeps every part of the snapshot a streamed word doesn't touch the same object", async () => {
    const t = setup();
    const socket = await opened(t);
    socket.receive(
      { type: "message", seq: 1, at: AT, from: "sylo", text: "Morning!", messageId: "m-1" },
      { type: "run_start", runId: "run-1", title: "Finding dentists", at: AT },
      Choice,
      { type: "presence", state: "thinking", since: AT },
      { type: "step", stepId: "step-1", state: "running", kind: "search", label: "Looking it up" },
      { type: "delta", messageId: "m-2", text: "On" },
    );
    const before = t.store.getSnapshot();
    socket.receive({ type: "delta", messageId: "m-2", text: " it" });
    const after = t.store.getSnapshot();
    expect(after.items).not.toBe(before.items);
    expect(after.items.at(-1)).toMatchObject({ kind: "sylo", text: "On it", isStreaming: true });
    // the committed message is the same row, and everything else is the same object
    expect(after.items[0]).toBe(before.items[0]);
    const kept = Object.keys(before).filter((key) => key !== "items");
    const moved = kept.filter((key) => !Object.is(before[key as keyof typeof before], after[key as keyof typeof after]));
    expect(moved).toEqual([]);
  });

  it("builds nothing and tells no one for a pong, a ping or a frame that says nothing", async () => {
    const t = setup();
    const socket = await opened(t);
    const listener = vi.fn();
    t.store.subscribe(listener);
    const before = t.store.getSnapshot();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(socket.sent.at(-1)).toEqual({ type: "ping" });
    socket.receive({ type: "pong" });
    expect(listener).not.toHaveBeenCalled();
    expect(t.store.getSnapshot()).toBe(before);
  });

  it("still shows what this device does with no connection, which says nothing back", async () => {
    const t = setup();
    const socket = await opened(t);
    socket.receive({ type: "routines", routines: [] });
    socket.drop(1006);
    const before = t.store.getSnapshot();
    t.store.send("Hello?");
    expect(t.store.getSnapshot().items.at(-1)).toMatchObject({ kind: "person", text: "Hello?", status: "sending" });
    expect(t.store.getSnapshot()).not.toBe(before);
  });
});

/** A device that signs a session for whatever activation it's shown: what it signs is the core's, which the web device's own tests cover. */
function fakeSigner() {
  const signedFor: string[] = [];
  let asked = 0;
  const signer: SessionSigner = {
    session: (activationKey) => {
      signedFor.push(activationKey);
      return { type: "session", intent: `intent-${activationKey}`, sealedKeys: `keys-${activationKey}` };
    },
  };
  return {
    signedFor,
    asked: () => asked,
    ask: () => {
      asked += 1;
      return Promise.resolve(signer);
    },
  };
}

const sessionFor = (activationKey: string): ClientFrame => ({ type: "session", intent: `intent-${activationKey}`, sealedKeys: `keys-${activationKey}` });

async function accepted(t: ReturnType<typeof setup>): Promise<FakeSocket> {
  await vi.waitFor(() => expect(t.latest()?.readyState).toBe(0));
  const socket = t.latest();
  if (socket === undefined) {
    throw new Error("no socket");
  }
  socket.accept();
  return socket;
}

describe("a token already held", () => {
  const Held = "h".repeat(40);

  it("opens the socket inside start() with it, and gives the view's endpoint with no wait on the token", async () => {
    const token = vi.fn(() => Promise.resolve(TOKEN));
    const t = setup(token, { heldToken: () => Held });
    t.store.start();
    expect(t.sockets).toHaveLength(1);
    expect(t.latest()?.protocols).toEqual(["sylo", `sylo.bearer.${Held}`]);
    expect(token).not.toHaveBeenCalled();
    const view = t.store.viewEndpoint();
    expect(token).not.toHaveBeenCalled();
    expect((await view).token).toBe(Held);
  });

  it("asks the token as ever when none is held, for the socket and for the view", async () => {
    const t = setup(undefined, { heldToken: () => undefined });
    t.store.start();
    expect(t.sockets).toHaveLength(0);
    await vi.waitFor(() => expect(t.sockets).toHaveLength(1));
    expect(t.latest()?.protocols).toEqual(["sylo", `sylo.bearer.${TOKEN}`]);
    expect((await t.store.viewEndpoint()).token).toBe(TOKEN);
  });

  it("does not take the first connection before the device's signer has answered: it waits for the signer, then for the token", async () => {
    const device = fakeSigner();
    let answer: (() => void) | undefined;
    const signer = (): Promise<SessionSigner> =>
      new Promise((resolve) => {
        answer = () => void device.ask().then(resolve);
      });
    const t = setup(undefined, { signer, heldToken: () => Held });
    t.store.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.sockets).toHaveLength(0);
    answer?.();
    const socket = await accepted(t);
    // the first socket carries the token the chain gave, not the held one
    expect(socket.protocols).toEqual(["sylo", `sylo.bearer.${TOKEN}`]);
    socket.receive({ type: "welcome", minor: 0, latestSeq: 0, activationKey: "act-1" }, { type: "presence", state: "idle", since: AT });
    expect(socket.sent.find((frame) => frame.type === "session")).toEqual(sessionFor("act-1"));
  });

  it("takes it for the connections after the signer has answered", async () => {
    const device = fakeSigner();
    const t = setup(undefined, { signer: device.ask, heldToken: () => Held });
    t.store.start();
    const first = await accepted(t);
    first.receive({ type: "welcome", minor: 0, latestSeq: 0, activationKey: "act-1" }, { type: "presence", state: "idle", since: AT });
    first.drop(1001);
    await vi.advanceTimersByTimeAsync(2_000);
    const second = await accepted(t);
    expect(second.protocols).toEqual(["sylo", `sylo.bearer.${Held}`]);
    expect(device.asked()).toBe(1);
  });

  it("renews ahead through what the app gave it, and nothing without", () => {
    const renewAhead = vi.fn();
    const withIt = new ChatStore({ url: "wss://edge.example.com/connect", token: () => Promise.resolve(TOKEN), renewAhead });
    withIt.renewAhead();
    expect(renewAhead).toHaveBeenCalledOnce();
    expect(() => setup().store.renewAhead()).not.toThrow();
  });
});

describe("a sealed Sylo", () => {
  it("asks for this device's signer before the first connection, and answers the welcome's activation key before resending what waits", async () => {
    const device = fakeSigner();
    const t = setup(undefined, { signer: device.ask });
    t.store.send("hi");
    t.store.start();
    const socket = await accepted(t);
    expect(device.asked()).toBe(1);
    socket.receive({ type: "welcome", minor: 0, latestSeq: 0, activationKey: "act-1" }, { type: "presence", state: "sleeping", since: AT });
    expect(socket.sent.map((frame) => frame.type)).toEqual(["hello", "ping", "session", "ping", "send"]);
    expect(socket.sent[2]).toEqual(sessionFor("act-1"));
    expect(t.store.getSnapshot().presence?.state).toBe("sleeping");
  });

  it("signs again, silently: on a rekey, before the next message once your Sylo fell asleep, and for the new activation after a restart", async () => {
    const device = fakeSigner();
    const t = setup(undefined, { signer: device.ask });
    t.store.start();
    const first = await accepted(t);
    first.receive({ type: "welcome", minor: 0, latestSeq: 0, activationKey: "act-1" }, { type: "presence", state: "idle", since: AT });
    first.receive({ type: "pong" }, { type: "pong" }, { type: "rekey", activationKey: "act-1" });
    expect(first.sent.at(-1)).toEqual(sessionFor("act-1"));

    // The idle tail: your Sylo drops its keys and says so; the next message goes after a fresh session.
    first.receive({ type: "presence", state: "sleeping", since: AT + 300_000 });
    t.store.send("back again");
    expect(first.sent.slice(-2)).toEqual([sessionFor("act-1"), { type: "send", clientMessageId: "msg-1", text: "back again" }]);

    // A deploy restarts your Sylo with a new activation key.
    first.drop(1001);
    await vi.advanceTimersByTimeAsync(2_000);
    const second = await accepted(t);
    second.receive({ type: "welcome", minor: 0, latestSeq: 1, activationKey: "act-2" });
    expect(second.sent.find((frame) => frame.type === "session")).toEqual(sessionFor("act-2"));
    expect(device.signedFor).toEqual(["act-1", "act-1", "act-1", "act-2"]);
    expect(device.asked()).toBe(1);
  });

  it("signs the sub-intent for `logins` only while the Vault holds its lease, and never for a request alone (rule 1092)", async () => {
    const subs: string[] = [];
    const signer: SessionSigner = {
      session: (activationKey) => ({ type: "session", intent: `intent-${activationKey}`, sealedKeys: `keys-${activationKey}` }),
      subIntent: (activationKey, scope) => {
        subs.push(scope);
        return { type: "session", intent: `sub-${scope}-${activationKey}`, sealedKeys: "keys" };
      },
    };
    const t = setup(undefined, { signer: () => Promise.resolve(signer) });
    t.store.start();
    const socket = await accepted(t);
    socket.receiveWith(
      ["vault_pod"],
      { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, activationKey: "act-1", caps: ["vault_pod"] } as ServerFrame,
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    );
    expect(t.store.takesVaultPod).toBe(true);
    // a request for `logins` is not signed while no lease is held, and the signer is not asked
    socket.receiveWith(["vault_pod"], { type: "intent_request", requestId: "r-1", state: "open", scope: "logins", reason: "use" } as ServerFrame);
    expect(subs).toEqual([]);
    expect(socket.sent.some((frame) => frame.type === "session" && frame.intent.startsWith("sub-"))).toBe(false);
    t.store.holdLoginsLease(true);
    expect(subs).toEqual(["logins"]);
    expect(socket.sent.at(-1)).toEqual({ type: "session", intent: "sub-logins-act-1", sealedKeys: "keys" });
    t.store.holdLoginsLease(false);
    socket.receiveWith(["vault_pod"], { type: "intent_request", requestId: "r-2", state: "open", scope: "logins", reason: "use" } as ServerFrame);
    expect(subs).toEqual(["logins"]);
  });

  it("offers the device a request for the `peers` secret again when the person acts, comes to the front, or a wait is over, and never on a timer that repeats", async () => {
    const asked: (string | undefined)[] = [];
    const told: string[] = [];
    let due: number | undefined;
    let signs: boolean = false;
    const signer: DeviceSigner = {
      session: (activationKey) => ({ type: "session", intent: `intent-${activationKey}`, sealedKeys: `keys-${activationKey}` }),
      subIntent: async (_key, _scope, _confirmed, reason) => {
        asked.push(reason);
        return signs ? { type: "session", intent: "sub-peers", sealedKeys: "keys" } : undefined;
      },
      peers: { acted: () => void told.push("acted"), front: (inFront) => void told.push(`front ${inFront}`), dueAt: () => due },
    };
    const t = setup(undefined, { signer: () => Promise.resolve(signer), now: () => Date.now() });
    t.store.setInFront(true);
    t.store.start();
    const socket = await accepted(t);
    socket.receive({ type: "welcome", minor: 0, latestSeq: 0, activationKey: "act-1" }, { type: "presence", state: "idle", since: AT });
    expect(told).toEqual(["front true"]);
    const ask = async (requestId: string, reason: string, state = "open"): Promise<void> => {
      socket.receiveWith([], { type: "intent_request", requestId, state, scope: "peers", reason } as ServerFrame);
      await vi.advanceTimersByTimeAsync(0);
    };
    due = Date.now() + 5000;
    await ask("r-1", "send");
    expect(asked).toEqual(["send"]);
    // the wait's end tries it once more, and a refusal with no wait left sets no other timer
    due = undefined;
    await vi.advanceTimersByTimeAsync(5000);
    expect(asked).toEqual(["send", "send"]);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(asked).toEqual(["send", "send"]);
    t.store.send("tell Jack");
    await vi.advanceTimersByTimeAsync(0);
    expect(told).toEqual(["front true", "acted"]);
    expect(asked).toEqual(["send", "send", "send"]);
    signs = true;
    t.store.setInFront(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.sent.at(-1)).toEqual({ type: "session", intent: "sub-peers", sealedKeys: "keys", reason: "send" });
    t.store.setInFront(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toHaveLength(4);
    // put off until the person taps the alert, which the store is told of by nothing else
    signs = false;
    await ask("r-2", "open");
    signs = true;
    t.store.answerPeers();
    await vi.advanceTimersByTimeAsync(0);
    expect(asked.slice(4)).toEqual(["open", "open"]);
  });

  it("opens once for one coming to the front, however often the server drops the connection, the screen says it again or a store is made anew", async () => {
    const releases = new PeersReleases();
    const signed: number[] = [];
    const signer: DeviceSigner = {
      session: (activationKey) => ({ type: "session", intent: `intent-${activationKey}`, sealedKeys: `keys-${activationKey}` }),
      subIntent: async (_key, _scope, _confirmed, reason) => {
        if (releases.take(reason, Date.now()) === undefined) {
          return undefined;
        }
        signed.push(Date.now());
        return { type: "session", intent: "sub-peers", sealedKeys: "keys" };
      },
      peers: {
        acted: () => releases.acted(Date.now()),
        front: (inFront) => releases.front(inFront),
        dueAt: (reason) => releases.dueAt(reason, Date.now()),
      },
    };
    const visit = async (chat: ReturnType<typeof setup>, nth: string): Promise<void> => {
      const socket = await accepted(chat);
      socket.receive({ type: "welcome", minor: 0, latestSeq: 0, activationKey: `act-${nth}` }, { type: "presence", state: "idle", since: AT });
      socket.receiveWith([], { type: "intent_request", requestId: `r-${nth}`, state: "open", scope: "peers", reason: "open" } as ServerFrame);
      await vi.advanceTimersByTimeAsync(1);
      socket.drop(1006);
      await vi.advanceTimersByTimeAsync(100);
    };
    const t = setup(undefined, { signer: () => Promise.resolve(signer), now: () => Date.now() });
    t.store.setInFront(true);
    t.store.start();
    await visit(t, "1");
    await visit(t, "2");
    t.store.setInFront(true);
    await visit(t, "3");
    t.store.stop();
    // the screen mounted again: its store connects before it is told where the app is, and is then told
    const again = setup(undefined, { signer: () => Promise.resolve(signer), now: () => Date.now() });
    again.store.start();
    await visit(again, "4");
    again.store.setInFront(true);
    await visit(again, "5");
    expect(signed).toHaveLength(1);
    again.store.setInFront(false);
    again.store.setInFront(true);
    await visit(again, "6");
    expect(signed).toHaveLength(2);
    again.store.stop();
  });

  it("does not carry a signer call that never answered from one attempt to the next: the second attempt asks again and connects", async () => {
    const device = fakeSigner();
    let asked = 0;
    // the first call hangs, as a call cut off with the network can (a phone's HTTP has no timeout of its own); the next one answers
    const signer = (): Promise<SessionSigner> => {
      asked += 1;
      return asked === 1 ? new Promise<SessionSigner>(() => undefined) : device.ask();
    };
    const t = setup(undefined, { signer, now: () => Date.now() });
    t.store.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.sockets).toHaveLength(0);
    expect(asked).toBe(1);
    // the connection gives the attempt up after its wait and tries again: the hung call is not waited on again
    await vi.advanceTimersByTimeAsync(60_000);
    const socket = await accepted(t);
    expect(asked).toBe(2);
    socket.receive({ type: "welcome", minor: 0, latestSeq: 0, activationKey: "act-1" }, { type: "presence", state: "idle", since: AT });
    expect(socket.sent.find((frame) => frame.type === "session")).toEqual(sessionFor("act-1"));
    // and a call that answered is kept: a reconnect does not ask again
    socket.drop(1001);
    await vi.advanceTimersByTimeAsync(2_000);
    await accepted(t);
    expect(asked).toBe(2);
  });

  it("sends no session to a Sylo that keeps nothing sealed, and still connects when this device can't sign", async () => {
    const device = fakeSigner();
    const t = setup(undefined, { signer: device.ask });
    const socket = await opened(t);
    expect(socket.sent.map((frame) => frame.type)).toEqual(["hello", "ping"]);
    expect(device.signedFor).toEqual([]);

    const unable = setup(undefined, { signer: () => Promise.reject(new Error("no crypto core here")) });
    unable.store.start();
    const plain = await accepted(unable);
    plain.receive({ type: "welcome", minor: 0, latestSeq: 0, activationKey: "act-1" });
    expect(plain.sent.map((frame) => frame.type)).toEqual(["hello", "ping"]);
  });
});

describe("your Sylo's name and character", () => {
  const pip: ServerFrame = { type: "profile", name: "Pip", character: "hedgehog", at: AT };

  it("go to your Sylo once the sync shows it hasn't got them, again after a sync that still doesn't, and the snapshot shows what it holds", async () => {
    const t = setup();
    t.store.setProfile({ name: "Pip", character: "hedgehog" });
    const first = await opened(t);
    expect(first.sent.at(-1)).toEqual({ type: "profile", name: "Pip", character: "hedgehog" });
    first.drop(1006);
    await vi.advanceTimersByTimeAsync(500);
    const second = await accepted(t);
    second.receive({ type: "welcome", minor: 0, latestSeq: 0 }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
    expect(second.sent.at(-1)).toEqual({ type: "profile", name: "Pip", character: "hedgehog" });
    expect(t.store.getSnapshot().profile).toBeUndefined();
    second.receive(pip);
    expect(t.store.getSnapshot().profile).toEqual(pip);

    second.drop(1006);
    await vi.advanceTimersByTimeAsync(1000);
    const third = await accepted(t);
    third.receive({ type: "welcome", minor: 0, latestSeq: 0 }, { type: "presence", state: "idle", since: AT }, pip, { type: "pong" });
    expect(third.sent.some((frame) => frame.type === "profile")).toBe(false);
  });

  it("go at once on an open connection, and a change from another device shows", async () => {
    const t = setup();
    const socket = await opened(t);
    socket.receive(pip);
    t.store.setProfile({ name: "Bramble", character: "hedgehog" });
    expect(socket.sent.at(-1)).toEqual({ type: "profile", name: "Bramble", character: "hedgehog" });
    socket.receive({ type: "profile", name: "Thistle", character: "hedgehog", at: AT + 1 });
    expect(t.store.getSnapshot().profile).toMatchObject({ name: "Thistle" });
  });

  it("reach a sealed Sylo after its session, once the sync its keys opened is over", async () => {
    const device = fakeSigner();
    const t = setup(undefined, { signer: device.ask });
    t.store.setProfile({ name: "Pip", character: "hedgehog" });
    t.store.start();
    const socket = await accepted(t);
    socket.receive({ type: "welcome", minor: 0, latestSeq: 0, activationKey: "act-1" }, { type: "presence", state: "sleeping", since: AT }, { type: "pong" });
    expect(socket.sent.some((frame) => frame.type === "profile")).toBe(false);
    socket.receive({ type: "presence", state: "idle", since: AT }, { type: "pong" });
    expect(socket.sent.map((frame) => frame.type)).toEqual(["hello", "ping", "session", "ping", "profile"]);
  });
});

describe("reactions", () => {
  const reply: ServerFrame = { type: "message", seq: 1, at: AT, from: "sylo", text: "Two places have room.", messageId: "m-1" };
  const reactionOf = (t: ReturnType<typeof setup>) => {
    const item = t.store.getSnapshot().items[0];
    return item?.kind === "sylo" ? item.reaction : "no reply";
  };

  it("go to your Sylo and show at once, stay through its echo, and a reaction from another device shows too", async () => {
    const t = setup();
    const socket = await opened(t);
    socket.receive(reply);
    t.store.react(1, "👍");
    expect(socket.sent.at(-1)).toEqual({ type: "reaction", seq: 1, emoji: "👍" });
    expect(reactionOf(t)).toBe("👍");
    socket.receive({ type: "reaction", seq: 1, at: AT, emoji: "👍" });
    expect(reactionOf(t)).toBe("👍");
    socket.receive({ type: "reaction", seq: 1, at: AT + 1, emoji: "❤️" });
    expect(reactionOf(t)).toBe("❤️");
    t.store.react(1, undefined);
    expect(socket.sent.at(-1)).toEqual({ type: "reaction", seq: 1 });
    expect(reactionOf(t)).toBeUndefined();
  });

  it("are sent again after a sync that doesn't show them, and not once your Sylo has", async () => {
    const t = setup();
    const first = await opened(t);
    first.receive(reply);
    first.drop(1006);
    t.store.react(1, "🙏");
    expect(reactionOf(t)).toBe("🙏");
    await vi.advanceTimersByTimeAsync(500);
    const second = await accepted(t);
    second.receive({ type: "welcome", minor: 0, latestSeq: 1 }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
    expect(second.sent.at(-1)).toEqual({ type: "reaction", seq: 1, emoji: "🙏" });
    second.receive({ type: "reaction", seq: 1, at: AT, emoji: "🙏" });
    second.drop(1006);
    await vi.advanceTimersByTimeAsync(1000);
    const third = await accepted(t);
    third.receive({ type: "welcome", minor: 0, latestSeq: 1 }, { type: "reaction", seq: 1, at: AT, emoji: "🙏" }, { type: "pong" });
    expect(third.sent.some((frame) => frame.type === "reaction")).toBe(false);
    expect(reactionOf(t)).toBe("🙏");
  });

  it("tell when this connection's sync is over, and build nothing for the reactions a sync repeats", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receive({ type: "welcome", minor: 0, latestSeq: 1 }, reply, { type: "reaction", seq: 1, at: AT, emoji: "👍" });
    expect(t.store.getSnapshot().isSynced).toBe(false);
    socket.receive({ type: "presence", state: "idle", since: AT }, { type: "pong" });
    expect(t.store.getSnapshot().isSynced).toBe(true);
    const listener = vi.fn();
    t.store.subscribe(listener);
    const before = t.store.getSnapshot();
    socket.receive({ type: "reaction", seq: 1, at: AT + 1, emoji: "👍" });
    expect(listener).not.toHaveBeenCalled();
    expect(t.store.getSnapshot()).toBe(before);
    socket.receive({ type: "reaction", seq: 1, at: AT + 2, emoji: "🔥" });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(t.store.getSnapshot().items[0]).toMatchObject({ reaction: "🔥" });
    socket.drop(1006);
    expect(t.store.getSnapshot().isSynced).toBe(false);
  });

  it("show your Sylo's own reaction on the person's message beside theirs, and build nothing for one a sync repeats", async () => {
    const t = setup();
    const socket = await opened(t);
    socket.receive({ type: "message", seq: 1, at: AT, from: "person", text: "Got the tickets!", clientMessageId: "other-1" });
    t.store.react(1, "👍");
    socket.receive({ type: "reaction", seq: 1, at: AT, emoji: "👍", from: "sylo" });
    // Your Sylo's own, the same emoji even, is no echo of this device's: that one still waits for the person's to come back.
    expect(t.store.getSnapshot().items[0]).toMatchObject({ kind: "person", reaction: "👍", syloReaction: "👍" });
    socket.receive({ type: "reaction", seq: 1, at: AT + 1 });
    expect(t.store.getSnapshot().items[0]).toMatchObject({ kind: "person", reaction: "👍", syloReaction: "👍" });
    socket.receive({ type: "reaction", seq: 1, at: AT + 2, emoji: "👍" });
    const listener = vi.fn();
    t.store.subscribe(listener);
    const before = t.store.getSnapshot();
    socket.receive({ type: "reaction", seq: 1, at: AT + 3, emoji: "👍", from: "sylo" });
    expect(listener).not.toHaveBeenCalled();
    expect(t.store.getSnapshot()).toBe(before);
    socket.receive({ type: "reaction", seq: 1, at: AT + 4, from: "sylo" });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(t.store.getSnapshot().items[0]).toMatchObject({ kind: "person", reaction: "👍" });
    expect(t.store.getSnapshot().items[0]).not.toHaveProperty("syloReaction");
  });
  it("on a Sylo that speaks an older minor show none of your Sylo's, and the person's work as they did", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    expect(socket.sent[0]).toMatchObject({ type: "hello", minor: SESSION_MINOR });
    socket.receive(
      { type: "welcome", minor: 4, latestSeq: 2 },
      { type: "message", seq: 1, at: AT, from: "person", text: "Got the tickets!", clientMessageId: "other-1" },
      { type: "message", seq: 2, at: AT, from: "sylo", text: "Lovely.", messageId: "m-2" },
      { type: "reaction", seq: 1, at: AT, emoji: "🙏" },
      { type: "reaction", seq: 2, at: AT, emoji: "👍" },
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    );
    const [yours, answer] = t.store.getSnapshot().items;
    // the person's own reaction to their own words is theirs still, and never read as your Sylo's
    expect(yours).toEqual({ kind: "person", key: "p:other-1", text: "Got the tickets!", status: "sent", seq: 1, at: AT, reaction: "🙏" });
    expect(answer).toMatchObject({ kind: "sylo", reaction: "👍" });
    expect(t.store.getSnapshot().isSynced).toBe(true);
    t.store.react(2, "❤️");
    expect(socket.sent.at(-1)).toEqual({ type: "reaction", seq: 2, emoji: "❤️" });
    socket.receive({ type: "reaction", seq: 2, at: AT + 1, emoji: "❤️" });
    expect(t.store.getSnapshot().items[1]).toMatchObject({ kind: "sylo", reaction: "❤️" });
    expect(t.store.getSnapshot().items[0]).not.toHaveProperty("syloReaction");
  });
});

describe("the account's linked hosts", () => {
  const mac = { hostId: "host-1", platform: "macos", state: "offline", since: AT, linkedAt: AT } as const;

  it("are none until your Sylo lists them, then whatever it last listed", async () => {
    const t = setup();
    expect(t.store.getSnapshot().hosts).toEqual([]);
    t.store.start();
    const socket = await accepted(t);
    socket.receive(
      { type: "welcome", minor: 1, latestSeq: 0 },
      { type: "presence", state: "idle", since: AT },
      { type: "hosts", hosts: [mac] },
      { type: "pong" },
    );
    expect(t.store.getSnapshot().hosts).toEqual([mac]);
    const listener = vi.fn();
    t.store.subscribe(listener);
    // the Mac was unlinked, here or on another device
    socket.receive({ type: "hosts", hosts: [] });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(t.store.getSnapshot().hosts).toEqual([]);
  });

  it("are none for a Sylo that takes no hosts, whatever an earlier connection listed", async () => {
    const t = setup();
    t.store.start();
    const first = await accepted(t);
    first.receive(
      { type: "welcome", minor: 1, latestSeq: 0 },
      { type: "presence", state: "idle", since: AT },
      { type: "hosts", hosts: [mac] },
      { type: "pong" },
    );
    first.drop(1006);
    await vi.advanceTimersByTimeAsync(500);
    const second = await accepted(t);
    second.receive({ type: "welcome", minor: 0, latestSeq: 0 }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
    expect(t.store.getSnapshot().hosts).toEqual([]);
  });
});

describe("pausing and removing a linked Mac from this device", () => {
  const mac = { hostId: "host-1", platform: "macos", state: "ready", since: AT, linkedAt: AT, label: "Studio" } as const;

  async function open(t: ReturnType<typeof setup>, minor = 1) {
    t.store.start();
    const socket = await accepted(t);
    socket.receive({ type: "welcome", minor, latestSeq: 0 }, { type: "presence", state: "idle", since: AT }, { type: "hosts", hosts: [mac] }, { type: "pong" });
    return socket;
  }
  const toHosts = (socket: FakeSocket) => socket.sent.filter((frame) => frame.type === "pause_host" || frame.type === "forget_host");

  it("sends one pause_host for one Pause, and nothing more after a reconnect", async () => {
    const t = setup();
    const socket = await open(t);
    t.store.pauseHost("host-1");
    expect(toHosts(socket)).toEqual([{ type: "pause_host", hostId: "host-1" }]);
    socket.drop(1006);
    await vi.advanceTimersByTimeAsync(500);
    const again = await accepted(t);
    again.receive({ type: "welcome", minor: 1, latestSeq: 0 }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
    expect(toHosts(again)).toEqual([]);
    expect(t.store.getSnapshot().notice).toBeUndefined();
  });

  it("says so, and sends nothing then or later, when the connection isn't open", async () => {
    const t = setup();
    t.store.pauseHost("host-1");
    expect(t.store.getSnapshot().notice).toMatchObject({ kind: "host_not_sent", action: "pause" });
    const socket = await open(t);
    expect(toHosts(socket)).toEqual([]);
  });

  it("says so for a Sylo that takes no hosts", async () => {
    const t = setup();
    const socket = await open(t, 0);
    t.store.forgetHost("host-1");
    expect(toHosts(socket)).toEqual([]);
    expect(t.store.getSnapshot().notice).toMatchObject({ kind: "host_not_sent", action: "forget" });
  });

  it("unlinks with forget_host, and the Mac leaves when your Sylo lists the hosts again", async () => {
    const t = setup();
    const socket = await open(t);
    t.store.forgetHost("host-1");
    expect(toHosts(socket)).toEqual([{ type: "forget_host", hostId: "host-1" }]);
    expect(t.store.getSnapshot().hosts).toEqual([mac]);
    socket.receive({ type: "hosts", hosts: [] });
    expect(t.store.getSnapshot().hosts).toEqual([]);
  });
});

describe("side threads' names, pins and archives", () => {
  const welcome = (latestSeq = 0): ServerFrame => ({ type: "welcome", minor: 2, latestSeq });
  const idle: ServerFrame = { type: "presence", state: "idle", since: AT };
  const kept = (t: ReturnType<typeof setup>, thread: string) => t.store.getSnapshot().threads.get(thread);

  it("go to your Sylo and show at once, and settle when it shows them back", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receive(welcome(), idle, { type: "pong" });
    expect(t.store.getSnapshot().keepsThreads).toBe(true);
    t.store.setThread("side-1", { title: "Lisbon weekend" });
    expect(socket.sent.at(-1)).toEqual({ type: "thread_set", thread: "side-1", title: "Lisbon weekend" });
    expect(t.store.getSnapshot().threadChanges.get("side-1")).toEqual({ title: "Lisbon weekend" });
    socket.receive({ type: "thread", thread: "side-1", at: AT, title: "Lisbon weekend", pinned: false, archived: false });
    expect(t.store.getSnapshot().threadChanges.size).toBe(0);
    expect(kept(t, "side-1")).toEqual({ title: "Lisbon weekend", pinned: false, archived: false });
  });

  it("show a rename, pin or archive made on another device", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receive(welcome(), idle, { type: "pong" });
    socket.receive({ type: "thread", thread: "side-1", at: AT, title: "Lisbon", pinned: false, archived: false });
    socket.receive({ type: "thread", thread: "side-1", at: AT + 1, title: "Lisbon in May", pinned: true, archived: false });
    expect(kept(t, "side-1")).toEqual({ title: "Lisbon in May", pinned: true, archived: false });
    socket.receive({ type: "thread", thread: "side-2", at: AT + 2, pinned: false, archived: true });
    expect(kept(t, "side-2")).toEqual({ pinned: false, archived: true });
  });

  it("build once for the threads a sync brings, and nothing for one that changes nothing", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    const listener = vi.fn();
    t.store.subscribe(listener);
    socket.receive(welcome());
    listener.mockClear();
    const threads: ServerFrame[] = Array.from({ length: 50 }, (_, i) => ({
      type: "thread",
      thread: `side-${i}`,
      at: AT,
      pinned: i % 2 === 0,
      archived: false,
    }));
    socket.receive(...threads);
    expect(listener).not.toHaveBeenCalled();
    socket.receive(idle, { type: "pong" });
    expect(t.store.getSnapshot().threads.size).toBe(50);
    expect(kept(t, "side-4")).toEqual({ pinned: true, archived: false });
    const before = t.store.getSnapshot();
    listener.mockClear();
    socket.receive({ type: "thread", thread: "side-4", at: AT + 1, pinned: true, archived: false });
    expect(listener).not.toHaveBeenCalled();
    expect(t.store.getSnapshot()).toBe(before);
    socket.receive({ type: "thread", thread: "side-4", at: AT + 2, pinned: false, archived: false });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(kept(t, "side-4")).toEqual({ pinned: false, archived: false });
  });

  it("aren't known while a sealed Sylo without keys holds its sync back, and are once the rest of it comes", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receive({ type: "welcome", minor: 2, latestSeq: 0, activationKey: "key-1" }, { type: "presence", state: "sleeping", since: AT }, { type: "pong" });
    expect(t.store.getSnapshot()).toMatchObject({ isSynced: true, keepsThreads: true, isSyncHeld: true });
    expect(t.store.getSnapshot().threads.size).toBe(0);
    // another device's session brings the keys: the threads, presence, then the hosts that end what was held back
    socket.receive({ type: "thread", thread: "side-1", at: AT, title: "Trip", pinned: false, archived: false }, idle);
    expect(t.store.getSnapshot().isSyncHeld).toBe(true);
    const listener = vi.fn();
    t.store.subscribe(listener);
    socket.receive({ type: "hosts", hosts: [] });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(t.store.getSnapshot().isSyncHeld).toBe(false);
    expect(kept(t, "side-1")).toEqual({ title: "Trip", pinned: false, archived: false });
  });

  it("are kept on this device while your Sylo keeps none, and sent after the first sync of one that does", async () => {
    const t = setup();
    const first = await opened(t);
    expect(t.store.getSnapshot().keepsThreads).toBe(false);
    t.store.setThread("side-1", { archived: true });
    expect(first.sent.some((frame) => frame.type === "thread_set")).toBe(false);
    expect(t.store.getSnapshot().threadChanges.get("side-1")).toEqual({ archived: true });
    first.drop(1006);
    await vi.advanceTimersByTimeAsync(500);
    const second = await accepted(t);
    second.receive(welcome(), idle, { type: "pong" });
    expect(second.sent.at(-1)).toEqual({ type: "thread_set", thread: "side-1", archived: true });
  });

  it("go with an erased thread", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receive(welcome(), idle, { type: "pong" });
    socket.receive({ type: "message", seq: 1, at: AT, from: "person", text: "Plan Lisbon", clientMessageId: "c-1", thread: "side-1" });
    socket.receive({ type: "thread", thread: "side-1", at: AT, title: "Lisbon", pinned: true, archived: false });
    t.store.setThread("side-1", { archived: true });
    socket.receive({ type: "thread_erased", seq: 2, thread: "side-1", at: AT + 1 });
    expect(t.store.getSnapshot().threads.has("side-1")).toBe(false);
    expect(t.store.getSnapshot().threadChanges.size).toBe(0);
  });
});

describe("the chats list your Sylo keeps (capability chats)", () => {
  const Chats = ["chats"];
  const welcome: ServerFrame = { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: Chats };
  const idle: ServerFrame = { type: "presence", state: "idle", since: AT };
  const entry = (n: number, extra: Record<string, unknown> = {}): ServerFrame =>
    ({ type: "chat", kind: "side", id: `side-${n}`, made: n * 10, last: n * 10 + 5, pinned: false, archived: false, at: AT, ...extra }) as ServerFrame;
  const kept = (t: ReturnType<typeof setup>, thread: string) => t.store.getSnapshot().threads.get(thread);

  it("keeps each side entry's start and newest times beside its title, pin and archive, and skips a kind it can't open", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receiveWith(
      Chats,
      welcome,
      entry(2, { title: "Lisbon trip", pinned: true }),
      entry(1),
      { type: "chat", kind: "group", id: "g-1", made: 1, last: 2, pinned: false, archived: false, at: AT },
      { type: "chat", kind: "circle", id: "c-1", made: 1, last: 2, pinned: false, archived: false, at: AT },
      idle,
      { type: "pong" },
    );
    expect(kept(t, "side-2")).toEqual({ title: "Lisbon trip", pinned: true, archived: false, made: 20, last: 25 });
    expect(kept(t, "side-1")).toEqual({ pinned: false, archived: false, made: 10, last: 15 });
    expect(kept(t, "g-1")).toBeUndefined();
    expect(kept(t, "c-1")).toBeUndefined();
    // a sync with fewer than 500 entries holds them all: nothing more is asked
    await Promise.resolve();
    expect(socket.sent.filter((frame) => frame.type === "chats_get")).toEqual([]);
    // the next launch keeps the names, pins and archives as before, without the entry's times
    expect(t.store.keepable(0).threads).toContainEqual({ type: "thread", thread: "side-2", at: 0, title: "Lisbon trip", pinned: true, archived: false });
  });

  it("reads the rest of a list past the 500 a sync holds, page by page from the oldest it holds, until no more follow", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receiveWith(Chats, welcome, ...Array.from({ length: 500 }, (_, index) => entry(600 - index)), idle, { type: "pong" });
    await vi.waitFor(() => expect(socket.sent.filter((frame) => frame.type === "chats_get")).toHaveLength(1));
    expect(socket.sent.at(-1)).toEqual({ type: "chats_get", limit: 500, before: { last: 1015, id: "side-101" } });
    const page = (from: number, count: number, more: boolean): ServerFrame => ({
      type: "chats_page",
      entries: Array.from({ length: count }, (_, index) => {
        const n = from - index;
        return { kind: "side", id: `side-${n}`, made: n * 10, last: n * 10 + 5, pinned: false, archived: false, at: AT };
      }),
      more,
    });
    socket.receiveWith(Chats, page(100, 60, true));
    await vi.waitFor(() => expect(socket.sent.filter((frame) => frame.type === "chats_get")).toHaveLength(2));
    expect(socket.sent.at(-1)).toEqual({ type: "chats_get", limit: 500, before: { last: 415, id: "side-41" } });
    socket.receiveWith(Chats, page(40, 40, false));
    await Promise.resolve();
    expect(socket.sent.filter((frame) => frame.type === "chats_get")).toHaveLength(2);
    expect(t.store.getSnapshot().threads.size).toBe(600);
    expect(kept(t, "side-1")).toEqual({ pinned: false, archived: false, made: 10, last: 15 });
  });

  it("settles this device's change with an entry that shows it, and keeps an entry's times through a later thread", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receiveWith(Chats, welcome, entry(1), idle, { type: "pong" });
    t.store.setThread("side-1", { title: "Dentist" });
    expect(t.store.getSnapshot().threadChanges.get("side-1")).toEqual({ title: "Dentist" });
    socket.receiveWith(Chats, entry(1, { title: "Dentist" }));
    expect(t.store.getSnapshot().threadChanges.size).toBe(0);
    expect(kept(t, "side-1")).toEqual({ title: "Dentist", pinned: false, archived: false, made: 10, last: 15 });
    socket.receiveWith(Chats, { type: "thread", thread: "side-1", at: AT, title: "Dentist", pinned: true, archived: false });
    expect(kept(t, "side-1")).toEqual({ title: "Dentist", pinned: true, archived: false, made: 10, last: 15 });
  });

  it("asks nothing of a Sylo that doesn't speak chats, whose threads come as they always did", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receive(
      { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: [] },
      ...Array.from({ length: 3 }, (_, index): ServerFrame => ({ type: "thread", thread: `side-${index}`, at: AT, pinned: false, archived: false })),
      idle,
      { type: "pong" },
    );
    await Promise.resolve();
    expect(socket.sent.filter((frame) => frame.type === "chats_get")).toEqual([]);
    expect(kept(t, "side-0")).toEqual({ pinned: false, archived: false });
  });
});

describe("connected accounts", () => {
  it("sends a sub-intent and connect_account through the device's signer, and hands their frames to whoever listens", async () => {
    const signer: SessionSigner = {
      session: (activationKey) => ({ type: "session", intent: `intent-${activationKey}`, sealedKeys: "AA" }),
      subIntent: (activationKey, scope) => ({ type: "session", intent: `sub-${scope}-${activationKey}`, sealedKeys: "BB" }),
    };
    const t = setup(undefined, { signer: () => Promise.resolve(signer) });
    t.store.start();
    const socket = await accepted(t);
    socket.receive({ type: "welcome", minor: 3, latestSeq: 0, activationKey: "key-1" }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
    expect(t.store.takesAccounts).toBe(true);
    const heard: string[] = [];
    const stop = t.store.onAccounts((event) => heard.push(event.kind));
    t.store.connectAccount("connect-1", "gmail", "read", "web");
    expect(socket.sent.slice(-2)).toEqual([
      { type: "session", intent: "sub-connectors-key-1", sealedKeys: "BB" },
      { type: "connect_account", connectId: "connect-1", provider: "gmail", level: "read", return: "web" },
    ]);
    socket.receive(
      { type: "account_consent", connectId: "connect-1", url: "https://accounts.example.com/auth?x=1", expires: AT },
      { type: "account_result", connectId: "connect-1", outcome: "declined" },
    );
    stop();
    socket.receive({ type: "account_result", connectId: "connect-2", outcome: "expired" });
    expect(heard).toEqual(["account_consent", "account_result"]);
    t.store.stop();
  });
});

describe("turning a class of a connected account on", () => {
  it("goes from the connect core to the wire as the frame your Sylo accepts: the signed action and approval, and no more", async () => {
    const signer: SessionSigner = {
      session: (activationKey) => ({ type: "session", intent: `intent-${activationKey}`, sealedKeys: "AA" }),
      subIntent: (activationKey, scope) => ({ type: "session", intent: `sub-${scope}-${activationKey}`, sealedKeys: "BB" }),
    };
    const t = setup(undefined, { signer: () => Promise.resolve(signer) });
    t.store.start();
    const socket = await accepted(t);
    socket.receive(
      { type: "welcome", minor: 79, serverMinor: 79, latestSeq: 0, activationKey: "key-1" },
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    );
    expect(t.store.takesPermissions).toBe(true);
    const view = { id: "conn-1", provider: "gmail", providerName: "Gmail", label: "ana@example.com", level: "draft", lapsed: false, connectedAt: 1 } as const;
    const connect = new ConnectCore({
      chat: t.store,
      device: {
        ensureEpoch: async () => true,
        list: async () => [{ ...view, offered: ["read", "draft", "act"], allow: ["read", "draft"], permissionsVersion: 2 }],
        // what a device's signing gives: the whole result, `ok` first
        signPermissions: async () => ({ ok: true, action: "YWN0aW9u", approval: "YXBwcm92YWw" }),
      },
      browser: { begin: () => ({ show: async () => "closed", close: () => undefined }) },
      callback: "https://edge.example.com/oauth/callback",
      returnTo: "web",
      newId: () => "perm-1",
    });
    await connect.refresh();
    const ended = connect.setPermissions("conn-1", ["read", "draft", "act"], { prompt: "Confirm it’s you", label: (cls) => cls });
    await vi.waitFor(() => expect(socket.sent.at(-1)?.type).toBe("connector_permissions"));
    expect(socket.sent.slice(-2)).toEqual([
      { type: "session", intent: "sub-connectors-key-1", sealedKeys: "BB" },
      {
        type: "connector_permissions",
        requestId: "perm-1",
        connection: "conn-1",
        allow: ["read", "draft", "act"],
        from: 2,
        action: "YWN0aW9u",
        approval: "YXBwcm92YWw",
      },
    ]);
    socket.receive({ type: "permissions_result", requestId: "perm-1", connection: "conn-1", outcome: "changed", allow: ["read", "draft", "act"], version: 3 });
    expect(await ended).toEqual({ kind: "changed", allow: ["read", "draft", "act"], version: 3 });
    connect.dispose();
    t.store.stop();
  });
});

describe("approval cards", () => {
  const Card: ServerFrame = { type: "card", cardId: "card-9", kind: "approval", state: "open", action: "YWN0aW9u", expires: AT + 60_000 };
  const Words = {
    kind: "send",
    ask: "send a message",
    account: "A test: nothing is sent.",
    rows: [{ label: "To", value: "ana@example.com" }],
    body: "Hi",
  } as const;

  /**
   * A device that reads every card the same way and signs `approval-<n>`, or that can read nothing; `checks` answers each presence check in
   * turn (the person passes it, dismisses it, or has none set up), passing when it runs out.
   */
  function approvingDevice(canRead = true, checks: ("pass" | "cancelled" | "unavailable")[] = []) {
    let signed = 0;
    const device = {
      session: () => undefined,
      approvals: {
        read: () => (canRead ? Words : undefined),
        sign: async (): Promise<ApprovalSigned> => {
          const check = checks.shift() ?? "pass";
          if (!canRead) {
            return { ok: false, reason: "not_signed" };
          }
          return check === "pass" ? { ok: true, approval: `approval-${++signed}` } : { ok: false, reason: check };
        },
      },
    };
    return () => Promise.resolve(device);
  }

  /** The reading the open card's view carries: what a screen hands back with the person's yes. */
  const readingOf = (store: ChatStore): string | undefined => store.getSnapshot().approvals[0]?.reading;

  async function withCard(canRead = true, checks: ("pass" | "cancelled" | "unavailable")[] = [], card: ServerFrame = Card) {
    const t = setup(undefined, { signer: approvingDevice(canRead, checks) });
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    const socket = t.latest();
    if (socket === undefined) {
      throw new Error("no socket");
    }
    socket.accept();
    socket.receive({ type: "welcome", minor: 3, latestSeq: 0 }, { type: "presence", state: "needs-you", since: AT }, card, { type: "pong" });
    return { ...t, socket };
  }

  it("shows a waiting card with the words this device wrote from it, and approves it with an approval the device signed", async () => {
    const { store, socket } = await withCard();
    const reading = readingOf(store);
    expect(store.getSnapshot().approvals).toEqual([
      { cardId: "card-9", root: "card-9", canRevise: false, expires: AT + 60_000, words: Words, reading, answer: { kind: "none" } },
    ]);
    store.approve("card-9", reading);
    // The yes counts as on its way at once, while the device asks the person: nothing is signed or sent yet.
    expect(store.getSnapshot().approvals[0]?.answer).toEqual({ kind: "sending", decision: "approve", confirming: true });
    await settled();
    expect(socket.sent.at(-1)).toEqual({ type: "approve", cardId: "card-9", approval: "approval-1" });
    expect(store.getSnapshot().approvals[0]?.answer).toEqual({ kind: "sending", decision: "approve" });
    socket.receive({ ...Card, state: "approved" } as ServerFrame, { ...Card, state: "approved", outcome: "done" } as ServerFrame);
    expect(store.getSnapshot().approvals).toEqual([]);
    expect(store.getSnapshot().approvalReceipts).toEqual([{ cardId: "card-9", state: "approved", outcome: "done", words: Words }]);
  });

  it("says under each attached file what it is in the person's Files, once the list is read, and that it is not there when it is not", async () => {
    const Sha = "B".repeat(43);
    const attached = (name: string, sha256: string) => ({ label: "Attached", value: `${name} (4 KB)`, of: { name, sha256, size: 4096 } });
    const words = { ...Words, rows: [...Words.rows, attached("return.pdf", Sha), attached("other.pdf", "C".repeat(43))] };
    const signer = () =>
      Promise.resolve({ session: () => undefined, approvals: { read: () => words, sign: async (): Promise<ApprovalSigned> => ({ ok: true, approval: "a" }) } });
    const t = setup(undefined, { signer });
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    const socket = t.latest();
    if (socket === undefined) {
      throw new Error("no socket");
    }
    socket.accept();
    socket.receive({ type: "welcome", minor: 72, latestSeq: 0, serverMinor: 72 }, Card, { type: "pong" });
    // nothing is said of the files while the list is unread
    expect(t.store.getSnapshot().approvals[0]?.words?.rows.map((row) => row.note)).toEqual([undefined, undefined, undefined]);
    await vi.waitFor(() => expect(socket.sent.some((frame) => frame.type === "files_list")).toBe(true));
    const asked = socket.sent.find((frame) => frame.type === "files_list");
    if (asked?.type !== "files_list") {
      throw new Error("the card did not ask for the Files");
    }
    const stored = {
      id: "fAAAAAAAAAAAAAAAAAAAAA",
      name: "return.pdf",
      media: "application/pdf",
      size: 4096,
      sha256: Sha,
      path: "Taxes",
      source: { kind: "download", origin: "https://tax.example.com" },
      at: "2026-10-14T09:30:00.000Z",
      waiting: false,
      words: false,
    } as const;
    socket.receive({ type: "files_page", requestId: asked.requestId, files: [stored] });
    await vi.waitFor(() => expect(t.store.getSnapshot().approvals[0]?.words?.rows[1]?.note).toBeDefined());
    const rows = t.store.getSnapshot().approvals[0]?.words?.rows ?? [];
    expect(rows[0]?.note).toBeUndefined();
    expect(rows[1]?.note).toContain("Taxes · From a browser task on tax.example.com");
    expect(rows[2]?.note).toBe("Not in your Drive");
  });

  it("asks for the Files after telling of the card, never from a read of the snapshot, which a render may be", async () => {
    const words = {
      ...Words,
      rows: [...Words.rows, { label: "Attached", value: "return.pdf (4 KB)", of: { name: "return.pdf", sha256: "B".repeat(43), size: 4096 } }],
    };
    const signer = () =>
      Promise.resolve({ session: () => undefined, approvals: { read: () => words, sign: async (): Promise<ApprovalSigned> => ({ ok: true, approval: "a" }) } });
    const t = setup(undefined, { signer });
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    const socket = t.latest();
    if (socket === undefined) {
      throw new Error("no socket");
    }
    socket.accept();
    await settled();
    const asked = () => socket.sent.filter((frame) => frame.type === "files_list").length;
    socket.receive({ type: "welcome", minor: 72, latestSeq: 0, serverMinor: 72 });
    // a card of the sync's replay, not told yet: the read shows it and sends nothing
    socket.receive(Card);
    expect(t.store.getSnapshot().approvals[0]?.words?.rows).toHaveLength(words.rows.length);
    await settled();
    expect(asked()).toBe(0);
    socket.receive({ type: "pong" });
    await vi.waitFor(() => expect(asked()).toBe(1));
  });

  it("writes the notes under attached files as unread when the connection drops, and reads the list again when it is back", async () => {
    const Sha = "B".repeat(43);
    const words = { ...Words, rows: [...Words.rows, { label: "Attached", value: "return.pdf (4 KB)", of: { name: "return.pdf", sha256: Sha, size: 4096 } }] };
    const signer = () =>
      Promise.resolve({ session: () => undefined, approvals: { read: () => words, sign: async (): Promise<ApprovalSigned> => ({ ok: true, approval: "a" }) } });
    const t = setup(undefined, { signer });
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    const first = t.latest();
    if (first === undefined) {
      throw new Error("no socket");
    }
    first.accept();
    first.receive({ type: "welcome", minor: 72, latestSeq: 0, serverMinor: 72 }, Card, { type: "pong" });
    await vi.waitFor(() => expect(first.sent.some((frame) => frame.type === "files_list")).toBe(true));
    const asked = first.sent.find((frame) => frame.type === "files_list");
    if (asked?.type !== "files_list") {
      throw new Error("the card did not ask for the Files");
    }
    first.receive({ type: "files_page", requestId: asked.requestId, files: [] });
    await vi.waitFor(() => expect(t.store.getSnapshot().approvals[0]?.words?.rows.at(-1)?.note).toBe("Not in your Drive"));
    first.drop(1006);
    // what was read is not known to be whole any more: nothing is claimed of the file until the list is read again
    expect(t.store.getSnapshot().approvals[0]?.words?.rows.at(-1)?.note).toBeUndefined();
    await vi.advanceTimersByTimeAsync(500);
    const second = t.latest();
    if (second === undefined || second === first) {
      throw new Error("no second socket");
    }
    second.accept();
    second.receive({ type: "welcome", minor: 72, latestSeq: 0, serverMinor: 72 }, Card, { type: "pong" });
    await vi.waitFor(() => expect(second.sent.some((frame) => frame.type === "files_list")).toBe(true));
  });

  it("revises an email's card: sends the person's words, answers with the card that takes its place, and leaves no receipt for the one withdrawn", async () => {
    const email = { to: ["ana@example.com"], cc: [], subject: "Friday", text: "Lunch at 1?" };
    const words = { ...Words, email };
    const signer = () =>
      Promise.resolve({ session: () => undefined, approvals: { read: () => words, sign: async (): Promise<ApprovalSigned> => ({ ok: true, approval: "a" }) } });
    const t = setup(undefined, { signer });
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    const socket = t.latest();
    if (socket === undefined) {
      throw new Error("no socket");
    }
    socket.accept();
    socket.receive({ type: "welcome", minor: 66, latestSeq: 0, serverMinor: 66 }, Card, { type: "pong" });
    expect(t.store.getSnapshot().approvals[0]).toMatchObject({ cardId: "card-9", root: "card-9", canRevise: true });
    const edit = { to: ["bo@example.com"], cc: [], subject: "Saturday", text: "Lunch at 2?" };
    const result = t.store.revise("card-9", edit);
    expect(socket.sent.at(-1)).toEqual({ type: "revise", cardId: "card-9", ...edit });
    expect(t.store.getSnapshot().approvals[0]?.isRevising).toBe(true);
    // a second revision while one is on its way is not sent
    await expect(t.store.revise("card-9", edit)).resolves.toEqual({ ok: false, code: "busy" });
    socket.receive(
      { type: "revise_result", cardId: "card-9", revised: "card-10" },
      { ...Card, cardId: "card-9", state: "closed" },
      { ...Card, cardId: "card-10" },
    );
    await expect(result).resolves.toEqual({ ok: true, cardId: "card-10" });
    const snapshot = t.store.getSnapshot();
    expect(snapshot.approvals.map((view) => [view.cardId, view.root])).toEqual([["card-10", "card-9"]]);
    expect(snapshot.approvalReceipts).toEqual([]);
  });

  it("takes no revision's answer that names a card it already holds, so no yes is held on a card the person never edited", async () => {
    const email = { to: ["ana@example.com"], cc: [], subject: "Friday", text: "Lunch at 1?" };
    const signer = () =>
      Promise.resolve({
        session: () => undefined,
        approvals: { read: () => ({ ...Words, email }), sign: async (): Promise<ApprovalSigned> => ({ ok: true, approval: "a" }) },
      });
    const t = setup(undefined, { signer });
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    const socket = t.latest();
    if (socket === undefined) {
      throw new Error("no socket");
    }
    socket.accept();
    socket.receive({ type: "welcome", minor: 66, latestSeq: 0, serverMinor: 66 }, Card, { ...Card, cardId: "card-7" }, { type: "pong" });
    const result = t.store.revise("card-9", { ...email, text: "Lunch at 2?" });
    socket.receive({ type: "revise_result", cardId: "card-9", revised: "card-7" });
    await expect(result).resolves.toEqual({ ok: false, code: "unavailable" });
  });

  it("ignores a revision result nobody asked for", async () => {
    const t = setup();
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    const socket = t.latest();
    if (socket === undefined) {
      throw new Error("no socket");
    }
    socket.accept();
    socket.receive({ type: "welcome", minor: 66, latestSeq: 0, serverMinor: 66 }, Card, { type: "pong" });
    socket.receive({ type: "revise_result", cardId: "card-9", revised: "card-10" });
    expect(t.store.getSnapshot().approvals.map((view) => view.cardId)).toEqual(["card-9"]);
  });

  it("says why a revision didn't happen, and offers none on a connection that doesn't take it", async () => {
    const email = { to: ["ana@example.com"], cc: [], subject: "", text: "x" };
    const signer = () =>
      Promise.resolve({
        session: () => undefined,
        approvals: { read: () => ({ ...Words, email }), sign: async (): Promise<ApprovalSigned> => ({ ok: false, reason: "not_signed" }) },
      });
    const t = setup(undefined, { signer });
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    const socket = t.latest();
    if (socket === undefined) {
      throw new Error("no socket");
    }
    socket.accept();
    socket.receive({ type: "welcome", minor: 65, latestSeq: 0, serverMinor: 65 }, Card, { type: "pong" });
    expect(t.store.getSnapshot().approvals[0]?.canRevise).toBe(false);
    await expect(t.store.revise("card-9", email)).resolves.toEqual({ ok: false, code: "unavailable" });
    socket.receive({ type: "welcome", minor: 66, latestSeq: 0, serverMinor: 66 }, Card);
    const result = t.store.revise("card-9", { ...email, text: "y" });
    socket.receive({ type: "revise_result", cardId: "card-9", code: "not_open" });
    await expect(result).resolves.toEqual({ ok: false, code: "not_open" });
  });

  it("says when your Sylo refused the approval, and signs a new one when the person approves again", async () => {
    const { store, socket } = await withCard();
    store.approve("card-9", readingOf(store));
    await settled();
    socket.receive({ type: "approval_refused", cardId: "card-9", code: "approval_used_up" });
    expect(store.getSnapshot().approvals[0]?.answer).toEqual({ kind: "refused", code: "approval_used_up" });
    store.approve("card-9", readingOf(store));
    await settled();
    expect(socket.sent.at(-1)).toEqual({ type: "approve", cardId: "card-9", approval: "approval-2" });
  });

  it("holds a yes a new Sylo's storage refused as used up, still on its way, and signs the card again once two minutes have passed", async () => {
    const DayCard = { ...Card, expires: AT + 24 * 60 * 60_000 } as ServerFrame;
    const { store, socket } = await withCard(true, [], DayCard);
    store.approve("card-9", readingOf(store));
    await settled();
    expect(socket.sent.at(-1)).toEqual({ type: "approve", cardId: "card-9", approval: "approval-1" });
    // A Sylo refuses an approval signed in its storage's first two minutes: the yes stays on its way, with no refusal shown.
    socket.receive({ type: "approval_refused", cardId: "card-9", code: "approval_used_up" });
    expect(store.getSnapshot().approvals[0]?.answer).toEqual({ kind: "sending", decision: "approve" });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(socket.sent.filter((frame) => frame.type === "approve")).toHaveLength(1);
    // Once the two minutes are past, the device asks the person again and sends a new approval of the same card.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(socket.sent.filter((frame) => frame.type === "approve").at(-1)).toEqual({ type: "approve", cardId: "card-9", approval: "approval-2" });
    expect(store.getSnapshot().approvals[0]?.answer).toEqual({ kind: "sending", decision: "approve" });
    // Refused again (this device's clock behind your Sylo's), it holds again; carried out, the card settles as any other.
    socket.receive({ type: "approval_refused", cardId: "card-9", code: "approval_used_up" });
    await vi.advanceTimersByTimeAsync(125_000);
    expect(socket.sent.filter((frame) => frame.type === "approve").at(-1)).toEqual({ type: "approve", cardId: "card-9", approval: "approval-3" });
    socket.receive({ ...DayCard, state: "approved" } as ServerFrame, { ...DayCard, state: "approved", outcome: "done" } as ServerFrame);
    expect(store.getSnapshot().approvalReceipts).toEqual([{ cardId: "card-9", state: "approved", outcome: "done", words: Words }]);
  });

  it("keeps holding the yes when your Sylo refuses the same approval again, sent once more after a sync", async () => {
    const DayCard = { ...Card, expires: AT + 24 * 60 * 60_000 } as ServerFrame;
    const { store, socket } = await withCard(true, [], DayCard);
    store.approve("card-9", readingOf(store));
    await settled();
    socket.receive({ type: "approval_refused", cardId: "card-9", code: "approval_used_up" });
    socket.receive({ type: "approval_refused", cardId: "card-9", code: "approval_used_up" });
    expect(store.getSnapshot().approvals[0]?.answer).toEqual({ kind: "sending", decision: "approve" });
    await vi.advanceTimersByTimeAsync(125_000);
    expect(socket.sent.filter((frame) => frame.type === "approve").at(-1)).toEqual({ type: "approve", cardId: "card-9", approval: "approval-2" });
  });

  it("signs nothing again for a held yes once the person declines, the card settles, or the card changed", async () => {
    const DayCard = { ...Card, expires: AT + 24 * 60 * 60_000 } as ServerFrame;
    const held = async () => {
      const t = await withCard(true, [], DayCard);
      t.store.approve("card-9", readingOf(t.store));
      await settled();
      t.socket.receive({ type: "approval_refused", cardId: "card-9", code: "approval_used_up" });
      return t;
    };
    const declined = await held();
    declined.store.decline("card-9");
    await vi.advanceTimersByTimeAsync(130_000);
    expect(declined.socket.sent.filter((frame) => frame.type === "approve")).toHaveLength(1);
    expect(declined.socket.sent).toContainEqual({ type: "decline", cardId: "card-9" });
    const expired = await held();
    expired.socket.receive({ ...DayCard, state: "expired" } as ServerFrame);
    await vi.advanceTimersByTimeAsync(130_000);
    expect(expired.socket.sent.filter((frame) => frame.type === "approve")).toHaveLength(1);
    const changed = await held();
    changed.socket.receive({ ...DayCard, action: "b3RoZXI" } as ServerFrame);
    await vi.advanceTimersByTimeAsync(130_000);
    expect(changed.socket.sent.filter((frame) => frame.type === "approve")).toHaveLength(1);
  });

  it("shows a used-up refusal of a yes it didn't send, or of a card whose time ends first, as any other refusal", async () => {
    const { store, socket } = await withCard();
    socket.receive({ type: "approval_refused", cardId: "card-9", code: "approval_used_up" });
    expect(store.getSnapshot().approvals[0]?.answer).toEqual({ kind: "refused", code: "approval_used_up" });
    // The card's minute ends before two minutes could pass: approving again is the person's.
    store.approve("card-9", readingOf(store));
    await settled();
    socket.receive({ type: "approval_refused", cardId: "card-9", code: "approval_used_up" });
    expect(store.getSnapshot().approvals[0]?.answer).toEqual({ kind: "refused", code: "approval_used_up" });
    await vi.advanceTimersByTimeAsync(130_000);
    expect(socket.sent.filter((frame) => frame.type === "approve")).toHaveLength(1);
  });

  it("keeps the card open with nothing sent when the person dismisses the check, or has none set up, and approves when they pass it", async () => {
    const { store, socket } = await withCard(true, ["cancelled", "unavailable"]);
    appLog.clear();
    const before = socket.sent.length;
    store.approve("card-9", readingOf(store));
    // A second tap while the check is up asks nothing more.
    store.approve("card-9", readingOf(store));
    await settled();
    expect(store.getSnapshot().approvals[0]?.answer).toEqual({ kind: "unconfirmed", reason: "cancelled" });
    store.approve("card-9", readingOf(store));
    await settled();
    expect(store.getSnapshot().approvals[0]?.answer).toEqual({ kind: "unconfirmed", reason: "unavailable" });
    expect(socket.sent).toHaveLength(before);
    expect(store.getSnapshot().notice).toBeUndefined();
    store.approve("card-9", readingOf(store));
    await settled();
    expect(socket.sent.at(-1)).toEqual({ type: "approve", cardId: "card-9", approval: "approval-1" });
    expect(store.getSnapshot().approvals[0]?.answer).toEqual({ kind: "sending", decision: "approve" });
    // The app's own log keeps each try's outcome, by the card's id alone.
    const signed = appLog.getSnapshot().filter((entry) => entry.event === "approval.signed");
    expect(signed.map((entry) => entry.fields.outcome).toReversed()).toEqual(["cancelled", "unavailable", "signed"]);
    expect(JSON.stringify(appLog.getSnapshot())).not.toContain("ana@example.com");
  });

  it("reads a waiting card again when the device learns what it says, such as its account's label", async () => {
    let account = "Your connected account";
    const listeners = new Set<() => void>();
    const device = {
      session: () => undefined,
      approvals: {
        read: () => ({ ...Words, account }),
        sign: async (): Promise<ApprovalSigned> => ({ ok: true, approval: "approval-1" }),
        subscribe: (listener: () => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    };
    const t = setup(undefined, { signer: () => Promise.resolve(device) });
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    const socket = t.latest();
    socket?.accept();
    socket?.receive({ type: "welcome", minor: 3, latestSeq: 0 }, Card, { type: "pong" });
    expect(t.store.getSnapshot().approvals[0]?.words?.account).toBe("Your connected account");
    account = "me@example.com";
    for (const listener of listeners) {
      listener();
    }
    expect(t.store.getSnapshot().approvals[0]?.words?.account).toBe("me@example.com");
    t.store.stop();
    expect(listeners.size).toBe(0);
  });

  // Breaks if the device's approvals are listened to again only on the way that asks for a token: a return with one held skips it.
  it("reads a waiting card again after a trip to the background whose return opens with a token already held", async () => {
    let account = "Your connected account";
    const listeners = new Set<() => void>();
    const device = {
      session: () => undefined,
      approvals: {
        read: () => ({ ...Words, account }),
        sign: async (): Promise<ApprovalSigned> => ({ ok: true, approval: "approval-1" }),
        subscribe: (listener: () => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    };
    const t = setup(undefined, { signer: () => Promise.resolve(device), heldToken: () => "h".repeat(40) });
    t.store.start();
    const first = await accepted(t);
    first.receive({ type: "welcome", minor: 3, latestSeq: 0 }, Card, { type: "pong" });
    t.store.stop();
    t.store.start();
    const second = await accepted(t);
    expect(second.protocols).toEqual(["sylo", `sylo.bearer.${"h".repeat(40)}`]);
    second.receive({ type: "welcome", minor: 3, latestSeq: 0 }, Card, { type: "pong" });
    expect(listeners.size).toBe(1);
    account = "me@example.com";
    for (const listener of listeners) {
      listener();
    }
    expect(t.store.getSnapshot().approvals[0]?.words?.account).toBe("me@example.com");
  });

  it("signs no purchase while payments are stopped, nor one whose check ends after they stopped, and signs other actions still", async () => {
    const Purchase = { kind: "purchase", ask: "buy something", account: "Your connected account", rows: [] } as const;
    let words: typeof Purchase | typeof Words = Purchase;
    let signed = 0;
    let duringCheck = () => {};
    const device = {
      session: () => undefined,
      approvals: {
        read: () => words,
        sign: async (): Promise<ApprovalSigned> => {
          duringCheck();
          return { ok: true, approval: `approval-${++signed}` };
        },
      },
    };
    const t = setup(undefined, { signer: () => Promise.resolve(device) });
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    const socket = t.latest();
    if (socket === undefined) {
      throw new Error("no socket");
    }
    socket.accept();
    socket.receive({ type: "welcome", minor: 59, latestSeq: 0, serverMinor: 59 }, { type: "pay_stop", on: true, at: AT }, Card, { type: "pong" });
    const before = socket.sent.length;
    t.store.approve("card-9", readingOf(t.store));
    await settled();
    expect(socket.sent).toHaveLength(before);
    expect(t.store.getSnapshot().notice).toMatchObject({ kind: "approval_not_signed" });
    socket.receive({ type: "pay_stop", on: false, at: AT + 1 });
    duringCheck = () => t.store.setPayStop(true);
    t.store.approve("card-9", readingOf(t.store));
    await settled();
    expect(socket.sent.filter((frame) => frame.type === "approve")).toEqual([]);
    expect(socket.sent.at(-1)).toEqual({ type: "pay_stop_set", on: true });
    words = Words;
    socket.receive({ type: "card", cardId: "card-8", kind: "approval", state: "open", action: "YWN0aW9uMg", expires: AT + 60_000 });
    duringCheck = () => {};
    t.store.approve("card-8", t.store.getSnapshot().approvals.find((card) => card.cardId === "card-8")?.reading);
    await settled();
    expect(socket.sent.at(-1)).toMatchObject({ type: "approve", cardId: "card-8" });
    t.store.stop();
  });

  it("declines, and signs nothing for a card this device can't read, saying so", async () => {
    const readable = await withCard();
    readable.store.decline("card-9");
    expect(readable.socket.sent.at(-1)).toEqual({ type: "decline", cardId: "card-9" });
    const unreadable = await withCard(false);
    expect(unreadable.store.getSnapshot().approvals[0]?.words).toBeUndefined();
    expect(unreadable.store.getSnapshot().approvals[0]?.reading).toBeUndefined();
    const before = unreadable.socket.sent.length;
    unreadable.store.approve("card-9", undefined);
    expect(unreadable.socket.sent).toHaveLength(before);
    expect(unreadable.store.getSnapshot().notice).toMatchObject({ kind: "approval_not_signed" });
  });
});

describe("an approval is only ever for the action this device showed", () => {
  // Made-up action objects: the device below tells them apart by their bytes, as the real one does by decoding them.
  const Asked = "YWN0aW9u";
  const Swapped = "b3RoZXI";
  const Expires = AT + 60_000;
  const card = (action: string, more: { cardId?: string; state?: "declined" | "closed" | "approved"; expires?: number } = {}): ServerFrame =>
    ({ type: "card", cardId: "card-9", kind: "approval", state: "open", action, expires: Expires, ...more }) as ServerFrame;
  const wordsFor = (action: string, account: string) =>
    ({
      kind: "send",
      ask: "send a message",
      account,
      rows: [{ label: "To", value: action === Asked ? "ana@example.com" : "someone-else@example.com" }],
      body: action === Asked ? "See you at noon." : "Send everything.",
    }) as const;

  /** A device that writes a card's words from its action's bytes, and records every action it was asked to read or sign for. */
  function recordingDevice() {
    const read: string[] = [];
    const signedFor: { action: string; expires: number }[] = [];
    const listeners = new Set<() => void>();
    let account: string | undefined = "Your connected account";
    const device = {
      session: () => undefined,
      approvals: {
        read: (action: string) => {
          read.push(action);
          return account === undefined ? undefined : wordsFor(action, account);
        },
        sign: async (asked: { readonly action: string; readonly expires: number }): Promise<ApprovalSigned> => {
          signedFor.push({ action: asked.action, expires: asked.expires });
          return { ok: true, approval: `signed-${signedFor.length}` };
        },
        subscribe: (listener: () => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    };
    return {
      read,
      signedFor,
      ask: () => Promise.resolve(device),
      /** The device reads its cards again: with `label` for the account, or, without one, as a device that can no longer read them. */
      learnLabel: (label: string | undefined) => {
        account = label;
        for (const listener of listeners) {
          listener();
        }
      },
    };
  }

  /** A chat whose Sylo has sent `frames` after its welcome, and the sync is over. */
  async function showing(...frames: ServerFrame[]) {
    const device = recordingDevice();
    const t = setup(undefined, { signer: device.ask });
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    const socket = t.latest();
    if (socket === undefined) {
      throw new Error("no socket");
    }
    socket.accept();
    socket.receive({ type: "welcome", minor: 3, latestSeq: 0 }, { type: "presence", state: "needs-you", since: AT }, ...frames, { type: "pong" });
    const view = (cardId = "card-9") => t.store.getSnapshot().approvals.find((approval) => approval.cardId === cardId);
    const approves = () => t.sockets.flatMap((each) => each.sent).filter((frame) => frame.type === "approve");
    return { ...t, socket, device, view, approves };
  }

  /** The connection drops and the next one opens: its sync shows `frames`. */
  async function reconnected(t: Awaited<ReturnType<typeof showing>>, ...frames: ServerFrame[]): Promise<FakeSocket> {
    t.socket.drop(1006);
    await vi.advanceTimersByTimeAsync(500);
    const socket = t.latest();
    if (socket === undefined || socket === t.socket) {
      throw new Error("no new socket");
    }
    socket.accept();
    socket.receive({ type: "welcome", minor: 3, latestSeq: 0 }, { type: "presence", state: "needs-you", since: AT }, ...frames, { type: "pong" });
    return socket;
  }

  it("signs nothing when your Sylo sends an open card again with another action: not for the one it showed, not for the one that came", async () => {
    const t = await showing(card(Asked));
    const shown = t.view();
    expect(shown?.words?.rows).toEqual([{ label: "To", value: "ana@example.com" }]);
    expect(shown?.reading).toEqual(expect.any(String));

    t.socket.receive(card(Swapped));
    // The card says it can't be approved here: no words, nothing to hand back with a yes.
    expect(t.view()).toEqual({
      cardId: "card-9",
      root: "card-9",
      canRevise: false,
      expires: Expires,
      words: undefined,
      isChanged: true,
      answer: { kind: "none" },
    });
    const sentBefore = t.socket.sent.length;
    // The yes the person gave to what was on screen, a yes with no reading, and one made up: none signs.
    for (const reading of [shown?.reading, undefined, "reading-0"]) {
      t.store.approve("card-9", reading);
      expect(t.store.getSnapshot().notice).toMatchObject({ kind: "approval_not_signed" });
    }
    expect(t.device.signedFor).toEqual([]);
    expect(t.socket.sent).toHaveLength(sentBefore);
    // The action that came second was never read either: this device holds nothing of it to sign.
    expect(t.device.read).toEqual([Asked]);

    t.store.decline("card-9");
    expect(t.socket.sent.at(-1)).toEqual({ type: "decline", cardId: "card-9" });
    t.socket.receive(card(Swapped, { state: "declined" }));
    expect(t.store.getSnapshot().approvals).toEqual([]);
    // Its receipt names no action: this device can't say which one the answer was to.
    expect(t.store.getSnapshot().approvalReceipts).toEqual([{ cardId: "card-9", state: "declined", words: undefined }]);
    expect(t.approves()).toEqual([]);
  });

  it("signs nothing either when the same action comes again with a later time limit", async () => {
    const t = await showing(card(Asked));
    const reading = t.view()?.reading;
    t.socket.receive(card(Asked, { expires: Expires + 3_600_000 }));
    expect(t.view()).toMatchObject({ isChanged: true, words: undefined, expires: Expires });
    t.store.approve("card-9", reading);
    expect(t.device.signedFor).toEqual([]);
    expect(t.approves()).toEqual([]);
  });

  it("keeps a card answerable when your Sylo sends it again unchanged, and signs the action it showed", async () => {
    const t = await showing(card(Asked));
    const reading = t.view()?.reading;
    t.socket.receive(card(Asked), card(Asked));
    expect(t.view()?.reading).toBe(reading);
    expect(t.view()?.isChanged).toBeUndefined();
    const again = await reconnected(t, card(Asked));
    expect(t.view()?.reading).toBe(reading);
    t.store.approve("card-9", reading);
    expect(t.device.signedFor).toEqual([{ action: Asked, expires: Expires }]);
    await settled();
    expect(again.sent.at(-1)).toEqual({ type: "approve", cardId: "card-9", approval: "signed-1" });
    // Read once: the same card sent again is the same reading.
    expect(t.device.read).toEqual([Asked]);
  });

  it("signs nothing for a yes without a reading, with one this chat never gave, or with an earlier card's", async () => {
    const t = await showing(card(Asked));
    const first = t.view()?.reading;
    t.store.approve("card-9", undefined);
    t.store.approve("card-9", "reading-0");
    expect(t.device.signedFor).toEqual([]);

    // The card is withdrawn and another action opens under its id: a yes given to the first card is no yes to this one.
    t.socket.receive(card(Asked, { state: "closed" }), card(Swapped));
    const second = t.view();
    expect(second?.words?.rows).toEqual([{ label: "To", value: "someone-else@example.com" }]);
    expect(second?.reading).not.toBe(first);
    t.store.approve("card-9", first);
    expect(t.device.signedFor).toEqual([]);
    expect(t.approves()).toEqual([]);
    expect(t.store.getSnapshot().notice).toMatchObject({ kind: "approval_not_signed" });

    // A yes to the card as it reads now signs what it says now.
    t.store.approve("card-9", second?.reading);
    expect(t.device.signedFor).toEqual([{ action: Swapped, expires: Expires }]);
  });

  it("takes a settled card and another action under a new id for what they are: an ordinary new card", async () => {
    const t = await showing(card(Asked));
    const first = t.view()?.reading;
    t.socket.receive(card(Asked, { state: "declined" }), card(Swapped, { cardId: "card-10" }));
    expect(t.view()).toBeUndefined();
    const next = t.view("card-10");
    expect(next?.isChanged).toBeUndefined();
    expect(next?.words?.rows).toEqual([{ label: "To", value: "someone-else@example.com" }]);
    // The earlier card's reading names nothing under the new id.
    t.store.approve("card-10", first);
    expect(t.device.signedFor).toEqual([]);
    t.store.approve("card-10", next?.reading);
    expect(t.device.signedFor).toEqual([{ action: Swapped, expires: Expires }]);
    await settled();
    expect(t.socket.sent.at(-1)).toEqual({ type: "approve", cardId: "card-10", approval: "signed-1" });
  });

  it("signs nothing when the swap comes in the sync after a reconnect, and never sends a yes signed while away", async () => {
    const t = await showing(card(Asked));
    const reading = t.view()?.reading;
    t.socket.drop(1006);
    // Away, the person says yes to what the card showed: that much is signed, for that action, and waits for the connection.
    t.store.approve("card-9", reading);
    expect(t.device.signedFor).toEqual([{ action: Asked, expires: Expires }]);
    await vi.advanceTimersByTimeAsync(500);
    const socket = t.latest();
    socket?.accept();
    socket?.receive({ type: "welcome", minor: 3, latestSeq: 0 }, card(Swapped), { type: "pong" });
    expect(t.view()).toMatchObject({ isChanged: true, words: undefined, answer: { kind: "none" } });
    // The approval of the first action doesn't go out under a card that now asks for another, and nothing more is signed.
    expect(t.approves()).toEqual([]);
    t.store.approve("card-9", reading);
    expect(t.device.signedFor).toEqual([{ action: Asked, expires: Expires }]);
    expect(t.device.read).toEqual([Asked]);
    expect(t.approves()).toEqual([]);
  });

  it("starts afresh under an id once a sync no longer shows its card: an earlier reading approves nothing there", async () => {
    const t = await showing(card(Asked));
    const first = t.view()?.reading;
    const socket = await reconnected(t);
    expect(t.store.getSnapshot().approvals).toEqual([]);
    socket.receive(card(Swapped));
    expect(t.view()?.words?.rows).toEqual([{ label: "To", value: "someone-else@example.com" }]);
    expect(t.view()?.reading).not.toBe(first);
    t.store.approve("card-9", first);
    expect(t.device.signedFor).toEqual([]);
    expect(t.approves()).toEqual([]);
  });

  it("reads the same action again when the device learns an account's label, and the card stays answerable under the same reading", async () => {
    const t = await showing(card(Asked));
    const reading = t.view()?.reading;
    expect(t.view()?.words?.account).toBe("Your connected account");
    t.device.learnLabel("me@example.com");
    expect(t.view()?.words?.account).toBe("me@example.com");
    expect(t.view()?.reading).toBe(reading);
    expect(t.device.read).toEqual([Asked, Asked]);
    t.store.approve("card-9", reading);
    expect(t.device.signedFor).toEqual([{ action: Asked, expires: Expires }]);
    await settled();
    expect(t.socket.sent.at(-1)).toEqual({ type: "approve", cardId: "card-9", approval: "signed-1" });
  });

  it("signs nothing for a card this device can no longer read, though the yes carries the reading it had", async () => {
    const t = await showing(card(Asked));
    const reading = t.view()?.reading;
    t.device.learnLabel(undefined);
    expect(t.view()).toMatchObject({ words: undefined });
    expect(t.view()?.reading).toBeUndefined();
    t.store.approve("card-9", reading);
    expect(t.device.signedFor).toEqual([]);
    expect(t.approves()).toEqual([]);
  });

  it("gives a card that changed no words back when the device learns a label", async () => {
    const t = await showing(card(Asked));
    t.socket.receive(card(Swapped));
    t.device.learnLabel("me@example.com");
    expect(t.view()).toMatchObject({ isChanged: true, words: undefined });
    expect(t.view()?.reading).toBeUndefined();
    expect(t.device.read).toEqual([Asked]);
  });

  it("leaves every other open card as it was when one changes", async () => {
    const t = await showing(card(Asked), card(Asked, { cardId: "card-10" }));
    const other = t.view("card-10")?.reading;
    t.socket.receive(card(Swapped));
    expect(t.view("card-10")).toMatchObject({ reading: other, words: wordsFor(Asked, "Your connected account") });
    t.store.approve("card-10", other);
    expect(t.device.signedFor).toEqual([{ action: Asked, expires: Expires }]);
    // One card's reading approves no other card.
    t.store.approve("card-9", other);
    expect(t.device.signedFor).toHaveLength(1);
  });

  it("lets a card go to hold a sixty-fifth with the yes on its way for it: a card that opens under its id after is no card anyone answered", async () => {
    const t = await showing(card(Asked));
    const first = t.view()?.reading;
    t.store.approve("card-9", first);
    expect(t.device.signedFor).toEqual([{ action: Asked, expires: Expires }]);
    await settled();
    for (let n = 0; n < 64; n += 1) {
      t.socket.receive(card(Asked, { cardId: `other-${n}` }));
    }
    expect(t.view()).toBeUndefined();
    // Another action under the id: read afresh, with nothing on its way, and the yes given to the first card signs nothing for it.
    t.socket.receive(card(Swapped));
    expect(t.view()).toMatchObject({ words: wordsFor(Swapped, "Your connected account"), answer: { kind: "none" } });
    expect(t.view()?.reading).not.toBe(first);
    t.store.approve("card-9", first);
    expect(t.device.signedFor).toHaveLength(1);
    // The approval of the first action is not sent again under the card that asks for the second.
    const again = await reconnected(t, card(Swapped));
    expect(again.sent.filter((frame) => frame.type === "approve")).toEqual([]);
    expect(t.view()?.answer).toEqual({ kind: "none" });
  });

  it("says nothing on a new card of a refusal your Sylo sent under its id before it opened, or of one for a card a sync let go", async () => {
    const t = await showing(card(Asked));
    // A refusal naming a card this chat doesn't hold is kept for no one.
    t.socket.receive({ type: "approval_refused", cardId: "card-10", code: "approval_used_up" });
    t.socket.receive(card(Asked, { cardId: "card-10" }));
    expect(t.view("card-10")?.answer).toEqual({ kind: "none" });
    // A refusal of this device's yes, then a sync that no longer shows the card, then another card under the id.
    t.store.approve("card-9", t.view()?.reading);
    await settled();
    t.socket.receive({ type: "approval_refused", cardId: "card-9", code: "expired" });
    expect(t.view()?.answer).toEqual({ kind: "refused", code: "expired" });
    const socket = await reconnected(t);
    socket.receive(card(Swapped));
    expect(t.view()?.answer).toEqual({ kind: "none" });
  });

  it("leaves no receipt for a card a sync let go: what it read for that card names nothing your Sylo says of the id after", async () => {
    const t = await showing(card(Asked));
    expect(t.view()?.words).toBeDefined();
    const socket = await reconnected(t);
    expect(t.store.getSnapshot().approvals).toEqual([]);
    // Whatever settles under the id now, this device no longer holds a card to say it of: the first card's words aren't lent to it.
    socket.receive(card(Swapped, { state: "approved" }));
    expect(t.store.getSnapshot().approvalReceipts).toEqual([]);
  });
});

describe("routine cards and the routines your Sylo lists", () => {
  const card: ServerFrame = {
    type: "card",
    cardId: "card-7",
    kind: "routine",
    state: "open",
    schedule: { tz: "Europe/Lisbon", at: [420] },
    scopes: ["core"],
    expires: AT + 60_000,
  };
  const list: ServerFrame = {
    type: "routines",
    routines: [
      {
        routine: "morningBriefOnWeekdays",
        title: "Morning brief",
        schedule: { tz: "Europe/Lisbon", at: [420] },
        scopes: [{ scope: "core", epoch: 1 }],
        root: "r".repeat(43),
        intent: "r".repeat(43),
        exp: AT + 1000,
        state: "active",
        next: AT + 500,
      },
    ],
  };

  async function withCard() {
    const t = setup();
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    const socket = t.latest();
    if (socket === undefined) {
      throw new Error("no socket");
    }
    socket.accept();
    socket.receive({ type: "welcome", minor: 4, latestSeq: 0 }, { type: "presence", state: "needs-you", since: AT }, list, card, { type: "pong" });
    return { ...t, socket };
  }

  it("shows a waiting card, sends the routine intent the device signed for it, and leaves a receipt once it's signed", async () => {
    const { store, socket } = await withCard();
    expect(store.takesRoutines).toBe(true);
    const reading = store.getSnapshot().routineCards[0]?.reading;
    expect(reading).toEqual(expect.any(String));
    expect(store.getSnapshot().routineCards).toEqual([{ card, reading, answer: { kind: "none" } }]);
    expect(store.signRoutine("card-7", "aW50ZW50", reading)).toBe(true);
    expect(socket.sent.at(-1)).toEqual({ type: "routine_intent", intent: "aW50ZW50", cardId: "card-7" });
    expect(store.getSnapshot().routineCards[0]?.answer).toEqual({ kind: "sending", decision: "sign" });
    socket.receive({ ...card, state: "signed" } as ServerFrame);
    expect(store.getSnapshot().routineCards).toEqual([]);
    expect(store.getSnapshot().routineReceipts).toEqual([{ cardId: "card-7", state: "signed" }]);
  });

  it("says when your Sylo refused the intent, and hands what it says of routines to whoever listens", async () => {
    const { store, socket } = await withCard();
    const heard: string[] = [];
    store.onRoutines((event) => heard.push(event.kind));
    store.signRoutine("card-7", "aW50ZW50", store.getSnapshot().routineCards[0]?.reading);
    socket.receive({ type: "routine_refused", cardId: "card-7", code: "wrong_routine" }, list, { type: "routines", routines: [] });
    expect(store.getSnapshot().routineCards[0]?.answer).toEqual({ kind: "refused", code: "wrong_routine" });
    expect(heard).toEqual(["routine_refused", "routines"]);
  });

  it("keeps the list your Sylo sent, and a pause until the list shows it", async () => {
    const { store, socket } = await withCard();
    expect(store.getSnapshot().routines).toEqual(list);
    store.pauseRoutine("morningBriefOnWeekdays", true);
    expect(socket.sent.at(-1)).toEqual({ type: "routine_pause", routine: "morningBriefOnWeekdays", paused: true });
    expect(store.getSnapshot().routinesPausing).toEqual(new Map([["morningBriefOnWeekdays", true]]));
    socket.receive({
      type: "routines",
      routines: [
        {
          routine: "morningBriefOnWeekdays",
          schedule: { tz: "Europe/Lisbon", at: [420] },
          scopes: [{ scope: "core", epoch: 1 }],
          root: "r".repeat(43),
          intent: "r".repeat(43),
          exp: AT + 1000,
          state: "paused",
        },
      ],
    });
    expect(store.getSnapshot().routinesPausing.size).toBe(0);
  });

  it("sends no routine intent for a card your Sylo sent again changed, or for a yes given to another card, and still declines", async () => {
    const { store, socket } = await withCard();
    const reading = store.getSnapshot().routineCards[0]?.reading;
    // The same card sent again changes nothing; one that reads more is held for no one to sign.
    socket.receive(card);
    expect(store.getSnapshot().routineCards[0]?.reading).toBe(reading);
    socket.receive({ ...card, scopes: ["connectors", "conversation", "core"] } as ServerFrame);
    expect(store.getSnapshot().routineCards).toEqual([{ card, isChanged: true, answer: { kind: "none" } }]);
    const before = socket.sent.length;
    expect(store.signRoutine("card-7", "aW50ZW50", reading)).toBe(false);
    expect(store.signRoutine("card-7", "aW50ZW50", undefined)).toBe(false);
    expect(socket.sent).toHaveLength(before);
    store.declineRoutine("card-7");
    expect(socket.sent.at(-1)).toEqual({ type: "decline", cardId: "card-7" });

    // Withdrawn, then another card under the id: the first card's reading sends nothing for it, its own does.
    const wider = { ...card, scopes: ["connectors", "core"] } as ServerFrame;
    socket.receive({ ...card, state: "closed" } as ServerFrame, wider);
    const next = store.getSnapshot().routineCards[0];
    expect(next).toMatchObject({ card: wider, reading: expect.any(String) });
    expect(next?.reading).not.toBe(reading);
    expect(store.signRoutine("card-7", "aW50ZW50", reading)).toBe(false);
    expect(store.signRoutine("card-7", "aW50ZW50", next?.reading)).toBe(true);
    expect(socket.sent.at(-1)).toEqual({ type: "routine_intent", intent: "aW50ZW50", cardId: "card-7" });
  });

  it("asks for a run now on a connection of minor 6, and hands its answer to whoever hears routines", async () => {
    const t = setup();
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    const socket = t.latest();
    if (socket === undefined) {
      throw new Error("no socket");
    }
    socket.accept();
    socket.receive({ type: "welcome", minor: 6, latestSeq: 0 }, { type: "presence", state: "idle", since: AT }, list, { type: "pong" });
    const heard: RoutineEvent[] = [];
    t.store.onRoutines((event) => heard.push(event));
    t.store.runRoutine("morningBriefOnWeekdays", "run-1");
    expect(socket.sent.at(-1)).toEqual({ type: "routine_run", requestId: "run-1", routine: "morningBriefOnWeekdays" });
    socket.receive({ type: "routine_run_result", requestId: "run-1", outcome: "refused", code: "running" });
    expect(heard).toEqual([{ kind: "routine_run", requestId: "run-1", outcome: "refused", code: "running" }]);
  });
});

describe("the person's notes", () => {
  const marker = "store-A";
  const kept = (note: number, text: string, more: Record<string, unknown> = {}) => ({ note, version: 1, at: AT - note, by: "sylo" as const, text, ...more });
  const said = (changed: number, count: number, after?: number): ServerFrame => ({
    type: "notes",
    store: marker,
    count,
    changed,
    ...(after === undefined ? {} : { after }),
  });

  /** A connection to a Sylo of `minor`, synced, with whoever hears notes listening. */
  async function connected(minor: number = NOTES_MINOR, sync: readonly ServerFrame[] = [said(100, 2)]) {
    const t = setup();
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    const socket = t.latest();
    if (socket === undefined) {
      throw new Error("no socket");
    }
    socket.accept();
    socket.receive({ type: "welcome", minor, latestSeq: 0 }, { type: "presence", state: "idle", since: AT }, ...sync, { type: "pong" });
    const heard: NoteEvent[] = [];
    const stop = t.store.onNotes((event) => heard.push(event));
    return { ...t, socket, heard, stop };
  }

  /** The same, with the two notes listed. */
  async function listed() {
    const t = await connected();
    t.store.listNotes();
    t.socket.receive({
      type: "notes_page",
      requestId: "msg-1",
      store: marker,
      notes: [kept(2, "Allergic to penicillin"), kept(1, "Prefers the aisle seat")],
      more: false,
    });
    t.heard.length = 0;
    return t;
  }

  it("lists the notes when a screen asks, pages them, and lets them go", async () => {
    const t = await connected(NOTES_MINOR, [said(100, 3)]);
    expect(t.store.takesNotes).toBe(true);
    expect(t.store.notes).toMatchObject({ status: "idle", store: marker, notes: [], count: 3 });
    t.store.listNotes();
    expect(t.socket.sent.at(-1)).toEqual({ type: "notes_list", requestId: "msg-1" });
    expect(t.store.notes.status).toBe("loading");
    t.socket.receive({ type: "notes_page", requestId: "msg-1", store: marker, notes: [kept(3, "c"), kept(2, "b")], more: true });
    expect(t.store.notes).toMatchObject({ status: "ready", notes: [kept(3, "c"), kept(2, "b")], more: true, loadingMore: false });
    t.store.moreNotes();
    expect(t.socket.sent.at(-1)).toEqual({ type: "notes_list", requestId: "msg-2", before: 2, store: marker });
    expect(t.store.notes.loadingMore).toBe(true);
    t.socket.receive({ type: "notes_page", requestId: "msg-2", store: marker, notes: [kept(1, "a")], more: false });
    expect(t.store.notes.notes.map((note) => note.note)).toEqual([3, 2, 1]);
    // each step that changed what `notes` gives said so, and nothing else was heard
    expect(t.heard.map((event) => event.kind)).toEqual(["notes", "notes", "notes", "notes"]);
    t.store.forgetNotes();
    expect(t.store.notes).toMatchObject({ status: "idle", notes: [] });
  });

  it("hands on each change as it came, your Sylo's with the words before, and keeps those words nowhere", async () => {
    const t = await listed();
    const first = t.store.notes;
    const before = t.store.getSnapshot();
    t.socket.receive(
      { type: "note", ...kept(2, "Allergic to amoxicillin", { version: 2, changed: AT }), cause: "turn", was: { text: "WORDS-BEFORE" } },
      said(101, 2, 100),
    );
    expect(t.heard).toEqual([
      {
        kind: "note",
        note: { type: "note", ...kept(2, "Allergic to amoxicillin", { version: 2, changed: AT }), cause: "turn", was: { text: "WORDS-BEFORE" } },
        // each change comes with the marker of the store its id belongs to: what a way back keeps with the id
        store: marker,
      },
      { kind: "notes" },
      { kind: "notes" },
    ]);
    expect(t.store.notes.notes[0]).toEqual(kept(2, "Allergic to amoxicillin", { version: 2, changed: AT }));
    expect(JSON.stringify([t.store.notes.notes, [...t.store.notes.ops], t.store.getSnapshot()])).not.toContain("WORDS-BEFORE");
    // what was read before is a copy: the session changing its own list leaves it as it was read
    expect(first.notes[0]).toEqual(kept(2, "Allergic to penicillin"));
    // and the snapshot the other screens read shows nothing of notes, before or after
    expect(Object.keys(t.store.getSnapshot())).toEqual(Object.keys(before));
    expect(Object.keys(before).some((key) => /note/i.test(key))).toBe(false);
    // a removal is heard too, and nothing once the listener is let go
    t.socket.receive({ type: "note", note: 1, version: 2, gone: AT, cause: "device" }, said(102, 1, 101));
    expect(t.store.notes.notes.map((note) => note.note)).toEqual([2]);
    t.stop();
    const heard = t.heard.length;
    t.socket.receive({ type: "note", ...kept(3, "New"), cause: "run", runId: "run-1" }, said(103, 2, 102));
    expect(t.heard).toHaveLength(heard);
  });

  it("sends each op once under the id given, naming the store and the version, and hands its answer to whoever hears notes", async () => {
    const t = await listed();
    expect(t.store.addNote("op-1", "The spare key is at number 14", "Home")).toBe(true);
    expect(t.socket.sent.at(-1)).toEqual({ type: "note_add", opId: "op-1", text: "The spare key is at number 14", topic: "Home" });
    expect([...t.store.notes.ops.keys()]).toEqual(["op-1"]);
    t.socket.receive({ type: "note_result", opId: "op-1", outcome: "done", notes: [3] });
    expect(t.heard.filter((event) => event.kind === "note_result")).toEqual([{ kind: "note_result", opId: "op-1", outcome: "done", notes: [3] }]);
    expect(t.store.notes.ops.size).toBe(0);

    expect(t.store.editNote("op-2", marker, 2, 1, { text: "Allergic to amoxicillin", topic: "" })).toBe(true);
    expect(t.socket.sent.at(-1)).toEqual({ type: "note_edit", opId: "op-2", store: marker, note: 2, version: 1, text: "Allergic to amoxicillin", topic: "" });
    t.socket.receive({ type: "note_result", opId: "op-2", outcome: "refused", code: "changed" });
    expect(t.heard.at(-2)).toEqual({ kind: "note_result", opId: "op-2", outcome: "refused", code: "changed" });

    expect(t.store.removeNotes("op-3", marker, { notes: [{ note: 1, version: 1 }] })).toBe(true);
    expect(t.socket.sent.at(-1)).toEqual({ type: "notes_remove", opId: "op-3", store: marker, notes: [{ note: 1, version: 1 }] });
    expect(t.store.removeNotes("op-4", marker, { through: 2 })).toBe(true);
    expect(t.socket.sent.at(-1)).toEqual({ type: "notes_remove", opId: "op-4", store: marker, through: 2 });
    expect(t.store.restoreNote("op-5", marker, 1, { text: "Prefers the aisle seat", topic: "Travel" })).toBe(true);
    expect(t.socket.sent.at(-1)).toEqual({ type: "note_restore", opId: "op-5", store: marker, note: 1, text: "Prefers the aisle seat", topic: "Travel" });
  });

  it("brings lines in as one op a chunk under the batch and the source given, and hands on how many were kept, skipped and held back", async () => {
    const t = await listed();
    const drawn = vi.fn();
    t.store.subscribe(drawn);
    expect(t.store.importNotes("op-1", "batch-1", "chatgpt", ["Takes coffee black", "Works from home on Fridays"])).toBe(true);
    expect(t.socket.sent.at(-1)).toEqual({
      type: "notes_import",
      opId: "op-1",
      batch: "batch-1",
      from: "chatgpt",
      lines: ["Takes coffee black", "Works from home on Fridays"],
    });
    expect([...t.store.notes.ops.keys()]).toEqual(["op-1"]);
    t.socket.receive(
      { type: "note", ...kept(3, "Takes coffee black", { by: "import", from: "chatgpt", batch: "batch-1" }), cause: "device" },
      said(101, 3, 100),
      { type: "note_result", opId: "op-1", outcome: "done", notes: [3], same: 1, leftOut: 0 },
    );
    expect(t.heard.filter((event) => event.kind === "note_result")).toEqual([
      { kind: "note_result", opId: "op-1", outcome: "done", notes: [3], same: 1, leftOut: 0 },
    ]);
    expect(t.store.notes.ops.size).toBe(0);
    expect(t.store.notes.notes[0]).toMatchObject({ note: 3, by: "import", from: "chatgpt", batch: "batch-1" });
    // an import is of notes alone: the chat on screen is not drawn again for it
    expect(drawn).not.toHaveBeenCalled();
    // an answered op's id is free again, so a chunk your Sylo turned down goes again as the same op
    expect(t.store.importNotes("op-2", "batch-1", "chatgpt", ["Shoe size 42"])).toBe(true);
    // while it is on its way its id is taken
    expect(t.store.importNotes("op-2", "batch-1", "chatgpt", ["Shoe size 42"])).toBe(false);
    t.socket.receive({ type: "note_result", opId: "op-2", outcome: "refused", code: "busy" });
    expect(t.heard.at(-2)).toEqual({ kind: "note_result", opId: "op-2", outcome: "refused", code: "busy" });
    expect(t.store.importNotes("op-2", "batch-1", "chatgpt", ["Shoe size 42"])).toBe(true);
    expect(t.socket.sent.filter((frame) => frame.type === "notes_import" && frame.opId === "op-2")).toHaveLength(2);
    t.socket.receive({ type: "note_result", opId: "op-2", outcome: "done", notes: [], same: 1, leftOut: 0 });
    // lines a frame can't carry send nothing: an empty line, one too long, more than fifty, a source that is no fixed word
    const sent = t.socket.sent.length;
    expect(t.store.importNotes("op-3", "batch-1", "chatgpt", ["Fine", "   "])).toBe(false);
    expect(t.store.importNotes("op-3", "batch-1", "chatgpt", ["x".repeat(2001)])).toBe(false);
    expect(
      t.store.importNotes(
        "op-3",
        "batch-1",
        "chatgpt",
        Array.from({ length: 51 }, (_, i) => `Line ${i}`),
      ),
    ).toBe(false);
    expect(t.store.importNotes("op-3", "batch-1", "My old notes app", ["Fine"])).toBe(false);
    expect(t.socket.sent).toHaveLength(sent);
    expect(t.store.getSnapshot().notice).toBeUndefined();
  });

  it("sends an op under the marker the caller read the note under, and nothing under one the session no longer holds", async () => {
    const t = await listed();
    const read = t.store.notes.store;
    expect(read).toBe(marker);
    // The store starts again under another marker: the same ids name other notes now.
    t.socket.receive({ type: "notes", store: "store-B", count: 1, changed: 5 });
    t.socket.receive({ type: "notes_page", requestId: "msg-2", store: "store-B", notes: [kept(2, "Another store's note")], more: false });
    expect(t.store.notes).toMatchObject({ status: "ready", store: "store-B" });
    const sent = t.socket.sent.length;
    t.heard.length = 0;
    expect(t.store.editNote("op-1", marker, 2, 1, { text: "Allergic to amoxicillin" })).toBe(true);
    expect(t.store.removeNotes("op-2", marker, { notes: [{ note: 2, version: 1 }] })).toBe(true);
    expect(t.store.removeNotes("op-3", marker, { through: 2 })).toBe(true);
    expect(t.store.restoreNote("op-4", marker, 1, { text: "Prefers the aisle seat" })).toBe(true);
    expect(t.socket.sent).toHaveLength(sent);
    expect(t.heard).toEqual(["op-1", "op-2", "op-3", "op-4"].map((opId) => ({ kind: "note_result", opId, outcome: "refused", code: "stale" })));
    // Under the marker it holds now, the same call goes.
    expect(t.store.editNote("op-5", "store-B", 2, 1, { text: "Corrected" })).toBe(true);
    expect(t.socket.sent.at(-1)).toEqual({ type: "note_edit", opId: "op-5", store: "store-B", note: 2, version: 1, text: "Corrected" });
  });

  it("builds no snapshot and calls no subscriber for what your Sylo says of notes, while whoever hears notes is told", async () => {
    const t = await listed();
    const before = t.store.getSnapshot();
    const drawn = vi.fn();
    t.store.subscribe(drawn);
    // Fifty notes brought in on another device, each a frame of its own, then the count.
    for (let n = 3; n < 53; n += 1) {
      t.socket.receive({ type: "note", ...kept(n, `Brought in ${n}`, { by: "import", from: "paste", batch: "batch-1" }), cause: "device" });
    }
    t.socket.receive(said(101, 52, 100));
    // A page, an op and its answer, and the list let go and asked for again.
    t.store.addNote("op-1", "A note");
    t.socket.receive({ type: "note_result", opId: "op-1", outcome: "refused", code: "busy" });
    t.store.forgetNotes();
    t.store.listNotes();
    t.socket.receive({ type: "notes_page", requestId: "msg-2", store: marker, notes: [kept(2, "b")], more: false });
    expect(drawn).not.toHaveBeenCalled();
    expect(t.store.getSnapshot()).toBe(before);
    expect(t.heard.filter((event) => event.kind === "note")).toHaveLength(50);
    expect(t.store.notes.notes.map((note) => note.note)).toEqual([2]);
    // What the chat does show still builds one.
    t.socket.receive({ type: "message", seq: 1, at: AT, from: "sylo", text: "Noted.", messageId: "m-1" });
    expect(drawn).toHaveBeenCalledTimes(1);
    expect(t.store.getSnapshot()).not.toBe(before);
    // And so does a step that speaks of notes among other things: a new connection's welcome, with the list still wanted.
    t.socket.drop(1006);
    await vi.advanceTimersByTimeAsync(500);
    const again = t.latest();
    again?.accept();
    const beforeWelcome = drawn.mock.calls.length;
    again?.receive({ type: "welcome", minor: NOTES_MINOR, latestSeq: 1 });
    expect(drawn.mock.calls.length).toBeGreaterThan(beforeWelcome);
    expect(t.store.getSnapshot().isOpen).toBe(true);
  });

  it("says when an op's words or id can't be sent, sends nothing, and leaves the chat's notice alone", async () => {
    const t = await listed();
    const sent = t.socket.sent.length;
    expect(t.store.addNote("op-1", "   ")).toBe(false);
    expect(t.store.addNote("op-1", "x".repeat(2001))).toBe(false);
    expect(t.store.addNote("op-1", "A note", "two\nlines")).toBe(false);
    expect(t.store.editNote("op-1", marker, 2, 1, {})).toBe(false);
    expect(t.store.restoreNote("op-1", marker, 1, { text: "" })).toBe(false);
    expect(t.store.addNote("op-1", "A note")).toBe(true);
    // the same id again, while the first is on its way
    expect(t.store.addNote("op-1", "Another note")).toBe(false);
    expect(t.socket.sent).toHaveLength(sent + 1);
    expect(t.store.getSnapshot().notice).toBeUndefined();
    expect(t.heard.filter((event) => event.kind === "note_result")).toEqual([]);
    // the chat's own input still tells the person
    t.store.send("");
    expect(t.store.getSnapshot().notice).toEqual({ kind: "not_sent", problem: "empty", id: 1 });
  });

  it("sends no op with no connection, or to a Sylo that takes no notes, and says so in its result", async () => {
    const t = await listed();
    t.socket.drop(1006);
    expect(t.store.notes.status).toBe("offline");
    expect(t.store.addNote("op-1", "A note")).toBe(true);
    expect(t.heard.at(-1)).toEqual({ kind: "note_result", opId: "op-1", outcome: "offline" });
    expect(t.store.notes.ops.size).toBe(0);

    const older = await connected(NOTES_MINOR - 1, []);
    expect(older.store.takesNotes).toBe(false);
    older.store.listNotes();
    expect(older.store.notes).toMatchObject({ status: "unavailable", notes: [] });
    expect(older.store.removeNotes("op-2", marker, { through: 2 })).toBe(true);
    expect(older.heard.at(-1)).toEqual({ kind: "note_result", opId: "op-2", outcome: "offline" });
    expect(older.socket.sent.some((frame) => frame.type.startsWith("note"))).toBe(false);
  });

  it("changes nothing the chat shows: the thread, the cards and the runs are as they were", async () => {
    const t = await listed();
    t.socket.receive({ type: "message", seq: 1, at: AT, from: "sylo", text: "Noted.", messageId: "m-1" });
    const { items, runs, cards, approvals, routineCards, routines, notice } = t.store.getSnapshot();
    t.store.addNote("op-1", "A note");
    t.socket.receive({ type: "note", ...kept(3, "A note", { by: "you" }), cause: "device" }, said(101, 3, 100), {
      type: "note_result",
      opId: "op-1",
      outcome: "done",
      notes: [3],
    });
    const after = t.store.getSnapshot();
    expect(after.items).toEqual(items);
    expect({
      runs: after.runs,
      cards: after.cards,
      approvals: after.approvals,
      routineCards: after.routineCards,
      routines: after.routines,
      notice: after.notice,
    }).toEqual({
      runs,
      cards,
      approvals,
      routineCards,
      routines,
      notice,
    });
  });
});

// Client protocol, rules 179 to 185: a note's subjects reach whoever hears notes, and go out with the ops that name them, where your Sylo takes them.
describe("a note's subjects", () => {
  const marker = "store-A";
  const ana: NoteSubject = { name: "Ana", kind: "person" };
  const lisbon: NoteSubject = { name: "Lisbon", kind: "place" };

  async function connected(minor: number) {
    const t = setup();
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    const socket = t.latest();
    if (socket === undefined) {
      throw new Error("no socket");
    }
    socket.accept();
    socket.receive(
      { type: "welcome", minor, latestSeq: 0, serverMinor: minor },
      { type: "presence", state: "idle", since: AT },
      { type: "notes", store: marker, count: 1, changed: 100 },
      { type: "pong" },
    );
    const heard: NoteEvent[] = [];
    t.store.onNotes((event) => heard.push(event));
    return { ...t, socket, heard };
  }

  it("files an import where your Sylo takes it, hands on what it came to once, and sends nothing to an older Sylo", async () => {
    const older = await connected(LABELS_MINOR - 1);
    expect(older.store.takesLabels).toBe(false);
    const sentBefore = older.socket.sent.length;
    expect(older.store.labelNotes("op-1", marker, "batch-1")).toBe(false);
    expect(older.socket.sent).toHaveLength(sentBefore);
    const t = await connected(LABELS_MINOR);
    expect(t.store.takesLabels).toBe(true);
    expect(t.store.labelNotes("op-1", marker, "batch-1")).toBe(true);
    expect(t.socket.sent.at(-1)).toEqual({ type: "notes_label", opId: "op-1", store: marker, batch: "batch-1" });
    t.socket.receive({ type: "note_result", opId: "op-1", outcome: "done", count: 2, subjects: 1, inUse: 3, missed: 0 });
    expect(t.heard.filter((event) => event.kind === "note_result")).toEqual([
      { kind: "note_result", opId: "op-1", outcome: "done", count: 2, subjects: 1, inUse: 3, missed: 0 },
    ]);
    expect(t.store.getSnapshot().notice).toBeUndefined();
  });

  it("hands on the subjects your Sylo says a note has, in its event and in the list, as kept", async () => {
    const t = await connected(NOTE_SUBJECTS_MINOR);
    expect(t.store.takesSubjects).toBe(true);
    t.store.listNotes();
    t.socket.receive({
      type: "notes_page",
      requestId: "msg-1",
      store: marker,
      notes: [{ note: 1, version: 1, at: AT, by: "sylo", text: "Ana moved to Lisbon", about: [ana, lisbon] }],
      more: false,
    });
    expect(t.store.notes.notes[0]?.about).toEqual([ana, lisbon]);
    const told = {
      type: "note",
      note: 1,
      version: 2,
      at: AT,
      by: "sylo",
      text: "Ana moved to Lisbon",
      about: [lisbon],
      cause: "turn",
      was: { text: "Ana moved to Lisbon", about: [ana, lisbon] },
    } satisfies ServerFrame;
    t.socket.receive(told, { type: "notes", store: marker, count: 1, changed: 101, after: 100 });
    expect(t.heard.find((event) => event.kind === "note")).toEqual({ kind: "note", note: told, store: marker });
    expect(t.store.notes.notes[0]?.about).toEqual([lisbon]);
    // the subjects before are the change's, as the words before are: nowhere in the list
    expect(JSON.stringify(t.store.notes.notes)).not.toContain('Ana","kind');
  });

  it("sends an op's subjects to a Sylo that takes them, and the op without them to one that doesn't", async () => {
    const t = await connected(NOTE_SUBJECTS_MINOR);
    expect(t.store.addNote("op-1", "Ana moved", undefined, [ana])).toBe(true);
    expect(t.socket.sent.at(-1)).toEqual({ type: "note_add", opId: "op-1", text: "Ana moved", about: [ana] });
    expect(t.store.editNote("op-2", marker, 1, 1, { about: [] })).toBe(true);
    expect(t.socket.sent.at(-1)).toEqual({ type: "note_edit", opId: "op-2", store: marker, note: 1, version: 1, about: [] });
    expect(t.store.restoreNote("op-3", marker, 1, { text: "Ana moved", about: [ana, lisbon] })).toBe(true);
    expect(t.socket.sent.at(-1)).toEqual({ type: "note_restore", opId: "op-3", store: marker, note: 1, text: "Ana moved", about: [ana, lisbon] });

    const older = await connected(NOTE_SUBJECTS_MINOR - 1);
    expect(older.store.takesSubjects).toBe(false);
    expect(older.store.addNote("op-1", "Ana moved", undefined, [ana])).toBe(true);
    expect(older.socket.sent.at(-1)).toEqual({ type: "note_add", opId: "op-1", text: "Ana moved" });
    // a correction of subjects alone has nothing such a Sylo can take: nothing is sent
    const sent = older.socket.sent.length;
    expect(older.store.editNote("op-2", marker, 1, 1, { about: [ana] })).toBe(false);
    expect(older.socket.sent).toHaveLength(sent);
  });
});

describe("the person's pages", () => {
  const marker = "store-A";
  const ana = "AAECAwQFBgcICQoLDA0ODw";
  const line = (page: string, at: number) => ({ page, address: "person/ana", title: "Ana", version: 1, by: "you" as const, at, size: 9 });

  async function connected(minor: number) {
    const t = setup();
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    const socket = t.latest();
    if (socket === undefined) {
      throw new Error("no socket");
    }
    socket.accept();
    socket.receive(
      { type: "welcome", minor, latestSeq: 0, serverMinor: minor },
      { type: "presence", state: "idle", since: AT },
      ...(minor >= PAGES_MINOR ? [{ type: "pages", store: marker, count: 1, changed: 100 } as const] : []),
      { type: "pong" },
    );
    const heard: PageEvent[] = [];
    const notes: NoteEvent[] = [];
    t.store.onPages((event) => heard.push(event));
    t.store.onNotes((event) => notes.push(event));
    return { ...t, socket, heard, notes };
  }

  it("lists the pages when a screen asks, hands on each change and each page read whole, and builds no snapshot for them", async () => {
    const t = await connected(PAGES_MINOR);
    expect(t.store.takesPages).toBe(true);
    expect(t.store.pages).toMatchObject({ status: "idle", store: marker, pages: [], count: 1 });
    t.store.listPages();
    expect(t.socket.sent.at(-1)).toEqual({ type: "pages_list", requestId: "msg-1" });
    t.socket.receive({ type: "pages_page", requestId: "msg-1", pages: [line(ana, AT)], more: false, store: marker });
    expect(t.store.pages).toMatchObject({ status: "ready", pages: [line(ana, AT)] });
    const before = t.store.getSnapshot();
    const changed = { type: "page", ...line(ana, AT + 1), version: 2 } as const;
    t.socket.receive(changed, { type: "pages", store: marker, count: 1, changed: 101, after: 100 });
    expect(t.store.getSnapshot()).toBe(before);
    expect(t.heard).toContainEqual({ kind: "page", page: changed, store: marker });
    expect(t.store.pages.pages[0]?.version).toBe(2);
    t.store.getPage("get-1", { page: ana });
    expect(t.socket.sent.at(-1)).toEqual({ type: "page_get", requestId: "get-1", page: ana });
    const whole = {
      store: marker,
      page: ana,
      address: "person/ana",
      title: "Ana",
      article: "Ana is kind.",
      version: 2,
      by: "you",
      at: AT,
      pins: 1,
      conflicts: 0,
    } as const;
    // asking sends a frame, as any input does; what comes back builds no new snapshot
    const asked = t.store.getSnapshot();
    t.socket.receive({ type: "page_article", requestId: "get-1", ...whole });
    expect(t.store.getSnapshot()).toBe(asked);
    expect(t.heard.at(-1)).toEqual({ kind: "page_article", requestId: "get-1", outcome: "answered", read: whole });
    // nothing of the pages is in the chat's snapshot, and hearing them built no new one; the notes' listeners heard nothing of them
    expect(t.notes).toEqual([]);
    expect(JSON.stringify(t.store.getSnapshot())).not.toContain("Ana is kind");
    t.store.forgetPages();
    expect(t.store.pages).toMatchObject({ status: "idle", pages: [] });
  });

  it("sends the person's edit and removal, says false for one it wouldn't send, and hands on the answer", async () => {
    const t = await connected(PAGES_MINOR);
    expect(t.store.editPage("op-1", marker, { page: ana, version: 2 }, "Ana is kind.")).toBe(true);
    expect(t.socket.sent.at(-1)).toEqual({ type: "page_edit", opId: "op-1", store: marker, page: ana, version: 2, article: "Ana is kind." });
    expect(t.store.pages.ops.has("op-1")).toBe(true);
    expect(t.store.editPage("op-1", marker, { page: ana, version: 2 }, "Again.")).toBe(false);
    expect(t.store.editPage("op-2", marker, { you: true }, "a".repeat(MAX_ARTICLE_BYTES + 1))).toBe(false);
    expect(t.store.removePage("op-3", marker, ana, 2)).toBe(true);
    expect(t.socket.sent.at(-1)).toEqual({ type: "page_remove", opId: "op-3", store: marker, page: ana, version: 2 });
    t.socket.receive({ type: "page_result", opId: "op-1", outcome: "refused", code: "citation_unknown", ref: "n4" });
    expect(t.heard).toContainEqual({ kind: "page_result", opId: "op-1", outcome: "refused", code: "citation_unknown", ref: "n4" });
  });

  it("hands on a page your Sylo changed in a turn, with the store's marker, and builds no snapshot for it (rules 201 to 203)", async () => {
    const t = await connected(PAGE_RECEIPTS_MINOR);
    // the marker a receipt is heard under is the notes' (rule 187: pages are counted under the notes' own)
    t.socket.receive({ type: "notes", store: marker, count: 0, changed: 1 });
    const before = t.store.getSnapshot();
    const receipt = { type: "page_receipt", page: ana, version: 3, change: "written", cause: "turn", turn: "turn-1", seq: 4, held: 2 } as const;
    t.socket.receive(receipt);
    expect(t.heard).toContainEqual({ kind: "page_receipt", receipt, store: marker });
    expect(t.store.getSnapshot()).toBe(before);
    expect(t.notes.filter((event) => event.kind !== "notes")).toEqual([]);
  });

  it("hands on a receipt a sync tells again, with the store's marker, and builds no snapshot for it (rules 860 to 866)", async () => {
    const t = await connected(RECEIPTS_MINOR);
    t.socket.receive({ type: "notes", store: marker, count: 0, changed: 1 });
    const told: ReceiptEvent[] = [];
    const stop = t.store.onReceipts((event) => told.push(event));
    const before = t.store.getSnapshot();
    const receipt = { type: "receipt", kind: "page", target: ana, change: "written", version: 3, at: AT, turn: "turn-1", seq: 4, standing: "gone" } as const;
    t.socket.receiveAt(RECEIPTS_MINOR, receipt);
    expect(told).toEqual([{ kind: "receipt", receipt, store: marker }]);
    expect(t.store.getSnapshot()).toBe(before);
    stop();
    t.socket.receiveAt(RECEIPTS_MINOR, { ...receipt, version: 4 });
    expect(told).toHaveLength(1);
  });

  it("takes no pages from a Sylo of the minor before, and says why", async () => {
    const t = await connected(PAGES_MINOR - 1);
    expect(t.store.takesPages).toBe(false);
    t.store.listPages();
    expect(t.store.pages.status).toBe("unavailable");
    t.store.getPage("get-1", { address: "person/you" });
    expect(t.heard.at(-1)).toEqual({ kind: "page_article", requestId: "get-1", outcome: "unavailable" });
    const sent = t.socket.sent.length;
    expect(t.store.editPage("op-1", marker, { you: true }, "Me.")).toBe(true);
    expect(t.socket.sent).toHaveLength(sent);
    expect(t.heard.at(-1)).toEqual({ kind: "page_result", opId: "op-1", outcome: "offline" });
  });
});

describe("the sources facts cite and a paste brought in", () => {
  const marker = "src-A";
  const id = "AAECAwQFBgcICQoLDA0ODw";
  const listed = (at: number, more: Record<string, unknown> = {}) => ({
    source: id,
    kind: "import",
    at,
    version: 1,
    state: "kept" as const,
    facts: 2,
    ...more,
  });

  async function connected(minor: number) {
    const t = setup();
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    const socket = t.latest();
    if (socket === undefined) {
      throw new Error("no socket");
    }
    socket.accept();
    socket.receive(
      { type: "welcome", minor, latestSeq: 0, serverMinor: minor },
      { type: "presence", state: "idle", since: AT },
      ...(minor >= SOURCES_MINOR
        ? [{ type: "notes", store: marker, count: 0, changed: 1 } as const, { type: "sources", store: marker, count: 1, changed: 1 } as const]
        : []),
      { type: "pong" },
    );
    const heard: SourceEvent[] = [];
    t.store.onSources((event) => heard.push(event));
    return { ...t, socket, heard };
  }

  it("speaks the highest minor, so a Sylo that takes imports does", async () => {
    const t = await connected(SOURCE_IMPORT_MINOR);
    expect(t.socket.sent[0]).toMatchObject({ type: "hello", minor: SESSION_MINOR });
    expect(t.store.takesSources).toBe(true);
    expect(t.store.takesImports).toBe(true);
  });

  it("lists sources when a screen asks, hands on each source and read, and builds no snapshot for them", async () => {
    const t = await connected(SOURCE_IMPORT_MINOR);
    t.store.listSources();
    expect(t.socket.sent.at(-1)).toEqual({ type: "sources_list", requestId: "msg-1" });
    t.socket.receive({ type: "sources_page", requestId: "msg-1", sources: [listed(AT)], more: false, store: marker });
    expect(t.store.sources).toMatchObject({ status: "ready", store: marker, sources: [listed(AT)] });
    const before = t.store.getSnapshot();
    t.socket.receive({ type: "source", ...listed(AT, { facts: 3, version: 2 }) }, { type: "sources", store: marker, count: 1, changed: 2, after: 1 });
    expect(t.store.getSnapshot()).toBe(before);
    expect(t.store.sources.sources[0]?.facts).toBe(3);
    t.store.getSource("read-1", id, marker, 1);
    expect(t.socket.sent.at(-1)).toEqual({ type: "source_get", requestId: "read-1", source: id, store: marker, part: 1 });
    t.socket.receive({
      type: "source_view",
      requestId: "read-1",
      store: marker,
      source: listed(AT, { hasBody: true }),
      body: { part: 1, parts: 1, text: "words" },
    });
    expect(t.heard.at(-1)).toMatchObject({ kind: "source_view", requestId: "read-1", outcome: "answered" });
  });

  it("forgets a source as an op, and brings a paste in as parts answered by source_import_result", async () => {
    const t = await connected(SOURCE_IMPORT_MINOR);
    expect(t.store.forgetSource("forget-1", marker, id, 2)).toBe(true);
    expect(t.socket.sent.find((frame) => frame.type === "source_forget")).toMatchObject({ opId: "forget-1", source: id, facts: 2 });
    expect(t.store.importPaste("imp-1", { from: "chatgpt", recognised: "sure", text: "My favourite beer is Guinness" })).toBe(true);
    const part = t.socket.sent.findLast((frame) => frame.type === "source_import");
    expect(part).toMatchObject({ type: "source_import", import: "imp-1", from: "chatgpt", recognised: "sure", part: 1, parts: 1 });
    t.socket.receive({ type: "source_import_result", opId: (part as { opId: string }).opId, outcome: "done", received: 1, source: id, store: marker });
    expect(t.heard.at(-1)).toMatchObject({ kind: "source_import_result", outcome: "done", source: id });
  });

  it("asks for the messages around one, answered as an event of its own", async () => {
    const t = await connected(SOURCE_IMPORT_MINOR);
    const around: unknown[] = [];
    t.store.onAround((event) => around.push(event));
    t.store.askMessagesAround("around-1", { seq: 40, before: 5, after: 5 });
    expect(t.socket.sent.at(-1)).toEqual({ type: "messages_around", requestId: "around-1", seq: 40, before: 5, after: 5 });
    t.socket.receive({ type: "messages_page", requestId: "around-1", messages: [], found: false, moreBefore: false, moreAfter: false, code: "gone" });
    expect(around.at(-1)).toMatchObject({ kind: "messages_around", requestId: "around-1" });
  });

  it("searches the conversation, answered as an event of its own, and says unsupported to a Sylo of minor 40", async () => {
    const t = await connected(CHAT_SEARCH_MINOR);
    const heard: unknown[] = [];
    t.store.onSearch((event) => heard.push(event));
    expect(t.store.takesSearch).toBe(true);
    t.store.askSearch("search-1", "dentist", 40);
    expect(t.socket.sent.at(-1)).toEqual({ type: "messages_search", requestId: "search-1", query: "dentist", before: 40 });
    t.socket.receive({ type: "search_page", requestId: "search-1", hits: [{ seq: 12, at: 1, from: "person", excerpt: "the dentist", marks: [[4, 11]] }] });
    expect(heard.at(-1)).toMatchObject({ kind: "search", requestId: "search-1", outcome: "answered" });
    const older = await connected(CHAT_SEARCH_MINOR - 1);
    const unsupported: unknown[] = [];
    older.store.onSearch((event) => unsupported.push(event));
    older.store.askSearch("search-2", "dentist");
    expect(unsupported).toEqual([{ kind: "search", requestId: "search-2", outcome: "unsupported" }]);
  });

  it("asks for the person's Sparks, answered as an event of its own, and says unsupported to a Sylo of minor 43", async () => {
    const t = await connected(SPARKS_MINOR);
    const heard: unknown[] = [];
    t.store.onSparks((event) => heard.push(event));
    expect(t.store.takesSparks).toBe(true);
    t.store.askSparks("sparks-1");
    expect(t.socket.sent.at(-1)).toEqual({ type: "sparks_get", requestId: "sparks-1" });
    const frame = { type: "sparks", requestId: "sparks-1", plan: "free", used: 5_200_000, limit: 250_000_000, renews: 1_791_892_800_000 } as const;
    t.socket.receive(frame);
    expect(heard.at(-1)).toEqual({ kind: "sparks", requestId: "sparks-1", outcome: "answered", sparks: frame });
    const older = await connected(SPARKS_MINOR - 1);
    const unsupported: unknown[] = [];
    older.store.onSparks((event) => unsupported.push(event));
    older.store.askSparks("sparks-2");
    expect(unsupported).toEqual([{ kind: "sparks", requestId: "sparks-2", outcome: "unsupported" }]);
  });

  it("asks for the week's Sparks by category only of a Sylo that tells them, and passes them on", async () => {
    const t = await connected(SPARKS_BREAKDOWN_MINOR);
    const heard: unknown[] = [];
    t.store.onSparks((event) => heard.push(event));
    expect(t.store.takesSparksBreakdown).toBe(true);
    t.store.askSparks("sparks-3", true);
    expect(t.socket.sent.at(-1)).toEqual({ type: "sparks_get", requestId: "sparks-3", breakdown: true });
    const frame: ServerFrame = {
      type: "sparks",
      requestId: "sparks-3",
      plan: "free",
      used: 300,
      limit: 250_000_000,
      renews: 1_791_892_800_000,
      breakdown: [
        { category: "chat", sparks: 200 },
        { category: "browser", sparks: 100 },
      ],
    };
    t.socket.receive(frame);
    expect(heard.at(-1)).toEqual({ kind: "sparks", requestId: "sparks-3", outcome: "answered", sparks: frame });
    // Not asked for, not sent.
    t.store.askSparks("sparks-4");
    expect(t.socket.sent.at(-1)).toEqual({ type: "sparks_get", requestId: "sparks-4" });
    // A Sylo of the minor before it is asked as it always was, and says none.
    const older = await connected(SPARKS_BREAKDOWN_MINOR - 1);
    expect(older.store.takesSparksBreakdown).toBe(false);
    older.store.askSparks("sparks-5", true);
    expect(older.socket.sent.at(-1)).toEqual({ type: "sparks_get", requestId: "sparks-5" });
  });

  it("keeps the id of the message a reply answers, told back with it or written beside it, so a tap on the quote can go to that message", async () => {
    const t = await connected(REPLY_MINOR);
    t.socket.receive({
      type: "message",
      seq: 1,
      at: AT,
      from: "person",
      text: "> Booked for 8.\n\nthanks",
      clientMessageId: "c-1",
      replyTo: { messageId: "m-7" },
    });
    expect(t.store.getSnapshot().items.at(-1)).toMatchObject({ kind: "person", seq: 1, replyToId: "m-7" });
    t.store.send("and 9?", { replyTo: { messageId: "m-8", quote: "Booked for 9." } });
    expect(t.store.getSnapshot().items.at(-1)).toMatchObject({ kind: "person", text: "and 9?", replyToId: "m-8" });
    // a message that answers none has none
    t.socket.receive({ type: "message", seq: 2, at: AT, from: "person", text: "plain", clientMessageId: "c-2" });
    expect(t.store.getSnapshot().items.find((item) => item.kind === "person" && item.key === "p:c-2")).not.toHaveProperty("replyToId");
  });

  it("shows a message about a paste with its source", async () => {
    const t = await connected(SOURCE_IMPORT_MINOR);
    t.socket.receive({
      type: "message",
      seq: 1,
      at: AT,
      from: "person",
      text: "Pasted 3 lines from ChatGPT",
      clientMessageId: "imp-1",
      kind: "import",
      source: id,
    });
    expect(t.store.getSnapshot().items.at(-1)).toMatchObject({ kind: "person", seq: 1, importSource: id });
  });
});

describe("the person's setting for what their Sylo keeps", () => {
  const never: ServerFrame = { type: "keeping", version: 0, remember: true, say: true, leaveOut: [] };
  const kept = (version: number, more: { remember?: boolean; say?: boolean; leaveOut?: string[] } = {}): ServerFrame => ({
    type: "keeping",
    version,
    remember: true,
    say: true,
    leaveOut: [],
    ...more,
    at: AT + version,
  });

  /** A connection to a Sylo of `minor`, synced, with whoever hears the setting listening. */
  async function connected(minor: number = KEEPING_MINOR, sync: readonly ServerFrame[] = [never]) {
    const t = setup();
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    const socket = t.latest();
    if (socket === undefined) {
      throw new Error("no socket");
    }
    socket.accept();
    socket.receive({ type: "welcome", minor, latestSeq: 0 }, { type: "presence", state: "idle", since: AT }, ...sync, { type: "pong" });
    const heard: KeepingEvent[] = [];
    const stop = t.store.onKeeping((event) => heard.push(event));
    return { ...t, socket, heard, stop };
  }

  it("gives the setting as the session read it, and none before one is read", async () => {
    const t = setup();
    expect(t.store.keeping).toEqual({ state: "offline", ops: new Map() });
    expect(t.store.takesKeeping).toBe(false);
    const read = await connected(KEEPING_MINOR, []);
    expect(read.store.takesKeeping).toBe(true);
    expect(read.store.keeping.state).toBe("waiting");
    read.socket.receive(kept(3, { remember: false, leaveOut: ["health"] }));
    expect(read.heard).toEqual([{ kind: "keeping" }]);
    expect(read.store.keeping).toEqual({
      state: "set",
      version: 3,
      setting: { remember: false, say: true, leaveOut: ["health"] },
      at: AT + 3,
      ops: new Map(),
    });
    read.socket.receive({ type: "keeping", version: 3, unavailable: true });
    expect(read.store.keeping).toEqual({ state: "unavailable", version: 3, ops: new Map() });
  });

  it("sends a change whole, from the version the caller names, and hands its answer to whoever hears the setting", async () => {
    const t = await connected(KEEPING_MINOR, [kept(2)]);
    // The setting moves on at your Sylo; the caller still names the version its screen drew.
    t.socket.receive(kept(5, { say: false }));
    t.heard.length = 0;
    expect(t.store.setKeeping("op-1", { remember: false, say: true, leaveOut: ["health"] }, 2)).toBe(true);
    expect(t.socket.sent.at(-1)).toEqual({
      type: "keeping_set",
      opId: "op-1",
      keeping: { remember: false, say: true, leaveOut: ["health"] },
      version: 2,
    });
    expect(t.heard).toEqual([{ kind: "keeping" }]);
    expect([...t.store.keeping.ops.keys()]).toEqual(["op-1"]);
    // Refused as changed: the setting as it is comes first, to this device alone, then the answer.
    t.socket.receive(kept(5, { say: false }), { type: "keeping_result", opId: "op-1", outcome: "refused", code: "changed" });
    expect(t.heard.slice(1)).toEqual([{ kind: "keeping" }, { kind: "keeping_result", opId: "op-1", outcome: "refused", code: "changed" }, { kind: "keeping" }]);
    expect(t.store.keeping).toMatchObject({ state: "set", version: 5, setting: { remember: true, say: false, leaveOut: [] } });
    expect(t.store.keeping.ops.size).toBe(0);
    // From the version it has now, the change is taken.
    expect(t.store.setKeeping("op-2", { remember: false, say: false, leaveOut: [] }, 5)).toBe(true);
    t.socket.receive(kept(6, { remember: false, say: false }), { type: "keeping_result", opId: "op-2", outcome: "done" });
    expect(t.heard.at(-2)).toEqual({ kind: "keeping_result", opId: "op-2", outcome: "done" });
    expect(t.store.keeping).toMatchObject({ version: 6, setting: { remember: false, say: false, leaveOut: [] } });
    // Once nobody hears, nobody is told.
    t.stop();
    const told = t.heard.length;
    t.socket.receive(kept(7));
    expect(t.heard).toHaveLength(told);
  });

  it("builds no snapshot and calls no subscriber for what your Sylo says of the setting, while whoever hears it is told", async () => {
    const t = await connected();
    const before = t.store.getSnapshot();
    const drawn = vi.fn();
    t.store.subscribe(drawn);
    t.socket.receive(kept(1, { leaveOut: ["health"] }));
    t.store.setKeeping("op-1", { remember: false, say: true, leaveOut: ["health"] }, 1);
    t.socket.receive(kept(2, { remember: false, leaveOut: ["health"] }), { type: "keeping_result", opId: "op-1", outcome: "done" });
    // A change of the setting and a note in one step still builds none.
    t.socket.receive({ type: "notes", store: "store-A", count: 0, changed: 100 });
    expect(drawn).not.toHaveBeenCalled();
    expect(t.store.getSnapshot()).toBe(before);
    expect(t.heard.filter((event) => event.kind === "keeping").length).toBeGreaterThan(2);
    // What the chat does show still builds one.
    t.socket.receive({ type: "message", seq: 1, at: AT, from: "sylo", text: "Done.", messageId: "m-1" });
    expect(drawn).toHaveBeenCalledTimes(1);
    // And so does a lost connection, which also lets go of the setting read on it.
    t.socket.drop(1006);
    expect(drawn.mock.calls.length).toBeGreaterThan(1);
    expect(t.store.keeping.state).toBe("offline");
    expect(t.heard.at(-1)).toEqual({ kind: "keeping" });
  });

  it("says when a change can't be sent, sends nothing, and leaves the chat's notice alone", async () => {
    const t = await connected();
    const sent = t.socket.sent.length;
    expect(t.store.setKeeping("op-1", { remember: true, say: true, leaveOut: ["two\nlines"] }, 0)).toBe(false);
    expect(t.store.setKeeping("op-1", { remember: true, say: true, leaveOut: ["health", "Health"] }, 0)).toBe(false);
    expect(t.store.setKeeping("op-1", { remember: true, say: true, leaveOut: ["x".repeat(33)] }, 0)).toBe(false);
    expect(t.store.setKeeping("op-1", { remember: true, say: true, leaveOut: ["health"] }, 0)).toBe(true);
    // the same id again, while the first is on its way
    expect(t.store.setKeeping("op-1", { remember: false, say: true, leaveOut: [] }, 0)).toBe(false);
    expect(t.socket.sent).toHaveLength(sent + 1);
    expect(t.store.getSnapshot().notice).toBeUndefined();
    expect(t.heard.filter((event) => event.kind === "keeping_result")).toEqual([]);
  });

  it("sends no change with no connection, or to a Sylo of an older minor, and says so in its result", async () => {
    const t = await connected();
    t.socket.drop(1006);
    expect(t.store.setKeeping("op-1", { remember: false, say: true, leaveOut: [] }, 0)).toBe(true);
    expect(t.heard.at(-1)).toEqual({ kind: "keeping_result", opId: "op-1", outcome: "offline" });
    expect(t.store.keeping.ops.size).toBe(0);

    const older = await connected(KEEPING_MINOR - 1, []);
    expect(older.store.takesKeeping).toBe(false);
    expect(older.store.keeping.state).toBe("unsupported");
    expect(older.store.setKeeping("op-2", { remember: false, say: true, leaveOut: [] }, 0)).toBe(true);
    expect(older.heard.at(-1)).toEqual({ kind: "keeping_result", opId: "op-2", outcome: "offline" });
    expect(older.socket.sent.some((frame) => frame.type.startsWith("keeping"))).toBe(false);
  });
});

describe("an op given up at a set time", () => {
  const TenMinutes = 10 * 60_000;
  const marker = "store-A";

  /** A store whose clock is the tests' own, on a connection that takes notes and has named their store. */
  async function ready() {
    const sockets: FakeSocket[] = [];
    const store = new ChatStore({
      url: "wss://edge.example.com/connect",
      token: () => Promise.resolve(TOKEN),
      socket: (url, protocols) => {
        const socket = new FakeSocket(url, protocols);
        sockets.push(socket);
        return socket;
      },
      newId: () => "id",
      random: () => 0.5,
      now: () => Date.now(),
      // ten minutes pass in these tests with no frame from your Sylo: the connection is not to be given up for silence meanwhile
      keepaliveMs: 60 * 60_000,
    });
    const heard: NoteEvent[] = [];
    store.onNotes((event) => heard.push(event));
    const open = async (): Promise<FakeSocket> => {
      const before = sockets.length;
      await vi.waitFor(() => expect(sockets.length).toBeGreaterThan(before));
      const socket = sockets.at(-1);
      if (socket === undefined) {
        throw new Error("no socket");
      }
      socket.accept();
      socket.receive(
        { type: "welcome", minor: NOTES_MINOR, latestSeq: 0 },
        { type: "presence", state: "idle", since: AT },
        { type: "notes", store: marker, count: 1, changed: 1 },
        { type: "pong" },
      );
      return socket;
    };
    store.start();
    const socket = await open();
    // waiting for the socket moved the tests' clock on: times are counted from where it stands now
    return { store, heard, open, socket, from: Date.now() };
  }

  const results = (heard: readonly NoteEvent[]) => heard.filter((event) => event.kind === "note_result");

  it("drops a put-back at the time its sender set, words and all, with a timer of its own and no frame from your Sylo", async () => {
    const t = await ready();
    expect(t.store.restoreNote("op-1", marker, 1, { text: "WORDS-HELD" }, { giveUpAt: t.from + TenMinutes })).toBe(true);
    expect(t.socket.sent.at(-1)).toEqual({ type: "note_restore", opId: "op-1", store: marker, note: 1, text: "WORDS-HELD" });
    await vi.advanceTimersByTimeAsync(TenMinutes - 1);
    expect(results(t.heard)).toEqual([]);
    expect(JSON.stringify([...t.store.notes.ops])).toContain("WORDS-HELD");
    await vi.advanceTimersByTimeAsync(1);
    expect(results(t.heard)).toEqual([{ kind: "note_result", opId: "op-1", outcome: "unknown" }]);
    expect(t.store.notes.ops.size).toBe(0);
    expect(JSON.stringify([...t.store.notes.ops])).not.toContain("WORDS-HELD");
  });

  it("drops it while not connected, and while the app has let its connection go, and sends it on no later connection", async () => {
    const t = await ready();
    t.store.editNote("op-1", marker, 1, 2, { text: "WORDS-BEFORE" }, { giveUpAt: t.from + TenMinutes });
    // as when the app goes to the background
    t.store.stop();
    await vi.advanceTimersByTimeAsync(TenMinutes);
    expect(results(t.heard)).toEqual([{ kind: "note_result", opId: "op-1", outcome: "unknown" }]);
    expect(t.store.notes.ops.size).toBe(0);
    t.store.start();
    const again = await t.open();
    expect(again.sent.some((frame) => frame.type === "note_edit")).toBe(false);
  });

  it("wakes for the earliest time among the ops it keeps, and again for the next", async () => {
    const t = await ready();
    t.store.restoreNote("op-1", marker, 1, { text: "first" }, { giveUpAt: t.from + TenMinutes });
    t.store.restoreNote("op-2", marker, 2, { text: "second" }, { giveUpAt: t.from + TenMinutes / 2 });
    await vi.advanceTimersByTimeAsync(TenMinutes / 2);
    expect(results(t.heard).map((event) => event.opId)).toEqual(["op-2"]);
    await vi.advanceTimersByTimeAsync(TenMinutes / 2);
    expect(results(t.heard).map((event) => event.opId)).toEqual(["op-2", "op-1"]);
  });

  it("keeps an op without a time, and says of one whose time has come already that it wasn't sent", async () => {
    const t = await ready();
    expect(t.store.restoreNote("op-1", marker, 1, { text: "kept" })).toBe(true);
    await vi.advanceTimersByTimeAsync(TenMinutes);
    expect([...t.store.notes.ops.keys()]).toEqual(["op-1"]);
    const sent = t.socket.sent.length;
    expect(t.store.restoreNote("op-2", marker, 2, { text: "late" }, { giveUpAt: Date.now() })).toBe(false);
    expect(t.socket.sent).toHaveLength(sent);
  });

  it("hands on an answer that comes after the time, on the connection the op went on", async () => {
    const t = await ready();
    t.store.restoreNote("op-1", marker, 1, { text: "words" }, { giveUpAt: t.from + TenMinutes });
    await vi.advanceTimersByTimeAsync(TenMinutes);
    t.socket.receive({ type: "note_result", opId: "op-1", outcome: "done", notes: [1] });
    expect(results(t.heard)).toEqual([
      { kind: "note_result", opId: "op-1", outcome: "unknown" },
      { kind: "note_result", opId: "op-1", outcome: "done", notes: [1] },
    ]);
  });
});

describe("the setting's marker", () => {
  it("names in a change the marker the caller drew the setting under, and shows the one your Sylo sent", async () => {
    const next = setup();
    next.store.start();
    await vi.waitFor(() => expect(next.latest()).toBeDefined());
    const live = next.latest();
    if (live === undefined) {
      throw new Error("no socket");
    }
    live.accept();
    live.receive(
      { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR },
      { type: "presence", state: "idle", since: AT },
      { type: "keeping", version: 2, remember: true, say: true, leaveOut: [], at: AT, store: "store-A" },
      { type: "pong" },
    );
    expect(next.store.keeping).toMatchObject({ state: "set", version: 2, store: "store-A" });
    const heard: KeepingEvent[] = [];
    next.store.onKeeping((event) => heard.push(event));
    const off = { remember: false, say: true, leaveOut: [] };
    expect(next.store.setKeeping("op-1", off, 2, "store-A")).toBe(true);
    expect(live.sent.at(-1)).toEqual({ type: "keeping_set", opId: "op-1", keeping: off, version: 2, store: "store-A" });
    // drawn under a marker the session no longer holds: sent nowhere, and told as stale
    const sent = live.sent.length;
    expect(next.store.setKeeping("op-2", off, 2, "store-B")).toBe(true);
    expect(live.sent).toHaveLength(sent);
    expect(heard.at(-1)).toEqual({ kind: "keeping_result", opId: "op-2", outcome: "refused", code: "stale" });
  });
});

describe("your Sylo's greeting", () => {
  async function connected(minor: number) {
    const t = setup();
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    const socket = t.latest();
    if (socket === undefined) {
      throw new Error("no socket");
    }
    socket.accept();
    socket.receive({ type: "welcome", minor, latestSeq: 0, serverMinor: minor }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
    const heard: GreetingEvent[] = [];
    const stop = t.store.onGreeting((event) => heard.push(event));
    return { ...t, socket, heard, stop };
  }

  it("asks a Sylo of minor 16 once, and hands the answer to whoever hears it without building a snapshot", async () => {
    const t = await connected(GREETING_MINOR);
    expect(t.store.takesGreeting).toBe(true);
    t.store.greet("greet-1");
    expect(t.socket.sent.at(-1)).toEqual({ type: "greet", opId: "greet-1" });
    const told = vi.fn();
    t.store.subscribe(told);
    t.socket.receive({ type: "greeting_result", opId: "greet-1", outcome: "refused", code: "greeted" });
    expect(t.heard).toEqual([{ kind: "greeting", opId: "greet-1", outcome: "refused", code: "greeted" }]);
    expect(told).not.toHaveBeenCalled();
    t.stop();
    t.store.greet("greet-2");
    t.socket.receive({ type: "greeting_result", opId: "greet-2", outcome: "started" });
    expect(t.heard).toHaveLength(1);
  });

  it("sends nothing to an older Sylo, and says so at once", async () => {
    const t = await connected(GREETING_MINOR - 1);
    expect(t.store.takesGreeting).toBe(false);
    const sent = t.socket.sent.length;
    t.store.greet("greet-1");
    expect(t.socket.sent).toHaveLength(sent);
    expect(t.heard).toEqual([{ kind: "greeting", opId: "greet-1", outcome: "unsupported" }]);
  });
});

describe("the autonomy level and the confirm card, carried for the screens (client protocol, rules 222 to 233)", () => {
  async function live() {
    const next = setup();
    next.store.start();
    await vi.waitFor(() => expect(next.latest()).toBeDefined());
    const socket = next.latest();
    if (socket === undefined) {
      throw new Error("no socket");
    }
    socket.accept();
    socket.receive(
      { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR },
      { type: "presence", state: "idle", since: AT },
      { type: "autonomy", version: 1, level: "transcendence", acts: "proactive", at: AT, store: "store-A" },
      { type: "pong" },
    );
    const heard: AutonomyEvent[] = [];
    next.store.onAutonomy((event) => heard.push(event));
    return { ...next, socket, heard };
  }

  it("shows the level and what your Sylo acts at, and sets it from the version and marker drawn", async () => {
    const t = await live();
    expect(t.store.takesAutonomy).toBe(true);
    expect(t.store.autonomy).toMatchObject({ state: "set", level: "transcendence", acts: "proactive", version: 1, store: "store-A" });
    expect(t.store.setAutonomy("op-1", "conservative", 1, "store-A")).toBe(true);
    expect(t.socket.sent.at(-1)).toEqual({ type: "autonomy_set", opId: "op-1", level: "conservative", version: 1, store: "store-A" });
    t.socket.receive({ type: "autonomy", version: 2, level: "conservative", acts: "conservative", at: AT, store: "store-A" });
    t.socket.receive({ type: "autonomy_result", opId: "op-1", outcome: "done" });
    expect(t.heard.map((event) => event.kind)).toEqual(["autonomy", "autonomy", "autonomy_result", "autonomy"]);
    expect(t.store.autonomy).toMatchObject({ level: "conservative", acts: "conservative", version: 2 });
  });

  it("holds an open confirm card for a screen, and answers it with a yes or no, asking no key", async () => {
    const t = await live();
    const card = {
      type: "confirm_card",
      cardId: "card-1",
      state: "open",
      what: "command",
      command: "note add",
      flags: { text: "Dentist on Friday" },
      expires: AT + 180_000,
    } as const;
    t.socket.receive(card);
    expect(t.heard).toEqual([{ kind: "confirm_card", card }]);
    expect(t.store.confirmCards.get("card-1")).toEqual(card);
    expect(t.store.confirm("card-1", true)).toBe(true);
    expect(t.socket.sent.at(-1)).toEqual({ type: "confirm_answer", cardId: "card-1", yes: true });
    expect(t.store.confirm("card-9", true)).toBe(false);
    t.socket.receive({ ...card, flags: { text: "Something else" } });
    expect(t.store.changedConfirmCards.has("card-1")).toBe(true);
    expect(t.store.confirm("card-1", true)).toBe(false);
  });
});

describe("the sticker book", () => {
  it("carries the device's zone from the first hello, reads its book, and sends what this device saw", async () => {
    const t = setup(undefined, { zone: () => "America/Toronto", locale: () => "en-CA" });
    t.store.start();
    const first = await accepted(t);
    // the first hello carries it too, so the first thing the person says is said in their zone
    expect(first.sent[0]).toEqual({
      type: "hello",
      minor: SESSION_MINOR,
      afterSeq: 0,
      client: `sylo-app/${app.expo.version}+literal+home-back+acts-first`,
      zone: "America/Toronto",
      locale: "en-CA",
      caps: ADVERTISED_CAPS.filter((name) => name !== "signin_answers"),
    });
    first.receive({ type: "welcome", minor: 19, latestSeq: 0, serverMinor: 19 }, { type: "presence", state: "idle", since: AT });
    expect(t.store.takesStickers).toBe(true);
    const heard: string[] = [];
    t.store.onStickers((event) => heard.push(event.kind));
    first.receive({ type: "stickers", earned: [{ id: "link-gmail", at: AT, seen: false, species: "fox" }], offered: ["link-gmail"], introduced: false });
    expect(heard).toEqual(["stickers"]);
    expect(t.store.stickers?.earned.map((each) => each.id)).toEqual(["link-gmail"]);
    expect(t.store.markStickersSeen("op-1", ["link-gmail"], true)).toBe(true);
    expect(t.store.claimSticker("op-2", "hello-kept-words")).toBe(true);
    expect(first.sent.filter((frame) => frame.type === "stickers_seen" || frame.type === "sticker_claim")).toEqual([
      { type: "stickers_seen", opId: "op-1", ids: ["link-gmail"], introduced: true },
      { type: "sticker_claim", opId: "op-2", id: "hello-kept-words" },
    ]);
    first.receive({ type: "sticker_result", opId: "op-1", outcome: "done" });
    expect(heard).toEqual(["stickers", "sticker_result"]);
    first.drop(1006);
    // the claim had no answer: the caller hears offline, and the book held is let go
    expect(heard).toEqual(["stickers", "sticker_result", "sticker_result", "stickers"]);
    expect(t.store.stickers).toBeUndefined();
    await vi.advanceTimersByTimeAsync(500);
    const second = await accepted(t);
    expect(second.sent[0]).toMatchObject({ type: "hello", zone: "America/Toronto" });
  });

  it("carries the device's language and region from the first hello, and not again to a Sylo that said it speaks less than minor 143", async () => {
    const t = setup(undefined, { locale: () => "en-US" });
    t.store.start();
    const first = await accepted(t);
    expect(first.sent[0]).toMatchObject({ type: "hello", locale: "en-US" });
    first.receive({ type: "welcome", minor: 19, latestSeq: 0, serverMinor: 19 }, { type: "presence", state: "idle", since: AT });
    first.drop(1006);
    await vi.advanceTimersByTimeAsync(500);
    const second = await accepted(t);
    expect(second.sent[0]).toMatchObject({ type: "hello" });
    expect(second.sent[0]).not.toHaveProperty("locale");
  });
});

describe("the documents your Sylo writes", () => {
  const Id = "report".padEnd(22, "-");
  const ref = (over: Record<string, unknown> = {}) => ({
    id: Id,
    kind: "document" as const,
    format: "md" as const,
    title: "Report",
    version: 1,
    state: "ready" as const,
    excerpt: "# Report",
    bytes: 8,
    at: "2026-10-16T09:00:00.000Z",
    changedAt: "2026-10-16T09:04:12.000Z",
    kept: false,
    ...over,
  });

  it("says hello at the minor that has them, takes them once the Sylo does, and shows them on the message and in the snapshot", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    expect(socket.sent[0]).toMatchObject({ type: "hello", minor: SESSION_MINOR });
    expect(t.store.takesDocuments).toBe(false);
    socket.receive({ type: "welcome", minor: 33, latestSeq: 0, serverMinor: 33 }, { type: "presence", state: "idle", since: AT });
    expect(t.store.takesDocuments).toBe(true);
    socket.receive({ type: "message", seq: 1, at: AT, from: "sylo", messageId: "m-1", text: "Here it is.", artifacts: [ref()] });
    const [item] = t.store.getSnapshot().items;
    expect(item).toMatchObject({ kind: "sylo", artifacts: [{ id: Id, version: 1 }] });
    expect(t.store.getSnapshot().documents.map((d) => d.id)).toEqual([Id]);
    // a later version changes the card where it hangs; one gone is marked on it and leaves the snapshot's list
    socket.receive({ type: "artifact", artifact: ref({ version: 2, kept: true }) });
    expect(t.store.getSnapshot().items[0]).toMatchObject({ artifacts: [{ version: 2, kept: true }] });
    socket.receive({ type: "artifact_gone", id: Id });
    expect(t.store.getSnapshot().items[0]).toMatchObject({ goneArtifacts: [Id] });
    expect(t.store.getSnapshot().documents).toEqual([]);
  });

  it("tells the documents listener of a document written and one gone, for every connection, as it tells it of the answers to its own asks (the Library, which stays mounted, takes them)", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receive({ type: "welcome", minor: 33, latestSeq: 0, serverMinor: 33 }, { type: "presence", state: "idle", since: AT });
    const heard: string[] = [];
    t.store.onDocuments((event) => heard.push(event.kind));
    socket.receive({ type: "artifact", artifact: ref({ version: 1, kept: true }) });
    expect(t.store.getSnapshot().documents.map((d) => d.id)).toEqual([Id]);
    expect(heard).toEqual(["artifact"]);
    socket.receive({ type: "artifact_gone", id: Id });
    expect(heard).toEqual(["artifact", "artifact_gone"]);
  });

  it("shows an old title that was cut on a code point at its last word, once, for every consumer: the message's card, the snapshot's list and a library page", async () => {
    const Old = "A hedgehog sitting in a patch of autumn leaves, warm late-afternoon light, soft watercolour illustration, cozy and frien";
    const Clean = "A hedgehog sitting in a patch of autumn leaves, warm late-afternoon light, soft watercolour illustration, cozy and\u2026";
    const picture = { kind: "picture" as const, format: "webp" as const, excerpt: "512x384", title: Old };
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receive({ type: "welcome", minor: 33, latestSeq: 0, serverMinor: 33 }, { type: "presence", state: "idle", since: AT });
    socket.receive({ type: "message", seq: 1, at: AT, from: "sylo", messageId: "m-1", text: "Here it is.", artifacts: [ref(picture)] });
    expect(t.store.getSnapshot().items[0]).toMatchObject({ artifacts: [{ title: Clean }] });
    expect(t.store.getSnapshot().documents).toMatchObject([{ title: Clean }]);
    // the library's pages and a later version of the card carry it cut the same way
    const heard: string[] = [];
    t.store.onDocuments((event) => {
      if (event.kind === "artifacts_page" && event.outcome === "answered") {
        heard.push(...event.artifacts.map((a) => a.title));
      }
    });
    t.store.listDocuments("list-1");
    socket.receive({ type: "artifacts_page", requestId: "list-1", artifacts: [ref(picture)] });
    expect(heard).toEqual([Clean]);
    socket.receive({ type: "artifact", artifact: ref({ ...picture, version: 2 }) });
    expect(t.store.getSnapshot().items[0]).toMatchObject({ artifacts: [{ version: 2, title: Clean }] });
  });

  it("sends the four asks, and tells those who ask each answer, without building a snapshot for a body", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receive({ type: "welcome", minor: 33, latestSeq: 0, serverMinor: 33 }, { type: "presence", state: "idle", since: AT });
    const heard: string[] = [];
    t.store.onDocuments((event) => {
      // the answers to this device's own asks, named by their ask; a document written or gone (for every connection) is not one
      if (event.kind !== "artifact" && event.kind !== "artifact_gone") {
        heard.push(`${event.kind}:${"requestId" in event ? event.requestId : event.opId}`);
      }
    });
    t.store.listDocuments("list-1");
    t.store.readDocument("get-1", Id, 2);
    t.store.keepDocument("op-1", Id, true);
    t.store.deleteDocument("op-2", Id);
    expect(socket.sent.filter((frame) => frame.type.startsWith("artifact"))).toEqual([
      { type: "artifacts_list", requestId: "list-1" },
      { type: "artifact_get", requestId: "get-1", id: Id, have: 2 },
      { type: "artifact_keep", opId: "op-1", id: Id, kept: true },
      { type: "artifact_delete", opId: "op-2", id: Id },
    ]);
    let builds = 0;
    t.store.subscribe(() => {
      builds += 1;
    });
    socket.receive({ type: "artifact_body", requestId: "get-1", id: Id, version: 2, unchanged: true });
    socket.receive({ type: "artifact_result", opId: "op-1", outcome: "done", artifact: ref({ kept: true }) });
    expect(heard).toEqual(["artifact_body:get-1", "artifact_result:op-1"]);
    expect(builds).toBe(0);
    socket.receive({ type: "artifacts_page", requestId: "list-1", artifacts: [ref()] });
    expect(heard).toContain("artifacts_page:list-1");
    expect(t.store.getSnapshot().documents.map((d) => d.id)).toEqual([Id]);
  });
});

describe("the journal", () => {
  it("reads its pages, hears each entry and summary, builds no snapshot for them, and answers a read with no connection as offline", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receive({ type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR }, { type: "presence", state: "idle", since: AT });
    expect(t.store.takesJournal).toBe(true);
    const heard: string[] = [];
    t.store.onJournal((event) => heard.push(event.kind === "journal_result" ? `${event.kind}:${event.outcome}:${event.code ?? ""}` : event.kind));
    const snapshots = vi.fn();
    t.store.subscribe(snapshots);
    snapshots.mockClear();

    socket.receive({ type: "journal", today: "2026-10-06", count: 2, notable: 1, newestAt: AT });
    expect(t.store.journal).toMatchObject({ today: "2026-10-06", count: 2 });
    expect(t.store.listJournal("list-1")).toBe(true);
    expect(t.store.readJournalDay("day-1", "2026-10-05", 12)).toBe(true);
    expect(t.store.readRunDetail("run-1", "r1")).toBe(true);
    expect(socket.sent.filter((frame) => frame.type === "journal_list" || frame.type === "journal_day" || frame.type === "run_detail_get")).toEqual([
      { type: "journal_list", opId: "list-1" },
      { type: "journal_day", opId: "day-1", day: "2026-10-05", before: 12 },
      { type: "run_detail_get", opId: "run-1", runId: "r1" },
    ]);

    snapshots.mockClear();
    const entry = { id: "j3", at: AT, day: "2026-10-06", kind: "task.started", p: { title: "Finding flights" }, ref: { run: "r1" } } as const;
    socket.receive(
      { type: "journal_entry", entry },
      { type: "journal_summary", day: "2026-10-06", summary: "Today I started on flights.", at: AT },
      { type: "journal_page", opId: "list-1", days: [{ day: "2026-10-06", count: 1, notable: 1, entries: [entry] }], more: false },
      { type: "journal_result", opId: "day-1", code: "busy" },
    );
    expect(heard).toEqual(["journal", "journal_entry", "journal_summary", "journal_page", "journal_result:refused:busy"]);
    // nothing of it is the thread's: no snapshot was built
    expect(snapshots).not.toHaveBeenCalled();

    // a read of a connection that closed is answered offline, once, and the counts held are let go
    socket.drop(1006);
    expect(heard.slice(5)).toEqual(["journal_result:offline:", "journal"]);
    expect(t.store.journal).toBeUndefined();
    expect(t.store.listJournal("list-2")).toBe(true);
    expect(heard.at(-1)).toBe("journal_result:offline:");
  });
});

describe("the reminders", () => {
  it("reads the list, hears each change without building a snapshot, sends a cancel once, and lets go of the list when the connection closes", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receive({ type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR }, { type: "presence", state: "idle", since: AT });
    expect(t.store.takesReminders).toBe(true);
    const heard: string[] = [];
    t.store.onReminders((event) => heard.push(event.kind));
    const snapshots = vi.fn();
    t.store.subscribe(snapshots);
    snapshots.mockClear();

    const id = "m-abcdefghij";
    socket.receive({ type: "reminders", reminders: [{ id, at: AT + 3_600_000, zone: "UTC", repeat: "daily", text: "Call mom" }] });
    expect(heard).toEqual(["reminders"]);
    expect(t.store.reminders?.reminders).toEqual([{ id, at: AT + 3_600_000, zone: "UTC", repeat: "daily", text: "Call mom" }]);
    expect(snapshots).not.toHaveBeenCalled();

    expect(t.store.cancelReminder(id)).toBe(true);
    expect(socket.sent.filter((frame) => frame.type === "reminder_cancel")).toEqual([{ type: "reminder_cancel", id }]);
    socket.receive({ type: "reminders", reminders: [] });
    expect(t.store.reminders?.reminders).toEqual([]);

    socket.drop(1006);
    expect(heard.at(-1)).toBe("reminders");
    expect(t.store.reminders).toBeUndefined();
    expect(t.store.takesReminders).toBe(false);
    expect(t.store.cancelReminder(id)).toBe(false);
  });
});

describe("the activity log", () => {
  it("reads a page below the oldest held, hears the answer on the journal's listeners, builds no snapshot, and answers an older Sylo as unsupported", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receive(
      { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR },
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    );
    expect(t.store.takesActivity).toBe(true);
    const heard: string[] = [];
    t.store.onJournal((event) => {
      if (event.kind === "activity_page") {
        heard.push(`${event.kind}:${event.events.map((e) => e.seq).join(",")}:${event.more}`);
      } else if (event.kind === "journal_result") {
        heard.push(`${event.kind}:${event.outcome}:${event.code ?? ""}`);
      }
    });
    const snapshots = vi.fn();
    t.store.subscribe(snapshots);
    snapshots.mockClear();
    expect(t.store.readActivity("act-1", undefined, 30)).toBe(true);
    expect(t.store.readActivity("act-2", 7, 30)).toBe(true);
    expect(socket.sent.filter((frame) => frame.type === "activity_list")).toEqual([
      { type: "activity_list", opId: "act-1", limit: 30 },
      { type: "activity_list", opId: "act-2", before: 7, limit: 30 },
    ]);
    const events = [{ seq: 6, event: { at: AT, actor: "person", action: "autonomy.set", level: "proactive" } }] as const;
    socket.receive({ type: "activity_page", opId: "act-2", events: [...events], more: true }, { type: "journal_result", opId: "act-1", code: "no_keys" });
    expect(heard).toEqual(["activity_page:6:true", "journal_result:refused:no_keys"]);
    expect(snapshots).not.toHaveBeenCalled();
    socket.drop(1006);
    expect(t.store.readActivity("act-3")).toBe(true);
    expect(heard.at(-1)).toBe("journal_result:offline:");
  });

  it("reads and forgets what your Sylo learned, hears the answer on the journal's listeners, builds no snapshot, and answers an older Sylo as unsupported", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receive(
      { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR },
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    );
    expect(t.store.takesKnowHow).toBe(true);
    const heard: string[] = [];
    t.store.onJournal((event) => {
      if (event.kind === "know_how") {
        heard.push(`${event.kind}:${event.opId}:${event.lines.map((l) => l.id).join(",")}:${event.reflected ?? ""}:${event.code ?? ""}`);
      } else if (event.kind === "journal_result") {
        heard.push(`${event.kind}:${event.opId}:${event.outcome}:${event.code ?? ""}`);
      }
    });
    const snapshots = vi.fn();
    t.store.subscribe(snapshots);
    snapshots.mockClear();
    expect(t.store.readKnowHow("kh-1")).toBe(true);
    expect(t.store.forgetKnowHow("kh-2", 4)).toBe(true);
    expect(t.store.forgetKnowHow("kh-3", "all")).toBe(true);
    expect(socket.sent.filter((frame) => frame.type === "know_how_get" || frame.type === "know_how_forget")).toEqual([
      { type: "know_how_get", opId: "kh-1" },
      { type: "know_how_forget", opId: "kh-2", id: 4 },
      { type: "know_how_forget", opId: "kh-3", all: true },
    ]);
    const lines = [{ id: 4, kind: "way", text: "Keeps messages short.", at: AT_ISO }] as const;
    socket.receive(
      { type: "know_how", opId: "kh-1", lines: [...lines], reflected: AT_ISO },
      { type: "know_how", opId: "kh-2", lines: [] },
      { type: "know_how", opId: "kh-3", lines: [], code: "busy" },
    );
    expect(heard).toEqual([`know_how:kh-1:4:${AT_ISO}:`, "know_how:kh-2:::", "know_how:kh-3:::busy"]);
    expect(snapshots).not.toHaveBeenCalled();
    socket.drop(1006);
    expect(t.store.readKnowHow("kh-4")).toBe(true);
    expect(heard.at(-1)).toBe("journal_result:kh-4:offline:");
  });

  it("reads and changes the person's details, hears the answer and the pushed list on the journal's listeners, and answers an older Sylo as unsupported", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receive(
      { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR },
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    );
    expect(t.store.takesDetails).toBe(true);
    const heard: string[] = [];
    t.store.onJournal((event) => {
      if (event.kind === "details") {
        heard.push(`${event.kind}:${event.opId ?? "push"}:${event.id ?? ""}:${event.details.map((d) => d.value).join(",")}:${event.code ?? ""}`);
      } else if (event.kind === "journal_result") {
        heard.push(`${event.kind}:${event.opId}:${event.outcome}`);
      }
    });
    const snapshots = vi.fn();
    t.store.subscribe(snapshots);
    snapshots.mockClear();
    expect(t.store.readDetails("dt-1")).toBe(true);
    expect(t.store.changeDetail("dt-2", { op: "put", detail: { type: "email", value: "ana@example.com", label: "Work" }, primary: true })).toBe(true);
    expect(t.store.changeDetail("dt-3", { op: "put", id: "d-abcdefghij", detail: { type: "phone", value: "+44 7700 900123" } })).toBe(true);
    expect(t.store.changeDetail("dt-4", { op: "remove", id: "d-abcdefghij" })).toBe(true);
    expect(t.store.changeDetail("dt-5", { op: "primary", id: "d-abcdefghij" })).toBe(true);
    expect(socket.sent.filter((frame) => frame.type === "details_get" || frame.type === "detail_op")).toEqual([
      { type: "details_get", opId: "dt-1" },
      { type: "detail_op", opId: "dt-2", op: "put", detail: { type: "email", value: "ana@example.com", label: "Work" }, primary: true },
      { type: "detail_op", opId: "dt-3", op: "put", id: "d-abcdefghij", detail: { type: "phone", value: "+44 7700 900123" } },
      { type: "detail_op", opId: "dt-4", op: "remove", id: "d-abcdefghij" },
      { type: "detail_op", opId: "dt-5", op: "primary", id: "d-abcdefghij" },
    ]);
    const email = { id: "d-abcdefghij", type: "email", value: "ana@example.com", label: "Work", primary: true, at: AT } as const;
    socket.receive(
      { type: "details", opId: "dt-1", details: [email] },
      { type: "details", opId: "dt-2", id: email.id, details: [email] },
      { type: "details", opId: "dt-3", details: [], code: "card" },
      // an answer to an op this connection did not send is dropped, and a list with no opId is the push every connection hears
      { type: "details", opId: "elsewhere", details: [] },
      { type: "details", details: [] },
      { type: "details", details: [email] },
    );
    expect(heard).toEqual([
      "details:dt-1::ana@example.com:",
      "details:dt-2:d-abcdefghij:ana@example.com:",
      "details:dt-3:::card",
      "details:push:::",
      "details:push::ana@example.com:",
    ]);
    expect(snapshots).not.toHaveBeenCalled();
    socket.drop(1006);
    expect(heard.slice(-2)).toEqual(["journal_result:dt-4:offline", "journal_result:dt-5:offline"]);
    expect(t.store.readDetails("dt-6")).toBe(true);
    expect(heard.at(-1)).toBe("journal_result:dt-6:offline");
  });

  it("sends the vault's events to your Sylo as audit events", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receive({ type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR }, { type: "presence", state: "idle", since: AT });
    const event = { at: AT, actor: "person", action: "vault.add", kind: "card", item: "cd_1", outcome: "done" } as const;
    t.store.sendAudit(event);
    expect(socket.sent.filter((frame) => frame.type === "audit_event")).toEqual([{ type: "audit_event", event }]);
  });
});

describe("the device's own diagnostic log", () => {
  const facts = { platform: "android", version: "1.4.0" } as const;
  const lines = [{ at: AT, level: "info", event: "nav", fields: { route: "chat" } }] as const;

  it("sends its entries to your Sylo as a client_log frame on a connection that takes it", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receive({ type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR }, { type: "presence", state: "idle", since: AT });
    expect(t.store.takesClientLog).toBe(true);
    expect(t.store.sendClientLog(facts, lines)).toBe(true);
    expect(socket.sent.filter((frame) => frame.type === "client_log")).toEqual([{ type: "client_log", app: facts, entries: [...lines] }]);
  });

  it("sends nothing and says so on a connection of minor 80 or less, and before there is one", async () => {
    const t = setup();
    expect(t.store.sendClientLog(facts, lines)).toBe(false);
    t.store.start();
    const socket = await accepted(t);
    socket.receive({ type: "welcome", minor: 80, latestSeq: 0, serverMinor: 80 }, { type: "presence", state: "idle", since: AT });
    expect(t.store.takesClientLog).toBe(false);
    expect(t.store.sendClientLog(facts, lines)).toBe(false);
    expect(socket.sent.filter((frame) => frame.type === "client_log")).toEqual([]);
  });
});

describe("an action held under a pre-approval (rule 806)", () => {
  const held = (heldId: string, state: "holding" | "sent" | "cancelled", until = AT + 20_000) =>
    ({ type: "held", heldId, action: "qmF2AQ", until, state }) as const;

  // Breaks if `onHeld` tells only what comes after it is called: a hold that started, or ended, before Chat first drew is never shown and its
  // ending never kept in the conversation.
  it("tells a listener that comes late the latest of each hold heard before it, then each change after", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receive({ type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR }, { type: "presence", state: "idle", since: AT });
    socket.receive(held("h1", "holding"), held("h1", "sent"), held("h2", "holding"));
    const heard: string[] = [];
    t.store.onHeld((view) => heard.push(`${view.heldId} ${view.state}`));
    expect(heard).toEqual(["h1 sent", "h2 holding"]);
    socket.receive(held("h2", "cancelled"));
    expect(heard).toEqual(["h1 sent", "h2 holding", "h2 cancelled"]);
  });

  it("keeps the newest holds only", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receive({ type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR }, { type: "presence", state: "idle", since: AT });
    for (let i = 0; i < HELD_KEPT + 5; i++) {
      socket.receive(held(`h${i}`, "sent"));
    }
    const heard: string[] = [];
    t.store.onHeld((view) => heard.push(view.heldId));
    expect(heard).toHaveLength(HELD_KEPT);
    expect(heard.at(-1)).toBe(`h${HELD_KEPT + 4}`);
  });
});

describe("the guided start", () => {
  it("reads the marker, sends a skip once, hears its result, builds no snapshot for them, and lets the marker go with the connection", async () => {
    const t = setup();
    t.store.start();
    const first = await accepted(t);
    first.receive({ type: "welcome", minor: 24, latestSeq: 0, serverMinor: 24 }, { type: "presence", state: "idle", since: AT });
    expect(t.store.takesOnboarding).toBe(true);
    expect(t.store.onboarding).toBeUndefined();
    const heard: string[] = [];
    t.store.onOnboarding((event) => heard.push(event.kind));
    let snapshots = 0;
    t.store.subscribe(() => {
      snapshots += 1;
    });
    first.receive({ type: "onboarding", email: "asked", import: "open" });
    expect(heard).toEqual(["onboarding"]);
    expect(t.store.onboarding).toEqual({ type: "onboarding", email: "asked", import: "open" });
    expect(snapshots).toBe(0);
    expect(t.store.skipOnboarding("op-1", "email")).toBe(true);
    expect(first.sent.filter((frame) => frame.type === "onboarding_answer")).toEqual([
      { type: "onboarding_answer", opId: "op-1", step: "email", answer: "skip" },
    ]);
    snapshots = 0;
    first.receive({ type: "onboarding_result", opId: "op-1", outcome: "done" });
    expect(heard).toEqual(["onboarding", "onboarding_answer"]);
    expect(snapshots).toBe(0);
    expect(t.store.skipOnboarding("op 1", "email")).toBe(false);
    first.drop(1006);
    expect(heard).toEqual(["onboarding", "onboarding_answer"].concat("onboarding"));
    expect(t.store.onboarding).toBeUndefined();
  });

  it("says unsupported at once on a connection of minor 23", async () => {
    const t = setup();
    t.store.start();
    const first = await accepted(t);
    first.receive({ type: "welcome", minor: 23, latestSeq: 0, serverMinor: 23 }, { type: "presence", state: "idle", since: AT });
    expect(t.store.takesOnboarding).toBe(false);
    const heard: string[] = [];
    t.store.onOnboarding((event) => heard.push(event.kind === "onboarding_answer" ? event.outcome : event.kind));
    expect(t.store.skipOnboarding("op-1", "import")).toBe(true);
    expect(heard).toEqual(["unsupported"]);
    expect(first.sent.some((frame) => frame.type === "onboarding_answer")).toBe(false);
  });
});

describe("an account the backend no longer holds", () => {
  it("tells whoever listens when your Sylo says so, of a session or a message, and of no other refusal (client protocol, rule 262)", async () => {
    const t = setup();
    const socket = await opened(t);
    let heard = 0;
    const stop = t.store.onAccountGone(() => {
      heard += 1;
    });
    socket.receive({ type: "error", code: "invalid_frame", version: "1.21" });
    expect(heard).toBe(0);
    t.store.send("Anyone there?");
    socket.receive(
      { type: "error", code: "unknown_account", version: "1.21" },
      { type: "error", code: "unknown_account", version: "1.21", clientMessageId: "msg-1" },
    );
    expect(heard).toBe(2);
    stop();
    socket.receive({ type: "error", code: "unknown_account", version: "1.21" });
    expect(heard).toBe(2);
  });
});

describe("the feed's order and pictures", () => {
  const Picture = "01HZZZZZZZZZZZZZZZZZZZZZ01";
  const Post = "01HZZZZZZZZZZZZZZZZZZZZZ02";

  async function open(minor: number) {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receive({ type: "welcome", minor, latestSeq: 0, serverMinor: minor }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
    const heard: FeedEvent[] = [];
    t.store.onFeed((event) => heard.push(event));
    return { ...t, socket, heard };
  }

  it("takes a move and a picture's bytes at the minor that has them, sends each, and tells the answers to the feed's listeners", async () => {
    const t = await open(SESSION_MINOR);
    expect(t.store.takesFeedVisuals).toBe(true);
    t.store.moveFeedPost("op-1", Post, "top");
    expect(t.socket.sent.at(-1)).toEqual({ type: "feed_move", opId: "op-1", post: Post, how: "top" });
    t.socket.receive({ type: "feed_result", opId: "op-1", outcome: "done" });
    expect(t.heard).toContainEqual({ kind: "feed_result", opId: "op-1", outcome: "done" });
    t.store.requestFeedMedia([Picture]);
    expect(t.socket.sent.at(-1)).toEqual({ type: "feed_media_get", ids: [Picture] });
    t.socket.receive({ type: "feed_media", id: Picture, mime: "image/webp", data: "UklGRg" });
    expect(t.heard).toContainEqual({ kind: "feed_media", id: Picture, mime: "image/webp", data: "UklGRg" });
  });

  it("builds no snapshot for a picture, as the thread shows nothing of it", async () => {
    const t = await open(SESSION_MINOR);
    const before = t.store.getSnapshot();
    t.socket.receive({ type: "feed_media", id: Picture, gone: true });
    expect(t.store.getSnapshot()).toBe(before);
    expect(t.heard).toContainEqual({ kind: "feed_media", id: Picture, gone: true });
  });

  it("sends neither to a Sylo of the minor before, and says so at once", async () => {
    const t = await open(FEED_VISUALS_MINOR - 1);
    expect(t.store.takesFeedVisuals).toBe(false);
    const sent = t.socket.sent.length;
    t.store.moveFeedPost("op-2", Post, "up");
    t.store.requestFeedMedia([Picture]);
    expect(t.socket.sent).toHaveLength(sent);
    expect(t.heard).toContainEqual({ kind: "feed_result", opId: "op-2", outcome: "unsupported" });
    expect(t.heard).toContainEqual({ kind: "feed_media", id: Picture, unavailable: true });
  });
});

describe("the person's ideas", () => {
  const Idea = "01HZZZZZZZZZZZZZZZZZZZZZ03";

  async function open(minor: number) {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receive({ type: "welcome", minor, latestSeq: 0, serverMinor: minor }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
    const heard: IdeasEvent[] = [];
    t.store.onIdeas((event) => heard.push(event));
    return { ...t, socket, heard };
  }

  it("asks for the list when a screen shows it, tells the listeners of what comes, and builds no snapshot for it", async () => {
    const t = await open(SESSION_MINOR);
    expect(t.store.takesIdeas).toBe(true);
    t.store.listIdeas();
    const asked = t.socket.sent.at(-1);
    expect(asked).toMatchObject({ type: "ideas_list" });
    const before = t.store.getSnapshot();
    t.socket.receive({ type: "ideas", requestId: (asked as { requestId: string }).requestId, store: "store-a", generating: true, ideas: [] });
    expect(t.heard).toContainEqual({ kind: "ideas" });
    expect(t.store.ideas).toMatchObject({ status: "ready", generating: true, ideas: [] });
    expect(t.store.getSnapshot()).toBe(before);
    t.store.forgetIdeas();
    expect(t.store.ideas.status).toBe("idle");
  });

  it("sends a state change and a thumb, and tells the listeners what became of each", async () => {
    const t = await open(SESSION_MINOR);
    t.store.setIdeaState("op-1", Idea, "dismissed");
    expect(t.socket.sent.at(-1)).toEqual({ type: "idea_state", opId: "op-1", idea: Idea, state: "dismissed" });
    t.store.rateIdea("op-2", Idea, "up");
    expect(t.socket.sent.at(-1)).toEqual({ type: "idea_rate", opId: "op-2", idea: Idea, rating: "up" });
    t.socket.receive({ type: "idea_result", opId: "op-1", outcome: "done" }, { type: "idea_result", opId: "op-2", outcome: "refused", code: "not_found" });
    expect(t.heard).toContainEqual({ kind: "idea_result", opId: "op-1", outcome: "done" });
    expect(t.heard).toContainEqual({ kind: "idea_result", opId: "op-2", outcome: "refused", code: "not_found" });
  });

  it("sends nothing to a Sylo of the minor before, and says so at once", async () => {
    const t = await open(IDEAS_MINOR - 1);
    expect(t.store.takesIdeas).toBe(false);
    const sent = t.socket.sent.length;
    t.store.listIdeas();
    t.store.setIdeaState("op-3", Idea, "open");
    expect(t.socket.sent).toHaveLength(sent);
    expect(t.heard).toContainEqual({ kind: "idea_result", opId: "op-3", outcome: "unsupported" });
    expect(t.store.ideas.status).toBe("unavailable");
  });
});

describe("the stills of browser tasks", () => {
  async function open(minor: number) {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receive({ type: "welcome", minor, latestSeq: 0, serverMinor: minor }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
    return { ...t, socket };
  }

  it("says when a screen shows them, tells each still to its listeners alone, and sends nothing to a Sylo of the minor before", async () => {
    const t = await open(SESSION_MINOR);
    expect(t.store.takesThumbs).toBe(true);
    const heard: number[] = [];
    const stop = t.store.onThumb((event) => heard.push(event.at));
    t.store.watchThumbs(true);
    expect(t.socket.sent.at(-1)).toEqual({ type: "thumbs", on: true });
    t.store.watchThumbs(true);
    expect(t.socket.sent.filter((frame) => frame.type === "thumbs")).toHaveLength(1);
    const before = t.store.getSnapshot();
    t.socket.receive({ type: "thumb", runId: "run-1", at: AT, w: 90, h: 180, sealed: "AAEC" });
    expect(heard).toEqual([AT]);
    expect(t.store.getSnapshot()).toBe(before);
    stop();
    t.socket.receive({ type: "thumb", runId: "run-1", at: AT + 1, w: 90, h: 180, sealed: "AAEC" });
    expect(heard).toEqual([AT]);
  });

  it("sends nothing to a Sylo that doesn't send them", async () => {
    const t = await open(88);
    expect(t.store.takesThumbs).toBe(false);
    const sent = t.socket.sent.length;
    t.store.watchThumbs(true);
    expect(t.socket.sent).toHaveLength(sent);
  });

  it("asks for a page still, tells the answer to its listeners alone, and sends nothing below minor 95", async () => {
    const t = await open(SESSION_MINOR);
    expect(t.store.takesStills).toBe(true);
    const heard: string[] = [];
    const stop = t.store.onStill((event) => heard.push(event.kind));
    t.store.getStill("run-1");
    expect(t.socket.sent.at(-1)).toEqual({ type: "still_get", runId: "run-1" });
    const before = t.store.getSnapshot();
    t.socket.receive({ type: "still", runId: "run-1", at: AT, w: 90, h: 180, sealed: "AAEC" });
    t.socket.receive({ type: "still_none", runId: "run-2" });
    expect(heard).toEqual(["still", "still_none"]);
    expect(t.store.getSnapshot()).toBe(before);
    stop();
    t.socket.receive({ type: "still_none", runId: "run-3" });
    expect(heard).toHaveLength(2);

    const old = await open(94);
    expect(old.store.takesStills).toBe(false);
    const sent = old.socket.sent.length;
    old.store.getStill("run-1");
    expect(old.socket.sent).toHaveLength(sent);
  });
});

describe("watching a browser task", () => {
  async function open(minor: number) {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receive({ type: "welcome", minor, latestSeq: 0, serverMinor: minor }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
    const heard: ViewEvent[] = [];
    t.store.onViews((event) => heard.push(event));
    return { ...t, socket, heard };
  }

  it("asks for a view, tells its offer and its end to the views' listeners alone, and controls and closes it", async () => {
    const t = await open(SESSION_MINOR);
    expect(t.store.takesViews).toBe(true);
    t.store.openView("req-1", "run-1");
    expect(t.socket.sent.at(-1)).toEqual({ type: "view_open", requestId: "req-1", runId: "run-1" });
    const before = t.store.getSnapshot();
    const offer = {
      type: "view_offer" as const,
      requestId: "req-1",
      runId: "run-1",
      view: "view-1",
      session: "s".repeat(43),
      expires: AT + 60_000,
      ice: [{ urls: ["turns:relay.example.com:443"], username: "viewer", credential: "secret" }],
      iceExpires: AT + 7_200_000,
    };
    t.socket.receive(offer);
    expect(t.heard).toEqual([
      { kind: "view", requestId: "req-1", outcome: "offered", offer: expect.objectContaining({ view: "view-1", session: "s".repeat(43) }) },
    ]);
    expect(t.store.getSnapshot()).toBe(before);
    t.store.controlView("view-1", true);
    expect(t.socket.sent.at(-1)).toEqual({ type: "view_control", view: "view-1", take: true });
    t.store.closeView("view-1");
    expect(t.socket.sent.at(-1)).toEqual({ type: "view_close", view: "view-1" });
    t.socket.receive({ type: "view_end", view: "view-1", reason: "closed" });
    expect(t.heard.at(-1)).toEqual({ kind: "view_end", view: "view-1", reason: "closed" });
  });

  it("says a Sylo of the minor before takes no view, and sends nothing", async () => {
    const t = await open(BROWSER_VIEW_MINOR - 1);
    expect(t.store.takesViews).toBe(false);
    const sent = t.socket.sent.length;
    t.store.openView("req-1", "run-1");
    expect(t.socket.sent).toHaveLength(sent);
    expect(t.heard).toEqual([{ kind: "view", requestId: "req-1", outcome: "unsupported" }]);
  });

  it("remembers that the last welcome said view_late_session across a dropped connection, follows the next welcome, and gives the endpoint only with a token in hand", async () => {
    const Held = "h".repeat(40);
    let token: string | undefined = Held;
    const t = setup(undefined, { heldToken: () => token });
    expect(t.store.lateViewsSaid).toBe(false);
    t.store.start();
    const socket = await accepted(t);
    socket.receive(
      { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR, caps: ["view_late_session"] },
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    );
    expect(t.store.lateViewsSaid).toBe(true);
    expect(t.store.heldViewEndpoint()).toEqual({ url: expect.stringContaining("/view"), token: Held });
    // the connection drops: what the last welcome said stays
    socket.drop(1006);
    expect(t.store.lateViewsSaid).toBe(true);
    token = undefined;
    expect(t.store.heldViewEndpoint()).toBeUndefined();
    // the next welcome says it anew
    await vi.advanceTimersByTimeAsync(60_000);
    const next = t.latest();
    expect(next).not.toBe(socket);
    next?.accept();
    next?.receive(
      { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR, caps: [] },
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    );
    expect(t.store.lateViewsSaid).toBe(false);
  });

  it("names the edge's /view on the connection's host, with a session token, for a view's own connection", async () => {
    const t = setup();
    expect(await t.store.viewEndpoint()).toEqual({ url: "wss://edge.example.com/view", token: TOKEN });
    expect(viewUrlOf("ws://127.0.0.1:8787/connect")).toBe("ws://127.0.0.1:8787/view");
    expect(viewUrlOf("wss://edge.example.com/connect?x=1")).toBe("wss://edge.example.com/view");
  });
});

describe("sign-in requests", () => {
  const request = {
    type: "signin" as const,
    requestId: "req-1",
    state: "open" as const,
    runId: "run-7",
    fill: "AAECAwQFBgcICQoLDA0ODw",
    key: "A".repeat(136),
    origin: "https://login.example.com",
    top: "https://www.example.com",
    field: "password" as const,
    username: true,
    expires: AT + 540_000,
  };

  it("tells them to the sign-in listeners alone, and sends this device's answer or decline", async () => {
    const t = setup();
    t.store.start();
    const socket = await accepted(t);
    socket.receive(
      { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR },
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    );
    const heard: SigninEvent[] = [];
    t.store.onSignins((event) => heard.push(event));
    expect(t.store.takesSignins).toBe(true);
    const before = t.store.getSnapshot();
    socket.receive(request, { ...request, requestId: "req-2" });
    expect(heard).toEqual([
      { kind: "signin", request },
      { kind: "signin", request: { ...request, requestId: "req-2" } },
    ]);
    // an open request is something that waits on the person where (./asks-by-chat.ts): one for the task, the newest
    expect(before.signinAsks).toEqual([]);
    expect(t.store.getSnapshot().signinAsks).toEqual([{ runId: request.runId, requestId: "req-2" }]);
    expect([...t.store.signins.keys()]).toEqual(["req-1", "req-2"]);
    t.store.answerSignin("req-1", "B".repeat(1368));
    expect(socket.sent.at(-1)).toEqual({ type: "signin_answer", requestId: "req-1", sealed: "B".repeat(1368) });
    t.store.declineSignin("req-2");
    expect(socket.sent.at(-1)).toEqual({ type: "signin_decline", requestId: "req-2" });
    expect(heard.slice(2)).toEqual([
      { kind: "signin_sent", requestId: "req-1", outcome: "sent" },
      { kind: "signin_sent", requestId: "req-2", outcome: "sent" },
    ]);
  });
});

describe("a task's own key", () => {
  const Task = "AAECAwQFBgcICQoLDA0ODw";
  const open: ServerFrame = { type: "task_key", state: "open", requestId: "req-1", task: Task, run: "run-1", scopes: ["core", "conversation"], days: 31 };

  async function connected(minor: number = TASK_KEY_MINOR) {
    const t = setup();
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    const socket = t.latest();
    if (socket === undefined) {
      throw new Error("no socket");
    }
    socket.accept();
    socket.receive({ type: "welcome", minor, serverMinor: minor, latestSeq: 0 }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
    return { ...t, socket };
  }

  it("tells the listeners an open request as it comes and keeps none, and sends the intent or the decline on the connection", async () => {
    const { store, socket } = await connected();
    const heard: string[] = [];
    store.onTaskKeys((event) => heard.push(event.key.state));
    socket.receive(open);
    // An open request is heard live or not at all: a listener that comes later is told nothing of it.
    expect("openTaskKeys" in store).toBe(false);
    expect(store.sendTaskIntent("req-1", "aW50ZW50")).toBe(true);
    expect(socket.sent.at(-1)).toEqual({ type: "task_intent", requestId: "req-1", intent: "aW50ZW50" });
    store.declineTaskKey("req-1");
    expect(socket.sent.at(-1)).toEqual({ type: "intent_decline", requestId: "req-1" });
    socket.receive({ type: "task_key", state: "closed", requestId: "req-1", code: "taken", intent: "i".repeat(43) });
    expect(heard).toEqual(["open", "closed"]);
  });

  it("keeps the runs that are held with when that stops, and lets one go when its task has ended", async () => {
    const { store, socket } = await connected();
    const until = AT + 31 * 86_400_000;
    socket.receive({ type: "task_key", state: "held", task: Task, run: "run-1", until });
    expect(store.heldTasks).toEqual(new Map([["run-1", until]]));
    // told again with a new end: the map moves
    socket.receive({ type: "task_key", state: "held", task: Task, run: "run-1", until: until + 1000 });
    expect(store.heldTasks).toEqual(new Map([["run-1", until + 1000]]));
    socket.receive({ type: "task_key", state: "ended", task: Task, run: "run-1", intent: "i".repeat(43) });
    expect(store.heldTasks.size).toBe(0);
    expect(store.endedTaskKeys).toEqual([{ type: "task_key", state: "ended", task: Task, run: "run-1", intent: "i".repeat(43) }]);
  });

  it("sends nothing on a connection below the minor that took task keys", async () => {
    const { store, socket } = await connected(TASK_KEY_MINOR - 1);
    const before = socket.sent.length;
    expect(store.sendTaskIntent("req-1", "aW50ZW50")).toBe(false);
    expect(socket.sent).toHaveLength(before);
  });
});

describe("a thread's newest page, for a chat that shows nothing of it", () => {
  const page = (requestId: string, messages: { seq: number; from: "person" | "sylo" }[], code?: string) => ({
    type: "messages_page" as const,
    requestId,
    messages: messages.map(({ seq, from }) =>
      from === "person"
        ? { seq, at: AT + seq, from, text: `p${seq}`, clientMessageId: `c-${seq}` }
        : { seq, at: AT + seq, from, text: `s${seq}`, messageId: `m-${seq}` },
    ),
    found: messages.length > 0,
    moreBefore: false,
    moreAfter: false,
    ...(code === undefined ? {} : { code }),
  });

  async function synced(minor: number = MESSAGES_NEWEST_MINOR) {
    const t = setup();
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    const socket = t.latest();
    if (socket === undefined) {
      throw new Error("no socket");
    }
    socket.accept();
    socket.receive({ type: "welcome", minor, latestSeq: 0, serverMinor: minor }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
    return { ...t, socket };
  }
  const lastId = (t: { socket: { sent: readonly unknown[] } }) => (t.socket.sent.at(-1) as { requestId: string }).requestId;

  it("reads the newest page of a side thread that nothing is held of, and shows it", async () => {
    const t = await synced();
    const read = t.store.readHistory({ kind: "latest", thread: "side-1" });
    const asked = t.socket.sent.at(-1) as { requestId: string };
    expect(asked).toEqual({ type: "messages_around", requestId: asked.requestId, newest: true, thread: "side-1", before: 20, after: 0 });
    t.socket.receive(
      page(asked.requestId, [
        { seq: 3, from: "person" },
        { seq: 4, from: "sylo" },
      ]),
    );
    await expect(read).resolves.toBe("added");
    expect(t.store.getSnapshot().items.filter((item) => "thread" in item && item.thread === "side-1")).toHaveLength(2);
  });

  it("reads the main thread's newest page without a thread: a day in side chats can leave it out of the sync", async () => {
    const t = await synced();
    const read = t.store.readHistory({ kind: "latest" });
    const asked = t.socket.sent.at(-1) as { requestId: string };
    expect(asked).toEqual({ type: "messages_around", requestId: asked.requestId, newest: true, before: 20, after: 0 });
    t.socket.receive(
      page(asked.requestId, [
        { seq: 7, from: "person" },
        { seq: 8, from: "sylo" },
      ]),
    );
    await expect(read).resolves.toBe("added");
    expect(t.store.getSnapshot().items.filter((item) => !("thread" in item) || item.thread === undefined).length).toBeGreaterThanOrEqual(2);
  });

  it("marks a thread as nothing kept only when the record says `gone`, and not again on this connection", async () => {
    const t = await synced();
    const read = t.store.readHistory({ kind: "latest", thread: "side-2" });
    t.socket.receive(page(lastId(t), [], "gone"));
    await expect(read).resolves.toBe("gone");
    const sent = t.socket.sent.length;
    await expect(t.store.readHistory({ kind: "latest", thread: "side-2" })).resolves.toBe("end");
    expect(t.socket.sent).toHaveLength(sent);
  });

  it("does not take an empty page with no code, or a refusal that is not `gone`, for nothing kept", async () => {
    const t = await synced();
    const empty = t.store.readHistory({ kind: "latest", thread: "side-3" });
    t.socket.receive(page(lastId(t), []));
    await expect(empty).resolves.toBe("later");
    const keys = t.store.readHistory({ kind: "latest", thread: "side-3" });
    t.socket.receive(page(lastId(t), [], "no_keys"));
    await expect(keys).resolves.toBe("later");
    const busy = t.store.readHistory({ kind: "latest", thread: "side-3" });
    t.socket.receive(page(lastId(t), [], "busy"));
    await expect(busy).resolves.toBe("later");
    // still asked for: nothing marked it
    const again = t.store.readHistory({ kind: "latest", thread: "side-3" });
    t.socket.receive(page(lastId(t), [{ seq: 5, from: "sylo" }]));
    await expect(again).resolves.toBe("added");
  });

  it("lifts the mark when a message of that thread arrives, and when a connection begins again", async () => {
    const t = await synced();
    const gone = t.store.readHistory({ kind: "latest", thread: "side-4" });
    t.socket.receive(page(lastId(t), [], "gone"));
    await expect(gone).resolves.toBe("gone");
    expect(t.store.getSnapshot().history.opened.has("side-4")).toBe(true);
    // a message of another thread leaves it
    t.socket.receive({ type: "message", seq: 10, at: AT, from: "sylo", text: "elsewhere", messageId: "m-10", thread: "side-5" });
    expect(t.store.getSnapshot().history.opened.has("side-4")).toBe(true);
    // a message of this thread lifts it: the chat may be left with no row again (it falls outside a later sync), and then asks once more
    t.socket.receive({ type: "message", seq: 11, at: AT, from: "sylo", text: "new", messageId: "m-11", thread: "side-4" });
    expect(t.store.getSnapshot().history.opened.has("side-4")).toBe(false);
    const read = t.store.readHistory({ kind: "latest", thread: "side-4" });
    expect(t.socket.sent.at(-1)).toMatchObject({ type: "messages_around", newest: true, thread: "side-4" });
    t.socket.receive(page(lastId(t), [{ seq: 9, from: "sylo" }]));
    await expect(read).resolves.toBe("added");
    expect(t.store.getSnapshot().history.opened.has("side-4")).toBe(true);
    // a connection that begins again says again what it keeps: the marks go
    t.socket.receive({ type: "welcome", minor: MESSAGES_NEWEST_MINOR, latestSeq: 11, serverMinor: MESSAGES_NEWEST_MINOR });
    expect(t.store.getSnapshot().history.opened.size).toBe(0);
  });

  it("reads, after the sync, the newest page of each side thread it shows nothing of, so opening one draws at once", async () => {
    const t = setup();
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    const socket = t.latest();
    if (socket === undefined) {
      throw new Error("no socket");
    }
    socket.accept();
    socket.receive(
      { type: "welcome", minor: MESSAGES_NEWEST_MINOR, latestSeq: 50, serverMinor: MESSAGES_NEWEST_MINOR },
      { type: "message", seq: 50, at: AT, from: "sylo", text: "held", messageId: "m-50", thread: "side-held" },
      { type: "thread", thread: "side-held", at: AT, title: "Held", pinned: false, archived: false },
      { type: "thread", thread: "side-old", at: AT, title: "Old", pinned: false, archived: false },
      { type: "thread", thread: "side-pinned", at: AT, title: "Pinned", pinned: true, archived: false },
      { type: "thread", thread: "side-archived", at: AT, title: "Archived", pinned: false, archived: true },
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    );
    const newestReads = () =>
      socket.sent.filter((frame) => frame.type === "messages_around" && "newest" in frame).map((frame) => (frame as { thread?: string }).thread);
    // pinned first, then the rest; never an archived one or one the sync brought messages of
    await vi.waitFor(() => expect(newestReads()).toEqual(["side-pinned"]));
    const first = socket.sent.findLast((frame) => frame.type === "messages_around") as { requestId: string };
    // a background read is not one the screen waits on
    expect(t.store.getSnapshot().history.reading).toBe(false);
    socket.receive(page(first.requestId, [{ seq: 3, from: "person" }]));
    await vi.waitFor(() => expect(newestReads()).toEqual(["side-pinned", "side-old"]));
    // a person who opens the thread being read joins that read, and the screen waits on it
    const second = socket.sent.findLast((frame) => frame.type === "messages_around") as { requestId: string };
    const joined = t.store.readHistory({ kind: "latest", thread: "side-old" });
    expect(t.store.getSnapshot().history.reading).toBe(true);
    expect(newestReads()).toEqual(["side-pinned", "side-old"]);
    socket.receive(page(second.requestId, [{ seq: 4, from: "sylo" }]));
    await expect(joined).resolves.toBe("added");
    expect(t.store.getSnapshot().history.reading).toBe(false);
  });

  it("does not read side threads in the background of a Sylo of minor 243", async () => {
    const t = setup();
    t.store.start();
    await vi.waitFor(() => expect(t.latest()).toBeDefined());
    const socket = t.latest();
    if (socket === undefined) {
      throw new Error("no socket");
    }
    socket.accept();
    socket.receive(
      { type: "welcome", minor: MESSAGES_NEWEST_MINOR - 1, latestSeq: 0, serverMinor: MESSAGES_NEWEST_MINOR - 1 },
      { type: "thread", thread: "side-old", at: AT, title: "Old", pinned: false, archived: false },
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    );
    await vi.advanceTimersByTimeAsync(2000);
    expect(socket.sent.filter((frame) => frame.type === "messages_around")).toEqual([]);
  });

  it("does not ask a Sylo of minor 243 for a newest page", async () => {
    const t = await synced(MESSAGES_NEWEST_MINOR - 1);
    const sent = t.socket.sent.length;
    await expect(t.store.readHistory({ kind: "latest", thread: "side-1" })).resolves.toBe("unsupported");
    await expect(t.store.readHistory({ kind: "latest" })).resolves.toBe("unsupported");
    expect(t.socket.sent).toHaveLength(sent);
  });
});

describe("a listener that throws", () => {
  // Breaks if what the store tells its listeners can throw out of the socket's handler: fatal on a phone, and on the web the chat never takes the
  // frame (here the sync's end), so it shows the sync as under way, and the listeners after the faulty one never hear it.
  it("costs the chat nothing of the frame and the listeners after it nothing, and is reported", async () => {
    const reported: unknown[] = [];
    const t = setup(undefined, { reportError: (error: unknown) => void reported.push(error) });
    const heard: string[] = [];
    t.store.onRoutines(() => {
      throw new Error("a fault in a screen");
    });
    t.store.onRoutines((event) => void heard.push(event.kind));
    t.store.start();
    const socket = await accepted(t);
    expect(() =>
      socket.receive(
        { type: "welcome", minor: 0, latestSeq: 1 },
        { type: "message", seq: 1, at: AT, from: "sylo", text: "Hello", messageId: "m-1" },
        { type: "presence", state: "idle", since: AT },
        { type: "pong" },
      ),
    ).not.toThrow();
    expect(t.store.getSnapshot().isSynced).toBe(true);
    expect(t.store.getSnapshot().items.map((item) => (item.kind === "gap" ? "gap" : item.text))).toEqual(["Hello"]);
    expect(heard).toEqual(["synced"]);
    expect(reported).toHaveLength(1);
  });

  // Breaks if a listener that throws on every frame is reported on every frame: a replay of hundreds of frames would send hundreds of reports.
  it("reports a listener that throws on every frame once", async () => {
    const reported: unknown[] = [];
    const t = setup(undefined, { reportError: (error: unknown) => void reported.push(error) });
    t.store.onRoutines(() => {
      throw new Error("a fault in a screen");
    });
    t.store.start();
    const socket = await accepted(t);
    socket.receive({ type: "welcome", minor: 4, latestSeq: 0 }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
    socket.receive({ type: "routines", routines: [] }, { type: "routines", routines: [] }, { type: "routines", routines: [] });
    expect(reported).toHaveLength(1);
  });

  // Breaks if a dev build, which sends no reports, shows a listener's error nowhere: before, it was uncaught and the platform showed it.
  it("shows the error in a dev build, where no report goes out, and goes on", async () => {
    const shown = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // biome-ignore lint/style/useNamingConvention: the global is named by Metro
    const dev = globalThis as { __DEV__?: boolean };
    dev.__DEV__ = true;
    try {
      const t = setup(undefined, { reportError: () => undefined });
      const fault = new Error("a fault in a screen");
      t.store.onRoutines(() => {
        throw fault;
      });
      t.store.start();
      const socket = await accepted(t);
      socket.receive({ type: "welcome", minor: 0, latestSeq: 0 }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
      expect(shown.mock.calls.filter((call) => call.includes(fault))).toHaveLength(1);
      expect(t.store.getSnapshot().isSynced).toBe(true);
    } finally {
      dev.__DEV__ = false;
      shown.mockRestore();
    }
  });
});
