// A stop or an interrupt in the person's own words, without the model (the commands spec, rule 176), end to end in a dev user's Sylo with a scripted code host: a typed message
// that is wholly "interrupt it" or "stop the session" in the chat that started exactly one live run is carried out by the edge itself, in the order said, and answered by a
// fixed reply built from the host's answers; every other message, and every message the desk will not take, goes to a turn as it always has. The guards here fail when the
// hook in `Sylo.#admit` or `RemoteDesk.controlFromChat` is loosened: a tap, a quote, a companion's message, a second run, a run of another chat, a run a device started, "it"
// with a task live. A message that asks which of two sessions is the desk's too (it asks, calls nothing), and every message the desk takes is answered once: kept as owed a reply
// before its ack, carried out again after a restart with the same keys, read when answered.
import { abortAllDurableObjects, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { isIntakeCall, type ScriptedModel, scriptedModel, splitModel, textOf } from "@sylo/loop/testing";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { cutAttachment } from "@sylo/protocol/client/attachments";
import { decodeToHostFrame, encodeHostFrame } from "@sylo/protocol/client/codec";
import { COMPANION_MINOR, type HostCallFrame, type HostFrame, PROTOCOL_MINOR, type ToHostFrame, type VoiceFrame } from "@sylo/protocol/client/frames";
import { REMOTE_CALL_MS, REMOTE_LINE_WAIT_MS } from "@sylo/protocol/client/remote-budget";
import { splitTake } from "@sylo/protocol/client/voice";
import { chatSource } from "@sylo/protocol/client/work-source";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { ROLE_HEADER, USER_ID_HEADER } from "./connect.ts";
import type { Transcription } from "./model/transcribe.ts";
import { RemoteDesk } from "./remote.ts";
import { remoteSessions } from "./remote-commands.ts";
import { CODE_OPS, FakeCodeHost } from "./remote-fake-host.ts";
import { PendingControls } from "./session-control-pending.ts";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestBrowser, TestPerson } from "./test-backend.ts";
import { connect, connectCompanion, type Device, drainTasks } from "./test-device.ts";
import { FOLDER, HOST as RIG_HOST, rig } from "./test-remote.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

// A take is written down by a speech-to-text that is the test's own: it says what the test sets.
const speech = vi.hoisted(() => ({ says: "" }));
vi.mock("./model/transcribe.ts", async (original) => {
  const real = await original<typeof import("./model/transcribe.ts")>();
  return { ...real, transcriberFromEnv: () => ({ transcribe: async (): Promise<Transcription> => ({ text: speech.says, seconds: 3, costUsd: 0 }) }) };
});

afterEach(() => {
  vi.restoreAllMocks();
});

const WAIT_MS = 20_000;
const TEST_MS = 90_000;
const SECRET = "s".repeat(43);
const HOST = "mac-a";
const SITE = "~/Developer/site";
const DOCS = "~/Developer/docs";
const START = `sylo remote start --folder "${SITE}" --their-words`;
const START_DOCS = `sylo remote start --folder "${DOCS}" --their-words`;
const TASK = 'sylo task start --title "Site styles" --brief "Tidy the site styles."';

const INTERRUPTED = `Interrupted the Claude Code session in ${SITE}. It's waiting for your next message.`;
const STOPPED = `Stopped the Claude Code session in ${SITE}.`;
const IDLE = `The Claude Code session in ${SITE} wasn't working, so there was nothing to interrupt.`;
const ENDED = `The Claude Code session in ${SITE} had already ended.`;
const UNREACHED_STOP = /^Couldn't reach .*, so the session in .* wasn't stopped\.$/u;

/**
 * The scripted code host on a real host connection, as the real host's link keeps calls (`code-host/src/link.rs`): a call it has answered is answered again from what it kept and
 * a call still running is answered once, when it ends, so no call runs twice. `idle` makes it answer an interrupt as the real host does for a run that was not in a turn,
 * `notRunning` makes it answer a stop as it does for a run that was not running, `holds` makes it keep the answer to the next call of an op until `release`, and `delay` makes
 * every answer slow.
 */
class Host {
  readonly idle: { on: boolean } = { on: false };
  readonly notRunning: { on: boolean } = { on: false };
  /** The ops whose answer waits for `release`. */
  readonly holds = new Map<string, PromiseWithResolvers<void>>();
  /** The calls the host took and answered, by call id (what its link keeps for ten minutes). */
  readonly kept = new Map<string, HostFrame>();
  /** Every call frame the host was sent, answered from what it kept or not. */
  readonly received: HostCallFrame[] = [];
  readonly #running = new Set<string>();
  readonly #fake: FakeCodeHost;
  #socket: WebSocket;
  #answering = Promise.resolve();

  constructor(socket: WebSocket, fake: FakeCodeHost) {
    this.#socket = socket;
    this.#fake = fake;
    this.attach(socket);
  }

  /** The host's link comes up on a new connection (the object restarted, or the computer reconnected); what it kept and what is running goes on. */
  attach(socket: WebSocket): void {
    this.#socket = socket;
    socket.addEventListener("message", (event) => {
      const decoded = decodeToHostFrame(typeof event.data === "string" ? event.data : new Uint8Array(event.data));
      if (!decoded.ok) {
        throw new Error(`the host refused a server frame: ${decoded.code}`);
      }
      const frame: ToHostFrame = decoded.frame;
      if (frame.type === "host_call") {
        this.#take(frame);
      }
    });
    socket.accept();
  }

  /** The answer to the next call of `op` waits until `release(op)`. */
  hold(op: string): void {
    this.holds.set(op, Promise.withResolvers<void>());
  }

  /** Lets the held answer to a call of `op` go. */
  release(op: string): void {
    this.holds.get(op)?.resolve();
  }

  #take(call: HostCallFrame): void {
    this.received.push(call);
    const kept = this.kept.get(call.callId);
    if (kept !== undefined) {
      this.send(kept);
      return;
    }
    if (this.#running.has(call.callId)) {
      return;
    }
    this.#running.add(call.callId);
    this.#answering = this.#answering.then(async () => {
      const { result, reports } = await this.#fake.receive(call);
      const gate = this.holds.get(call.op);
      if (gate !== undefined) {
        await gate.promise;
        this.holds.delete(call.op);
      }
      const said = this.#said(call, result);
      const answer = said === undefined ? result : { ...result, text: `The run ${String(call.args.run)} ${said}.\n` };
      this.#running.delete(call.callId);
      this.kept.set(call.callId, answer);
      this.send(answer, ...reports);
    });
  }

  /** What the real host says of a run that was not in a turn (an interrupt) or not running (a stop), when the test says it was not. */
  #said(call: HostCallFrame, result: HostFrame): string | undefined {
    const done = result.type === "host_result" && result.outcome === "done";
    if (done && this.idle.on && call.op === "code_interrupt") {
      return "was not working, so nothing was sent";
    }
    return done && this.notRunning.on && call.op === "code_stop" ? "was not running" : undefined;
  }

  send(...frames: HostFrame[]): void {
    for (const frame of frames) {
      try {
        this.#socket.send(encodeHostFrame(frame));
      } catch {
        // the link is down: the answer is kept and told again when it is up
      }
    }
  }

  /** The computer goes away. */
  drop(): void {
    this.#socket.close(1000);
  }
}

interface World {
  readonly person: TestPerson;
  readonly backend: TestBackend;
  readonly device: Device;
  readonly fake: FakeCodeHost;
  readonly host: Host;
  readonly name: string;
  readonly activationKey: string;
}

/** The tests' namespace whose object takes its test bindings from `globalThis` (vitest.main.ts `ModesSylo`). */
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };

/**
 * A person whose Sylo holds their keys, with a device and a computer linked to it. With `lab`, their account runs in the object that takes its bindings from
 * `globalThis` (`ModesSylo`); without, in the plain one.
 */
async function linked(scopes?: ConstructorParameters<typeof TestPerson>[0], lab: boolean = false): Promise<World> {
  const person = new TestPerson(scopes);
  const space = lab ? modes : env;
  if (lab) {
  }
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
  const device = await connect(person.name, space);
  const welcome = (await device.open(0, PROTOCOL_MINOR)).find((frame) => frame.type === "welcome");
  const activationKey = welcome?.type === "welcome" ? (welcome.activationKey ?? "") : "";
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  const response = await syloStub(space, person.name).fetch("https://sylo.invalid/connect", {
    headers: { upgrade: "websocket", [USER_ID_HEADER]: person.name, [ROLE_HEADER]: "host" },
  });
  if (response.webSocket === null) {
    throw new Error(`no WebSocket: ${response.status}`);
  }
  const fake = new FakeCodeHost({ hostId: HOST, secret: SECRET, ops: CODE_OPS, sessions: [] });
  const host = new Host(response.webSocket, fake);
  host.send(...fake.hello());
  await device.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"), WAIT_MS);
  // The lane wakes this world's chat when its session goes idle, from an alarm or a timer that can fire during the next test and answer from that test's script:
  // the world is ended with its test, its alarm dropped first so a restarted object has nothing to wake for.
  onTestFinished(async () => {
    await runInDurableObject(syloStub(space, person.name), (_instance, state) => state.storage.deleteAlarm()).catch(() => undefined);
    await abortAllDurableObjects();
  });
  return { person, backend, device, fake, host, name: person.name, activationKey };
}

/** The key-release Worker behind the edge's binding, beside the edge in the tests' Worker (vitest.main.ts). */
const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;

function use(scripted: ScriptedModel): ScriptedModel {
  model.streamFn = scripted.streamFn;
  return scripted;
}

const said = (device: Device, text: string, thread?: string) =>
  device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === text && frame.thread === thread, WAIT_MS);

/** Types `text` in the chat `thread` (the main chat when none) and returns once the object has taken it. */
async function type(
  device: Device,
  id: string,
  text: string,
  thread?: string,
  extra: Partial<Extract<Parameters<Device["send"]>[0], { type: "send" }>> = {},
): Promise<void> {
  device.send({ type: "send", clientMessageId: id, text, ...(thread === undefined ? {} : { thread }), ...extra });
  await device.until((frame) => frame.type === "ack" && frame.clientMessageId === id, WAIT_MS);
}

/** The ops the code host took after the run was started, in order. */
const afterStart = (fake: FakeCodeHost): string[] =>
  fake.calls
    .map((call) => call.op)
    .filter((op) => op === "code_interrupt" || op === "code_stop" || op === "code_send" || op === "code_run" || op === "code_answer")
    .filter((op) => op !== "code_run");

/** Starts a run in the main chat (or `thread`) the way the person asks for one, and waits for the reply that says it started. */
async function started(world: World, id: string, asked: string, said_: string, thread?: string): Promise<void> {
  await type(world.device, id, asked, thread);
  await said(world.device, said_, thread);
}

describe("a stop or an interrupt in the person's own words", () => {
  it("is carried out by the edge, in the order said, with a fixed reply and no turn", { timeout: TEST_MS }, async () => {
    const scripted = use(scriptedModel([{ commands: [START] }, { commands: [START] }, { text: ["Started."] }, { text: ["Welcome."] }]));
    const world = await linked();
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    expect(scripted.calls).toHaveLength(3);
    await type(world.device, "stop-1", "Interrupt the session, then stop it");
    await said(world.device, `${INTERRUPTED}\n${STOPPED}`);
    expect(afterStart(world.fake)).toEqual(["code_interrupt", "code_stop"]);
    expect(world.fake.calls.filter((call) => call.op === "code_interrupt" || call.op === "code_stop").map((call) => call.origin)).toEqual(["turn", "turn"]);
    // no turn took it, and it waits for none: it is not in the queue a restarted Sylo answers its messages from
    const acked = world.device.arrivals.find(({ frame }) => frame.type === "ack" && frame.clientMessageId === "stop-1")?.frame;
    expect(acked?.type).toBe("ack");
    const queued = await runInDurableObject(syloStub(env, world.name), async (_instance, state) =>
      state.storage.sql
        .exec("SELECT seq FROM queue")
        .toArray()
        .map((row) => Number(row.seq)),
    );
    expect(queued).not.toContain(acked?.type === "ack" ? acked.seq : -1);
    await world.device.drain();
    // a turn that was going to take it would have begun by now
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect(scripted.calls).toHaveLength(3);
    expect(world.device.arrivals.some(({ frame }) => frame.type === "message" && frame.from === "sylo" && frame.text === "Welcome.")).toBe(false);
    await type(world.device, "after", "Thanks");
    await said(world.device, "Welcome.");
    expect(scripted.calls).toHaveLength(4);
    // it is history to the turn that follows, never a message that turn is answering (those carry the turn's own suffix)
    const heard = (scripted.calls[3]?.messages ?? []).filter((message) => message.role === "user").map((message) => textOf(message));
    expect(heard.filter((text) => text.includes("Interrupt the session"))).toEqual(["Interrupt the session, then stop it"]);
    expect(heard.at(-1)).toMatch(/^Thanks/u);
    // the same message again (a lost acknowledgement) is the same message: nothing is called twice
    world.device.send({ type: "send", clientMessageId: "stop-1", text: "Interrupt the session, then stop it" });
    await world.device.drain();
    expect(afterStart(world.fake)).toEqual(["code_interrupt", "code_stop"]);
    await drainTasks(world.name);
  });

  it('does not stop a reply in progress, as a bare "stop it" otherwise would: the message is the desk\'s', { timeout: TEST_MS }, async () => {
    const working = Promise.withResolvers<void>();
    const scripted = use(
      scriptedModel([{ commands: [START] }, { commands: [START] }, { text: ["Started."] }, { text: ["Tidying more."], hold: working.promise }]),
    );
    const world = await linked();
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    await type(world.device, "more", "Tidy the header too");
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(4), { timeout: WAIT_MS });
    await type(world.device, "stop-1", "stop it");
    await said(world.device, STOPPED);
    expect(afterStart(world.fake)).toEqual(["code_stop"]);
    working.resolve();
    await said(world.device, "Tidying more.");
    expect(scripted.calls).toHaveLength(4);
    await drainTasks(world.name);
  });

  it("says a run that was not working had nothing to interrupt, and still stops it", { timeout: TEST_MS }, async () => {
    const scripted = use(scriptedModel([{ commands: [START] }, { commands: [START] }, { text: ["Started."] }]));
    const world = await linked();
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    world.host.idle.on = true;
    await type(world.device, "stop-1", "interrupt it, then stop it");
    await said(world.device, `${IDLE}\n${STOPPED}`);
    expect(afterStart(world.fake)).toEqual(["code_interrupt", "code_stop"]);
    expect(scripted.calls).toHaveLength(3);
    await drainTasks(world.name);
  });

  it("is taken for one step alone, in a side chat that started the run, from a dictated message too", { timeout: TEST_MS }, async () => {
    const scripted = use(scriptedModel([{ commands: [START] }, { commands: [START] }, { text: ["Started."] }]));
    const world = await linked();
    await started(world, "ask", "Tidy the footer styles in site", "Started.", "side-1");
    await type(world.device, "stop-1", "Pause it", "side-1");
    await said(world.device, INTERRUPTED, "side-1");
    await type(world.device, "stop-2", "please stop the run now.", "side-1");
    await said(world.device, STOPPED, "side-1");
    expect(afterStart(world.fake)).toEqual(["code_interrupt", "code_stop"]);
    expect(scripted.calls).toHaveLength(3);
    await drainTasks(world.name);
  });

  it("sends no step after a stop that went: the run has ended", { timeout: TEST_MS }, async () => {
    const scripted = use(scriptedModel([{ commands: [START] }, { commands: [START] }, { text: ["Started."] }]));
    const world = await linked();
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    await type(world.device, "stop-1", "stop it, then interrupt it");
    await said(world.device, STOPPED);
    expect(afterStart(world.fake)).toEqual(["code_stop"]);
    expect(scripted.calls).toHaveLength(3);
    await drainTasks(world.name);
  });

  it("in the lab loop mode acts on the most recently active of two live runs, stops only it, and says the other keeps going", {
    timeout: TEST_MS,
  }, async () => {
    const scripted = scriptedModel([
      { commands: [START] },
      { commands: [START] },
      { text: ["Started."] },
      { commands: [START_DOCS] },
      { commands: [START_DOCS] },
      { text: ["Started docs."] },
    ]);
    // a turn in lab reads the person's words first (the intake call): it is answered with nothing to start, and is no step of the script
    const intake = scriptedModel([], { text: [JSON.stringify({ ack: "", items: [] })] }, { answersIntake: true });
    model.streamFn = (modelArg, context, options) =>
      isIntakeCall(context.messages) ? intake.streamFn(modelArg, context, options) : scripted.streamFn(modelArg, context, options);
    const world = await linked(undefined, true);
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    await started(world, "ask-2", "Tidy the docs", "Started docs.");
    const turns = scripted.calls.length;
    await type(world.device, "stop-1", "stop the session");
    await said(world.device, `Stopped the Claude Code session in ${DOCS}.\nThe session in ${SITE} keeps going.`);
    // exactly one stop reached the computer, and no turn took the message
    expect(afterStart(world.fake)).toEqual(["code_stop"]);
    expect(world.fake.calls.filter((call) => call.op === "code_stop")).toHaveLength(1);
    expect(scripted.calls).toHaveLength(turns);
    expect(world.device.arrivals.some(({ frame }) => frame.type === "message" && frame.from === "sylo" && frame.text.startsWith("Which one?"))).toBe(false);
  });

  // trusted-start-17 spec guard 6, end to end: the desk's stop in one message is in the context of the next turn, through the host the edge really builds (`opLedger`).
  it("in the lab loop mode a stop the desk carried out is in the next turn's context, fenced, and the turn can say what happened", {
    timeout: TEST_MS,
  }, async () => {
    const scripted = scriptedModel([{ commands: [START] }, { commands: [START] }, { text: ["Started."] }, { text: ["Yes, the session was stopped."] }]);
    const intake = scriptedModel([], { text: [JSON.stringify({ ack: "", items: [] })] }, { answersIntake: true });
    // The test before this one stops its docs session as it ends; that session's end wakes a turn of its own object later, through the same model. This test
    // never starts docs, so a call that names it is that other object's, and is answered apart rather than taking this script's replies.
    const elsewhere = scriptedModel([], { text: [""] });
    model.streamFn = (modelArg, context, options) => {
      if (isIntakeCall(context.messages)) {
        return intake.streamFn(modelArg, context, options);
      }
      return JSON.stringify(context.messages).includes(DOCS) ? elsewhere.streamFn(modelArg, context, options) : scripted.streamFn(modelArg, context, options);
    };
    const world = await linked(undefined, true);
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    await type(world.device, "stop-1", "stop the session");
    await said(world.device, STOPPED);
    const turns = scripted.calls.length;
    await started(world, "ask-2", "did that stop work?", "Yes, the session was stopped.");
    const seen = (scripted.calls[turns]?.messages ?? []).map(textOf).join("\n");
    expect(seen).toContain("Your Mac and session actions in this conversation");
    // the stop is a row of the desk's ledger, listings and probes around it are not, and all of it sits inside the fence
    expect(seen).toMatch(/<ops>\n[^\n]*\[w\d+\] The run was stopped, done\.[^\n]*\n<\/ops>/u);
    expect(seen).not.toMatch(/\[w\d+\] [^\n]*(code_sessions|code_folders)/u);
    expect(seen).toContain("Never write a row's id to the person");
  });

  it('still leaves "it" to the model when a task of the chat runs, however many runs there are', { timeout: TEST_MS }, async () => {
    const working = Promise.withResolvers<void>();
    const conversation = scriptedModel([
      { commands: [START] },
      { commands: [START] },
      { text: ["Started."] },
      { commands: [START_DOCS] },
      { commands: [START_DOCS] },
      { text: ["Started docs."] },
      { commands: [TASK] },
      { text: ["On it."] },
      { text: ["The ledger task, or which session?"] },
    ]);
    const task = scriptedModel([{ commands: ["sylo time now"], hold: working.promise }, { text: ["Done."] }]);
    model.streamFn = splitModel(conversation, task);
    const world = await linked();
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    await started(world, "ask-2", "Tidy the docs", "Started docs.");
    await type(world.device, "task", "Tidy the site styles for me");
    await said(world.device, "On it.");
    await vi.waitFor(() => expect(task.calls).toHaveLength(1), { timeout: WAIT_MS });
    await type(world.device, "stop-1", "stop it");
    await said(world.device, "The ledger task, or which session?");
    expect(afterStart(world.fake)).toEqual([]);
    working.resolve();
    await world.device.until((frame) => frame.type === "run_end", WAIT_MS);
    await drainTasks(world.name);
  });

  it('takes a dictated message too: a take that says "stop it" is carried out like a typed one', { timeout: TEST_MS }, async () => {
    const scripted = use(scriptedModel([{ commands: [START] }, { commands: [START] }, { text: ["Started."] }]));
    const world = await linked();
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    speech.says = "Stop it.";
    const parts = splitTake(Uint8Array.from({ length: 3000 }, (_, at) => (at * 31 + 1) & 0xff)) ?? [];
    world.device.send(
      ...parts.map(
        (part, at): VoiceFrame => ({
          type: "voice",
          clientMessageId: "voice-1",
          part: at + 1,
          parts: parts.length,
          format: "webm",
          ms: 4200,
          level: 60,
          data: encodeBase64url(part),
        }),
      ),
    );
    await said(world.device, STOPPED);
    expect(afterStart(world.fake)).toEqual(["code_stop"]);
    expect(scripted.calls).toHaveLength(3);
    await drainTasks(world.name);
  });

  it('says a stop the host answered "was not running" found the session already ended, never "Stopped"', { timeout: TEST_MS }, async () => {
    const scripted = use(scriptedModel([{ commands: [START] }, { commands: [START] }, { text: ["Started."] }]));
    const world = await linked();
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    world.host.notRunning.on = true;
    await type(world.device, "stop-1", "stop the session");
    await said(world.device, ENDED);
    expect(world.device.arrivals.some(({ frame }) => frame.type === "message" && frame.from === "sylo" && frame.text === STOPPED)).toBe(false);
    expect(afterStart(world.fake)).toEqual(["code_stop"]);
    expect(scripted.calls).toHaveLength(3);
    await drainTasks(world.name);
  });

  it("goes to a turn when the run is another chat's: a side chat's run from the main chat, and the main chat's from a side chat", {
    timeout: TEST_MS,
  }, async () => {
    for (const [ran, wrote] of [
      ["side-2", undefined],
      [undefined, "side-1"],
    ] as const) {
      const scripted = use(scriptedModel([{ commands: [START] }, { commands: [START] }, { text: ["Started."] }, { text: ["Not from here."] }]));
      const world = await linked();
      await started(world, "ask", "Tidy the footer styles in site", "Started.", ran);
      await type(world.device, "stop-1", "stop the session", wrote);
      await said(world.device, "Not from here.", wrote);
      expect(afterStart(world.fake)).toEqual([]);
      expect(scripted.calls).toHaveLength(4);
      await drainTasks(world.name);
    }
  });

  it("goes to a turn when a device started the run, not this chat", { timeout: TEST_MS }, async () => {
    const scripted = use(scriptedModel([{ text: ["Nothing of mine to stop."] }]));
    const world = await linked();
    world.device.send({ type: "remote_start", requestId: "rq-1", hostId: HOST, folder: SITE, text: "Tidy the footer styles" });
    await world.device.until((frame) => frame.type === "remote_result" && frame.requestId === "rq-1" && frame.outcome === "ok", WAIT_MS);
    await type(world.device, "stop-1", "stop it");
    await said(world.device, "Nothing of mine to stop.");
    expect(afterStart(world.fake)).toEqual([]);
    expect(scripted.calls).toHaveLength(1);
    await drainTasks(world.name);
  });

  it('leaves "it" to the model while a task of the chat runs, and still takes "stop the session"', { timeout: TEST_MS }, async () => {
    const working = Promise.withResolvers<void>();
    const conversation = scriptedModel([
      { commands: [START] },
      { commands: [START] },
      { text: ["Started."] },
      { commands: [TASK] },
      { text: ["On it."] },
      { text: ["The ledger task, or the session?"] },
      { text: ["The model answered a stop of the session it must not see."] },
    ]);
    const task = scriptedModel([{ commands: ["sylo time now"], hold: working.promise }, { text: ["Done."] }]);
    model.streamFn = splitModel(conversation, task);
    const world = await linked();
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    await type(world.device, "task", "Tidy the site styles for me");
    await said(world.device, "On it.");
    await vi.waitFor(() => expect(task.calls).toHaveLength(1), { timeout: WAIT_MS });
    await type(world.device, "stop-1", "stop it");
    await said(world.device, "The ledger task, or the session?");
    expect(afterStart(world.fake)).toEqual([]);
    await type(world.device, "stop-2", "stop the session");
    await said(world.device, STOPPED);
    expect(afterStart(world.fake)).toEqual(["code_stop"]);
    expect(conversation.calls).toHaveLength(6);
    working.resolve();
    await world.device.until((frame) => frame.type === "run_end", WAIT_MS);
    await drainTasks(world.name);
  });

  it("is not taken when it is a steer at a running task: the words are the task's", { timeout: TEST_MS }, async () => {
    const working = Promise.withResolvers<void>();
    const conversation = scriptedModel([{ commands: [START] }, { commands: [START] }, { text: ["Started."] }, { commands: [TASK] }, { text: ["On it."] }]);
    const task = scriptedModel([{ commands: ["sylo time now"], hold: working.promise }, { text: ["Done."] }]);
    model.streamFn = splitModel(conversation, task);
    const world = await linked();
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    await type(world.device, "task", "Tidy the site styles for me");
    const { frame } = await world.device.until((arrival) => arrival.type === "run_start", WAIT_MS);
    const runId = frame.type === "run_start" ? frame.runId : "";
    await said(world.device, "On it.");
    await vi.waitFor(() => expect(task.calls).toHaveLength(1), { timeout: WAIT_MS });
    world.device.send({ type: "steer", clientMessageId: "steer", runId, text: "stop the session" });
    await world.device.until((arrival) => arrival.type === "ack" && arrival.clientMessageId === "steer", WAIT_MS);
    working.resolve();
    await world.device.until((arrival) => arrival.type === "run_end", WAIT_MS);
    expect(afterStart(world.fake)).toEqual([]);
    expect(conversation.calls).toHaveLength(5);
    // the task heard it, as a steer, where it would not have if the desk had taken it
    expect(task.calls.flatMap((call) => call.messages.map((message) => textOf(message))).some((text) => text.includes("stop the session"))).toBe(true);
    await drainTasks(world.name);
  });

  it("is not taken when the words are a tap on a quick reply: a label is no word of theirs", { timeout: TEST_MS }, async () => {
    const scripted = use(scriptedModel([{ commands: [START] }, { commands: [START] }, { text: ["Started."] }, { text: ["A tap is no command."] }]));
    const world = await linked();
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    // a tap on a message the Sylo never offered is read as a tap on an outside offer, as the server decides it (rule 1028)
    await type(world.device, "tap", "Stop it", undefined, { tapped: "no-such-message" });
    await said(world.device, "A tap is no command.");
    expect(afterStart(world.fake)).toEqual([]);
    expect(scripted.calls).toHaveLength(4);
    await drainTasks(world.name);
  });

  it("is not taken when the message is a reply to another: the words quote it", { timeout: TEST_MS }, async () => {
    const scripted = use(scriptedModel([{ commands: [START] }, { commands: [START] }, { text: ["Started."] }, { text: ["A quote is no command."] }]));
    const world = await linked();
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    const reply = await said(world.device, "Started.");
    const messageId = reply.frame.type === "message" && reply.frame.from === "sylo" ? reply.frame.messageId : "";
    await type(world.device, "quote", "stop it", undefined, { replyTo: { messageId, quote: "Started." } });
    await said(world.device, "A quote is no command.");
    expect(afterStart(world.fake)).toEqual([]);
    expect(scripted.calls).toHaveLength(4);
    await drainTasks(world.name);
  });

  it("is not taken when the command is only part of the message", { timeout: TEST_MS }, async () => {
    const scripted = use(scriptedModel([{ commands: [START] }, { commands: [START] }, { text: ["Started."] }, { text: ["Part of a message is no command."] }]));
    const world = await linked();
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    await type(world.device, "part", "stop it and start one in docs");
    await said(world.device, "Part of a message is no command.");
    expect(afterStart(world.fake)).toEqual([]);
    expect(scripted.calls).toHaveLength(4);
    await drainTasks(world.name);
  });

  it("is not taken from a browser under a grant, a companion that may not send remote_interrupt", { timeout: TEST_MS }, async () => {
    const scripted = use(scriptedModel([{ commands: [START] }, { commands: [START] }, { text: ["Started."] }, { text: ["A browser's stop is no command."] }]));
    const world = await linked();
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    await keyRelease.fetch("https://keyrelease.internal/test/up");
    const browser = await TestBrowser.create();
    const grant = world.person.grant(browser.publicKey, {});
    world.backend.putDeposit(world.person, grant);
    const web = await connectCompanion(world.person.name, encodeBase64url(grant.id));
    const welcome = (await web.open(0, COMPANION_MINOR)).find((frame) => frame.type === "welcome");
    const proof = await browser.proof({
      account: world.person.account,
      grant: grant.id,
      activationKey: welcome?.type === "welcome" ? (welcome.activationKey ?? "") : "",
      challenge: welcome?.type === "welcome" ? (welcome.challenge ?? "") : "",
    });
    web.send({ type: "companion", grant: grant.intent, proof });
    await web.answered();
    await type(web, "web-1", "stop the session");
    await said(web, "A browser's stop is no command.");
    expect(afterStart(world.fake)).toEqual([]);
    expect(scripted.calls).toHaveLength(4);
    await drainTasks(world.name);
  });

  it("is not taken when the message carries a file", { timeout: TEST_MS }, async () => {
    const scripted = use(scriptedModel([{ commands: [START] }, { commands: [START] }, { text: ["Started."] }, { text: ["A file with it is no command."] }]));
    const world = await linked(["connectors", "conversation", "core", "files"]);
    const { id: _, ...sub } = world.person.session(world.activationKey, { kind: "sub", scopes: [{ scope: "files", epoch: 1 }] });
    world.device.send(sub);
    await world.device.drain();
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    const bytes = new TextEncoder().encode("a page");
    const cut = cutAttachment(bytes) as string[];
    world.device.send(
      ...cut.map((data, index) => ({
        type: "attach_put" as const,
        opId: `f-1-${index + 1}`,
        attach: "f-1",
        total: bytes.length,
        part: index + 1,
        parts: cut.length,
        name: "f-1.txt",
        mime: "text/plain",
        data,
      })),
    );
    await world.device.until((frame) => frame.type === "attach_result" && frame.opId === `f-1-${cut.length}` && frame.outcome === "done", WAIT_MS);
    await type(world.device, "file", "stop the session", undefined, { attachments: ["f-1"] });
    await said(world.device, "A file with it is no command.");
    expect(afterStart(world.fake)).toEqual([]);
    expect(scripted.calls).toHaveLength(4);
    await drainTasks(world.name);
  });

  it("builds its reply from what the host answered: a computer that cannot be reached is not said to have been told", { timeout: TEST_MS }, async () => {
    const scripted = use(scriptedModel([{ commands: [START] }, { commands: [START] }, { text: ["Started."] }]));
    const world = await linked();
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    world.host.drop();
    await vi.waitFor(
      () => expect(world.device.arrivals.some(({ frame }) => frame.type === "hosts" && frame.hosts.every((each) => each.state !== "ready"))).toBe(true),
      { timeout: WAIT_MS },
    );
    await type(world.device, "stop-1", "stop the session");
    const reply = await world.device.until(
      (frame) => frame.type === "message" && frame.from === "sylo" && /^Couldn't reach .*, so the session in .* wasn't stopped\.$/u.test(frame.text),
      WAIT_MS,
    );
    expect(reply.frame.type === "message" ? reply.frame.text : "").not.toMatch(/Stopped/);
    expect(scripted.calls).toHaveLength(3);
    await drainTasks(world.name);
  });
});

/** The messages the object holds as owed a reply (`session-control-pending.ts`), by `seq`. */
const owed = (name: string): Promise<number[]> =>
  runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const kept: unknown = state.storage.kv.get("pendingControls");
    return Array.isArray(kept) ? kept.map((each: { seq: number }) => each.seq) : [];
  });

/** How many replies of the desk's the transcript holds for the message `seq` (its id is made from the seq, so the reply is one message however often it is said). */
const repliesTo = (name: string, seq: number): Promise<number> =>
  runInDurableObject(syloStub(env, name), async (_instance, state) =>
    Number(state.storage.sql.exec("SELECT COUNT(*) AS n FROM transcript WHERE message_id = ?", `chat-control-${seq}`).one().n),
  );

const seqOf = (device: Device, id: string): number => {
  const acked = device.arrivals.find(({ frame }) => frame.type === "ack" && frame.clientMessageId === id)?.frame;
  return acked?.type === "ack" ? acked.seq : -1;
};

const readSeen = (device: Device, seq: number) =>
  device.until((frame) => frame.type === "message_state" && frame.state === "read" && frame.seqs.includes(seq), WAIT_MS);

/** The next `times` attempts to store a reply of the desk's commit it and then throw, as a break after the write would. */
async function failSaying(name: string, times: number): Promise<void> {
  await runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const real = state.storage.transactionSync.bind(state.storage);
    let left = times;
    vi.spyOn(state.storage, "transactionSync").mockImplementation(((step: () => unknown) => {
      const out = real(step);
      if (left > 0 && Number(state.storage.sql.exec("SELECT COUNT(*) AS n FROM transcript WHERE message_id LIKE 'chat-control-%'").one().n) > 0) {
        left -= 1;
        throw new Error("saying threw");
      }
      return out;
    }) as typeof state.storage.transactionSync);
  });
}

/** A stop of the world's one run that the desk owes a reply for, as `#owe` keeps it: taken `taken` (now by default), with `tries` failures to say it. */
async function oweStop(world: World, seq: number, options: { readonly taken?: number; readonly tries?: number } = {}): Promise<void> {
  const run = [...world.fake.runs.keys()][0] ?? "";
  await runInDurableObject(syloStub(env, world.name), async (_instance, state) => {
    const kept: unknown = state.storage.kv.get("pendingControls");
    const rest = Array.isArray(kept) ? kept : [];
    state.storage.kv.put("pendingControls", [
      ...rest,
      { seq, chat: "", runs: [run], steps: ["stop"], did: [], at: options.taken ?? Date.now(), tries: options.tries ?? 0 },
    ]);
  });
}

/** The object answers the message `seq` if it still owes it a reply, as a replay after a restart does. */
const answerControl = (name: string, seq: number): Promise<void> =>
  runInDurableObject(syloStub(env, name), (instance) => (instance as unknown as { answerControl(seq: number): Promise<void> }).answerControl(seq));

/** The object restarts (a deploy) and the person's device and computer come back: a new connection each, the same host link behind it. */
async function restarted(world: World): Promise<Device> {
  await abortAllDurableObjects();
  const device = await connect(world.name);
  const welcome = (await device.open(0, PROTOCOL_MINOR)).find((frame) => frame.type === "welcome");
  const { id: _, ...session } = world.person.session(welcome?.type === "welcome" ? (welcome.activationKey ?? "") : "");
  device.send(session);
  await device.drain();
  const response = await syloStub(env, world.name).fetch("https://sylo.invalid/connect", {
    headers: { upgrade: "websocket", [USER_ID_HEADER]: world.name, [ROLE_HEADER]: "host" },
  });
  if (response.webSocket === null) {
    throw new Error(`no WebSocket: ${response.status}`);
  }
  world.host.attach(response.webSocket);
  world.host.send(...world.fake.hello());
  return device;
}

describe("a message the desk took is answered, once, whatever happens", () => {
  it("is kept as owed a reply from its ack until the reply is said, and is read once answered", { timeout: TEST_MS }, async () => {
    const scripted = use(scriptedModel([{ commands: [START] }, { commands: [START] }, { text: ["Started."] }]));
    const world = await linked();
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    world.host.hold("code_interrupt");
    await type(world.device, "stop-1", "interrupt it");
    const seq = seqOf(world.device, "stop-1");
    // taken and acknowledged, the computer has not answered: the reply is owed
    await vi.waitFor(() => expect(afterStart(world.fake)).toEqual(["code_interrupt"]), { timeout: WAIT_MS });
    expect(await owed(world.name)).toEqual([seq]);
    expect(world.device.arrivals.some(({ frame }) => frame.type === "message_state" && frame.state === "read" && frame.seqs.includes(seq))).toBe(false);
    world.host.release("code_interrupt");
    await said(world.device, INTERRUPTED);
    await readSeen(world.device, seq);
    expect(await owed(world.name)).toEqual([]);
    expect(await repliesTo(world.name, seq)).toBe(1);
    expect(scripted.calls).toHaveLength(3);
    await drainTasks(world.name);
  });

  it("says the step that threw did not go, and keeps no pending control", { timeout: TEST_MS }, async () => {
    const scripted = use(scriptedModel([{ commands: [START] }, { commands: [START] }, { text: ["Started."] }]));
    const world = await linked();
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    vi.spyOn(RemoteDesk.prototype, "stopRun").mockRejectedValueOnce(new Error("the call threw"));
    await type(world.device, "stop-1", "stop it");
    const reply = await world.device.until((frame) => frame.type === "message" && frame.from === "sylo" && UNREACHED_STOP.test(frame.text), WAIT_MS);
    expect(reply.frame.type === "message" ? reply.frame.text : "").toContain(SITE);
    await readSeen(world.device, seqOf(world.device, "stop-1"));
    expect(await owed(world.name)).toEqual([]);
    expect(afterStart(world.fake)).toEqual([]);
    expect(scripted.calls).toHaveLength(3);
    await drainTasks(world.name);
  });

  it("says the reply again when saying it threw, as the same message: it is in the chat once", { timeout: TEST_MS }, async () => {
    const scripted = use(scriptedModel([{ commands: [START] }, { commands: [START] }, { text: ["Started."] }]));
    const world = await linked();
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    await runInDurableObject(syloStub(env, world.name), async (_instance, state) => {
      const real = state.storage.transactionSync.bind(state.storage);
      let armed = true;
      // the reply is committed and then the step throws, as a break after the write would
      vi.spyOn(state.storage, "transactionSync").mockImplementation(((step: () => unknown) => {
        const out = real(step);
        if (armed && Number(state.storage.sql.exec("SELECT COUNT(*) AS n FROM transcript WHERE message_id LIKE 'chat-control-%'").one().n) > 0) {
          armed = false;
          throw new Error("saying threw");
        }
        return out;
      }) as typeof state.storage.transactionSync);
    });
    await type(world.device, "stop-1", "stop it");
    const seq = seqOf(world.device, "stop-1");
    // the first attempt stored the reply and threw before the devices were told; the retry finds it stored and still tells the device that is open
    await said(world.device, STOPPED);
    await readSeen(world.device, seq);
    expect(await owed(world.name)).toEqual([]);
    expect(await repliesTo(world.name, seq)).toBe(1);
    expect(afterStart(world.fake)).toEqual(["code_stop"]);
    expect(scripted.calls).toHaveLength(3);
    await drainTasks(world.name);
  });

  it("keeps the message owed when saying its reply failed twice, and a restart only says it: one reply, one stop", { timeout: TEST_MS }, async () => {
    const scripted = use(scriptedModel([{ commands: [START] }, { commands: [START] }, { text: ["Started."] }]));
    const world = await linked();
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    await failSaying(world.name, 2);
    await type(world.device, "stop-1", "stop it");
    const seq = seqOf(world.device, "stop-1");
    await vi.waitFor(async () => expect(await owed(world.name)).toEqual([seq]), { timeout: WAIT_MS });
    expect(world.device.arrivals.some(({ frame }) => frame.type === "message_state" && frame.state === "read" && frame.seqs.includes(seq))).toBe(false);
    // the computer did stop the run: the reply that was not said owes the person that
    const device = await restarted(world);
    await said(device, STOPPED);
    await readSeen(device, seq);
    expect(await owed(world.name)).toEqual([]);
    expect(await repliesTo(world.name, seq)).toBe(1);
    expect(afterStart(world.fake)).toEqual(["code_stop"]);
    expect(world.host.received.filter((call) => call.op === "code_stop")).toHaveLength(1);
    expect(scripted.calls).toHaveLength(3);
    await drainTasks(world.name);
  });

  it("gives a reply up after five failures to say it, and an hour after the message", { timeout: TEST_MS }, async () => {
    use(scriptedModel([{ commands: [START] }, { commands: [START] }, { text: ["Started."] }]));
    const world = await linked();
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    await failSaying(world.name, 1000);
    await oweStop(world, 9101, { tries: 4 });
    await answerControl(world.name, 9101);
    expect(await owed(world.name)).toEqual([]);
    await oweStop(world, 9102, { tries: 0 });
    await answerControl(world.name, 9102);
    expect(await owed(world.name)).toEqual([9102]);
    await oweStop(world, 9103, { taken: Date.now() - 61 * 60_000 });
    await answerControl(world.name, 9103);
    expect(await owed(world.name)).toEqual([9102]);
    await drainTasks(world.name);
  });

  it("answers a message once however many replays are scheduled: the second finds nothing owed and calls nothing", { timeout: TEST_MS }, async () => {
    const scripted = use(scriptedModel([{ commands: [START] }, { commands: [START] }, { text: ["Started."] }]));
    const world = await linked();
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    await oweStop(world, 9201);
    await answerControl(world.name, 9201);
    await answerControl(world.name, 9201);
    expect(world.host.received.filter((call) => call.op === "code_stop")).toHaveLength(1);
    expect(await repliesTo(world.name, 9201)).toBe(1);
    expect(await owed(world.name)).toEqual([]);
    expect(scripted.calls).toHaveLength(3);
    await drainTasks(world.name);
  });

  it("does not call a computer again for a message taken more than ten minutes ago: its host no longer remembers the key", { timeout: TEST_MS }, async () => {
    use(scriptedModel([{ commands: [START] }, { commands: [START] }, { text: ["Started."] }]));
    const world = await linked();
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    await oweStop(world, 9301, { taken: Date.now() - 11 * 60_000 });
    await answerControl(world.name, 9301);
    const reply = await world.device.until((frame) => frame.type === "message" && frame.from === "sylo" && UNREACHED_STOP.test(frame.text), WAIT_MS);
    expect(reply.frame.type === "message" ? reply.frame.text : "").toContain(SITE);
    expect(world.host.received.filter((call) => call.op === "code_stop")).toHaveLength(0);
    expect(await owed(world.name)).toEqual([]);
    await drainTasks(world.name);
  });

  it("is carried out again after a restart with the same keys, and answered once", { timeout: TEST_MS }, async () => {
    const scripted = use(scriptedModel([{ commands: [START] }, { commands: [START] }, { text: ["Started."] }]));
    const world = await linked();
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    world.host.hold("code_interrupt");
    await type(world.device, "stop-1", "interrupt it");
    const seq = seqOf(world.device, "stop-1");
    await vi.waitFor(() => expect(afterStart(world.fake)).toEqual(["code_interrupt"]), { timeout: WAIT_MS });
    expect(await owed(world.name)).toEqual([seq]);
    const device = await restarted(world);
    expect(await owed(world.name)).toEqual([seq]);
    world.host.release("code_interrupt");
    await said(device, INTERRUPTED);
    await readSeen(device, seq);
    // the same call again, which the computer answers from what it keeps: it was not run a second time
    expect(afterStart(world.fake)).toEqual(["code_interrupt"]);
    expect(await owed(world.name)).toEqual([]);
    expect(await repliesTo(world.name, seq)).toBe(1);
    // a quiet moment later it has not been said again
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(await repliesTo(world.name, seq)).toBe(1);
    expect(scripted.calls).toHaveLength(3);
    await drainTasks(world.name);
  });

  it("does not make a step again that finished before the restart, even to a computer that has forgotten the call", { timeout: TEST_MS }, async () => {
    const scripted = use(scriptedModel([{ commands: [START] }, { commands: [START] }, { text: ["Started."] }]));
    const world = await linked();
    await started(world, "ask", "Tidy the footer styles in site", "Started.");
    world.host.hold("code_stop");
    await type(world.device, "stop-1", "interrupt it, then stop it");
    const seq = seqOf(world.device, "stop-1");
    await vi.waitFor(() => expect(afterStart(world.fake)).toEqual(["code_interrupt", "code_stop"]), { timeout: WAIT_MS });
    const device = await restarted(world);
    world.host.kept.clear();
    world.host.release("code_stop");
    await said(device, `${INTERRUPTED}\n${STOPPED}`);
    await readSeen(device, seq);
    expect(afterStart(world.fake)).toEqual(["code_interrupt", "code_stop"]);
    expect(await owed(world.name)).toEqual([]);
    expect(await repliesTo(world.name, seq)).toBe(1);
    expect(scripted.calls).toHaveLength(3);
    await drainTasks(world.name);
  });
});

describe("the desk's claim on a message (RemoteDesk.controlFromChat)", () => {
  /** A run the chat `thread` started (the main chat when none), through the commands as the loop gives them. */
  const startedIn = async (r: Awaited<ReturnType<typeof rig>>, thread: string | undefined): Promise<string> => {
    const sessions = remoteSessions(r.remote, {
      persons: () => true,
      origin: "turn",
      source: () => chatSource("person", thread === undefined ? {} : { thread }),
    });
    const result = await sessions.start(
      { hostId: RIG_HOST, folder: FOLDER, text: "Tidy the footer", mode: "default" },
      `start-${thread ?? "main"}-${crypto.randomUUID()}`,
      new AbortController().signal,
    );
    if (result.outcome !== "started") {
      throw new Error(`no run: ${result.outcome}`);
    }
    return result.run;
  };

  it("acts on exactly one live run of the chat, asks for two, and takes nothing for none, for another chat's, or for one a device started", async () => {
    const r = await rig({ script: [{ wait: true }, { wait: true }, { wait: true }] });
    expect(r.remote.controlFromChat("", ["stop"], "session", false)).toBeUndefined();
    await r.ask({ type: "remote_start", requestId: "rq-1", hostId: RIG_HOST, folder: FOLDER, text: "Started at the computer" });
    expect(r.remote.controlFromChat("", ["stop"], "session", false)).toBeUndefined();
    await startedIn(r, "side-1");
    expect(r.remote.controlFromChat("", ["stop"], "session", false)).toBeUndefined();
    expect(r.remote.controlFromChat("side-1", ["stop"], "session", false)).toBeDefined();
    await startedIn(r, "side-1");
    // two: the desk takes the message, makes no step, and asks
    const two = r.remote.controlFromChat("side-1", ["stop"], "session", false);
    expect(two?.plan.steps).toEqual([]);
    expect(two?.plan.runs).toHaveLength(2);
    const calls = vi.spyOn(r.fake, "receive");
    expect(await two?.carryOut(9)).toBe(`Which one? This chat has 2 Claude Code sessions going: ${FOLDER}.`);
    expect(calls).not.toHaveBeenCalled();
    // "it" with a task of the chat live is the model's, however many runs there are
    expect(r.remote.controlFromChat("side-1", ["stop"], "it", true)).toBeUndefined();
  });

  /** A run the chat `thread` started in `folder`, with the desk's clock at `at` as it started. */
  const startedAt = async (r: Awaited<ReturnType<typeof rig>>, thread: string, folder: string, at: number): Promise<string> => {
    r.now = at;
    const sessions = remoteSessions(r.remote, { persons: () => true, origin: "turn", source: () => chatSource("person", { thread }) });
    const result = await sessions.start(
      { hostId: RIG_HOST, folder, text: "Tidy", mode: "default" },
      `start-${folder}-${crypto.randomUUID()}`,
      new AbortController().signal,
    );
    if (result.outcome !== "started") {
      throw new Error(`no run: ${result.outcome}`);
    }
    return result.run;
  };

  it("with `latest` acts on the run heard from last, the later start among runs heard at once, and names the others as going on", async () => {
    const r = await rig({ script: [{ wait: true }, { wait: true }, { wait: true }] });
    // the first run was heard from after the second one started, so it is the one in use
    const first = await startedAt(r, "side-1", "~/a", 2_000_000);
    const second = await startedAt(r, "side-1", "~/b", 1_000_000);
    const third = await startedAt(r, "side-1", "~/c", 1_000_000);
    const calls = vi.spyOn(r.fake, "receive");
    const control = r.remote.controlFromChat("side-1", ["stop"], "session", false, true);
    expect(control?.plan.runs).toEqual([first]);
    expect(control?.plan.others).toEqual([third, second]);
    expect(await control?.carryOut(31)).toBe("Stopped the Claude Code session in ~/a.\nThe sessions in ~/c and ~/b keep going.");
    // The desk's own stop goes through the one seam, so the next turn can cite it: a done row for this run, not a stop the history never saw.
    expect(r.remote.opRows()).toContainEqual(expect.objectContaining({ op: "code_stop", target: first, outcome: "done" }));
    expect(calls.mock.calls.map(([call]) => [call.op, call.args.run])).toEqual([["code_stop", r.fake.calls.find((call) => call.op === "code_stop")?.args.run]]);
    expect(calls).toHaveBeenCalledTimes(1);
    // of runs heard at one moment, the later start
    const r2 = await rig({ script: [{ wait: true }, { wait: true }] });
    await startedAt(r2, "side-1", "~/a", 1_000_000);
    const later = await startedAt(r2, "side-1", "~/b", 1_000_000);
    expect(r2.remote.controlFromChat("side-1", ["interrupt"], "session", false, true)?.plan.runs).toEqual([later]);
    // the other one is named singly
    expect(await r2.remote.controlFromChat("side-1", ["interrupt"], "session", false, true)?.carryOut(32)).toBe(
      "Interrupted the Claude Code session in ~/b. It's waiting for your next message.\nThe session in ~/a keeps going.",
    );
  });

  it("without `latest` asks which one for two runs and calls nothing, and with `latest` and one run is as it always was", async () => {
    const r = await rig({ script: [{ wait: true }, { wait: true }] });
    await startedAt(r, "side-1", "~/a", 1_000_000);
    const one = r.remote.controlFromChat("side-1", ["stop"], "session", false, true);
    expect(one?.plan.others).toBeUndefined();
    expect(r.remote.controlFromChat("side-1", ["stop"], "session", false)?.plan).toEqual(one?.plan);
    await startedAt(r, "side-1", "~/b", 1_100_000);
    const calls = vi.spyOn(r.fake, "receive");
    for (const control of [
      r.remote.controlFromChat("side-1", ["stop"], "session", false),
      r.remote.controlFromChat("side-1", ["stop"], "session", false, false),
    ]) {
      expect(control?.plan.steps).toEqual([]);
      expect(control?.plan.others).toBeUndefined();
      expect(await control?.carryOut(33)).toBe("Which one? This chat has 2 Claude Code sessions going: ~/a and ~/b.");
    }
    expect(calls).not.toHaveBeenCalled();
    // "it" with a task of the chat live stays the model's however many runs there are
    expect(r.remote.controlFromChat("side-1", ["stop"], "it", true, true)).toBeUndefined();
  });

  it("keeps the runs it did not act on across a restart, and says them when making the steps threw", async () => {
    const r = await rig({ script: [{ wait: true }, { wait: true }] });
    await startedAt(r, "side-1", "~/a", 1_000_000);
    await startedAt(r, "side-1", "~/b", 1_100_000);
    const control = r.remote.controlFromChat("side-1", ["interrupt"], "session", false, true) as NonNullable<ReturnType<typeof r.remote.controlFromChat>>;
    const kv = new Map<string, unknown>();
    const pending = new PendingControls({ get: (key) => kv.get(key), put: (key, value) => void kv.set(key, value) });
    pending.keep(7, control.plan, 1);
    expect(pending.of(7)?.others).toEqual(control.plan.others);
    // a message kept before this field existed has none
    pending.keep(8, { chat: "side-1", runs: ["x"], steps: ["stop"] }, 1);
    expect(pending.of(8)?.others).toBeUndefined();
    // the reply when making the steps threw still says what was left alone
    expect(r.remote.controlReply(control.plan, [])).toBe("Couldn't reach Test Mac, so the session in ~/b wasn't interrupted.\nThe session in ~/a keeps going.");
  });

  it("waits for the computer to reconnect before a replay makes a step, but for none before the question which one", async () => {
    const r = await rig({ script: [{ wait: true }, { wait: true }] });
    await startedIn(r, "side-1");
    const step = r.remote.controlFromChat("side-1", ["stop"], "session", false);
    await startedIn(r, "side-1");
    const ask = r.remote.controlFromChat("side-1", ["stop"], "session", false);
    r.hosts.closed(RIG_HOST);
    let began = performance.now();
    await r.remote.awaitComputer((ask as NonNullable<typeof ask>).plan, 2000);
    expect(performance.now() - began).toBeLessThan(500);
    began = performance.now();
    await r.remote.awaitComputer((step as NonNullable<typeof step>).plan, 600);
    expect(performance.now() - began).toBeGreaterThanOrEqual(500);
  });

  it("takes one step or two, never none or three", async () => {
    const r = await rig({ script: [{ wait: true }] });
    await startedIn(r, undefined);
    expect(r.remote.controlFromChat("", [], "session", false)).toBeUndefined();
    expect(r.remote.controlFromChat("", ["interrupt", "stop"], "session", false)).toBeDefined();
    expect(r.remote.controlFromChat("", ["interrupt", "stop", "stop"], "session", false)).toBeUndefined();
  });

  it('takes "it" only when no task of the chat runs, and the session either way', async () => {
    const r = await rig({ script: [{ wait: true }] });
    await startedIn(r, undefined);
    expect(r.remote.controlFromChat("", ["interrupt"], "it", true)).toBeUndefined();
    expect(r.remote.controlFromChat("", ["interrupt"], "it", false)).toBeDefined();
    expect(r.remote.controlFromChat("", ["interrupt"], "session", true)).toBeDefined();
  });

  it("makes each step the same call again for the same message, and another for the next", async () => {
    const r = await rig({ script: [{ wait: true }] });
    await startedIn(r, undefined);
    const control = r.remote.controlFromChat("", ["interrupt"], "session", false);
    const received = vi.spyOn(r.fake, "receive");
    await control?.carryOut(5);
    await control?.carryOut(5);
    await control?.carryOut(6);
    const ids = received.mock.calls.map(([call]) => call.callId);
    expect(ids).toHaveLength(3);
    expect(ids[0]).toBe(ids[1]);
    expect(ids[2]).not.toBe(ids[0]);
  });
  it("gives each step a clock of its own: a slow interrupt does not use up the stop's time", async () => {
    const r = await rig({ script: [{ wait: true }] });
    await startedIn(r, undefined);
    const control = r.remote.controlFromChat("", ["interrupt", "stop"], "session", false);
    // the clocks run a hundredth as long as the desk sets them, and the computer takes 200 ms to answer each call: two of those do not fit in one clock, one fits in each
    const timers: number[] = [];
    const real = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      timers.push(ms);
      return real(Math.round(ms / 100));
    });
    const receive = r.fake.receive.bind(r.fake);
    vi.spyOn(r.fake, "receive").mockImplementation(async (call) => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      return receive(call);
    });
    const reply = await control?.carryOut(11);
    expect(reply).toBe(`Interrupted the Claude Code session in ${FOLDER}. It's waiting for your next message.\nStopped the Claude Code session in ${FOLDER}.`);
    expect(timers.filter((ms) => ms === REMOTE_LINE_WAIT_MS + REMOTE_CALL_MS)).toHaveLength(2);
  });

  it("does not make a step again that its progress says finished, and keeps the progress as each step does", async () => {
    const r = await rig({ script: [{ wait: true }] });
    await startedIn(r, undefined);
    const control = r.remote.controlFromChat("", ["interrupt", "stop"], "session", false);
    const received = vi.spyOn(r.fake, "receive");
    const saved: (readonly string[])[] = [];
    const reply = await control?.carryOut(12, { did: ["interrupted"], save: (did) => void saved.push(did) });
    expect(received.mock.calls.map(([call]) => call.op)).toEqual(["code_stop"]);
    expect(saved).toEqual([["interrupted", "stopped"]]);
    expect(reply).toBe(`Interrupted the Claude Code session in ${FOLDER}. It's waiting for your next message.\nStopped the Claude Code session in ${FOLDER}.`);
  });

  it("builds the reply of a control whose steps threw from what finished: the rest did not go", async () => {
    const r = await rig({ script: [{ wait: true }] });
    await startedIn(r, undefined);
    const control = r.remote.controlFromChat("", ["interrupt", "stop"], "session", false);
    const reply = r.remote.controlReply((control as NonNullable<typeof control>).plan, ["idle"]);
    expect(reply.split("\n")[0]).toBe(`The Claude Code session in ${FOLDER} wasn't working, so there was nothing to interrupt.`);
    expect(reply.split("\n")[1]).toMatch(/^Couldn't reach .*, so the session in .* wasn't stopped\.$/u);
    expect(r.remote.controlReply((control as NonNullable<typeof control>).plan, [])).not.toMatch(/Stopped|Interrupted/u);
  });
});
