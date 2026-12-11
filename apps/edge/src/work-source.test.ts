// Where work came from (client protocol, rules 1029 to 1032), end to end in workerd on a dev user's own Durable Object with a scripted model: a task, a
// to-do, a note and a card each carry the place the person's turn or the task was, in the main chat and a side chat, to a connection of the minor, in a
// sync too, and without it to a connection below. The place is the host's to say: a task's note says the task as well.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel, splitModel } from "@sylo/loop/testing";
import { PROTOCOL_MINOR, type ServerFrame, WORK_SOURCE_MINOR } from "@sylo/protocol/client/frames";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns and runs call scripted models instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

const WAIT_MS = 20_000;
const TEST_MS = 60_000;
const START = 'sylo task start --title "Booking a seat" --brief "A seat on the 14th, for work-source."';
const DAY = 'sylo chat ask --question "Which day suits you?" --option Friday --option Saturday';

/** The seq the server gave the person's message `clientMessageId`: the ask a turn answers. */
async function seqOf(device: Device, clientMessageId: string): Promise<number> {
  const { frame } = await device.until((arrival) => arrival.type === "ack" && arrival.clientMessageId === clientMessageId, WAIT_MS);
  if (frame.type !== "ack") {
    throw new Error("not an ack");
  }
  return frame.seq;
}

const arrived = (device: Device): ServerFrame[] => device.arrivals.map(({ frame }) => frame);
const starts = (device: Device) => arrived(device).flatMap((frame) => (frame.type === "run_start" ? [frame] : []));

/** The notes the object keeps, newest first. */
function notesOf(name: string) {
  return runInDurableObject(syloStub(env, name), (_instance, state) => new PlainStore(state.storage, "local").notes.list({ limit: 20 }));
}

describe("where a task, a to-do and a note came from, end to end", () => {
  it("a task started in the main chat says the ask it answers, and its note says the task too, live, in the record and in a sync", {
    timeout: TEST_MS,
  }, async () => {
    const conversation = scriptedModel([{ commands: [START] }, { text: ["On it."] }, { text: ["Booked."] }]);
    const finding = Promise.withResolvers<void>();
    const task = scriptedModel([{ commands: ['sylo note add --text "Aisle seats suit them"'] }, { text: ["Booked the aisle seat."], hold: finding.promise }]);
    model.streamFn = splitModel(conversation, task);
    const name = "work source main";
    const device = await connect(name);
    const older = await connect(name);
    await device.open(0, PROTOCOL_MINOR);
    await older.open(0, WORK_SOURCE_MINOR - 1);
    device.send({ type: "send", clientMessageId: "ask-1", text: "Book me a seat" });
    const seq = await seqOf(device, "ask-1");
    const { frame: first } = await device.until((frame) => frame.type === "run_start", WAIT_MS);
    const started = first.type === "run_start" ? first : undefined;
    const ask: WorkSource = { app: "chat", by: "person", seq };
    expect(started).toMatchObject({ type: "run_start", source: ask });
    const runId = started?.runId ?? "";

    // A connection that syncs while it works is told the same start.
    await vi.waitFor(() => expect(task.calls).toHaveLength(2), { timeout: WAIT_MS });
    const synced = await connect(name);
    expect((await synced.open(0, PROTOCOL_MINOR)).filter((frame) => frame.type === "run_start")).toEqual([started]);
    finding.resolve();
    await device.until((frame) => frame.type === "run_end" && frame.outcome === "done", WAIT_MS);

    // The record the Tasks tab opens says the same.
    device.send({ type: "run_detail_get", opId: "detail-1", runId });
    const { frame: detail } = await device.until((frame) => frame.type === "run_detail" && frame.opId === "detail-1", WAIT_MS);
    expect(detail).toMatchObject({ type: "run_detail", source: ask });

    // A connection below the minor is told the same run without the member its schema would refuse.
    await vi.waitFor(() => expect(starts(older)).toHaveLength(1), { timeout: WAIT_MS });
    expect(starts(older)[0]).not.toHaveProperty("source");

    // What the task wrote says where it came from, and the task: the ask, with the task's id.
    const [note] = await notesOf(name);
    expect(note).toMatchObject({ text: "Aisle seats suit them", source: { ...ask, run: runId } });
  });

  it("a task started in a side chat names the chat, and a second ask is another unit", { timeout: TEST_MS }, async () => {
    const conversation = scriptedModel([{ commands: [START] }, { text: ["On it."] }, { text: ["Booked."] }]);
    const task = scriptedModel([{ text: ["Booked the aisle seat."] }]);
    model.streamFn = splitModel(conversation, task);
    const device = await connect("work source side");
    await device.open(0, PROTOCOL_MINOR);
    device.send({ type: "send", clientMessageId: "side-ask", text: "Book me a seat", thread: "side-trip" });
    const seq = await seqOf(device, "side-ask");
    await device.until((frame) => frame.type === "run_end", WAIT_MS);
    expect(starts(device)[0]).toMatchObject({ thread: "side-trip", source: { app: "chat", by: "person", thread: "side-trip", seq } });
  });

  it("a question a turn asks says the ask it answers, on its card and in a sync, and none to a connection below the minor", { timeout: TEST_MS }, async () => {
    model.streamFn = scriptedModel([{ commands: [DAY] }, { text: ["Which day?"] }]).streamFn;
    const name = "work source card";
    const device = await connect(name);
    const older = await connect(name);
    await device.open(0, PROTOCOL_MINOR);
    await older.open(0, WORK_SOURCE_MINOR - 1);
    device.send({ type: "send", clientMessageId: "ask-day", text: "Plan the dentist", thread: "side-1" });
    const seq = await seqOf(device, "ask-day");
    const { frame: card } = await device.until((frame) => frame.type === "card" && frame.kind === "choice", WAIT_MS);
    expect(card).toMatchObject({ kind: "choice", thread: "side-1", source: { app: "chat", by: "person", thread: "side-1", seq } });
    const fresh = (await (await connect(name)).open(0, PROTOCOL_MINOR)).filter((frame) => frame.type === "card");
    expect(fresh).toEqual([card]);
    await vi.waitFor(() => expect(arrived(older).filter((frame) => frame.type === "card")).toHaveLength(1), { timeout: WAIT_MS });
    expect(arrived(older).find((frame) => frame.type === "card")).not.toHaveProperty("source");
  });
});

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

function keyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

/** The list's items as the newest `todos` frame the device was sent tells them: title, and where each came from. */
function listed(device: Device): (readonly [string | undefined, WorkSource | undefined])[] {
  const todos = arrived(device)
    .filter((frame) => frame.type === "todos")
    .at(-1);
  // The first steps the list starts with have a starter, not a title, and say nothing of where they came from.
  return todos?.type === "todos" ? todos.items.flatMap((item) => (item.title === undefined ? [] : [[item.title, item.source] as const])) : [];
}

describe("where a to-do came from, end to end in a sealed Sylo", () => {
  it("says the ask of the turn that added it, in a side chat too; none to a connection below the minor", {
    timeout: TEST_MS,
  }, async () => {
    const person = new TestPerson();
    serve(new TestBackend(person));
    const device = await connect(person.name);
    const { id: _, ...session } = person.session(keyOf(await device.open(0, PROTOCOL_MINOR)));
    device.send(session);
    await device.drain();

    const idle = () =>
      expect(
        arrived(device)
          .flatMap((frame) => (frame.type === "presence" ? [frame.state] : []))
          .at(-1),
      ).toBe("idle");
    const mainChat = scriptedModel([{ commands: ["sylo todo add --title 'Buy oat milk'"] }, { text: ["Added."] }]);
    model.streamFn = mainChat.streamFn;
    device.send({ type: "send", clientMessageId: "ask-main", text: "Add oat milk to my to-dos" });
    const main = await seqOf(device, "ask-main");
    await vi.waitFor(() => expect(listed(device)).toHaveLength(1), { timeout: WAIT_MS });
    await vi.waitFor(idle, { timeout: WAIT_MS });

    const sideChat = scriptedModel([{ commands: ["sylo todo add --title 'Book the dentist'"] }, { text: ["Added."] }]);
    model.streamFn = sideChat.streamFn;
    device.send({ type: "send", clientMessageId: "ask-side", text: "Add the dentist to my to-dos", thread: "side-1" });
    const side = await seqOf(device, "ask-side");
    await vi.waitFor(() => expect(listed(device)).toHaveLength(2), { timeout: WAIT_MS });
    await vi.waitFor(idle, { timeout: WAIT_MS });
    expect(listed(device)).toEqual([
      ["Buy oat milk", { app: "chat", by: "person", seq: main }],
      ["Book the dentist", { app: "chat", by: "person", thread: "side-1", seq: side }],
    ]);

    // A connection below the minor is sent the same list with no source on any item.
    const older = await connect(person.name);
    const frames = await older.open(0, WORK_SOURCE_MINOR - 1);
    const old = frames.filter((frame) => frame.type === "todos").at(-1);
    expect(old?.type === "todos" ? old.items.flatMap((item) => (item.title === undefined ? [] : [item.title])) : []).toEqual([
      "Buy oat milk",
      "Book the dentist",
    ]);
    expect(JSON.stringify(old)).not.toContain('"source"');
  });
});
