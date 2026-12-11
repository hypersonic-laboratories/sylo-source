import { describe, expect, test } from "vitest";
import { MULAW_SILENCE } from "./mulaw.ts";
import { SEGMENT_BYTES } from "./recording.ts";
import { decodeSfuPacket, FRAME_BYTES } from "./sfu-packet.ts";
import { CallStream, type SealedPiece, type SegmentSealer } from "./stream.ts";

/** 20 ms of one track at 8 kHz. */
const FRAME = 160;
const T0 = 1_790_000_000_000;

/** A sealer that keeps each segment's audio as it is, counting indexes as the core does. */
function plainSealer(): SegmentSealer & { readonly seen: Uint8Array[] } {
  const seen: Uint8Array[] = [];
  return {
    seen,
    seal(audio) {
      seen.push(audio.slice());
      return { segment: audio.slice(), index: seen.length - 1 };
    },
  };
}

/** A track's audio for frame `n`: a ramp that differs per track and per frame, so any misplaced byte shows. */
function frameAudio(track: "inbound" | "outbound", n: number): Uint8Array {
  return new Uint8Array(FRAME).map((_, index) => (track === "inbound" ? n * 7 + index : 255 - ((n * 11 + index) % 200)) & 0xfe);
}

function media(track: "inbound" | "outbound", timestamp: number | undefined, audio: Uint8Array): string {
  const payload = Buffer.from(audio).toString("base64");
  return JSON.stringify({
    event: "media",
    sequence_number: "7",
    stream_id: "stream-1",
    media: { track, chunk: "1", ...(timestamp === undefined ? {} : { timestamp: String(timestamp) }), payload },
  });
}

/** The stereo the frames make: the business on the left, Sylo on the right. */
function interleave(left: Uint8Array, right: Uint8Array): Uint8Array {
  const out = new Uint8Array(Math.max(left.length, right.length) * 2).fill(MULAW_SILENCE);
  for (let index = 0; index < out.length / 2; index++) {
    out[index * 2] = left[index] ?? MULAW_SILENCE;
    out[index * 2 + 1] = right[index] ?? MULAW_SILENCE;
  }
  return out;
}

function joined(pieces: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
  let at = 0;
  for (const piece of pieces) {
    out.set(piece, at);
    at += piece.length;
  }
  return out;
}

/** Plays `frames` 20 ms frames of both tracks, from timestamp `from`. */
function play(stream: CallStream, frames: number, from = 0): { sealed: SealedPiece[]; packets: Uint8Array[]; left: Uint8Array[]; right: Uint8Array[] } {
  const sealed: SealedPiece[] = [];
  const packets: Uint8Array[] = [];
  const left: Uint8Array[] = [];
  const right: Uint8Array[] = [];
  for (let n = 0; n < frames; n++) {
    const now = T0 + n * 20;
    for (const [track, audio] of [
      ["inbound", frameAudio("inbound", n)],
      ["outbound", frameAudio("outbound", n)],
    ] as const) {
      (track === "inbound" ? left : right).push(audio);
      const step = stream.receive(media(track, from + n * 20, audio), now);
      sealed.push(...step.sealed);
      packets.push(...step.packets);
    }
  }
  return { sealed, packets, left, right };
}

describe("the call's stream", () => {
  test("aligns both tracks and seals them in 5-second segments that join back to the stereo, byte for byte", () => {
    const sealer = plainSealer();
    const stream = new CallStream({ sealer });
    const played = play(stream, 600);
    const sealed = [...played.sealed, ...stream.close()];
    expect(sealed.map((piece) => piece.index)).toEqual([0, 1, 2]);
    expect(sealed.map((piece) => piece.audioBytes)).toEqual([SEGMENT_BYTES, SEGMENT_BYTES, 600 * FRAME * 2 - 2 * SEGMENT_BYTES]);
    expect(joined(sealed.map((piece) => piece.segment))).toEqual(interleave(joined(played.left), joined(played.right)));
    expect(stream.sealedMs).toBe(12_000);
  });

  test("counts a part joined mid-stream from its first chunk, not from the stream's start", () => {
    const stream = new CallStream({ sealer: plainSealer() });
    const played = play(stream, 50, 120_000);
    const sealed = [...played.sealed, ...stream.close()];
    expect(sealed.reduce((sum, piece) => sum + piece.audioBytes, 0)).toBe(50 * FRAME * 2);
  });

  test("takes a timestamp too far ahead of the clock as missing, so it can't fill the part with silence", () => {
    const sealer = plainSealer();
    const stream = new CallStream({ sealer });
    stream.receive(media("inbound", 0, frameAudio("inbound", 0)), T0);
    stream.receive(media("outbound", 0, frameAudio("outbound", 0)), T0);
    stream.receive(media("inbound", 3_600_000, frameAudio("inbound", 1)), T0 + 20);
    stream.receive(media("outbound", 20, frameAudio("outbound", 1)), T0 + 20);
    const sealed = stream.close();
    expect(sealed.reduce((sum, piece) => sum + piece.audioBytes, 0)).toBe(2 * FRAME * 2);
  });

  test("takes no more than its cap", () => {
    const stream = new CallStream({ sealer: plainSealer(), maxMs: 6000 });
    const played = play(stream, 400);
    const sealed = [...played.sealed, ...stream.close()];
    expect(sealed.reduce((sum, piece) => sum + piece.audioBytes, 0)).toBe(6000 * 16);
    expect(stream.sealedMs).toBe(6000);
  });

  test("makes listen-in packets only while someone listens: 48 kHz stereo PCM, as long as the audio", () => {
    const stream = new CallStream({ sealer: plainSealer() });
    expect(play(stream, 10).packets).toEqual([]);
    stream.listen(true);
    const { packets } = play(stream, 50, 200);
    const payloads = packets.map((packet) => decodeSfuPacket(packet));
    expect(payloads.map((packet) => packet?.payload.length)).toEqual(new Array(50).fill(FRAME_BYTES));
    expect(payloads.map((packet) => packet?.sequenceNumber)).toEqual(payloads.map((_, index) => index));
    stream.listen(false);
    expect(play(stream, 5, 1200).packets).toEqual([]);
  });

  test("keeps nothing without a sealer, but still feeds a listener", () => {
    const stream = new CallStream();
    stream.listen(true);
    const played = play(stream, 20);
    expect(played.sealed).toEqual([]);
    expect(played.packets.length).toBeGreaterThan(0);
    expect(stream.close()).toEqual([]);
  });

  test("reads the stream's other messages and refuses nothing it can't read", () => {
    const stream = new CallStream({ sealer: plainSealer() });
    expect(stream.receive(JSON.stringify({ event: "start", stream_id: "s-9", start: { media_format: { encoding: "PCMU" } } }), T0)).toEqual({
      event: "start",
      stream: "s-9",
      sealed: [],
      packets: [],
    });
    expect(stream.receive(JSON.stringify({ event: "stop", stream_id: "s-9" }), T0).event).toBe("stop");
    expect(stream.receive("{not json", T0).event).toBe("other");
    expect(stream.receive("[1]", T0).event).toBe("other");
    expect(stream.receive(JSON.stringify({ event: "media", media: { track: "both", payload: "AQID" } }), T0)).toEqual({
      event: "media",
      sealed: [],
      packets: [],
    });
    expect(stream.started).toBe(false);
  });
});
