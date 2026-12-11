// Searching the conversation in an account's Sylo, sealed (client protocol, rules 509 to 517), in workerd with the tests' backend: without keys
// the answer is no_keys whatever the query, and asks for a session; with them the messages are opened, compared and found in every thread;
// once the keys are gone it says no_keys again; and a search leaves the object's storage as it was, with no index of the words, sealed or not.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { CHAT_SEARCH_MINOR, type ClientFrame, type MessagesSearchFrame, type SearchPageFrame, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syloStub } from "./sylo.ts";
import { IDLE_TAIL_MS } from "./sylo-timing.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Without a model the person's messages wait in the queue, which is all these tests need of them.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

/** Sends the Worker's requests for the backend's address to `backend`, and every other one on as before; undone after each test. */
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
  /** The welcome and what followed it: for a sealed Sylo without keys, its presence alone. */
  readonly opening: ServerFrame[];
}

/** A person, the backend that holds their account, and a connection of minor 41 to their Sylo, which holds no keys yet. */
async function setUp(): Promise<Setup> {
  const person = new TestPerson();
  serve(new TestBackend(person));
  const device = await connect(person.name);
  return { person, device, opening: await device.open(0, CHAT_SEARCH_MINOR) };
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

function sessionFor(person: TestPerson, activationKey: string): ClientFrame {
  const { id: _, ...frame } = person.session(activationKey);
  return frame;
}

async function unlock(device: Device, person: TestPerson, frames: readonly ServerFrame[]): Promise<ServerFrame[]> {
  device.send(sessionFor(person, activationKeyOf(frames)));
  return device.drain();
}

function ask(device: Device, ...frames: ClientFrame[]): Promise<ServerFrame[]> {
  device.send(...frames);
  return device.drain();
}

function pageOf(frames: readonly ServerFrame[], requestId: string): SearchPageFrame {
  const found = frames.find((frame) => frame.type === "search_page" && frame.requestId === requestId);
  if (found?.type !== "search_page") {
    throw new Error(`no search_page for ${requestId} among ${frames.map((frame) => frame.type).join(", ")}`);
  }
  return found;
}

/**
 * The person goes away and the idle tail passes: every connection closes (the keys stay while any device is connected), and the object drops its keys. Only a Sylo
 * that has finished its work does: while it works its keys stay (`settleKeys`), and each message sent starts a turn. So the object itself is asked, in one turn of it: when it is not working
 * (`isWorking`, the condition `settleKeys` keeps the keys on) the tail is passed and the keys must go; when it still is, nothing is settled (a settle
 * while it works would mark it active at the far time) and the wait goes on. A Sylo that never stops working times out and fails.
 */
async function sleep(name: string, ...devices: Device[]): Promise<void> {
  for (const device of devices) {
    device.close();
  }
  await Promise.all(devices.map((device) => device.closed));
  await vi.waitFor(
    async () => {
      const held = await runInDurableObject(syloStub(env, name), (instance) =>
        instance.isWorking() ? undefined : instance.settleKeys(Date.now() + IDLE_TAIL_MS + 1000),
      );
      expect(held).toBe(false);
    },
    { timeout: 10_000 },
  );
}

const searching = (requestId: string, query: string): MessagesSearchFrame => ({ type: "messages_search", requestId, query });

/**
 * What the object keeps: each of its tables with its rows, and its keys, as text to compare before and after; and apart, the events of your
 * Sylo's record, which a search adds one content-free line to.
 */
async function kept(name: string): Promise<{ readonly rest: string; readonly record: string[] }> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => {
    const tables = state.storage.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf%' AND name NOT LIKE 'sqlite%' AND name != 'diagnostics' ORDER BY name")
      .toArray()
      .map((row) => String(row.name));
    const rows = tables.map((table) => [
      table,
      state.storage.sql
        .exec(`SELECT * FROM "${table}"`)
        .toArray()
        .map((row) => JSON.stringify(row, (_key, value: unknown) => (value instanceof ArrayBuffer ? [...new Uint8Array(value)].join(",") : value))),
    ]);
    const record = state.storage.sql
      .exec("SELECT event, fields FROM diagnostics ORDER BY n")
      .toArray()
      .map((row) => `${String(row.event)} ${String(row.fields)}`);
    return { rest: JSON.stringify([rows, [...state.storage.kv.list()].map(([key]) => key)]), record };
  });
}

describe("an account's Sylo, sealed, and a search of the conversation", () => {
  it("answers no_keys while it holds none, whatever the query, and asks for a session", async () => {
    const { device, opening } = await setUp();
    const first = (await ask(device, searching("r-1", "dentist"))).filter((frame) => frame.type !== "routines");
    expect(first).toEqual([
      { type: "search_page", requestId: "r-1", hits: [], code: "no_keys" },
      { type: "rekey", activationKey: activationKeyOf(opening) },
    ]);
  });

  it("finds the messages opened once keys come, in every thread, says no_keys again when they are gone, and writes nothing", async () => {
    const { person, device, opening } = await setUp();
    await unlock(device, person, opening);
    device.send(
      { type: "send", clientMessageId: "c-1", text: "The dentist is on Tuesday" },
      { type: "send", clientMessageId: "c-2", text: "Ask the DENTIST about the bill", thread: "side-1" },
      { type: "send", clientMessageId: "c-3", text: "Groceries: eggs" },
    );
    await device.until((frame) => frame.type === "message" && frame.seq === 3);
    await device.drain();

    const before = await kept(person.name);
    const page = pageOf(await ask(device, searching("found", "dentist")), "found");
    expect(page.hits.map((hit) => [hit.seq, hit.thread, hit.excerpt])).toEqual([
      [2, "side-1", "Ask the DENTIST about the bill"],
      [1, undefined, "The dentist is on Tuesday"],
    ]);
    // Nothing of the search is kept: no row, no key, no index of the words, sealed or not; the record gains its counts alone.
    const after = await kept(person.name);
    expect(after.rest).toBe(before.rest);
    expect(before.rest).not.toContain("dentist");
    expect(after.record.slice(before.record.length)).toEqual(['messages.search {"hits":2,"looked":3,"more":false}']);

    await sleep(person.name, device);
    // the person's device comes back to a Sylo that is asleep
    const back = await connect(person.name);
    await back.open(0, CHAT_SEARCH_MINOR);
    const asleep = await ask(back, searching("asleep", "dentist"));
    expect(pageOf(asleep, "asleep")).toEqual({ type: "search_page", requestId: "asleep", hits: [], code: "no_keys" });
    const rekey = asleep.find((frame) => frame.type === "rekey");
    back.send(sessionFor(person, activationKeyOf(rekey === undefined ? [] : [rekey])));
    await back.drain();
    expect(pageOf(await ask(back, searching("again", "tuesday")), "again").hits.map((hit) => hit.seq)).toEqual([1]);
  });
});
