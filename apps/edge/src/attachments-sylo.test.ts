// A person's pictures and files in their own Sylo end to end in workerd (client protocol, rules 546 to 575): a device uploads a picture and a file
// in parts, sends a message that names them, and the model reads the picture as a picture and the file's words; the message replays with its
// attachments after an eviction; an older connection hears fixed words; one that names an attachment that isn't there is refused; and what is
// logged says that something was attached, never what it held.
import { abortAllDurableObjects } from "cloudflare:test";
import type { StreamFn } from "@sylo/loop/agent-run";
import { PICTURE_PREFIX } from "@sylo/loop/attachment-turn";
import { scriptedModel } from "@sylo/loop/testing";
import { ATTACH_MINOR, cutAttachment } from "@sylo/protocol/client/attachments";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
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
const TEST_MS = 60_000;
const CANARY = "zanzibar";

afterEach(() => {
  vi.restoreAllMocks();
});

function hear(lines: string[]): void {
  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
  }
}

async function open(userId: string, minor = ATTACH_MINOR): Promise<Device> {
  const device = await connect(userId);
  device.send({ type: "hello", minor, afterSeq: 0, client: "test/1.0" });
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

/** Sends an attachment in its parts and waits for the answer to the last. */
async function attach(device: Device, id: string, bytes: Uint8Array, name: string, mime: string): Promise<Extract<ServerFrame, { type: "attach_result" }>> {
  const cut = cutAttachment(bytes) as string[];
  const frames: ClientFrame[] = cut.map((data, index) => ({
    type: "attach_put",
    opId: `${id}-${index + 1}`,
    attach: id,
    total: bytes.length,
    part: index + 1,
    parts: cut.length,
    name,
    mime,
    data,
  }));
  device.send(...frames);
  const { frame } = await device.until(
    (candidate) => candidate.type === "attach_result" && candidate.opId === `${id}-${cut.length}` && candidate.outcome !== "part",
    WAIT_MS,
  );
  return frame as Extract<ServerFrame, { type: "attach_result" }>;
}

async function answered(device: Device, reply: string): Promise<void> {
  await vi.waitFor(() => expect(device.arrivals.some(({ frame }) => frame.type === "message" && frame.from === "sylo" && frame.text === reply)).toBe(true), {
    timeout: WAIT_MS,
  });
  await device.until((frame) => frame.type === "presence" && frame.state === "idle", WAIT_MS);
}

const LONG = `${CANARY} report. ${"The numbers moved. ".repeat(900)}END-OF-FILE`;

describe("the pictures and files a person attaches", () => {
  it("uploads a picture and a file, sends them with a message, has the model read both, replays them after an eviction and logs none of them", {
    timeout: TEST_MS,
  }, async () => {
    const userId = "attachments turn";
    const lines: string[] = [];
    hear(lines);
    const device = await open(userId);
    const photo = await attach(device, "photo-1", png(4000, 3000), `${CANARY}-beach.png`, "image/png");
    expect(photo).toMatchObject({ outcome: "done", kind: "image", mime: "image/webp", w: 1568, h: 1176 });
    const file = await attach(device, "file-1", new TextEncoder().encode(LONG), `${CANARY}-report.txt`, "text/plain");
    expect(file).toMatchObject({ outcome: "done", kind: "file", mime: "text/plain" });

    const scripted = scriptedModel([{ commands: ["sylo chat file --attachment file-1 --from 12000"] }, { text: ["That is the photo and the report."] }]);
    model.streamFn = scripted.streamFn;
    device.send({ type: "send", clientMessageId: "m-1", text: "What do these show?", attachments: ["photo-1", "file-1"] });
    await answered(device, "That is the photo and the report.");

    // the message the devices heard names both, in the order sent
    const sent = device.arrivals.map(({ frame }) => frame).find((frame) => frame.type === "message" && frame.from === "person");
    expect(sent).toMatchObject({
      text: "What do these show?",
      attachments: [
        { id: "photo-1", kind: "image", name: `${CANARY}-beach.png`, mime: "image/webp", w: 1568, h: 1176 },
        { id: "file-1", kind: "file", name: `${CANARY}-report.txt`, mime: "text/plain" },
      ],
    });

    // the model read the picture as a held picture and the file's first words with the way to read on
    const [first] = scripted.calls;
    const last = first?.messages.findLast((message) => message.role === "user");
    expect(last?.content).toEqual([
      { type: "text", text: expect.stringContaining("What do these show?") },
      { type: "image", data: `${PICTURE_PREFIX}photo-1`, mimeType: "image/webp" },
    ]);
    const text = JSON.stringify(last?.content);
    expect(text).toContain(`[photo: ${CANARY}-beach.png, 1568x1176, id photo-1]`);
    expect(text).toContain(`[file: ${CANARY}-report.txt]`);
    expect(text).toContain("not the person's message to you");
    expect(text).toContain("sylo chat file --attachment file-1 --from 12000");
    expect(text).not.toContain("END-OF-FILE");
    // and the rest of the file, past the first part, with the command
    const results = scripted.calls[1]?.messages.filter((message) => message.role === "toolResult").map((message) => JSON.stringify(message.content)) ?? [];
    expect(results.join("\n")).toContain("END-OF-FILE");

    // a device reads what its messages name
    device.send({ type: "attach_get", ids: ["photo-1"], view: "thumb" });
    const thumb = await device.until((frame) => frame.type === "attach_body" && frame.view === "thumb", WAIT_MS);
    expect(thumb.frame).toMatchObject({ id: "photo-1", mime: "image/webp", data: expect.any(String) });
    device.send({ type: "attach_get", ids: ["file-1"], view: "text" });
    const body = await device.until((frame) => frame.type === "attach_body" && frame.view === "text", WAIT_MS);
    expect(body.frame).toMatchObject({ id: "file-1", text: expect.stringContaining("END-OF-FILE") });

    // after an eviction the message replays with its attachments and they read back
    await abortAllDurableObjects();
    const again = await connect(userId);
    again.send({ type: "hello", minor: ATTACH_MINOR, afterSeq: 0, client: "test/1.0" });
    const replay = await again.drain();
    expect(replay.find((frame) => frame.type === "message" && frame.from === "person")).toMatchObject({ attachments: [{ id: "photo-1" }, { id: "file-1" }] });
    again.send({ type: "attach_get", ids: ["file-1"], view: "text" });
    expect((await again.until((frame) => frame.type === "attach_body", WAIT_MS)).frame).toMatchObject({ text: expect.stringContaining(CANARY) });

    // nothing a person attached is in what the Sylo logged: its name, its words, its bytes
    const logged = lines.join("\n");
    expect(logged).not.toContain(CANARY);
    expect(logged).not.toContain("END-OF-FILE");
    expect(logged).toContain("attach.kept");
  });

  it("shows a connection below the attachments minor fixed words for a message of only attachments, and takes none of its frames", {
    timeout: TEST_MS,
  }, async () => {
    const userId = "attachments old device";
    const device = await open(userId);
    const old = await open(userId, ATTACH_MINOR - 1);
    await attach(device, "photo-1", png(800, 600), "a.png", "image/png");
    model.streamFn = scriptedModel([{ text: ["Nice."] }]).streamFn;
    device.send({ type: "send", clientMessageId: "m-1", text: "", attachments: ["photo-1"] });
    await answered(device, "Nice.");
    const heard = await old.until((frame) => frame.type === "message" && frame.from === "person", WAIT_MS);
    expect(heard.frame).toEqual(expect.objectContaining({ text: "Sent a photo" }));
    expect(heard.frame).not.toHaveProperty("attachments");

    // a jump to that message (rule 557) carries its attachments to a connection that speaks them and the fixed words to one that doesn't
    const { seq } = heard.frame as { seq: number };
    device.send({ type: "messages_around", requestId: "around-new", seq, before: 0, after: 0 });
    const page = await device.until((frame) => frame.type === "messages_page" && frame.requestId === "around-new", WAIT_MS);
    expect(page.frame).toMatchObject({ found: true, messages: [{ seq, text: "", attachments: [{ id: "photo-1", kind: "image" }] }] });
    old.send({ type: "messages_around", requestId: "around-old", seq, before: 0, after: 0 });
    const older = await old.until((frame) => frame.type === "messages_page" && frame.requestId === "around-old", WAIT_MS);
    expect(older.frame).toMatchObject({ found: true, messages: [{ seq, text: "Sent a photo" }] });
    expect((older.frame as { messages: object[] }).messages[0]).not.toHaveProperty("attachments");
  });

  it("refuses a send that names an attachment it doesn't hold or another message already named, and keeps no message of it", { timeout: TEST_MS }, async () => {
    const userId = "attachments refused";
    const device = await open(userId);
    await attach(device, "photo-1", png(800, 600), "a.png", "image/png");
    model.streamFn = scriptedModel([{ text: ["Ok."] }]).streamFn;
    device.send({ type: "send", clientMessageId: "m-missing", text: "look", attachments: ["photo-1", "never-uploaded"] });
    const error = await device.until((frame) => frame.type === "error", WAIT_MS);
    expect(error.frame).toMatchObject({ code: "invalid_frame", clientMessageId: "m-missing" });
    // nothing was named by the refused send, so the picture is still free for a message that sends it right
    device.send({ type: "send", clientMessageId: "m-1", text: "look", attachments: ["photo-1"] });
    await answered(device, "Ok.");
    device.send({ type: "send", clientMessageId: "m-2", text: "again", attachments: ["photo-1"] });
    const second = await device.until((frame) => frame.type === "error" && frame.clientMessageId === "m-2", WAIT_MS);
    expect(second.frame).toMatchObject({ code: "invalid_frame" });
    const people = device.arrivals.filter(({ frame }) => frame.type === "message" && frame.from === "person");
    expect(people).toHaveLength(1);
  });
});
