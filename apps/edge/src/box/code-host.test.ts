// The box's code host in workerd against a fake host on the box's port: the connection your Sylo opens, hello and welcome, the host_hello it
// takes only with the start's secret and the platform cloud, the host listed under your Sylo's own id and online, calls and their results,
// reports handed on, and a box that parked taking its host offline.
import { Hosts, type HostsHost, type Work } from "@sylo/loop/hosts";
import { decodeToHostFrame, encodeHostFrame } from "@sylo/protocol/client/codec";
import type { HostCodeFrame, ToHostFrame } from "@sylo/protocol/client/frames";
import { CODE_HOST_LABEL, CODE_HOST_OPS } from "@sylo/protocol/host/ops";
import { describe, expect, it } from "vitest";
import { BoxCodeHost, type CodeHostPort, RECONNECT_MS } from "./code-host.ts";
import type { CodeHostEndpoint } from "./platform.ts";

const START = "AAAAAAAAAAAAAAAAAAAAAA";
const SECRET = "c".repeat(43);
const WRONG = "d".repeat(43);
const CODE_OPS = [...CODE_HOST_OPS];
// biome-ignore lint/security/noSecrets: a run id, the tests' own.
const RUN = "r0123456789abcdef";

function memoryKv(): { get(key: string): unknown; put(key: string, value: unknown): void; delete(key: string): boolean } {
  const kept = new Map<string, unknown>();
  return { get: (key) => kept.get(key), put: (key, value) => void kept.set(key, value), delete: (key) => kept.delete(key) };
}

/** The box's code host as small as a test needs: it says hello, then its host_hello with the secret it is given, and answers each call. */
class FakeCodeHost implements CodeHostPort {
  running: boolean = true;
  readonly received: ToHostFrame[] = [];
  readonly upgrades: number[] = [];
  readonly says: { readonly secret?: string; readonly platform?: string };
  #server: WebSocket | undefined;

  constructor(says: { readonly secret?: string; readonly platform?: string } = {}) {
    this.says = says;
  }

  codeHost(): CodeHostEndpoint | undefined {
    return this.running ? { start: START, secret: SECRET, upgrade: async () => this.#upgrade() } : undefined;
  }

  #upgrade(): Response {
    this.upgrades.push(Date.now());
    const { 0: client, 1: server } = new WebSocketPair();
    server.accept();
    this.#server = server;
    server.addEventListener("message", (event) => this.#message(server, String(event.data)));
    server.send(encodeHostFrame({ type: "hello", minor: 94, afterSeq: 0, client: "sylo-box/0.0.0" }));
    return new Response(null, { status: 101, webSocket: client });
  }

  #message(server: WebSocket, text: string): void {
    const decoded = decodeToHostFrame(text);
    if (!decoded.ok) {
      throw new Error(`the host would refuse your Sylo's frame: ${decoded.code}`);
    }
    const frame = decoded.frame;
    this.received.push(frame);
    if (frame.type === "welcome") {
      const hello = {
        type: "host_hello",
        hostId: "box",
        secret: this.says.secret ?? SECRET,
        platform: this.says.platform ?? "cloud",
        label: CODE_HOST_LABEL,
        app: "sylo-box/0.0.0",
        ops: CODE_OPS,
        state: "ready",
      };
      server.send(JSON.stringify({ v: 1, ...hello }));
    }
    if (frame.type === "host_call") {
      server.send(encodeHostFrame({ type: "host_result", callId: frame.callId, outcome: "done", text: "Claude Code: found, version 9.9.9\n" }));
    }
  }

  report(report: HostCodeFrame): void {
    this.#server?.send(encodeHostFrame(report));
  }

  drop(): void {
    this.#server?.close(1001);
  }
}

/** The person's hosts as the object holds them, its connections the bridge's: what the box's host is sent goes through `send`. */
function people(bridge: () => BoxCodeHost | undefined): Hosts {
  const host: HostsHost = {
    kv: memoryKv(),
    now: () => Date.now(),
    sha256: async (bytes) => new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))),
    randomBytes: (count) => crypto.getRandomValues(new Uint8Array(count)),
    send: (_hostId, text) => bridge()?.send(text) ?? false,
    close: (_hostId, code) => bridge()?.close(code),
    remember: () => undefined,
    changed: () => undefined,
    connected: () => undefined,
    keysHeld: () => true,
    log: () => undefined,
  };
  return new Hosts(host);
}

function work(): Work {
  return { id: "remote-1", origin: "turn", sliceEndsAt: () => undefined, asking: () => undefined };
}

function rig(fake: FakeCodeHost): { readonly bridge: BoxCodeHost; readonly hosts: Hosts; readonly reports: HostCodeFrame[]; readonly changes: number[] } {
  let bridge: BoxCodeHost | undefined;
  const hosts = people(() => bridge);
  const reports: HostCodeFrame[] = [];
  const changes: number[] = [];
  bridge = new BoxCodeHost({
    port: fake,
    hosts: () => hosts,
    kv: memoryKv(),
    minor: 94,
    random: (count) => crypto.getRandomValues(new Uint8Array(count)),
    code: async (_hostId, report) => {
      reports.push(report);
    },
    changed: () => void changes.push(Date.now()),
    log: () => undefined,
  });
  return { bridge, hosts, reports, changes };
}

async function until(what: string, holds: () => boolean): Promise<void> {
  for (let tries = 0; tries < 200 && !holds(); tries++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  expect(holds(), what).toBe(true);
}

describe("the box's code host", () => {
  it("is linked by your Sylo under an id of its own, listed offline while no box runs, and never by a secret", async () => {
    const fake = new FakeCodeHost();
    fake.running = false;
    const { bridge, hosts } = rig(fake);
    expect(bridge.link()).toBe(true);
    const id = bridge.hostId();
    expect(id).toMatch(/^box-[A-Za-z0-9_-]{16}$/u);
    expect(bridge.hostId()).toBe(id);
    expect(hosts.listed()).toEqual([{ hostId: id, platform: "cloud", state: "offline", since: expect.any(Number), linkedAt: expect.any(Number) }]);
    expect(await hosts.admit(id, SECRET, "cloud"), "no secret passes for it").toBe(false);
    expect(await bridge.ensure(), "no box runs: nothing to connect to").toBe(false);
  });

  it("connects to the box's host, welcomes it, takes its host_hello and lists it online with its ops", async () => {
    const fake = new FakeCodeHost();
    const { bridge, hosts } = rig(fake);
    expect(await bridge.ensure()).toBe(true);
    expect(bridge.connected).toBe(true);
    expect(fake.received[0]).toMatchObject({ type: "welcome", minor: 94, latestSeq: 0 });
    const [listed] = hosts.listed();
    expect(listed).toMatchObject({ hostId: bridge.hostId(), platform: "cloud", state: "ready", label: CODE_HOST_LABEL });
    expect([...(hosts.opsOf(bridge.hostId()) ?? [])]).toEqual(CODE_OPS);
    expect(await bridge.ensure(), "connected already").toBe(true);
    expect(fake.upgrades).toHaveLength(1);
  });

  it("sends the person's calls to it and takes its results, as a Mac's", async () => {
    const fake = new FakeCodeHost();
    const { bridge, hosts } = rig(fake);
    await bridge.ensure();
    const answer = await hosts.callOn(bridge.hostId(), work(), { op: "code_status", args: {} }, { signal: AbortSignal.timeout(5000) });
    expect(answer).toEqual({ outcome: "done", text: "Claude Code: found, version 9.9.9\n" });
    expect(fake.received.some((frame) => frame.type === "host_call" && frame.op === "code_status")).toBe(true);
  });

  it("hands its coding reports on, with their numbers", async () => {
    const fake = new FakeCodeHost();
    const { bridge, reports } = rig(fake);
    await bridge.ensure();
    fake.report({ type: "host_code", run: RUN, event: "state", state: "working", cursor: 1, seq: 1 } as HostCodeFrame);
    await until("the report arrives", () => reports.length === 1);
    expect(reports[0]).toMatchObject({ run: RUN, event: "state", state: "working" });
  });

  it("refuses a host_hello with another secret or platform, and lists nothing online", async () => {
    for (const says of [{ secret: WRONG }, { platform: "macos" }]) {
      const fake = new FakeCodeHost(says);
      const { bridge, hosts } = rig(fake);
      expect(await bridge.ensure(), JSON.stringify(says)).toBe(false);
      expect(bridge.connected).toBe(false);
      expect(hosts.listed().every((host) => host.state === "offline")).toBe(true);
    }
  });

  it("takes the host offline when its connection drops, and connects again while the box runs", async () => {
    const fake = new FakeCodeHost();
    const { bridge, hosts } = rig(fake);
    await bridge.ensure();
    fake.drop();
    await until("the host goes offline", () => hosts.listed()[0]?.state === "offline");
    await until("it connects again", () => bridge.connected);
    expect(fake.upgrades).toHaveLength(2);
    fake.running = false;
    fake.drop();
    await until("offline once the box is gone", () => hosts.listed()[0]?.state === "offline");
    await new Promise((resolve) => setTimeout(resolve, RECONNECT_MS + 100));
    expect(fake.upgrades, "no box: no new connection").toHaveLength(2);
  });

  it("links the box's host anew under a new id once the person unlinked it, and tells the hosts' list each time it is linked", () => {
    const fake = new FakeCodeHost();
    const { bridge, hosts, changes } = rig(fake);
    expect(bridge.link()).toBe(true);
    expect(bridge.link()).toBe(true);
    expect(changes).toHaveLength(1);
    const first = bridge.hostId();
    expect(hosts.unlink(first, "client")).toBe(true);
    expect(bridge.owns(first)).toBe(true);
    bridge.linkOnce();
    expect(hosts.listed(), "linked once only, until a need").toEqual([]);
    expect(bridge.link()).toBe(true);
    expect(bridge.hostId()).not.toBe(first);
    expect(bridge.owns(first)).toBe(false);
    expect(hosts.listed().map((host) => host.hostId)).toEqual([bridge.hostId()]);
    expect(changes).toHaveLength(2);
  });

  it("closes its connection when the person unlinks it, and connects again only when asked", async () => {
    const fake = new FakeCodeHost();
    const { bridge, hosts } = rig(fake);
    expect(await bridge.ensure()).toBe(true);
    const first = bridge.hostId();
    expect(hosts.unlink(first, "client")).toBe(true);
    expect(bridge.connected).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, RECONNECT_MS + 100));
    expect(fake.upgrades).toHaveLength(1);
    expect(await bridge.ensure()).toBe(true);
    expect(bridge.hostId()).not.toBe(first);
    expect(hosts.listed()).toEqual([expect.objectContaining({ hostId: bridge.hostId(), state: "ready" })]);
  });
});
