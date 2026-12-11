// A page's picture, made again (client protocol, rule 619): a device sends a small square JPEG it made itself, and the server does not trust it, nor
// any byte of it. It walks the file's segments to the end of the image (the frame's size, and how many scans there are: the only things looked at
// before decoding; the walk reads each table and header the way the decoder does, refuses one that is not as long as it states, and holds the restart markers of a scan
// to the number its reset interval gives), decodes the pixels, and encodes them with
// its own encoder, so the picture it keeps and sends on to every device is made by this code: its tables, its Huffman codes and its scan are the
// encoder's, and nothing a device chose (a table, a comment, EXIF, a thumbnail, the bytes after the end, a hidden payload in the scan) is in it.
// A file that is not a baseline, extended or progressive Huffman JPEG of 8 bits, one or three components and at most 256 pixels either way, or that
// the decoder will not read to the end, is refused whole. Pure code over bytes.

import { MAX_PICTURE_BYTES, PICTURE_EDGE } from "@sylo/protocol/client/pictures";
import { decode, encode } from "jpeg-js";

/** The qualities it tries, best first, until the picture fits `MAX_PICTURE_BYTES`: a 256 point picture is about 15 000 bytes at the first. */
export const PICTURE_QUALITIES: readonly number[] = [82, 70, 58, 46, 34, 22, 10];

const SOI = 0xd8;
const SOS = 0xda;
const EOI = 0xd9;
/** Baseline, extended sequential and progressive Huffman: what a canvas, a phone and an encoder make. Arithmetic coding and lossless are refused. */
const FRAMES = new Set([0xc0, 0xc1, 0xc2]);
const DQT = 0xdb;
const DHT = 0xc4;
const DRI = 0xdd;
const COM = 0xfe;
/** The application segments (APP0 to APP15) and the comment: the decoder steps over them by their stated length, as the walk does. Every other marker is refused: a decoder reads
 * what it does not know by rules of its own (a reset interval, a restart, a marker out of place), and a file the walk takes must leave it no way off the walk's path. */
const isSkipped = (marker: number): boolean => (marker >= 0xe0 && marker <= 0xef) || marker === COM;

/** What the decoder is told (its own names): typed arrays, RGBA, no forgiving of a broken file, and no more pixels or memory than a picture needs. */
const DECODING = {
  // biome-ignore lint/style/useNamingConvention: the decoder's own option name
  useTArray: true,
  // biome-ignore lint/style/useNamingConvention: the decoder's own option name
  formatAsRGBA: true,
  tolerantDecoding: false,
  // biome-ignore lint/style/useNamingConvention: the decoder's own option name
  maxResolutionInMP: (PICTURE_EDGE * PICTURE_EDGE) / 1_000_000,
  // biome-ignore lint/style/useNamingConvention: the decoder's own option name
  maxMemoryUsageInMB: 8,
} as const;

interface Frame {
  readonly width: number;
  readonly height: number;
}

/** The size a frame header (precision, height, width, components) gives, when it is one this server takes: 8 bits, grey or colour, within the square. */
function sizeOf(body: Uint8Array): Frame | undefined {
  const height = ((body[1] ?? 0) << 8) | (body[2] ?? 0);
  const width = ((body[3] ?? 0) << 8) | (body[4] ?? 0);
  const components = body[5] ?? 0;
  const fits = body[0] === 8 && width >= 1 && height >= 1 && width <= PICTURE_EDGE && height <= PICTURE_EDGE && (components === 1 || components === 3);
  return fits ? { width, height } : undefined;
}

/** The most scans a picture may have (libjpeg-turbo's scan limit is the same idea): a progressive picture of three components is ten or so, and a decoder works the whole frame again for each one. */
export const MAX_PICTURE_SCANS = 32;

/** What is at `at` in the file: the marker, where its segment ends, and its body; none when the bytes are not a segment that fits the file. */
function segmentAt(bytes: Uint8Array, at: number): { readonly marker: number; readonly end: number; readonly body: Uint8Array } | undefined {
  const start = markerAt(bytes, at);
  const length = ((bytes[start + 2] ?? 0) << 8) | (bytes[start + 3] ?? 0);
  const end = start + 2 + length;
  return bytes[start] === 0xff && length >= 2 && end <= bytes.length
    ? { marker: bytes[start + 1] as number, end, body: bytes.subarray(start + 4, end) }
    : undefined;
}

/** Where the marker at `at` begins, past the fill bytes (0xff) that may come before it. */
function markerAt(bytes: Uint8Array, at: number): number {
  let start = at;
  while (bytes[start] === 0xff && bytes[start + 1] === 0xff) {
    start += 1;
  }
  return start;
}

/**
 * Where the entropy-coded data that begins at `at` ends: at the next marker that is not a stuffed zero byte or one of the `restarts` a scan with
 * its reset interval holds (one between every two intervals); none for one more. A decoder that has all the blocks it expects goes on from just
 * after a restart that follows the last, so a walk that stepped past one could be shown one place where the decoder is at another.
 */
function afterScan(bytes: Uint8Array, at: number, restarts: number): number | undefined {
  let left = restarts;
  for (let index = at; index < bytes.length - 1; index += 1) {
    const next = bytes[index + 1] as number;
    if (bytes[index] !== 0xff || next === 0x00) {
      continue;
    }
    if (next < 0xd0 || next > 0xd7) {
      return index;
    }
    if (left === 0) {
      return undefined;
    }
    left -= 1;
  }
  return undefined;
}

/**
 * The frame's size, from the headers: every segment is walked to the end of the image first, before anything is decoded, because a decoder's work
 * grows with the scans a file holds (a few thousand tiny scans of a 256 point picture take half a second) and a file is refused for more than
 * `MAX_PICTURE_SCANS`. None when the file is not a JPEG, has more than one frame, one of a kind not taken, one that is not 8 bits of one or three
 * components within the square, a scan before its frame or none at all, or no end.
 */
function frameOf(bytes: Uint8Array): Frame | undefined {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== SOI) {
    return undefined;
  }
  const walk: Walk = { frame: undefined, sampling: new Map(), interval: 0, scans: 0 };
  let at: number | undefined = 2;
  while (at !== undefined && at < bytes.length) {
    const start = markerAt(bytes, at);
    if (bytes[start] === 0xff && bytes[start + 1] === EOI) {
      return walk.scans > 0 ? walk.frame : undefined;
    }
    const segment = segmentAt(bytes, at);
    at = segment === undefined ? undefined : take(bytes, segment, walk);
  }
  return undefined;
}

/** What the walk has found so far: the frame, how its components are sampled (by id), the reset interval in force, and how many scans. */
interface Walk {
  frame: Frame | undefined;
  sampling: ReadonlyMap<number, Sampling>;
  interval: number;
  scans: number;
}

interface Sampling {
  readonly h: number;
  readonly v: number;
}

/** The sampling of each component a frame header lists, by id: none when one is outside 1 to 4 or an id is twice. */
function samplingOf(body: Uint8Array): Map<number, Sampling> | undefined {
  const parts = new Map<number, Sampling>();
  const count = body[5] ?? 0;
  for (let each = 0; each < count; each += 1) {
    const sampling = body[7 + 3 * each] ?? 0;
    const part = { h: sampling >> 4, v: sampling & 15 };
    if (part.h < 1 || part.h > 4 || part.v < 1 || part.v > 4) {
      return undefined;
    }
    parts.set(body[6 + 3 * each] as number, part);
  }
  return parts.size === count ? parts : undefined;
}

/** How many blocks a scan of the components `ids` holds, worked as the decoder works it; none for a component the frame does not have. */
function blocksIn(frame: Frame, sampling: ReadonlyMap<number, Sampling>, ids: readonly number[]): number | undefined {
  const parts = ids.map((id) => sampling.get(id));
  const maxH = Math.max(1, ...[...sampling.values()].map((part) => part.h));
  const maxV = Math.max(1, ...[...sampling.values()].map((part) => part.v));
  const [only] = parts;
  if (parts.length === 1 && only !== undefined) {
    return Math.ceil((Math.ceil(frame.width / 8) * only.h) / maxH) * Math.ceil((Math.ceil(frame.height / 8) * only.v) / maxV);
  }
  return parts.includes(undefined) ? undefined : Math.ceil(frame.width / 8 / maxH) * Math.ceil(frame.height / 8 / maxV);
}

/** The restart markers a scan holds between its reset intervals: one fewer than the intervals, none when it has no interval; none at all for a scan the decoder would not read. */
function restartsOf(walk: Walk, body: Uint8Array): number | undefined {
  const ids = Array.from({ length: body[0] ?? 0 }, (_unused, each) => body[1 + 2 * each] as number);
  const blocks = walk.frame === undefined ? undefined : blocksIn(walk.frame, walk.sampling, ids);
  if (blocks === undefined) {
    return undefined;
  }
  return Math.max(0, Math.ceil(blocks / (walk.interval === 0 ? blocks : walk.interval)) - 1);
}

/** Bytes a quantisation table segment's content takes, read as the decoder reads it (a precision, then 64 values of one or two bytes), or none for a precision it refuses. */
function quantisationUsed(body: Uint8Array): number | undefined {
  let at = 0;
  while (at < body.length) {
    const precision = (body[at] ?? 0) >> 4;
    if (precision > 1) {
      return undefined;
    }
    at += 1 + 64 * (precision + 1);
  }
  return at;
}

/** Bytes a Huffman table segment's content takes, read as the decoder reads it (a class, 16 counts, then that many values), or none when a table's counts do not fit. */
function huffmanUsed(body: Uint8Array): number | undefined {
  let at = 0;
  while (at < body.length) {
    if (at + 17 > body.length) {
      return undefined;
    }
    let values = 0;
    for (let length = 1; length <= 16; length += 1) {
      values += body[at + length] as number;
    }
    at += 17 + values;
  }
  return at;
}

/** Whether a segment that the decoder reads by its content is as long as it states: a table, or a scan header (a count, a table pair for each, three bytes). */
function isAsLongAsItSays(marker: number, body: Uint8Array): boolean {
  if (marker === DQT) {
    return quantisationUsed(body) === body.length;
  }
  if (marker === DHT) {
    return huffmanUsed(body) === body.length;
  }
  const selectors = body[0] ?? 0;
  return selectors >= 1 && selectors <= 3 && body.length === 4 + 2 * selectors;
}

/** Takes a frame header into the walk: one frame only, one this server takes, and as long as the decoder reads it (a precision, two sizes, a count, three bytes each). */
function takeFrame(body: Uint8Array, walk: Walk): boolean {
  const sampling = samplingOf(body);
  walk.frame = walk.frame === undefined && sampling !== undefined ? sizeOf(body) : undefined;
  walk.sampling = sampling ?? new Map();
  return walk.frame !== undefined && body.length === 6 + 3 * (body[5] as number);
}

/** Takes a scan into the walk: where the next segment begins, or none when the scan is refused (too many scans, a header not as long as it says, a restart too many). */
function takeScan(bytes: Uint8Array, segment: { readonly end: number; readonly body: Uint8Array }, walk: Walk): number | undefined {
  walk.scans += 1;
  const restarts = walk.scans <= MAX_PICTURE_SCANS && isAsLongAsItSays(SOS, segment.body) ? restartsOf(walk, segment.body) : undefined;
  return restarts === undefined ? undefined : afterScan(bytes, segment.end, restarts);
}

/** Takes one segment into the walk: where the next begins, or none when the file is refused for it. */
function take(bytes: Uint8Array, segment: { readonly marker: number; readonly end: number; readonly body: Uint8Array }, walk: Walk): number | undefined {
  const { marker, body } = segment;
  if (FRAMES.has(marker)) {
    return takeFrame(body, walk) ? segment.end : undefined;
  }
  if (marker === SOS) {
    return takeScan(bytes, segment, walk);
  }
  if (marker === DRI) {
    // the interval the next scans are cut by; the decoder reads two bytes whatever the length says
    walk.interval = ((body[0] ?? 0) << 8) | (body[1] ?? 0);
    return body.length === 2 ? segment.end : undefined;
  }
  if (marker === DQT || marker === DHT) {
    return isAsLongAsItSays(marker, body) ? segment.end : undefined;
  }
  return isSkipped(marker) ? segment.end : undefined;
}

/** The picture as the server's own encoder writes it, or none when it is not a JPEG this server takes. */
export function cleanPicture(bytes: Uint8Array): Uint8Array | undefined {
  if (bytes.length > MAX_PICTURE_BYTES) {
    return undefined;
  }
  const frame = frameOf(bytes);
  if (frame === undefined) {
    return undefined;
  }
  let pixels: { width: number; height: number; data: Uint8Array };
  try {
    pixels = decode(bytes, DECODING);
  } catch {
    return undefined;
  }
  if (pixels.width !== frame.width || pixels.height !== frame.height || pixels.data.length !== frame.width * frame.height * 4) {
    return undefined;
  }
  for (const quality of PICTURE_QUALITIES) {
    const made = encode({ width: pixels.width, height: pixels.height, data: pixels.data }, quality).data;
    if (made.length <= MAX_PICTURE_BYTES) {
      return Uint8Array.from(made);
    }
  }
  return undefined;
}
