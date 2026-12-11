// A session's name, archive and delete kept by the person's Sylo for every device (client protocol, rules 1079 and 1080; capability `remote_marks`), end to end in a dev user's
// Sylo: a mark from one device reaches every device that speaks the capability, a connection that does not speak it is neither told nor taken from, the set outlives the object,
// stays within its bound with the deletes kept, is one person's alone, and a deleted session is not in the loop's own list of the person's sessions. No log holds a name.
import { evictDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel, textOf } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { decodeToHostFrame, encodeHostFrame } from "@sylo/protocol/client/codec";
import type { HostCallFrame, HostFrame, RemoteMarksFrame, ServerFrame, ToHostFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ROLE_HEADER, USER_ID_HEADER } from "./connect.ts";
import { CODE_OPS, FakeCodeHost } from "./remote-fake-host.ts";
import { SERVER_VERSION, syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Without a model, the person's messages wait in the queue; the tests that ask for the loop's list script one.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const WAIT_MS = 20_000;
const TEST_MS = 60_000;
const SECRET = "s".repeat(43);
const HOST = "mac-a";
const SESSION = "0a1b2c3d-0000-4000-8000-000000000001";
const OTHER = "0a1b2c3d-0000-4000-8000-000000000002";
// biome-ignore lint/security/noSecrets: a run id of 16 hex digits, which only looks random.
const RUN = "r0123456789abcdef";

afterEach(() => {
  vi.restoreAllMocks();
});

/** A connection that says `remote_marks` in its hello (or whatever `caps` says), past its sync. */
async function speaking(userId: string, caps: readonly string[] = ["remote_marks"]): Promise<{ readonly device: Device; readonly synced: ServerFrame[] }> {
  const device = await connect(userId);
  device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", ...(caps.length === 0 ? {} : { caps: [...caps] }) });
  return { device, synced: await device.drain() };
}

const setsOf = (frames: readonly ServerFrame[]): RemoteMarksFrame[] => frames.filter((frame): frame is RemoteMarksFrame => frame.type === "remote_marks");

describe("a mark from one device", () => {
  it("is told to every device of the person that speaks remote_marks, the sender's too, whole, and to none that does not", async () => {
    const user = "marks-everywhere";
    const { device: phone } = await speaking(user);
    const { device: laptop } = await speaking(user);
    const { device: older } = await speaking(user, []);

    phone.send({ type: "remote_mark", hostId: HOST, key: SESSION, name: "Billing fix", archived: true });
    const at = expect.any(Number);
    const first = { type: "remote_marks", marks: [{ hostId: HOST, key: SESSION, name: "Billing fix", archived: at, at }] };
    expect(setsOf(await phone.drain())).toEqual([first]);
    expect(setsOf(await laptop.drain())).toEqual([first]);
    expect(setsOf(await older.drain())).toEqual([]);

    laptop.send({ type: "remote_mark", hostId: HOST, key: RUN, deleted: true }, { type: "remote_mark", hostId: HOST, key: SESSION, archived: false });
    // The laptop's own answer comes after both changes were taken and told, so the phone has both when it asks.
    await laptop.drain();
    const told = setsOf(await phone.drain());
    expect(told).toHaveLength(2);
    expect(told[1]).toEqual({
      type: "remote_marks",
      marks: [
        { hostId: HOST, key: RUN, deleted: at, at },
        { hostId: HOST, key: SESSION, name: "Billing fix", at },
      ],
    });
    expect(setsOf(await older.drain())).toEqual([]);
  });

  it("is refused from a connection that did not say remote_marks, and kept from nowhere", async () => {
    const user = "marks-refused";
    const { device: without } = await speaking(user, []);
    const { device: watcher } = await speaking(user);
    without.send({ type: "remote_mark", hostId: HOST, key: SESSION, deleted: true });
    expect(await without.drain()).toEqual([{ type: "error", code: "unknown_frame", version: SERVER_VERSION }]);
    expect(setsOf(await watcher.drain())).toEqual([]);
    const { synced } = await speaking(user);
    expect(setsOf(synced)).toEqual([{ type: "remote_marks", marks: [] }]);

    // a connection that speaks it after all: the same frame is taken, and the refused one left nothing
    watcher.send({ type: "remote_mark", hostId: HOST, key: SESSION, archived: true });
    expect(setsOf(await watcher.drain())[0]?.marks).toHaveLength(1);
  });

  it("is in the sync of a later connection that speaks the capability, after the other frames, and in none that does not", async () => {
    const user = "marks-sync";
    const { device } = await speaking(user);
    device.send({ type: "remote_mark", hostId: HOST, key: SESSION, name: "Billing fix" });
    await device.drain();
    const { synced } = await speaking(user);
    expect(setsOf(synced)).toEqual([{ type: "remote_marks", marks: [{ hostId: HOST, key: SESSION, name: "Billing fix", at: expect.any(Number) }] }]);
    const { synced: bare } = await speaking(user, []);
    expect(setsOf(bare)).toEqual([]);
  });

  it("outlives the object: after it is evicted a new connection is told the same set, and a change builds on it", async () => {
    const user = "marks-restart";
    const { device } = await speaking(user);
    device.send({ type: "remote_mark", hostId: HOST, key: SESSION, name: "Billing fix", archived: true });
    const [before] = setsOf(await device.drain());
    await evictDurableObject(syloStub(env, user));
    const { device: again, synced } = await speaking(user);
    expect(setsOf(synced)).toEqual([before]);
    again.send({ type: "remote_mark", hostId: HOST, key: RUN, deleted: true });
    expect(setsOf(await again.drain())[0]?.marks.map((each) => each.key)).toEqual([SESSION, RUN]);
  });

  it("is one person's: another person's devices are told nothing and have none", async () => {
    const { device: mine } = await speaking("marks-mine");
    const { device: theirs, synced } = await speaking("marks-theirs");
    mine.send({ type: "remote_mark", hostId: HOST, key: SESSION, deleted: true });
    await mine.drain();
    expect(setsOf(await theirs.drain())).toEqual([]);
    expect(setsOf(synced)).toEqual([{ type: "remote_marks", marks: [] }]);
    const { synced: later } = await speaking("marks-theirs");
    expect(setsOf(later)).toEqual([{ type: "remote_marks", marks: [] }]);
  });
});

describe("no log holds a mark's name, key or computer", () => {
  it("neither a mark kept nor one refused", async () => {
    const log = vi.spyOn(console, "log");
    const name = "ct-4d7e";
    const { device } = await speaking("marks-logs");
    const { device: bare } = await speaking("marks-logs", []);
    device.send({ type: "remote_mark", hostId: "ct-host", key: SESSION, name });
    bare.send({ type: "remote_mark", hostId: "ct-host", key: SESSION, name });
    await device.drain();
    await bare.drain();
    const logged = log.mock.calls.map((call) => call.join(" ")).join("\n");
    expect(logged).toContain("marks.set");
    expect(logged).not.toContain(name);
    expect(logged).not.toContain("ct-host");
    expect(logged).not.toContain(SESSION);
  });
});

/** The scripted code host on a real host connection, as `remote-offered.test.ts` has it: two sessions of the person's own on one computer. */
class Host {
  readonly #socket: WebSocket;
  #answering = Promise.resolve();

  constructor(socket: WebSocket, fake: FakeCodeHost) {
    this.#socket = socket;
    socket.addEventListener("message", (event) => {
      const decoded = decodeToHostFrame(typeof event.data === "string" ? event.data : new Uint8Array(event.data));
      if (!decoded.ok) {
        throw new Error(`the host refused a server frame: ${decoded.code}`);
      }
      const frame: ToHostFrame = decoded.frame;
      if (frame.type === "host_call") {
        const call: HostCallFrame = frame;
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

async function linkHost(userId: string): Promise<void> {
  const response = await syloStub(env, userId).fetch("https://sylo.invalid/connect", {
    headers: { upgrade: "websocket", [USER_ID_HEADER]: userId, [ROLE_HEADER]: "host" },
  });
  if (response.webSocket === null) {
    throw new Error(`no WebSocket: ${response.status}`);
  }
  const fake = new FakeCodeHost({
    hostId: HOST,
    secret: SECRET,
    ops: CODE_OPS,
    sessions: [
      { session: SESSION, folder: "~/Developer/site", first: "Tidy the styles", state: "waiting", minutes: 3 },
      { session: OTHER, folder: "~/Developer/api", first: "Fix the flaky test", state: "working", minutes: 1 },
    ],
  });
  const host = new Host(response.webSocket, fake);
  host.send(...fake.hello());
}

describe("the person's Sylo listing their sessions in chat", () => {
  it("leaves out a session the person deleted, gives one the name they set, and lists the others as the computer does", { timeout: TEST_MS }, async () => {
    const scripted = scriptedModel([
      { commands: ["sylo remote list"] },
      { text: ["Listed."] },
      { commands: ["sylo remote list"] },
      { text: ["Listed again."] },
      { commands: ["sylo remote list"] },
      { text: ["Listed once more."] },
    ]);
    model.streamFn = scripted.streamFn;
    const user = `marks-loop-${crypto.randomUUID()}`;
    const { device } = await speaking(user);
    await linkHost(user);
    await device.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"), WAIT_MS);
    const ask = async (n: number, reply: string): Promise<string> => {
      device.send({ type: "send", clientMessageId: `ask-${n}`, text: "What are my coding sessions doing?" });
      await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === reply, WAIT_MS);
      return textOf(scripted.calls[n * 2 - 1]?.messages.at(-1));
    };

    const plain = await ask(1, "Listed.");
    expect(plain).toContain(`${SESSION}, "Test Mac", "~/Developer/site", "Tidy the styles"`);
    expect(plain).toContain(`${OTHER}, "Test Mac", "~/Developer/api", "Fix the flaky test"`);

    device.send({ type: "remote_mark", hostId: HOST, key: SESSION, name: "Site styles" }, { type: "remote_mark", hostId: HOST, key: OTHER, archived: true });
    await device.drain();
    const named = await ask(2, "Listed again.");
    expect(named).toContain(`${SESSION}, "Test Mac", "~/Developer/site", "Site styles"`);
    expect(named).not.toContain("Tidy the styles");
    // an archive is the person's tidiness in Remote: the loop still lists it
    expect(named).toContain(`${OTHER}, "Test Mac", "~/Developer/api", "Fix the flaky test"`);

    device.send({ type: "remote_mark", hostId: HOST, key: SESSION, deleted: true });
    await device.drain();
    const deleted = await ask(3, "Listed once more.");
    expect(deleted).not.toContain(SESSION);
    expect(deleted).not.toContain("Site styles");
    expect(deleted).toContain(`${OTHER}, "Test Mac", "~/Developer/api", "Fix the flaky test"`);
  });
});
