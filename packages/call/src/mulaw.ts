// G.711 µ-law, the phone network's 8-bit audio: what the line streams to us, what a recording part holds, and what playback decodes to 16-bit
// PCM. Encoding is the standard's: bias 0x84, clip at 32,635, the segment from the highest set bit, every bit inverted. Decoding is a table of
// the 256 values. µ-law byte 0xFF is silence.

const BIAS = 0x84;
const CLIP = 32_635;

/** The µ-law byte for silence. */
export const MULAW_SILENCE = 0xff;

/** One 16-bit linear sample as a µ-law byte. */
export function encodeMulawSample(sample: number): number {
  let value = Math.max(-32_768, Math.min(32_767, Math.trunc(sample)));
  const sign = value < 0 ? 0x80 : 0;
  if (sign !== 0) {
    value = -value;
  }
  value = Math.min(value, CLIP) + BIAS;
  let exponent = 7;
  for (let mask = 0x4000; (value & mask) === 0 && exponent > 0; mask >>= 1) {
    exponent -= 1;
  }
  const mantissa = (value >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

const DECODE: Int16Array = (() => {
  const table = new Int16Array(256);
  for (let byte = 0; byte < 256; byte++) {
    const value = ~byte & 0xff;
    const exponent = (value >> 4) & 0x07;
    const magnitude = ((((value & 0x0f) << 3) + BIAS) << exponent) - BIAS;
    table[byte] = (value & 0x80) !== 0 ? -magnitude : magnitude;
  }
  return table;
})();

/** One µ-law byte as a 16-bit linear sample. */
export function decodeMulawSample(byte: number): number {
  return DECODE[byte & 0xff] ?? 0;
}

/** µ-law bytes as 16-bit linear samples, in the same order (interleaved channels stay interleaved). */
export function decodeMulaw(bytes: Uint8Array): Int16Array {
  const out = new Int16Array(bytes.length);
  for (let index = 0; index < bytes.length; index++) {
    out[index] = DECODE[bytes[index] ?? MULAW_SILENCE] ?? 0;
  }
  return out;
}

/** 16-bit linear samples as µ-law bytes. */
export function encodeMulaw(samples: Int16Array): Uint8Array {
  const out = new Uint8Array(samples.length);
  for (let index = 0; index < samples.length; index++) {
    out[index] = encodeMulawSample(samples[index] ?? 0);
  }
  return out;
}
