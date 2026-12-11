import { describe, expect, it } from "vitest";
import { fitsCaps, isClip, MAX_CLIPS_BYTES, type VoiceClip } from "./voice-store.ts";

const clip = (extra: Partial<VoiceClip> = {}): VoiceClip => ({ id: "c1", format: "webm", ms: 3000, bytes: new Uint8Array(10), at: 1, ...extra });

describe("the clips of voice messages", () => {
  it("are takes: a known container, audio, a length", () => {
    expect(isClip(clip())).toBe(true);
    expect(isClip(clip({ bytes: new Uint8Array(0) }))).toBe(false);
    expect(isClip(clip({ ms: 0 }))).toBe(false);
    expect(isClip(clip({ ms: 1.5 }))).toBe(false);
    expect(isClip(clip({ format: "flac" as VoiceClip["format"] }))).toBe(false);
    expect(isClip(clip({ bytes: new Uint8Array(1_572_865) }))).toBe(false);
    expect(isClip(clip({ bytes: new Uint8Array(1_572_864) }))).toBe(true);
  });

  it("are kept while the audio together is within 128 MiB, however many clips that is", () => {
    expect(MAX_CLIPS_BYTES).toBe(128 * 1024 * 1024);
    expect(fitsCaps({ count: 0, bytes: 0 }, 1_000)).toBe(true);
    expect(fitsCaps({ count: 100_000, bytes: 0 }, 1_000)).toBe(true);
    expect(fitsCaps({ count: 3, bytes: MAX_CLIPS_BYTES - 1_000 }, 1_000)).toBe(true);
    expect(fitsCaps({ count: 3, bytes: MAX_CLIPS_BYTES - 999 }, 1_000)).toBe(false);
  });
});
