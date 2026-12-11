// A reply that says work is under way and ran no command ends its turn in lab, which opens no follow-up step to start the session, and no code host is called,
// end to end in a dev user's Sylo. The session a live turn starts with the person's own words is `remote-their-words-wire.test.ts`.
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { decodeToHostFrame, encodeHostFrame } from "@sylo/protocol/client/codec";
import { type HostCallFrame, type HostFrame, PROTOCOL_MINOR, type ToHostFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ROLE_HEADER, USER_ID_HEADER } from "./connect.ts";
import { CODE_OPS, FakeCodeHost } from "./remote-fake-host.ts";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({
  turnModel: () => model.streamFn,
  labelModel: () => async () => ({ text: '{"unbacked":false}', costUsd: 0 }),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

const WAIT_MS = 20_000;
const TEST_MS = 60_000;
const SECRET = "s".repeat(43);
const HOST = "mac-a";
const START = 'sylo remote start --folder "~/Developer/site" --their-words';

/** The scripted code host on a real host connection, as `remote-marks-wire.test.ts` has it. */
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

/** A person whose Sylo works in the lab mode, holds their keys, and has a device and a computer linked to it. */
async function linked(): Promise<{ readonly device: Device; readonly fake: FakeCodeHost; readonly name: string }> {
  const person = new TestPerson();
  const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
  const device = await connect(person.name, modes);
  const welcome = (await device.open(0, PROTOCOL_MINOR)).find((frame) => frame.type === "welcome");
  const { id: _, ...session } = person.session(welcome?.type === "welcome" ? (welcome.activationKey ?? "") : "");
  device.send(session);
  await device.drain();
  const response = await syloStub(modes, person.name).fetch("https://sylo.invalid/connect", {
    headers: { upgrade: "websocket", [USER_ID_HEADER]: person.name, [ROLE_HEADER]: "host" },
  });
  if (response.webSocket === null) {
    throw new Error(`no WebSocket: ${response.status}`);
  }
  const fake = new FakeCodeHost({ hostId: HOST, secret: SECRET, ops: CODE_OPS, sessions: [] });
  new Host(response.webSocket, fake).send(...fake.hello());
  await device.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"), WAIT_MS);
  return { device, fake, name: person.name };
}

const ran = (fake: FakeCodeHost): string[] => fake.calls.filter((call) => call.op === "code_run").map((call) => String(call.args.text));

describe("a reply that says work is under way, with no command", () => {
  afterEach(() => {
    model.streamFn = undefined;
  });

  it("ends the turn in lab: no follow-up step starts the session", { timeout: TEST_MS }, async () => {
    const scripted = scriptedModel([{ text: ["Empiezo esa sesión ahora mismo."] }, { commands: [START] }, { text: ["Started."] }]);
    model.streamFn = scripted.streamFn;
    const { device, fake } = await linked();
    device.send({ type: "send", clientMessageId: "ask", text: "Tidy the footer styles in ~/Developer/site" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.includes("Empiezo"), WAIT_MS);
    // the follow-up step used to come after the turn's end; give it time to come
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    await device.drain();
    expect(ran(fake)).toEqual([]);
    expect(scripted.calls).toHaveLength(1);
  });
});
