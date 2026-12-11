// The person's own browser as a box, in workerd: admission through the object's real connection route, and the pump between the browser's
// connection and a second BoxBridge, with the link on a small stand-in for the object's hibernating sockets.
import { env } from "cloudflare:workers";
import type { Work } from "@sylo/loop/hosts";
import { BOX_HOSTS } from "@sylo/loop/hosts";
import { decodeFromSylo, encodeFromBox, type FromSyloFrame } from "@sylo/protocol/box/frames";
import { channelAdmit } from "@sylo/protocol/box/home-link";
import { boxOps } from "@sylo/protocol/box/ops";

import { describe, expect, it, vi } from "vitest";
import { BoxBridge, chromeUnreachable } from "../box-host.ts";
import { ROLE_HEADER, USER_ID_HEADER } from "../connect.ts";
import { SERVER_MINOR, syloStub } from "../sylo.ts";
import { connect } from "../test-device.ts";
import { DECLINED_WIRE, type LinkHost, MacLink } from "./mac-link.ts";

const START = "AAAAAAAAAAAAAAAAAAAAAA";
const OTHER_START = "BBBBBBBBBBBBBBBBBBBBBB";
const SECRET = "s".repeat(43);
const OTHER_SECRET = "t".repeat(43);
const RUN = new AbortController().signal;
const WAIT_MS = 10_000;

function admit(hostId: string, secret = SECRET, start = START, machine?: string): string {
  return JSON.stringify({ v: 1, type: "box_admit", hostId, secret, start, ...(machine === undefined ? {} : { machine }) });
}

/** The extension's end of the connection: every text frame it got, and how it was closed. */
class Browser {
  readonly frames: string[] = [];
  readonly closed: Promise<CloseEvent>;
  readonly #socket: WebSocket;

  constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener("message", (event) => void this.frames.push(String(event.data)));
    this.closed = new Promise((resolve) => socket.addEventListener("close", resolve, { once: true }));
    socket.accept();
  }

  send(text: string | ArrayBuffer): void {
    this.#socket.send(text);
  }

  close(): void {
    this.#socket.close(1000);
  }

  types(): string[] {
    return this.frames.map((text) => (JSON.parse(text) as { type: string }).type);
  }

  async waitFor(count: number): Promise<void> {
    await vi.waitFor(() => expect(this.frames.length).toBeGreaterThanOrEqual(count), { timeout: WAIT_MS });
  }
}

async function connectBox(userId: string): Promise<{ readonly browser: Browser; readonly protocol: string | null }> {
  const response = await syloStub(env, userId).fetch("https://sylo.invalid/connect", {
    headers: { upgrade: "websocket", [USER_ID_HEADER]: userId, [ROLE_HEADER]: "box" },
  });
  if (response.webSocket === null) {
    throw new Error(`no WebSocket: ${response.status}`);
  }
  return { browser: new Browser(response.webSocket), protocol: response.headers.get("sec-websocket-protocol") };
}

describe("admission through the object's connection route", () => {
  it("answers sylo.host.chrome, and closes a connection whose first frame isn't a box_admit with 1008", async () => {
    const { browser, protocol } = await connectBox("link-first");
    expect(protocol).toBe("sylo.host.chrome");
    browser.send('{"v":1,"type":"hello","minor":0,"start":"AAAAAAAAAAAAAAAAAAAAAA","broker":"x/1","ops":[]}');
    expect((await browser.closed).code).toBe(1008);
    const binary = (await connectBox("link-first")).browser;
    binary.send(new ArrayBuffer(4));
    expect((await binary.closed).code).toBe(1008);
    const loose = (await connectBox("link-first")).browser;
    loose.send(JSON.stringify({ v: 1, type: "box_admit", hostId: "mac-a", secret: SECRET, start: START, extra: true }));
    expect((await loose.closed).code).toBe(1008);
    const short = (await connectBox("link-first")).browser;
    short.send(admit("mac-a", "short"));
    expect((await short.closed).code).toBe(1008);
  });

  it("lists the computer a browser names in its box_admit to the person's devices, even once it is offline, and admits one whose machine is no id", async () => {
    const userId = "link-machine";
    const device = await connect(userId);
    device.send({ type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "test/1.0" });
    await device.drain();
    const chrome = (await connectBox(userId)).browser;
    chrome.send(admit("chrome-a", SECRET, START, "machine-1"));
    const online = await device.until((each) => each.type === "hosts" && each.hosts[0]?.hostId === "chrome-a" && each.hosts[0].state === "ready");
    expect(online.frame).toMatchObject({ hosts: [{ hostId: "chrome-a", platform: "chrome", machine: "machine-1" }] });
    chrome.close();
    await chrome.closed;
    const offline = await device.until((each) => each.type === "hosts" && each.hosts[0]?.state === "offline");
    expect(offline.frame).toMatchObject({ hosts: [{ hostId: "chrome-a", machine: "machine-1" }] });
    // A machine that is no id is never a refusal: an edge that closed on it would have the extension forget its pairing.
    const bad = (await connectBox(userId)).browser;
    bad.send(admit("chrome-bad", SECRET, START, "not an id!"));
    const admitted = await device.until((each) => each.type === "hosts" && each.hosts.some((host) => host.hostId === "chrome-bad" && host.state === "ready"));
    const listed = admitted.frame.type === "hosts" ? admitted.frame.hosts.find((host) => host.hostId === "chrome-bad") : undefined;
    expect(listed).toBeDefined();
    expect(listed).not.toHaveProperty("machine");
  });

  it("links a new host on its first box_admit, refuses a wrong secret with 1008, and refuses a second connection of a host whose first is young with 4001", async () => {
    const first = (await connectBox("link-identity")).browser;
    first.send(admit("chrome-a"));
    const impostor = (await connectBox("link-identity")).browser;
    impostor.send(admit("chrome-a", OTHER_SECRET));
    expect((await impostor.closed).code).toBe(1008);
    // The first one stands: the impostor didn't replace it, and neither does a second browser (another worker start) on the same link, which is told to stay out for good.
    const second = (await connectBox("link-identity")).browser;
    second.send(admit("chrome-a", SECRET, OTHER_START));
    expect((await second.closed).code).toBe(4001);
    let firstClosed = false;
    void first.closed.then(() => {
      firstClosed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(firstClosed).toBe(false);
  });

  it("keeps a Mac's credentials and a browser's apart: neither passes as the other, and a browser is no device host", async () => {
    const device = async (hostId: string, platform: string): Promise<{ readonly host: Browser; readonly frames: () => string[] }> => {
      const response = await syloStub(env, "link-platforms").fetch("https://sylo.invalid/connect", {
        headers: { upgrade: "websocket", [USER_ID_HEADER]: "link-platforms", [ROLE_HEADER]: "host" },
      });
      if (response.webSocket === null) {
        throw new Error("no WebSocket");
      }
      const host = new Browser(response.webSocket);
      host.send('{"v":1,"type":"hello","minor":1,"afterSeq":0}');
      host.send(JSON.stringify({ v: 1, type: "host_hello", hostId, secret: SECRET, platform, label: "Mac", app: "x/1", ops: [], state: "ready" }));
      return { host, frames: () => host.frames };
    };
    // A Mac links as itself; its credentials do not open a browser's connection.
    const mac = await device("shared-a", "macos");
    await mac.host.waitFor(1);
    const asBrowser = (await connectBox("link-platforms")).browser;
    asBrowser.send(admit("shared-a"));
    expect((await asBrowser.closed).code).toBe(1008);
    // A browser links as itself; its credentials do not open a device host's connection.
    const chrome = (await connectBox("link-platforms")).browser;
    chrome.send(admit("shared-b"));
    await new Promise((resolve) => setTimeout(resolve, 200));
    const asMac = await device("shared-b", "macos");
    expect((await asMac.host.closed).code).toBe(1008);
    // And a hello that says it is a browser is no device host, linked or not.
    const lying = await device("shared-c", "chrome");
    expect((await lying.host.closed).code).toBe(1008);
  });

  it("refuses a host the person unlinked, and closes a frame over the box frame cap with 1009", async () => {
    const device = await syloStub(env, "link-unlinked").fetch("https://sylo.invalid/connect", {
      headers: { upgrade: "websocket", [USER_ID_HEADER]: "link-unlinked", [ROLE_HEADER]: "host" },
    });
    if (device.webSocket === null) {
      throw new Error("no WebSocket");
    }
    const host = new Browser(device.webSocket);
    host.send('{"v":1,"type":"hello","minor":1,"afterSeq":0}');
    host.send(
      JSON.stringify({ v: 1, type: "host_hello", hostId: "mac-gone", secret: SECRET, platform: "macos", label: "Mac", app: "x/1", ops: [], state: "ready" }),
    );
    await host.waitFor(1);
    host.send('{"v":1,"type":"host_leave"}');
    const refused = (await connectBox("link-unlinked")).browser;
    await new Promise((resolve) => setTimeout(resolve, 200));
    refused.send(admit("mac-gone"));
    expect((await refused.closed).code).toBe(1008);

    const big = (await connectBox("link-unlinked")).browser;
    big.send("x".repeat(131_073));
    expect((await big.closed).code).toBe(1009);
  });

  it("closes a browser's live connection with 1000 when a client unlinks its host, and refuses the host from then on", async () => {
    const device = await connect("link-forgotten");
    device.send({ type: "hello", minor: 1, afterSeq: 0, client: "test/1.0" });
    await device.drain();
    const live = (await connectBox("link-forgotten")).browser;
    live.send(admit("chrome-a"));
    await new Promise((resolve) => setTimeout(resolve, 200));
    device.send({ type: "forget_host", hostId: "chrome-a" });
    expect((await live.closed).code).toBe(1000);
    const again = (await connectBox("link-forgotten")).browser;
    again.send(admit("chrome-a"));
    expect((await again.closed).code).toBe(1008);
  });
});

// The link on stand-ins for the object's sockets: server ends accepted in the test, with their attachments kept beside them.
class Sockets implements LinkHost {
  readonly all: { readonly socket: WebSocket; kept: unknown }[] = [];
  link: MacLink | undefined;
  readonly lost: string[] = [];
  /** The hosts whose person declined Sylo's work on Chrome's bar. */
  readonly declined: string[] = [];
  /** Whether another connection of the lost host stood, for each loss. */
  readonly remaining: boolean[] = [];

  acceptWebSocket(socket: WebSocket): void {
    socket.accept();
    const entry = { socket, kept: undefined as unknown };
    this.all.push(entry);
    const keep = (value: unknown): void => {
      entry.kept = value;
    };
    Object.defineProperty(socket, "serializeAttachment", { value: keep });
    Object.defineProperty(socket, "deserializeAttachment", { value: (): unknown => entry.kept });
    socket.addEventListener("message", (event) => void this.link?.message(socket, event.data));
    socket.addEventListener("close", () => {
      this.all.splice(this.all.indexOf(entry), 1);
      void this.link?.closed(socket);
    });
  }

  getWebSockets(): WebSocket[] {
    return this.all.map((entry) => entry.socket);
  }
}

function task(id = "run-1"): Work {
  return { id, origin: "task", sliceEndsAt: () => undefined, asking: () => undefined };
}

function memoryKv(): { get(key: string): unknown; put(key: string, value: unknown): void } {
  const kept = new Map<string, unknown>();
  return { get: (key) => kept.get(key), put: (key, value) => void kept.set(key, value) };
}

/** A stand-in for the object around the link, with the admission check a test says passes, and a second bridge on it. */
function rig(
  passes: (hostId: string, secret: string) => boolean = () => true,
  timing: { readonly now?: () => number; readonly replaceAfterMs?: number } = { replaceAfterMs: 0 },
): {
  readonly sockets: Sockets;
  readonly link: MacLink;
  readonly bridge: BoxBridge;
} {
  const sockets = new Sockets();
  const link = new MacLink({
    ctx: sockets,
    admit: async (hostId, secret) => passes(hostId, secret),
    lost: (hostId, remaining) => {
      sockets.lost.push(hostId);
      sockets.remaining.push(remaining);
    },
    declined: async (hostId) => {
      // The tasks are moved off the browser before it is told: a slow move holds the answer back.
      await new Promise((resolve) => setTimeout(resolve, 20));
      sockets.declined.push(hostId);
    },
    now: timing.now ?? (() => Date.now()),
    ...(timing.replaceAfterMs === undefined ? {} : { replaceAfterMs: timing.replaceAfterMs }),
    log: () => undefined,
  });
  sockets.link = link;
  const bridge = new BoxBridge({
    port: { endpoint: () => link.endpoint("chrome-a") },
    kv: memoryKv(),
    policy: { ...BOX_HOSTS, keyPrefix: "chrome." },
    keysHeld: () => true,
    log: () => undefined,
  });
  return { sockets, link, bridge };
}

/** The extension, which says hello for its start once the bridge opened the box and keeps results by callId, as the broker does. */
function extension(client: Browser, start = START): { readonly received: FromSyloFrame[]; readonly runs: string[] } {
  const received: FromSyloFrame[] = [];
  const runs: string[] = [];
  const tell = (frame: Parameters<typeof encodeFromBox>[0]): void => client.send(encodeFromBox(frame));
  const answer = (callId: string, op: string): void =>
    tell(
      op === "health"
        ? { type: "host_result", callId, outcome: "done", text: '{"chrome":"155.0","sandbox":false,"logins":false,"tabs":1,"views":0,"control":"sylo"}' }
        : { type: "host_result", callId, outcome: "done", text: `ran ${op}` },
    );
  const take = (text: string): void => {
    const { type } = JSON.parse(text) as { type: string };
    if (type === "box_open") {
      tell({ type: "hello", minor: 0, start, broker: "chrome/1", ops: [...boxOps] });
      return;
    }
    const decoded = type === "box_close" ? undefined : decodeFromSylo(text);
    if (decoded?.ok !== true) {
      return;
    }
    received.push(decoded.frame);
    if (decoded.frame.type === "host_call") {
      runs.push(decoded.frame.op);
      answer(decoded.frame.callId, decoded.frame.op);
    }
  };
  const watch = setInterval(() => {
    for (const text of client.frames.splice(0)) {
      take(text);
    }
  }, 10);
  void client.closed.finally(() => clearInterval(watch));
  return { received, runs };
}

async function connectedTo(sockets: Sockets, hostId = "chrome-a", start = START): Promise<Browser> {
  const pair = new WebSocketPair();
  sockets.acceptWebSocket(pair[1]);
  const browser = new Browser(pair[0]);
  browser.send(admit(hostId, SECRET, start));
  await vi.waitFor(() => expect(sockets.link?.connected(hostId)).toBe(true), { timeout: WAIT_MS });
  return browser;
}

describe("waiting for a browser that just dropped to be admitted again", () => {
  it("resolves true when a connection of a link it waits for is admitted, and not for another link's", async () => {
    const { sockets, link } = rig();
    const waiting = link.admitted(["chrome-a"], 5_000);
    await connectedTo(sockets, "chrome-b", OTHER_START);
    const other = await Promise.race([waiting.then(() => "answered"), new Promise((resolve) => setTimeout(() => resolve("still waiting"), 300))]);
    expect(other).toBe("still waiting");
    await connectedTo(sockets, "chrome-a", START);
    expect(await waiting).toBe(true);
  });

  it("resolves false once the wait ends with no connection, or the signal ends, and at once with nothing to wait for", async () => {
    const { link } = rig();
    const began = Date.now();
    expect(await link.admitted(["chrome-a"], 150)).toBe(false);
    expect(Date.now() - began).toBeGreaterThanOrEqual(100);
    expect(await link.admitted(["chrome-a"], 5_000, AbortSignal.timeout(100))).toBe(false);
    expect(await link.admitted([], 5_000)).toBe(false);
    expect(await link.admitted(["chrome-a"], 0)).toBe(false);
  });
});

describe("a home channel's inner connection", () => {
  const grant = "g".repeat(43);
  const exp = Date.now() + 3_600_000;

  /** A connection the object took as a home channel's, its grant proved by the channel (client protocol, rule 998). */
  function proven(sockets: Sockets): Browser {
    const pair = new WebSocketPair();
    sockets.link?.acceptProven(pair[1], { hostId: grant, exp }, ["channel:1"]);
    return new Browser(pair[0]);
  }

  it("sends no welcome, admits a box_admit naming the proved grant with no proof, and says box_admitted with the grant's end", async () => {
    // No secret passes here: a home channel's connection is let in by what its channel proved and by nothing else.
    const { sockets, link } = rig(() => false);
    const browser = proven(sockets);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(browser.frames).toEqual([]);
    browser.send(channelAdmit({ hostId: grant, start: START, windows: [], calls: true }));
    await vi.waitFor(() => expect(link.connected(grant)).toBe(true), { timeout: WAIT_MS });
    await browser.waitFor(1);
    expect(JSON.parse(browser.frames[0] ?? "{}")).toMatchObject({ type: "box_admitted", exp });
    expect(link.session(grant)).toEqual({ start: START, calls: true });
  });

  it("closes with 1008 a box_admit naming another grant, one with a secret, and one with a grant and proof", async () => {
    const { sockets, link } = rig();
    const misnamed = proven(sockets);
    misnamed.send(channelAdmit({ hostId: "h".repeat(43), start: START }));
    expect((await misnamed.closed).code).toBe(1008);
    const secret = proven(sockets);
    secret.send(admit(grant));
    expect((await secret.closed).code).toBe(1008);
    const proof = proven(sockets);
    proof.send(JSON.stringify({ v: 1, type: "box_admit", hostId: grant, grant: "AAAA", proof: "AAAA", start: START }));
    expect((await proof.closed).code).toBe(1008);
    expect(link.connected(grant)).toBe(false);
  });

  it("closes with 1008 a box_admit with no proof on a connection no channel proved", async () => {
    const { link } = rig();
    const pair = new WebSocketPair();
    link.accept(pair[1]);
    const browser = new Browser(pair[0]);
    browser.send(channelAdmit({ hostId: grant, start: START }));
    expect((await browser.closed).code).toBe(1008);
    expect(link.connected(grant)).toBe(false);
  });
});

describe("the pump between the browser and the bridge", () => {
  it("hears the person decline Sylo's work on Chrome's bar, moves the tasks off the browser before telling it so, and keeps the connection", async () => {
    const { sockets, link } = rig();
    const browser = await connectedTo(sockets);
    browser.send(DECLINED_WIRE);
    await vi.waitFor(() => expect(browser.frames).toContain(DECLINED_WIRE), { timeout: WAIT_MS });
    expect(sockets.declined).toEqual(["chrome-a"]);
    expect(link.connected("chrome-a")).toBe(true);
    expect(sockets.lost).toEqual([]);
  });

  it("offers no endpoint until a host is admitted, and a refused host never gets one", async () => {
    const { sockets, link } = rig((_hostId, secret) => secret === OTHER_SECRET);
    expect(link.endpoint("chrome-a")).toBeUndefined();
    const pair = new WebSocketPair();
    sockets.acceptWebSocket(pair[1]);
    const browser = new Browser(pair[0]);
    browser.send(admit("chrome-a"));
    expect((await browser.closed).code).toBe(1008);
    expect(link.endpoint("chrome-a")).toBeUndefined();
  });

  it("sends box_open when the bridge connects, carries the box's hello and the bridge's calls through, and hands results back verbatim", async () => {
    const { sockets, link, bridge } = rig();
    const browser = await connectedTo(sockets);
    expect(link.endpoint("chrome-a")?.start).toBe(START);
    // Nothing is sent to the browser until a bridge opens the box.
    expect(browser.frames).toEqual([]);
    const seen = extension(browser);
    const answer = await bridge.browser(task()).call({ op: "observe", args: {} }, { signal: RUN });
    expect(answer).toEqual({ outcome: "done", text: "ran observe" });
    expect(seen.runs).toEqual(["health", "observe"]);
    expect(seen.received[0]).toEqual({ type: "welcome", minor: 0 });
    expect(bridge.health).toEqual({ start: START, chrome: "155.0", sandbox: false, logins: false });
  });

  it("closes the bridge's socket with 1001 when the browser's connection closes, so the bridge sees the box go and a later call finds none", async () => {
    const { sockets, link, bridge } = rig();
    const browser = await connectedTo(sockets);
    const seen = extension(browser);
    await bridge.browser(task()).call({ op: "observe", args: {} }, { signal: RUN });
    expect(seen.runs).toEqual(["health", "observe"]);
    sockets.all[0]?.socket.close(1000);
    await vi.waitFor(() => expect(link.endpoint("chrome-a")).toBeUndefined(), { timeout: WAIT_MS });
    await expect(bridge.browser(task()).call({ op: "observe", args: {} }, { signal: RUN })).rejects.toMatchObject({ error: { code: "browser_unreachable" } });
    expect(sockets.lost).toEqual(["chrome-a"]);
    expect(sockets.remaining).toEqual([false]);
  });

  it("tells the browser box_close with the bridge's code, and the new socket box_open, when the bridge takes a new connection", async () => {
    const { sockets, bridge, link } = rig();
    const browser = await connectedTo(sockets);
    const seen: string[] = [];
    browser.send('{"v":1,"type":"pong"}');
    const first = link.endpoint("chrome-a")?.upgrade();
    const response = await first;
    expect(response?.status).toBe(101);
    const bridgeSide = response?.webSocket;
    bridgeSide?.accept();
    await browser.waitFor(1);
    seen.push(...browser.types());
    bridgeSide?.close(1008);
    await browser.waitFor(2);
    seen.push(...browser.types().slice(1));
    expect(seen).toEqual(["box_open", "box_close"]);
    expect(JSON.parse(browser.frames[1] ?? "{}")).toEqual({ v: 1, type: "box_close", code: 1008 });
    expect(bridge.health).toBeUndefined();
  });

  it("pumps the browser's text to the bridge's socket and the bridge's text to the browser, drops what comes with no box open, and closes a binary or oversize message", async () => {
    const { sockets, link } = rig();
    const browser = await connectedTo(sockets);
    // No bridge socket open: a frame from the browser is dropped.
    browser.send('{"v":1,"type":"pong"}');
    await new Promise((resolve) => setTimeout(resolve, 100));
    const response = await link.endpoint("chrome-a")?.upgrade();
    const bridgeSide = response?.webSocket;
    const got: string[] = [];
    bridgeSide?.accept();
    bridgeSide?.addEventListener("message", (event) => void got.push(String(event.data)));
    await browser.waitFor(1);
    expect(browser.types()).toEqual(["box_open"]);
    browser.send('{"v":1,"type":"ping"}');
    await vi.waitFor(() => expect(got).toEqual(['{"v":1,"type":"ping"}']), { timeout: WAIT_MS });
    bridgeSide?.send('{"v":1,"type":"pong"}');
    await browser.waitFor(2);
    expect(browser.frames[1]).toBe('{"v":1,"type":"pong"}');
    browser.send("y".repeat(131_073));
    expect((await browser.closed).code).toBe(1009);
    await vi.waitFor(() => expect(link.endpoint("chrome-a")).toBeUndefined(), { timeout: WAIT_MS });
  });

  it("lists the connected links the most recently connected first, the order a task's Chrome is chosen by when nothing else decides", async () => {
    let clock = 1_000;
    const { sockets, link } = rig(() => true, { now: () => clock });
    await connectedTo(sockets, "chrome-a", START);
    clock += 5_000;
    await connectedTo(sockets, "chrome-b", OTHER_START);
    expect(link.connectedHosts()).toEqual(["chrome-b", "chrome-a"]);
  });

  it("tells the object which host's connection went, so one link's going is not another's", async () => {
    const { sockets, link } = rig();
    const first = await connectedTo(sockets, "chrome-a", START);
    await connectedTo(sockets, "chrome-b", OTHER_START);
    expect([...link.connectedHosts()].sort()).toEqual(["chrome-a", "chrome-b"]);
    sockets.all.find((each) => (each.kept as { hostId?: string }).hostId === "chrome-b")?.socket.close(1000);
    await vi.waitFor(() => expect(sockets.lost).toEqual(["chrome-b"]), { timeout: WAIT_MS });
    expect(sockets.remaining).toEqual([false]);
    // The other link still stands.
    expect(link.connected("chrome-a")).toBe(true);
    expect(first.types()).toEqual([]);
  });

  it("closes every connection of an unlinked host, the bridge's socket on it first, and tells the object the host is lost", async () => {
    const { sockets, link } = rig();
    const browser = await connectedTo(sockets, "chrome-a", START);
    const response = await link.endpoint("chrome-a")?.upgrade();
    response?.webSocket?.accept();
    await browser.waitFor(1);
    link.closeHost("chrome-b", 1000);
    expect(link.connected("chrome-a")).toBe(true);
    link.closeHost("chrome-a", 1000);
    expect((await browser.closed).code).toBe(1000);
    expect(link.connected("chrome-a")).toBe(false);
    expect(browser.types()).toEqual(["box_open"]);
    expect(sockets.lost).toEqual(["chrome-a"]);
  });

  it("replaces the older connection of a host once it has stood a while: the bridge's socket on it closes, it is told to stay out for good, and the newer one is the endpoint", async () => {
    let clock = 1_000;
    const { sockets, link } = rig(() => true, { now: () => clock, replaceAfterMs: 30_000 });
    const older = await connectedTo(sockets, "chrome-a", START);
    const response = await link.endpoint("chrome-a")?.upgrade();
    response?.webSocket?.accept();
    await older.waitFor(1);
    clock += 31_000;
    const newer = await connectedTo(sockets, "chrome-a", OTHER_START);
    await vi.waitFor(() => expect(link.endpoint("chrome-a")?.start).toBe(OTHER_START), { timeout: WAIT_MS });
    expect((await older.closed).code).toBe(4001);
    expect(newer.frames).toEqual([]);
    expect(sockets.lost).toEqual([]);
  });

  it("refuses a second connection of a host whose first is young, for good, and leaves the first its bridge and its place; two browsers never take it from each other", async () => {
    let clock = 1_000;
    const { sockets, link } = rig(() => true, { now: () => clock, replaceAfterMs: 30_000 });
    const first = await connectedTo(sockets, "chrome-a", START);
    const response = await link.endpoint("chrome-a")?.upgrade();
    response?.webSocket?.accept();
    await first.waitFor(1);
    clock += 5_000;
    const pair = new WebSocketPair();
    sockets.acceptWebSocket(pair[1]);
    const second = new Browser(pair[0]);
    second.send(admit("chrome-a", SECRET, OTHER_START));
    expect((await second.closed).code).toBe(4001);
    expect(link.endpoint("chrome-a")?.start).toBe(START);
    expect(first.types()).toEqual(["box_open"]);
    // Its retry once the first has stood long enough does replace it, once.
    clock += 30_000;
    const third = await connectedTo(sockets, "chrome-a", OTHER_START);
    expect((await first.closed).code).toBe(4001);
    await vi.waitFor(() => expect(link.endpoint("chrome-a")?.start).toBe(OTHER_START), { timeout: WAIT_MS });
    // The one it replaced, retrying at once, is now the young one's newcomer and stays out.
    const pair2 = new WebSocketPair();
    sockets.acceptWebSocket(pair2[1]);
    const back = new Browser(pair2[0]);
    back.send(admit("chrome-a", SECRET, START));
    expect((await back.closed).code).toBe(4001);
    expect(third.frames).toEqual([]);
  });

  it("serves only the link asked for: another connected link is never the endpoint, and none is for no link named", async () => {
    const { sockets, link } = rig();
    await connectedTo(sockets, "chrome-a", START);
    await connectedTo(sockets, "chrome-b", OTHER_START);
    expect([...link.connectedHosts()].sort()).toEqual(["chrome-a", "chrome-b"]);
    expect(link.endpoint("chrome-a")?.start).toBe(START);
    expect(link.endpoint("chrome-b")?.start).toBe(OTHER_START);
    expect(link.endpoint("chrome-c")).toBeUndefined();
    expect(link.endpoint()).toBeUndefined();
    expect(link.connected()).toBe(false);
    expect(link.connected("chrome-b")).toBe(true);
  });
});

// A browser the object counts as online whose socket went stale: admitted, never closed, and silent when the bridge opens the box.
describe("a link that is online but answers nothing", () => {
  function staleRig(): ReturnType<typeof rig> & { readonly stale: BoxBridge; readonly logged: string[] } {
    const base = rig(() => true, { replaceAfterMs: 0 });
    const logged: string[] = [];
    const link = new MacLink({
      ctx: base.sockets,
      admit: async () => true,
      lost: (hostId, remaining) => {
        base.sockets.lost.push(hostId);
        base.sockets.remaining.push(remaining);
      },
      now: () => Date.now(),
      replaceAfterMs: 0,
      refreshWaitMs: 2_000,
      log: (event, fields) => void logged.push(`${event}:${String(fields?.result)}`),
    });
    base.sockets.link = link;
    const stale = new BoxBridge({
      port: {
        endpoint: () => link.endpoint("chrome-a"),
        refresh: (signal) => link.refreshLink("chrome-a", signal),
      },
      kv: memoryKv(),
      policy: { ...BOX_HOSTS, keyPrefix: "chrome." },
      keysHeld: () => true,
      helloMs: 150,
      unreachable: () => chromeUnreachable("Bison"),
      log: () => undefined,
    });
    return { ...base, link, stale, logged };
  }

  it("lets the stale connection go as a lost one (the browser is offline until it is back), and goes on over the fresh connection the extension makes", async () => {
    const { sockets, link, stale, logged } = staleRig();
    const first = await connectedTo(sockets);
    // The extension comes back as soon as its stale connection is closed, as it does after a close it didn't ask for.
    const back = first.closed.then(async (closedAs) => {
      const next = await connectedTo(sockets);
      return { ending: closedAs, seen: extension(next) };
    });
    const answer = await stale.browser(task()).call({ op: "observe", args: {} }, { signal: RUN });
    expect(answer).toEqual({ outcome: "done", text: "ran observe" });
    const { ending, seen } = await back;
    expect(ending.code).toBe(1013);
    expect(seen.runs).toEqual(["health", "observe"]);
    expect(sockets.lost).toEqual(["chrome-a"]);
    expect(sockets.remaining).toEqual([false]);
    expect(link.connected("chrome-a")).toBe(true);
    expect(logged).toContain("box.link:stale");
  });

  it("is offline for the object once the connection didn't answer and nothing came back, and the call fails as Chrome on that computer not answering", async () => {
    const { sockets, link, stale } = staleRig();
    await connectedTo(sockets);
    expect(link.connected("chrome-a")).toBe(true);
    await expect(stale.browser(task()).call({ op: "observe", args: {} }, { signal: RUN })).rejects.toMatchObject({
      error: { code: "chrome_unreachable", message: "Chrome on Bison didn't answer, so nothing more was done." },
    });
    // What presence counts as connected and what routing finds agree again: neither lists the stale socket.
    expect(link.connected("chrome-a")).toBe(false);
    expect(link.connectedHosts()).toEqual([]);
    expect(sockets.lost).toEqual(["chrome-a"]);
  });

  it("refreshes nothing for a link that was never named, and waits only until the signal ends", async () => {
    const { link } = staleRig();
    await link.refreshLink(undefined, RUN);
    const started = Date.now();
    await link.refreshLink("chrome-a", AbortSignal.timeout(100));
    expect(Date.now() - started).toBeLessThan(1_500);
  });
});
