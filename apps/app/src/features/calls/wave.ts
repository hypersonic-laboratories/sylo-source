/**
 * A call's recording as a row of bars, read from the WAV the player already holds (a 16-bit stereo WAV at 8 kHz, the business on the left and
 * your Sylo on the right, features/calls/sync.ts): nothing is stored or sent for it. Each bar is how loud the louder side was over its slice of
 * the call, and whose side that was, so the picture shows who spoke when and where the line was quiet.
 *
 *   const bars = wavePeaks(playback.wav, 64)   // [{ level: 0.8, who: "them" }, { level: 0, who: "sylo" }, …]
 */
export type WaveWho = "them" | "sylo";
export interface WaveBar {
  /** 0 for silence (a break, or the pause between lines), up to 1 for the loudest slice of this call. */
  readonly level: number;
  readonly who: WaveWho;
}

const HEADER_BYTES = 44;
const FRAME_BYTES = 4;
/** Below this the line is quiet: a bar of nothing. It keeps the µ-law hiss and the room's tone out of the picture. */
const FLOOR = 0.015;

/** A WAV the app writes (packages/call/src/wav.ts): the 44-byte RIFF header with its `WAVE` and `data` tags, two channels of 16-bit samples. */
function isStereo16(wav: Uint8Array): boolean {
  if (wav.length < HEADER_BYTES) return false;
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const tag = (at: number) => String.fromCharCode(...wav.subarray(at, at + 4));
  return tag(0) === "RIFF" && tag(8) === "WAVE" && tag(36) === "data" && view.getUint16(22, true) === 2 && view.getUint16(34, true) === 16;
}

/** `count` bars across the recording; none when `wav` is not one the app writes (the picture then falls back to a plain track). */
export function wavePeaks(wav: Uint8Array, count: number): readonly WaveBar[] {
  if (count <= 0 || !isStereo16(wav)) return [];
  const frames = Math.floor((wav.length - HEADER_BYTES) / FRAME_BYTES);
  if (frames <= 0) return [];
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const left = new Float64Array(count);
  const right = new Float64Array(count);
  const seen = new Uint32Array(count);
  for (let bar = 0; bar < count; bar++) {
    const from = Math.floor((bar * frames) / count);
    const to = Math.max(from + 1, Math.floor(((bar + 1) * frames) / count));
    // a quarter-hour call is seven million frames: a bar reads about 400 of its own, evenly spread, which is plenty to say how loud it was
    const stride = Math.max(1, Math.floor((to - from) / 400));
    for (let frame = from; frame < Math.min(to, frames); frame += stride) {
      const at = HEADER_BYTES + frame * FRAME_BYTES;
      left[bar] = (left[bar] ?? 0) + Math.abs(view.getInt16(at, true));
      right[bar] = (right[bar] ?? 0) + Math.abs(view.getInt16(at + 2, true));
      seen[bar] = (seen[bar] ?? 0) + 1;
    }
  }
  // a bar's loudness is the mean of its samples' size: steadier than the peak, which one click would own
  const mean = (sum: Float64Array, bar: number) => (sum[bar] ?? 0) / Math.max(1, seen[bar] ?? 1) / 32768;
  let loudest = 0;
  for (let bar = 0; bar < count; bar++) loudest = Math.max(loudest, mean(left, bar), mean(right, bar));
  if (loudest < FLOOR) return Array.from({ length: count }, () => ({ level: 0, who: "them" as const }));
  return Array.from({ length: count }, (_, bar) => {
    const a = mean(left, bar);
    const b = mean(right, bar);
    const level = Math.max(a, b) / loudest;
    // the square root lifts the quiet words so a soft talker still draws; silence stays silence
    return { level: level * loudest < FLOOR ? 0 : Math.sqrt(level), who: b > a ? ("sylo" as const) : ("them" as const) };
  });
}
