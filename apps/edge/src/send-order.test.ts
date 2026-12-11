// The person's messages keep the order they were sent in, end to end in workerd (client protocol, rules 20 and 21): a message sent right after a
// picture that is still being taken in (its attachment claimed, its file kept) passes that send's frame after a second, yet is stored after the
// picture, acknowledged after it, and read by the turn after it; a picture that is refused lets the message after it go at once, with no gap.
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { ATTACH_MINOR, cutAttachment } from "@sylo/protocol/client/attachments";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AttachmentDesk } from "./attachments.ts";
import { SENDER_HOLD_MS } from "./object-limits.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({
  turnModel: () => model.streamFn,
  labelModel: () => undefined,
}));
vi.mock("./images.ts", async (original) => {
  const real = await original<typeof import("./images.ts")>();
  return { ...real, imagesFromEnv: () => real.fakeImages() };
});

const WAIT_MS = 20_000;
const TEST_MS = 30_000;
/** Longer than a send waits behind its connection's frame before it passes it. */
const SLOW_MS = SENDER_HOLD_MS * 2.5;

afterEach(() => {
  vi.restoreAllMocks();
});

async function open(userId: string): Promise<Device> {
  const device = await connect(userId);
  device.send({ type: "hello", minor: ATTACH_MINOR, afterSeq: 0, client: "test/1.0" });
  await device.drain();
  return device;
}

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(3000);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

async function attachPicture(device: Device, id: string): Promise<void> {
  const bytes = png(800, 600);
  const cut = cutAttachment(bytes) as string[];
  const frames: ClientFrame[] = cut.map((data, index) => ({
    type: "attach_put",
    opId: `${id}-${index + 1}`,
    attach: id,
    total: bytes.length,
    part: index + 1,
    parts: cut.length,
    name: `${id}.png`,
    mime: "image/png",
    data,
  }));
  device.send(...frames);
  await device.until((frame) => frame.type === "attach_result" && frame.opId === `${id}-${cut.length}` && frame.outcome === "done", WAIT_MS);
}

/** Taking in a send's attachments takes `ms` longer than it does, as a slow store or a large picture would; `refuse` has it find none of them. */
function slowClaims(ms: number, refuse = false): void {
  const real = AttachmentDesk.prototype.claim;
  vi.spyOn(AttachmentDesk.prototype, "claim").mockImplementation(async function (this: AttachmentDesk, ...args: Parameters<typeof real>) {
    await new Promise((resolve) => setTimeout(resolve, ms));
    return refuse ? undefined : real.apply(this, args);
  });
}

type Heard = Extract<ServerFrame, { type: "message" }>;

/** The person's messages the device heard, in the order heard. */
function theirs(device: Device): Heard[] {
  return device.arrivals.map(({ frame }) => frame).filter((frame): frame is Heard => frame.type === "message" && frame.from === "person");
}

function acks(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "ack" ? [frame.clientMessageId] : []));
}

async function idle(device: Device): Promise<void> {
  await vi.waitFor(() => expect(device.arrivals.some(({ frame }) => frame.type === "message" && frame.from === "sylo")).toBe(true), { timeout: WAIT_MS });
  await device.until((frame) => frame.type === "presence" && frame.state === "idle", WAIT_MS);
}

describe("a message sent right after a picture", () => {
  it("is stored, acknowledged and read by the turn after the picture, though the picture took longer to take in", { timeout: TEST_MS }, async () => {
    const device = await open("send order picture then words");
    await attachPicture(device, "photo-1");
    const scripted = scriptedModel([], { text: ["Got them."] });
    model.streamFn = scripted.streamFn;
    slowClaims(SLOW_MS);

    device.send({ type: "send", clientMessageId: "picture", text: "the receipt", attachments: ["photo-1"] });
    device.send({ type: "send", clientMessageId: "words", text: "and this is the one I meant" });
    await vi.waitFor(() => expect(theirs(device)).toHaveLength(2), { timeout: WAIT_MS });

    const [first, second] = theirs(device);
    expect(first).toMatchObject({ text: "the receipt", attachments: [{ id: "photo-1" }] });
    expect(second).toMatchObject({ text: "and this is the one I meant" });
    expect(first?.seq).toBeLessThan(second?.seq ?? 0);
    expect(acks(device)).toEqual(["picture", "words"]);

    // the conversation the model last read has the picture's message before the words sent after it
    await idle(device);
    const read =
      scripted.calls
        .at(-1)
        ?.messages.filter((message) => message.role === "user")
        .map((message) => JSON.stringify(message.content)) ?? [];
    const picture = read.findIndex((content) => content.includes("the receipt"));
    const words = read.findIndex((content) => content.includes("and this is the one I meant"));
    expect(picture).toBeGreaterThanOrEqual(0);
    expect(words).toBeGreaterThanOrEqual(0);
    if (picture === words) {
      const content = read[picture] ?? "";
      expect(content.indexOf("the receipt")).toBeLessThan(content.indexOf("and this is the one I meant"));
    } else {
      expect(picture).toBeLessThan(words);
    }
  });

  it("goes as soon as a picture before it is refused, and the thread has no gap where the picture would have been", { timeout: TEST_MS }, async () => {
    const device = await open("send order refused picture");
    model.streamFn = scriptedModel([], { text: ["Ok."] }).streamFn;
    device.send({ type: "send", clientMessageId: "before", text: "first" });
    await vi.waitFor(() => expect(theirs(device)).toHaveLength(1), { timeout: WAIT_MS });
    await idle(device);
    await attachPicture(device, "photo-1");
    slowClaims(SLOW_MS, true);

    device.send({ type: "send", clientMessageId: "picture", text: "the receipt", attachments: ["photo-1"] });
    device.send({ type: "send", clientMessageId: "words", text: "and this is the one I meant" });
    await vi.waitFor(() => expect(theirs(device)).toHaveLength(2), { timeout: WAIT_MS });

    const refused = device.arrivals.findIndex(({ frame }) => frame.type === "error" && frame.clientMessageId === "picture");
    const stored = device.arrivals.findIndex(
      ({ frame }) => frame.type === "message" && frame.from === "person" && frame.text === "and this is the one I meant",
    );
    expect(refused).toBeGreaterThanOrEqual(0);
    expect(refused).toBeLessThan(stored);
    // nothing was kept for the refused picture: the thread's seqs run on with no gap
    const seqs = [...new Set(device.arrivals.flatMap(({ frame }) => (frame.type === "message" ? [frame.seq] : [])))].sort((a, b) => a - b);
    expect(seqs).toEqual(seqs.map((_, index) => (seqs[0] ?? 0) + index));
    expect(acks(device)).toEqual(["before", "words"]);
  });
});

describe("two messages of words sent back to back", () => {
  it("are stored and acknowledged in the order sent", { timeout: TEST_MS }, async () => {
    const device = await open("send order words then words");
    model.streamFn = scriptedModel([], { text: ["Ok."] }).streamFn;
    device.send({ type: "send", clientMessageId: "one", text: "one" }, { type: "send", clientMessageId: "two", text: "two" });
    await vi.waitFor(() => expect(theirs(device)).toHaveLength(2), { timeout: WAIT_MS });
    const [first, second] = theirs(device);
    expect([first?.text, second?.text]).toEqual(["one", "two"]);
    expect(first?.seq).toBeLessThan(second?.seq ?? 0);
    expect(acks(device)).toEqual(["one", "two"]);
  });
});
