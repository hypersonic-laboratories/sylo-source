// The numbers a person allows, on a production Worker (client protocol, rule 921): the list is kept and synced, but never read for dialling.
// A number on it is looked up and judged as any other, here a mobile, refused; and the edge logs that it ignored the list, without the number.
// The phone line here is read exactly as a production Worker reads it (`phoneLine` with `SYLO_ENV` `production`), while the rest of the Sylo
// runs locally: workerd has no jurisdictions and the tests' devices are development ones, which a production Sylo refuses.

import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { ALLOWED_LINES_MINOR, type CallSettings, DEFAULT_CALL_SETTINGS } from "@sylo/protocol/client/call";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACME, alarmOf, atCallingHours, caller, callFrame, calling, callStart, fetchVia } from "./call-testing.ts";
import type { PhoneEnv } from "./phone/config.ts";
import { FakeTelnyx } from "./phone/fake-telnyx.ts";
import type { TelnyxFetch } from "./phone/telnyx.ts";
import { TestBackend, TestPerson } from "./test-backend.ts";
import type { CallModel } from "./turn-host.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined, callFn: undefined as CallModel | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined, callModel: () => model.callFn }));
vi.mock("./phone/line.ts", async (original) => {
  const real = await original<typeof import("./phone/line.ts")>();
  return {
    ...real,
    phoneLine: (env: PhoneEnv, send?: TelnyxFetch) => real.phoneLine({ ...env, SYLO_ENV: "production" }, send),
    phoneLineFor: (env: PhoneEnv, account: string | undefined, send?: TelnyxFetch) => real.phoneLineFor({ ...env, SYLO_ENV: "production" }, account, send),
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the numbers a person allows, in production", { timeout: 30_000 }, () => {
  it("are kept but ignored for dialling: a number on the list is looked up and refused as a mobile, and the edge says it ignored the list", async () => {
    atCallingHours();
    const log = vi.spyOn(console, "log");
    model.streamFn = scriptedModel([
      { commands: ["sylo help call start"] },
      { commands: [callStart({ to: ACME.to, name: "Mum" })] },
      { text: ["I can't call that number."] },
    ]).streamFn;
    const person = new TestPerson();
    const fake = await FakeTelnyx.create();
    const backend = new TestBackend(person);
    (globalThis as { phoneCallEnv?: unknown }).phoneCallEnv = { ...fake.env(), SYLO: calling.SYLO, SYLO_ENV: "local" };
    vi.spyOn(globalThis, "fetch").mockImplementation(fetchVia(backend, fake, globalThis.fetch));
    const call = await caller({ person, fake, backend, minor: ALLOWED_LINES_MINOR });
    fake.lookups.set(ACME.e164, { lineType: "mobile" });

    const listed: CallSettings = { ...DEFAULT_CALL_SETTINGS, allowed: [{ number: ACME.e164, label: "Mum", agreed: 1_792_620_000_000 }] };
    call.device.send({ type: "call_settings_set", opId: "s-1", version: 0, settings: listed });
    const { frame } = await call.device.until((each) => each.type === "call_settings_result" && each.opId === "s-1", 8000);
    expect(frame).toMatchObject({ outcome: "done" });
    await call.device.until((each) => each.type === "call_settings" && each.settings?.allowed?.length === 1, 8000);

    call.device.send({ type: "send", clientMessageId: "ask", text: "Call Mum for me" });
    await call.device.until((each) => each.type === "ack" && each.clientMessageId === "ask", 8000);
    await alarmOf(person.name);
    const refused = await callFrame(call.device, (each) => each.state === "refused");
    expect(refused.reason).toBe("mobile");
    expect(fake.sent.filter((sent) => sent.path.startsWith("/number_lookup/"))).toHaveLength(1);
    expect(call.device.arrivals.some(({ frame: each }) => each.type === "card" && each.kind === "approval")).toBe(false);
    const lines = log.mock.calls.flatMap((args: unknown[]) => (typeof args[0] === "string" ? [args[0]] : []));
    expect(lines.filter((line) => line.includes('"call.allowed_ignored"'))).toHaveLength(1);
    expect(lines.some((line) => line.includes('"call.allowed_line"'))).toBe(false);
    expect(lines.join("\n")).not.toContain(ACME.e164.slice(2));
  });
});
