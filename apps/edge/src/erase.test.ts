// Erasing a side thread end to end, in a dev user's Sylo: every connection hears of it, a later sync holds it where the thread's messages were,
// and the work in the thread is stopped first, so the erasure takes what that work wrote.
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel, textOf } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { connect, type Device } from "./test-device.ts";
import { PAST_HOLD } from "./test-replied.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns call a scripted model instead of the network; without one, the person's messages wait in the queue.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const WAIT_MS = 20_000;

/** Calls about `text` answered from `scripted`, and any other with "Done.", so the messages another test left queued never reach it. */
function answering(text: string, scripted: ScriptedModel): StreamFn {
  const elsewhere = scriptedModel([]);
  return (chosen, context, options) => {
    const asked = context.messages.some((message) => message.role === "user" && textOf(message).includes(text));
    return asked ? scripted.streamFn(chosen, context, options) : elsewhere.streamFn(chosen, context, options);
  };
}

/** The messages and erasures among `frames`, as the person would read them. */
function read(frames: readonly ServerFrame[]): string[] {
  return frames.flatMap((frame) => {
    if (frame.type === "message") {
      return [frame.text];
    }
    return frame.type === "thread_erased" ? [`${frame.thread} erased at ${frame.seq}`] : [];
  });
}

function erasures(device: Device): ServerFrame[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "thread_erased" ? [frame] : []));
}

describe("erasing a side thread", () => {
  it("takes its messages out for every connection, and a later sync holds the erasure in their place", async () => {
    model.streamFn = undefined;
    const device = await connect("erase-everywhere");
    await device.open();
    device.send(
      { type: "send", clientMessageId: "one", text: "Main thread" },
      { type: "send", clientMessageId: "two", text: "The surprise party", thread: "side-1" },
      { type: "send", clientMessageId: "three", text: "Saturday at 8", thread: "side-1" },
      { type: "send", clientMessageId: "four", text: "Another side chat", thread: "side-2" },
    );
    await device.until((frame) => frame.type === "message" && frame.seq === 4);
    const other = await connect("erase-everywhere");
    await other.open(4);

    device.send({ type: "erase_thread", thread: "side-1" });
    const erased = { type: "thread_erased", seq: 5, at: expect.any(Number), thread: "side-1" };
    expect((await device.until((frame) => frame.type === "thread_erased")).frame).toEqual(erased);
    expect((await other.until((frame) => frame.type === "thread_erased")).frame).toEqual(erased);

    const later = await connect("erase-everywhere");
    const synced = await later.open();
    expect(synced[0]).toMatchObject({ type: "welcome", latestSeq: 5 });
    expect(read(synced)).toEqual(["Main thread", "Another side chat", "side-1 erased at 5"]);
    const caughtUp = await connect("erase-everywhere");
    expect(read(await caughtUp.open(4))).toEqual(["side-1 erased at 5"]);
  });

  it("answers a thread erased before with that erasure again, taking no new seq, and keeps what's written there afterwards", async () => {
    model.streamFn = undefined;
    const device = await connect("erase-again");
    await device.open();
    device.send({ type: "send", clientMessageId: "one", text: "Gone soon", thread: "side-1" }, { type: "erase_thread", thread: "side-1" });
    await device.until((frame) => frame.type === "thread_erased");
    device.send({ type: "erase_thread", thread: "side-1" });
    await vi.waitFor(() => expect(erasures(device)).toHaveLength(2));
    expect(erasures(device)[1]).toEqual(erasures(device)[0]);

    device.send({ type: "send", clientMessageId: "two", text: "Written there afterwards", thread: "side-1" });
    expect((await device.until((frame) => frame.type === "ack")).frame).toMatchObject({ clientMessageId: "one", seq: 1 });
    expect((await device.until((frame) => frame.type === "ack" && frame.clientMessageId === "two")).frame).toMatchObject({ seq: 3 });
    const later = await connect("erase-again");
    expect(read(await later.open())).toEqual(["side-1 erased at 2", "Written there afterwards"]);
  });

  // The words of a reply that may yet be taken back stream only to a connection that says `delta_replace`; this one watches the reply as it is written.
  it("stops the reply being written in the thread, and erases once it has ended, taking what it wrote", async () => {
    model.streamFn = answering("Plan the surprise", scriptedModel([{ text: [`${PAST_HOLD}Thinking it over`], stall: true }]));
    const device = await connect("erase-mid-reply");
    await device.open(0, CAPS_MINOR, "test/1.0", ["delta_replace"]);
    device.send({ type: "send", clientMessageId: "one", text: "Plan the surprise", thread: "side-1" });
    await device.until((frame) => frame.type === "delta", WAIT_MS);

    device.send({ type: "erase_thread", thread: "side-1" });
    const erased = await device.until((frame) => frame.type === "thread_erased", WAIT_MS);
    const reply = await device.until((frame) => frame.type === "message" && frame.from === "sylo", WAIT_MS);
    expect(reply.frame).toMatchObject({ text: `${PAST_HOLD}Thinking it over`, thread: "side-1", seq: 2 });
    expect(erased.frame).toMatchObject({ seq: 3, thread: "side-1" });
    expect(reply.at).toBeLessThanOrEqual(erased.at);
    const later = await connect("erase-mid-reply");
    expect(read(await later.open())).toEqual(["side-1 erased at 3"]);
  });
});
