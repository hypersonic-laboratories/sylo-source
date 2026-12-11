// What a view's connection carries for the broker itself (the browser-box spec, rules 126 and 127): the screen follows the view that holds
// control and goes back when control does, the page's focus is told to it, and none of it reaches neko.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Neko, NekoSession } from "./neko.ts";
import { Views } from "./views.ts";
import type { ServerWebSocket } from "./websocket.ts";

class FakeNeko {
  readonly screens: string[] = [];
  readonly calls: string[] = [];
  async login(view: string): Promise<NekoSession> {
    return { id: `id-${view}`, token: `token-${view}` };
  }
  async clearClipboard(): Promise<void> {
    this.calls.push("clear clipboard");
  }
  async give(session: NekoSession): Promise<void> {
    this.calls.push(`give ${session.id}`);
  }
  async reset(): Promise<void> {
    this.calls.push("reset");
  }
  /** Whether neko fails to end a session, as it does when its API errors or does not answer. */
  failRemove: boolean = false;
  async remove(): Promise<void> {
    this.calls.push("remove");
    if (this.failRemove) {
      throw new Error("neko answered DELETE /api/sessions/… with 500");
    }
  }
  async setScreen(screen: { width: number; height: number }): Promise<void> {
    this.screens.push(`${screen.width}x${screen.height}`);
  }
  signallingUrl(): string {
    return "ws://127.0.0.1:1/never";
  }
  counts: Readonly<Record<string, number>> | undefined;
  relayCounts(): Readonly<Record<string, number>> | undefined {
    return this.counts;
  }
}

class FakeSocket {
  readonly sent: (string | Uint8Array)[] = [];
  closed = false;
  message: ((data: string | Uint8Array) => void) | undefined;
  send(data: string | Uint8Array): void {
    this.sent.push(data);
  }
  close(): void {
    this.closed = true;
  }
  listen(handlers: { message: (data: string | Uint8Array) => void; close: () => void }): void {
    this.message = handlers.message;
  }
}

const sent: { url: string; data: unknown }[] = [];
/** neko's signalling connections the broker made, the last first to find. */
const signallings: FakeWebSocket[] = [];
class FakeWebSocket {
  static readonly OPEN = 1;
  readyState = 1;
  binaryType = "";
  readonly url: string;
  #onMessage: ((event: { data: unknown }) => void) | undefined;
  constructor(url: string) {
    this.url = url;
    signallings.push(this);
  }
  addEventListener(type: string, listener: (event: { data: unknown }) => void): void {
    if (type === "message") {
      this.#onMessage = listener;
    }
  }
  /** A frame from neko, which reaches the listener only while the connection is open. */
  fromNeko(data: string): void {
    if (this.readyState === 1) {
      this.#onMessage?.({ data });
    }
  }
  send(data: unknown): void {
    sent.push({ url: this.url, data });
  }
  close(): void {
    this.readyState = 3;
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sent.length = 0;
  signallings.length = 0;
});

const NO_REACH = async () => ({ udp: null, tls: null });

async function opened(focus?: () => Promise<boolean | undefined>, moved?: () => boolean) {
  vi.stubGlobal("WebSocket", FakeWebSocket);
  const neko = new FakeNeko();
  const views = new Views(neko as unknown as Neko, focus === undefined ? undefined : { focus, ...(moved === undefined ? {} : { moved }) }, NO_REACH);
  await views.setRelay({ urls: ["turn:x"], username: "u", credential: "c" }).catch(() => undefined);
  return { neko, views };
}

describe("a view's connection, for the broker", () => {
  it("shapes the screen to the view that holds control, and takes it back with control", async () => {
    const { neko, views } = await opened();
    await views.open("a");
    await views.open("b");
    const a = new FakeSocket();
    const b = new FakeSocket();
    views.join("a", a as unknown as ServerWebSocket);
    views.join("b", b as unknown as ServerWebSocket);
    const viewport = (w: number, h: number) => JSON.stringify({ event: "sylo/viewport", payload: { width: w, height: h } });
    a.message?.(viewport(358, 640));
    expect(neko.screens).toEqual([]);
    await views.setControl("a", "person");
    b.message?.(viewport(1280, 720));
    a.message?.(viewport(358, 640));
    a.message?.(viewport(358, 640));
    await vi.waitFor(() => expect(neko.screens).toEqual(["768x1368"]));
    await views.setControl("a", "sylo");
    expect(neko.screens).toEqual(["768x1368", "1920x1200"]);
    expect(neko.calls).toContain("reset");
    // what an earlier click left on the box's clipboard is gone before a person holds the browser (rule 128), and before they are given it
    expect(neko.calls.indexOf("clear clipboard")).toBeGreaterThanOrEqual(0);
    expect(neko.calls.indexOf("clear clipboard")).toBeLessThan(neko.calls.indexOf("give id-a"));
  });

  it("goes back to the default shape when the view that held control closes", async () => {
    const { neko, views } = await opened();
    await views.open("a");
    const a = new FakeSocket();
    views.join("a", a as unknown as ServerWebSocket);
    await views.setControl("a", "person");
    a.message?.(JSON.stringify({ event: "sylo/viewport", payload: { width: 1280, height: 720 } }));
    await views.close("a");
    expect(neko.screens).toEqual(["1920x1080", "1920x1200"]);
  });

  it("answers view_close with the relay bridge's counts when there are any, and without them when there are none (rule 52)", async () => {
    const { neko, views } = await opened();
    await views.open("a");
    expect(JSON.parse(await views.close("a"))).toEqual({ view: "a", closed: true, holder: null });
    neko.counts = { connections: 2, carried: 40, down_data: 7 };
    await views.open("b");
    expect(JSON.parse(await views.close("b"))).toEqual({ view: "b", closed: true, holder: null, relay: { connections: 2, carried: 40, down_data: 7 } });
  });

  it("sends the viewer no frame after a confirmed close: neko's session is ended, and both connections are closed", async () => {
    const { neko, views } = await opened();
    await views.open("a");
    const viewer = new FakeSocket();
    views.join("a", viewer as unknown as ServerWebSocket);
    const signalling = signallings.at(-1);
    signalling?.fromNeko("frame-1");
    expect(viewer.sent).toEqual(["frame-1"]);
    expect(JSON.parse(await views.close("a"))).toMatchObject({ view: "a", closed: true });
    expect(neko.calls).toContain("remove");
    expect(viewer.closed).toBe(true);
    signalling?.fromNeko("frame-2");
    expect(viewer.sent).toEqual(["frame-1"]);
  });

  it("does not answer closed while neko has not ended the session: the call fails, and the same view's next close tries again", async () => {
    const { neko, views } = await opened();
    await views.open("a");
    const viewer = new FakeSocket();
    views.join("a", viewer as unknown as ServerWebSocket);
    neko.failRemove = true;
    await expect(views.close("a")).rejects.toThrow("neko answered");
    // its connection is closed and it is no longer an open view, but the session may still stream
    expect(viewer.closed).toBe(true);
    expect(views.count).toBe(0);
    neko.failRemove = false;
    expect(JSON.parse(await views.close("a"))).toMatchObject({ view: "a", closed: true });
    expect(neko.calls.filter((call) => call === "remove")).toHaveLength(2);
    await expect(views.close("a")).rejects.toMatchObject({ code: "not_found" });
  });

  it("passes neko's own messages on and never the broker's", async () => {
    const { views } = await opened();
    await views.open("a");
    const a = new FakeSocket();
    views.join("a", a as unknown as ServerWebSocket);
    a.message?.(JSON.stringify({ event: "sylo/anything", payload: {} }));
    a.message?.(JSON.stringify({ event: "sylo/viewport", payload: { width: "x" } }));
    a.message?.(JSON.stringify({ event: "signal/answer", payload: { sdp: "s" } }));
    a.message?.("not json, but sylo/ in it");
    // The last two reach neko's signalling; none of the broker's own does.
    expect(sent.map((m) => m.data)).toEqual([JSON.stringify({ event: "signal/answer", payload: { sdp: "s" } }), "not json, but sylo/ in it"]);
  });

  it("tells the controlling view when the page's focus moves into a field and out, once for each", async () => {
    vi.useFakeTimers();
    const answers: (boolean | undefined)[] = [undefined, false, true, true, false];
    const { views } = await opened(async () => answers.shift());
    await views.open("a");
    const a = new FakeSocket();
    views.join("a", a as unknown as ServerWebSocket);
    await views.setControl("a", "person");
    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(400);
    }
    expect(a.sent.map((m) => JSON.parse(String(m)))).toEqual([
      { event: "sylo/focus", payload: { focused: false } },
      { event: "sylo/focus", payload: { focused: true } },
      { event: "sylo/focus", payload: { focused: false } },
    ]);
    await views.setControl("a", "sylo");
    await vi.advanceTimersByTimeAsync(2000);
    expect(a.sent).toHaveLength(3);
  });

  it("tells the view again when another tab's field takes the focus from a field that had it", async () => {
    vi.useFakeTimers();
    // a stale tab holds a field's focus throughout: a tap into the shown tab's field moves it, and the answer is the same
    const answers: (boolean | undefined)[] = [true, true, true, true];
    const moves = [false, false, true, false];
    const { views } = await opened(
      async () => answers.shift(),
      () => moves.shift() ?? false,
    );
    await views.open("a");
    const a = new FakeSocket();
    views.join("a", a as unknown as ServerWebSocket);
    await views.setControl("a", "person");
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(400);
    }
    expect(a.sent.map((m) => JSON.parse(String(m)))).toEqual([
      { event: "sylo/focus", payload: { focused: true } },
      { event: "sylo/focus", payload: { focused: true } },
    ]);
  });
});

describe("relay_set's answer (rule 48)", () => {
  class RestartingNeko extends FakeNeko {
    async stop(): Promise<void> {
      this.calls.push("stop");
    }
    async start(): Promise<void> {
      this.calls.push("start");
    }
  }

  it("carries the relay's reach, looked at while neko starts again", async () => {
    const neko = new RestartingNeko();
    const asked: (readonly string[])[] = [];
    const views = new Views(neko as unknown as Neko, undefined, async (urls) => {
      asked.push(urls);
      neko.calls.push("probe");
      return { udp: null, tls: 31 };
    });
    const answer = await views.setRelay({ urls: ["turns:turn.example.com:443?transport=tcp"], username: "u", credential: "c" });
    expect(JSON.parse(answer)).toEqual({ relay: true, reach: { udp: null, tls: 31 } });
    expect(asked).toEqual([["turns:turn.example.com:443?transport=tcp"]]);
    expect(neko.calls).toEqual(["probe", "stop", "start"]);
  });

  it("says nothing reached the relay when the probe itself fails", async () => {
    const views = new Views(new RestartingNeko() as unknown as Neko, undefined, () => Promise.reject(new Error("no network")));
    const answer = await views.setRelay({ urls: ["turns:turn.example.com:443?transport=tcp"], username: "u", credential: "c" });
    expect(JSON.parse(answer)).toEqual({ relay: true, reach: { udp: null, tls: null } });
  });
});

describe("a view's pictures, for a window with no WebRTC (rule 126, sylo/pictures)", () => {
  /** A JPEG as far as the broker looks: its first bytes, then `tag` to tell two apart. */
  const jpeg = (tag: number, size = 8): Uint8Array => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, tag, ...new Array(size).fill(1)]);

  class PictureNeko extends FakeNeko {
    next: Uint8Array = jpeg(1);
    asked: string[] = [];
    active = 0;
    mostAtOnce = 0;
    /** How long an ask takes, so two at once would show. */
    takes = 20;
    failing: boolean = false;
    async picture(session: NekoSession): Promise<Uint8Array> {
      this.asked.push(session.token);
      this.active += 1;
      this.mostAtOnce = Math.max(this.mostAtOnce, this.active);
      await new Promise((resolve) => setTimeout(resolve, this.takes));
      this.active -= 1;
      if (this.failing) {
        throw new Error("neko answered the screencast with 400");
      }
      return this.next;
    }
  }

  class OpenSocket extends FakeSocket {
    buffered = 0;
    get open(): boolean {
      return !this.closed;
    }
  }

  const ask = (on: boolean) => JSON.stringify({ event: "sylo/pictures", payload: { on } });
  const binary = (socket: FakeSocket) => socket.sent.filter((data): data is Uint8Array => typeof data !== "string");

  async function joined() {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const neko = new PictureNeko();
    const views = new Views(neko as unknown as Neko, undefined, NO_REACH);
    await views.setRelay({ urls: ["turn:x"], username: "u", credential: "c" }).catch(() => undefined);
    await views.open("a");
    const socket = new OpenSocket();
    views.join("a", socket as unknown as ServerWebSocket);
    return { neko, views, socket };
  }

  it("sends no picture and asks neko for none unless the connection asked, and a connection that did not ask sees neko's own messages only", async () => {
    const { neko, socket } = await joined();
    await vi.advanceTimersByTimeAsync(2000);
    expect(neko.asked).toEqual([]);
    expect(binary(socket)).toEqual([]);
    // WebRTC signalling goes through as it always did, in both directions
    socket.message?.(JSON.stringify({ event: "signal/request", payload: { video: {} } }));
    signallings[0]?.fromNeko(JSON.stringify({ event: "signal/provide", payload: { sdp: "x" } }));
    expect(sent.map((m) => m.data)).toEqual([JSON.stringify({ event: "signal/request", payload: { video: {} } })]);
    expect(socket.sent).toEqual([JSON.stringify({ event: "signal/provide", payload: { sdp: "x" } })]);
  });

  it("sends each new picture as one binary message with the view's own session, never two asks at once, and the same picture twice only once", async () => {
    const { neko, views, socket } = await joined();
    socket.message?.(ask(true));
    await vi.advanceTimersByTimeAsync(1000);
    expect(binary(socket)).toEqual([jpeg(1)]);
    expect(neko.asked.every((token) => token === "token-a")).toBe(true);
    expect(neko.asked.length).toBeGreaterThan(3);
    neko.next = jpeg(2);
    await vi.advanceTimersByTimeAsync(300);
    neko.next = jpeg(3, 5000);
    await vi.advanceTimersByTimeAsync(300);
    expect(binary(socket).map((data) => data[4])).toEqual([1, 2, 3]);
    expect(neko.mostAtOnce).toBe(1);
    // the ask itself is not passed to neko
    expect(sent).toEqual([]);
    expect(views.pictureCounts("a")).toMatchObject({ sent: 3, failed: 0, refused: 0 });
  });

  it("sends nothing it can't call a JPEG or that is past 900 KiB, and skips a picture while the connection is still busy with the last", async () => {
    const { neko, views, socket } = await joined();
    socket.message?.(ask(true));
    neko.next = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    await vi.advanceTimersByTimeAsync(300);
    neko.next = jpeg(9, 900 * 1024);
    await vi.advanceTimersByTimeAsync(300);
    expect(binary(socket)).toEqual([]);
    expect(views.pictureCounts("a")?.refused).toBeGreaterThan(0);
    neko.next = jpeg(4);
    socket.buffered = 1;
    await vi.advanceTimersByTimeAsync(300);
    expect(binary(socket)).toEqual([]);
    expect(views.pictureCounts("a")?.busy).toBeGreaterThan(0);
    socket.buffered = 0;
    await vi.advanceTimersByTimeAsync(300);
    expect(binary(socket).map((data) => data[4])).toEqual([4]);
  });

  it("stops on off, on the connection's close, on view_close and when neko starts again, and a new connection must ask again", async () => {
    const { neko, views, socket } = await joined();
    socket.message?.(ask(true));
    await vi.advanceTimersByTimeAsync(300);
    socket.message?.(ask(false));
    const after = neko.asked.length;
    neko.next = jpeg(7);
    await vi.advanceTimersByTimeAsync(1000);
    expect(neko.asked.length).toBeLessThanOrEqual(after + 1);
    expect(binary(socket).map((data) => data[4])).toEqual([1]);
    expect(views.pictureCounts("a")).toBeUndefined();

    // closed with the connection: a second connection of the same view gets nothing until it asks
    const second = new OpenSocket();
    views.join("a", second as unknown as ServerWebSocket);
    await vi.advanceTimersByTimeAsync(500);
    expect(binary(second)).toEqual([]);
    second.message?.(ask(true));
    await vi.advanceTimersByTimeAsync(300);
    expect(binary(second).length).toBe(1);
    const closing = second as unknown as { closed: boolean };
    closing.closed = true;
    const calls = neko.asked.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(neko.asked.length).toBeLessThanOrEqual(calls + 1);

    const third = new OpenSocket();
    views.join("a", third as unknown as ServerWebSocket);
    third.message?.(ask(true));
    await vi.advanceTimersByTimeAsync(300);
    await views.close("a");
    const closed = neko.asked.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(neko.asked.length).toBeLessThanOrEqual(closed + 1);

    await views.open("a");
    const fourth = new OpenSocket();
    views.join("a", fourth as unknown as ServerWebSocket);
    fourth.message?.(ask(true));
    await vi.advanceTimersByTimeAsync(300);
    views.forget();
    const forgotten = neko.asked.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(neko.asked.length).toBeLessThanOrEqual(forgotten + 1);
  });

  it("hears the ask only from the view's current connection, and gives up on a neko that has no screencast", async () => {
    const { neko, views, socket } = await joined();
    const older = socket;
    const newer = new OpenSocket();
    views.join("a", newer as unknown as ServerWebSocket);
    older.message?.(ask(true));
    await vi.advanceTimersByTimeAsync(500);
    expect(neko.asked).toEqual([]);
    neko.failing = true;
    newer.message?.(ask(true));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(binary(newer)).toEqual([]);
    const counts = views.pictureCounts("a");
    expect(counts?.failed).toBe(30);
    expect(neko.asked.length).toBe(30);
  });
});
