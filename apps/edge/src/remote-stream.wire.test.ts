// The data plane through the real Durable Object: a host's link and a device's, the codec's capability gate on both, the relay between them, and what the plane must never touch.
import { env } from "cloudflare:workers";
import { Hosts } from "@sylo/loop/hosts";
import { decodeToHostFrame, encodeHostFrame } from "@sylo/protocol/client/codec";
import type { HostFrame, ServerFrame, ToHostFrame } from "@sylo/protocol/client/frames";
import { deviceHostOps } from "@sylo/protocol/host/ops";
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { ROLE_HEADER, USER_ID_HEADER } from "./connect.ts";
import { MAX_HOST_FRAMES_PER_MINUTE } from "./hosts.ts";
import { SERVER_MINOR, syloStub } from "./sylo.ts";
import { connect } from "./test-device.ts";

const SESSION = "11111111-1111-4111-8111-111111111111";
const SECRET = "s".repeat(43);
const TEXT = "WIRE-FIXTURE-WORDS";

// The object writes an event line for every frame it relays, in this isolate. Each line goes to the runner over an rpc, and one still in flight when the worker closes
// fails the part ("Closing rpc while onUserConsoleLog was pending") with every test passed. A test of the wire has no use for the lines on a screen, so the
// console is caught here (the refusal test reads what was written) and nothing is left to cross the rpc.
let logged: MockInstance<typeof console.log>;

beforeEach(() => {
  logged = vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

class DataHost {
  readonly frames: ToHostFrame[] = [];
  closedWith: number | undefined;
  readonly #socket: WebSocket;

  constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener("message", (event) => {
      if (typeof event.data === "string") {
        const decoded = decodeToHostFrame(event.data);
        if (decoded.ok) {
          this.frames.push(decoded.frame);
        }
      }
    });
    socket.addEventListener("close", (event) => {
      this.closedWith = event.code;
    });
    socket.accept();
  }

  send(frame: HostFrame): void {
    this.#socket.send(encodeHostFrame(frame));
  }

  sendText(text: string): void {
    this.#socket.send(text);
  }

  async open(hostId: string, caps: readonly string[] | undefined, minor: number = SERVER_MINOR): Promise<void> {
    this.sendText(JSON.stringify({ v: 1, type: "hello", minor, afterSeq: 0, client: "sylo-mac/0.1.0", ...(caps === undefined ? {} : { caps }) }));
    this.sendText(
      JSON.stringify({
        v: 1,
        type: "host_hello",
        hostId,
        secret: SECRET,
        platform: "macos",
        label: "Kitchen Mac",
        app: "sylo-mac/0.1.0",
        ops: [...deviceHostOps],
        state: "ready",
        ...(caps === undefined ? {} : { data: { v: 1, kinds: ["session", "page", "blob", "list"] } }),
      }),
    );
    await vi.waitFor(() => expect(this.frames.some((frame) => frame.type === "welcome")).toBe(true), { timeout: 10_000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  opened(): Extract<ToHostFrame, { type: "data_open" }>[] {
    return this.frames.filter((frame): frame is Extract<ToHostFrame, { type: "data_open" }> => frame.type === "data_open");
  }
}

async function connectHost(userId: string): Promise<DataHost> {
  const response = await syloStub(env, userId).fetch("https://sylo.invalid/connect", {
    headers: { upgrade: "websocket", [USER_ID_HEADER]: userId, [ROLE_HEADER]: "host" },
  });
  if (response.webSocket === null) {
    throw new Error("no socket");
  }
  return new DataHost(response.webSocket);
}

async function device(userId: string, caps: readonly string[]) {
  const phone = await connect(userId);
  phone.send({ type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "test/1.0", ...(caps.length === 0 ? {} : { caps: [...caps] }) });
  await phone.drain();
  return phone;
}

const dataBlocks = (chan: number, seq: number, text: string): HostFrame => ({
  type: "data_blocks",
  chan,
  epoch: 1,
  seq,
  blocks: [
    {
      id: `b${String(seq).padStart(8, "0")}`,
      order: `b${String(seq).padStart(8, "0")}`,
      ts: "2026-11-11T12:00:00.000Z",
      role: "assistant",
      kind: "text",
      text,
    },
  ],
});

function blocksOf(phone: Awaited<ReturnType<typeof device>>, chan: number): ServerFrame[] {
  return phone.arrivals.map((each) => each.frame).filter((frame) => frame.type === "data_blocks" && frame.chan === chan);
}

describe("the data plane through the object", () => {
  it("relays a host's blocks to a device, never through a call, the ledger or base64, and a 700 KiB frame passes", async () => {
    const callOn = vi.spyOn(Hosts.prototype, "callOn");
    const user = "wire-relay";
    const phone = await device(user, ["data_plane"]);
    const host = await connectHost(user);
    await host.open("mac-a", ["data_plane"]);
    phone.send({ type: "data_open", chan: 3, kind: "remote_session", hostId: "mac-a", session: SESSION });
    await vi.waitFor(() => expect(host.opened()).toHaveLength(1), { timeout: 10_000 });
    const opened = host.opened()[0];
    expect(opened).toMatchObject({ kind: "session", session: SESSION });
    const chan = opened?.chan ?? 0;
    host.send({ type: "data_ok", chan, epoch: 1, seq: 0 });
    host.send(dataBlocks(chan, 1, TEXT));
    for (let seq = 2; seq <= 200; seq++) {
      host.send(dataBlocks(chan, seq, `${TEXT} ${seq}`));
    }
    host.send(dataBlocks(chan, 201, "x".repeat(700 * 1024)));
    await vi.waitFor(() => expect(blocksOf(phone, 3).length).toBeGreaterThanOrEqual(201), { timeout: 20_000 });
    const last = blocksOf(phone, 3).at(-1);
    expect(last?.type === "data_blocks" && last.blocks[0]?.text?.length).toBe(700 * 1024);
    expect(callOn).not.toHaveBeenCalled();
    expect(host.frames.some((frame) => frame.type === "host_call")).toBe(false);
    expect(host.closedWith).toBeUndefined();
  }, 40_000);

  // The Mac's own hello: its minor is the host link's (below the one capabilities opened at), with `caps` beside it.
  it("settles data_plane for a host whose hello is at the host link's minor and routes a data_open to it", async () => {
    const user = "wire-mac-minor";
    const phone = await device(user, ["data_plane"]);
    const host = await connectHost(user);
    await host.open("mac-a", ["data_plane"], 257);
    phone.send({ type: "data_open", chan: 3, kind: "remote_session", hostId: "mac-a", session: SESSION });
    await vi.waitFor(() => expect(host.opened()).toHaveLength(1), { timeout: 10_000 });
    expect(host.closedWith).toBeUndefined();
  }, 20_000);

  it("takes no data frame from a host or a device that did not say data_plane, and closes neither", async () => {
    const user = "wire-gate";
    const phone = await device(user, []);
    const host = await connectHost(user);
    await host.open("mac-b", undefined);
    phone.sendText(JSON.stringify({ v: 1, type: "data_open", chan: 1, kind: "remote_session", hostId: "mac-b", session: SESSION }));
    host.sendText(JSON.stringify({ v: 1, type: "data_blocks", chan: 1, epoch: 1, seq: 1, blocks: [] }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(host.opened()).toHaveLength(0);
    expect(blocksOf(phone, 1)).toHaveLength(0);
    expect(host.closedWith).toBeUndefined();
  }, 20_000);

  it("ends a channel with data_refused failed, logs the refusal without content and closes it on the host when a host's blocks are refused", async () => {
    const user = "wire-refused";
    const phone = await device(user, ["data_plane"]);
    const host = await connectHost(user);
    await host.open("mac-r", ["data_plane"]);
    phone.send({ type: "data_open", chan: 3, kind: "remote_session", hostId: "mac-r", session: SESSION });
    await vi.waitFor(() => expect(host.opened()).toHaveLength(1), { timeout: 10_000 });
    const chan = host.opened()[0]?.chan ?? 0;
    host.send({ type: "data_ok", chan, epoch: 1, seq: 0 });
    // A block member the edge's schema does not name: the whole frame is refused.
    const block = { id: "b00000001", order: "b00000001", ts: "2026-11-11T12:00:00.000Z", role: "assistant", kind: "text", text: TEXT, runState: "completed" };
    host.sendText(JSON.stringify({ v: 1, type: "data_blocks", chan, epoch: 1, seq: 1, blocks: [block] }));
    const refused = await phone.until((frame) => frame.type === "data_refused" && frame.chan === 3);
    expect(refused.frame).toMatchObject({ type: "data_refused", code: "failed" });
    await vi.waitFor(() => expect(host.frames.some((frame) => frame.type === "data_close" && frame.chan === chan)).toBe(true), { timeout: 10_000 });
    const lines = logged.mock.calls.map((call) => String(call[0])).filter((line) => line.includes("remote.stream.refused"));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join("")).not.toContain(TEXT);
    expect(blocksOf(phone, 3)).toHaveLength(0);
    expect(host.closedWith).toBeUndefined();
  }, 20_000);

  it("refuses a kind it does not serve with data_refused and keeps the socket open", async () => {
    const user = "wire-kinds";
    const phone = await device(user, ["data_plane"]);
    const host = await connectHost(user);
    await host.open("mac-c", ["data_plane"]);
    phone.sendText(JSON.stringify({ v: 1, type: "data_open", chan: 9, kind: "remote_files", hostId: "mac-c" }));
    const refused = await phone.until((frame) => frame.type === "data_refused" && frame.chan === 9);
    expect(refused.frame).toMatchObject({ type: "data_refused", code: "unsupported" });
    phone.sendText(JSON.stringify({ v: 1, type: "ping" }));
    await phone.until((frame) => frame.type === "pong");
  }, 20_000);

  it("takes more data frames in a minute than the ceiling that logs, and closes nothing (the ceiling only logs since the limits change, so the plane needs no exemption)", async () => {
    const user = "wire-flood";
    const phone = await device(user, ["data_plane"]);
    const host = await connectHost(user);
    await host.open("mac-d", ["data_plane"]);
    phone.send({ type: "data_open", chan: 4, kind: "remote_session", hostId: "mac-d", session: SESSION });
    await vi.waitFor(() => expect(host.opened()).toHaveLength(1), { timeout: 10_000 });
    const chan = host.opened()[0]?.chan ?? 0;
    const frame = JSON.stringify({ v: 1, type: "data_blocks", chan, epoch: 1, seq: 0, blocks: [] });
    for (let index = 0; index < MAX_HOST_FRAMES_PER_MINUTE + 500; index++) {
      host.sendText(frame);
    }
    host.sendText('{"v":1,"type":"ping"}');
    await vi.waitFor(() => expect(host.frames.some((each) => each.type === "pong")).toBe(true), { timeout: 30_000 });
    expect(host.closedWith).toBeUndefined();
  }, 60_000);
  // Validation once, at the edge: a host's block never reaches a device with a media type outside the allowlist, in any member that can carry bytes or a data URL.
  const Html = { mediaType: "text/html", dataUrl: "data:text/html;base64,PGI+" };
  const Wrong = { mediaType: "image/png", dataUrl: "data:text/html;base64,PGI+" };
  const Png = "data:image/png;base64,iVBORw0KGgo=";
  const places: [string, (bad: Record<string, unknown>) => Record<string, unknown>][] = [
    ["image", (bad) => ({ kind: "image", image: bad })],
    ["file", (bad) => ({ kind: "file", file: { title: "a", ...bad } })],
    [
      "attachments",
      (bad) => ({
        kind: "text",
        text: TEXT,
        attachments: [
          { title: "a", mediaType: "image/png", dataUrl: Png },
          { title: "b", ...bad },
        ],
      }),
    ],
    ["result.images", (bad) => ({ kind: "tool_result", result: { toolUseId: "u", images: [bad] } })],
  ];
  for (const [place, make] of places) {
    for (const [label, bad] of [
      ["a type outside the list", Html],
      ["a data URL that names another type", Wrong],
    ] as const) {
      it(`never forwards ${place} with ${label} to a device`, async () => {
        const user = `wire-media-${place}-${label.length}`;
        const phone = await device(user, ["data_plane"]);
        const host = await connectHost(user);
        await host.open("mac-m", ["data_plane"]);
        phone.send({ type: "data_open", chan: 5, kind: "remote_session", hostId: "mac-m", session: SESSION });
        await vi.waitFor(() => expect(host.opened()).toHaveLength(1), { timeout: 10_000 });
        const chan = host.opened()[0]?.chan ?? 0;
        host.send({ type: "data_ok", chan, epoch: 1, seq: 0 });
        const wire = { ...dataBlocks(chan, 1, TEXT), blocks: [{ ...(dataBlocks(chan, 1, TEXT) as { blocks: object[] }).blocks[0], ...make(bad) }] };
        host.sendText(JSON.stringify({ v: 1, ...wire }));
        // The refusal ends that channel for the device (nothing it holds ever waits on blocks that will not come).
        await phone.until((frame) => frame.type === "data_refused" && frame.chan === 5);
        expect(blocksOf(phone, 5)).toHaveLength(0);
        expect(JSON.stringify(phone.arrivals)).not.toContain("text/html");
        // The same place with an allowed type does pass, on a channel of its own: the test fails when the relay forwards everything and when it forwards nothing.
        const good = { mediaType: "image/png", dataUrl: Png };
        phone.send({ type: "data_open", chan: 6, kind: "remote_session", hostId: "mac-m", session: SESSION });
        await vi.waitFor(() => expect(host.opened()).toHaveLength(2), { timeout: 10_000 });
        const next = host.opened()[1]?.chan ?? 0;
        host.send({ type: "data_ok", chan: next, epoch: 1, seq: 0 });
        const ok = { ...dataBlocks(next, 1, TEXT), blocks: [{ ...(dataBlocks(next, 1, TEXT) as { blocks: object[] }).blocks[0], ...make(good) }] };
        if (host.closedWith === undefined) {
          host.sendText(JSON.stringify({ v: 1, ...ok }));
          await vi.waitFor(() => expect(blocksOf(phone, 6).length).toBeGreaterThan(0), { timeout: 10_000 });
        }
      }, 30_000);
    }
  }
});
