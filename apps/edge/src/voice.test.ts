// Voice messages, in workerd (client protocol, rules 521 to 537): a dev user's Sylo, whose store is plaintext, puts a take back together from its
// parts, has it written down by a speech-to-text that is faked here, puts the person's custom words right in what came back, and makes the words a
// message of the person's with the clip beside it; a silent take is nothing heard; a take sent again is not heard twice; the clip is sent back in
// parts and goes with its thread; the thread never waits on a take; an older connection knows none of it.

import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { type ClientFrame, type ServerFrame, TRANSCRIBE_MINOR, VOICE_MINOR, type VoiceAudioFrame, type VoiceFrame } from "@sylo/protocol/client/frames";
import type { CustomWord } from "@sylo/protocol/client/voice";
import { joinTake, splitTake } from "@sylo/protocol/client/voice";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscribeRequest, Transcription } from "./model/transcribe.ts";
import { connect, type Device } from "./test-device.ts";

const fake = vi.hoisted(() => ({
  calls: [] as { audio: Uint8Array; request: unknown }[],
  answer: (): Promise<unknown> => Promise.resolve({ text: "hello", seconds: 3, costUsd: 0.0001 }),
  failWith: undefined as string | undefined,
}));

vi.mock("./model/transcribe.ts", async (original) => {
  const real = await original<typeof import("./model/transcribe.ts")>();
  return {
    ...real,
    transcriberFromEnv: () => ({
      transcribe: async (audio: Uint8Array, request: TranscribeRequest): Promise<Transcription> => {
        fake.calls.push({ audio, request });
        if (fake.failWith !== undefined) {
          throw new real.TranscribeError(fake.failWith as "unavailable");
        }
        return (await fake.answer()) as Transcription;
      },
    }),
  };
});
// Without a model the person's messages wait in the queue, which is all these tests need of them.
vi.mock("./turn-host.ts", () => ({ turnModel: () => undefined, labelModel: () => undefined }));

beforeEach(() => {
  fake.calls.length = 0;
  fake.failWith = undefined;
  fake.answer = () => Promise.resolve({ text: "hello", seconds: 3, costUsd: 0.0001 });
});

const take = (size: number, seed = 1): Uint8Array => Uint8Array.from({ length: size }, (_, at) => (at * 31 + seed) & 0xff);

function voiceFrames(clientMessageId: string, bytes: Uint8Array, extra: Partial<VoiceFrame> = {}): VoiceFrame[] {
  const parts = splitTake(bytes) ?? [];
  return parts.map((part, at) => ({
    type: "voice",
    clientMessageId,
    part: at + 1,
    parts: parts.length,
    format: "webm",
    ms: 4200,
    level: 60,
    data: encodeBase64url(part),
    ...extra,
  }));
}

async function ask(device: Device, ...frames: ClientFrame[]): Promise<ServerFrame[]> {
  device.send(...frames);
  return device.drain();
}

async function opened(name: string, minor = VOICE_MINOR): Promise<Device> {
  const device = await connect(name);
  await device.open(0, minor);
  return device;
}

const resultOf = async (device: Device, id: string) => (await device.until((frame) => frame.type === "voice_result" && frame.clientMessageId === id)).frame;

describe("a voice message, over the wire", () => {
  it("is heard when its last part arrives: acknowledged, and told to every connection as the person's words with the clip beside them", async () => {
    const a = await opened("voice-heard");
    const b = await opened("voice-heard");
    fake.answer = () => Promise.resolve({ text: "  Remind me to call the dentist ", seconds: 4.2, costUsd: 0.0002 });
    const bytes = take(150_000);
    a.send(...voiceFrames("v-1", bytes));
    const ack = await a.until((frame) => frame.type === "ack" && frame.clientMessageId === "v-1");
    expect(ack.frame).toMatchObject({ type: "ack", clientMessageId: "v-1", seq: 1 });
    const seen = (await b.until((frame) => frame.type === "message" && frame.seq === 1)).frame;
    expect(seen).toMatchObject({
      type: "message",
      from: "person",
      text: "Remind me to call the dentist",
      clientMessageId: "v-1",
      voice: { ms: 4200, clip: expect.any(String) },
    });
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.audio).toEqual(bytes);
    expect(fake.calls[0]?.request).toMatchObject({ format: "webm" });
  });

  it("sends the clip back in parts that put the take together exactly", async () => {
    const device = await opened("voice-clip");
    const bytes = take(150_000, 5);
    device.send(...voiceFrames("v-1", bytes));
    const message = (await device.until((frame) => frame.type === "message")).frame;
    const clip = message.type === "message" && message.from === "person" ? message.voice?.clip : undefined;
    expect(clip).toBeDefined();
    const frames = await ask(device, { type: "voice_get", requestId: "g-1", clip: clip ?? "" });
    const parts = frames.filter((frame): frame is VoiceAudioFrame => frame.type === "voice_audio");
    expect(parts.map((part) => part.part)).toEqual([1, 2, 3]);
    expect(parts.every((part) => part.parts === 3 && part.format === "webm" && part.requestId === "g-1")).toBe(true);
    const joined = joinTake(parts.map((part) => decodeBase64url(part.data ?? "") ?? new Uint8Array(0)));
    expect(joined).toEqual(bytes);
    const missing = await ask(device, { type: "voice_get", requestId: "g-2", clip: "no-such-clip" });
    expect(missing.find((frame) => frame.type === "voice_audio")).toMatchObject({ requestId: "g-2", code: "not_found" });
  });

  it("puts the person's custom words right in the transcript and gives the speech-to-text the same words as its prompt", async () => {
    const device = await opened("voice-words");
    const words: CustomWord[] = [{ word: "Sylo", heard: ["silo"] }, { word: "hyperrouter", heard: ["hyperutter"] }, { word: "quoll" }, { word: "Chunky" }];
    const profile = await ask(device, { type: "profile", name: "Pip", character: "hedgehog", words });
    expect(profile.find((frame) => frame.type === "profile")).toMatchObject({ words });
    fake.answer = () => Promise.resolve({ text: "Hey Silo, Quoll and Hyperutter shipped with Chunky.", seconds: 5, costUsd: 0.0002 });
    device.send(...voiceFrames("v-1", take(2000)));
    const message = (await device.until((frame) => frame.type === "message")).frame;
    expect(message).toMatchObject({ text: "Hey Sylo, quoll and hyperrouter shipped with Chunky." });
    expect(fake.calls[0]?.request).toMatchObject({ terms: "Names and terms: Sylo, hyperrouter, quoll, Chunky." });
  });

  it("is nothing heard when the words are empty, or a line invented over silence while the meter saw no voice", async () => {
    const device = await opened("voice-silent");
    fake.answer = () => Promise.resolve({ text: " . ", seconds: 2, costUsd: 0 });
    device.send(...voiceFrames("v-1", take(1000)));
    expect(await resultOf(device, "v-1")).toEqual({ type: "voice_result", clientMessageId: "v-1", code: "nothing_heard" });
    fake.answer = () => Promise.resolve({ text: "Thank you.", seconds: 2, costUsd: 0 });
    device.send(...voiceFrames("v-2", take(1000), { level: 5 }));
    await device.until((frame) => frame.type === "voice_result" && frame.clientMessageId === "v-2");
    // A real "thank you" at a real level goes through.
    device.send(...voiceFrames("v-3", take(1000), { level: 80, ms: 3000 }));
    const heard = await device.until((frame) => frame.type === "message");
    expect(heard.frame).toMatchObject({ text: "Thank you.", clientMessageId: "v-3" });
    const frames = await device.drain();
    expect(frames.find((frame) => frame.type === "voice_result" && frame.clientMessageId === "v-3")).toBeUndefined();
    expect(device.arrivals.some((arrival) => arrival.frame.type === "message" && arrival.frame.text === " . ")).toBe(false);
  });

  it("is heard once however many times its parts are sent: the take sent again is acknowledged, not written down again", async () => {
    const device = await opened("voice-again");
    const frames = voiceFrames("v-1", take(150_000));
    device.send(...frames);
    await device.until((frame) => frame.type === "ack" && frame.clientMessageId === "v-1");
    device.send(...frames);
    // Each part of the second sending is answered with the same acknowledgement (one seq): a take already heard is not heard again.
    await vi.waitFor(() => expect(device.arrivals.filter((arrival) => arrival.frame.type === "ack").length).toBeGreaterThanOrEqual(2));
    await device.drain();
    const seqs = device.arrivals.flatMap((arrival) => (arrival.frame.type === "ack" ? [arrival.frame.seq] : []));
    expect(new Set(seqs)).toEqual(new Set([1]));
    expect(fake.calls).toHaveLength(1);
    expect(device.arrivals.filter((arrival) => arrival.frame.type === "message")).toHaveLength(1);
  });

  it("answers why when the take can't become a message, and the take can be sent again under another id", async () => {
    const device = await opened("voice-refused");
    fake.failWith = "unavailable";
    device.send(...voiceFrames("v-1", take(1000)));
    expect(await resultOf(device, "v-1")).toEqual({ type: "voice_result", clientMessageId: "v-1", code: "unavailable" });
    fake.failWith = "busy";
    device.send(...voiceFrames("v-2", take(1000)));
    expect(await resultOf(device, "v-2")).toMatchObject({ clientMessageId: "v-2", code: "busy" });
    fake.failWith = "day_limit";
    device.send(...voiceFrames("v-4", take(1000)));
    expect(await resultOf(device, "v-4")).toMatchObject({ clientMessageId: "v-4", code: "day_limit" });
    fake.failWith = undefined;
    device.send(...voiceFrames("v-3", take(1000)));
    await device.until((frame) => frame.type === "ack" && frame.clientMessageId === "v-3");
  });

  it("refuses parts that disagree about the take, and audio that is not base64url", async () => {
    const device = await opened("voice-invalid");
    const [first, second] = voiceFrames("v-1", take(150_000));
    device.send(first as VoiceFrame, { ...(second as VoiceFrame), ms: 9999 });
    expect(await resultOf(device, "v-1")).toEqual({ type: "voice_result", clientMessageId: "v-1", code: "invalid" });
    const frames = await ask(device, { ...(first as VoiceFrame), clientMessageId: "v-2", parts: 1, part: 1, data: "AAAA" });
    expect(fake.calls).toHaveLength(1);
    expect(frames.find((frame) => frame.type === "error")).toBeUndefined();
  });

  it("never holds up the thread: the person's typed message is acknowledged while a take is still being written down", async () => {
    const device = await opened("voice-thread");
    // Polled on a timer, not a promise made in the test: an object can't wait on a promise another object's context made.
    const gate = { open: false as boolean };
    fake.answer = async () => {
      while (!gate.open) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return { text: "slow words", seconds: 3, costUsd: 0 };
    };
    device.send(...voiceFrames("v-1", take(2000)));
    await vi.waitFor(() => expect(fake.calls).toHaveLength(1));
    device.send({ type: "send", clientMessageId: "t-1", text: "typed meanwhile" });
    await device.until((frame) => frame.type === "ack" && frame.clientMessageId === "t-1");
    expect(device.arrivals.some((arrival) => arrival.frame.type === "ack" && arrival.frame.clientMessageId === "v-1")).toBe(false);
    gate.open = true;
    await device.until((frame) => frame.type === "ack" && frame.clientMessageId === "v-1");
    const texts = device.arrivals.flatMap((arrival) => (arrival.frame.type === "message" ? [arrival.frame.text] : []));
    expect(texts).toEqual(["typed meanwhile", "slow words"]);
  });

  it("takes a side thread's clips away when the thread is erased", async () => {
    const device = await opened("voice-erase");
    device.send(...voiceFrames("v-1", take(1000), { thread: "side-1" }));
    const message = (await device.until((frame) => frame.type === "message")).frame;
    const clip = message.type === "message" && message.from === "person" ? message.voice?.clip : undefined;
    expect(message).toMatchObject({ thread: "side-1" });
    expect((await ask(device, { type: "voice_get", requestId: "g-1", clip: clip ?? "" })).find((frame) => frame.type === "voice_audio")).toMatchObject({
      part: 1,
    });
    device.send({ type: "erase_thread", thread: "side-1" });
    await device.until((frame) => frame.type === "thread_erased");
    expect((await ask(device, { type: "voice_get", requestId: "g-2", clip: clip ?? "" })).find((frame) => frame.type === "voice_audio")).toMatchObject({
      code: "not_found",
    });
  });

  it("is a type an older connection doesn't know, and its message there is the plain transcript", async () => {
    const old = await opened("voice-old", VOICE_MINOR - 1);
    const frames = await ask(old, { type: "voice_get", requestId: "g-1", clip: "x" } as unknown as ClientFrame);
    expect(frames.find((frame) => frame.type === "error")).toMatchObject({ code: "unknown_frame" });
    const modern = await connect("voice-old");
    await modern.open(0, VOICE_MINOR);
    modern.send(...voiceFrames("v-1", take(1000)));
    await modern.until((frame) => frame.type === "message");
    const replay = await ask(old, { type: "ping" });
    const seen = old.arrivals.find((arrival) => arrival.frame.type === "message")?.frame ?? replay.find((frame) => frame.type === "message");
    expect(seen).toMatchObject({ type: "message", text: "hello" });
    expect(seen).not.toHaveProperty("voice");
  });

  it("writes a draft down for the connection that sent it alone, and makes no message, no clip, no turn and no acknowledgement", async () => {
    const a = await opened("voice-draft", TRANSCRIBE_MINOR);
    const b = await opened("voice-draft", TRANSCRIBE_MINOR);
    fake.answer = () => Promise.resolve({ text: " Remind me to call the dentist ", seconds: 4.2, costUsd: 0.0002 });
    const bytes = take(150_000);
    a.send(...voiceFrames("d-1", bytes, { draft: true }));
    const words = await a.until((frame) => frame.type === "voice_text");
    expect(words.frame).toEqual({ type: "voice_text", clientMessageId: "d-1", text: "Remind me to call the dentist" });
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.audio).toEqual(bytes);
    const quiet = await ask(b, { type: "ping" });
    expect(quiet.filter((frame) => frame.type === "message" || frame.type === "voice_text" || frame.type === "ack")).toEqual([]);
    expect(a.arrivals.filter((arrival) => arrival.frame.type === "ack" || arrival.frame.type === "message")).toEqual([]);
    // The person edits the words and sends them: that is the message, with no voice on it.
    a.send({ type: "send", clientMessageId: "t-1", text: "Remind me to call the dentist at 3" });
    const message = (await a.until((frame) => frame.type === "message")).frame;
    expect(message).toMatchObject({ type: "message", seq: 1, text: "Remind me to call the dentist at 3", clientMessageId: "t-1" });
    expect(message).not.toHaveProperty("voice");
  });

  it("answers a draft with a code, as a take, and a draft sent again with the same words without hearing it twice", async () => {
    const device = await opened("voice-draft-codes", TRANSCRIBE_MINOR);
    fake.failWith = "unavailable";
    device.send(...voiceFrames("d-1", take(1000), { draft: true }));
    expect(await resultOf(device, "d-1")).toEqual({ type: "voice_result", clientMessageId: "d-1", code: "unavailable" });
    fake.failWith = undefined;
    device.send(...voiceFrames("d-2", take(1000), { draft: true }));
    await device.until((frame) => frame.type === "voice_text" && frame.clientMessageId === "d-2");
    device.send(...voiceFrames("d-2", take(1000), { draft: true }));
    await vi.waitFor(() =>
      expect(device.arrivals.filter((arrival) => arrival.frame.type === "voice_text" && arrival.frame.clientMessageId === "d-2")).toHaveLength(2),
    );
    expect(fake.calls).toHaveLength(2);
  });

  it("refuses draft from a connection of minor 75", async () => {
    const old = await opened("voice-draft-old", TRANSCRIBE_MINOR - 1);
    const frames = await ask(old, ...voiceFrames("d-1", take(1000), { draft: true }));
    expect(frames.find((frame) => frame.type === "error")).toMatchObject({ code: "invalid_frame" });
    expect(fake.calls).toHaveLength(0);
  });

  it("keeps no word of a take or its transcript in the log", async () => {
    const logs: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((line: unknown) => {
      logs.push(String(line));
    });
    const device = await opened("voice-log");
    fake.answer = () => Promise.resolve({ text: "The secret password is hunter2", seconds: 3, costUsd: 0.0001 });
    device.send(...voiceFrames("v-1", take(1000)));
    await device.until((frame) => frame.type === "ack");
    spy.mockRestore();
    expect(logs.filter((line) => line.includes("voice."))).not.toHaveLength(0);
    expect(logs.join("\n")).not.toContain("hunter2");
  });
});
