// Lab asks a chat turn's first model call while the intake call is out and adopts it when its request is the one the turn sends after the plan.
// The edge tests' bindings turn that off (`SPECULATE_FIRST`, vitest.config.ts) because a call made ahead and let go uses up a scripted reply; this is the one test with it on, through
// `globalThis.speculateFirst`, which `ModesSylo` (vitest.main.ts) reads as it starts. A plan that is not a chat lets the call go, and the scripted model's replies are still its own.
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { isIntakeCall, type ScriptedModel, scriptedModel } from "@sylo/loop/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const WAIT_MS = 20_000;

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
  (globalThis as { speculateFirst?: true | undefined }).speculateFirst = undefined;
});

/** A lab account with a device holding its session, the first call ahead on. */
async function setUp(ahead: boolean): Promise<Device> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
  if (ahead) {
    (globalThis as { speculateFirst?: true }).speculateFirst = true;
  }
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const device = await connect(person.name, modes);
  const welcome = (await device.open(0, 4)).find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  return device;
}

/** The intake call is answered with a plan that is a chat; every other call is the scripted turn's. */
const planned = (scripted: ScriptedModel, words: string): StreamFn => {
  const intake = scriptedModel([], { text: [JSON.stringify({ ack: "", items: [{ words, route: "answer", wants: "know" }] })] }, { answersIntake: true });
  return (modelArg, context, options) =>
    isIntakeCall(context.messages) ? intake.streamFn(modelArg, context, options) : scripted.streamFn(modelArg, context, options);
};

const presence = (device: Device): string | undefined => device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);
const speculated = (logged: { readonly mock: { readonly calls: readonly (readonly unknown[])[] } }): string[] =>
  logged.mock.calls.flatMap((args) => {
    const line = args.map(String).join(" ");
    return line.startsWith('{"event":"turn.speculate"') ? [(JSON.parse(line) as { outcome: string }).outcome] : [];
  });

const logs = (logged: { readonly mock: { readonly calls: readonly (readonly unknown[])[] } }, event: string): Record<string, unknown>[] =>
  logged.mock.calls.flatMap((args) => {
    const line = args.map(String).join(" ");
    return line.startsWith(`{"event":"${event}"`) ? [JSON.parse(line) as Record<string, unknown>] : [];
  });

describe("a chat turn's first call made ahead, end to end in lab", () => {
  it("is adopted: the turn's first step is that one call, and its reply is the person's", { timeout: 60_000 }, async () => {
    const device = await setUp(true);
    const logged = vi.spyOn(console, "log");
    const scripted = scriptedModel([{ text: ["It is 14."] }]);
    const words = "what is my locker number?";
    model.streamFn = planned(scripted, words);
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: words });
    await vi.waitFor(() => expect(speculated(logged)).toEqual(["adopted"]), { timeout: WAIT_MS });
    await vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });
    expect(scripted.calls).toHaveLength(1);
    expect(JSON.stringify(device.arrivals)).toContain("It is 14.");
    // The lab logs name counts and timings only: what the intake read cost and made of the plan, and what the person was first shown.
    expect(logs(logged, "turn.intake")[0]).toMatchObject({ calls: 1, cost_micro_usd: expect.any(Number), know: 1, about: 0 });
    expect(logs(logged, "turn.speculate")[0]).toMatchObject({ outcome: "adopted", cost_micro_usd: 0 });
    expect(logs(logged, "turn.first_line")).toEqual([expect.objectContaining({ source: "reply", ms_since_delivered: expect.any(Number) })]);
    expect(JSON.stringify(logs(logged, "turn.first_line"))).not.toContain("locker");
    // No registered mode carries the status packet, so no board answer is tried and no plan shape is logged.
    expect(logs(logged, "turn.plan_shape")).toEqual([]);
  });

  it("is not made where the tests' bindings have it off: a call let go never uses up a scripted reply", { timeout: 60_000 }, async () => {
    const device = await setUp(false);
    const logged = vi.spyOn(console, "log");
    const scripted = scriptedModel([{ text: ["It is 14."] }]);
    const words = "what is my locker number?";
    model.streamFn = planned(scripted, words);
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: words });
    await vi.waitFor(() => expect(scripted.calls.length).toBeGreaterThan(0), { timeout: WAIT_MS });
    await vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });
    expect(speculated(logged)).toEqual([]);
    expect(scripted.calls).toHaveLength(1);
  });
});
