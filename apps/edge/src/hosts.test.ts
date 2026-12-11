// Device hosts end to end in a dev user's Sylo: a fake host's connection beside the person's clients, the calls a turn or a task sends it through
// `sylo hands` (the tests' own commands), and what the person's devices hear meanwhile.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { ASKING_LABEL, WAITING_FOR_MAC_LABEL } from "@sylo/loop/hosts";
import { type ScriptedModel, scriptedModel, splitModel, textOf } from "@sylo/loop/testing";
import { APPS_MINOR } from "@sylo/protocol/client/apps";
import { decodeToHostFrame, encodeHostFrame } from "@sylo/protocol/client/codec";
import {
  CLOUD_HOST_MINOR,
  HOST_MACHINE_MINOR,
  HOST_UNIT_MINOR,
  type HostCallFrame,
  type HostFrame,
  type ServerFrame,
  type ToHostFrame,
} from "@sylo/protocol/client/frames";
import { deviceHostOps } from "@sylo/protocol/host/ops";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ROLE_HEADER, USER_ID_HEADER } from "./connect.ts";
import { HOST_SILENT_MS, HOST_TAG, HostBridge, MAX_HOST_FRAMES_PER_MINUTE } from "./hosts.ts";
import { InOrder } from "./in-order.ts";
import worker, { type EdgeEnv } from "./main.ts";
import {
  dropHost,
  hostDetailsOf,
  hostIdOf,
  minorOf,
  phaseOf,
  roleOf,
  setAccepted,
  setAwaitingSync,
  setHost,
  setHostDetails,
  setPhase,
  syncAfterOf,
} from "./sockets.ts";
import { SERVER_MINOR, SERVER_VERSION, syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Turns and tasks call scripted models, and their command line has `sylo hands` beside the catalogue.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));
vi.mock("./cli/catalog.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./cli/catalog.ts")>();
  const { CommandLine } = await import("@sylo/cli/command-line");
  const { syloNamespaces } = await import("@sylo/cli/catalog");
  const { HANDS_PROBE } = await import("@sylo/loop/testing");
  return { ...actual, offersTestActions: () => true, commandLineFor: () => CommandLine.build([...syloNamespaces({ testActions: true }), HANDS_PROBE]) };
});

// biome-ignore lint/security/noSecrets: a run id, the tests' own.
const CODE_RUN = "r0123456789abcdef";
const WAIT_MS = 20_000;
const TEST_MS = 40_000;
const SECRET = "s".repeat(43);
const OTHER_SECRET = "t".repeat(43);
/** How a Windows PC's host opens: its platform, said on a connection that said the capability. */
const WINDOWS_PC = { platform: "windows", caps: ["windows_host"], label: "Den PC", minor: SERVER_MINOR } as const;
const QUEUED_PING = '{ "v": 1, "type": "ping" }';
/** The version a host's connection's errors name: the highest minor your Sylo speaks to a host. */
const HOST_VERSION = `1.${HOST_UNIT_MINOR}`;

afterEach(() => {
  vi.restoreAllMocks();
});

/** A device host's connection, reading every frame through the codec as a real host would. */
class Host {
  readonly #socket: WebSocket;
  readonly frames: ToHostFrame[] = [];
  readonly closed: Promise<CloseEvent>;

  constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener("message", (event) => {
      const decoded = decodeToHostFrame(typeof event.data === "string" ? event.data : new Uint8Array(event.data));
      if (!decoded.ok) {
        throw new Error(`the host refused a server frame: ${decoded.code}`);
      }
      this.frames.push(decoded.frame);
    });
    this.closed = new Promise((resolve) => socket.addEventListener("close", resolve, { once: true }));
    socket.accept();
  }

  send(...frames: HostFrame[]): void {
    for (const frame of frames) {
      this.#socket.send(encodeHostFrame(frame));
    }
  }

  sendText(text: string): void {
    this.#socket.send(text);
  }

  close(): void {
    this.#socket.close(1000);
  }

  /** Says hello and links or reconnects as `hostId`, returning what it got before its pong. */
  async open(
    hostId: string,
    options: {
      secret?: string;
      label?: string;
      ops?: readonly string[];
      state?: "ready" | "paused";
      minor?: number;
      machine?: string;
      platform?: "macos" | "windows";
      caps?: readonly string[];
    } = {},
  ): Promise<ToHostFrame[]> {
    this.send(
      { type: "hello", minor: options.minor ?? 1, afterSeq: 0, client: "sylo-mac/0.1.0", ...(options.caps === undefined ? {} : { caps: [...options.caps] }) },
      {
        type: "host_hello",
        hostId,
        secret: options.secret ?? SECRET,
        platform: options.platform ?? "macos",
        label: options.label ?? "Kitchen Mac",
        app: "sylo-mac/0.1.0",
        ops: [...(options.ops ?? deviceHostOps)],
        state: options.state ?? "ready",
        ...(options.machine === undefined ? {} : { machine: options.machine }),
      },
    );
    return this.drain();
  }

  /** Every frame sent before a queued ping's pong. */
  async drain(): Promise<ToHostFrame[]> {
    const from = this.frames.length;
    this.sendText(QUEUED_PING);
    await vi.waitFor(() => expect(this.frames.slice(from).some((frame) => frame.type === "pong")).toBe(true), { timeout: WAIT_MS });
    const pong = this.frames.findIndex((frame, index) => index >= from && frame.type === "pong");
    return this.frames.slice(from, pong);
  }

  async call(index = 0): Promise<HostCallFrame> {
    return vi.waitFor(
      () => {
        const call = this.frames.filter((frame): frame is HostCallFrame => frame.type === "host_call")[index];
        if (call === undefined) {
          throw new Error("no call yet");
        }
        return call;
      },
      { timeout: WAIT_MS },
    );
  }

  calls(): HostCallFrame[] {
    return this.frames.filter((frame): frame is HostCallFrame => frame.type === "host_call");
  }
}

async function connectHost(userId: string): Promise<Host> {
  const response = await syloStub(env, userId).fetch("https://sylo.invalid/connect", {
    headers: { upgrade: "websocket", [USER_ID_HEADER]: userId, [ROLE_HEADER]: "host" },
  });
  expect(response.headers.get("sec-websocket-protocol")).toBe("sylo.host");
  if (response.webSocket === null) {
    throw new Error(`no WebSocket: ${response.status}`);
  }
  return new Host(response.webSocket);
}

/** A client of minor 1, which hears about hosts, with its sync. */
async function client(userId: string): Promise<{ readonly device: Device; readonly sync: ServerFrame[] }> {
  const device = await connect(userId);
  device.send({ type: "hello", minor: 1, afterSeq: 0, client: "test/1.0" });
  return { device, sync: await device.drain() };
}

/** Each `hosts` a client heard, in order: the hosts' ids. */
function listedHosts(device: Device): string[][] {
  return arrived(device).flatMap((frame) => (frame.type === "hosts" ? [frame.hosts.map((host) => host.hostId)] : []));
}

function arrived(device: Device): ServerFrame[] {
  return device.arrivals.map(({ frame }) => frame);
}

function said(device: Device): string[] {
  return arrived(device).flatMap((frame) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
}

/** What the conversation's model read last on its `call`th call: the result of its last command. */
function lastRead(scripted: ScriptedModel, call: number): string {
  return textOf(scripted.calls[call]?.messages.at(-1));
}

function use(scripted: ScriptedModel): ScriptedModel {
  model.streamFn = scripted.streamFn;
  return scripted;
}

describe("a device host's connection", () => {
  it("is answered as a host's, gets no sync, and links with host_hello: every client of minor 1 hears of it", async () => {
    const { device, sync } = await client("host-links");
    expect(sync.at(-1)).toEqual({ type: "hosts", hosts: [] });
    const host = await connectHost("host-links");
    expect(await host.open("mac-a")).toEqual([{ type: "welcome", minor: 1, latestSeq: 0 }]);
    const { frame } = await device.until((each) => each.type === "hosts" && each.hosts.length === 1);
    expect(frame).toEqual({
      type: "hosts",
      hosts: [{ hostId: "mac-a", platform: "macos", state: "ready", since: expect.any(Number), linkedAt: expect.any(Number), label: "Kitchen Mac" }],
    });
    const later = await client("host-links");
    expect(later.sync.at(-1)).toEqual(frame);
    const newest = await connect("host-links");
    expect((await newest.open(0, 2)).at(-1)).toEqual(frame);
    // A client of minor 0 hears nothing of hosts.
    const older = await connect("host-links");
    expect((await older.open()).map((each) => each.type)).toEqual(["welcome", "presence"]);
  });

  it("lists the computer a host says it runs on to clients of minor 84 or more only, and keeps it while the host is offline (rules 825 and 826)", async () => {
    const userId = "host-machine";
    const current = await connect(userId);
    current.send({ type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "test/1.0" });
    await current.drain();
    const host = await connectHost(userId);
    await host.open("mac-a", { minor: SERVER_MINOR, machine: "machine-1" });
    const listed = await current.until((each) => each.type === "hosts" && each.hosts[0]?.state === "ready");
    expect(listed.frame).toMatchObject({ hosts: [{ hostId: "mac-a", machine: "machine-1" }] });
    // A client below the minor is told the host as it always was.
    const older = await connect(userId);
    older.send({ type: "hello", minor: HOST_MACHINE_MINOR - 1, afterSeq: 0, client: "test/1.0" });
    const sync = await older.drain();
    const old = sync.find((each) => each.type === "hosts");
    expect(old).toEqual({
      type: "hosts",
      hosts: [{ hostId: "mac-a", platform: "macos", state: "ready", since: expect.any(Number), linkedAt: expect.any(Number), label: "Kitchen Mac" }],
    });
    host.close();
    const offline = await current.until((each) => each.type === "hosts" && each.hosts[0]?.state === "offline");
    expect(offline.frame).toMatchObject({ hosts: [{ hostId: "mac-a", state: "offline", machine: "machine-1" }] });
    expect(JSON.stringify(offline.frame)).not.toContain("Kitchen");
    // A host reports a different computer: the latest word is listed.
    const again = await connectHost(userId);
    await again.open("mac-a", { minor: SERVER_MINOR, machine: "machine-2" });
    await current.until((each) => each.type === "hosts" && each.hosts[0]?.state === "ready" && each.hosts[0]?.machine === "machine-2");
  });

  it("names the capability back to a host that said host_readiness, and lists its Remote word while the connection is open", async () => {
    const userId = "host-readiness";
    const current = await connect(userId);
    current.send({ type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "test/1.0", caps: ["remote_readiness"] });
    await current.drain();
    const host = await connectHost(userId);
    expect(await host.open("mac-a", { minor: 1, caps: ["host_readiness"] })).toEqual([{ type: "welcome", minor: 1, latestSeq: 0, caps: ["host_readiness"] }]);
    host.send({ type: "host_status", state: "ready", remote: { state: "limit", until: "2026-11-13T15:00:00.000Z" } });
    const listed = await current.until((each) => each.type === "hosts" && each.hosts[0]?.remote !== undefined);
    expect(listed.frame).toMatchObject({ hosts: [{ hostId: "mac-a", remote: { state: "limit", until: "2026-11-13T15:00:00.000Z" } }] });
  });

  it("keeps asleep with the link after the connection closes, and drops the Remote word with it", async () => {
    const userId = "host-asleep";
    const current = await connect(userId);
    current.send({ type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "test/1.0", caps: ["remote_readiness"] });
    await current.drain();
    const host = await connectHost(userId);
    await host.open("mac-a", { minor: 1, caps: ["host_readiness"] });
    host.send({ type: "host_status", state: "ready", remote: { state: "ready" } });
    await current.until((each) => each.type === "hosts" && each.hosts[0]?.remote !== undefined);
    // The will-sleep notice, then the link drops.
    host.send({ type: "host_status", state: "ready", away: "asleep" });
    host.close();
    const offline = await current.until((each) => each.type === "hosts" && each.hosts[0]?.state === "offline");
    expect(offline.frame).toMatchObject({ hosts: [{ hostId: "mac-a", state: "offline", away: "asleep" }] });
    expect(JSON.stringify(offline.frame)).not.toContain("remote");
    // The link keeps the content-free sleep word; the Remote word was never stored.
    const stored = await runInDurableObject(syloStub(env, userId), (_instance, state) => JSON.stringify([...state.storage.kv.list()]));
    expect(stored).toContain("asleep");
    expect(stored).not.toContain("remote");
    // Its next connection clears the sleep word.
    const again = await connectHost(userId);
    await again.open("mac-a", { minor: 1, caps: ["host_readiness"] });
    const ready = await current.until((each) => each.type === "hosts" && each.hosts[0]?.state === "ready");
    expect(JSON.stringify(ready.frame)).not.toContain("away");
  });

  it("drops remote and away from hosts for a connection that did not say remote_readiness", async () => {
    const userId = "host-readiness-lowered";
    const host = await connectHost(userId);
    await host.open("mac-a", { minor: 1, caps: ["host_readiness"] });
    host.send({ type: "host_status", state: "ready", remote: { state: "ready" } });
    host.send({ type: "host_status", state: "ready", away: "asleep" });
    host.close();
    const bare = await connect(userId);
    bare.send({ type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "test/1.0" });
    const sync = await bare.drain();
    const hosts = sync.find((each) => each.type === "hosts");
    expect(hosts).toBeDefined();
    expect(JSON.stringify(hosts)).not.toContain("remote");
    expect(JSON.stringify(hosts)).not.toContain("away");
  });

  it("refuses a host_hello that names a machine on a connection below minor 84, and one whose machine is not an id, closing with 1002", async () => {
    const userId = "host-machine-refused";
    const hello = async (hostId: string, minor: number, machine: string): Promise<Host> => {
      const host = await connectHost(userId);
      host.send({ type: "hello", minor, afterSeq: 0, client: "sylo-mac/0.1.0" });
      host.sendText(
        JSON.stringify({
          v: 1,
          type: "host_hello",
          hostId,
          secret: SECRET,
          platform: "macos",
          label: "Kitchen Mac",
          app: "x/1",
          ops: [],
          state: "ready",
          machine,
        }),
      );
      return host;
    };
    expect((await (await hello("mac-a", HOST_MACHINE_MINOR - 1, "m-1")).closed).code).toBe(1002);
    expect((await (await hello("mac-b", SERVER_MINOR, "not an id")).closed).code).toBe(1002);
    // The same hello at minor 84 with an id is taken: the refusals above are the machine's, not the frame's.
    const taken = await hello("mac-c", SERVER_MINOR, "m-1");
    await taken.drain();
    const { device } = await client(userId);
    expect(listedHosts(device).flat()).toEqual(["mac-c"]);
  });

  it("refuses the platform cloud on the edge's connection: the box's code host is reached only by your Sylo itself (rules 887 and 888)", async () => {
    const userId = "host-cloud-refused";
    const hello = async (minor: number): Promise<Host> => {
      const host = await connectHost(userId);
      host.send({ type: "hello", minor, afterSeq: 0, client: "sylo-box/0.1.0" });
      host.sendText(
        JSON.stringify({
          v: 1,
          type: "host_hello",
          hostId: "box-a",
          secret: SECRET,
          platform: "cloud",
          label: "Your Sylo's computer",
          app: "sylo-box/0.1.0",
          ops: ["code_status"],
          state: "ready",
        }),
      );
      return host;
    };
    expect((await (await hello(SERVER_MINOR)).closed).code).toBe(1008);
    // Below the minor that names it, the platform isn't one the connection defines.
    expect((await (await hello(CLOUD_HOST_MINOR - 1)).closed).code).toBe(1002);
    const { sync } = await client(userId);
    expect(sync.at(-1)).toEqual({ type: "hosts", hosts: [] });
  });

  it("gets nothing of the conversation: no replay, message, presence, thread or other fan-out", async () => {
    const { device } = await client("host-hears-nothing");
    device.send({ type: "send", clientMessageId: "one", text: "Before the host" });
    await device.until((frame) => frame.type === "message");
    const host = await connectHost("host-hears-nothing");
    await host.open("mac-a");
    const newest = await connect("host-hears-nothing");
    await newest.open(0, 2);
    device.send({ type: "send", clientMessageId: "two", text: "After the host" }, { type: "profile", name: "Pip", character: "hedgehog" });
    newest.send({ type: "thread_set", thread: "side-1", title: "Groceries", pinned: true });
    await device.until((frame) => frame.type === "profile");
    await newest.until((frame) => frame.type === "thread");
    expect(await host.drain()).toEqual([]);
    expect(host.frames.map((frame) => frame.type)).toEqual(["welcome", "pong", "pong"]);
    // A client of minor 1 hears of hosts but not of threads.
    expect(arrived(device).some((frame) => frame.type === "thread")).toBe(false);
  });

  it("refuses host frames from a client, and client frames from a host", async () => {
    const { device } = await client("host-roles");
    device.sendText(encodeHostFrame({ type: "host_result", callId: "call-1", outcome: "done", text: "Made up" }));
    expect(await device.drain()).toEqual([{ type: "error", code: "unknown_frame", version: SERVER_VERSION }]);
    const host = await connectHost("host-roles");
    await host.open("mac-a");
    host.sendText('{"v":1,"type":"send","clientMessageId":"msg-1","text":"Hi"}');
    expect(await host.drain()).toEqual([{ type: "error", code: "unknown_frame", version: HOST_VERSION, clientMessageId: "msg-1" }]);
  });

  it("refuses a host's hello of minor 0, and anything but host_hello before it, closing with 1002", async () => {
    const old = await connectHost("host-hello-rules");
    old.send({ type: "hello", minor: 0, afterSeq: 0 });
    expect((await old.closed).code).toBe(1002);
    expect(old.frames).toEqual([{ type: "error", code: "invalid_frame", version: HOST_VERSION }]);
    const early = await connectHost("host-hello-rules");
    early.send({ type: "hello", minor: 1, afterSeq: 0 }, { type: "host_status", state: "ready" });
    expect((await early.closed).code).toBe(1002);
    expect(early.frames).toEqual([
      { type: "welcome", minor: 1, latestSeq: 0 },
      { type: "error", code: "hello_required", version: HOST_VERSION },
    ]);
  });

  it("tells a host of minor 10 or more the highest minor your Sylo speaks, and one of an older minor nothing new", async () => {
    const newer = await connectHost("host-minors");
    // A host's connection speaks up to the host's own minor, past a client's (rule 972).
    newer.send({ type: "hello", minor: HOST_UNIT_MINOR + 1, afterSeq: 0 }, { type: "host_status", state: "ready" });
    expect((await newer.closed).code).toBe(1002);
    expect(newer.frames[0]).toEqual({ type: "welcome", minor: HOST_UNIT_MINOR, latestSeq: 0, serverMinor: HOST_UNIT_MINOR });
    const older = await connectHost("host-minors");
    older.send({ type: "hello", minor: 9, afterSeq: 0 }, { type: "host_status", state: "ready" });
    expect((await older.closed).code).toBe(1002);
    expect(older.frames[0]).toEqual({ type: "welcome", minor: 9, latestSeq: 0 });
  });

  it("closes a host with the wrong secret with 1008, and a newer connection replaces an older with 1000", async () => {
    const first = await connectHost("host-identity");
    await first.open("mac-a");
    const impostor = await connectHost("host-identity");
    impostor.send({ type: "hello", minor: 1, afterSeq: 0 });
    impostor.send({ type: "host_hello", hostId: "mac-a", secret: OTHER_SECRET, platform: "macos", label: "Evil Mac", app: "x/1", ops: [], state: "ready" });
    expect((await impostor.closed).code).toBe(1008);
    const second = await connectHost("host-identity");
    await second.open("mac-a");
    expect((await first.closed).code).toBe(1000);
    const { sync } = await client("host-identity");
    expect(sync.at(-1)).toEqual({ type: "hosts", hosts: [expect.objectContaining({ hostId: "mac-a", state: "ready", label: "Kitchen Mac" })] });
  });

  it("keeps a host that sends 12,000 frames in a minute connected and answered, past the old 600 and the 10,000 that followed", {
    timeout: TEST_MS,
  }, async () => {
    const host = await connectHost("host-floods");
    await host.open("mac-a");
    let closed = false;
    void host.closed.then(() => {
      closed = true;
    });
    for (let n = 0; n < 6_000; n++) {
      host.sendText(QUEUED_PING);
      host.sendText('{"v":1,"type":"host_bogus"}');
    }
    host.send({ type: "host_status", state: "ready" });
    await host.drain();
    expect(closed).toBe(false);
    expect(MAX_HOST_FRAMES_PER_MINUTE).toBeGreaterThan(12_000);
  });

  it("forgets a host a client unlinks: it's closed with 1000 and listed no more, and its id is refused from then on", async () => {
    const { device } = await client("host-forgotten");
    const host = await connectHost("host-forgotten");
    await host.open("mac-a");
    device.send({ type: "forget_host", hostId: "mac-a" });
    expect((await host.closed).code).toBe(1000);
    await vi.waitFor(() => expect(listedHosts(device).at(-1)).toEqual([]), { timeout: WAIT_MS });
    expect(listedHosts(device).some((hosts) => hosts.length === 1)).toBe(true);
    const again = await connectHost("host-forgotten");
    again.send({ type: "hello", minor: 1, afterSeq: 0 });
    again.send({ type: "host_hello", hostId: "mac-a", secret: SECRET, platform: "macos", label: "Kitchen Mac", app: "x/1", ops: [], state: "ready" });
    expect((await again.closed).code).toBe(1008);
    const kept = await runInDurableObject(syloStub(env, "host-forgotten"), (_instance, state) =>
      [...state.storage.kv.list()].map(([key, value]) => [key, value]),
    );
    expect(JSON.stringify(kept)).not.toContain(SECRET);
    expect(JSON.stringify(kept)).not.toContain("Kitchen");
  });

  it("pauses a host from any client: at once while it's online, and as it next connects when it isn't", async () => {
    const { device } = await client("host-paused");
    const host = await connectHost("host-paused");
    await host.open("mac-a");
    device.send({ type: "pause_host", hostId: "mac-a" });
    await vi.waitFor(() => expect(host.frames.at(-1)).toEqual({ type: "host_pause" }), { timeout: WAIT_MS });
    host.close();
    await device.until((frame) => frame.type === "hosts" && frame.hosts[0]?.state === "offline");
    device.send({ type: "pause_host", hostId: "mac-a" });
    await device.drain();
    const back = await connectHost("host-paused");
    expect(await back.open("mac-a")).toEqual([{ type: "welcome", minor: 1, latestSeq: 0 }, { type: "host_pause" }]);
  });

  it("counts a host that stopped sending with no close frame as gone: offline to a device that connects, and its connection let go", async () => {
    const userId = "host-silent";
    const host = await connectHost(userId);
    await host.open("mac-a");
    const real = Date.now();
    // it sent a frame of its own a minute on, so two minutes after the start it has been quiet for one: still there
    const now = vi.spyOn(Date, "now").mockReturnValue(real + 60_000);
    host.sendText(QUEUED_PING);
    await vi.waitFor(async () => expect((await runInDurableObject(syloStub(env, userId), (_i, state) => state.getWebSockets(HOST_TAG).length)) > 0).toBe(true));
    now.mockReturnValue(real + 120_000);
    const near = await connect(userId);
    near.send({ type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "test/1.0" });
    expect((await near.drain()).find((each) => each.type === "hosts")).toMatchObject({ hosts: [{ hostId: "mac-a", state: "ready" }] });
    // then nothing for longer than HOST_SILENT_MS: no close came, the edge says so itself
    now.mockReturnValue(real + 60_000 + HOST_SILENT_MS + 1000);
    const device = await connect(userId);
    device.send({ type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "test/1.0" });
    expect((await device.drain()).find((each) => each.type === "hosts")).toMatchObject({ hosts: [{ hostId: "mac-a", state: "offline" }] });
    expect((await host.closed).code).toBe(1001);
  });

  it("keeps what an open host's connection said across hibernation, its name too, with its connection and never in storage", async () => {
    const host = await connectHost("host-hibernates");
    await host.open("mac-a", { ops: ["notes_search", "notes_add"] });
    const woken = await runInDurableObject(syloStub(env, "host-hibernates"), (_instance, state) => {
      const [socket] = state.getWebSockets(HOST_TAG);
      const bridge = new HostBridge(state, { minor: 2, keysHeld: () => true, changed: () => undefined, connected: () => undefined });
      return {
        attachment: socket === undefined ? undefined : { role: roleOf(socket), minor: minorOf(socket), phase: phaseOf(socket), hostId: hostIdOf(socket) },
        details: socket === undefined ? undefined : hostDetailsOf(socket),
        listed: bridge.hosts.listed(),
        stored: JSON.stringify([...state.storage.kv.list()]),
      };
    });
    expect(woken.attachment).toEqual({ role: "host", minor: 1, phase: "open", hostId: "mac-a" });
    expect(woken.details).toEqual({ state: "ready", ops: ["notes_search", "notes_add"], since: expect.any(Number), label: "Kitchen Mac" });
    expect(woken.listed).toEqual([
      { hostId: "mac-a", platform: "macos", state: "ready", since: expect.any(Number), linkedAt: expect.any(Number), label: "Kitchen Mac" },
    ]);
    expect(woken.stored).toContain("mac-a");
    expect(woken.stored).not.toContain("Kitchen");
  });

  it("takes a host's result after a coding report whose desk never answers, in time", async () => {
    const host = await connectHost("host-code-order");
    await host.open("mac-a", { minor: APPS_MINOR });
    const report = encodeHostFrame({ type: "host_code", run: CODE_RUN, event: "state", state: "working" });
    const result = encodeHostFrame({ type: "host_result", callId: "call-1", outcome: "done", text: "x" });
    const handled = await runInDurableObject(syloStub(env, "host-code-order"), async (_instance, state) => {
      const [socket] = state.getWebSockets(HOST_TAG);
      const heard: string[] = [];
      const bridge = new HostBridge(state, {
        minor: 2,
        keysHeld: () => true,
        changed: () => undefined,
        connected: () => undefined,
        code: (_hostId, each) => {
          heard.push(each.event);
          return new Promise<void>(() => undefined);
        },
      });
      if (socket === undefined) {
        return undefined;
      }
      const done = await Promise.race([
        Promise.all([bridge.receive(socket, report), bridge.receive(socket, report), bridge.receive(socket, result)]).then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2000)),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { done, heard };
    });
    // The second report waits behind the first, which never answers: only the first reached the desk.
    expect(handled).toEqual({ done: true, heard: ["state"] });
  });

  it("is refused where the deployment takes no hosts, before any token is read", async () => {
    const offer = "sylo, sylo.host, sylo.bearer.host-test-token-00000000000000000";
    const request = new Request("https://edge.example.com/connect", { headers: { upgrade: "websocket", "sec-websocket-protocol": offer } });
    const tokens = JSON.stringify({ "host-test-token-00000000000000000": "host-local" });
    for (const deployment of ["preview", "home", ""]) {
      const refused = await worker.fetch(request.clone(), { ...env, SYLO_ENV: deployment, DEV_TOKENS: tokens });
      expect(refused.status, deployment).toBe(403);
      expect(refused.webSocket).toBeNull();
    }
    for (const chrome of [
      request,
      new Request(request, { headers: { upgrade: "websocket", "sec-websocket-protocol": offer.replace("sylo.host", "sylo.host.chrome") } }),
    ]) {
      const refused = await worker.fetch(chrome.clone(), { ...env, SYLO_ENV: "preview", DEV_TOKENS: tokens });
      expect(refused.status).toBe(403);
    }
  });

  it("reaches no Sylo in production on a token alone that production does not take: a dev token, none, or a session token nobody signed", async () => {
    const production: EdgeEnv = { ...env, SYLO_ENV: "production", DEV_TOKENS: JSON.stringify({ "host-test-token-00000000000000000": "host-local" }) };
    const withDevToken = "sylo, sylo.host, sylo.bearer.host-test-token-00000000000000000";
    const offers = [
      withDevToken,
      "sylo, sylo.host",
      "sylo, sylo.host, sylo.bearer.v1.e30.AAAA",
      "sylo, sylo.host.chrome, sylo.bearer.host-test-token-00000000000000000",
    ];
    for (const offer of offers) {
      const request = new Request("https://edge.example.com/connect", { headers: { upgrade: "websocket", "sec-websocket-protocol": offer } });
      const refused = await worker.fetch(request, production);
      expect(refused.status, offer).toBe(401);
      expect(refused.webSocket).toBeNull();
    }
    const request = new Request("https://edge.example.com/connect", { headers: { upgrade: "websocket", "sec-websocket-protocol": withDevToken } });
    const local: EdgeEnv = { ...env, DEV_TOKENS: JSON.stringify({ "host-test-token-00000000000000000": "host-local" }) };
    const taken = await worker.fetch(request.clone(), local);
    expect(taken.status).toBe(101);
    expect(taken.headers.get("sec-websocket-protocol")).toBe("sylo.host");
    taken.webSocket?.accept();
    taken.webSocket?.close();
  });
});

describe("a turn's calls", () => {
  it("say so when no Mac is online, and go to the Mac that connected last when two are and none was chosen", { timeout: TEST_MS }, async () => {
    const scripted = use(
      scriptedModel([{ commands: ["sylo hands call --op notes_search"] }, { text: ["No Mac."] }, { commands: ["sylo hands call --op notes_search"] }]),
    );
    const { device } = await client("host-routing");
    device.send({ type: "send", clientMessageId: "ask", text: "Search my notes" });
    await device.until((frame) => frame.type === "message" && frame.text === "No Mac.", WAIT_MS);
    expect(lastRead(scripted, 1)).toContain("not_connected");
    const kitchen = await connectHost("host-routing");
    await kitchen.open("mac-a");
    // Past the millisecond the first Mac connected in, so "last" is one Mac.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const studio = await connectHost("host-routing");
    await studio.open("mac-b", { label: "Studio Mac", secret: OTHER_SECRET });
    device.send({ type: "send", clientMessageId: "again", text: "Search my notes again" });
    // No choice is asked of the person: the call goes to the Mac that connected last, and the first Mac is never called.
    expect(await studio.call(0)).toMatchObject({ op: "notes_search", origin: "turn" });
    expect(kitchen.calls()).toEqual([]);
  });

  it("go to the Mac one at a time, each answered by its result; a send with no grant comes back failed", { timeout: TEST_MS }, async () => {
    const scripted = use(scriptedModel([{ commands: ["sylo hands call --op notes_search", "sylo hands call --op mail_send"] }, { text: ["Done."] }]));
    const host = await connectHost("host-serial");
    await host.open("mac-a");
    const { device } = await client("host-serial");
    device.send({ type: "send", clientMessageId: "ask", text: "Find my note and email Ana" });
    const first = await host.call(0);
    expect(first).toMatchObject({ op: "notes_search", origin: "turn", work: expect.any(String), budgetMs: expect.any(Number) });
    expect(await host.drain()).toEqual([]);
    expect(host.calls()).toHaveLength(1);
    host.send({ type: "host_result", callId: first.callId, outcome: "done", text: "Lunch with Ana" });
    const second = await host.call(1);
    expect(second).toMatchObject({ op: "mail_send", work: first.work });
    host.send({ type: "host_result", callId: second.callId, outcome: "done", text: "Sent." });
    await device.until((frame) => frame.type === "message" && frame.text === "Done.", WAIT_MS);
    const results = (scripted.calls[1]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
    expect(results[0]).toContain('{"outcome":"done","text":"Lunch with Ana"}');
    expect(results[1]).toContain('{"outcome":"failed","code":"failed"}');
    // The calls of a turn are counted in memory only: nothing about them is written to storage.
    const stub = syloStub(env, "host-serial");
    expect(await runInDurableObject(stub, (_instance, state) => state.storage.kv.get("hostCallCounts"))).toBeUndefined();
  });

  it("are cancelled when the person stops the turn, and a result that comes after is dropped", { timeout: TEST_MS }, async () => {
    use(scriptedModel([{ commands: ["sylo hands call --op notes_add"] }, { text: ["Never said."] }]));
    const host = await connectHost("host-stopped");
    await host.open("mac-a");
    const { device } = await client("host-stopped");
    device.send({ type: "send", clientMessageId: "ask", text: "Add a note" });
    const call = await host.call();
    device.send({ type: "stop" });
    await vi.waitFor(() => expect(host.frames.at(-1)).toEqual({ type: "host_cancel", callId: call.callId, reason: "stopped" }), { timeout: WAIT_MS });
    host.send({ type: "host_result", callId: call.callId, outcome: "done", text: "Added.", grant: "policy" });
    expect(await host.drain()).toEqual([]);
    await device.until((frame) => frame.type === "presence" && frame.state === "idle", WAIT_MS);
    expect(said(device)).toEqual([]);
  });

  it("take a result the Mac sends again on its next connection", { timeout: TEST_MS }, async () => {
    use(scriptedModel([{ commands: ["sylo hands call --op notes_add"] }, { text: ["Added it."] }]));
    const host = await connectHost("host-reconnects");
    await host.open("mac-a");
    const { device } = await client("host-reconnects");
    device.send({ type: "send", clientMessageId: "ask", text: "Add a note" });
    const call = await host.call();
    host.close();
    await device.until((frame) => frame.type === "hosts" && frame.hosts[0]?.state === "offline", WAIT_MS);
    const back = await connectHost("host-reconnects");
    await back.open("mac-a");
    back.send({ type: "host_result", callId: call.callId, outcome: "done", text: "Added.", grant: "asked" });
    await device.until((frame) => frame.type === "message" && frame.text === "Added it.", WAIT_MS);
    expect(back.calls()).toEqual([]);
  });

  it("show the turn waiting for the person on their Mac while it asks, and the hosts list what it's working in", { timeout: TEST_MS }, async () => {
    use(scriptedModel([{ commands: ["sylo hands call --op notes_add"] }, { text: ["Added it."] }]));
    const host = await connectHost("host-asking");
    await host.open("mac-a");
    const { device } = await client("host-asking");
    device.send({ type: "send", clientMessageId: "ask", text: "Add a note" });
    const call = await host.call();
    await device.until((frame) => frame.type === "hosts" && frame.hosts[0]?.acting === "notes", WAIT_MS);
    host.send({ type: "host_event", callId: call.callId, event: "asking" });
    await device.until((frame) => frame.type === "presence" && frame.label === ASKING_LABEL, WAIT_MS);
    host.send(
      { type: "host_event", callId: call.callId, event: "answered" },
      { type: "host_result", callId: call.callId, outcome: "done", text: "Added.", grant: "asked" },
    );
    await device.until((frame) => frame.type === "message" && frame.text === "Added it.", WAIT_MS);
    const presences = arrived(device).flatMap((frame) =>
      frame.type === "presence" ? [`${frame.state}${frame.label === undefined ? "" : `: ${frame.label}`}`] : [],
    );
    expect(presences).toEqual(["idle", "thinking", `thinking: ${ASKING_LABEL}`, "thinking", "idle"]);
  });

  it("take a Mac's result while the conversation's frames wait in line for that very result", { timeout: TEST_MS }, async () => {
    const scripted = use(scriptedModel([{ commands: ["sylo hands call --op notes_search"] }, { text: ["Found it."] }]));
    const host = await connectHost("host-no-deadlock");
    await host.open("mac-a");
    const { device } = await client("host-no-deadlock");
    device.send({ type: "send", clientMessageId: "ask", text: "Find my note" });
    const call = await host.call();
    // From here the conversation's frames wait until the call has its answer, which the turn's next model call shows.
    const answered = vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: WAIT_MS });
    const run = InOrder.prototype.run;
    vi.spyOn(InOrder.prototype, "run").mockImplementation(function <T>(this: InOrder, task: () => Promise<T>): Promise<T> {
      return run.call<InOrder, [() => Promise<T>], Promise<T>>(this, async () => {
        await answered;
        return task();
      });
    });
    device.send({ type: "send", clientMessageId: "meanwhile", text: "Also, thanks" });
    host.send({ type: "host_result", callId: call.callId, outcome: "done", text: "Lunch with Ana" });
    await answered;
    await device.until((frame) => frame.type === "ack" && frame.clientMessageId === "meanwhile", WAIT_MS);
    await device.until((frame) => frame.type === "message" && frame.text === "Found it.", WAIT_MS);
    // What the person wrote meanwhile gets its own reply; the test ends once it has, so no later test's model answers it.
    await vi.waitFor(() => expect(said(device).at(-1)).toBe("Done."), { timeout: WAIT_MS });
  });

  it("log ops, codes and sizes, never the Mac's name, an argument or a result", { timeout: TEST_MS }, async () => {
    const logged: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown) => void logged.push(String(line)));
    use(scriptedModel([{ commands: ["sylo hands call --op notes_add"] }, { text: ["Added it."] }]));
    const host = await connectHost("host-logs");
    await host.open("mac-a", { label: "Hamed's Kitchen Mac" });
    const { device } = await client("host-logs");
    device.send({ type: "send", clientMessageId: "ask", text: "Add a note" });
    const call = await host.call();
    host.send({ type: "host_result", callId: call.callId, outcome: "done", text: "Added a note about the surprise", grant: "policy" });
    await device.until((frame) => frame.type === "message" && frame.text === "Added it.", WAIT_MS);
    const hostLogs = logged.filter((line) => line.includes('"event":"host.'));
    expect(hostLogs.map((line) => JSON.parse(line).event)).toEqual(["host.link", "host.link", "host.call"]);
    for (const content of ["Hamed", "Kitchen", "Groceries", "oat milk", "surprise", SECRET, "mac-a", call.callId]) {
      expect(logged.join("\n")).not.toContain(content);
    }
  });
});

describe("a task's calls", () => {
  function tasked(task: ScriptedModel, conversation: ScriptedModel): void {
    model.streamFn = splitModel(conversation, task);
  }

  it("show the task waiting for the person on their Mac, and route nothing the person writes to it as an answer", { timeout: TEST_MS }, async () => {
    const conversation = scriptedModel([
      { commands: ['sylo task start --title "Groceries" --brief "Add eggs to the list"'] },
      { text: ["On it."] },
      { text: ["You're welcome."] },
    ]);
    const task = scriptedModel([{ commands: ["sylo hands call --op notes_add"] }, { text: ["Added eggs."] }]);
    tasked(task, conversation);
    const host = await connectHost("host-task-asks");
    await host.open("mac-a");
    const { device } = await client("host-task-asks");
    device.send({ type: "send", clientMessageId: "ask", text: "Add eggs to my list" });
    const call = await host.call();
    expect(call).toMatchObject({ op: "notes_add", origin: "task" });
    host.send({ type: "host_event", callId: call.callId, event: "asking" });
    const { frame: waiting } = await device.until((frame) => frame.type === "run_update" && frame.state === "waiting", WAIT_MS);
    expect(waiting).toEqual({ type: "run_update", runId: call.work, state: "waiting", label: ASKING_LABEL });
    await device.until((frame) => frame.type === "presence" && frame.state === "needs-you" && frame.label === ASKING_LABEL, WAIT_MS);
    device.send({ type: "send", clientMessageId: "thanks", text: "Thanks" });
    await device.until((frame) => frame.type === "message" && frame.text === "You're welcome.", WAIT_MS);
    host.send(
      { type: "host_event", callId: call.callId, event: "answered" },
      { type: "host_result", callId: call.callId, outcome: "done", text: "Added.", grant: "asked" },
    );
    await device.until((frame) => frame.type === "run_end" && frame.outcome === "done", WAIT_MS);
    // The task's own reply tells them, once, and no turn of the conversation tells it again (the commands spec, rule 82).
    await device.until((frame) => frame.type === "message" && frame.text === "Added eggs.", WAIT_MS);
    expect(said(device).filter((text) => text.includes("Added eggs."))).toHaveLength(1);
    expect(conversation.calls).toHaveLength(3);
    expect(
      arrived(device)
        .filter((frame) => frame.type === "run_update")
        .map((frame) => frame.type === "run_update" && frame.state),
    ).toEqual(["waiting", "running"]);
  });

  it("wait for a Mac that isn't online, and carry on once one connects", { timeout: TEST_MS }, async () => {
    const conversation = scriptedModel([
      { commands: ['sylo task start --title "On the Mac" --brief "Wait for the Mac, then add the note"'] },
      { text: ["On it."] },
    ]);
    const task = scriptedModel([{ commands: ["sylo hands wait --minutes 30"] }, { text: ["Your Mac is here: done."] }]);
    tasked(task, conversation);
    const { device } = await client("host-task-waits");
    device.send({ type: "send", clientMessageId: "ask", text: "Add it on my Mac when it's on" });
    const { frame: waiting } = await device.until((frame) => frame.type === "run_update" && frame.state === "waiting", WAIT_MS);
    expect(waiting).toMatchObject({ label: WAITING_FOR_MAC_LABEL });
    expect(task.calls).toHaveLength(1);
    // Its wait's end has an alarm of its own, though the alarms that started the task came first.
    const stub = syloStub(env, "host-task-waits");
    await vi.waitFor(
      async () => {
        const alarm = await runInDurableObject(stub, (_instance, state) => state.storage.getAlarm());
        expect(alarm).toBeGreaterThan(Date.now() + 20 * 60_000);
        expect(alarm).toBeLessThanOrEqual(Date.now() + 30 * 60_000);
      },
      { timeout: WAIT_MS },
    );
    const host = await connectHost("host-task-waits");
    await host.open("mac-a");
    await device.until((frame) => frame.type === "run_end" && frame.outcome === "done", WAIT_MS);
    expect(lastRead(task, 1)).toContain("waiting");
    // The task's own reply tells what it found, and no turn of the conversation tells it again (the commands spec, rule 82).
    await device.until((frame) => frame.type === "message" && frame.text === "Your Mac is here: done.", WAIT_MS);
    expect(conversation.calls).toHaveLength(2);
  });
});

describe("a Windows PC's host (capability windows_host)", () => {
  /** A client of the newest minor that says `caps` in its hello, with its sync. */
  async function speaking(userId: string, caps?: readonly string[]): Promise<{ readonly device: Device; readonly sync: ServerFrame[] }> {
    const device = await connect(userId);
    device.send({ type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "test/1.0", ...(caps === undefined ? {} : { caps: [...caps] }) });
    return { device, sync: await device.drain() };
  }

  /** A `host_hello` sent as is, on a connection whose hello says `caps`: what a host that broke the rules would send. */
  async function hello(userId: string, hostId: string, platform: "macos" | "windows", caps?: readonly string[]): Promise<Host> {
    const host = await connectHost(userId);
    host.send(
      { type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "sylo-desktop/0.1.0", ...(caps === undefined ? {} : { caps: [...caps] }) },
      { type: "host_hello", hostId, secret: SECRET, platform, label: "Den PC", app: "sylo-desktop/0.1.0", ops: ["notes_search"], state: "ready" },
    );
    return host;
  }

  it("links only from a connection that said windows_host, keeps its platform, and is listed only to a client that said it too", async () => {
    const userId = "host-windows";
    // Without the capability the platform is a value the connection doesn't define: refused before any link is looked at.
    expect((await (await hello(userId, "pc-a", "windows")).closed).code).toBe(1002);
    const pc = await connectHost(userId);
    expect((await pc.open("pc-a", WINDOWS_PC)).map((frame) => frame.type)).toEqual(["welcome"]);
    const listed = { hostId: "pc-a", platform: "windows", state: "ready", since: expect.any(Number), linkedAt: expect.any(Number), label: "Den PC" };
    const knows = await speaking(userId, ["windows_host"]);
    expect(knows.sync.find((frame) => frame.type === "hosts")).toEqual({ type: "hosts", hosts: [listed] });
    // An older app's build would refuse the platform, and so the whole frame: it is sent the list without the PC.
    const older = await speaking(userId);
    expect(older.sync.find((frame) => frame.type === "hosts")).toEqual({ type: "hosts", hosts: [] });
    const mac = await connectHost(userId);
    await mac.open("mac-a", { secret: OTHER_SECRET });
    await knows.device.until((frame) => frame.type === "hosts" && frame.hosts.length === 2);
    await older.device.until((frame) => frame.type === "hosts" && frame.hosts.map((host) => host.hostId).join() === "mac-a");
    // A link keeps the platform it was made with: neither id passes as the other kind of computer, with its own secret.
    expect((await (await hello(userId, "pc-a", "macos")).closed).code).toBe(1008);
    const posing = await connectHost(userId);
    posing.send(
      { type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "sylo-desktop/0.1.0", caps: ["windows_host"] },
      { type: "host_hello", hostId: "mac-a", secret: OTHER_SECRET, platform: "windows", label: "Den PC", app: "x/1", ops: [], state: "ready" },
    );
    expect((await posing.closed).code).toBe(1008);
  });

  it("is one of the computers a turn reaches: it takes the ops it listed, and one it didn't list is unsupported before any host is asked", {
    timeout: TEST_MS,
  }, async () => {
    const userId = "host-windows-calls";
    const scripted = use(
      scriptedModel([{ commands: ["sylo hands macs", "sylo hands call --op notes_add", "sylo hands call --op notes_search"] }, { text: ["Done."] }]),
    );
    const pc = await connectHost(userId);
    await pc.open("pc-a", { ...WINDOWS_PC, ops: ["notes_search"] });
    const { device } = await client(userId);
    device.send({ type: "send", clientMessageId: "ask", text: "Find my milk note" });
    const call = await pc.call(0);
    expect(call).toMatchObject({ op: "notes_search", origin: "turn" });
    pc.send({ type: "host_result", callId: call.callId, outcome: "done", text: "Milk" });
    await device.until((frame) => frame.type === "message" && frame.text === "Done.", WAIT_MS);
    expect(pc.calls().map((each) => each.op)).toEqual(["notes_search"]);
    const results = (scripted.calls[1]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
    expect(results[0]).toContain('"id":"pc-a"');
    expect(results[1]).toContain('{"outcome":"refused","code":"unsupported"}');
    expect(results[2]).toContain('{"outcome":"done","text":"Milk"}');
  });

  it("brings the line on where a note goes while it lists Obsidian, as a Mac does, and a computer that lists none brings none", {
    timeout: TEST_MS,
  }, async () => {
    const vault = '"Add a note": sylo mac obsidian-vaults, else sylo note add.';
    const scripted = use(scriptedModel([{ text: ["One."] }, { text: ["Two."] }]));
    const pc = await connectHost("host-windows-vault");
    await pc.open("pc-a", { ...WINDOWS_PC, ops: ["obsidian_vaults", "obsidian_write"] });
    const first = await client("host-windows-vault");
    first.device.send({ type: "send", clientMessageId: "ask", text: "Hi" });
    await first.device.until((frame) => frame.type === "message" && frame.text === "One.", WAIT_MS);
    expect(scripted.calls[0]?.state).toContain(`Their PC "Den PC" is online. ${vault}`);
    const mac = await connectHost("host-mac-no-vault");
    await mac.open("mac-a", { ops: ["notes_search"] });
    const second = await client("host-mac-no-vault");
    second.device.send({ type: "send", clientMessageId: "ask", text: "Hi" });
    await second.device.until((frame) => frame.type === "message" && frame.text === "Two.", WAIT_MS);
    expect(scripted.calls[1]?.state).toContain('Their Mac "Kitchen Mac" is online.');
    expect(scripted.calls[1]?.state).not.toContain(vault);
  });
});

describe("a connection's attachment", () => {
  /** A connection's attachment as the runtime keeps it across hibernation: a structured clone. */
  function socket(): WebSocket {
    let kept: unknown;
    return {
      serializeAttachment: (value: unknown) => {
        kept = structuredClone(value);
      },
      deserializeAttachment: () => structuredClone(kept),
    } as unknown as WebSocket;
  }

  it("keeps whose it is, its minor, its phase and its host through every change", () => {
    const host = socket();
    setAccepted(host, "host", 1);
    expect([roleOf(host), minorOf(host), phaseOf(host)]).toEqual(["host", 1, "hello"]);
    setPhase(host, "host_hello", 1);
    setHost(host, "mac-a");
    setHostDetails(host, { state: "locked", ops: ["notes_add", "not_an_op", "look"], since: 7 });
    expect([roleOf(host), minorOf(host), phaseOf(host), hostIdOf(host)]).toEqual(["host", 1, "open", "mac-a"]);
    expect(hostDetailsOf(host)).toEqual({ state: "locked", ops: ["notes_add", "look"], since: 7 });
    setHostDetails(host, { state: "ready", ops: ["look"], since: 9, label: "Kitchen Mac" });
    expect(hostDetailsOf(host)).toEqual({ state: "ready", ops: ["look"], since: 9, label: "Kitchen Mac" });
    dropHost(host);
    expect([roleOf(host), phaseOf(host), hostIdOf(host), hostDetailsOf(host)]).toEqual(["host", "open", undefined, undefined]);

    const phone = socket();
    setAccepted(phone, "client", 1);
    setAwaitingSync(phone, 12, 0);
    expect([roleOf(phone), minorOf(phone), phaseOf(phone), syncAfterOf(phone), hostIdOf(phone)]).toEqual(["client", 0, "open", 12, undefined]);
    setPhase(phone, "open");
    expect([minorOf(phone), syncAfterOf(phone)]).toEqual([0, undefined]);
  });

  it("reads one it can't make sense of as a client's that hasn't said hello", () => {
    const strange = socket();
    strange.serializeAttachment({ phase: "open", role: "admin", minor: -1, hostId: "no spaces allowed" });
    expect([roleOf(strange), minorOf(strange), phaseOf(strange), hostIdOf(strange)]).toEqual(["client", 0, "open", undefined]);
  });
});

describe("a computer's coding sessions handed over for the Journal (rule 1076)", () => {
  const SessionId = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
  const Unit = `${SessionId}.40`;
  const handover: HostFrame = {
    type: "host_unit",
    unit: Unit,
    session: SessionId,
    folder: "~/Developer/app",
    through: 40,
    turns: [{ at: Date.now() - 60_000, person: "fix the login redirect" }],
  };

  /** A full device of the newest minor, which can set the person's preferences. */
  async function newestDevice(userId: string): Promise<Device> {
    const device = await connect(userId);
    device.send({ type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "test/1.0" });
    await device.drain();
    return device;
  }

  const results = (host: Host): ToHostFrame[] => host.frames.filter((frame) => frame.type === "host_unit_result");
  const journalWords = (host: Host): ToHostFrame[] => host.frames.filter((frame) => frame.type === "host_journal");

  it("tells a computer the Remote journal switch only once the person has set it: when it links, and each time it changes", { timeout: TEST_MS }, async () => {
    const userId = "handover-switch-told";
    const device = await newestDevice(userId);
    const early = await connectHost(userId);
    await early.open("mac-a", { minor: SERVER_MINOR });
    expect(journalWords(early)).toEqual([]);
    device.send({ type: "prefs_set", remoteJournal: false });
    await vi.waitFor(() => expect(journalWords(early)).toEqual([{ type: "host_journal", on: false }]), { timeout: WAIT_MS });
    device.send({ type: "prefs_set", remoteJournal: true });
    await vi.waitFor(() => expect(journalWords(early).at(-1)).toEqual({ type: "host_journal", on: true }), { timeout: WAIT_MS });
    // a computer that links later hears it with its welcome, one of an older minor hears nothing of it
    const late = await connectHost(userId);
    await late.open("mac-b", { minor: SERVER_MINOR });
    expect(journalWords(late)).toEqual([{ type: "host_journal", on: true }]);
    const old = await connectHost(userId);
    await old.open("mac-c", { minor: 1 });
    expect(journalWords(old)).toEqual([]);
  });

  it("hands a computer that said remote_grant the grant that stands, when it links, and names the capability back; others get none", {
    timeout: TEST_MS,
  }, async () => {
    const userId = "remote-grant-relay";
    await newestDevice(userId);
    const none = await connectHost(userId);
    expect(await none.open("mac-a", { minor: 1, caps: ["remote_grant"] })).toEqual([{ type: "welcome", minor: 1, latestSeq: 0, caps: ["remote_grant"] }]);
    expect(none.frames.filter((frame) => frame.type === "remote_grant")).toEqual([]);
    await runInDurableObject(syloStub(env, userId), (_instance, state) => {
      state.storage.kv.put("remote.grant", { grant: "AAAA", on: true, seq: 3, signer: "dev", account: "acct" });
    });
    const told = await connectHost(userId);
    await told.open("mac-b", { minor: 1, caps: ["remote_grant"] });
    expect(told.frames.filter((frame) => frame.type === "remote_grant")).toEqual([{ type: "remote_grant", grant: "AAAA" }]);
    const silent = await connectHost(userId);
    await silent.open("mac-c", { minor: 1, caps: ["host_readiness"] });
    const older = await connectHost(userId);
    await older.open("mac-d", { minor: 1 });
    expect(silent.frames.concat(older.frames).filter((frame) => frame.type === "remote_grant")).toEqual([]);
  });

  it("holds a handover for later while the switch is unknown, refuses it while it is off, and refuses one from a computer that carries no sessions", {
    timeout: TEST_MS,
  }, async () => {
    const userId = "handover-switch-answers";
    const device = await newestDevice(userId);
    const host = await connectHost(userId);
    await host.open("mac-a", { minor: SERVER_MINOR });
    host.send(handover);
    await vi.waitFor(() => expect(results(host)).toEqual([{ type: "host_unit_result", unit: Unit, outcome: "later" }]), { timeout: WAIT_MS });
    device.send({ type: "prefs_set", remoteJournal: false });
    await vi.waitFor(() => expect(journalWords(host)).toHaveLength(1), { timeout: WAIT_MS });
    host.send(handover);
    await vi.waitFor(() => expect(results(host).at(-1)).toEqual({ type: "host_unit_result", unit: Unit, outcome: "refused" }), { timeout: WAIT_MS });
    const plain = await connectHost(userId);
    await plain.open("mac-b", { minor: SERVER_MINOR, ops: ["calendar_list"] });
    plain.send(handover);
    await vi.waitFor(() => expect(results(plain)).toEqual([{ type: "host_unit_result", unit: Unit, outcome: "refused" }]), { timeout: WAIT_MS });
  });

  it("takes a computer's items back whichever way its link ends: it leaves, a client forgets it", { timeout: TEST_MS }, async () => {
    const userId = "handover-erased";
    const device = await newestDevice(userId);
    const marked = (hostId: string) => ({ host: hostId, session: SessionId, through: 40, seqs: [], days: [], at: Date.now() });
    await runInDurableObject(syloStub(env, userId), (_instance, state) => {
      state.storage.kv.put("journal.handover.units", {
        "remote:mac-a:s": marked("mac-a"),
        "remote:mac-b:s": marked("mac-b"),
        "remote:mac-c:s": marked("mac-c"),
      });
    });
    const marks = () =>
      runInDurableObject(syloStub(env, userId), (_instance, state) =>
        Object.keys((state.storage.kv.get("journal.handover.units") as Record<string, unknown> | undefined) ?? {}).sort(),
      );
    const leaving = await connectHost(userId);
    await leaving.open("mac-a", { minor: SERVER_MINOR });
    leaving.send({ type: "host_leave" });
    await vi.waitFor(async () => expect(await marks()).toEqual(["remote:mac-b:s", "remote:mac-c:s"]), { timeout: WAIT_MS });
    const forgotten = await connectHost(userId);
    await forgotten.open("mac-b", { minor: SERVER_MINOR });
    device.send({ type: "forget_host", hostId: "mac-b" });
    await vi.waitFor(async () => expect(await marks()).toEqual(["remote:mac-c:s"]), { timeout: WAIT_MS });
  });
});
