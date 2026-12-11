// The messages around one message, in an account's Sylo, sealed (client protocol, rules 387 to 395), in workerd with the tests' backend:
// without keys the answer is no_keys whatever the frame names, and asks for a session; with them the page holds the words opened, one thread's
// only; once the keys are gone it says no_keys again of a message it holds, and a thread erased answers gone.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import {
  type ClientFrame,
  MESSAGES_AROUND_MINOR,
  MESSAGES_NEWEST_MINOR,
  type MessagesAroundFrame,
  type MessagesPageFrame,
  type ServerFrame,
} from "@sylo/protocol/client/frames";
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

/** A person, the backend that holds their account, and a connection of minor 30 (or `minor`) to their Sylo, which holds no keys yet. */
async function setUp(minor = MESSAGES_AROUND_MINOR): Promise<Setup> {
  const person = new TestPerson();
  serve(new TestBackend(person));
  const device = await connect(person.name);
  return { person, device, opening: await device.open(0, minor) };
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

function pageOf(frames: readonly ServerFrame[], requestId: string): MessagesPageFrame {
  const found = frames.find((frame) => frame.type === "messages_page" && frame.requestId === requestId);
  if (found?.type !== "messages_page") {
    throw new Error(`no messages_page for ${requestId} among ${frames.map((frame) => frame.type).join(", ")}`);
  }
  return found;
}

/**
 * The idle tail passes: the object drops its keys, as it does when the person has been away a while. The keys are held while any connection is open, so
 * the device closes first and connects again once they are gone. Only a Sylo that has finished its work drops them: while it works its keys stay
 * (`settleKeys`), and each message sent starts a turn. So the object itself is asked, in one turn of it: when it is not working (`isWorking`, the
 * condition `settleKeys` keeps the keys on) the tail is passed and the keys must go; when it still is, nothing is settled (a settle while it works would
 * mark it active at the far time) and the wait goes on. A Sylo that never stops working times out and fails. Gives the new connection and its opening.
 */
async function sleep(name: string, device: Device, minor: number): Promise<{ readonly device: Device; readonly opened: ServerFrame[] }> {
  device.close();
  await device.closed;
  await vi.waitFor(
    async () => {
      const held = await runInDurableObject(syloStub(env, name), (instance) =>
        instance.isWorking() ? undefined : instance.settleKeys(Date.now() + IDLE_TAIL_MS + 1000),
      );
      expect(held).toBe(false);
    },
    { timeout: 10_000 },
  );
  const back = await connect(name);
  return { device: back, opened: await back.open(0, minor) };
}

const around = (requestId: string, seq: number, thread?: string, before = 5): MessagesAroundFrame => ({
  type: "messages_around",
  requestId,
  seq,
  before,
  after: 5,
  ...(thread === undefined ? {} : { thread }),
});

describe("an account's Sylo, sealed, and the messages around one", () => {
  it("answers no_keys while it holds none, whatever seq the frame names, and asks for a session once", async () => {
    const { device, opening } = await setUp();
    // The journal's marker is in the sync of a connection of minor 28 or more, keys or none.
    expect(opening.map((frame) => frame.type)).toEqual(["welcome", "presence", "journal"]);
    const locked = { messages: [], found: false, moreBefore: false, moreAfter: false, code: "no_keys" };
    const first = (await ask(device, around("r-1", 1))).filter((frame) => frame.type !== "routines");
    expect(first).toEqual([
      { type: "messages_page", requestId: "r-1", ...locked },
      { type: "rekey", activationKey: activationKeyOf(opening) },
    ]);
    const second = await ask(device, around("r-2", 99, "side-1"));
    expect(pageOf(second, "r-2")).toEqual({ type: "messages_page", requestId: "r-2", ...locked });
  });

  it("gives one thread's messages opened once keys come, says no_keys again when they are gone, and gone for an erased thread", async () => {
    const { person, device: first, opening } = await setUp();
    let device = first;
    await unlock(device, person, opening);
    device.send(
      { type: "send", clientMessageId: "c-1", text: "main one" },
      { type: "send", clientMessageId: "c-2", text: "side one", thread: "side-1" },
      { type: "send", clientMessageId: "c-3", text: "main two" },
      { type: "send", clientMessageId: "c-4", text: "side two", thread: "side-1" },
    );
    await device.until((frame) => frame.type === "message" && frame.seq === 4);
    await device.drain();

    const main = pageOf(await ask(device, around("main", 3)), "main");
    expect(main.messages.map((message) => message.text)).toEqual(["main one", "main two"]);
    expect(main).toMatchObject({ found: true, moreBefore: false, moreAfter: false });
    const side = pageOf(await ask(device, around("side", 4, "side-1", 0)), "side");
    expect(side.messages.map((message) => message.text)).toEqual(["side two"]);
    expect(side).toMatchObject({ found: true, moreBefore: true, moreAfter: false });
    expect(pageOf(await ask(device, around("wrong", 2)), "wrong")).toMatchObject({ code: "gone" });

    const slept = await sleep(person.name, device, MESSAGES_AROUND_MINOR);
    device = slept.device;
    const asleep = [...slept.opened, ...(await device.drain())];
    expect(asleep).toContainEqual(expect.objectContaining({ type: "presence", state: "sleeping" }));
    // A message it holds and one it doesn't get the one answer.
    const held = await ask(device, around("held", 3));
    const never = await ask(device, around("never", 99));
    expect(pageOf(held, "held")).toMatchObject({ messages: [], code: "no_keys" });
    expect(pageOf(never, "never")).toMatchObject({ messages: [], code: "no_keys" });
    const rekey = held.find((frame) => frame.type === "rekey");

    device.send(sessionFor(person, activationKeyOf(rekey === undefined ? [] : [rekey])));
    await device.drain();
    expect(pageOf(await ask(device, around("again", 3)), "again").messages.map((message) => message.text)).toEqual(["main one", "main two"]);
    device.send({ type: "erase_thread", thread: "side-1" });
    await device.until((frame) => frame.type === "thread_erased");
    await device.drain();
    expect(pageOf(await ask(device, around("erased", 4, "side-1")), "erased")).toMatchObject({ messages: [], code: "gone" });
    expect(pageOf(await ask(device, around("rest", 3)), "rest").messages.map((message) => message.text)).toEqual(["main one", "main two"]);
  });

  it("gives a side thread's newest messages opened once keys come, no_keys again when they are gone, and gone for an erased thread", async () => {
    const { person, device: first, opening } = await setUp(MESSAGES_NEWEST_MINOR);
    let device = first;
    const newest = (requestId: string, thread: string, before = 5): ClientFrame => ({
      type: "messages_around",
      requestId,
      newest: true,
      thread,
      before,
      after: 0,
    });
    await unlock(device, person, opening);
    device.send(
      { type: "send", clientMessageId: "c-1", text: "main one" },
      { type: "send", clientMessageId: "c-2", text: "side one", thread: "side-1" },
      { type: "send", clientMessageId: "c-3", text: "main two" },
      { type: "send", clientMessageId: "c-4", text: "side two", thread: "side-1" },
      { type: "send", clientMessageId: "c-5", text: "side three", thread: "side-1" },
    );
    await device.until((frame) => frame.type === "message" && frame.seq === 5);
    await device.drain();

    const side = pageOf(await ask(device, newest("side", "side-1", 2)), "side");
    expect(side.messages.map((message) => message.text)).toEqual(["side two", "side three"]);
    expect(side).toMatchObject({ found: true, moreBefore: true, moreAfter: false });
    const whole = pageOf(await ask(device, newest("whole", "side-1")), "whole");
    expect(whole.messages.map((message) => message.text)).toEqual(["side one", "side two", "side three"]);
    expect(whole).toMatchObject({ found: true, moreBefore: false, moreAfter: false });
    expect(pageOf(await ask(device, newest("unknown", "nowhere")), "unknown")).toMatchObject({ messages: [], code: "gone" });

    device = (await sleep(person.name, device, MESSAGES_NEWEST_MINOR)).device;
    await device.drain();
    const held = await ask(device, newest("held", "side-1"));
    expect(pageOf(held, "held")).toMatchObject({ messages: [], code: "no_keys" });
    const rekey = held.find((frame) => frame.type === "rekey");
    device.send(sessionFor(person, activationKeyOf(rekey === undefined ? [] : [rekey])));
    await device.drain();
    expect(pageOf(await ask(device, newest("again", "side-1", 1)), "again").messages.map((message) => message.text)).toEqual(["side three"]);
    device.send({ type: "erase_thread", thread: "side-1" });
    await device.until((frame) => frame.type === "thread_erased");
    await device.drain();
    expect(pageOf(await ask(device, newest("erased", "side-1")), "erased")).toMatchObject({ messages: [], code: "gone" });
  });
});
