// The numbers a person allows their Sylo to call, end to end in workerd on a local Worker (client protocol, rules 919 to 921; crypto objects,
// rule 263): kept sealed in the call settings, never told to nor dropped by a device of an older minor; a call to one skips the lookup and its
// verdict alone, is proposed with `line` `allowed`, carded only to a device that reads it, and refused before the dial once the number left the
// list. The production side is calls-allowed-production.test.ts.

import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { ALLOWED_LINES_MINOR, type CallSettings, type CallSettingsFrame, DEFAULT_CALL_SETTINGS } from "@sylo/protocol/client/call";
import { PROTOCOL_MAJOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACME, actionOf, alarmOf, atCallingHours, type Caller, callCard, caller, callFrame, calling, callStart, dumpOf, fetchVia } from "./call-testing.ts";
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
const OLDER = ALLOWED_LINES_MINOR - 1;

/** A person whose Sylo places calls, with a device of the minor that carries the list; ACME's line is a mobile, as a person's would be. */
async function setUp(person = new TestPerson()): Promise<Caller> {
  const fake = await FakeTelnyx.create();
  const backend = new TestBackend(person);
  (globalThis as { phoneCallEnv?: unknown }).phoneCallEnv = { ...fake.env(), SYLO: calling.SYLO, SYLO_ENV: "local" };
  vi.spyOn(globalThis, "fetch").mockImplementation(fetchVia(backend, fake, globalThis.fetch));
  const call = await caller({ person, fake, backend, minor: ALLOWED_LINES_MINOR, level: "conservative" });
  fake.lookups.set(ACME.e164, { lineType: "mobile" });
  return call;
}

/** A second device of the person's, of `minor`, holding a session. */
async function device(call: Caller, minor: number): Promise<Device> {
  const other = await connect(call.person.name, calling);
  const frames = await other.open(0, minor);
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = call.person.session(key);
  other.send(session);
  await other.drain();
  return other;
}

async function setSettings(on: Device, opId: string, version: number, settings: CallSettings): Promise<ServerFrame> {
  on.send({ type: "call_settings_set", opId, version, settings });
  const { frame } = await on.until((each) => "opId" in each && each.opId === opId, 8000);
  return frame;
}

function settingsFrames(on: Device): CallSettingsFrame[] {
  return on.arrivals.flatMap(({ frame }) => (frame.type === "call_settings" ? [frame] : []));
}

function lookups(fake: FakeTelnyx): number {
  return fake.sent.filter((sent) => sent.path.startsWith("/number_lookup/")).length;
}

function logged(log: ReturnType<typeof vi.spyOn>, event: string): string[] {
  return log.mock.calls.flatMap((args: unknown[]) => (typeof args[0] === "string" && args[0].includes(`"${event}"`) ? [args[0]] : []));
}

const MUM = Object.freeze({ number: ACME.e164, label: "Mum", agreed: 1_792_620_000_000 });

describe("the numbers a person allows", { timeout: FLOW_MS }, () => {
  it("are kept sealed with the settings, never told to an older device, and kept when it sets the others", async () => {
    atCallingHours();
    model.streamFn = scriptedModel([]).streamFn;
    const call = await setUp();
    const listed: CallSettings = { ...DEFAULT_CALL_SETTINGS, allowed: [MUM] };
    expect(await setSettings(call.device, "s-1", 0, listed)).toMatchObject({ outcome: "done" });
    await vi.waitFor(() => expect(settingsFrames(call.device).at(-1)).toMatchObject({ version: 1, settings: listed }));

    const older = await device(call, OLDER);
    expect(settingsFrames(older).at(-1)).toEqual({ type: "call_settings", version: 1, at: expect.any(Number), settings: DEFAULT_CALL_SETTINGS });
    // The older device changes the hold, sending what it was told: the list stays (rule 920).
    expect(await setSettings(older, "s-2", 1, { ...DEFAULT_CALL_SETTINGS, hold: 9 })).toMatchObject({ outcome: "done" });
    await vi.waitFor(() => expect(settingsFrames(call.device).at(-1)).toMatchObject({ version: 2, settings: { ...listed, hold: 9 } }));
    expect(settingsFrames(older).at(-1)).toMatchObject({ version: 2, settings: { ...DEFAULT_CALL_SETTINGS, hold: 9 } });
    expect(settingsFrames(older).some((told) => told.settings?.allowed !== undefined)).toBe(false);
    // What it was told back, unchanged, is what is kept: done, and no new version.
    expect(await setSettings(older, "s-3", 2, { ...DEFAULT_CALL_SETTINGS, hold: 9 })).toMatchObject({ outcome: "done" });
    expect(settingsFrames(call.device).at(-1)?.version).toBe(2);
    // It may not send a list at all.
    older.sendText(JSON.stringify({ v: PROTOCOL_MAJOR, type: "call_settings_set", opId: "s-4", version: 2, settings: listed }));
    const { frame } = await older.until((each) => each.type === "error" || ("opId" in each && each.opId === "s-4"), 8000);
    expect(frame).toMatchObject({ type: "error", code: "invalid_frame" });

    // A device of the new minor empties it by leaving `allowed` out.
    expect(await setSettings(call.device, "s-5", 2, { ...DEFAULT_CALL_SETTINGS, hold: 9 })).toMatchObject({ outcome: "done" });
    await vi.waitFor(() =>
      expect(settingsFrames(call.device).at(-1)).toEqual({
        type: "call_settings",
        version: 3,
        at: expect.any(Number),
        settings: { ...DEFAULT_CALL_SETTINGS, hold: 9 },
      }),
    );
    // Six numbers, or one twice, are never read.
    for (const [index, allowed] of [Array.from({ length: 6 }, (_, at) => ({ ...MUM, number: `+1312555010${at}` })), [MUM, MUM]].entries()) {
      call.device.sendText(
        JSON.stringify({ v: PROTOCOL_MAJOR, type: "call_settings_set", opId: `bad-${index}`, version: 3, settings: { ...listed, allowed } }),
      );
      const { frame: refused } = await call.device.until((each) => each.type === "error" || ("opId" in each && each.opId === `bad-${index}`), 8000);
      expect(refused).toMatchObject({ type: "error", code: "invalid_frame" });
    }
    const dump = await dumpOf(call.person.name);
    expect(dump).not.toContain("Mum");
    expect(dump).not.toContain(ACME.e164.slice(2));
  });

  it("let a call to one skip the lookup and its verdict alone: line allowed, carded only to a device that reads it, and logged without the number", async () => {
    atCallingHours();
    const log = vi.spyOn(console, "log");
    model.streamFn = scriptedModel([
      { commands: ["sylo help call start"] },
      { commands: [callStart({ to: ACME.to, name: "Mum" })] },
      { text: ["Waiting for your tap."] },
      { text: ["Calling now."] },
    ]).streamFn;
    const call = await setUp();
    expect(await setSettings(call.device, "s-1", 0, { ...DEFAULT_CALL_SETTINGS, allowed: [MUM] })).toMatchObject({ outcome: "done" });
    const older = await device(call, OLDER);
    call.device.send({ type: "send", clientMessageId: "ask", text: "Call Mum for me" });
    await call.device.until((frame) => frame.type === "ack" && frame.clientMessageId === "ask", 8000);
    await alarmOf(call.person.name);
    const card = await callCard(call.device);
    expect(actionOf(call.person, card)).toMatchObject({ to: ACME.e164, line: "allowed" });
    expect(lookups(call.fake)).toBe(0);
    expect(logged(log, "call.allowed_line")).toHaveLength(1);
    expect(log.mock.calls.flat().join("\n")).not.toContain(ACME.e164.slice(2));
    // The older device is told the call, but never its card, which its core would refuse.
    await callFrame(older, (frame) => frame.state === "approving");
    expect(older.arrivals.some(({ frame }) => frame.type === "card" && frame.kind === "approval")).toBe(false);
    // Approved, it is dialled: hours, limits, pool and Sparks all passed again.
    call.device.send({ type: "approve", cardId: card.cardId, approval: call.person.approval(card.action) });
    await callFrame(call.device, (frame) => frame.state === "ringing");
    expect(call.fake.sent.filter((sent) => sent.method === "POST" && sent.path === "/calls")).toHaveLength(1);
  });

  it("refuse a call to one before the dial once the number has left the list", async () => {
    atCallingHours();
    model.streamFn = scriptedModel([
      { commands: ["sylo help call start"] },
      { commands: [callStart({ to: ACME.to, name: "Mum" })] },
      { text: ["Waiting for your tap."] },
      { text: ["It didn't go."] },
    ]).streamFn;
    const call = await setUp();
    expect(await setSettings(call.device, "s-1", 0, { ...DEFAULT_CALL_SETTINGS, allowed: [MUM] })).toMatchObject({ outcome: "done" });
    call.device.send({ type: "send", clientMessageId: "ask", text: "Call Mum for me" });
    await call.device.until((frame) => frame.type === "ack" && frame.clientMessageId === "ask", 8000);
    await alarmOf(call.person.name);
    const card = await callCard(call.device);
    // Removed while the card waits: the approval it then gets dials nothing (rule 921).
    expect(await setSettings(call.device, "s-2", 1, DEFAULT_CALL_SETTINGS)).toMatchObject({ outcome: "done" });
    call.device.send({ type: "approve", cardId: card.cardId, approval: call.person.approval(card.action) });
    const refused = await callFrame(call.device, (frame) => frame.state === "refused");
    expect(refused.reason).toBe("line");
    expect(call.fake.sent.filter((sent) => sent.method === "POST" && sent.path === "/calls")).toHaveLength(0);
  });
});
