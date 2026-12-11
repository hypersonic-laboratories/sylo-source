// A WAV file from 16-bit PCM: the 44-byte RIFF header and the samples, little-endian. The app plays a call's recording this way (opened parts,
// decoded from µ-law, written to a temporary file the voice clip players open); the same builder is used everywhere so a recording plays the
// same on every device.

import { decodeMulaw } from "./mulaw.ts";

const HEADER_BYTES = 44;

export interface PcmFormat {
  readonly channels: number;
  readonly sampleRate: number;
}

/** Interleaved 16-bit samples as a WAV file. */
export function wavFromPcm16(samples: Int16Array, format: PcmFormat): Uint8Array {
  const dataBytes = samples.length * 2;
  const out = new Uint8Array(HEADER_BYTES + dataBytes);
  const view = new DataView(out.buffer);
  const ascii = (at: number, text: string): void => {
    for (let index = 0; index < text.length; index++) {
      view.setUint8(at + index, text.charCodeAt(index));
    }
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, format.channels, true);
  view.setUint32(24, format.sampleRate, true);
  view.setUint32(28, format.sampleRate * format.channels * 2, true);
  view.setUint16(32, format.channels * 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, dataBytes, true);
  for (let index = 0; index < samples.length; index++) {
    view.setInt16(HEADER_BYTES + index * 2, samples[index] ?? 0, true);
  }
  return out;
}

/** µ-law audio (interleaved when stereo) as a 16-bit WAV file. */
export function wavFromMulaw(audio: Uint8Array, format: PcmFormat): Uint8Array {
  return wavFromPcm16(decodeMulaw(audio), format);
}

/** A WAV file's length in ms, from its header's byte rate and data size; undefined when the header isn't one this module writes. */
export function wavDurationMs(wav: Uint8Array): number | undefined {
  if (wav.length < HEADER_BYTES) {
    return undefined;
  }
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const tag = (at: number): string => String.fromCharCode(...wav.subarray(at, at + 4));
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE" || tag(36) !== "data") {
    return undefined;
  }
  const byteRate = view.getUint32(28, true);
  return byteRate === 0 ? undefined : (view.getUint32(40, true) * 1000) / byteRate;
}
