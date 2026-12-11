// The person's Transcendence envelope, end to end in workerd: set from a device, checked in the core and kept sealed, refused when it does not
// verify or is past its time, and withdrawn (the commands spec, rules 119 and 120).

import { runInDurableObject } from "cloudflare:test";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import type { EnvelopeFrame } from "@sylo/protocol/client/call";
import { afterEach, describe, expect, it, vi } from "vitest";
import { atCallingHours, type Caller, caller, calling, fetchVia } from "./call-testing.ts";
import { FakeTelnyx } from "./phone/fake-telnyx.ts";
import { syloStub } from "./sylo.ts";
import { TestBackend, TestPerson } from "./test-backend.ts";
import type { Device } from "./test-device.ts";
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
  return caller({ person, fake, backend });
}

const FLOW_MS = 30_000;

/** Sets an envelope from the device and answers what the server said of it. */
async function setEnvelope(device: Device, opId: string, envelope: string | undefined): Promise<{ readonly outcome: string; readonly code?: string }> {
  device.send({ type: "envelope_set", opId, ...(envelope === undefined ? {} : { envelope }) });
  const { frame } = await device.until((each) => each.type === "envelope_result" && each.opId === opId, 8000);
  return frame.type === "envelope_result" ? { outcome: frame.outcome, ...(frame.code === undefined ? {} : { code: frame.code }) } : { outcome: "none" };
}

function envelopes(device: Device): EnvelopeFrame[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "envelope" ? [frame] : []));
}

describe("the Transcendence envelope", { timeout: FLOW_MS }, () => {
  it("is checked and kept from a device, and refused when it doesn't verify or is past its time; withdrawn, it is none", async () => {
    atCallingHours();
    model.streamFn = scriptedModel([]).streamFn;
    const call = await setUp();
    const { device, person } = call;
    expect(envelopes(device).at(-1)).toEqual({ type: "envelope", state: "none", version: 0 });
    expect(await setEnvelope(device, "bad", "AAAA")).toEqual({ outcome: "refused", code: "invalid" });
    const past = person.envelope({}, { nbf: Date.now() - 2 * 24 * 60 * 60_000, exp: Date.now() - 1000 });
    expect((await setEnvelope(device, "past", past)).outcome).toBe("refused");
    expect(await setEnvelope(device, "good", person.envelope({ perDay: 2, minutes: 12 }))).toEqual({ outcome: "done" });
    expect(envelopes(device).at(-1)).toMatchObject({ state: "active", version: 1, call: { perDay: 2, minutes: 12, own: false, share: false }, used: 0 });
    expect(await setEnvelope(device, "none", undefined)).toEqual({ outcome: "done" });
    expect(envelopes(device).at(-1)).toMatchObject({ state: "none", version: 2 });
    // Kept sealed: nothing of its call part in the clear.
    await runInDurableObject(syloStub(calling, person.name), (_instance, state) => {
      const rows = state.storage.sql.exec("SELECT * FROM call_envelope").toArray();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.sealed).toBeNull();
    });
  });
});
