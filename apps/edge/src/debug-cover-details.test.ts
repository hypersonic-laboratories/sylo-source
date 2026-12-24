// Personal Info in diagnostic traces (client protocol, rule 649), in workerd: a detail `sylo details` hands the model or is given is in no trace of the turn, the
// task or the routine's run that read or kept it, from there on, and the conversation is not marked, so a later turn keeps its whole trace. The object is
// `DebugSylo` (vitest.main.ts).
import { abortAllDurableObjects, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SyloCrypto, type TraceKey } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import type { StreamFn } from "@sylo/loop/agent-run";
import { firstAsked, type Scripted, scriptedModel, splitModel } from "@sylo/loop/testing";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { RoutineCardFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STORAGE_START_KEY } from "./approvals.ts";
import { PlainStore } from "./plain-store.ts";
import { DEFAULTS_SEEDED_KEY } from "./routines.ts";
import { SERVER_MINOR, type Sylo, syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const wire = vi.hoisted(() => ({ model: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => wire.model, toolModel: () => undefined, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

const MARKER = "quollzib";
const ADDRESS = `${MARKER} Street`;
const WAIT_MS = 20_000;
const MINUTE = 60_000;
const LIST = "sylo details list";
const told: Scripted = { text: [`It goes to ${ADDRESS}.`] };
const team: TraceKey = SyloCrypto.instantiate(cryptoModule, { environment: "local" }).createTraceKey();
const traced = globalThis as { debugTeamRecipient?: string; debugAccounts?: string };
traced.debugTeamRecipient = encodeBase64url(team.public);
const debugging = { ...env, SYLO: (env as unknown as { SYLO_DEBUG: typeof env.SYLO }).SYLO_DEBUG };
const stubOf = (name: string): DurableObjectStub<Sylo> => syloStub(debugging, name);

interface Opened {
  readonly kind: string;
  readonly text: string;
}

/** Every trace `account` keeps, opened with the team's key, the oldest first. */
async function tracesOf(name: string, account = name): Promise<Opened[]> {
  const read = await stubOf(name).debugTraces(name, 0);
  if (read === "refused") {
    throw new Error("the traces were refused");
  }
  return read.traces.map(({ id, kind, sealed }) => {
    const opened = team.open({ account, id, envelope: decodeBase64url(sealed) ?? new Uint8Array() });
    if (!opened.ok) {
      throw new Error("a trace did not open");
    }
    return { kind, text: new TextDecoder().decode(opened.plaintext) };
  });
}

/** Waits for `count` traces of `kind`, and returns them. */
const kept = (name: string, kind: string, count: number, account = name): Promise<string[]> =>
  vi.waitFor(async () => {
    const texts = (await tracesOf(name, account)).filter((each) => each.kind === kind).map((each) => each.text);
    expect(texts).toHaveLength(count);
    return texts;
  }, WAIT_MS);

/** Keeps the address in Personal Info, as the person's own device does. */
async function keepsAddress(device: Device): Promise<void> {
  device.send({ type: "profile", name: "Maple", character: "hedgehog" });
  await device.until((frame) => frame.type === "profile", WAIT_MS);
  device.send({ type: "detail_op", opId: "d-1", op: "put", detail: { type: "address", value: ADDRESS, label: "Home" } });
  await device.until((frame) => frame.type === "details", WAIT_MS);
}

async function person(name: string, caps?: readonly string[]): Promise<Device> {
  traced.debugAccounts = name;
  const device = await connect(name, debugging);
  await device.open(0, SERVER_MINOR, undefined, caps);
  return device;
}

const commandsOf = (trace: string): (string | undefined)[] => (JSON.parse(trace) as { commands: { action?: string }[] }).commands.map(({ action }) => action);

/**
 * Holds that Personal Info changed what traces keep and nothing else: neither the conversation nor any work is marked as one that carries a sensitive fact, and the memory
 * sweep and the summaries (one mark for both) still read each of Sylo's messages `said`.
 */
async function leavesUnmarked(device: Device, name: string, said: readonly string[]): Promise<void> {
  const marks = await runInDurableObject(stubOf(name), (_instance, state) =>
    ["debug_mode.tainted", "debug_mode.sensitive_runs", "debug_mode.open"].map((key) => state.storage.kv.get<unknown[]>(key) ?? []),
  );
  expect(marks).toEqual([[], [], []]);
  for (const text of said) {
    const arrived = await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.includes(text), WAIT_MS);
    const seq = arrived.frame.type === "message" ? arrived.frame.seq : 0;
    expect([text, await stubOf(name).leftOutOfSweep(seq)]).toEqual([text, false]);
  }
}

/** The id of the task titled `title`, from the frame that said it started. */
function idOf(device: Device, title: string): string {
  const started = device.arrivals.flatMap(({ frame }) => (frame.type === "run_start" && frame.title === title ? [frame.runId] : []));
  return started[0] ?? "";
}

describe("the traces of work that read or kept Personal Info", { timeout: 60_000 }, () => {
  it("hold none of it in the turn that read it, and all of a later turn that read nothing and wasn't shown its reply", async () => {
    const name = "details-turn";
    const device = await person(name);
    await keepsAddress(device);
    wire.model = scriptedModel([
      { commands: ["sylo time now"] },
      { commands: [LIST] },
      { commands: [`sylo calc eval --expr "1+1" --note "${ADDRESS}"`] },
      told,
      { commands: ["sylo time now"] },
      { text: ["It is noon."] },
      { text: ["You're welcome."] },
    ]).streamFn;
    device.send({ type: "send", clientMessageId: "m-1", text: "where does the parcel go" });
    const [first = ""] = await kept(name, "turn", 1);
    expect(commandsOf(first).slice(0, 2)).toEqual(["time now", "details list"]);
    expect(first).toContain("where does the parcel go");
    expect(first).not.toContain(MARKER);

    device.send({ type: "send", clientMessageId: "m-2", text: "what time is it", thread: "side-1" });
    const later = (await kept(name, "turn", 2)).find((trace) => trace !== first) ?? "";
    expect(JSON.parse(later)).not.toHaveProperty("skeleton");
    expect(later).toContain("what time is it");
    expect(later).toContain("It is noon.");

    // The next turn of the same chat reads that reply, which may repeat a detail: its commands alone are kept.
    device.send({ type: "send", clientMessageId: "m-3", text: "thanks" });
    const next = (await kept(name, "turn", 3)).find((trace) => trace !== first && trace !== later) ?? "";
    expect(JSON.parse(next)).toMatchObject({ skeleton: true, reason: "sensitive_work" });
    expect(next).not.toContain(MARKER);
  });

  it("hold none of what a command that keeps a detail was given, one written wrong among them", async () => {
    const name = "details-add";
    const device = await person(name);
    wire.model = scriptedModel([
      { commands: ["sylo time now"] },
      { commands: [`sylo details save --address "${ADDRESS}"`] },
      { commands: [`sylo details add --type address --value "${ADDRESS}" --label Home`] },
      told,
    ]).streamFn;
    device.send({ type: "send", clientMessageId: "m-1", text: "keep where I live" });
    const [trace = ""] = await kept(name, "turn", 1);
    expect(trace).toContain("sylo time now");
    expect(trace).not.toContain(MARKER);
  });

  it("hold none of it in a task that read it", async () => {
    const name = "details-task";
    const device = await person(name);
    await keepsAddress(device);
    wire.model = splitModel(
      scriptedModel([{ commands: ["sylo task start --title 'Parcel' --brief 'Find where it goes.'"] }, { text: ["On it."] }]),
      scriptedModel([{ commands: ["sylo time now"] }, { commands: [LIST] }, { commands: ["sylo time now"] }, told]),
    );
    device.send({ type: "send", clientMessageId: "m-1", text: "find where the parcel goes" });
    const [trace = ""] = await kept(name, "run", 1);
    expect(trace).toContain("Find where it goes.");
    expect(commandsOf(trace)).toContain("details list");
    expect(trace).not.toContain(MARKER);
  });

  it("hold none of the brief a turn wrote for a task after it read it", async () => {
    const name = "details-brief";
    const device = await person(name);
    await keepsAddress(device);
    const brief = `Send it to ${ADDRESS}.`;
    const task = scriptedModel([{ commands: ["sylo time now"] }, { text: ["Sent."] }]);
    wire.model = splitModel(
      scriptedModel([{ commands: [LIST] }, { commands: [`sylo task start --title 'Parcel' --brief '${brief}'`] }, { text: ["On it."] }]),
      task,
    );
    device.send({ type: "send", clientMessageId: "m-1", text: "send the parcel home" });
    const [trace = ""] = await kept(name, "run", 1);
    expect(JSON.stringify(task.calls[0]?.messages)).toContain(brief);
    expect(commandsOf(trace)).toContain("time now");
    expect(trace).not.toContain(MARKER);
  });

  it("hold none of the brief when a restart cut the turn off between reading it and starting the task", async () => {
    const name = "details-restart";
    const device = await person(name);
    await keepsAddress(device);
    let goOn = (): void => undefined;
    const hold = new Promise<void>((resolve) => {
      goOn = resolve;
    });
    const before = scriptedModel([{ commands: [LIST] }, { ...told, hold }]);
    wire.model = before.streamFn;
    device.send({ type: "send", clientMessageId: "m-1", text: "send the parcel home" });
    await vi.waitFor(() => expect(JSON.stringify(before.calls[1]?.messages)).toContain(MARKER), WAIT_MS);
    const brief = `Send it to ${ADDRESS}.`;
    const turn = scriptedModel([{ commands: [`sylo task start --title 'Parcel' --brief '${brief}'`] }, { text: ["On it."] }]);
    const task = scriptedModel([{ commands: ["sylo time now"] }, { text: ["Sent."] }]);
    wire.model = splitModel(turn, task);
    await abortAllDurableObjects();
    goOn();
    await (await connect(name, debugging)).open(0, SERVER_MINOR);
    const [trace = ""] = await kept(name, "run", 1);
    // The turn went on from what it had read, and did not read it again.
    expect(JSON.stringify(turn.calls[0]?.messages)).toContain(MARKER);
    expect(JSON.stringify(task.calls[0]?.messages)).toContain(brief);
    expect(commandsOf(trace)).toContain("time now");
    expect(trace).not.toContain(MARKER);
  });

  it("hold none of what a turn saw when it looked at a task that read it", async () => {
    const name = "details-peek";
    const device = await person(name);
    await keepsAddress(device);
    const asked = Promise.withResolvers<void>();
    const turn = scriptedModel([
      { commands: ["sylo task start --title 'Parcel' --brief 'Find where it goes.'"] },
      { commands: ["sylo time now"], hold: asked.promise },
      { commands: ["sylo task peek"] },
      { text: ["It has a question."] },
    ]);
    wire.model = splitModel(turn, scriptedModel([{ commands: [LIST] }, { commands: [`sylo task ask --question "Is it ${ADDRESS}?"`] }, told]));
    device.send({ type: "send", clientMessageId: "m-1", text: "find where the parcel goes" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.includes(MARKER), WAIT_MS);
    asked.resolve();
    await vi.waitFor(async () => {
      const looked = (await tracesOf(name)).filter(({ kind, text }) => kind === "turn" && commandsOf(text).includes("task peek"));
      expect(looked).toHaveLength(1);
      expect(looked[0]?.text).toContain("sylo time now");
      expect(looked[0]?.text).not.toContain(MARKER);
    }, WAIT_MS);
    expect(JSON.stringify(turn.calls[3]?.messages)).toContain(MARKER);
  });

  it.each([
    { by: "steered", name: "details-task-steer", words: (id: string) => `sylo task steer --id ${id} --text 'It goes to ${ADDRESS}.'` },
    { by: "sent a note", name: "details-task-note", words: (id: string) => `sylo chat send --to ${id} --text 'It goes to ${ADDRESS}.'` },
    { by: "started", name: "details-task-start", words: () => `sylo task start --title 'Third' --brief 'Send it to ${ADDRESS}.'` },
  ])("hold none of what a task that read it said to another it $by", async ({ name, words }) => {
    const device = await person(name);
    await keepsAddress(device);
    const passed = Promise.withResolvers<void>();
    const turn = scriptedModel([
      { commands: ["sylo task start --title 'Second' --brief 'Wait for the word.'"] },
      { text: ["Waiting."] },
      { commands: ["sylo task start --title 'First' --brief 'Find where it goes.'"] },
      { text: ["On it."] },
    ]);
    const second = scriptedModel([{ commands: ["sylo time now"], hold: passed.promise }, { commands: ["sylo time now"] }, { text: ["Done."] }]);
    const third = scriptedModel([{ commands: ["sylo time now"] }, { text: ["Done."] }]);
    let step = 0;
    const steps = [(): string => LIST, (): string => words(idOf(device, "Second"))];
    wire.model = (model, context, options) => {
      const asked = firstAsked(context.messages);
      if (!asked.startsWith("Your task:")) {
        return turn.streamFn(model, context, options);
      }
      if (asked.includes("Wait for the word.")) {
        return second.streamFn(model, context, options);
      }
      if (asked.includes("Send it to")) {
        return third.streamFn(model, context, options);
      }
      const line = steps[step];
      step += 1;
      if (line === undefined) {
        passed.resolve();
      }
      return scriptedModel([line === undefined ? { text: ["Passed on."] } : { commands: [line()] }]).streamFn(model, context, options);
    };
    device.send({ type: "send", clientMessageId: "m-1", text: "wait for my word" });
    await device.until((frame) => frame.type === "message" && frame.text === "Waiting.", WAIT_MS);
    device.send({ type: "send", clientMessageId: "m-2", text: "find where the parcel goes" });
    const traces = await kept(name, "run", name === "details-task-start" ? 3 : 2);
    expect(JSON.stringify([...second.calls, ...third.calls].map(({ messages }) => messages))).toContain(MARKER);
    expect(traces.join("\n")).not.toContain(MARKER);
  });

  it("hold none of it when a routine's run read it", async () => {
    const someone = new TestPerson();
    const account = encodeBase64url(someone.account);
    traced.debugAccounts = account;
    const backend = new TestBackend(someone);
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const request = new Request(input, init);
      return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
    });
    await (env as unknown as { KEYRELEASE: Fetcher }).KEYRELEASE.fetch("https://keyrelease.internal/test/up");
    const device = await connect(someone.name, debugging);
    const welcome = (await device.open(0, SERVER_MINOR)).find((frame) => frame.type === "welcome");
    await runInDurableObject(stubOf(someone.name), (_instance, state) => {
      state.storage.kv.put(STORAGE_START_KEY, Date.now() - 10 * MINUTE);
      state.storage.kv.put(DEFAULTS_SEEDED_KEY, ["plan", "headsup"]);
    });
    const { id: _, ...session } = someone.session((welcome?.type === "welcome" ? welcome.activationKey : undefined) ?? "");
    device.send(session);
    await device.drain();
    await keepsAddress(device);
    const at = new Date(Date.now() + 10 * MINUTE).toISOString().slice(11, 16);
    const routine = scriptedModel([{ commands: [LIST] }, told]);
    wire.model = splitModel(
      scriptedModel([
        { commands: [`sylo schedule create --title 'Parcel' --instructions 'Say where it goes' --at ${at} --tz UTC`] },
        { text: ["Sign it on your phone."] },
        { text: ["It's set."] },
      ]),
      routine,
    );
    device.send({ type: "send", clientMessageId: "m-1", text: "tell me every day where it goes" });
    const { frame: drafted } = await device.until((each) => each.type === "card" && each.kind === "routine" && each.state === "open", WAIT_MS);
    const card = drafted as RoutineCardFrame;
    const signed = someone.routineIntent(card);
    backend.putDeposit(someone, signed);
    device.send({ type: "routine_intent", intent: signed.intent, cardId: card.cardId });
    await kept(someone.name, "turn", 2, account);
    device.send({ type: "routine_run", requestId: "run-1", routine: signed.routine });
    await device.until((each) => each.type === "routine_run_result", WAIT_MS);
    await runInDurableObject(stubOf(someone.name), (instance) => instance.alarm());
    await device.until((each) => each.type === "message" && each.from === "sylo" && each.text.includes(MARKER), WAIT_MS);
    expect(JSON.stringify(routine.calls.at(-1)?.messages)).toContain(MARKER);
    const traces = await tracesOf(someone.name, account);
    expect(traces.length).toBeGreaterThanOrEqual(2);
    expect(traces.map(({ text }) => text).join("\n")).not.toContain(MARKER);
  });

  it("hold none of a task's result in the turn that reads it, kept from before tasks replied themselves", async () => {
    const name = "details-result";
    const device = await person(name);
    await keepsAddress(device);
    const turn = scriptedModel([
      { commands: ["sylo task start --title 'Parcel' --brief 'Find where it goes.'"] },
      { text: ["On it."] },
      { commands: [LIST] },
      { text: [`The parcel goes to ${ADDRESS}.`] },
    ]);
    wire.model = splitModel(turn, scriptedModel([{ commands: [LIST] }, { text: ["Found."] }]));
    device.send({ type: "send", clientMessageId: "m-1", text: "find where the parcel goes" });
    await kept(name, "run", 1);
    const result = {
      id: 1,
      runId: idOf(device, "Parcel"),
      title: "Parcel",
      ending: "done",
      text: `It goes to ${ADDRESS}.`,
      at: Date.now(),
      done: true,
      thread: "side-1",
    };
    await runInDurableObject(stubOf(name), async (instance, state) => {
      const bytes = new TextEncoder().encode(JSON.stringify({ next: 2, items: [result], taken: [], held: [] }));
      await new PlainStore(state.storage, "local").checkpoints.put("task-results", bytes);
      await instance.alarm();
    });
    const traces = await kept(name, "turn", 2);
    expect(JSON.stringify(turn.calls[2]?.messages)).toContain(MARKER);
    expect(traces.map((trace) => trace.includes(MARKER))).toEqual([false, false]);
  });

  it("hold none of the brief of a going task in a turn that is told of the chat's tasks", async () => {
    const name = "details-going";
    const device = await person(name, ["task_card_ops"]);
    await keepsAddress(device);
    const held = Promise.withResolvers<void>();
    const turn = scriptedModel([
      { commands: ["sylo task start --title 'First' --brief 'Find where it goes.'"] },
      { text: ["On it."] },
      { commands: [`sylo task start --title 'Third' --brief 'Ask ${ADDRESS} too.'`] },
      { text: ["Still going."] },
    ]);
    const second = scriptedModel([{ commands: ["sylo time now"], hold: held.promise }]);
    const third = scriptedModel([{ stall: true }, { text: ["Asked."] }]);
    const first = scriptedModel([
      { commands: [LIST] },
      { commands: [`sylo task start --title 'Second' --brief 'Send it to ${ADDRESS}.'`] },
      { commands: ["sylo time now"], hold: held.promise },
    ]);
    wire.model = splitModel(turn, {
      calls: [],
      streamFn: (model, context, options) => {
        const asked = firstAsked(context.messages);
        const other = asked.includes("too.") ? third : second;
        return (asked.includes(MARKER) ? other : first).streamFn(model, context, options);
      },
    });
    device.send({ type: "send", clientMessageId: "m-1", text: "find where the parcel goes" });
    await vi.waitFor(() => expect(second.calls).toHaveLength(1), WAIT_MS);
    await kept(name, "turn", 1);
    device.send({ type: "send", clientMessageId: "m-2", text: "how is it going" });
    await kept(name, "turn", 2);
    // A task it starts, and that task started again by the person, keep a skeleton as it does.
    await vi.waitFor(() => expect(third.calls).toHaveLength(1), WAIT_MS);
    const runId = idOf(device, "Third");
    device.send({ type: "stop", runId });
    await device.until((frame) => frame.type === "run_end" && frame.runId === runId, WAIT_MS);
    device.send({ type: "run_retry", runId });
    const traces = [...(await kept(name, "run", 2)), ...(await kept(name, "turn", 2))];
    expect(JSON.stringify(turn.calls[2]?.messages.slice(1))).toContain(MARKER);
    expect(JSON.stringify(third.calls[1]?.messages)).toContain(MARKER);
    expect(traces.map((trace) => trace.includes(MARKER))).toEqual([false, false, false, false]);
    await leavesUnmarked(device, name, ["Still going.", "Asked."]);
    held.resolve();
    await kept(name, "run", 4);
  });

  it("hold none of the brief of a task the person started again", async () => {
    const name = "details-again";
    const device = await person(name, ["task_card_ops"]);
    await keepsAddress(device);
    const turn = scriptedModel([
      { commands: [LIST] },
      { commands: [`sylo task start --title 'Parcel' --brief 'Send it to ${ADDRESS}.'`] },
      { text: ["On it."] },
    ]);
    const task = scriptedModel([{ stall: true }, { text: ["Sent."] }]);
    wire.model = splitModel(turn, task);
    device.send({ type: "send", clientMessageId: "m-1", text: "send the parcel" });
    await vi.waitFor(() => expect(task.calls).toHaveLength(1), WAIT_MS);
    await kept(name, "turn", 1);
    const runId = idOf(device, "Parcel");
    device.send({ type: "stop", runId });
    await device.until((frame) => frame.type === "run_end" && frame.runId === runId, WAIT_MS);
    device.send({ type: "run_retry", runId });
    await vi.waitFor(() => expect(task.calls).toHaveLength(2), WAIT_MS);
    const traces = await kept(name, "run", 2);
    expect(JSON.stringify(task.calls.at(-1)?.messages)).toContain(MARKER);
    expect(traces.map((trace) => trace.includes(MARKER))).toEqual([false, false]);
  });

  it("hold none of the reply of a task that was sent it, in the next turn of its chat or a main chat turn told that the task ended", async () => {
    const name = "details-handed";
    const device = await person(name);
    await keepsAddress(device);
    const passed = Promise.withResolvers<void>();
    const turn = scriptedModel([
      { commands: ["sylo task start --title 'Second' --brief 'Wait for the word.'"] },
      { text: ["Waiting."] },
      { text: ["You're welcome."] },
      { text: ["It is noon."] },
    ]);
    const second = scriptedModel([{ commands: ["sylo time now"], hold: passed.promise }, told, told]);
    wire.model = splitModel(turn, second);
    device.send({ type: "send", clientMessageId: "m-1", text: "wait for my word", thread: "side-1" });
    await kept(name, "turn", 1);
    await vi.waitFor(() => expect(second.calls).toHaveLength(1), WAIT_MS);
    const reads = scriptedModel([
      { commands: [LIST] },
      { commands: [`sylo chat send --to ${idOf(device, "Second")} --text 'It goes to ${ADDRESS}.'`] },
      { text: ["Passed on."] },
    ]);
    wire.model = splitModel(reads, second);
    device.send({ type: "send", clientMessageId: "m-2", text: "tell the task where it goes", thread: "side-2" });
    await kept(name, "turn", 2);
    passed.resolve();
    await kept(name, "run", 1);
    wire.model = splitModel(turn, second);
    device.send({ type: "send", clientMessageId: "m-3", text: "what time is it" });
    await kept(name, "turn", 3);
    device.send({ type: "send", clientMessageId: "m-4", text: "thanks", thread: "side-1" });
    const traces = await kept(name, "turn", 4);
    expect(turn.calls.slice(2).map(({ messages }) => JSON.stringify(messages).includes(MARKER))).toEqual([true, true]);
    expect(traces.map((trace) => trace.includes(MARKER))).toEqual([false, false, false, false]);
    await leavesUnmarked(device, name, ["It goes to", "You're welcome.", "It is noon."]);
  });

  it.each([
    { to: "a turn it starts", name: "details-note-start", midway: false },
    { to: "a turn that takes it midway", name: "details-note-midway", midway: true },
  ])("hold none of the note a task that read it sent the main chat in $to", async ({ name, midway }) => {
    const device = await person(name);
    await keepsAddress(device);
    const sent = Promise.withResolvers<void>();
    const ended = Promise.withResolvers<void>();
    const turn = scriptedModel([
      { commands: ["sylo task start --title 'Parcel' --brief 'Find where it goes.'"] },
      midway ? { commands: ["sylo time now"], hold: sent.promise.then(() => scheduler.wait(6000)) } : { text: ["On it."] },
      { text: ["Noted."] },
      { text: ["Done."] },
      { text: ["Done."] },
    ]);
    const send = `sylo chat send --to main --text 'It goes to ${ADDRESS}.'`;
    const task = scriptedModel([{ commands: [LIST] }, { commands: [send] }, { text: ["Sent."], hold: ended.promise }]);
    wire.model = splitModel(turn, {
      calls: [],
      streamFn: (model, context, options) => {
        if (task.calls.length === 2) {
          sent.resolve();
        }
        return task.streamFn(model, context, options);
      },
    });
    device.send({ type: "send", clientMessageId: "m-1", text: "find where the parcel goes" });
    const traces = await kept(name, "turn", midway ? 1 : 2);
    expect(JSON.stringify(turn.calls.map(({ messages }) => messages))).toContain(MARKER);
    expect(traces.map((trace) => trace.includes(MARKER))).toEqual(traces.map(() => false));
    await leavesUnmarked(device, name, [MARKER, "Noted."]);
    ended.resolve();
  });

  it("hold none of the note a turn that read it sent a side chat", async () => {
    const name = "details-note-side";
    const device = await person(name);
    await keepsAddress(device);
    wire.model = scriptedModel([{ text: ["Hello."] }]).streamFn;
    device.send({ type: "send", clientMessageId: "m-1", text: "hello", thread: "side-1" });
    await kept(name, "turn", 1);
    device.send({ type: "thread_set", thread: "side-1", title: "Parcel" });
    await device.drain();
    const turn = scriptedModel([
      { commands: [LIST] },
      { commands: [`sylo chat send --to side-1 --text 'It goes to ${ADDRESS}.'`] },
      { text: ["Passed on."] },
      { text: ["Noted."] },
    ]);
    wire.model = turn.streamFn;
    device.send({ type: "send", clientMessageId: "m-2", text: "tell the other chat where it goes" });
    await kept(name, "turn", 3);
    const traces = await tracesOf(name);
    expect(JSON.stringify(turn.calls.at(-1)?.messages)).toContain(MARKER);
    expect(traces.map(({ text }) => text.includes(MARKER))).toEqual([false, false, false]);
    await leavesUnmarked(device, name, [MARKER, "Noted."]);
  });

  it("hold none of the reply of a turn that read it, from where a turn of another chat read that chat", async () => {
    const name = "details-chat-read";
    const device = await person(name);
    await keepsAddress(device);
    wire.model = scriptedModel([{ commands: [LIST] }, { text: [`The parcel goes to ${ADDRESS}.`] }]).streamFn;
    device.send({ type: "send", clientMessageId: "m-1", text: "where does it go", thread: "side-1" });
    await kept(name, "turn", 1);
    device.send({ type: "thread_set", thread: "side-1", title: "Parcel" });
    await device.drain();
    const reader = scriptedModel([{ commands: ["sylo time now"] }, { commands: ["sylo chat read --thread side-1"] }, { text: ["Read."] }]);
    wire.model = reader.streamFn;
    device.send({ type: "send", clientMessageId: "m-2", text: "what does the other chat say", thread: "side-2" });
    const traces = await kept(name, "turn", 2);
    expect(JSON.stringify(reader.calls[2]?.messages)).toContain(MARKER);
    expect(traces.map((trace) => trace.includes(MARKER))).toEqual([false, false]);
    expect(traces.some((trace) => trace.includes("sylo time now"))).toBe(true);
  });

  it("hold none of the command of a turn that was stopped before it replied, in the next turn that is shown it", async () => {
    const name = "details-stopped";
    const device = await person(name);
    const turn = scriptedModel([{ commands: [`sylo details add --type address --value "${ADDRESS}" --label Home`] }, { stall: true }, { text: ["Hello."] }]);
    wire.model = turn.streamFn;
    device.send({ type: "send", clientMessageId: "m-1", text: "keep where I live" });
    await vi.waitFor(() => expect(turn.calls).toHaveLength(2), WAIT_MS);
    device.send({ type: "stop" });
    await kept(name, "turn", 1);
    device.send({ type: "send", clientMessageId: "m-2", text: "hello" });
    const traces = await kept(name, "turn", 2);
    expect(JSON.stringify(turn.calls[2]?.messages)).toContain(MARKER);
    expect(traces.map((trace) => trace.includes(MARKER))).toEqual([false, false]);
  });

  it("hold none of it when a task reads the work of another that was handed it", async () => {
    const name = "details-task-read";
    const device = await person(name);
    await keepsAddress(device);
    const turn = scriptedModel([
      { commands: ["sylo task start --title 'First' --brief 'Find where it goes.'"] },
      { text: ["On it."] },
      ...Array.from({ length: 4 }, (): Scripted => ({ text: ["Done."] })),
    ]);
    const second = scriptedModel([{ commands: ["sylo time now"] }, { text: ["Sent."] }]);
    const first = scriptedModel([
      { commands: [LIST] },
      { commands: [`sylo task start --title 'Second' --brief 'Send it to ${ADDRESS}.'`] },
      { text: ["Passed on."] },
    ]);
    wire.model = splitModel(turn, {
      calls: [],
      streamFn: (model, context, options) => (firstAsked(context.messages).includes("Send it to") ? second : first).streamFn(model, context, options),
    });
    device.send({ type: "send", clientMessageId: "m-1", text: "find where the parcel goes" });
    await kept(name, "run", 2);
    const reader = scriptedModel([{ commands: ["sylo time now"] }, { commands: [`sylo task read --id ${idOf(device, "Second")}`] }, { text: ["Read."] }]);
    wire.model = splitModel(
      scriptedModel([{ commands: ["sylo task start --title 'Third' --brief 'Read what the other did.'"] }, { text: ["On it."] }]),
      reader,
    );
    device.send({ type: "send", clientMessageId: "m-2", text: "what did the other task do", thread: "side-1" });
    const traces = await kept(name, "run", 3);
    expect(JSON.stringify(reader.calls[2]?.messages)).toContain(MARKER);
    expect(traces.map((trace) => trace.includes(MARKER))).toEqual([false, false, false]);
  });
});
