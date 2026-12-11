// A reply streams at the model's own pace while the frames' queue is held by other work, end to end in workerd. The model writes steadily,
// message after message (a reply is one message, and continues as the next only when it fills a frame, so each message here fills one); a deleted
// message's frame holds the shared queue for seconds, as a note or the feed does. A message's commit must not hold the words that follow it, so
// the longest gap between the reply's frames stays the model's, not the hold's.
import { newModelEventStream, type StreamFn } from "@sylo/loop/agent-run";
import { usage } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { MAX_TEXT } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArtifactDesk } from "./artifacts.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

/** What a connection says to be sent a reply's words as they are written: the others are sent each message once it is committed. */
const STREAMING = ["delta_replace"] as const;

/** How long the other work holds the queue, and how steadily the model writes. */
const HOLD_MS = 5000;
const CHUNK_MS = 40;
const PARAGRAPHS = 8;
const WORDS = 4;
/** One chunk is a quarter of a frame, so `WORDS` chunks fill the message exactly and the next chunk starts the next one. */
const CHUNK = MAX_TEXT / WORDS;
const chunk = (paragraph: number, word: number) => `p${paragraph}w${word}`.padEnd(CHUNK, "x");
const WAIT_MS = 30_000;

afterEach(() => {
  vi.restoreAllMocks();
});

/** A model that writes `PARAGRAPHS` messages of `WORDS` chunks each, a chunk every `CHUNK_MS`, and fills a frame with each. */
function steadyModel(): StreamFn {
  return () => {
    const stream = newModelEventStream();
    void (async () => {
      const message = {
        role: "assistant" as const,
        content: [] as { type: "text"; text: string }[],
        api: "openai-completions" as const,
        provider: "steady",
        model: "steady",
        usage: usage(),
        stopReason: "stop" as const,
        timestamp: 1,
      };
      stream.push({ type: "start", partial: message });
      let text = "";
      for (let paragraph = 1; paragraph <= PARAGRAPHS; paragraph += 1) {
        for (let word = 1; word <= WORDS; word += 1) {
          const delta = chunk(paragraph, word);
          text += delta;
          message.content = [{ type: "text", text }];
          stream.push({ type: "text_delta", contentIndex: 0, delta, partial: message });
          await new Promise((resolve) => setTimeout(resolve, CHUNK_MS));
        }
      }
      stream.push({ type: "done", reason: "stop", message });
      stream.end();
    })();
    return stream;
  };
}

function textsOf(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
}

/**
 * The seqs of your Sylo's messages a device shows, as its session keeps them: a message at or below the highest seq it has heard is the same
 * message and is dropped (client protocol, rule 21). A sync that gives up re-reading sends the messages that went out during its last read
 * again, so what arrived and what is shown differ by those.
 */
function shownSeqs(device: Device): number[] {
  let highest = 0;
  const shown: number[] = [];
  for (const { frame } of device.arrivals) {
    if (frame.type !== "message" || frame.seq <= highest) {
      continue;
    }
    highest = frame.seq;
    if (frame.from === "sylo") {
      shown.push(frame.seq);
    }
  }
  return shown;
}

/** The words of those messages, in the order they are shown. */
function shownTexts(device: Device): string[] {
  const seqs = new Set(shownSeqs(device));
  const seen = new Set<number>();
  return device.arrivals.flatMap(({ frame }) => {
    if (frame.type !== "message" || !seqs.has(frame.seq) || seen.has(frame.seq)) {
      return [];
    }
    seen.add(frame.seq);
    return [frame.text];
  });
}

const EXPECTED = Array.from({ length: PARAGRAPHS }, (_paragraph, index) => Array.from({ length: WORDS }, (_word, word) => chunk(index + 1, word + 1)).join(""));

/**
 * Holds the shared queue for `HOLD_MS` from inside it, the way a long task of another kind does: a connection's hello, whose sync waits on the
 * artifacts it is hydrated with. Returns when the hold began.
 */
async function holdQueue(user: string): Promise<{ readonly heldAt: number; readonly holder: Device }> {
  const real = ArtifactDesk.prototype.hydrate;
  const held = Promise.withResolvers<void>();
  let first = true;
  vi.spyOn(ArtifactDesk.prototype, "hydrate").mockImplementation(async function (this: ArtifactDesk, ...args: Parameters<typeof real>) {
    if (first) {
      first = false;
      held.resolve();
      await new Promise((resolve) => setTimeout(resolve, HOLD_MS));
    }
    return real.apply(this, args);
  });
  const holder = await connect(user);
  holder.send({ type: "hello", minor: 0, afterSeq: 0, client: "holder/1.0" });
  await held.promise;
  return { heldAt: performance.now(), holder };
}

/** Every read of a sync from now on takes `ms` (its artifacts' hydration): a connection whose sync is slow on each read, not just its first. */
function slowHydrate(ms: number): void {
  const real = ArtifactDesk.prototype.hydrate;
  vi.spyOn(ArtifactDesk.prototype, "hydrate").mockImplementation(async function (this: ArtifactDesk, ...args: Parameters<typeof real>) {
    await new Promise((resolve) => setTimeout(resolve, ms));
    return real.apply(this, args);
  });
}

describe("a reply while other work holds the frames' queue", () => {
  it("streams at the model's pace, its paragraphs committed in order and once each", { timeout: 60_000 }, async () => {
    model.streamFn = steadyModel();
    const device = await connect("reply stream hold");
    await device.open(0, CAPS_MINOR, "test/1.0", STREAMING);
    device.send({ type: "send", clientMessageId: "first", text: "Hello" });
    await device.until((frame) => frame.type === "ack" && frame.clientMessageId === "first", WAIT_MS);
    await device.until((frame) => frame.type === "delta", WAIT_MS);
    // The hold starts once the reply has begun, and lasts past its first message breaks.
    const { heldAt } = await holdQueue("reply stream hold");
    await vi.waitFor(() => expect(textsOf(device)).toEqual(EXPECTED), { timeout: WAIT_MS });

    const deltas = device.arrivals.filter((arrival) => arrival.frame.type === "delta");
    const gaps = deltas.slice(1).map((arrival, index) => arrival.at - (deltas[index]?.at ?? arrival.at));
    const longest = Math.max(...gaps);
    const duringHold = deltas.filter((arrival) => arrival.at > heldAt);
    const holdGaps = duringHold.slice(1).map((arrival, index) => arrival.at - (duringHold[index]?.at ?? arrival.at));
    // Measured: the longest gap between two frames of the reply, the gaps while the queue was held, and how many words came while it was.
    const measured = `${deltas.length} delta frames, longest gap ${Math.round(longest)} ms, longest gap while held ${Math.round(Math.max(0, ...holdGaps))} ms, ${duringHold.length} frames during the hold`;

    // The model's own pace is a chunk every 40 ms; the hold is 5 s. Before the fix the first message break after the hold began stopped the
    // words for the whole of it.
    expect(longest, measured).toBeLessThan(HOLD_MS / 5);
    // The paragraphs are committed in the order they were written: the seqs rise with the paragraphs, and no paragraph twice.
    const messages = device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame] : []));
    const seqs = messages.map((frame) => frame.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(PARAGRAPHS);
  });

  it("gives a connection that opens mid-reply every paragraph once, in order, from its sync and the frames after", { timeout: 60_000 }, async () => {
    model.streamFn = steadyModel();
    const first = await connect("reply stream reconnect");
    await first.open(0, CAPS_MINOR, "test/1.0", STREAMING);
    first.send({ type: "send", clientMessageId: "first", text: "Hello" });
    await first.until((frame) => frame.type === "ack" && frame.clientMessageId === "first", WAIT_MS);
    await first.until((frame) => frame.type === "delta", WAIT_MS);
    // The device whose hello holds the queue is itself a connection that opens mid-reply: its own frames are checked too.
    const { holder } = await holdQueue("reply stream reconnect");
    // A second connection opens while the queue is held and paragraphs wait to be stored: its hello goes ahead of the hold.
    await new Promise((resolve) => setTimeout(resolve, 900));
    const second = await connect("reply stream reconnect");
    second.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/2.0", caps: [...STREAMING] });
    await vi.waitFor(() => expect(shownTexts(second)).toEqual(EXPECTED), { timeout: WAIT_MS });
    await vi.waitFor(() => expect(shownTexts(holder)).toEqual(EXPECTED), { timeout: WAIT_MS });
    expect(textsOf(first)).toEqual(EXPECTED);
    for (const device of [second, holder]) {
      const seqs = shownSeqs(device);
      expect(new Set(seqs).size).toBe(PARAGRAPHS);
      expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    }
  });

  it("gives a connection whose every sync read is slow every paragraph, the ones committed during its last read included", { timeout: 60_000 }, async () => {
    model.streamFn = steadyModel();
    const first = await connect("reply stream slow reads");
    await first.open(0, CAPS_MINOR, "test/1.0", STREAMING);
    first.send({ type: "send", clientMessageId: "first", text: "Hello" });
    await first.until((frame) => frame.type === "ack" && frame.clientMessageId === "first", WAIT_MS);
    await first.until((frame) => frame.type === "delta", WAIT_MS);
    // Each read of the sync takes longer than the gap between two paragraphs' commits (about 165 ms), so the sync reads again, and again, and
    // is sent as it stands after its third read, with paragraphs committed during that one.
    slowHydrate(600);
    const opening = await connect("reply stream slow reads");
    opening.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/3.0", caps: [...STREAMING] });
    await vi.waitFor(() => expect(textsOf(first)).toEqual(EXPECTED), { timeout: WAIT_MS });
    await vi.waitFor(() => expect(shownTexts(opening)).toEqual(EXPECTED), { timeout: WAIT_MS });
    const seqs = shownSeqs(opening);
    expect(new Set(seqs).size).toBe(PARAGRAPHS);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  });
});
