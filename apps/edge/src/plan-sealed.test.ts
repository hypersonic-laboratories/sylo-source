// An account's plan as its Sylo's object wires it, in workerd against the test backend: the meter and the limits follow the plan the backend holds, it is
// read when a session opens and before an alarm's work with nobody connected, and an outage leaves the person where they were.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { NOTICES } from "@sylo/loop/turns";
import { type ServerFrame, SPARKS_MINOR, type SparksFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SpendGuard } from "./model/spend.ts";
import { PLAN_ASKED_FRESH_MS, PLAN_READ_EVERY_MS } from "./plan-read.ts";
import { PLANS, SPARKS_PER_USD } from "./sparks.ts";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const seen = vi.hoisted(() => ({
  streamFn: undefined as StreamFn | undefined,
  // What stands in for the model layer refusing a call its guard doesn't allow: it fails as a refused call does.
  refused: undefined as StreamFn | undefined,
  book: 0,
  asked: [] as boolean[],
}));
vi.mock("./turn-host.ts", () => ({
  turnModel: (_env: unknown, _log: unknown, _purpose: unknown, guard: SpendGuard | undefined) => {
    const inner = seen.streamFn;
    return inner === undefined
      ? undefined
      : (...args: Parameters<StreamFn>) => {
          const allowed = guard?.allows() ?? false;
          seen.asked.push(allowed);
          if (!allowed && seen.refused !== undefined) {
            return seen.refused(...args);
          }
          guard?.record(seen.book, 1);
          return inner(...args);
        };
  },
  labelModel: () => undefined,
  toolModel: () => undefined,
}));

afterEach(() => {
  vi.restoreAllMocks();
});

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome");
  if (found?.type !== "welcome" || found.activationKey === undefined) {
    throw new Error("no activation key");
  }
  return found.activationKey;
}

let asks = 0;
async function meter(device: Device): Promise<SparksFrame> {
  asks += 1;
  const requestId = `plan-sparks-${asks}`;
  device.send({ type: "sparks_get", requestId });
  const { frame } = await device.until((each) => each.type === "sparks" && each.requestId === requestId);
  if (frame.type !== "sparks") {
    throw new Error("not a sparks frame");
  }
  return frame;
}

async function opened(person: TestPerson): Promise<{ readonly device: Device; readonly activationKey: string }> {
  const device = await connect(person.name);
  return { device, activationKey: activationKeyOf(await device.open(0, SPARKS_MINOR)) };
}

function replies(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
}

const FREE_USD = PLANS.free.sparksPerWeek / SPARKS_PER_USD;

describe("an account's plan", () => {
  it("is what the meter says, read from the backend as soon as a device asks, Free for one nobody set", async () => {
    const onMax = new TestPerson();
    const onFree = new TestPerson();
    const backend = new TestBackend(onMax, onFree);
    serve(backend);

    backend.plan = "max";
    const max = await opened(onMax);
    expect(await meter(max.device)).toMatchObject({ plan: "max", used: 0, limit: PLANS.max.sparksPerWeek });

    backend.plan = "free";
    const free = await opened(onFree);
    expect(await meter(free.device)).toMatchObject({ plan: "free", used: 0, limit: PLANS.free.sparksPerWeek });
  });

  it("is read when a session opens, with no paid work and no one asking", async () => {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    backend.plan = "plus";
    serve(backend);
    const { device, activationKey } = await opened(person);
    expect(backend.planAnswered).toEqual([]);
    const { id: _, ...session } = person.session(activationKey);
    device.send(session);
    await vi.waitFor(() => expect(backend.planAnswered).toEqual([{ method: "GET", target: "/v1/plan", status: 200 }]), { timeout: 5000 });
    expect(await meter(device)).toMatchObject({ plan: "plus", limit: PLANS.plus.sparksPerWeek });
    expect(backend.planAnswered).toHaveLength(1);
  });

  it("is read again when a screen asks once the plan held is 10 seconds old, so one just bought shows in the next answer", async () => {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    serve(backend);
    const { device } = await opened(person);
    expect(await meter(device)).toMatchObject({ plan: "free", limit: PLANS.free.sparksPerWeek });
    backend.plan = "plus";
    expect(await meter(device)).toMatchObject({ plan: "free" });
    expect(backend.planAnswered).toHaveLength(1);
    const real = Date.now.bind(Date);
    vi.spyOn(Date, "now").mockImplementation(() => real() + PLAN_ASKED_FRESH_MS);
    expect(await meter(device)).toMatchObject({ plan: "plus", limit: PLANS.plus.sparksPerWeek });
    expect(backend.planAnswered).toHaveLength(2);
  });

  it.each([
    ["max", "Two."],
    ["free", NOTICES.sparks_out],
  ] as const)(
    "holds the person to their week on %s: past Free's week Max answers the next turn, and Free stops it",
    async (plan, second) => {
      seen.streamFn = scriptedModel([{ text: ["One."] }, { text: ["Two."] }], { fail: true }).streamFn;
      seen.refused = scriptedModel([], { fail: true }).streamFn;
      // A turn makes several model calls, each allowed while the week has room before it: three of this size take the account past Free's week by the end of the turn.
      seen.book = FREE_USD * 0.45;
      seen.asked.length = 0;
      const person = new TestPerson();
      const backend = new TestBackend(person);
      backend.plan = plan;
      serve(backend);
      const { device, activationKey } = await opened(person);
      const { id: _, ...session } = person.session(activationKey);
      device.send(session);
      await vi.waitFor(() => expect(backend.planAnswered).toHaveLength(1), { timeout: 5000 });
      device.send({ type: "send", clientMessageId: "one", text: "Hello" });
      // On Free the turn's calls take the week past 80%, so the one line before it runs out comes during that turn; Max's week has room.
      const first = plan === "free" ? [expect.stringContaining("of this week's Sparks left"), "One."] : ["One."];
      await vi.waitFor(() => expect(replies(device)).toEqual(first), { timeout: 5000 });
      seen.book = 0;
      device.send({ type: "send", clientMessageId: "two", text: "Again" });
      await vi.waitFor(() => expect(replies(device)).toEqual([...first, second]), { timeout: 8000 });
      expect(seen.asked.at(-1)).toBe(plan === "max");
    },
    20_000,
  );

  it("stays what it was when a read fails, and a plan never read is Free and stored nowhere", async () => {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    backend.outage = "network";
    serve(backend);
    const { device } = await opened(person);
    expect(await meter(device)).toMatchObject({ plan: "free", limit: PLANS.free.sparksPerWeek });
    const stub = syloStub(env, person.name);
    expect(await runInDurableObject(stub, (_instance, state) => state.storage.kv.get("plan.known"))).toBeUndefined();
    expect(backend.planAnswered).toHaveLength(1);

    const later = new TestPerson();
    const reachable = new TestBackend(later);
    reachable.plan = "max";
    vi.restoreAllMocks();
    serve(reachable);
    const kept = await opened(later);
    expect(await meter(kept.device)).toMatchObject({ plan: "max" });
    reachable.outage = "network";
    const real = Date.now.bind(Date);
    vi.spyOn(Date, "now").mockImplementation(() => real() + PLAN_READ_EVERY_MS + 1000);
    expect(await meter(kept.device)).toMatchObject({ plan: "max", limit: PLANS.max.sparksPerWeek });
    expect(reachable.planAnswered.at(-1)).toMatchObject({ target: "/v1/plan", code: "outage" });
  });

  it("is read before an alarm's work, with nobody connected, when none has been, and then not at each alarm", async () => {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    backend.plan = "pro";
    serve(backend);
    const stub = syloStub(env, person.name);
    const ring = async (): Promise<void> => {
      await runInDurableObject(stub, (_instance, state) => state.storage.setAlarm(Date.now() + 3_600_000));
      expect(await runDurableObjectAlarm(stub)).toBe(true);
    };
    await ring();
    expect(backend.planAnswered).toHaveLength(1);
    expect(await runInDurableObject(stub, (_instance, state) => state.storage.kv.get("plan.known"))).toMatchObject({ plan: "pro" });
    await ring();
    expect(backend.planAnswered).toHaveLength(1);
  });
});
