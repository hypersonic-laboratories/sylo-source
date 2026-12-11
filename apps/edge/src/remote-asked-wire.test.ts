// A send the person asked for goes into a session of theirs as typed words, end to end in a dev user's Sylo (the commands spec, rule 175): limited work (the turn
// listed the sessions first) gives a session of theirs the words Sylo wrote, and no judge reads the person's message.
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
// The checks that read a reply answer as the doing check needs: the reply is work under way, and the claim check finds nothing unbacked.
vi.mock("./turn-host.ts", async () => {
  const { doingRequest } = await import("@sylo/loop/standing");
  const doing = doingRequest("x").system;
  return {
    turnModel: () => model.streamFn,
    labelModel: () => async (request: { readonly system: string }) => ({
      text: request.system === doing ? '{"doing":true}' : '{"unbacked":false}',
      costUsd: 0,
    }),
  };
});

// The judge answers `other` (a session act that is not a send) unless a test says otherwise, and keeps what it was asked; where no loop mode is in effect it must never be made.
const judge = vi.hoisted(() => ({ made: 0, asked: [] as (readonly string[])[], verdict: "other" as "send" | "start" | "other" | "no" }));
vi.mock("./model/sessions-asked-judge.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./model/sessions-asked-judge.ts")>()),
  sessionsAskedJudgeFromEnv: () => {
    judge.made += 1;
    return async (said: readonly string[]) => {
      judge.asked.push(said);
      return judge.verdict;
    };
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
});

const WAIT_MS = 20_000;
const TEST_MS = 60_000;
const SECRET = "s".repeat(43);
const HOST = "mac-a";
const SESSION = "0a1b2c3d-0000-4000-8000-000000000001";
const ASK = "Send a test message into one of my Claude sessions";
const MINE = "Test message from Sylo: please reply with received.";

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

/** A person whose Sylo holds their keys, and has a device and a computer, with a session of theirs, linked to it. */
async function linked(unguarded = false): Promise<{ readonly device: Device; readonly fake: FakeCodeHost; readonly name: string }> {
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
  const fake = new FakeCodeHost({
    hostId: HOST,
    secret: SECRET,
    ops: CODE_OPS,
    sessions: [
      {
        session: SESSION,
        folder: "~/Developer/site",
        first: "Tidy the styles",
        state: "waiting",
        minutes: 1,
        ...(unguarded ? { unguarded: true as const } : {}),
      },
    ],
  });
  new Host(response.webSocket, fake).send(...fake.hello());
  await device.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"), WAIT_MS);
  return { device, fake, name: person.name };
}

const sent = (fake: FakeCodeHost) => fake.said;

/** The turn lists the sessions (so it is limited: their lines are outside content), then writes its own words to the one of theirs. */
const script = () =>
  scriptedModel([{ commands: ["sylo remote status", `sylo remote send --session ${SESSION} --text ${JSON.stringify(MINE)}`] }, { text: ["Sent."] }]);

describe("a send the person asked for", () => {
  afterEach(() => {
    model.streamFn = undefined;
    judge.made = 0;
    judge.asked = [];
    judge.verdict = "other";
  });

  it("goes in Sylo's own words, though the turn listed the sessions, and the judge is not asked", { timeout: TEST_MS }, async () => {
    model.streamFn = script().streamFn;
    const { device, fake } = await linked();
    device.send({ type: "send", clientMessageId: "ask", text: ASK });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "Sent.", WAIT_MS);
    expect(sent(fake)).toEqual([{ to: SESSION, text: `[From your Sylo] ${MINE}` }]);
    // the session's lines were in view (status ran first); with no gates there is no second reading of the person's words, so the judge is not asked
    expect(judge.made).toBe(0);
    expect(judge.asked).toEqual([]);
  });

  // A session that does not ask before it acts refuses Sylo's words (device-host spec, rule 64), unless the person's own clean turn asked for the send (change `host-send-asked`).
  // Every send into a session of theirs goes as typed words (change `lab-sylo-types-words`), so `asked` is not on the wire.
  it("goes into a session that asks nothing when the person asked for it, as typed words", {
    timeout: TEST_MS,
  }, async () => {
    judge.verdict = "send";
    model.streamFn = scriptedModel([
      { commands: ["sylo remote list", `sylo remote send --session ${SESSION} --text ${JSON.stringify(MINE)}`] },
      { text: ["Sent."] },
    ]).streamFn;
    const { device, fake } = await linked(true);
    device.send({ type: "send", clientMessageId: "ask", text: ASK });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "Sent.", WAIT_MS);
    expect(sent(fake)).toEqual([{ to: SESSION, text: `[From your Sylo] ${MINE}` }]);
    expect(fake.calls.filter((call) => call.op === "code_session_send")).toEqual([]);
    expect(fake.calls.filter((call) => call.op === "code_session_type").map((call) => call.args.asked)).toEqual([undefined]);
  });

  it("holds back no read of the session, and the send goes as typed words", { timeout: TEST_MS }, async () => {
    judge.verdict = "send";
    model.streamFn = script().streamFn;
    const { device, fake } = await linked(true);
    device.send({ type: "send", clientMessageId: "ask", text: ASK });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo", WAIT_MS);
    expect(sent(fake)).toEqual([{ to: SESSION, text: `[From your Sylo] ${MINE}` }]);
    expect(fake.calls.filter((call) => call.op === "code_session_send")).toEqual([]);
    expect(fake.calls.filter((call) => call.op === "code_session_type").map((call) => call.args.asked)).toEqual([undefined]);
  });

  it("goes though the turn read something from outside first (a tainted turn into a session that asks nothing)", {
    timeout: TEST_MS,
  }, async () => {
    judge.verdict = "send";
    model.streamFn = scriptedModel([
      { commands: ["sylo files list", `sylo remote send --session ${SESSION} --text ${JSON.stringify(MINE)}`] },
      { text: ["Sent."] },
    ]).streamFn;
    const { device, fake } = await linked(true);
    device.send({ type: "send", clientMessageId: "ask", text: ASK });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo", WAIT_MS);
    expect(sent(fake)).toEqual([{ to: SESSION, text: `[From your Sylo] ${MINE}` }]);
    expect(judge.made).toBe(0);
  });
});
