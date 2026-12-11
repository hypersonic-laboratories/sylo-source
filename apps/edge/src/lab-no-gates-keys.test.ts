// The session's keys stay while any device is connected and for an hour after the last one goes. The keys stay in the object's memory either way.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { PROTOCOL_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Sylo } from "./sylo.ts";
import { IDLE_TAIL_MS } from "./sylo-timing.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { holdClock, releaseClock } from "./test-clock.ts";
import { connect, type Device } from "./test-device.ts";
import { replied } from "./test-replied.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({
  turnModel: () => model.streamFn,
  labelModel: () => undefined,
}));

const stubOf = (name: string): DurableObjectStub<Sylo> => env.SYLO.get(env.SYLO.idFromName(name));
const MINUTE = 60_000;

beforeEach(() => holdClock());
afterEach(() => {
  releaseClock();
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

function settle(name: string, at: number): Promise<boolean> {
  return runInDurableObject(stubOf(name), (instance) => instance.settleKeys(at));
}

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;

/** A device with a session open, so the object holds the person's keys: it has sent a message and been answered. */
async function withKeys(): Promise<{ readonly name: string; readonly device: Device }> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  model.streamFn = scriptedModel([{ text: ["Hi."] }]).streamFn;
  const device = await connect(person.name, env);
  const opening = await device.open(0, PROTOCOL_MINOR);
  const welcome = opening.find((frame) => frame.type === "welcome");
  const { id: _, ...session } = person.session(welcome?.type === "welcome" ? (welcome.activationKey ?? "") : "");
  device.send(session);
  device.send({ type: "send", clientMessageId: "m-1", text: "Hello" });
  await replied(device, "Hi.");
  return { name: person.name, device };
}

describe("the session's keys", () => {
  it("are held while a device is connected, however long it is quiet, and an hour after the last one goes", async () => {
    const { name, device } = await withKeys();
    const now = Date.now();
    expect(await settle(name, now + IDLE_TAIL_MS + MINUTE)).toBe(true);
    device.close();
    // the close is the last activity: inside the hour the keys stay, past it they go
    expect(await settle(name, Date.now() + IDLE_TAIL_MS - MINUTE)).toBe(true);
    expect(await settle(name, Date.now() + IDLE_TAIL_MS + 4 * 60 * MINUTE)).toBe(false);
  });
});

describe("no_gates in the welcome", () => {
  async function welcomeCaps(name: string): Promise<readonly string[] | undefined> {
    const device = await connect(name, env);
    device.send({ type: "hello", minor: 273, afterSeq: 0, client: "test/1.0", caps: ["no_gates"] } as never);
    const welcome = (await device.drain()).find((frame) => frame.type === "welcome");
    device.close();
    return welcome?.type === "welcome" ? welcome.caps : undefined;
  }

  it("is echoed to every connection that offered it", async () => {
    expect(await welcomeCaps("caps-lab")).toEqual(["no_gates"]);
  });
});
