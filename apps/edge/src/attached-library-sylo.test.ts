// What a message attached, in the Library, end to end in a sealed account in workerd (client protocol, rule 1010): a file sent in a side thread is also a
// file of the person's Files; the thread's erasure, or the one message's deletion, takes it away unless the same file is kept some other way; a send
// repeated is not kept twice; and one sent while no device has signed for the Library is kept, once, when one does.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { cutAttachment } from "@sylo/protocol/client/attachments";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SERVER_MINOR, syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

// Your Sylo's turns would call a model; nothing here starts one, so the person's messages wait in the queue.
vi.mock("./turn-host.ts", () => ({ turnModel: () => undefined, labelModel: () => undefined }));

const WAIT_MS = 20_000;
const TEST_MS = 90_000;
const woken = new Set<string>();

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

interface World {
  readonly person: TestPerson;
  readonly device: Device;
  readonly activationKey: string;
}

/** An account's Sylo whose device holds a session (conversation and core); the `files` sub-intent comes when a test sends it. */
async function setUp(): Promise<World> {
  const person = new TestPerson(["connectors", "conversation", "core", "files"]);
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
  woken.add(person.name);
  const device = await connect(person.name);
  const opened = await device.open(0, SERVER_MINOR);
  const found = opened.find((frame) => frame.type === "welcome");
  const activationKey = found?.type === "welcome" ? found.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  return { person, device, activationKey };
}

function signFiles(world: World): void {
  const { id: _, ...frame } = world.person.session(world.activationKey, { kind: "sub", scopes: [{ scope: "files", epoch: 1 }] });
  world.device.send(frame);
}

async function attach(device: Device, id: string, text: string): Promise<void> {
  const bytes = new TextEncoder().encode(text);
  const cut = cutAttachment(bytes) as string[];
  const frames: ClientFrame[] = cut.map((data, index) => ({
    type: "attach_put",
    opId: `${id}-${index + 1}`,
    attach: id,
    total: bytes.length,
    part: index + 1,
    parts: cut.length,
    name: `${id}.txt`,
    mime: "text/plain",
    data,
  }));
  device.send(...frames);
  await device.until((frame) => frame.type === "attach_result" && frame.opId === `${id}-${cut.length}` && frame.outcome === "done", WAIT_MS);
}

/** The person's files as a device lists them. */
async function listed(world: World): Promise<Extract<ServerFrame, { type: "files_page" }>["files"]> {
  const requestId = `l-${world.device.arrivals.length}`;
  world.device.send({ type: "files_list", requestId });
  const page = await world.device.until((frame) => frame.type === "files_page" && frame.requestId === requestId, WAIT_MS);
  if (page.frame.type !== "files_page" || page.frame.code !== undefined) {
    throw new Error(`the list was refused: ${page.frame.type === "files_page" ? page.frame.code : page.frame.type}`);
  }
  return page.frame.files;
}

type PersonMessage = Extract<ServerFrame, { type: "message"; from: "person" }>;

const personMessage = (device: Device, text: string): Promise<PersonMessage> =>
  device.until((frame) => frame.type === "message" && frame.from === "person" && frame.text === text, WAIT_MS).then(({ frame }) => frame as PersonMessage);

describe("a file sent in a message", () => {
  it(
    "is a file of the Library named by the message, and goes with the side thread it was sent in",
    async () => {
      const world = await setUp();
      signFiles(world);
      await attach(world.device, "f-1", "the lease, page one");
      world.device.send({ type: "send", clientMessageId: "m-1", text: "lease", attachments: ["f-1"], thread: "side-1" });
      const message = await personMessage(world.device, "lease");
      const file = message.attachments?.[0]?.file;
      expect(file).toBeDefined();
      expect(await listed(world)).toMatchObject([{ id: file, name: "f-1.txt", source: { kind: "attachment" } }]);

      // sent again as a retry, it is the same message and the same single file
      world.device.send({ type: "send", clientMessageId: "m-1", text: "lease", attachments: ["f-1"], thread: "side-1" });
      await world.device.drain();
      expect(await listed(world)).toHaveLength(1);

      world.device.send({ type: "erase_thread", thread: "side-1" });
      await world.device.until((frame) => frame.type === "thread_erased" && frame.thread === "side-1", WAIT_MS);
      await vi.waitFor(async () => expect(await listed(world)).toEqual([]), { timeout: WAIT_MS, interval: 1000 });
      expect(world.device.arrivals.some(({ frame }) => frame.type === "file_gone" && frame.id === file)).toBe(true);
    },
    TEST_MS,
  );

  it(
    "stays while another message still holds the same file, and goes with the one message deleted when it was the last",
    async () => {
      const world = await setUp();
      signFiles(world);
      await attach(world.device, "f-1", "the same page");
      await attach(world.device, "f-2", "the same page");
      world.device.send({ type: "send", clientMessageId: "m-1", text: "one", attachments: ["f-1"], thread: "side-1" });
      const first = await personMessage(world.device, "one");
      world.device.send({ type: "send", clientMessageId: "m-2", text: "two", attachments: ["f-2"] });
      const second = await personMessage(world.device, "two");
      expect(await listed(world)).toHaveLength(1);

      world.device.send({ type: "erase_thread", thread: "side-1" });
      await world.device.until((frame) => frame.type === "thread_erased", WAIT_MS);
      await world.device.drain();
      expect(await listed(world)).toHaveLength(1);

      world.device.send({ type: "delete_message", seq: second.seq });
      await world.device.until((frame) => frame.type === "message_deleted", WAIT_MS);
      await vi.waitFor(async () => expect(await listed(world)).toEqual([]), { timeout: WAIT_MS, interval: 1000 });
      expect(first.seq).toBeLessThan(second.seq);
    },
    TEST_MS,
  );

  it(
    "sent while no device has signed for the Library is kept once a device does, and still goes with its thread",
    async () => {
      const world = await setUp();
      await attach(world.device, "f-1", "the passport scan");
      await attach(world.device, "f-2", "the passport scan");
      world.device.send({ type: "send", clientMessageId: "m-1", text: "scan", attachments: ["f-1", "f-2"], thread: "side-1" });
      const message = await personMessage(world.device, "scan");
      // the send did not wait for a device: its references have no file yet
      expect(message.attachments?.map((each) => each.file)).toEqual([undefined, undefined]);
      signFiles(world);
      await vi.waitFor(async () => expect(await listed(world)).toHaveLength(1), { timeout: WAIT_MS, interval: 1000 });
      world.device.send({ type: "erase_thread", thread: "side-1" });
      await world.device.until((frame) => frame.type === "thread_erased", WAIT_MS);
      await vi.waitFor(async () => expect(await listed(world)).toEqual([]), { timeout: WAIT_MS, interval: 1000 });
    },
    TEST_MS,
  );
});
