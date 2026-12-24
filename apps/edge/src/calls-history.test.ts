// The person's kept calls and call settings, end to end in workerd against the fake line and the tests' backend: a recorded call's record listed,
// read in pages and deleted with its copy at the backend and its recording's blobs; `autoDelete` taking calls by age on the alarm; the settings
// checked to the spec's limits, kept sealed, and applied to the next call proposed; and a hold past the person's limit wound up and hung up.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SEGMENT_BYTES } from "@sylo/call/recording";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { type CallSettings, type CallSettingsFrame, DEFAULT_CALL_SETTINGS } from "@sylo/protocol/client/call";
import { PROTOCOL_MAJOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  actionOf,
  alarmOf,
  answeredCall,
  atCallingHours,
  type Caller,
  callCard,
  caller,
  callFrame,
  calling,
  dialled,
  dumpOf,
  fetchVia,
  later,
  proposing,
  readAnswer,
  scriptedCall,
  turnRequest,
} from "./call-testing.ts";
import type { PhoneCall } from "./phone/call-object.ts";
import { phoneCallStub } from "./phone/call-stub.ts";
import { FakeTelnyx } from "./phone/fake-telnyx.ts";
import { syloStub } from "./sylo.ts";
import { TestBackend, TestPerson } from "./test-backend.ts";
import type { CallModel } from "./turn-host.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined, callFn: undefined as CallModel | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined, callModel: () => model.callFn }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function setUp(person = new TestPerson()): Promise<Caller> {
  const fake = await FakeTelnyx.create();
  const backend = new TestBackend(person);
  (globalThis as { phoneCallEnv?: unknown }).phoneCallEnv = { ...fake.env(), SYLO: calling.SYLO, SYLO_ENV: "local" };
  vi.spyOn(globalThis, "fetch").mockImplementation(fetchVia(backend, fake, globalThis.fetch));
  return caller({ person, fake, backend, level: "conservative" });
}

const FLOW_MS = 30_000;
const DAY = 24 * 60 * 60_000;
const GREETING = "Hi, this is Sylo, an AI calling for someone. This call is recorded and transcribed.";

/** One 20 ms frame of a track's audio as the line streams it. */
function media(track: "inbound" | "outbound", n: number): string {
  const audio = new Uint8Array(160).map((_, index) => (track === "inbound" ? n * 7 + index : 240 - ((n * 5 + index) % 230)) & 0xff);
  return JSON.stringify({
    event: "media",
    stream_id: "s-1",
    media: { track, chunk: String(n), timestamp: String(n * 20), payload: btoa(String.fromCharCode(...audio)) },
  });
}

/** A call answered, two seconds of it streamed into its own object, a turn, and the hang-up: answers the call's id once it has ended. */
async function recordedCall(call: Caller, index = 0, beforeHangup: (callId: string) => Promise<void> = async () => undefined): Promise<string> {
  const { callId, dial, variables } = await answeredCall(call, index);
  const stream = call.fake.sent.filter((sent) => sent.path.endsWith("/actions/streaming_start")).at(-1)?.body as { stream_url: string };
  const socket = (await call.phone(new Request(stream.stream_url.replace("wss://", "https://"), { headers: { upgrade: "websocket" } }))).webSocket;
  if (socket === null) {
    throw new Error("no stream socket");
  }
  socket.accept();
  socket.send(JSON.stringify({ event: "start", stream_id: "s-1", start: { media_format: { encoding: "PCMU", sample_rate: 8000, channels: 1 } } }));
  for (let n = 0; n < 100; n++) {
    socket.send(media("inbound", n));
    socket.send(media("outbound", n));
  }
  await readAnswer(
    await call.phone(
      turnRequest(variables, [
        { role: "assistant", content: GREETING },
        { role: "user", content: "Bella Pasta, hello." },
      ]),
    ),
  );
  socket.send(JSON.stringify({ event: "stop", stream_id: "s-1" }));
  socket.close();
  await beforeHangup(callId);
  await call.phone(await call.fake.webhook(FakeTelnyx.event("call.hangup", dial.controlId, dial.clientState, { hangup_cause: "normal_clearing" })));
  await callFrame(call.device, (frame) => frame.callId === callId && frame.state === "ended");
  return callId;
}

/** Sends a frame with an `opId` and answers the first frame that answers it. */
async function op(call: Caller, frame: ServerFrameRequest): Promise<ServerFrame> {
  call.device.send(frame as never);
  const { frame: answer } = await call.device.until((each) => "opId" in each && each.opId === frame.opId, 8000);
  return answer;
}

type ServerFrameRequest = { readonly type: string; readonly opId: string } & Record<string, unknown>;

async function setSettings(call: Caller, opId: string, version: number, settings: CallSettings): Promise<ServerFrame> {
  return op(call, { type: "call_settings_set", opId, version, settings });
}

function settingsFrames(call: Caller): CallSettingsFrame[] {
  return call.device.arrivals.flatMap(({ frame }) => (frame.type === "call_settings" ? [frame] : []));
}

describe("the kept calls", { timeout: FLOW_MS }, () => {
  it("lists and reads a kept call, and a delete takes its record, its copy at the backend and its recording's blobs", async () => {
    atCallingHours();
    model.streamFn = scriptedModel(proposing()).streamFn;
    model.callFn = scriptedCall([{ text: ["Hello! A table for four on Friday, please."] }]).fn;
    const call = await setUp();
    const callId = await recordedCall(call);
    // The recording's part went to the backend as a blob, and the record's copy as a sealed record.
    await vi.waitFor(() => expect(call.backend.blobs.size).toBe(1), { timeout: 8000 });
    await vi.waitFor(() => expect(call.backend.recordsOf(call.person).some((each) => each.kind === "call-record" && each.id === callId)).toBe(true), {
      timeout: 8000,
    });

    const page = await op(call, { type: "calls_list", opId: "list-1" });
    expect(page).toMatchObject({
      type: "calls_page",
      more: false,
      calls: [{ callId, name: "Bella Pasta", topic: "Table for 4", outcome: expect.any(String), audio: true }],
    });
    const record = await op(call, { type: "call_get", opId: "get-1", callId });
    expect(record).toMatchObject({ type: "call_record", callId, name: "Bella Pasta", more: false, parts: [{ scope: "conversation", lengthMs: 2000 }] });
    expect(record.type === "call_record" ? record.lines.map((line) => line.text) : []).toContain("Bella Pasta, hello.");
    // A page from a later line holds only what follows.
    const rest = await op(call, { type: "call_get", opId: "get-2", callId, from: 2 });
    expect(rest.type === "call_record" ? rest.lines.every((line) => line.id >= 2) : false).toBe(true);
    expect(await op(call, { type: "call_get", opId: "get-3", callId: "no-such-call" })).toMatchObject({ outcome: "refused", code: "not_found" });

    expect(await op(call, { type: "call_delete", opId: "delete-1", callId })).toMatchObject({ type: "call_result", outcome: "done" });
    await call.device.until((each) => each.type === "call_gone" && each.callId === callId, 8000);
    await vi.waitFor(() => expect(call.backend.blobs.size).toBe(0), { timeout: 8000 });
    await vi.waitFor(() => expect(call.backend.recordsOf(call.person).find((each) => each.kind === "call-record" && each.id === callId)?.deleted).toBe(true), {
      timeout: 8000,
    });
    expect(await op(call, { type: "calls_list", opId: "list-2" })).toMatchObject({ calls: [], more: false });
    expect(await op(call, { type: "call_get", opId: "get-4", callId })).toMatchObject({ outcome: "refused", code: "not_found" });
    await runInDurableObject(syloStub(calling, call.person.name), (_instance, state) => {
      for (const table of ["calls", "call_records", "call_asks", "call_parts", "call_blob_deletes"]) {
        expect(state.storage.sql.exec(`SELECT count(*) AS n FROM ${table}`).one().n).toBe(0);
      }
    });
  });

  it("cuts a part kept too long to seal once keys next come, and the record then names the parts it became, which a device opens", async () => {
    atCallingHours();
    model.streamFn = scriptedModel(proposing()).streamFn;
    model.callFn = scriptedCall([{ text: ["Hello! A table for four on Friday, please."] }]).fn;
    const call = await setUp();
    // A part of 140 seconds in the call's own object, as one was kept before a recording was cut as it came.
    const core = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
    const [segments, audio] = [28, new Uint8Array(SEGMENT_BYTES).fill(7)];
    let long = "";
    const callId = await recordedCall(call, 0, async (id) => {
      const epoch = call.person.chain.currentEpoch("conversation", Date.now());
      const begun = epoch.ok ? core.beginRecordingPart({ kem: epoch.kem, pk: epoch.pk, call: id }) : epoch;
      if (!begun.ok) {
        throw new Error(begun.code);
      }
      long = encodeBase64url(begun.part);
      await runInDurableObject(
        phoneCallStub((env as unknown as { PHONE_CALL: DurableObjectNamespace<PhoneCall> }).PHONE_CALL, id),
        (_instance, { storage }) => {
          const lengthMs = segments * 5000;
          storage.sql.exec(
            "INSERT INTO parts (id, sequence, offset_ms, length_ms, segments, header, open) VALUES (?, 1, 60000, ?, ?, ?, 0)",
            long,
            lengthMs,
            segments,
            begun.header,
          );
          for (let index = 0; index < segments; index++) {
            const sealed = begun.recordingPart.seal(audio);
            storage.sql.exec(
              "INSERT INTO segments (part, idx, sealed, audio_bytes) VALUES (?, ?, ?, ?)",
              long,
              index,
              sealed.ok ? sealed.segment : null,
              audio.length,
            );
          }
        },
      );
    });
    const partsOf = async (opId: string) => {
      const record = await op(call, { type: "call_get", opId, callId });
      return record.type === "call_record" ? record.parts : [];
    };
    expect((await partsOf("get-1")).map(({ id, lengthMs }) => [id === long, lengthMs])).toEqual([
      [false, 2000],
      [true, 140_000],
    ]);

    // The device signs again, as it does at each connection.
    const welcomed = call.device.arrivals.flatMap(({ frame }) => (frame.type === "welcome" && frame.activationKey !== undefined ? [frame.activationKey] : []));
    const { id: _, ...session } = call.person.session(welcomed.at(-1) ?? "");
    call.device.send(session);
    await vi.waitFor(async () => expect((await partsOf(`get-${crypto.randomUUID()}`)).length).toBe(3), { timeout: 15_000, interval: 200 });
    const parts = await partsOf("get-2");
    expect(parts.map(({ offsetMs, lengthMs }) => [offsetMs, lengthMs]).slice(1)).toEqual([
      [60_000, 120_000],
      [180_000, 20_000],
    ]);
    await vi.waitFor(() => expect(call.backend.blobs.size).toBe(3), { timeout: 8000 });
    for (const place of parts.slice(1)) {
      const kept = call.backend.blobs.get(`${encodeBase64url(call.person.account)}/${place.blob}`);
      const ctx = { use: "blob", scope: "conversation", id: place.blob };
      const { chain, device } = call.person;
      const blob = device.open({ chain, scope: "conversation", ctx, envelope: kept?.envelope ?? new Uint8Array(), authenticated: true });
      const opened = blob.ok ? device.openRecordingPart({ chain, scope: "conversation", call: callId, part: blob.plaintext }) : blob;
      expect(opened.ok && [encodeBase64url(opened.part), opened.audio.length, opened.audio.every((byte) => byte === 7)]).toEqual([
        place.id,
        place.lengthMs * 16,
        true,
      ]);
    }
  });

  it("refuses to read or delete a call still up: `live`", async () => {
    atCallingHours();
    model.streamFn = scriptedModel(proposing()).streamFn;
    const call = await setUp();
    const { callId } = await answeredCall(call);
    expect(await op(call, { type: "call_get", opId: "get-1", callId })).toMatchObject({ outcome: "refused", code: "live" });
    expect(await op(call, { type: "call_delete", opId: "delete-1", callId })).toMatchObject({ outcome: "refused", code: "live" });
  });

  it("deletes kept calls by age on the alarm, as `autoDelete` says", async () => {
    atCallingHours();
    model.streamFn = scriptedModel(proposing()).streamFn;
    model.callFn = scriptedCall([{ text: ["Hello there."] }]).fn;
    const call = await setUp();
    expect(await setSettings(call, "auto", 0, { ...DEFAULT_CALL_SETTINGS, autoDelete: 30 })).toMatchObject({ outcome: "done" });
    const callId = await recordedCall(call);
    await vi.waitFor(() => expect(call.backend.blobs.size).toBe(1), { timeout: 8000 });
    // The call is aged in place, so the session's keys stay in force meanwhile.
    const age = (days: number) =>
      runInDurableObject(syloStub(calling, call.person.name), (_instance, state) => {
        state.storage.sql.exec("UPDATE call_records SET opened_at = opened_at - ? WHERE call_id = ?", days * DAY, callId);
      });
    await age(29);
    await alarmOf(call.person.name);
    expect(call.device.arrivals.some(({ frame }) => frame.type === "call_gone")).toBe(false);
    await age(1);
    await alarmOf(call.person.name);
    await call.device.until((each) => each.type === "call_gone" && each.callId === callId, 8000);
    await vi.waitFor(() => expect(call.backend.blobs.size).toBe(0), { timeout: 8000 });
  });
});

describe("the call settings", { timeout: FLOW_MS }, () => {
  it("are synced at version 0, set at the version read, refused past the spec's limits, and kept sealed", async () => {
    atCallingHours();
    model.streamFn = scriptedModel(proposing()).streamFn;
    const call = await setUp();
    expect(settingsFrames(call).at(-1)).toEqual({ type: "call_settings", version: 0, settings: DEFAULT_CALL_SETTINGS });
    const mine: CallSettings = { ...DEFAULT_CALL_SETTINGS, shareCallback: true, callback: "+14155550123", hold: 3, askWait: 4, voicemail: "none" };
    expect(await setSettings(call, "s-1", 0, mine)).toMatchObject({ outcome: "done" });
    await vi.waitFor(() => expect(settingsFrames(call).at(-1)).toMatchObject({ version: 1, settings: mine, at: expect.any(Number) }));
    // At an older version: `changed`, with the settings as they are.
    expect(await setSettings(call, "s-2", 0, DEFAULT_CALL_SETTINGS)).toMatchObject({ outcome: "refused", code: "changed" });
    // Exactly what is kept: done, at the same version.
    expect(await setSettings(call, "s-3", 1, mine)).toMatchObject({ outcome: "done" });
    expect(settingsFrames(call).at(-1)?.version).toBe(1);
    // The person's own voice before it is made: `no_voice`.
    expect(await setSettings(call, "s-4", 1, { ...mine, voice: "own" })).toMatchObject({ outcome: "refused", code: "no_voice" });
    // Past the limits the frame isn't read at all.
    for (const [index, wrong] of [{ hold: 11 }, { askWait: 0 }, { askWait: 6 }, { autoDelete: 7 }, { voicemail: "custom" }].entries()) {
      call.device.sendText(JSON.stringify({ v: PROTOCOL_MAJOR, type: "call_settings_set", opId: `bad-${index}`, version: 1, settings: { ...mine, ...wrong } }));
      const { frame } = await call.device.until((each) => each.type === "error" || ("opId" in each && each.opId === `bad-${index}`), 8000);
      expect(frame).toMatchObject({ type: "error", code: "invalid_frame" });
    }
    const dump = await dumpOf(call.person.name);
    expect(dump).not.toContain("+14155550123");
    expect(dump).not.toContain("4155550123");
    // The record's copy is at the backend, sealed.
    await vi.waitFor(() => expect(call.backend.recordsOf(call.person).some((each) => each.kind === "call-settings")).toBe(true), { timeout: 8000 });
  });

  it("are what the next call is proposed with", async () => {
    atCallingHours();
    model.streamFn = scriptedModel(proposing()).streamFn;
    const call = await setUp();
    const mine: CallSettings = {
      ...DEFAULT_CALL_SETTINGS,
      voice: "sage",
      voicemail: "custom",
      vmText: "Please call back about the booking.",
      shareCallback: true,
      callback: "+14155550123",
      hold: 3,
      record: false,
    };
    expect(await setSettings(call, "s-1", 0, mine)).toMatchObject({ outcome: "done" });
    call.device.send({ type: "send", clientMessageId: "ask", text: "Call them for me" });
    await call.device.until((frame) => frame.type === "ack" && frame.clientMessageId === "ask", 8000);
    await alarmOf(call.person.name);
    const card = await callCard(call.device);
    expect(actionOf(call.person, card)).toMatchObject({
      voice: "sage",
      voicemail: "custom",
      vmText: "Please call back about the booking.",
      callback: "+14155550123",
      hold: 3,
      record: false,
    });
    const approving = await callFrame(call.device, (frame) => frame.state === "approving");
    expect(approving).toMatchObject({ voice: "sage", recording: false });
  });
});

describe("the hold limit", { timeout: FLOW_MS }, () => {
  it("winds a call up politely past the person's limit, then hangs up", async () => {
    atCallingHours();
    model.streamFn = scriptedModel(proposing()).streamFn;
    model.callFn = scriptedCall([{ tools: [{ name: "hold", arguments: { on: true } }] }]).fn;
    const call = await setUp();
    expect(await setSettings(call, "hold", 0, { ...DEFAULT_CALL_SETTINGS, hold: 1 })).toMatchObject({ outcome: "done" });
    const { callId, variables } = await answeredCall(call);
    await readAnswer(
      await call.phone(
        turnRequest(variables, [
          { role: "assistant", content: GREETING },
          { role: "user", content: "Please hold." },
        ]),
      ),
    );
    await callFrame(call.device, (frame) => frame.callId === callId && frame.state === "hold");
    const added = () => call.fake.sent.filter((sent) => sent.path.endsWith("/actions/ai_assistant_add_messages")).length;
    const hangups = () => call.fake.sent.filter((sent) => sent.path.endsWith("/actions/hangup")).length;
    later(50_000);
    await alarmOf(call.person.name);
    expect(added()).toBe(0);
    later(11_000);
    await alarmOf(call.person.name);
    expect(added()).toBe(1);
    expect(JSON.stringify(call.fake.sent.at(-1)?.body)).toContain("[sylo:hold-limit]");
    expect(hangups()).toBe(0);
    later(46_000);
    await alarmOf(call.person.name);
    expect(hangups()).toBe(1);
    const dial = dialled(call.fake);
    await call.phone(await call.fake.webhook(FakeTelnyx.event("call.hangup", dial.controlId, dial.clientState, { hangup_cause: "normal_clearing" })));
    const ended = await callFrame(call.device, (frame) => frame.callId === callId && frame.state === "ended");
    expect(ended).toMatchObject({ outcome: "failed", summary: "Hung up after 1 minute on hold." });
  });
});
