// The call's stereo audio raised from the phone network's 8 kHz µ-law to the 48 kHz 16-bit stereo PCM the listen-in's media server takes.
// Each input sample becomes six, drawn on a straight line from the sample before it: linear interpolation, cheap enough to run per 20 ms frame
// inside the per-frame budget, and smooth enough for speech that was band-limited to 4 kHz at the source. The last sample of each channel is
// kept between calls, so frames join without a click; a fresh `Upsampler` starts from silence.

import { decodeMulawSample } from "./mulaw.ts";

/** Output samples per input sample: 48 kHz from 8 kHz. */
export const UPSAMPLE_FACTOR = 6;
export const OUTPUT_RATE = 48_000;

export class Upsampler {
  #left = 0;
  #right = 0;

  /** Interleaved stereo µ-law at 8 kHz (an even number of bytes) as interleaved stereo s16le PCM at 48 kHz. A trailing odd byte is dropped. */
  push(stereoMulaw: Uint8Array): Uint8Array {
    const frames = Math.floor(stereoMulaw.length / 2);
    const out = new Uint8Array(frames * UPSAMPLE_FACTOR * 4);
    const view = new DataView(out.buffer);
    let at = 0;
    for (let frame = 0; frame < frames; frame++) {
      const left = decodeMulawSample(stereoMulaw[frame * 2] ?? 0xff);
      const right = decodeMulawSample(stereoMulaw[frame * 2 + 1] ?? 0xff);
      for (let step = 1; step <= UPSAMPLE_FACTOR; step++) {
        view.setInt16(at, Math.round(this.#left + ((left - this.#left) * step) / UPSAMPLE_FACTOR), true);
        view.setInt16(at + 2, Math.round(this.#right + ((right - this.#right) * step) / UPSAMPLE_FACTOR), true);
        at += 4;
      }
      this.#left = left;
      this.#right = right;
    }
    return out;
  }
}
