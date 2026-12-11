// A turn that cancels a task carries what the person asked that task (commands spec, rule 175), end to end in a dev user's Sylo: the asks are the person's own messages the
// task was started and steered with, kept before the stop (`#keepingAsks`) and read only by `sylo remote`. A turn that cancels nothing carries only its own messages.
import { env } from "cloudflare:workers";
import { theirWordsText } from "@sylo/cli/remote";
import type { StreamFn } from "@sylo/loop/agent-run";
import { readingModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { decodeToHostFrame, encodeHostFrame } from "@sylo/protocol/client/codec";
import { type HostCallFrame, type HostFrame, PROTOCOL_MINOR, type ToHostFrame } from "@sylo/protocol/client/frames";
import { senderTag } from "@sylo/protocol/client/remote-said";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ROLE_HEADER, USER_ID_HEADER } from "./connect.ts";
import { CODE_OPS, FakeCodeHost } from "./remote-fake-host.ts";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device, drainTasks } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

const WAIT_MS = 20_000;
const TEST_MS = 60_000;
const SECRET = "s".repeat(43);
const HOST = "mac-a";
const START = 'sylo remote start --folder "~/Developer/site" --their-words';

/** The words a session is given: the person's own, under the line that says your Sylo sent them. */
const given = (messages: readonly string[]): string => `${senderTag("")}${theirWordsText(messages)}`;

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

/** A person whose Sylo holds their keys (so a consequential command is carried out, not refused), with a device and a computer linked to it. */
async function linked(
  sessions: ConstructorParameters<typeof FakeCodeHost>[0]["sessions"] = [],
): Promise<{ readonly device: Device; readonly fake: FakeCodeHost; readonly name: string }> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
  const device = await connect(person.name);
  const welcome = (await device.open(0, PROTOCOL_MINOR)).find((frame) => frame.type === "welcome");
  const { id: _, ...session } = person.session(welcome?.type === "welcome" ? (welcome.activationKey ?? "") : "");
  device.send(session);
  await device.drain();
  const fake = await joined(device, person.name, HOST, sessions);
  return { device, fake, name: person.name };
}

/** Another computer of the person's, linked and ready. */
async function joined(
  device: Device,
  name: string,
  hostId: string,
  sessions: ConstructorParameters<typeof FakeCodeHost>[0]["sessions"] = [],
): Promise<FakeCodeHost> {
  const response = await syloStub(env, name).fetch("https://sylo.invalid/connect", {
    headers: { upgrade: "websocket", [USER_ID_HEADER]: name, [ROLE_HEADER]: "host" },
  });
  if (response.webSocket === null) {
    throw new Error(`no WebSocket: ${response.status}`);
  }
  const fake = new FakeCodeHost({ hostId, secret: SECRET, ops: CODE_OPS, sessions });
  new Host(response.webSocket, fake).send(...fake.hello());
  await device.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.hostId === hostId && each.state === "ready"), WAIT_MS);
  return fake;
}

const ran = (fake: FakeCodeHost): string[] => fake.calls.filter((call) => call.op === "code_run").map((call) => String(call.args.text));

const SITE = "0a1b2c3d-0000-4000-8000-0000000000a1";
const said = (fake: FakeCodeHost) => fake.said;
const CANCEL = (id: string) => `sylo task cancel --id ${id}`;

/** A task the person asked for ("Tidy the site styles") that is held working, then a second message of theirs whose turn runs `commands` with the task's id. */
async function afterTask(
  second: (task: string) => string[],
  endAfter: string,
  sessions: ConstructorParameters<typeof FakeCodeHost>[0]["sessions"] = [],
): Promise<{ readonly fake: FakeCodeHost; readonly name: string }> {
  const working = Promise.withResolvers<void>();
  let task = "";
  let step = 0;
  const conversation = readingModel((results, call) => {
    if (call === 1) {
      return { commands: ['sylo task start --title "Site styles" --brief "Tidy the site styles."'] };
    }
    if (call === 2) {
      task = results.at(-1)?.match(/never for them: (\S+)/)?.[1] ?? "";
      return { text: ["On it."] };
    }
    const commands = second(task);
    step += 1;
    return step <= commands.length ? { commands: [commands[step - 1] as string] } : { text: [endAfter] };
  });
  const tidy = scriptedModel([{ commands: ["sylo time now"], hold: working.promise }, { text: ["Stopped."] }]);
  model.streamFn = splitModel(conversation, tidy);
  const { device, fake, name } = await linked(sessions);
  device.send({ type: "send", clientMessageId: "ask", text: "Tidy the site styles" });
  await device.until((arrival) => arrival.type === "message" && arrival.from === "sylo" && arrival.text === "On it.", WAIT_MS);
  await vi.waitFor(() => expect(tidy.calls).toHaveLength(1), { timeout: WAIT_MS });
  device.send({ type: "send", clientMessageId: "again", text: "Stop that and start the footer fix in site" });
  await device.until((arrival) => arrival.type === "message" && arrival.from === "sylo" && arrival.text === endAfter, WAIT_MS);
  working.resolve();
  await drainTasks(name);
  return { fake, name };
}

describe("a turn that cancels a task", () => {
  it("carries what the person asked that task, before its own messages, in a start", { timeout: TEST_MS }, async () => {
    // each command is given twice: a command's manual is read in a run before the command is used
    const { fake } = await afterTask((task) => [CANCEL(task), START, START], "Done.");
    expect(ran(fake)).toEqual([given(["Tidy the site styles", "Stop that and start the footer fix in site"])]);
  });

  it("carries it in a send to the session the person's message names, and carries nothing of a task it did not cancel there", {
    timeout: TEST_MS,
  }, async () => {
    const sessions = [{ session: SITE, folder: "~/Developer/site", first: "Keep the site tidy", state: "waiting" as const, minutes: 5 }];
    const send = `sylo remote send --session ${SITE} --their-words`;
    const { fake } = await afterTask((task) => [CANCEL(task), send, send], "Done.", sessions);
    // a send of the same words into a session is not kept from going twice, so each entry is the one text
    const sent = said(fake);
    expect(sent).not.toEqual([]);
    expect(sent.every((each) => each.to === SITE && each.text === given(["Tidy the site styles", "Stop that and start the footer fix in site"]))).toBe(true);
    const { fake: plain } = await afterTask(() => [send, send], "Done.", sessions);
    expect(said(plain)).not.toEqual([]);
    expect(said(plain).every((each) => each.to === SITE && each.text === given(["Stop that and start the footer fix in site"]))).toBe(true);
  });

  it("carries nothing of a task it did not cancel: only its own messages go", { timeout: TEST_MS }, async () => {
    const { fake } = await afterTask(() => [START, START], "Done.");
    expect(ran(fake)).toEqual([given(["Stop that and start the footer fix in site"])]);
  });
});
