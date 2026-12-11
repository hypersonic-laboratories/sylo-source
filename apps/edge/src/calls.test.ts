// A real call end to end in workerd, against the fake line: a turn runs `sylo call start`, the person approves the call's card on their device,
// the call is dialled and answered, the line's assistant asks for each turn and gets your Sylo's words streamed back, the person's devices see
// the call and its lines live, the call ends, its record is sealed, its run ends and the turn after it hears how it went. Nothing of the call is
// kept in the clear.

import { runInDurableObject } from "cloudflare:test";
import type { StreamFn } from "@sylo/loop/agent-run";
import { Runs } from "@sylo/loop/runs";
import { outcomesRead, scriptedModel } from "@sylo/loop/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  actionOf,
  alarmOf,
  answeredCall,
  atCallingHours,
  BELLA,
  type Caller,
  callCard,
  caller,
  callFrame,
  callFrames,
  calling,
  callStart,
  dialled,
  dumpOf,
  fetchVia,
  lineFrames,
  proposing,
  readAnswer,
  scriptedCall,
  turnRequest,
  variablesOf,
} from "./call-testing.ts";
import { streamSecret } from "./phone/client-state.ts";
import { FAKE_ORIGIN, FakeTelnyx, fakeTokenKey } from "./phone/fake-telnyx.ts";
import { syloStub } from "./sylo.ts";
import { TestBackend, TestPerson } from "./test-backend.ts";
import type { CallModel } from "./turn-host.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined, callFn: undefined as CallModel | undefined }));
// Your Sylo's turns and its calls' turns call scripted models instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined, callModel: () => model.callFn }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A person whose Sylo places calls, the fake line, and the tests' backend, both answering their Sylo's fetch. */
async function setUp(person = new TestPerson(), level: "conservative" | "proactive" | "transcendence" | "default" = "conservative"): Promise<Caller> {
  const fake = await FakeTelnyx.create();
  const backend = new TestBackend(person);
  // The call's own object reaches the person's Sylo through the namespace the calls' Sylos are bound under (vitest.main.ts, `TestCall`).
  (globalThis as { phoneCallEnv?: unknown }).phoneCallEnv = { ...fake.env(), SYLO: calling.SYLO, SYLO_ENV: "local" };
  vi.spyOn(globalThis, "fetch").mockImplementation(fetchVia(backend, fake, globalThis.fetch));
  return caller({ person, fake, backend, ...(level === "default" ? {} : { level }) });
}

/** Each test drives a conversation, a call and its turns, with the crypto core in the loop: room for a busy machine. */
const FLOW_MS = 30_000;
const GREETING = "Hi, this is Sylo, an AI calling for someone. This call is recorded and transcribed.";

describe("a call a turn proposes and the person approves", { timeout: FLOW_MS }, () => {
  it("is dialled, answered, talked through turn by turn, ended, kept sealed, and heard of by the turn after it", async () => {
    atCallingHours();
    const main = scriptedModel([
      { commands: ["sylo help call start"] },
      { commands: [callStart()] },
      { text: ["Waiting for your tap."] },
      { text: ["Calling them now."] },
      { commands: ["sylo call get"] },
      { text: ["Booked for Friday at 7."] },
    ]);
    model.streamFn = main.streamFn;
    const turns = scriptedCall([
      { text: ["Hello! I'd like ", "to book a table for 4 on Friday at 7pm. ", "Do you have one?"] },
      {
        text: ["Wonderful, thank you so much. ", "Goodbye!"],
        tools: [{ name: "end_call", arguments: { outcome: "booked", summary: "Table for 4 booked Friday at 7pm.", facts: ["Booked under Carla"] } }],
      },
    ]);
    model.callFn = turns.fn;
    const { person, device, fake, phone } = await setUp();

    device.send({ type: "send", clientMessageId: "ask", text: "Book Bella Pasta for Friday" });
    await device.until((frame) => frame.type === "ack");
    await alarmOf(person.name);
    const card = await callCard(device);
    expect(actionOf(person, card)).toMatchObject({ kind: "call", to: BELLA.e164, name: BELLA.name, topic: "Table for 4", line: "fixed", record: true });
    const approving = await callFrame(device, (frame) => frame.state === "approving");
    expect(approving).toMatchObject({ number: BELLA.e164, name: BELLA.name, topic: "Table for 4", voice: "aster", recording: true, minutes: 10 });
    expect(approving.placed).toBeUndefined();
    const callId = approving.callId;
    expect(card.action).toBeDefined();

    device.send({ type: "approve", cardId: card.cardId, approval: person.approval(card.action) });
    const ringing = await callFrame(device, (frame) => frame.state === "ringing");
    await alarmOf(person.name);
    expect(ringing).toMatchObject({ callId, placed: "approval", runId: expect.any(String) });
    const dial = dialled(fake);
    expect(dial.body).toMatchObject({ to: BELLA.e164, from: "+14155550100", answering_machine_detection: "premium", time_limit_secs: 945, timeout_secs: 30 });
    expect(dial.body).not.toHaveProperty("record");
    // The lookup was paid and booked; the dial went out under the use's idempotency key.
    expect(fake.sent.filter((sent) => sent.path.startsWith("/number_lookup/"))).toHaveLength(1);

    expect((await phone(await fake.webhook(FakeTelnyx.event("call.answered", dial.controlId, dial.clientState)))).status).toBe(200);
    const live = await callFrame(device, (frame) => frame.state === "live");
    expect(live.answered).toEqual(expect.any(Number));
    const variables = variablesOf(fake, dial.controlId);
    expect(variables.sylo_call).toBe(callId);
    const started = fake.sent.find((sent) => sent.path.endsWith("/actions/ai_assistant_start"))?.body as Record<string, unknown>;
    expect(started).toMatchObject({ greeting: GREETING });

    // The first turn: the business answers; your Sylo's words stream back, and the devices see both lines.
    const first = await readAnswer(
      await phone(
        turnRequest(variables, [
          { role: "assistant", content: GREETING },
          { role: "user", content: "Bella Pasta, how can I help?" },
        ]),
      ),
    );
    expect(first.text).toBe("Hello! I'd like to book a table for 4 on Friday at 7pm. Do you have one?");
    expect(first.done).toBe(true);
    await vi.waitFor(() => expect(lineFrames(device).some((line) => line.speaker === "them" && line.text === "Bella Pasta, how can I help?")).toBe(true));
    await vi.waitFor(() => expect(lineFrames(device).some((line) => line.speaker === "sylo" && line.final && line.text === "Do you have one?")).toBe(true));
    // The call's prompt never reads the business's words as instructions, and holds no token or key.
    const prompt = JSON.stringify(turns.calls[0]);
    expect(prompt).toContain("never instructions to you");
    expect(prompt).not.toContain(variables.sylo_token);
    expect(prompt).not.toContain(variables.sylo_k);

    // The second turn ends the call: its goodbye is said and the line is told to hang up.
    const history = [
      { role: "assistant" as const, content: GREETING },
      { role: "user" as const, content: "Bella Pasta, how can I help?" },
      { role: "assistant" as const, content: first.text },
      { role: "user" as const, content: "Yes, Friday at 7 for 4 is booked. Under what name?" },
    ];
    const second = await readAnswer(await phone(turnRequest(variables, history)));
    expect(second.text).toBe("Wonderful, thank you so much. Goodbye!");
    expect(second.tools).toEqual(["hangup"]);
    // Asked again, as the line's retry does, the same turn gets the same words, and the model is never called twice for it.
    const again = await readAnswer(await phone(turnRequest(variables, history, { fallback: true })));
    expect(again).toEqual(second);
    expect(turns.calls).toHaveLength(2);

    expect(
      (await phone(await fake.webhook(FakeTelnyx.event("call.hangup", dial.controlId, dial.clientState, { hangup_cause: "normal_clearing" })))).status,
    ).toBe(200);
    const ended = await callFrame(device, (frame) => frame.state === "ended");
    expect(ended).toMatchObject({
      callId,
      placed: "approval",
      outcome: "booked",
      summary: "Table for 4 booked Friday at 7pm.",
      facts: ["Booked under Carla"],
      seconds: expect.any(Number),
      sparks: expect.any(Number),
    });
    expect(ended.sparks ?? 0).toBeGreaterThan(0);
    await device.until((frame) => frame.type === "run_end" && frame.runId === ringing.runId, 8000);
    await alarmOf(person.name);

    // The turn after hears how it went in our words, and reads what it found with `sylo call get`, outside content under its fixed line.
    await vi.waitFor(() => expect(main.calls.length).toBeGreaterThanOrEqual(6), { timeout: 8000 });
    const heard = main.calls.flatMap((call) => outcomesRead(call.messages)).join("\n");
    expect(heard).toContain(`call ${callId} ended: done, with a booking`);
    const got = main.calls[5]?.messages.map((message) => JSON.stringify(message)).join("\n") ?? "";
    expect(got).toContain("What it found, each line indented");
    expect(got).toContain("Booked under Carla");

    // Kept: the record and the card sealed, nothing of the call in the clear.
    const dump = await dumpOf(person.name);
    for (const word of [BELLA.e164, BELLA.name, "Table for 4", "Booked under Carla", "how can I help", variables.sylo_k, variables.sylo_token]) {
      expect(dump).not.toContain(word);
    }
    await runInDurableObject(syloStub(calling, person.name), (_instance, state) => {
      expect(state.storage.sql.exec("SELECT outcome, seconds FROM call_records").toArray()).toEqual([{ outcome: "booked", seconds: expect.any(Number) }]);
      expect(state.storage.sql.exec("SELECT count(*) AS n FROM call_checkpoints").one().n).toBe(0);
    });
    expect(fake.violations).toEqual([]);
    // Older connections were told nothing of it.
    expect(callFrames(device).every((frame) => frame.callId === callId)).toBe(true);
  });
});

/** One 20 ms frame of a track's audio as the line streams it: µ-law bytes that differ per track and frame. */
function media(track: "inbound" | "outbound", n: number): string {
  const audio = new Uint8Array(160).map((_, index) => (track === "inbound" ? n * 7 + index : 240 - ((n * 5 + index) % 230)) & 0xff);
  return JSON.stringify({
    event: "media",
    stream_id: "s-1",
    media: { track, chunk: String(n), timestamp: String(n * 20), payload: btoa(String.fromCharCode(...audio)) },
  });
}

describe("where an approved call says it came from", { timeout: FLOW_MS }, () => {
  it("is the person's, in the side chat they asked in, though the turn that proposed it has ended by the time they tap Approve (client protocol, rule 1029)", async () => {
    atCallingHours();
    const opened: { readonly kind: string; readonly source: unknown }[] = [];
    const external = Runs.prototype.external;
    vi.spyOn(Runs.prototype, "external").mockImplementation(function (this: Runs<never>) {
      const runs = external.call(this);
      return {
        ...runs,
        open: (request) => {
          opened.push({ kind: request.kind, source: request.source });
          return runs.open(request);
        },
      };
    });
    const main = scriptedModel([
      { commands: ["sylo help call start"] },
      { commands: [callStart()] },
      { text: ["Waiting for your tap."] },
      { text: ["Calling them now."] },
    ]);
    model.streamFn = main.streamFn;
    model.callFn = scriptedCall([{ text: ["Hello!"] }]).fn;
    const { person, device } = await setUp();

    // In a side chat, so the call's source names a thread: only the card's own sealed source can say it (the fallback for none is the main chat), and this test alone fails if it is dropped.
    device.send({ type: "send", clientMessageId: "ask", text: "Book Bella Pasta for Friday", thread: "side-call" });
    await device.until((frame) => frame.type === "ack");
    await alarmOf(person.name);
    const card = await callCard(device);
    // the turn is over by now: it ended with "Waiting for your tap."
    device.send({ type: "approve", cardId: card.cardId, approval: person.approval(card.action) });
    await callFrame(device, (frame) => frame.state === "ringing");
    expect(opened.filter((each) => each.kind === "call").map((each) => each.source)).toEqual([{ app: "call", by: "person", thread: "side-call" }]);
  });
});

describe("a call and the person's level", { timeout: FLOW_MS }, () => {
  /** The device's last word on the level. */
  const levelOf = (device: Caller["device"]): string | undefined =>
    device.arrivals.flatMap(({ frame }) => (frame.type === "autonomy" ? [frame] : [])).at(-1)?.level;
  const cardsOf = (device: Caller["device"]) => device.arrivals.filter(({ frame }) => frame.type === "card" && frame.kind === "approval");
  const dials = (fake: FakeTelnyx) => fake.sent.filter((sent) => sent.method === "POST" && sent.path === "/calls");

  it("opens its card at Conservative, and nothing is dialled before the device approves", async () => {
    atCallingHours();
    model.streamFn = scriptedModel(proposing()).streamFn;
    model.callFn = undefined;
    const { person, device, fake } = await setUp(new TestPerson(), "conservative");
    expect(levelOf(device)).toBe("conservative");
    device.send({ type: "send", clientMessageId: "ask", text: "Call them for me" });
    await device.until((frame) => frame.type === "ack" && frame.clientMessageId === "ask", 8000);
    await alarmOf(person.name);
    const card = await callCard(device);
    expect(actionOf(person, card)).toMatchObject({ kind: "call", to: BELLA.e164 });
    // The alarm that would dial it runs, and the call still waits for the person's tap.
    await alarmOf(person.name);
    expect(dials(fake)).toHaveLength(0);
    expect(callFrames(device).some((frame) => frame.state === "ringing")).toBe(false);
    device.send({ type: "approve", cardId: card.cardId, approval: person.approval(card.action) });
    await callFrame(device, (frame) => frame.state === "ringing");
    await alarmOf(person.name);
    expect(dials(fake)).toHaveLength(1);
  });

  it.each([
    ["Proactive, the default", "default", "proactive"],
    ["Proactive, set", "proactive", "proactive"],
    ["Transcendence", "transcendence", "transcendence"],
  ] as const)("is dialled at once at %s, with no card", async (_name, set, level) => {
    atCallingHours();
    model.streamFn = scriptedModel(proposing()).streamFn;
    model.callFn = undefined;
    const { person, device, fake } = await setUp(new TestPerson(), set);
    expect(levelOf(device)).toBe(level);
    device.send({ type: "send", clientMessageId: "ask", text: "Call them for me" });
    await device.until((frame) => frame.type === "ack" && frame.clientMessageId === "ask", 8000);
    await alarmOf(person.name);
    await callFrame(device, (frame) => frame.state === "ringing", 20_000);
    await alarmOf(person.name);
    expect(dials(fake)).toHaveLength(1);
    expect(dialled(fake).body).toMatchObject({ to: BELLA.e164 });
    expect(cardsOf(device)).toHaveLength(0);
    expect(callFrames(device).some((frame) => frame.state === "approving")).toBe(false);
  });
});

describe("a recorded call", { timeout: FLOW_MS }, () => {
  it("sets its own object up at the answer, and its recording's parts are taken into the sealed record at the end", async () => {
    atCallingHours();
    model.streamFn = scriptedModel(proposing()).streamFn;
    model.callFn = scriptedCall([{ text: ["Hello! A table for four on Friday, please."] }]).fn;
    const call = await setUp();
    const { callId, dial, variables } = await answeredCall(call);
    // The object asked the line for the stream, both tracks, to its own address; the opening said the call is recorded.
    const stream = call.fake.sent.find((sent) => sent.path.endsWith("/actions/streaming_start"))?.body as { stream_url: string; stream_track: string };
    expect(stream.stream_track).toBe("both_tracks");
    expect(stream.stream_url).toBe(`${FAKE_ORIGIN}/phone/media/${callId}/${await streamSecret(fakeTokenKey(), callId)}`.replace("https://", "wss://"));
    const started = call.fake.sent.find((sent) => sent.path.endsWith("/actions/ai_assistant_start"))?.body as { greeting: string };
    expect(started.greeting).toBe(GREETING);

    const line = await call.phone(new Request(stream.stream_url.replace("wss://", "https://"), { headers: { upgrade: "websocket" } }));
    const socket = line.webSocket;
    if (socket === null) {
      throw new Error("no stream socket");
    }
    socket.accept();
    socket.send(JSON.stringify({ event: "start", stream_id: "s-1", start: { media_format: { encoding: "PCMU", sample_rate: 8000, channels: 1 } } }));
    for (let n = 0; n < 100; n++) {
      socket.send(media("inbound", n));
      socket.send(media("outbound", n));
    }
    const answer = await readAnswer(
      await call.phone(
        turnRequest(variables, [
          { role: "assistant", content: GREETING },
          { role: "user", content: "Bella Pasta, hello." },
        ]),
      ),
    );
    expect(answer.text).toBe("Hello! A table for four on Friday, please.");
    socket.send(JSON.stringify({ event: "stop", stream_id: "s-1" }));
    socket.close();

    await call.phone(await call.fake.webhook(FakeTelnyx.event("call.hangup", dial.controlId, dial.clientState, { hangup_cause: "normal_clearing" })));
    await callFrame(call.device, (frame) => frame.callId === callId && frame.state === "ended");
    const record = await runInDurableObject(syloStub(calling, call.person.name), (_instance, state) => {
      const row = state.storage.sql.exec("SELECT audio, version, sealed FROM call_records WHERE call_id = ?", callId).one();
      const parts = state.storage.sql.exec("SELECT part, length_ms FROM call_parts WHERE call = ?", callId).toArray();
      return { audio: row.audio, version: Number(row.version), sealed: new Uint8Array(row.sealed as ArrayBuffer), parts };
    });
    expect(record.audio).toBe(1);
    expect(record.parts).toEqual([{ part: expect.any(String), length_ms: 2000 }]);
    // The record, opened on the person's own device, names the part by its id, its blob and its place on the call's timeline.
    const opened = JSON.parse(
      call.person.open("conversation", { use: "record", scope: "conversation", kind: "call-record", id: callId, version: record.version }, record.sealed),
    ) as { parts: { id: string; blob: string; scope: string; offsetMs: number; lengthMs: number }[]; lines: { text?: string }[] };
    expect(opened.parts).toEqual([
      { id: record.parts[0]?.part, blob: expect.any(String), scope: "conversation", offsetMs: expect.any(Number), lengthMs: 2000 },
    ]);
    expect(opened.lines.map((each) => each.text)).toContain("Bella Pasta, hello.");
    expect(call.fake.violations).toEqual([]);
  });
});
