// Calls for the testers alone (`CALLS` is `testers`): an account `CALL_TEST_ACCOUNTS` doesn't list has no `call` in its command line, a turn that
// names it is told calls are coming soon, nothing is looked up or dialled, no card opens and no call settings are synced; a listed account calls.

import type { StreamFn } from "@sylo/loop/agent-run";
import { commandResults, scriptedModel } from "@sylo/loop/testing";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { alarmOf, atCallingHours, caller, callStart, fetchVia } from "./call-testing.ts";
import { FakeTelnyx } from "./phone/fake-telnyx.ts";
import { TestBackend, TestPerson } from "./test-backend.ts";
import type { CallModel } from "./turn-host.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined, callFn: undefined as CallModel | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined, callModel: () => model.callFn }));

afterEach(() => {
  (globalThis as { callsMode?: unknown }).callsMode = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function open(person: TestPerson): Promise<{ readonly fake: FakeTelnyx; readonly call: Awaited<ReturnType<typeof caller>> }> {
  const fake = await FakeTelnyx.create();
  const backend = new TestBackend(person);
  vi.spyOn(globalThis, "fetch").mockImplementation(fetchVia(backend, fake, globalThis.fetch));
  return { fake, call: await caller({ person, fake, backend }) };
}

describe("calls for the testers alone", { timeout: 30_000 }, () => {
  it("are coming soon for an account that isn't listed: the turn is told so and nothing is dialled", async () => {
    atCallingHours();
    const main = scriptedModel([{ commands: [callStart()] }, { text: ["Calls are coming soon."] }]);
    model.streamFn = main.streamFn;
    const person = new TestPerson();
    (globalThis as { callsMode?: unknown }).callsMode = { CALLS: "testers", CALL_TEST_ACCOUNTS: encodeBase64url(new Uint8Array(32).fill(7)) };
    const { fake, call } = await open(person);

    call.device.send({ type: "send", clientMessageId: "ask", text: "Call Bella Pasta for a table" });
    await call.device.until((each) => each.type === "ack" && each.clientMessageId === "ask", 8000);
    await alarmOf(person.name);
    await vi.waitFor(() => expect(main.calls.length).toBeGreaterThanOrEqual(2), { timeout: 8000 });
    expect(commandResults(main.calls[1]?.messages ?? []).at(-1)).toContain("error unavailable: Phone calls are coming soon to Sylo, so nothing was dialled.");
    expect(fake.sent).toHaveLength(0);
    expect(call.device.arrivals.some(({ frame }) => frame.type === "card" && frame.kind === "approval")).toBe(false);
    expect(call.device.arrivals.some(({ frame }) => frame.type === "call" || frame.type === "call_settings")).toBe(false);
  });

  it("are on for a listed account: its settings sync and the call is proposed", async () => {
    atCallingHours();
    const main = scriptedModel([{ commands: ["sylo help call start"] }, { commands: [callStart()] }, { text: ["Asking you first."] }]);
    model.streamFn = main.streamFn;
    const person = new TestPerson();
    (globalThis as { callsMode?: unknown }).callsMode = { CALLS: "testers", CALL_TEST_ACCOUNTS: person.name };
    const { call } = await open(person);
    await call.device.until((each) => each.type === "call_settings", 8000);

    call.device.send({ type: "send", clientMessageId: "ask", text: "Call Bella Pasta for a table" });
    await call.device.until((each) => each.type === "ack" && each.clientMessageId === "ask", 8000);
    await alarmOf(person.name);
    await vi.waitFor(() => expect(main.calls.length).toBeGreaterThanOrEqual(3), { timeout: 8000 });
    expect(commandResults(main.calls[2]?.messages ?? []).at(-1)).not.toContain("coming soon");
  });
});
