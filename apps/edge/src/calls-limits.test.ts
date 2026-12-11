// How a call ends, end to end in workerd against the fake line: a polite wrap-up when the person's Sparks run low, then the hang-up; the time
// cap's wrap-up, goodbye and hang-up; no answer, busy and a voicemail, decided by what happened; the person's End and their note, which only
// your Sylo hears; the line's events taken once; a call whose end the line never told asked about; and with calls off, nothing at all. A
// connection of an older minor hears nothing of any of it.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { commandResults, scriptedModel } from "@sylo/loop/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  alarmOf,
  answeredCall,
  atCallingHours,
  type Caller,
  callCard,
  caller,
  callFrame,
  calling,
  dialled,
  fetchVia,
  later,
  lineFrames,
  proposing,
  readAnswer,
  scriptedCall,
  turnRequest,
} from "./call-testing.ts";
import { FakeTelnyx } from "./phone/fake-telnyx.ts";
import { syloStub } from "./sylo.ts";
import { TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";
import type { CallModel } from "./turn-host.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined, callFn: undefined as CallModel | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined, callModel: () => model.callFn }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A person whose Sylo places calls, the fake line, and the tests' backend, both answering their Sylo's fetch. */
async function setUp(person = new TestPerson()): Promise<Caller> {
  const fake = await FakeTelnyx.create();
  const backend = new TestBackend(person);
  // The call's own object reaches the person's Sylo through the namespace the calls' Sylos are bound under (vitest.main.ts, `TestCall`).
  (globalThis as { phoneCallEnv?: unknown }).phoneCallEnv = { ...fake.env(), SYLO: calling.SYLO, SYLO_ENV: "local" };
  vi.spyOn(globalThis, "fetch").mockImplementation(fetchVia(backend, fake, globalThis.fetch));
  return caller({ person, fake, backend, level: "conservative" });
}

const FLOW_MS = 30_000;
const GREETING = "Hi, this is Sylo, an AI calling for someone. This call is recorded and transcribed.";

/** The messages the line was told to add to a call, by the reason their marker names. */
function triggers(fake: FakeTelnyx): string[] {
  return fake.sent.flatMap((sent) => {
    if (!sent.path.endsWith("/actions/ai_assistant_add_messages")) {
      return [];
    }
    const body = sent.body as { messages: { content: string }[]; trigger_response: boolean };
    expect(body.trigger_response).toBe(true);
    return body.messages.map((message) => message.content.slice("[sylo:".length, message.content.indexOf("]")));
  });
}

function hangups(fake: FakeTelnyx): number {
  return fake.sent.filter((sent) => sent.path.endsWith("/actions/hangup")).length;
}

async function hangUp(phone: (request: Request) => Promise<Response>, fake: FakeTelnyx, dial: ReturnType<typeof dialled>, cause: string): Promise<void> {
  expect((await phone(await fake.webhook(FakeTelnyx.event("call.hangup", dial.controlId, dial.clientState, { hangup_cause: cause })))).status).toBe(200);
}

/** A device of minor 68, the last before calls: it must hear nothing of them. */
async function older(name: string): Promise<Device> {
  const device = await connect(name, calling);
  await device.open(0, 68);
  return device;
}

function heardOfCalls(device: Device): boolean {
  return device.arrivals.some(
    ({ frame }) => frame.type === "call" || frame.type === "call_line" || frame.type === "envelope" || (frame.type === "card" && frame.kind === "approval"),
  );
}

describe("a call's end", { timeout: FLOW_MS }, () => {
  it("wraps up politely when the person's Sparks run low, then hangs up, and ends `sparks`", async () => {
    atCallingHours();
    model.streamFn = scriptedModel(proposing()).streamFn;
    const call = await setUp();
    const { dial } = await answeredCall(call);
    // Other work spent the week nearly to its end: less than a minute of a call is left.
    await runInDurableObject(syloStub(calling, call.person.name), (_instance, state) => {
      const week = state.storage.kv.get("sparks.week") as { start: number };
      state.storage.kv.put("sparks.week", { start: week.start, usd: 0.95 });
    });
    later(70_000);
    await alarmOf(call.person.name);
    expect(triggers(call.fake)).toEqual(["wrap-up"]);
    expect(hangups(call.fake)).toBe(0);
    later(46_000);
    await alarmOf(call.person.name);
    expect(hangups(call.fake)).toBe(1);
    await hangUp(call.phone, call.fake, dial, "normal_clearing");
    expect((await callFrame(call.device, (frame) => frame.state === "ended")).outcome).toBe("sparks");
  });

  it("is wrapped up, said goodbye to and hung up at its time cap; the line's own limit stands behind it", async () => {
    atCallingHours();
    model.streamFn = scriptedModel(proposing({ minutes: 3 })).streamFn;
    const call = await setUp();
    const { dial } = await answeredCall(call);
    expect(dial.body.time_limit_secs).toBe(945);
    later(95_000);
    await alarmOf(call.person.name);
    expect(triggers(call.fake)).toEqual(["wrap-up"]);
    later(60_000);
    await alarmOf(call.person.name);
    expect(triggers(call.fake)).toEqual(["wrap-up", "goodbye"]);
    later(30_000);
    await alarmOf(call.person.name);
    expect(hangups(call.fake)).toBe(1);
    await hangUp(call.phone, call.fake, dial, "normal_clearing");
    expect((await callFrame(call.device, (frame) => frame.state === "ended")).outcome).toBe("done");
  });

  it("is `no_answer` or `busy` by the line's cause, never answered, and takes each of the line's events once", async () => {
    atCallingHours();
    model.streamFn = scriptedModel([...proposing(), ...proposing()]).streamFn;
    const call = await setUp();
    for (const [index, cause, outcome] of [
      [0, "no_answer", "no_answer"],
      [1, "user_busy", "busy"],
    ] as const) {
      call.device.send({ type: "send", clientMessageId: `m-${index}`, text: "Call them" });
      await call.device.until((frame) => frame.type === "ack" && frame.clientMessageId === `m-${index}`, 8000);
      await alarmOf(call.person.name);
      const card = await callCard(call.device);
      call.device.send({ type: "approve", cardId: card.cardId, approval: call.person.approval(card.action) });
      const ringing = await callFrame(
        call.device,
        (frame) =>
          frame.state === "ringing" &&
          frame.callId !== undefined &&
          !call.device.arrivals.some(({ frame: each }) => each.type === "call" && each.callId === frame.callId && each.state === "ended"),
      );
      await alarmOf(call.person.name);
      const dial = dialled(call.fake, index);
      const envelope = FakeTelnyx.event("call.hangup", dial.controlId, dial.clientState, { hangup_cause: cause });
      await call.phone(await call.fake.webhook(envelope));
      await call.phone(await call.fake.webhook(envelope));
      const ended = await callFrame(call.device, (frame) => frame.callId === ringing.callId && frame.state === "ended");
      expect(ended).toMatchObject({ outcome, seconds: 0 });
      expect(ended.answered).toBeUndefined();
      await call.device.until((frame) => frame.type === "run_end" && frame.runId === ringing.runId, 8000);
      expect(call.device.arrivals.filter(({ frame }) => frame.type === "call" && frame.callId === ringing.callId && frame.state === "ended")).toHaveLength(1);
    }
  });

  it("is a voicemail when a machine answers, and a second call that day to that number leaves none", async () => {
    atCallingHours();
    model.streamFn = scriptedModel([...proposing(), ...proposing()]).streamFn;
    const call = await setUp();
    const first = await answeredCall(call, 0);
    const startOf = (controlId: string): unknown => {
      const started = call.fake.sent.find((sent) => sent.path === `/calls/${encodeURIComponent(controlId)}/actions/ai_assistant_start`);
      const body = started?.body as { assistant: { telephony_settings: { voicemail_detection: { on_voicemail_detected: unknown } } } } | undefined;
      return body?.assistant.telephony_settings.voicemail_detection.on_voicemail_detected;
    };
    expect(startOf(first.dial.controlId)).toEqual({
      action: "leave_message_and_stop_assistant",
      voicemail_message: { type: "message", message: "Hi, this is Sylo, an AI calling for someone about Table for 4. Thank you." },
    });
    await call.phone(
      await call.fake.webhook(FakeTelnyx.event("call.machine.premium.detection.ended", first.dial.controlId, first.dial.clientState, { result: "machine" })),
    );
    await callFrame(call.device, (frame) => frame.callId === first.callId && frame.state === "voicemail");
    await hangUp(call.phone, call.fake, first.dial, "normal_clearing");
    expect((await callFrame(call.device, (frame) => frame.callId === first.callId && frame.state === "ended")).outcome).toBe("voicemail");
    later(1000);
    const second = await answeredCall(call, 1);
    expect(startOf(second.dial.controlId)).toEqual({ action: "stop_assistant" });
  });

  it("ends `you` at the person's End, after a goodbye; their note reaches only your Sylo's next turn; older connections hear nothing", async () => {
    atCallingHours();
    model.streamFn = scriptedModel(proposing()).streamFn;
    const turns = scriptedCall([{ text: ["Sure, I'll ask for the patio."] }]);
    model.callFn = turns.fn;
    const call = await setUp();
    const old = await older(call.person.name);
    const { callId, dial, variables } = await answeredCall(call);

    call.device.send({ type: "call_note", opId: "n-1", callId, text: "Ask for the patio" });
    await call.device.until((frame) => frame.type === "call_result" && frame.opId === "n-1" && frame.outcome === "done", 8000);
    await vi.waitFor(() =>
      expect(lineFrames(call.device).some((line) => line.kind === "note" && line.speaker === "you" && line.text === "Ask for the patio")).toBe(true),
    );
    expect(triggers(call.fake)).toEqual(["note"]);
    const answer = await readAnswer(
      await call.phone(
        turnRequest(variables, [
          { role: "assistant", content: GREETING },
          { role: "user", content: "Hello, Bella Pasta." },
        ]),
      ),
    );
    expect(answer.text).toBe("Sure, I'll ask for the patio.");
    const system = JSON.stringify(turns.calls[0]?.[0]);
    expect(system).toContain("to you only");
    expect(system).toContain("Ask for the patio");
    // The note is never one of the transcript's lines the business said or heard.
    expect(JSON.stringify(turns.calls[0]?.slice(1))).not.toContain("patio");

    call.device.send({ type: "call_end", opId: "e-1", callId });
    await call.device.until((frame) => frame.type === "call_result" && frame.opId === "e-1" && frame.outcome === "done", 8000);
    expect(triggers(call.fake)).toEqual(["note", "goodbye"]);
    later(11_000);
    await alarmOf(call.person.name);
    expect(hangups(call.fake)).toBe(1);
    await hangUp(call.phone, call.fake, dial, "normal_clearing");
    expect((await callFrame(call.device, (frame) => frame.state === "ended")).outcome).toBe("you");
    call.device.send({ type: "call_end", opId: "e-2", callId });
    await call.device.until((frame) => frame.type === "call_result" && frame.opId === "e-2", 8000);
    expect(call.device.arrivals.find(({ frame }) => frame.type === "call_result" && frame.opId === "e-2")?.frame).toMatchObject({
      outcome: "refused",
      code: "ended",
    });
    call.device.send({ type: "call_note", opId: "n-2", callId: "AAAAAAAAAAAAAAAAAAAAAA", text: "Hi" });
    await call.device.until((frame) => frame.type === "call_result" && frame.opId === "n-2", 8000);
    expect(call.device.arrivals.find(({ frame }) => frame.type === "call_result" && frame.opId === "n-2")?.frame).toMatchObject({
      outcome: "refused",
      code: "not_found",
    });

    await old.drain();
    expect(heardOfCalls(old)).toBe(false);
  });

  it("asks the line about a call whose end it never told, and ends it once the line says it is over", async () => {
    atCallingHours();
    model.streamFn = scriptedModel(proposing()).streamFn;
    const call = await setUp();
    call.device.send({ type: "send", clientMessageId: "m-1", text: "Call them" });
    await call.device.until((frame) => frame.type === "ack", 8000);
    await alarmOf(call.person.name);
    const card = await callCard(call.device);
    call.device.send({ type: "approve", cardId: card.cardId, approval: call.person.approval(card.action) });
    const ringing = await callFrame(call.device, (frame) => frame.state === "ringing");
    // Nothing more from the line: past the ring's time it is asked, still up, so hung up; then asked again, and it is gone.
    later(95_000);
    await alarmOf(call.person.name);
    expect(hangups(call.fake)).toBe(1);
    later(61_000);
    await alarmOf(call.person.name);
    expect((await callFrame(call.device, (frame) => frame.callId === ringing.callId && frame.state === "ended")).outcome).toBe("no_answer");
  });
});

describe("with calls off", { timeout: FLOW_MS }, () => {
  it("answers sylo call start unavailable, opens no card, and refuses every call frame unavailable", async () => {
    model.streamFn = scriptedModel(proposing()).streamFn;
    const person = new TestPerson();
    vi.spyOn(globalThis, "fetch").mockImplementation(fetchVia(new TestBackend(person), await FakeTelnyx.create(), globalThis.fetch));
    const main = scriptedModel([
      { commands: ["sylo help call start"] },
      { commands: ['sylo call start --to "+1 415 200 0100" --name "Bella Pasta" --topic "A table" --purpose "Book one."'] },
      { text: ["Can't call."] },
    ]);
    model.streamFn = main.streamFn;
    const device = await connect(person.name, env);
    const frames = await device.open(0, 74);
    const welcome = frames.find((frame) => frame.type === "welcome");
    if (welcome?.type !== "welcome" || welcome.activationKey === undefined) {
      throw new Error("no welcome with an activation key");
    }
    const { id: _, ...session } = person.session(welcome.activationKey);
    device.send(session);
    await device.drain();
    expect(device.arrivals.some(({ frame }) => frame.type === "envelope" || frame.type === "call")).toBe(false);
    device.send({ type: "send", clientMessageId: "m-1", text: "Call Bella Pasta" });
    await device.until((frame) => frame.type === "ack", 8000);
    await runInDurableObject(syloStub(env, person.name), (instance) => instance.alarm());
    await vi.waitFor(() => expect(main.calls.length).toBeGreaterThanOrEqual(3), { timeout: 8000 });
    expect(commandResults(main.calls[2]?.messages ?? []).at(-1)).toContain("error unavailable: Phone calls aren't available here, so nothing was dialled.");
    expect(device.arrivals.some(({ frame }) => frame.type === "card" && frame.kind === "approval")).toBe(false);
    device.send({ type: "call_end", opId: "e-1", callId: "AAAAAAAAAAAAAAAAAAAAAA" }, { type: "envelope_set", opId: "s-1" });
    await device.until((frame) => frame.type === "envelope_result" && frame.opId === "s-1", 8000);
    const answers = device.arrivals.flatMap(({ frame }) => (frame.type === "call_result" || frame.type === "envelope_result" ? [frame] : []));
    expect(answers).toEqual([
      { type: "call_result", opId: "e-1", outcome: "refused", code: "unavailable" },
      { type: "envelope_result", opId: "s-1", outcome: "refused", code: "unavailable" },
    ]);
  });
});
