// What became of the person's messages, told end to end in workerd on a person's own Durable Object (client protocol, rules 1012 to 1014): the ack is Sent,
// Delivered follows at once, Read comes at the model's first call and not before it, a second message sent while a turn runs is Read when the turn takes it
// in, a connection below minor 170 is told none, and a connection that opens later is told the latest.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { newModelEventStream, type StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel, usage } from "@sylo/loop/testing";
import { FRONT_TURN_KEY } from "@sylo/loop/turns";
import { PROTOCOL_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { MESSAGE_STATE_MINOR } from "@sylo/protocol/client/message-states";
import { describe, expect, it, vi } from "vitest";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const WAIT_MS = 20_000;
const TEST_MS = 40_000;

const isState = (state: "delivered" | "read", seq: number) => (frame: ServerFrame) =>
  frame.type === "message_state" && frame.state === state && frame.seqs.includes(seq);
const isReply = (text: string) => (frame: ServerFrame) => frame.type === "message" && frame.from === "sylo" && frame.text === text;

/** The frames a device was sent, in order, as short names: what the test reads the order of. */
function shape(device: Device, seqs: Record<number, string>): string[] {
  return device.arrivals.flatMap(({ frame }): string[] => {
    if (frame.type === "ack") {
      return [`ack ${seqs[frame.seq] ?? frame.seq}`];
    }
    if (frame.type === "message_state") {
      return [`${frame.state} ${frame.seqs.map((seq) => seqs[seq] ?? seq).join("+")}`];
    }
    if (frame.type === "message" && frame.from === "sylo") {
      return [`reply ${frame.text}`];
    }
    return [];
  });
}

async function settled(userId: string): Promise<void> {
  await vi.waitFor(
    async () =>
      expect(
        await runInDurableObject(syloStub(env, userId), async (_sylo, state) => new PlainStore(state.storage, "local").checkpoints.get(FRONT_TURN_KEY)),
      ).toBe(undefined),
    { timeout: WAIT_MS },
  );
}

async function send(device: Device, text: string): Promise<number> {
  const clientMessageId = crypto.randomUUID();
  device.send({ type: "send", clientMessageId, text });
  const { frame } = await device.until((each) => each.type === "ack" && each.clientMessageId === clientMessageId, WAIT_MS);
  if (frame.type !== "ack") {
    throw new Error("no ack");
  }
  return frame.seq;
}

describe("what became of a message, told by the edge", () => {
  it("is Sent at the ack, Delivered at once, Read at the model's first call, and the reply comes after", { timeout: TEST_MS }, async () => {
    const userId = "message states one message";
    const device = await connect(userId);
    await device.open(0, PROTOCOL_MINOR);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const scripted = scriptedModel([{ text: ["Hello."], hold: gate }]);
    model.streamFn = scripted.streamFn;

    const seq = await send(device, "Hi");
    await device.until(isState("delivered", seq), WAIT_MS);
    await device.until(isState("read", seq), WAIT_MS);
    // the model had been called when Read was told, and the reply, held by the gate, was not
    expect(scripted.calls.length).toBeGreaterThanOrEqual(1);
    expect(shape(device, { [seq]: "m1" })).toEqual(["ack m1", "delivered m1", "read m1"]);

    release();
    await device.until(isReply("Hello."), WAIT_MS);
    await settled(userId);
    expect(shape(device, { [seq]: "m1" })).toEqual(["ack m1", "delivered m1", "read m1", "reply Hello."]);
    device.close();
  });

  it("is Delivered at once for a second message sent while a turn runs, and Read only when the turn takes it in", { timeout: TEST_MS }, async () => {
    const userId = "message states double text";
    const device = await connect(userId);
    await device.open(0, PROTOCOL_MINOR);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const scripted = scriptedModel([{ text: ["One."], hold: gate }], { text: ["Both."] });
    model.streamFn = scripted.streamFn;

    const first = await send(device, "first");
    await device.until(isState("read", first), WAIT_MS);
    const second = await send(device, "second");
    await device.until(isState("delivered", second), WAIT_MS);
    // the turn is still on the first: the second is in the conversation and not yet read
    expect(shape(device, { [first]: "m1", [second]: "m2" })).toEqual(["ack m1", "delivered m1", "read m1", "ack m2", "delivered m2"]);
    expect(scripted.calls).toHaveLength(1);

    release();
    await device.until(isState("read", second), WAIT_MS);
    await settled(userId);
    const told = shape(device, { [first]: "m1", [second]: "m2" }).filter((each) => each.startsWith("read"));
    expect(told).toEqual(["read m1", "read m2"]);
    device.close();
  });

  it("leaves a message Delivered when the model's call fails before it answers, and Read is never told", { timeout: TEST_MS }, async () => {
    const userId = "message states failing call";
    const device = await connect(userId);
    await device.open(0, PROTOCOL_MINOR);
    let calls = 0;
    model.streamFn = () => {
      calls += 1;
      const stream = newModelEventStream();
      void (async () => {
        await Promise.resolve();
        stream.push({
          type: "error",
          reason: "error",
          error: {
            role: "assistant",
            content: [],
            api: "openai-completions",
            provider: "scripted",
            model: "scripted",
            usage: usage(),
            stopReason: "error",
            errorMessage: "scripted failure",
            timestamp: calls,
          },
        });
        stream.end();
      })();
      return stream;
    };

    const seq = await send(device, "Hi");
    await device.until(isState("delivered", seq), WAIT_MS);
    await vi.waitFor(() => expect(calls).toBeGreaterThanOrEqual(1), { timeout: WAIT_MS });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(shape(device, { [seq]: "m1" }).filter((each) => each.startsWith("read"))).toEqual([]);
    expect(shape(device, { [seq]: "m1" }).slice(0, 2)).toEqual(["ack m1", "delivered m1"]);
    device.close();
  });

  it("is told to no connection below minor 170, and a connection that opens later is told the latest", { timeout: TEST_MS }, async () => {
    const userId = "message states minors";
    const old = await connect(userId);
    await old.open(0, MESSAGE_STATE_MINOR - 1);
    const current = await connect(userId);
    await current.open(0, PROTOCOL_MINOR);
    model.streamFn = scriptedModel([{ text: ["Done."] }]).streamFn;

    const seq = await send(current, "Hi");
    await current.until(isState("read", seq), WAIT_MS);
    await current.until(isReply("Done."), WAIT_MS);
    await old.until(isReply("Done."), WAIT_MS);
    await settled(userId);
    expect(old.arrivals.some(({ frame }) => frame.type === "message_state")).toBe(false);

    const later = await connect(userId);
    const sync = await later.open(0, PROTOCOL_MINOR);
    const states = sync.filter((frame) => frame.type === "message_state");
    expect(states.map((frame) => (frame.type === "message_state" ? [frame.state, frame.seqs] : []))).toEqual([["read", [seq]]]);
    const older = await connect(userId);
    expect((await older.open(0, MESSAGE_STATE_MINOR - 1)).some((frame) => frame.type === "message_state")).toBe(false);
    for (const each of [old, current, later, older]) {
      each.close();
    }
  });
});
