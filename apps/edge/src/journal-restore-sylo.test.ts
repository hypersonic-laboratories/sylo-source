// The Journal after a restore, on the object (the desk's own cases are in journal-items-restore.test.ts): a Sylo whose storage was lost reads its conversation
// back from the backend, and the day it came back for owes the night pass again and shows its conversation as a line, though no pass had run before the loss.
// Fails when `#restoreHistory` stops telling the Journal's desk.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect as connectDevice, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// A model is configured for the Journal's desk (it owes and writes nothing without one) and answers nothing.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => async () => ({ text: "", costUsd: 0 }) }));

const woken = new Set<string>();

afterEach(async () => {
  vi.useRealTimers();
  for (const name of woken) {
    await runInDurableObject(syloStub(env, name), async (_instance, state) => {
      await state.storage.deleteAlarm();
      state.abort("test over");
    }).catch(() => undefined);
  }
  woken.clear();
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
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

function sessionFor(person: TestPerson, activationKey: string) {
  const { id: _, ...frame } = person.session(activationKey, {});
  return frame;
}

async function connect(name: string): Promise<Device> {
  woken.add(name);
  return connectDevice(name);
}

const OWED = "journal.items.owed";

describe("the Journal after a restore, on the object", () => {
  it("owes today its night pass and lists the conversation again once the storage's loss is read back", async () => {
    model.streamFn = scriptedModel([{ text: ["Kept for you."] }]).streamFn;
    const person = new TestPerson();
    const backend = new TestBackend(person);
    serve(backend);
    const device = await connect(person.name);
    device.send(sessionFor(person, activationKeyOf(await device.open())));
    device.send({ type: "send", clientMessageId: "one", text: "Plan the weekend trip" });
    await vi.waitFor(() => expect(device.arrivals.some(({ frame }) => frame.type === "message" && frame.from === "sylo")).toBe(true), { timeout: 8000 });
    await vi.waitFor(() => expect(backend.recordsOf(person).filter((record) => record.kind === "message").length).toBeGreaterThanOrEqual(2), { timeout: 8000 });
    // What the outbox holds has gone to the backend (the count stands still), and the storage is lost before any night passed.
    let still = 0;
    for (let held = -1; still < 4; ) {
      await new Promise((done) => setTimeout(done, 100));
      const count = backend.recordsOf(person).length;
      still = count === held ? still + 1 : 0;
      held = count;
    }
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.deleteAll());
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
    const again = await connect(person.name);
    again.send(sessionFor(person, activationKeyOf(await again.open(0))));
    await vi.waitFor(
      async () => {
        const owed = await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.kv.get(OWED));
        expect(owed).toEqual([expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/u)]);
      },
      { timeout: 8000 },
    );
    const units = await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.kv.get("journal.items.units"));
    expect(Object.keys(units as object)).toEqual(["chat:main"]);
    expect(JSON.stringify(units)).not.toContain("weekend");
  });
});
