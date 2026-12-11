// Pictures and files into a Remote session in a dev user's Sylo, end to end (capability `remote_attach`): a device keeps a picture and a file with `attach_put`,
// sends a `remote_send` that names them, and a scripted code host on a host connection gets them in parts, byte for byte, and then the words. The same attachments
// are still unsent in the main chat afterwards, and a connection that did not say the capability is refused the member.
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { ATTACH_MINOR, cutAttachment } from "@sylo/protocol/client/attachments";
import { decodeToHostFrame, encodeHostFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, HostCallFrame, HostFrame, ServerFrame, ToHostFrame } from "@sylo/protocol/client/frames";
import { ATTACHED_ALONE } from "@sylo/protocol/client/remote-said";
import { describe, expect, it, vi } from "vitest";
import { ROLE_HEADER, USER_ID_HEADER } from "./connect.ts";
import { FakeCodeHost } from "./remote-fake-host.ts";
import { SERVER_MINOR, syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({
  turnModel: () => model.streamFn,
  labelModel: () => undefined,
}));
vi.mock("./images.ts", async (original) => {
  const real = await original<typeof import("./images.ts")>();
  return { ...real, imagesFromEnv: () => real.fakeImages() };
});

const WAIT_MS = 20_000;
const SECRET = "s".repeat(43);
const FOLDER = "~/Developer/app";
const REPORT = `Quarterly report. ${"The numbers moved. ".repeat(900)}END`;

class Mac {
  readonly fake: FakeCodeHost;
  readonly frames: ToHostFrame[] = [];
  readonly #socket: WebSocket;
  #answering = Promise.resolve();

  constructor(socket: WebSocket, fake: FakeCodeHost) {
    this.#socket = socket;
    this.fake = fake;
    socket.addEventListener("message", (event) => {
      const decoded = decodeToHostFrame(typeof event.data === "string" ? event.data : new Uint8Array(event.data));
      if (!decoded.ok) {
        throw new Error(`the host refused a server frame: ${decoded.code}`);
      }
      this.frames.push(decoded.frame);
      if (decoded.frame.type === "host_call") {
        const call: HostCallFrame = decoded.frame;
        this.#answering = this.#answering.then(async () => {
          const { result, reports } = await fake.receive(call);
          this.send(result, ...reports);
        });
      }
    });
    socket.accept();
  }

  send(...frames: HostFrame[]): void {
    for (const frame of frames) {
      this.#socket.send(encodeHostFrame(frame));
    }
  }
}

async function mac(userId: string): Promise<Mac> {
  const response = await syloStub(env, userId).fetch("https://sylo.invalid/connect", {
    headers: { upgrade: "websocket", [USER_ID_HEADER]: userId, [ROLE_HEADER]: "host" },
  });
  if (response.webSocket === null) {
    throw new Error(`no WebSocket: ${response.status}`);
  }
  const host = new Mac(response.webSocket, new FakeCodeHost({ hostId: "mac-a", secret: SECRET, script: [] }));
  host.send(...host.fake.hello());
  return host;
}

async function device(userId: string, caps?: string[]): Promise<Device> {
  const current = await connect(userId);
  current.send({ type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "test/1.0", ...(caps === undefined ? {} : { caps }) });
  await current.drain();
  return current;
}

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(3000);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

async function attach(current: Device, id: string, bytes: Uint8Array, name: string, mime: string): Promise<void> {
  const cut = cutAttachment(bytes) as string[];
  const frames: ClientFrame[] = cut.map((data, index) => ({
    type: "attach_put",
    opId: `${id}-${index + 1}`,
    attach: id,
    total: bytes.length,
    part: index + 1,
    parts: cut.length,
    name,
    mime,
    data,
  }));
  current.send(...frames);
  const { frame } = await current.until(
    (candidate) => candidate.type === "attach_result" && candidate.opId === `${id}-${cut.length}` && candidate.outcome !== "part",
    WAIT_MS,
  );
  expect(frame).toMatchObject({ outcome: "done" });
}

const answer = async (current: Device, requestId: string): Promise<ServerFrame> =>
  (await current.until((frame) => "requestId" in frame && frame.requestId === requestId, WAIT_MS)).frame;

describe("Remote with pictures and files over a device host", () => {
  it("hands a kept picture and file to the host in order, leaves them unsent in the main chat, and refuses a connection without the capability", async () => {
    expect(ATTACH_MINOR).toBeLessThanOrEqual(SERVER_MINOR);
    const userId = "remote-attach-wire-1";
    const current = await device(userId, ["remote_attach"]);
    const host = await mac(userId);
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    current.send({ type: "remote_start", requestId: "rq-start", hostId: "mac-a", folder: FOLDER, text: "Fix the build" });
    const started = await answer(current, "rq-start");
    const run = started.type === "remote_result" ? (started.runId as string) : "";
    expect(run).toMatch(/^r[0-9a-f]{16}$/);

    await attach(current, "photo-1", png(800, 600), "beach.png", "image/png");
    await attach(current, "file-1", new TextEncoder().encode(REPORT), "report.txt", "text/plain");

    current.send({ type: "remote_send", requestId: "rq-attach", hostId: "mac-a", run, text: "Look at these.", attachments: ["photo-1", "file-1"] });
    expect(await answer(current, "rq-attach")).toMatchObject({ type: "remote_result", outcome: "ok" });
    const [sent] = host.fake.sentWith;
    expect(sent).toMatchObject({ run, text: "Look at these." });
    expect(sent?.attached.map((each) => [each.attach, each.kind, each.name])).toEqual([
      ["photo-1", "image", "beach.png"],
      ["file-1", "text", "report.txt"],
    ]);
    expect(new TextDecoder().decode(sent?.attached[1]?.bytes)).toBe(REPORT);
    expect(sent?.attached[0]?.total).toBeGreaterThan(0);
    const ops = host.frames.filter((frame): frame is HostCallFrame => frame.type === "host_call").map((call) => call.op);
    expect(ops.at(-1)).toBe("code_send");
    expect(ops.filter((op) => op === "code_attach").length).toBeGreaterThanOrEqual(1 + Math.ceil(new TextEncoder().encode(REPORT).length / 14_250));

    // the attachments were not claimed: the main chat can still send both
    model.streamFn = scriptedModel([{ text: ["Got both."] }]).streamFn;
    current.send({ type: "send", clientMessageId: "m-1", text: "And here?", attachments: ["photo-1", "file-1"] });
    await vi.waitFor(
      () => expect(current.arrivals.some(({ frame }) => frame.type === "message" && frame.from === "sylo" && frame.text === "Got both.")).toBe(true),
      {
        timeout: WAIT_MS,
      },
    );
    expect(current.arrivals.some(({ frame }) => frame.type === "error")).toBe(false);

    // a connection that did not say the capability is refused the member, and the host heard nothing of it
    const bare = await device(userId);
    const before = host.fake.calls.length;
    bare.send({ type: "remote_send", requestId: "rq-bare", hostId: "mac-a", run, text: "Look.", attachments: ["photo-1"] });
    expect((await bare.until((frame) => frame.type === "error", WAIT_MS)).frame).toMatchObject({ code: "invalid_frame" });
    expect(host.fake.calls).toHaveLength(before);
  }, 60_000);

  it("gives the host the one line of lead for a picture sent with no words, and takes the empty words only from a connection that said so", async () => {
    const userId = "remote-attach-wire-2";
    const current = await device(userId, ["remote_attach", "remote_attach_alone"]);
    const host = await mac(userId);
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    current.send({ type: "remote_start", requestId: "rq-start", hostId: "mac-a", folder: FOLDER, text: "Fix the build" });
    const started = await answer(current, "rq-start");
    const run = started.type === "remote_result" ? (started.runId as string) : "";
    await attach(current, "photo-1", png(800, 600), "beach.png", "image/png");

    current.send({ type: "remote_send", requestId: "rq-alone", hostId: "mac-a", run, text: "", attachments: ["photo-1"] });
    expect(await answer(current, "rq-alone")).toMatchObject({ type: "remote_result", outcome: "ok" });
    expect(host.frames.filter((frame): frame is HostCallFrame => frame.type === "host_call" && frame.op === "code_send").at(-1)?.args).toMatchObject({
      run,
      text: ATTACHED_ALONE,
      attached: "photo-1",
    });
    expect(host.fake.sentWith.at(-1)).toMatchObject({ run, text: ATTACHED_ALONE });

    // no words and no attachments is a frame no connection may send
    const before = host.fake.calls.length;
    current.sendText(JSON.stringify({ v: 1, type: "remote_send", requestId: "rq-nothing", hostId: "mac-a", run, text: "" }));
    expect((await current.until((frame) => frame.type === "error", WAIT_MS)).frame).toMatchObject({ code: "invalid_frame" });
    expect(host.fake.calls).toHaveLength(before);

    // a connection that said remote_attach but not remote_attach_alone is refused the empty words, and the host heard nothing of it
    const bare = await device(userId, ["remote_attach"]);
    bare.send({ type: "remote_send", requestId: "rq-bare", hostId: "mac-a", run, text: "", attachments: ["photo-1"] });
    expect((await bare.until((frame) => frame.type === "error", WAIT_MS)).frame).toMatchObject({ code: "invalid_frame" });
    expect(host.fake.calls).toHaveLength(before);
  }, 60_000);
});
