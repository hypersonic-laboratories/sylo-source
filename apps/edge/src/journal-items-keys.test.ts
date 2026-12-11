// The Journal's items and the keys, in a sealed Sylo in workerd with the tests' backend and a scripted model: a conversation owes its day a night pass, nothing
// is asked of the model while the person talks, and the idle check holds no keys for the Journal.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { UNIT_INSTRUCTION } from "@sylo/loop/journal-items";
import { scriptedModel } from "@sylo/loop/testing";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { JOURNAL_ITEMS_MINOR } from "@sylo/protocol/client/journal-items";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syloStub } from "./sylo.ts";
import { IDLE_TAIL_MS } from "./sylo-timing.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";
import { disconnect } from "./test-disconnect.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined, units: [] as string[], hold: undefined as Promise<void> | undefined }));
// Your Sylo's turns call a scripted model; its Journal's background model answers a unit's call with one item, and any other call with nothing.
vi.mock("./turn-host.ts", () => ({
  turnModel: () => model.streamFn,
  labelModel: (_env: unknown, _log: unknown, purpose: string = "turn") =>
    purpose === "background"
      ? async (request: { readonly system: string; readonly user: string }) => {
          if (request.system !== UNIT_INSTRUCTION) {
            return { costUsd: 0 };
          }
          model.units.push(request.user);
          await model.hold;
          return {
            text: JSON.stringify({ items: [{ app: "", ask: "Fix the login redirect loop", done: "Fixed the cookie", state: "done", n: 1 }] }),
            costUsd: 0.001,
          };
        }
      : undefined,
}));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  model.units.length = 0;
  model.hold = undefined;
});

const WAIT_MS = 20_000;
const TEST_MS = 60_000;
const OWED_KEY = "journal.items.owed";

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

interface Setup {
  readonly person: TestPerson;
  readonly device: Device;
  readonly today: string;
}

/** A person with a sealed Sylo that holds their keys: a connection of the Journal's minor, and a session sent for it. */
async function setUp(): Promise<Setup> {
  const person = new TestPerson();
  serve(new TestBackend(person));
  const device = await connect(person.name);
  const opening = await device.open(0, JOURNAL_ITEMS_MINOR);
  const found = opening.find((each) => each.type === "welcome" || each.type === "rekey");
  const activationKey = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...frame } = person.session(activationKey);
  device.send(frame);
  const synced = await device.drain();
  const journal = synced.find((each) => each.type === "journal");
  if (journal?.type !== "journal") {
    throw new Error("no journal in the sync");
  }
  return { person, device, today: journal.today };
}

function settle(name: string, now: number): Promise<boolean> {
  return runInDurableObject(syloStub(env, name), (instance) => instance.settleKeys(now));
}

async function itemsOf(device: Device, day: string, opId: string): Promise<{ readonly ask: string }[]> {
  device.send({ type: "journal_items_get", opId, day });
  const { frame } = await device.until((candidate: ServerFrame) => "opId" in candidate && candidate.opId === opId, WAIT_MS);
  return frame.type === "journal_items" ? frame.items : [];
}

/** One turn of the conversation: the person's words, and the turn over. */
async function say(device: Device, text: string): Promise<void> {
  model.streamFn = scriptedModel([{ text: ["On it."] }]).streamFn;
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text });
  await device.until((frame) => frame.type === "message" && frame.from === "sylo", WAIT_MS);
  await device.until((frame) => frame.type === "presence" && frame.state === "idle", WAIT_MS);
}

describe("the Journal's items and the keys, in a sealed Sylo", () => {
  it("owes the day its pass when the person talks, and asks the model for nothing then: the day is a string in storage, not a word", {
    timeout: TEST_MS,
  }, async () => {
    const { person, device, today } = await setUp();
    await say(device, "Please fix the login redirect loop");
    expect(model.units).toHaveLength(0);
    const owed = await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.kv.get(OWED_KEY));
    expect(owed).toEqual([today]);
    expect(JSON.stringify(owed)).not.toContain("login");
    // no item exists yet: the day's items come with the night pass
    expect(await itemsOf(device, today, `read-${crypto.randomUUID()}`)).toEqual([]);
  });

  it("holds no keys for the Journal at the idle tail: nothing is written as the conversation goes quiet, and the check lets them go", {
    timeout: TEST_MS,
  }, async () => {
    const { person, device } = await setUp();
    await say(device, "Please fix the login redirect loop");
    // with a device connected the keys stay; the last one gone and the idle tail passed: nothing is owed to a write now, so the keys go with no call made
    await disconnect(person.name, [device]);
    expect(await settle(person.name, Date.now() + IDLE_TAIL_MS + 1000)).toBe(false);
    expect(model.units).toHaveLength(0);
  });
});
