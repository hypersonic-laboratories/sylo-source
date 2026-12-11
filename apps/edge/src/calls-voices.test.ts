// Your Sylo's twelve voices on a call, end to end in workerd against the fake line: a voice of the eight that minor 100 added (client
// protocol, rule 714) is kept, put in the call's action object and spoken by the line; a connection below minor 100 is told it as its family's
// first, gets no card of a call in it (rule 701), and keeps it when it sends back the voice it was told (rule 715).

import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { CALL_VOICES_MINOR, type CallSettings, type CallSettingsFrame, DEFAULT_CALL_SETTINGS } from "@sylo/protocol/client/call";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { actionOf, alarmOf, atCallingHours, type Caller, callCard, caller, callFrame, calling, dialled, fetchVia, proposing } from "./call-testing.ts";
import { FakeTelnyx } from "./phone/fake-telnyx.ts";
import { TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";
import type { CallModel } from "./turn-host.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined, callFn: undefined as CallModel | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined, callModel: () => model.callFn }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const FLOW_MS = 30_000;

/** The person's newer device, of minor 100, and an older one of minor 99 holding a session for the same Sylo. */
async function setUp(): Promise<{ readonly call: Caller; readonly older: Device }> {
  const person = new TestPerson();
  const fake = await FakeTelnyx.create();
  const backend = new TestBackend(person);
  (globalThis as { phoneCallEnv?: unknown }).phoneCallEnv = { ...fake.env(), SYLO: calling.SYLO, SYLO_ENV: "local" };
  vi.spyOn(globalThis, "fetch").mockImplementation(fetchVia(backend, fake, globalThis.fetch));
  const call = await caller({ person, fake, backend, minor: CALL_VOICES_MINOR, level: "conservative" });
  const older = await connect(person.name, calling);
  const frames = await older.open(0, CALL_VOICES_MINOR - 1);
  const welcome = frames.find((frame) => frame.type === "welcome");
  expect(welcome).toMatchObject({ minor: CALL_VOICES_MINOR - 1 });
  return { call, older };
}

async function op(device: Device, frame: { readonly type: string; readonly opId: string } & Record<string, unknown>): Promise<ServerFrame> {
  device.send(frame as never);
  const { frame: answer } = await device.until((each) => "opId" in each && each.opId === frame.opId, 8000);
  return answer;
}

function settingsFrames(device: Device): CallSettingsFrame[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "call_settings" ? [frame] : []));
}

describe("your Sylo's twelve voices", { timeout: FLOW_MS }, () => {
  it("keeps a new voice, tells an older device its family's first, and keeps it when that device changes something else", async () => {
    atCallingHours();
    model.streamFn = scriptedModel(proposing()).streamFn;
    const { call, older } = await setUp();
    const hazel: CallSettings = { ...DEFAULT_CALL_SETTINGS, voice: "hazel" };
    expect(await op(call.device, { type: "call_settings_set", opId: "s-1", version: 0, settings: hazel })).toMatchObject({ outcome: "done" });
    await vi.waitFor(() => expect(settingsFrames(call.device).at(-1)).toMatchObject({ version: 1, settings: { voice: "hazel" } }));
    await vi.waitFor(() => expect(settingsFrames(older).at(-1)).toMatchObject({ version: 1, settings: { voice: "aster" } }));

    // The older device holds 3 minutes on hold, sending back the voice it was told: the person's voice stays hazel.
    const told = settingsFrames(older).at(-1)?.settings ?? DEFAULT_CALL_SETTINGS;
    expect(await op(older, { type: "call_settings_set", opId: "s-2", version: 1, settings: { ...told, hold: 3 } })).toMatchObject({ outcome: "done" });
    await vi.waitFor(() => expect(settingsFrames(call.device).at(-1)).toMatchObject({ version: 2, settings: { voice: "hazel", hold: 3 } }));
    await vi.waitFor(() => expect(settingsFrames(older).at(-1)).toMatchObject({ version: 2, settings: { voice: "aster", hold: 3 } }));
    // Sent again as it was told, it is exactly what is kept: done, and no new version.
    expect(await op(older, { type: "call_settings_set", opId: "s-3", version: 2, settings: { ...told, hold: 3 } })).toMatchObject({ outcome: "done" });
    // Another family's voice from the older device is the person's choice, and is taken.
    expect(await op(older, { type: "call_settings_set", opId: "s-4", version: 2, settings: { ...told, hold: 3, voice: "sage" } })).toMatchObject({
      outcome: "done",
    });
    await vi.waitFor(() => expect(settingsFrames(call.device).at(-1)).toMatchObject({ version: 3, settings: { voice: "sage" } }));
    expect(await op(call.device, { type: "call_settings_set", opId: "s-5", version: 3, settings: hazel })).toMatchObject({ outcome: "done" });

    // The card goes to the newer device alone; the older one is told the call, in its family's first voice, and never its card.
    call.device.send({ type: "send", clientMessageId: "ask", text: "Call them for me" });
    await call.device.until((frame) => frame.type === "ack" && frame.clientMessageId === "ask", 8000);
    await alarmOf(call.person.name);
    const card = await callCard(call.device);
    expect(actionOf(call.person, card)).toMatchObject({ voice: "hazel" });
    expect(await callFrame(call.device, (frame) => frame.state === "approving")).toMatchObject({ voice: "hazel" });
    expect(await callFrame(older, (frame) => frame.state === "approving")).toMatchObject({ voice: "aster" });
    expect(older.arrivals.some(({ frame }) => frame.type === "card" && frame.cardId === card.cardId)).toBe(false);

    // Approved on the newer device, the call speaks in hazel's voice at the line.
    call.device.send({ type: "approve", cardId: card.cardId, approval: call.person.approval(card.action) });
    await callFrame(call.device, (frame) => frame.state === "ringing");
    const dial = dialled(call.fake);
    await call.phone(await call.fake.webhook(FakeTelnyx.event("call.answered", dial.controlId, dial.clientState)));
    await callFrame(call.device, (frame) => frame.state === "live");
    const started = call.fake.sent.find((sent) => sent.path.endsWith("/actions/ai_assistant_start"))?.body;
    expect(JSON.stringify(started)).toContain("Telnyx.Ultra.v-hazel");
    expect(older.arrivals.some(({ frame }) => frame.type === "card" && frame.cardId === card.cardId)).toBe(false);
  });

  it("syncs a call's open card in a new voice to a device of minor 100, and none to an older one", async () => {
    atCallingHours();
    model.streamFn = scriptedModel(proposing()).streamFn;
    const { call } = await setUp();
    expect(await op(call.device, { type: "call_settings_set", opId: "s-1", version: 0, settings: { ...DEFAULT_CALL_SETTINGS, voice: "heron" } })).toMatchObject(
      {
        outcome: "done",
      },
    );
    call.device.send({ type: "send", clientMessageId: "ask", text: "Call them for me" });
    await call.device.until((frame) => frame.type === "ack" && frame.clientMessageId === "ask", 8000);
    await alarmOf(call.person.name);
    const card = await callCard(call.device);
    const synced = async (minor: number): Promise<ServerFrame[]> => (await connect(call.person.name, calling)).open(0, minor);
    const newer = await synced(CALL_VOICES_MINOR);
    expect(newer.some((frame) => frame.type === "card" && frame.cardId === card.cardId)).toBe(true);
    const older = await synced(CALL_VOICES_MINOR - 1);
    expect(older.some((frame) => frame.type === "card" && frame.cardId === card.cardId)).toBe(false);
    expect(older.find((frame) => frame.type === "call")).toMatchObject({ voice: "wren" });
    expect(older.find((frame) => frame.type === "call_settings")).toMatchObject({ settings: { voice: "wren" } });
  });
});
