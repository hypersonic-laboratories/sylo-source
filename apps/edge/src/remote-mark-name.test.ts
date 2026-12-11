// A device's name for a session goes to its computer (`code_session_name`, device-host change `host-shared-sessions`) only where the computer lists that op. No
// computer does yet (the op's row, vectors and host come with that change), so today every name is your Sylo's mark alone, exactly as before; the forward's own
// cases (once, as the person's word, the newest name last) come with the op's row.
import { env } from "cloudflare:workers";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { decodeToHostFrame, encodeHostFrame } from "@sylo/protocol/client/codec";
import type { HostCallFrame, HostFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { ROLE_HEADER, USER_ID_HEADER } from "./connect.ts";
import { CODE_NAME_OP, CODE_OPS, CODE_TITLE_OP, FakeCodeHost, type FakeSession } from "./remote-fake-host.ts";
import { SERVER_MINOR, syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const DATA_KINDS: ("session" | "page" | "blob" | "list")[] = ["session", "page", "blob", "list"];
const WAIT_MS = 20_000;
const TEST_MS = 60_000;
const SECRET = "s".repeat(43);
const HOST = "mac-a";
const SESSION = "0a1b2c3d-0000-4000-8000-000000000001";
const OTHER = "0a1b2c3d-0000-4000-8000-000000000002";

interface LinkOptions {
  readonly sessions?: readonly FakeSession[];
  readonly listLimit?: number;
  /** The computer also lists its sessions through the data plane, the whole of them. */
  readonly data?: boolean;
}

async function linkHost(userId: string, ops: readonly string[], options: LinkOptions = {}): Promise<FakeCodeHost> {
  const response = await syloStub(env, userId).fetch("https://sylo.invalid/connect", {
    headers: { upgrade: "websocket", [USER_ID_HEADER]: userId, [ROLE_HEADER]: "host" },
  });
  const socket = response.webSocket;
  if (socket === null) {
    throw new Error(`no WebSocket: ${response.status}`);
  }
  const fake = new FakeCodeHost({
    hostId: HOST,
    secret: SECRET,
    ops,
    sessions: options.sessions ?? [
      { session: SESSION, folder: "~/Developer/site", first: "Tidy the styles", state: "waiting", minutes: 3 },
      { session: OTHER, folder: "~/Developer/api", first: "Fix the flaky test", state: "working", minutes: 1 },
    ],
    ...(options.listLimit === undefined ? {} : { listLimit: options.listLimit }),
  });
  let answering = Promise.resolve();
  const send = (...frames: HostFrame[]): void => {
    for (const frame of frames) {
      socket.send(encodeHostFrame(frame));
    }
  };
  socket.addEventListener("message", (event) => {
    const decoded = decodeToHostFrame(typeof event.data === "string" ? event.data : new Uint8Array(event.data));
    if (!decoded.ok) {
      throw new Error(`the host refused a server frame: ${decoded.code}`);
    }
    if (decoded.frame.type === "data_open" && decoded.frame.kind === "list") {
      const chan = decoded.frame.chan;
      send(
        { type: "data_ok", chan },
        {
          type: "data_sessions",
          chan,
          full: true,
          upserts: (fake.options.sessions ?? []).map((each) => ({
            session: each.session,
            folder: each.folder,
            title: each.first,
            state: each.state === "ended" ? ("ended" as const) : ("working" as const),
            lastActivityAt: 1_700_000_000_000,
          })),
          removes: [],
        },
      );
    }
    if (decoded.frame.type === "host_call") {
      const call: HostCallFrame = decoded.frame;
      answering = answering.then(async () => {
        const { result, reports } = await fake.receive(call);
        send(result, ...reports);
      });
    }
  });
  socket.accept();
  const [hello, linked] = fake.hello();
  send(
    ...(options.data === true && linked?.type === "host_hello"
      ? [{ ...(hello as HostFrame), minor: SERVER_MINOR, caps: ["data_plane"] } as HostFrame, { ...linked, data: { v: 1 as const, kinds: DATA_KINDS } }]
      : fake.hello()),
  );
  return fake;
}

async function ready(user: string, ops: readonly string[]): Promise<{ readonly device: Device; readonly fake: FakeCodeHost }> {
  const device = await connect(user);
  device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", caps: ["remote_marks"] });
  await device.drain();
  const fake = await linkHost(user, ops);
  await device.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"), WAIT_MS);
  return { device, fake };
}

let asked = 0;
async function titles(device: Device): Promise<Record<string, string>> {
  const requestId = `list-${asked++}`;
  device.send({ type: "remote_list", requestId });
  const { frame } = await device.until((each: ServerFrame) => each.type === "remote_sessions" && each.requestId === requestId, WAIT_MS);
  if (frame.type !== "remote_sessions") {
    throw new Error("not a list");
  }
  return Object.fromEntries(frame.sessions.flatMap((each) => (each.session === undefined ? [] : [[each.session, each.title]])));
}

const named = (fake: FakeCodeHost) => fake.calls.filter((call) => call.op === CODE_NAME_OP);
const calls = (fake: FakeCodeHost) => named(fake).map((call) => call.args);
const titled = (fake: FakeCodeHost) => fake.calls.filter((call) => call.op === CODE_TITLE_OP).map((call) => call.args);

describe("a name from a device", () => {
  it("goes nowhere on a computer that does not keep names: the list is the computer's as before", { timeout: TEST_MS }, async () => {
    const { device, fake } = await ready(`mark-name-old-${crypto.randomUUID()}`, CODE_OPS);
    expect((await titles(device))[SESSION]).toBe("Tidy the styles");
    device.send({ type: "remote_mark", hostId: HOST, key: SESSION, name: "Drive 2" });
    await device.drain();
    expect((await titles(device))[SESSION]).toBe("Tidy the styles");
    expect(calls(fake)).toEqual([]);
  });

  it("goes to the session's own transcript as well on a computer that lists code_session_title, and there alone when it keeps no shared record", {
    timeout: TEST_MS,
  }, async () => {
    const both = await ready(`mark-name-both-${crypto.randomUUID()}`, [...CODE_OPS, CODE_NAME_OP, CODE_TITLE_OP]);
    await titles(both.device);
    both.device.send({ type: "remote_mark", hostId: HOST, key: SESSION, name: "Drive 2" });
    await both.device.drain();
    await vi.waitFor(() => expect(titled(both.fake)).toHaveLength(1), { timeout: WAIT_MS });
    await vi.waitFor(() => expect(calls(both.fake)).toHaveLength(1), { timeout: WAIT_MS });
    expect(titled(both.fake)).toEqual([{ session: SESSION, folder: "~/Developer/site", name: "Drive 2" }]);
    expect(calls(both.fake)).toEqual([{ session: SESSION, folder: "~/Developer/site", name: "Drive 2" }]);
    expect((await titles(both.device))[SESSION]).toBe("Drive 2");

    const only = await ready(`mark-name-title-${crypto.randomUUID()}`, [...CODE_OPS, CODE_TITLE_OP]);
    await titles(only.device);
    only.device.send({ type: "remote_mark", hostId: HOST, key: SESSION, name: "Drive 3" });
    await only.device.drain();
    await vi.waitFor(() => expect(titled(only.fake)).toHaveLength(1), { timeout: WAIT_MS });
    expect((await titles(only.device))[SESSION]).toBe("Drive 3");
    expect(calls(only.fake)).toEqual([]);
    expect(titled(only.fake)).toEqual([{ session: SESSION, folder: "~/Developer/site", name: "Drive 3" }]);
  });

  it("reaches the session's own transcript when this object holds no list yet (a device that lists through the data plane, or a wake)", {
    timeout: TEST_MS,
  }, async () => {
    const { device, fake } = await ready(`mark-name-cold-${crypto.randomUUID()}`, [...CODE_OPS, CODE_NAME_OP, CODE_TITLE_OP]);
    device.send({ type: "remote_mark", hostId: HOST, key: SESSION, name: "Drive 6" });
    await device.drain();
    await vi.waitFor(() => expect(titled(fake)).toHaveLength(1), { timeout: WAIT_MS });
    expect(titled(fake)).toEqual([{ session: SESSION, folder: "~/Developer/site", name: "Drive 6" }]);
    expect(calls(fake)).toEqual([{ session: SESSION, folder: "~/Developer/site", name: "Drive 6" }]);
  });

  it("is not sent to a computer that lists neither op, and a name only the shared record keeps goes there alone", { timeout: TEST_MS }, async () => {
    const old = await ready(`mark-name-name-${crypto.randomUUID()}`, [...CODE_OPS, CODE_NAME_OP]);
    await titles(old.device);
    old.device.send({ type: "remote_mark", hostId: HOST, key: SESSION, name: "Drive 4" });
    await old.device.drain();
    await vi.waitFor(() => expect(calls(old.fake)).toHaveLength(1), { timeout: WAIT_MS });
    expect((await titles(old.device))[SESSION]).toBe("Drive 4");
    expect(titled(old.fake)).toEqual([]);
    expect(calls(old.fake)).toHaveLength(1);
  });

  it("made before the computer lists code_session_title is written to the session's own transcript once it does, and only once", {
    timeout: TEST_MS,
  }, async () => {
    const user = `mark-name-late-${crypto.randomUUID()}`;
    const { device } = await ready(user, CODE_OPS);
    await titles(device);
    device.send({ type: "remote_mark", hostId: HOST, key: SESSION, name: "Drive 5" });
    await device.drain();
    const fake = await linkHost(user, [...CODE_OPS, CODE_TITLE_OP]);
    await device.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"), WAIT_MS);
    await titles(device);
    await vi.waitFor(
      async () => {
        await titles(device);
        expect(titled(fake)).toEqual([{ session: SESSION, folder: "~/Developer/site", name: "Drive 5" }]);
      },
      { timeout: WAIT_MS },
    );
    await titles(device);
    expect(titled(fake)).toHaveLength(1);
  });
});

describe("a name for a session the computer's own list leaves out", () => {
  // The computer lists the live sessions first and at most so many, so an ended session of a person with many live ones is not in it; the data plane lists them all.
  const live: FakeSession[] = Array.from({ length: 4 }, (_, index) => ({
    session: `0a1b2c3d-0000-4000-8000-00000000010${index}`,
    folder: "~/Developer/api",
    first: `Live ${index}`,
    state: "working" as const,
    minutes: index,
  }));
  const ended: FakeSession = { session: SESSION, folder: "~/Developer/site", first: "Throwaway", state: "ended", minutes: 900 };

  it("reaches the session's own transcript, from the app's change frame, through the folder the data plane's list holds", { timeout: TEST_MS }, async () => {
    const user = `mark-name-cap-${crypto.randomUUID()}`;
    const device = await connect(user);
    device.send({ type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "test/1.0", caps: ["remote_marks", "data_plane"] });
    await device.drain();
    const fake = await linkHost(user, [...CODE_OPS, CODE_NAME_OP, CODE_TITLE_OP], { sessions: [...live, ended], listLimit: live.length, data: true });
    await device.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"), WAIT_MS);
    // The device lists through the data plane only, so this object's own list is cold, and its own `code_sessions` cannot show the ended session.
    device.send({ type: "data_open", chan: 1, kind: "remote_list", hostId: HOST });
    await device.until((frame) => frame.type === "data_sessions" && frame.upserts.some((each) => each.session === SESSION), WAIT_MS);
    // The frame `changeFrame` (apps/app marksSync.ts) builds for a rename: the host, the key and the name alone.
    device.send({ type: "remote_mark", hostId: HOST, key: SESSION, name: "Renamed" });
    await device.drain();
    await vi.waitFor(() => expect(titled(fake)).toEqual([{ session: SESSION, folder: "~/Developer/site", name: "Renamed" }]), { timeout: WAIT_MS });
    expect(calls(fake)).toEqual([{ session: SESSION, folder: "~/Developer/site", name: "Renamed" }]);
  });

  it("goes nowhere when neither list holds the session", { timeout: TEST_MS }, async () => {
    const user = `mark-name-none-${crypto.randomUUID()}`;
    const device = await connect(user);
    device.send({ type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "test/1.0", caps: ["remote_marks", "data_plane"] });
    await device.drain();
    const fake = await linkHost(user, [...CODE_OPS, CODE_NAME_OP, CODE_TITLE_OP], { sessions: live, listLimit: live.length, data: true });
    await device.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"), WAIT_MS);
    device.send({ type: "data_open", chan: 1, kind: "remote_list", hostId: HOST });
    await device.until((frame) => frame.type === "data_sessions", WAIT_MS);
    device.send({ type: "remote_mark", hostId: HOST, key: SESSION, name: "Renamed" });
    await device.drain();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(titled(fake)).toEqual([]);
    expect(calls(fake)).toEqual([]);
  });
});
