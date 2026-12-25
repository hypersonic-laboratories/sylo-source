// A reply names the message it answers (client protocol, rules 640 to 642), end to end in a dev user's Sylo: the id is kept with the message and told
// back, an id that is not a message of the thread is refused and nothing is stored, and a client that sends the quote lines alone still replies.
import { evictDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { REPLY_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { SERVER_VERSION, syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined, toolModel: () => undefined }));

type Said = Extract<ServerFrame, { type: "message"; from: "sylo" }>;
type Person = Extract<ServerFrame, { type: "message"; from: "person" }>;

/** A connection of minor `minor` for `userId`, and your Sylo's reply to the person's first message, which the replies below answer. */
async function withAnswer(userId: string, minor = REPLY_MINOR, caps?: readonly string[]): Promise<{ device: Device; answer: Said; read: () => string }> {
  const scripted = scriptedModel([{ text: ["Booked for 8."] }], { text: ["Done."] });
  model.streamFn = scripted.streamFn;
  const device = await connect(userId);
  await device.open(0, minor, "test/1.0", caps);
  device.send({ type: "send", clientMessageId: "first", text: "Book the table" });
  const arrival = await device.until((frame) => frame.type === "message" && frame.from === "sylo");
  await device.drain();
  return { device, answer: arrival.frame as Said, read: () => JSON.stringify(scripted.calls.map((call) => call.messages)) };
}

const people = (frames: readonly ServerFrame[]): Person[] => frames.filter((frame): frame is Person => frame.type === "message" && frame.from === "person");

describe("a reply that names its message", () => {
  it("is kept with the message and told to a connection of minor 51 with it, to an older one without it, and held in a later sync", async () => {
    const { device, answer } = await withAnswer("reply-kept");
    const older = await connect("reply-kept");
    await older.open(0, REPLY_MINOR - 1);
    await older.drain();
    const replyTo = { messageId: answer.messageId, quote: "Booked for 8." };
    device.send({ type: "send", clientMessageId: "second", text: "> Booked for 8.\n\nthanks", replyTo });
    const told = await device.until((frame) => frame.type === "message" && frame.from === "person" && frame.clientMessageId === "second");
    // The id alone comes back: the quote is in the words.
    expect(told.frame).toMatchObject({ text: "> Booked for 8.\n\nthanks", replyTo: { messageId: answer.messageId } });
    expect((told.frame as Person).replyTo).not.toHaveProperty("quote");
    const meanwhile = people(await older.drain()).find((frame) => frame.clientMessageId === "second");
    expect(meanwhile).toMatchObject({ text: "> Booked for 8.\n\nthanks" });
    expect(meanwhile).not.toHaveProperty("replyTo");

    // A later sync holds it, after the object was evicted too; an older connection's holds the words alone.
    await evictDurableObject(syloStub(env, "reply-kept"));
    const later = await connect("reply-kept");
    const synced = people(await later.open(0, REPLY_MINOR));
    expect(synced.find((frame) => frame.clientMessageId === "second")?.replyTo).toEqual({ messageId: answer.messageId });
    const laterOlder = await connect("reply-kept");
    const oldSync = people(await laterOlder.open(0, REPLY_MINOR - 1));
    expect(oldSync.find((frame) => frame.clientMessageId === "second")).not.toHaveProperty("replyTo");
  });

  it("is not checked again when the send is a retry of one already stored: it is acknowledged as it was", async () => {
    const { device, answer } = await withAnswer("reply-retry");
    const replyTo = { messageId: answer.messageId, quote: "Booked for 8." };
    device.send({ type: "send", clientMessageId: "again", text: "> Booked for 8.\n\nthanks", replyTo });
    await device.until((frame) => frame.type === "ack" && frame.clientMessageId === "again");
    await device.drain();
    device.send({ type: "send", clientMessageId: "again", text: "> Booked for 8.\n\nthanks", replyTo: { messageId: "no-such-message", quote: "x" } });
    const answered = (await waitForAck(device)).filter((frame) => frame.type === "ack" || frame.type === "error");
    expect(answered).toEqual([{ type: "ack", clientMessageId: "again", seq: expect.any(Number), at: expect.any(Number) }]);
  });

  it("can name a message of the person's own, and a reply in a side thread names a message of that thread", async () => {
    const { device } = await withAnswer("reply-own");
    device.send({ type: "send", clientMessageId: "side-first", text: "In the side", thread: "side-1" });
    await device.until((frame) => frame.type === "message" && frame.from === "person" && frame.clientMessageId === "side-first");
    await device.drain();
    device.send(
      { type: "send", clientMessageId: "own", text: "> Book the table\n\nand for 8", replyTo: { messageId: "first", quote: "Book the table" } },
      { type: "send", clientMessageId: "in-side", text: "> In the side\n\nmore", thread: "side-1", replyTo: { messageId: "side-first", quote: "In the side" } },
    );
    const told = people(await waitForPeople(device, 2));
    expect(told.map((frame) => frame.replyTo?.messageId)).toEqual(["first", "side-first"]);
  });

  it("is refused when the id is no message of this thread, with nothing stored, and the connection carries on", async () => {
    const { device, answer } = await withAnswer("reply-refused");
    const stranger = await connect("reply-stranger");
    await stranger.open(0, REPLY_MINOR);
    stranger.send({ type: "send", clientMessageId: "theirs", text: "Not yours" });
    await stranger.until((frame) => frame.type === "message" && frame.from === "person" && frame.clientMessageId === "theirs");

    device.send({ type: "send", clientMessageId: "side-only", text: "In the side", thread: "side-1" });
    await device.until((frame) => frame.type === "message" && frame.from === "person" && frame.clientMessageId === "side-only");
    await device.drain();
    device.send(
      // an id nothing has, one that is another person's, one of the main thread named from a side thread, and one of a side thread named from the main
      { type: "send", clientMessageId: "unknown", text: "> x\n\nhi", replyTo: { messageId: "no-such-message", quote: "x" } },
      { type: "send", clientMessageId: "foreign", text: "> Not yours\n\nhi", replyTo: { messageId: "theirs", quote: "Not yours" } },
      {
        type: "send",
        clientMessageId: "across",
        text: "> Booked for 8.\n\nhi",
        thread: "side-1",
        replyTo: { messageId: answer.messageId, quote: "Booked for 8." },
      },
      { type: "send", clientMessageId: "back", text: "> In the side\n\nhi", replyTo: { messageId: "side-only", quote: "In the side" } },
    );
    const answered = (await waitForErrors(device, 4)).filter((frame) => frame.type === "error");
    expect(answered).toEqual(
      ["unknown", "foreign", "across", "back"].map((clientMessageId) => ({ type: "error", code: "invalid_frame", clientMessageId, version: SERVER_VERSION })),
    );

    // None of them was stored: a later sync holds the first message, your Sylo's answer and the side thread's message, and no more.
    const later = await connect("reply-refused");
    const ids = people(await later.open(0, REPLY_MINOR)).map((frame) => frame.clientMessageId);
    expect(ids).toEqual(["first", "side-only"]);
    device.send({ type: "send", clientMessageId: "fine", text: "> Booked for 8.\n\nok", replyTo: { messageId: answer.messageId, quote: "Booked for 8." } });
    await device.until((frame) => frame.type === "message" && frame.from === "person" && frame.clientMessageId === "fine");
  });

  it("tells the turn the words selected in the message, kept with it, and tells no device them again", async () => {
    const { device, answer, read } = await withAnswer("reply-selected", CAPS_MINOR, ["reply_selection"]);
    const say = async (clientMessageId: string, selected: string, body: string, line: string) => {
      const replyTo = { messageId: answer.messageId, quote: selected, selected };
      device.send({ type: "send", clientMessageId, text: `> ${selected}\n\n${body}`, replyTo });
      const told = await device.until((frame) => frame.type === "message" && frame.from === "person" && frame.clientMessageId === clientMessageId);
      expect((told.frame as Person).replyTo).toEqual({ messageId: answer.messageId });
      await vi.waitFor(() => expect(read()).toContain(line), { timeout: 5000 });
    };
    // a part of whatever the script answered with: an object of a test before this one may have taken its first answer
    const part = answer.text.slice(1, 4);
    await say("part", part, "make it 9", ` UTC: \\"${part}\\")\\nmake it 9`);
    expect(read()).toContain("(Replying to words they selected on their screen in your message from ");
    // as their screen drew them, whether or not the record holds them so
    await say("drawn", "2. for 12", "or 10", ` UTC: \\"2. for 12\\")\\nor 10`);
  });

  it("is refused on a connection of minor 50, which sends the quote lines alone, and that works as it always did", async () => {
    const { device, answer } = await withAnswer("reply-old", REPLY_MINOR - 1);
    device.send({
      type: "send",
      clientMessageId: "named",
      text: "> Booked for 8.\n\nthanks",
      replyTo: { messageId: answer.messageId, quote: "Booked for 8." },
    });
    expect((await waitForErrors(device, 1)).filter((frame) => frame.type === "error")).toEqual([
      { type: "error", code: "invalid_frame", clientMessageId: "named", version: SERVER_VERSION },
    ]);
    device.send({ type: "send", clientMessageId: "plain", text: "> Booked for 8.\n\nthanks" });
    const told = await device.until((frame) => frame.type === "message" && frame.from === "person" && frame.clientMessageId === "plain");
    expect(told.frame).toMatchObject({ text: "> Booked for 8.\n\nthanks" });
    expect(told.frame).not.toHaveProperty("replyTo");
  });
});

/** The frames until `count` of the person's messages have arrived. */
async function waitForPeople(device: Device, count: number): Promise<ServerFrame[]> {
  const seen: ServerFrame[] = [];
  await vi.waitFor(
    async () => {
      seen.push(...(await device.drain()));
      if (people(seen).length < count) {
        throw new Error("not all told yet");
      }
    },
    { timeout: 5000 },
  );
  return seen;
}

/** The frames until `count` errors have arrived. */
async function waitForErrors(device: Device, count: number): Promise<ServerFrame[]> {
  const seen: ServerFrame[] = [];
  await vi.waitFor(
    async () => {
      seen.push(...(await device.drain()));
      if (seen.filter((frame) => frame.type === "error").length < count) {
        throw new Error("not all refused yet");
      }
    },
    { timeout: 5000 },
  );
  return seen;
}

/** The frames until an acknowledgement or an error has arrived. */
async function waitForAck(device: Device): Promise<ServerFrame[]> {
  const seen: ServerFrame[] = [];
  await vi.waitFor(
    async () => {
      seen.push(...(await device.drain()));
      if (!seen.some((frame) => frame.type === "ack" || frame.type === "error")) {
        throw new Error("not answered yet");
      }
    },
    { timeout: 5000 },
  );
  return seen;
}
