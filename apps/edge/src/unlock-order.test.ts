// Sessions arriving while the first is still restoring the history and making the Sylo ready, end to end in workerd with a backend that
// checks every request. The first session's frame holds the queue past its hold limit, so the frames after it start beside it: a second session
// must wait for the first's keys to be taken in, and a person's message must be stored after the restore, not beside it.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { Runs } from "@sylo/loop/runs";
import { scriptedModel } from "@sylo/loop/testing";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect as connectDevice, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));
// A frame holding the queue for 300 ms lets the next connection's frames go, where it would be 10 s.
vi.mock("./object-limits.ts", async (importOriginal) => ({ ...(await importOriginal<typeof import("./object-limits.ts")>()), QUEUE_HOLD_MS: 300 }));

/** How long a test lets the queue's hold limit pass, with room for the frames after it to start. */
const PAST_HOLD_MS = 1000;

/** The Sylos a test connected to, which go as a deploy takes them so nothing of one runs on into the next test. */
const woken = new Set<string>();

function connect(name: string): Promise<Device> {
  woken.add(name);
  return connectDevice(name);
}

afterEach(async () => {
  for (const name of woken) {
    await runInDurableObject(syloStub(env, name), async (_instance, state) => {
      await state.storage.deleteAlarm();
      state.abort("test over");
    }).catch(() => undefined);
  }
  woken.clear();
  vi.restoreAllMocks();
});

/** A person whose backend answers the Sylo's requests, and two connections of theirs that have said hello and wait for a session. */
async function setUp(): Promise<{ readonly person: TestPerson; readonly first: Device; readonly second: Device; readonly activationKey: string }> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
  model.streamFn = scriptedModel([{ text: ["Noted."] }]).streamFn;
  const first = await connect(person.name);
  const opening = await first.open();
  const second = await connect(person.name);
  await second.open();
  return { person, first, second, activationKey: activationKeyOf(opening) };
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome");
  if (found?.type !== "welcome" || found.activationKey === undefined) {
    throw new Error("no activation key");
  }
  return found.activationKey;
}

function sessionFor(person: TestPerson, activationKey: string, nbf: number) {
  const { id: _, ...frame } = person.session(activationKey, { nbf, exp: nbf + 3_600_000 });
  return frame;
}

/** Makes every `Runs.load` wait for `release`, which the Sylo makes ready with, and counts them. */
function holdReady(release: Promise<void>): { readonly calls: () => number } {
  const real = Runs.prototype.load;
  const load = vi.spyOn(Runs.prototype, "load").mockImplementation(async function (this: Runs<never>, ...args: Parameters<typeof real>) {
    await release;
    return real.apply(this, args);
  });
  return { calls: () => load.mock.calls.length };
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("keys arriving beside the keys before them", () => {
  it("are taken in one at a time, so the Sylo is made ready once", { timeout: 20_000 }, async () => {
    const { person, first, second, activationKey } = await setUp();
    const release = Promise.withResolvers<void>();
    const ready = holdReady(release.promise);

    const now = Date.now();
    first.send(sessionFor(person, activationKey, now - 2000));
    await vi.waitFor(() => expect(ready.calls()).toBe(1), { timeout: 5000 });
    // The second session's frame starts once the first has held the queue past its limit, and is waiting its turn for the keys by now.
    second.send(sessionFor(person, activationKey, now - 3000));
    await pause(PAST_HOLD_MS);
    release.resolve();

    await first.drain();
    await second.drain();
    expect(ready.calls()).toBe(1);
  });
});

describe("a message let run beside a session restoring the history", () => {
  it("is stored after the restore, not beside it", { timeout: 20_000 }, async () => {
    const { person, first, second, activationKey } = await setUp();
    const release = Promise.withResolvers<void>();
    const ready = holdReady(release.promise);

    first.send(sessionFor(person, activationKey, Date.now() - 2000));
    await vi.waitFor(() => expect(ready.calls()).toBe(1), { timeout: 5000 });
    second.send({ type: "send", clientMessageId: "early", text: "Are you awake?" });
    await pause(PAST_HOLD_MS);
    // Stored means acknowledged: nothing of it is until the history is back and the Sylo ready.
    expect(second.arrivals.flatMap(({ frame }) => (frame.type === "ack" ? [frame.clientMessageId] : []))).toEqual([]);

    release.resolve();
    await second.until((frame) => frame.type === "ack" && frame.clientMessageId === "early", 5000);
  });
});
