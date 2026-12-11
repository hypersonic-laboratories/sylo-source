// Deleting one message for good, end to end in a dev user's Sylo (client protocol, rules 643 to 648): every connection of minor 52 or more hears
// the tombstone, a later sync holds it where the message was, the facts that rest on the message alone are forgotten, and a turn running first
// finishes before the message goes.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel, textOf } from "@sylo/loop/testing";
import { MESSAGE_DELETE_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { connect } from "./test-device.ts";
import { PAST_HOLD } from "./test-replied.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns call a scripted model instead of the network; without one, the person's messages wait in the queue.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const WAIT_MS = 20_000;
const NEWER = MESSAGE_DELETE_MINOR;

/** Calls about `text` answered from `scripted`, and any other with "Done.", so the messages another test left queued never reach it. */
function answering(text: string, scripted: ScriptedModel): StreamFn {
  const elsewhere = scriptedModel([]);
  return (chosen, context, options) => {
    const asked = context.messages.some((message) => message.role === "user" && textOf(message).includes(text));
    return asked ? scripted.streamFn(chosen, context, options) : elsewhere.streamFn(chosen, context, options);
  };
}

/** The messages and deletions among `frames`, as the person would read them. */
function read(frames: readonly ServerFrame[]): string[] {
  return frames.flatMap((frame) => {
    if (frame.type === "message") {
      return [frame.text];
    }
    return frame.type === "message_deleted" ? [`${frame.message} deleted at ${frame.seq}`] : [];
  });
}

function seed<T>(name: string, task: (store: PlainStore) => Promise<T>): Promise<T> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => task(new PlainStore(state.storage, "local")));
}

describe("deleting one message", () => {
  it("takes it out for every connection, and a later sync holds the deletion where the message was", async () => {
    model.streamFn = undefined;
    const device = await connect("delete-everywhere");
    await device.open(0, NEWER);
    device.send(
      { type: "send", clientMessageId: "one", text: "Keep this" },
      { type: "send", clientMessageId: "two", text: "My doctor is Dr. Lee" },
      { type: "send", clientMessageId: "three", text: "And this" },
    );
    await device.until((frame) => frame.type === "message" && frame.seq === 3);
    const other = await connect("delete-everywhere");
    await other.open(3, NEWER);

    device.send({ type: "delete_message", seq: 2 });
    const deleted = { type: "message_deleted", seq: 4, at: expect.any(Number), message: 2 };
    expect((await device.until((frame) => frame.type === "message_deleted")).frame).toEqual(deleted);
    expect((await other.until((frame) => frame.type === "message_deleted")).frame).toEqual(deleted);

    const later = await connect("delete-everywhere");
    const synced = await later.open(0, NEWER);
    expect(synced[0]).toMatchObject({ type: "welcome", latestSeq: 4 });
    expect(read(synced)).toEqual(["Keep this", "And this", "2 deleted at 4"]);
    const caughtUp = await connect("delete-everywhere");
    expect(read(await caughtUp.open(3, NEWER))).toEqual(["2 deleted at 4"]);
  });

  it("rewords the step of a kept run that copied the message's words, and leaves the other steers as they were", async () => {
    model.streamFn = undefined;
    const device = await connect("delete-steer-copy");
    await device.open(0, NEWER);
    device.send({ type: "send", clientMessageId: "one", text: "My card is 4242" }, { type: "send", clientMessageId: "two", text: "Aisle seats" });
    await device.until((frame) => frame.type === "message" && frame.seq === 2);
    await seed("delete-steer-copy", (store) =>
      store.runs.put({
        runId: "run-1",
        kind: "working",
        status: "done",
        startedAt: 10,
        endedAt: 90,
        title: "Flights",
        steps: [
          { stepId: "s1", label: "My card is 4242", state: "done", at: 20, kind: "steer", mail: 1, seq: 1 },
          { stepId: "s2", label: "Aisle seats", state: "done", at: 30, kind: "steer", mail: 2, seq: 2 },
        ],
      }),
    );
    device.send({ type: "delete_message", seq: 1 });
    await device.until((frame) => frame.type === "message_deleted");
    const steps = await seed("delete-steer-copy", async (store) => (await store.runs.get("run-1"))?.steps);
    expect(steps?.map((step) => step.label)).toEqual(["Deleted message", "Aisle seats"]);
    expect(steps?.[0]).not.toHaveProperty("seq");
  });

  it("answers a message deleted before with that deletion again, taking no new seq, and says nothing for a seq that holds no message", async () => {
    model.streamFn = undefined;
    const device = await connect("delete-again");
    await device.open(0, NEWER);
    device.send({ type: "send", clientMessageId: "one", text: "Gone soon" }, { type: "delete_message", seq: 1 });
    await device.until((frame) => frame.type === "message_deleted");
    device.send({ type: "delete_message", seq: 1 });
    await vi.waitFor(() => expect(device.arrivals.filter(({ frame }) => frame.type === "message_deleted")).toHaveLength(2));
    const told = device.arrivals.flatMap(({ frame }) => (frame.type === "message_deleted" ? [frame] : []));
    expect(told[1]).toEqual(told[0]);

    device.send({ type: "delete_message", seq: 77 }, { type: "send", clientMessageId: "two", text: "After" });
    expect((await device.until((frame) => frame.type === "ack" && frame.clientMessageId === "two")).frame).toMatchObject({ seq: 3 });
    expect(device.arrivals.filter(({ frame }) => frame.type === "message_deleted")).toHaveLength(2);
  });

  it("answers a resend of a message deleted on another device with the seq it had and its deletion, and never stores it again", async () => {
    model.streamFn = undefined;
    const device = await connect("delete-then-resend");
    await device.open(0, NEWER);
    device.send({ type: "send", clientMessageId: "lost-ack", text: "Sent once" });
    await device.until((frame) => frame.type === "ack" && frame.clientMessageId === "lost-ack");
    const other = await connect("delete-then-resend");
    await other.open(1, NEWER);
    other.send({ type: "delete_message", seq: 1 });
    const deleted = { type: "message_deleted", seq: 2, at: expect.any(Number), message: 1 };
    expect((await other.until((frame) => frame.type === "message_deleted")).frame).toEqual(deleted);

    // The device never read the first ack and was away for the deletion: it relaunches past it and sends the message again under its id.
    const back = await connect("delete-then-resend");
    await back.open(2, NEWER);
    back.send({ type: "send", clientMessageId: "lost-ack", text: "Sent once" });
    expect((await back.until((frame) => frame.type === "ack")).frame).toMatchObject({ clientMessageId: "lost-ack", seq: 1 });
    expect((await back.until((frame) => frame.type === "message_deleted")).frame).toEqual(deleted);
    back.send({ type: "send", clientMessageId: "new-one", text: "Something new" });
    expect((await back.until((frame) => frame.type === "ack" && frame.clientMessageId === "new-one")).frame).toMatchObject({ seq: 3 });

    const later = await connect("delete-then-resend");
    const synced = await later.open(0, NEWER);
    expect(synced[0]).toMatchObject({ type: "welcome", latestSeq: 3 });
    expect(read(synced)).toEqual(["1 deleted at 2", "Something new"]);
    // Opened past the message, the other device was never told it, then or as a new one.
    expect(other.arrivals.some(({ frame }) => frame.type === "message" && frame.text === "Sent once")).toBe(false);
  });

  it("deletes your Sylo's own message too, and tells a connection of an older minor nothing", async () => {
    model.streamFn = answering("Say hello", scriptedModel([{ text: ["Hello there"] }]));
    const device = await connect("delete-sylo");
    await device.open(0, NEWER);
    const older = await connect("delete-sylo");
    await older.open(0, MESSAGE_DELETE_MINOR - 1);
    device.send({ type: "send", clientMessageId: "one", text: "Say hello" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo", WAIT_MS);
    device.send({ type: "delete_message", seq: 2 });
    expect((await device.until((frame) => frame.type === "message_deleted", WAIT_MS)).frame).toMatchObject({ seq: 3, message: 2 });
    await older.until((frame) => frame.type === "message" && frame.from === "sylo", WAIT_MS);
    expect(older.arrivals.some(({ frame }) => frame.type === "message_deleted")).toBe(false);
    const reload = await connect("delete-sylo");
    expect(read(await reload.open(0, NEWER))).toEqual(["Say hello", "2 deleted at 3"]);
  });

  it("waits for the turn that is writing to end, then deletes the message it answered", async () => {
    const writing = scriptedModel([{ text: [`${PAST_HOLD}Thinking it over`], stall: true }]);
    model.streamFn = answering("Plan the trip", writing);
    const device = await connect("delete-mid-reply");
    await device.open(0, NEWER);
    device.send({ type: "send", clientMessageId: "one", text: "Plan the trip" });
    // (a turn holds a reply's words until it ends, so the model's call is seen to have begun, not its words)
    await vi.waitFor(() => expect(writing.calls).toHaveLength(1), { timeout: WAIT_MS });

    device.send({ type: "delete_message", seq: 1 });
    // The turn reads the conversation as it goes, so nothing is deleted under it.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(device.arrivals.some(({ frame }) => frame.type === "message_deleted")).toBe(false);
    device.send({ type: "stop" });
    const reply = await device.until((frame) => frame.type === "message" && frame.from === "sylo", WAIT_MS);
    const deleted = await device.until((frame) => frame.type === "message_deleted", WAIT_MS);
    expect(reply.frame).toMatchObject({ text: `${PAST_HOLD}Thinking it over`, seq: 2 });
    expect(deleted.frame).toMatchObject({ seq: 3, message: 1 });
    expect(reply.at).toBeLessThanOrEqual(deleted.at);
    const later = await connect("delete-mid-reply");
    expect(read(await later.open(0, NEWER))).toEqual([`${PAST_HOLD}Thinking it over`, "1 deleted at 3"]);
  });

  it("forgets the facts that rest on the message alone, keeps the ones another source also cites, and cuts the quote from those", async () => {
    model.streamFn = undefined;
    const device = await connect("delete-facts");
    await device.open(0, NEWER);
    device.send({ type: "send", clientMessageId: "one", text: "I prefer soju" }, { type: "send", clientMessageId: "two", text: "I live in Seoul" });
    await device.until((frame) => frame.type === "message" && frame.seq === 2);
    await seed("delete-facts", async (store) => {
      await store.notes.add("Prefers soju", 5000, { outside: false, sourceOrigin: { kind: "message", seq: 1 }, quote: "I prefer soju" });
      await store.notes.add("Lives in Seoul", 5100, { outside: false, sourceOrigin: { kind: "message", seq: 2 }, quote: "I live in Seoul" });
    });
    device.send({ type: "notes_list", requestId: "before" });
    const before = await device.until((frame) => frame.type === "notes_page");
    expect(before.frame.type === "notes_page" ? before.frame.notes.map((note) => note.text).sort() : []).toEqual(["Lives in Seoul", "Prefers soju"]);

    device.send({ type: "delete_message", seq: 1 });
    await device.until((frame) => frame.type === "message_deleted");
    await device.drain();
    device.send({ type: "notes_list", requestId: "after" });
    const after = await device.until((frame) => frame.type === "notes_page" && frame.requestId === "after");
    const notes = after.frame.type === "notes_page" ? after.frame.notes : [];
    expect(notes.map((note) => note.text)).toEqual(["Lives in Seoul"]);
    expect(JSON.stringify(after.frame)).not.toContain("soju");
  });

  it("keeps the facts of a card's answer and the answer itself, since it is no message to delete (rule 647)", async () => {
    model.streamFn = undefined;
    const device = await connect("delete-card-answer");
    await device.open(0, NEWER);
    await seed("delete-card-answer", async (store) => {
      await store.transcript.admit({ from: "person", text: "Soju", clientMessageId: "answer-1", cardId: "card-1" }, 1000);
      await store.notes.add("Prefers soju", 5000, { outside: false, sourceOrigin: { kind: "message", seq: 1 }, quote: "Soju" });
    });
    device.send({ type: "delete_message", seq: 1 }, { type: "send", clientMessageId: "after", text: "Still here" });
    await device.until((frame) => frame.type === "message" && frame.text === "Still here");
    device.send({ type: "notes_list", requestId: "after" });
    const after = await device.until((frame) => frame.type === "notes_page" && frame.requestId === "after");
    expect(after.frame.type === "notes_page" ? after.frame.notes.map((note) => note.text) : []).toEqual(["Prefers soju"]);
    expect(device.arrivals.some((arrival) => arrival.frame.type === "message_deleted")).toBe(false);
  });
});
