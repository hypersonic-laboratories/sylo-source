// E3 (change lab-remote-quiet-words), a pin: a turn after a turn that read a session (`sylo remote read`) is limited, at the edge, end to end in a lab Sylo with a scripted
// Mac. The read is outside content (`readsOutside`), its reply is noted, and the next turn replays it (`feedReplayMarkOf`), so `Sylo.#limited` is true and that
// turn gets no `asked`. This is the tainted-words wall (device-host rule 64, the security floor): it is not relaxed here, and a change
// that relaxes it must change this test on purpose. A clean turn with no read before it gets `asked`.

import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { readingModel, type Scripted } from "@sylo/loop/testing";
import { decodeToHostFrame, encodeHostFrame } from "@sylo/protocol/client/codec";
import { DETAILS_MINOR } from "@sylo/protocol/client/details";
import type { ClientFrame, HostCallFrame, HostFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ROLE_HEADER, USER_ID_HEADER } from "./connect.ts";
import { FakeCodeHost } from "./remote-fake-host.ts";
import type { Sylo } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const wire = vi.hoisted(() => ({ model: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({
  turnModel: () => wire.model,
  toolModel: () => undefined,
  labelModel: () => undefined,
}));

// The judge of what the person asked of a session reads a send in "tell ..." and "send ...", and nothing in a read ask (the real one is the live eval's).
vi.mock("./model/sessions-asked-judge.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("./model/sessions-asked-judge.ts")>();
  return {
    ...real,
    sessionsAskedJudgeFromEnv: () => async (said: readonly string[]) => (said.some((each) => /\b(tell|send)\b/iu.test(each)) ? "send" : "no"),
  };
});

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const SESSION = "0a1b2c3d-0000-4000-8000-000000000001";
const FOLDER = "~/Developer/quoll-workspace";
const SECRET = "s".repeat(43);

afterEach(() => {
  vi.restoreAllMocks();
});

/** The scripted Mac on a real host connection: it answers each call the Sylo sends. */
function macOn(socket: WebSocket, fake: FakeCodeHost): void {
  let answering = Promise.resolve();
  socket.addEventListener("message", (event) => {
    const decoded = decodeToHostFrame(typeof event.data === "string" ? event.data : new Uint8Array(event.data));
    if (!decoded.ok) {
      throw new Error(`the host refused a server frame: ${decoded.code}`);
    }
    if (decoded.frame.type === "host_call") {
      const call: HostCallFrame = decoded.frame;
      answering = answering.then(async () => {
        const { result, reports } = await fake.receive(call);
        for (const frame of [result, ...reports] as HostFrame[]) {
          socket.send(encodeHostFrame(frame));
        }
      });
    }
  });
  socket.accept();
  for (const frame of fake.hello()) {
    socket.send(encodeHostFrame(frame));
  }
}

async function open(): Promise<{ device: Device; fake: FakeCodeHost }> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : Promise.resolve(new Response("", { status: 404 }));
  });
  const device = await connect(person.name, modes);
  const frames = await device.open(0, DETAILS_MINOR);
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...signed } = person.session(key);
  device.send(signed as ClientFrame);
  await device.drain();
  device.send({ type: "profile", name: "Maple", character: "hedgehog" });
  await device.until((frame) => frame.type === "profile");
  const stub = modes.SYLO.get(modes.SYLO.idFromName(person.name)) as DurableObjectStub<Sylo>;
  const response = await stub.fetch("https://sylo.invalid/connect", {
    headers: { upgrade: "websocket", [USER_ID_HEADER]: person.name, [ROLE_HEADER]: "host" },
  });
  if (response.webSocket === null) {
    throw new Error(`no host socket: ${response.status}`);
  }
  const fake = new FakeCodeHost({
    hostId: "mac-a",
    secret: SECRET,
    script: [],
    sessions: [{ session: SESSION, folder: FOLDER, first: "Keep the QUOLL build moving", state: "waiting", minutes: 4, unguarded: true }],
  });
  macOn(response.webSocket, fake);
  await device.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"), 15_000);
  return { device, fake };
}

let sends = 0;

/** One message of the person's, answered by `script` and then "End n.": what each command's result said. */
async function turn(device: Device, text: string, script: Scripted[]): Promise<string[]> {
  sends += 1;
  const end = `End ${sends}.`;
  const model = readingModel((_results, call) => script[call - 1] ?? { text: [end] });
  wire.model = model.streamFn;
  device.send({ type: "send", clientMessageId: `m-${sends}`, text });
  await device.until((frame: ServerFrame) => frame.type === "message" && frame.from === "sylo" && frame.text.includes(end), 30_000);
  const last = model.calls.at(-1)?.messages ?? [];
  return last
    .slice(last.findLastIndex((message) => message.role === "user"))
    .flatMap((message) => (message.role === "toolResult" ? [message.content.map((part) => (part.type === "text" ? part.text : "")).join("")] : []));
}

const send = (text: string) => `sylo remote send --session ${SESSION} --text ${JSON.stringify(text)}`;

const asks = (fake: FakeCodeHost) => fake.calls.filter((call) => call.op === "code_session_send").map((call) => call.args.asked);
const typed = (fake: FakeCodeHost) => fake.calls.filter((call) => call.op === "code_session_type").length;

describe("E3: the turn after one that read a session is not limited in the lab mode, which has no gates, and its send goes as typed words", () => {
  it("sends into a session that asks nothing from a clean turn, and from the turn after a session read too", async () => {
    const { device, fake } = await open();
    const clean = "Hello from the model, clean turn.";
    await turn(device, "tell the QUOLL session hello", [{ commands: [send(clean)] }]);
    // lab gives every send into a session of theirs as typed words (change `lab-sylo-types-words`)
    expect(asks(fake)).toEqual([]);
    expect(typed(fake)).toBe(1);
    expect(fake.said.map((each) => each.text)).toEqual([`[From Maple] ${clean}`]);

    await turn(device, "Read the latest page of my QUOLL session", [{ commands: [`sylo remote read --session ${SESSION}`] }]);
    // the replayed read of the turn before narrows nothing in lab
    const results = await turn(device, "Now send it a short hello", [{ commands: [send("Hello from the model, after a read.")] }]);
    expect(asks(fake)).toEqual([]);
    expect(typed(fake)).toBe(2);
    expect(fake.said).toHaveLength(2);
    expect(results.join("\n")).not.toContain("Nothing went to that session.");
  }, 90_000);
});
