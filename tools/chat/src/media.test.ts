// The files the terminal sends: names and types as the app gives them, the protocol's limits said before anything connects, and how long a
// voice note runs, read from its header.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_VOICE_BYTES } from "@sylo/protocol/client/voice";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { attachNameOf, m4aMs, readAttachment, readVoice, wavMs } from "./media.ts";
import { UsageError } from "./options.ts";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sylo-media-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function file(name: string, bytes: Uint8Array | string): string {
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return path;
}

/** A RIFF WAVE file of `ms` of silence: 16-bit mono at `rate` samples a second. */
function wav(ms: number, rate = 16_000): Uint8Array {
  const data = Math.round((rate * 2 * ms) / 1000);
  const bytes = new Uint8Array(44 + data);
  const view = new DataView(bytes.buffer);
  const text = (at: number, value: string): void => bytes.set(new TextEncoder().encode(value), at);
  text(0, "RIFF");
  view.setUint32(4, 36 + data, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, data, true);
  return bytes;
}

/** The boxes of an MPEG-4 file down to its movie header: `ftyp`, then `moov` holding `mvhd` of version 0 or 1. */
function m4a(timescale: number, duration: number, version: 0 | 1 = 0): Uint8Array {
  const box = (type: string, body: Uint8Array): Uint8Array => {
    const out = new Uint8Array(8 + body.length);
    new DataView(out.buffer).setUint32(0, out.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(body, 8);
    return out;
  };
  const mvhd = new Uint8Array(version === 1 ? 112 : 100);
  const view = new DataView(mvhd.buffer);
  view.setUint8(0, version);
  if (version === 1) {
    view.setUint32(20, timescale);
    view.setUint32(24, Math.floor(duration / 2 ** 32));
    view.setUint32(28, duration % 2 ** 32);
  } else {
    view.setUint32(12, timescale);
    view.setUint32(16, duration);
  }
  const ftyp = box("ftyp", new TextEncoder().encode("M4A \0\0\0\0M4A isom"));
  const moov = box("moov", box("mvhd", mvhd));
  return new Uint8Array([...ftyp, ...moov]);
}

describe("an attachment from a file", () => {
  it("is named by the file's name and typed by its ending, as a phone's picker would, with an id of the device's own", () => {
    const pdf = readAttachment(file("Invoice INV-2041.pdf", "%PDF-1.4"));
    expect(pdf).toMatchObject({ name: "Invoice INV-2041.pdf", mime: "application/pdf" });
    expect(pdf.id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(readAttachment(file("receipt.JPG", "x")).mime).toBe("image/jpeg");
    expect(readAttachment(file("bank.csv", "a,b")).mime).toBe("text/csv");
    expect(readAttachment(file("notes.unknown", "x")).mime).toBe("application/octet-stream");
    expect(readAttachment(file("bank.csv", "a,b")).id).not.toBe(readAttachment(file("bank.csv", "a,b")).id);
  });

  it("keeps a name the protocol takes: one line, at most 120 code points, the ending kept when it is cut", () => {
    expect(attachNameOf(join(dir, "a‮b.txt"))).toBe("a b.txt");
    const long = attachNameOf(join(dir, `${"x".repeat(200)}.pdf`));
    expect([...long]).toHaveLength(120);
    expect(long.endsWith(".pdf")).toBe(true);
  });

  it("refuses an empty file, one over 100 MiB, and one it can't read, before anything connects", () => {
    expect(() => readAttachment(file("empty.txt", ""))).toThrow(UsageError);
    expect(() => readAttachment(file("big.bin", new Uint8Array(100 * 1024 * 1024 + 1)))).toThrow("--attach takes a file of 1 byte to 100 MiB");
    expect(() => readAttachment(join(dir, "missing.pdf"))).toThrow(/--attach can't read .*missing\.pdf \(ENOENT\)/);
  });
});

describe("a voice note from a file", () => {
  it("reads how long a WAV runs from its header", () => {
    expect(wavMs(wav(2500))).toBe(2500);
    expect(wavMs(wav(1234, 8000))).toBe(1234);
    expect(readVoice(file("note.wav", wav(3000)))).toMatchObject({ format: "wav", ms: 3000 });
  });

  it("reads how long an M4A runs from its movie header, of either version", () => {
    expect(m4aMs(m4a(16_000, 176_560))).toBe(11_035);
    expect(m4aMs(m4a(44_100, 44_100 * 7, 1))).toBe(7000);
    expect(readVoice(file("note.m4a", m4a(1000, 4200)))).toMatchObject({ format: "m4a", ms: 4200 });
  });

  it("takes --voice-ms where it can't read the length, and says to give it when it can't", () => {
    expect(readVoice(file("note.ogg", "OggS"), 5000)).toMatchObject({ format: "ogg", ms: 5000 });
    expect(() => readVoice(file("note.mp3", "ID3"))).toThrow("give it with --voice-ms");
    expect(wavMs(new TextEncoder().encode("not a wave file"))).toBeUndefined();
    expect(m4aMs(new TextEncoder().encode("not an mp4 file"))).toBeUndefined();
  });

  it("refuses a container the protocol doesn't name, an empty file, one too large, and a take too long", () => {
    expect(() => readVoice(file("note.flac", "fLaC"), 1000)).toThrow("--voice takes an audio file ending in .webm, .m4a, .ogg, .wav, .mp3");
    expect(() => readVoice(file("note.wav", ""))).toThrow(UsageError);
    expect(() => readVoice(file("note.ogg", new Uint8Array(MAX_VOICE_BYTES + 1)), 1000)).toThrow(UsageError);
    expect(() => readVoice(file("note.wav", wav(300_001, 800)))).toThrow("--voice takes a take of 1 ms to 5 minutes");
  });
});
