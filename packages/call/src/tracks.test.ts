import { describe, expect, test } from "vitest";
import { MULAW_SILENCE } from "./mulaw.ts";
import { decodeBase64, LAG_MS, readMediaEvent, TrackAligner } from "./tracks.ts";

const bytes = (value: number, length: number): Uint8Array => new Uint8Array(length).fill(value);
/** 20 ms of one track at 8 kHz. */
const FRAME = 160;

function channels(stereo: Uint8Array): { left: number[]; right: number[] } {
  const left: number[] = [];
  const right: number[] = [];
  for (let index = 0; index < stereo.length; index += 2) {
    left.push(stereo[index] ?? -1);
    right.push(stereo[index + 1] ?? -1);
  }
  return { left, right };
}

describe("reading media events", () => {
  test("reads the track, the timestamp and the audio", () => {
    const payload = Buffer.from([1, 2, 3]).toString("base64");
    expect(readMediaEvent({ event: "media", media: { track: "inbound", chunk: "2", timestamp: "40", payload } })).toEqual({
      track: "inbound",
      timestamp: 40,
      audio: Uint8Array.from([1, 2, 3]),
    });
    expect(readMediaEvent({ event: "media", media: { track: "outbound", payload } })).toEqual({ track: "outbound", audio: Uint8Array.from([1, 2, 3]) });
  });

  test("skips everything that isn't one track's audio", () => {
    expect(readMediaEvent({ event: "start", start: {} })).toBeUndefined();
    expect(readMediaEvent({ event: "media", media: { track: "both", payload: "AQID" } })).toBeUndefined();
    expect(readMediaEvent({ event: "media", media: { track: "inbound", payload: "!!" } })).toBeUndefined();
    expect(readMediaEvent({ event: "media", media: { track: "inbound", payload: "" } })).toBeUndefined();
    expect(readMediaEvent("media")).toBeUndefined();
  });

  test("decodes standard base64 with its padding", () => {
    for (const length of [1, 2, 3, 4, 5, 160]) {
      const raw = new Uint8Array(length).map((_, index) => (index * 37 + 250) & 0xff);
      expect(decodeBase64(Buffer.from(raw).toString("base64"))).toEqual(raw);
    }
  });
});

describe("aligning the two tracks", () => {
  test("puts the business on the left and Sylo on the right, by timestamp", () => {
    const aligner = new TrackAligner();
    aligner.push({ track: "outbound", timestamp: 0, audio: bytes(0x22, FRAME) });
    expect(aligner.drain()).toHaveLength(0);
    aligner.push({ track: "inbound", timestamp: 0, audio: bytes(0x11, FRAME) });
    const { left, right } = channels(aligner.drain());
    expect(left).toEqual(Array(FRAME).fill(0x11));
    expect(right).toEqual(Array(FRAME).fill(0x22));
    expect(aligner.emitted).toBe(FRAME);
  });

  test("fills a missing stretch of one track with silence once the other runs past the lag", () => {
    const aligner = new TrackAligner();
    const frames = (LAG_MS / 20) * 2;
    for (let frame = 0; frame < frames; frame++) {
      aligner.push({ track: "inbound", timestamp: frame * 20, audio: bytes(0x11, FRAME) });
    }
    const { left, right } = channels(aligner.drain());
    expect(left.length).toBe((frames - LAG_MS / 20) * FRAME);
    expect(new Set(right)).toEqual(new Set([MULAW_SILENCE]));
    expect(new Set(left)).toEqual(new Set([0x11]));
  });

  test("places chunks that arrive out of order, and leaves a gap inside a track silent", () => {
    const aligner = new TrackAligner();
    aligner.push({ track: "inbound", timestamp: 40, audio: bytes(0x13, FRAME) });
    aligner.push({ track: "inbound", timestamp: 0, audio: bytes(0x11, FRAME) });
    aligner.push({ track: "outbound", timestamp: 0, audio: bytes(0x21, 3 * FRAME) });
    const { left } = channels(aligner.drain());
    expect(left.slice(0, FRAME)).toEqual(Array(FRAME).fill(0x11));
    expect(left.slice(FRAME, 2 * FRAME)).toEqual(Array(FRAME).fill(MULAW_SILENCE));
    expect(left.slice(2 * FRAME)).toEqual(Array(FRAME).fill(0x13));
  });

  test("drops audio for time already emitted, keeping the part that is new", () => {
    const aligner = new TrackAligner();
    aligner.push({ track: "inbound", timestamp: 0, audio: bytes(0x11, FRAME) });
    aligner.push({ track: "outbound", timestamp: 0, audio: bytes(0x21, FRAME) });
    aligner.drain();
    aligner.push({ track: "inbound", timestamp: 0, audio: bytes(0x99, FRAME) });
    aligner.push({ track: "inbound", timestamp: 10, audio: bytes(0x12, FRAME) });
    aligner.push({ track: "outbound", timestamp: 20, audio: bytes(0x22, FRAME) });
    const { left } = channels(aligner.drain());
    expect(left).not.toContain(0x99);
    expect(left.slice(0, FRAME / 2)).toEqual(Array(FRAME / 2).fill(0x12));
  });

  test("places a chunk without a timestamp right after its track's last", () => {
    const aligner = new TrackAligner();
    aligner.push({ track: "inbound", audio: bytes(0x11, FRAME) });
    aligner.push({ track: "inbound", audio: bytes(0x12, FRAME) });
    aligner.push({ track: "outbound", audio: bytes(0x21, 2 * FRAME) });
    const { left } = channels(aligner.drain());
    expect(left.slice(FRAME)).toEqual(Array(FRAME).fill(0x12));
  });

  test("gives everything held at the end, the shorter track padded", () => {
    const aligner = new TrackAligner();
    aligner.push({ track: "inbound", timestamp: 0, audio: bytes(0x11, FRAME) });
    expect(aligner.drain()).toHaveLength(0);
    const { left, right } = channels(aligner.drainAll());
    expect(left).toEqual(Array(FRAME).fill(0x11));
    expect(right).toEqual(Array(FRAME).fill(MULAW_SILENCE));
    expect(aligner.drainAll()).toHaveLength(0);
  });

  test("emits 16 KB a second: 8 kHz, two channels, a byte a sample", () => {
    const aligner = new TrackAligner();
    for (let frame = 0; frame < 50; frame++) {
      aligner.push({ track: "inbound", timestamp: frame * 20, audio: bytes(0x11, FRAME) });
      aligner.push({ track: "outbound", timestamp: frame * 20, audio: bytes(0x21, FRAME) });
    }
    expect(aligner.drain()).toHaveLength(16_000);
  });
});
