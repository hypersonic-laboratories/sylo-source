// Files the terminal sends as the app does: a picture or a file brought in as an attachment (client protocol, rules 546 to 553), and an audio
// file sent as a voice message (rules 521 to 523). What can't go is refused here, before a connection opens, with the protocol's limits.
import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";
import { ATTACH_LIMITS, attachName } from "@sylo/protocol/client/attachments";
import type { ChatSession } from "@sylo/protocol/client/session";
import { MAX_VOICE_BYTES, MAX_VOICE_MS, type VoiceFormat, voiceFormats } from "@sylo/protocol/client/voice";
import { UsageError } from "./options.ts";

/** A take as the session sends one: the file's bytes, its container and how long it runs. */
export type VoiceTake = Parameters<ChatSession["sendVoice"]>[0];

/** A file to bring in: the id this device gives it, the name the person sees, the type it claims (a hint) and its bytes. */
export interface AttachFile {
  readonly id: string;
  readonly name: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
}

/** The type a file claims, by its name's ending. Your Sylo goes by the bytes (rule 553); this is the hint a phone's picker would give. */
const MIME_BY_ENDING: Readonly<Record<string, string>> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  heic: "image/heic",
  pdf: "application/pdf",
  csv: "text/csv",
  txt: "text/plain",
  md: "text/markdown",
  json: "application/json",
  html: "text/html",
  rtf: "application/rtf",
  epub: "application/epub+zip",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
};

const NAME_MAX = 120;
// What a name may not hold (rule 547): control characters, and those that hide or reorder text but the two joiners scripts are written with.
const HIDDEN = /\p{Cc}|(?![‌‍])\p{Cf}|\p{Zl}|\p{Zp}/gu;

/** The name the person sees, as the app makes it from a picked file's: one line of at most 120 code points, the ending kept when it is cut. */
export function attachNameOf(path: string): string {
  const name = basename(path).replace(HIDDEN, " ").replace(/\s+/gu, " ").trim();
  const points = [...name];
  let cut = name;
  if (points.length > NAME_MAX) {
    const ending = extname(name);
    const keep = ending.length > 0 && ending.length <= 8 ? ending : "";
    cut = `${points
      .slice(0, NAME_MAX - [...keep].length)
      .join("")
      .trimEnd()}${keep}`;
  }
  return attachName.safeParse(cut).success ? cut : "File";
}

function readBytes(path: string, flag: string): Uint8Array {
  try {
    return new Uint8Array(readFileSync(path));
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "unreadable";
    throw new UsageError(`${flag} can't read ${path} (${code})`, { cause: error });
  }
}

/** A file to send as an attachment, read whole; refused when it is empty or larger than an attachment may be (100 MiB, rule 551). */
export function readAttachment(path: string): AttachFile {
  const bytes = readBytes(path, "--attach");
  if (bytes.length === 0 || bytes.length > ATTACH_LIMITS.perFileBytes) {
    throw new UsageError(`--attach takes a file of 1 byte to 100 MiB: ${path} is ${bytes.length} bytes`);
  }
  const ending = extname(path).slice(1).toLowerCase();
  return { id: crypto.randomUUID(), name: attachNameOf(path), mime: MIME_BY_ENDING[ending] ?? "application/octet-stream", bytes };
}

/**
 * An audio file to send as a voice message: its container by its ending (`webm`, `m4a`, `ogg`, `wav` or `mp3`, rule 522), and how long it runs,
 * read from a WAV's or an M4A's header or given as `ms`. No `level` goes with it: a file has no meter, and your Sylo then judges by the words.
 */
export function readVoice(path: string, ms?: number): VoiceTake {
  const ending = extname(path).slice(1).toLowerCase();
  const format = voiceFormats.find((each) => each === ending);
  if (format === undefined) {
    throw new UsageError(`--voice takes an audio file ending in .${voiceFormats.join(", .")}`);
  }
  const bytes = readBytes(path, "--voice");
  if (bytes.length === 0 || bytes.length > MAX_VOICE_BYTES) {
    throw new UsageError(`--voice takes a file of 1 to ${MAX_VOICE_BYTES} bytes: ${path} is ${bytes.length} bytes`);
  }
  const length = ms ?? durationMs(format, bytes);
  if (length === undefined) {
    throw new UsageError(`--voice can't read how long ${path} runs: give it with --voice-ms`);
  }
  if (length < 1 || length > MAX_VOICE_MS) {
    throw new UsageError(`--voice takes a take of 1 ms to ${MAX_VOICE_MS / 60_000} minutes: ${path} runs ${length} ms`);
  }
  return { bytes, format, ms: length };
}

/** How long a take runs, in whole milliseconds, from its header where this reads one. */
export function durationMs(format: VoiceFormat, bytes: Uint8Array): number | undefined {
  switch (format) {
    case "wav":
      return wavMs(bytes);
    case "m4a":
      return m4aMs(bytes);
    default:
      return undefined;
  }
}

function ascii(bytes: Uint8Array, at: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(at, at + length));
}

/** A RIFF WAVE file's length: its `data` chunk's bytes over the `fmt ` chunk's bytes a second. */
export function wavMs(bytes: Uint8Array): number | undefined {
  if (bytes.length < 12 || ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 4) !== "WAVE") {
    return undefined;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let byteRate: number | undefined;
  // Chunks follow the 12-byte header, each an id, a little-endian size and its body, padded to an even length.
  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = ascii(bytes, at, 4);
    const size = view.getUint32(at + 4, true);
    if (id === "fmt " && at + 16 <= bytes.length) {
      byteRate = view.getUint32(at + 16, true);
    } else if (id === "data") {
      return byteRate === undefined || byteRate === 0 ? undefined : Math.round((Math.min(size, bytes.length - at - 8) * 1000) / byteRate);
    }
    at += 8 + size + (size % 2);
  }
  return undefined;
}

/** An MPEG-4 audio file's length: the movie header's duration over its timescale (ISO/IEC 14496-12, `moov` then `mvhd`). */
export function m4aMs(bytes: Uint8Array): number | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const moov = box(bytes, view, 0, bytes.length, "moov");
  const mvhd = moov === undefined ? undefined : box(bytes, view, moov.body, moov.end, "mvhd");
  if (mvhd === undefined || mvhd.body + 32 > mvhd.end) {
    return undefined;
  }
  // Version 0 holds 32-bit times, version 1 64-bit ones, after the version and three bytes of flags.
  const v1 = view.getUint8(mvhd.body) === 1;
  const timescale = view.getUint32(mvhd.body + (v1 ? 20 : 12));
  const duration = v1 ? uint64(view, mvhd.body + 24) : view.getUint32(mvhd.body + 16);
  return timescale === 0 ? undefined : Math.round((duration * 1000) / timescale);
}

/** A big-endian 64-bit count as a number: exact below 2^53, which every length and duration here is. */
function uint64(view: DataView, at: number): number {
  return view.getUint32(at) * 2 ** 32 + view.getUint32(at + 4);
}

/** The first box of `type` between `from` and `to`: where its body starts and where it ends. */
function box(bytes: Uint8Array, view: DataView, from: number, to: number, type: string): { readonly body: number; readonly end: number } | undefined {
  for (let at = from; at + 8 <= to; ) {
    const size = view.getUint32(at);
    const large = size === 1 && at + 16 <= to ? uint64(view, at + 8) : undefined;
    const header = large === undefined ? 8 : 16;
    const length = size === 0 ? to - at : (large ?? size);
    if (length < header || at + length > to) {
      return undefined;
    }
    if (ascii(bytes, at + 4, 4) === type) {
      return { body: at + header, end: at + length };
    }
    at += length;
  }
  return undefined;
}
