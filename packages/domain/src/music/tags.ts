// The tags of a song, read on the server once when a track is added (client protocol, capability `music`). Pure and portable: no dependency, no I/O of its own. It reads
// ID3v2.3/2.4 and ID3v1 (MP3), the `ilst` of an MP4/M4A, and a FLAC file's Vorbis comments and picture, and a length from an MP3's Xing/VBRI header or an MP4's `mvhd`.
//
// Every byte is hostile: a file is the person's, but its tags may have come from anywhere. So it reads at most two pieces of `TAG_PIECE` bytes (the file's first and its
// last), never follows a length past them, never throws, cleans every text (control, invisible and bidi-override characters out, at most 200 code points) and falls back to
// the file's name when nothing readable is there. What it returns is outside content: a title is words someone wrote, never an instruction.

/** The size of one piece read: the first and the last piece of a file are the only bytes it ever looks at. */
export const TAG_PIECE = 1_048_576;
/** The longest a tag's text is kept, in code points. */
export const TAG_TEXT_MAX = 200;
/** The largest cover picture kept, in bytes. */
export const TAG_ART_MAX = 1_048_576;

/** The bytes of a file as the reader asks for them. `read` answers at most `length` bytes from `from`, and fewer at the end. */
export interface TagSource {
  readonly size: number;
  read(from: number, length: number): Uint8Array;
}

export interface TagArt {
  readonly mime: "image/jpeg" | "image/png";
  readonly bytes: Uint8Array;
}

/** What was read of a song. `title` is always there: the file's name when its tags had none. */
export interface Tags {
  readonly title: string;
  readonly artist?: string | undefined;
  readonly album?: string | undefined;
  readonly albumArtist?: string | undefined;
  readonly trackNo?: number | undefined;
  readonly discNo?: number | undefined;
  readonly year?: number | undefined;
  readonly genre?: string | undefined;
  readonly durationMs?: number | undefined;
  readonly art?: TagArt | undefined;
}

type Draft = { -readonly [Key in keyof Tags]?: Tags[Key] | undefined };

/** A source over bytes held in memory. */
export function bytesSource(bytes: Uint8Array): TagSource {
  return { size: bytes.length, read: (from, length) => bytes.subarray(Math.max(0, from), Math.max(0, Math.min(bytes.length, from + length))) };
}

/** The text of a tag, cleaned: no control, format (invisible, bidi override) or surrogate-lone characters, trimmed, at most 200 code points; undefined when nothing is left. */
export function cleanText(raw: string): string | undefined {
  const cleaned = raw
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  const points = [...cleaned].slice(0, TAG_TEXT_MAX).join("").trim();
  return points === "" ? undefined : points;
}

/** A capture group of a match, or undefined when there was no match or the group did not take part. */
function group(match: RegExpExecArray | null, index: number): string | undefined {
  return match?.[index];
}

/** The title a file name gives: its extension off, "Artist - Title" split when it has that shape. */
export function nameTags(fileName: string): { readonly title: string; readonly artist?: string } {
  const bare = cleanText(fileName.replace(/^.*[\\/]/u, "").replace(/\.[A-Za-z0-9]{1,5}$/u, "")) ?? "Untitled";
  const split = /^(.{1,100}?)\s+-\s+(.{1,100})$/u.exec(bare);
  const who = group(split, 1);
  const what = group(split, 2);
  const artist = who === undefined ? undefined : cleanText(who);
  const title = what === undefined ? undefined : cleanText(what);
  return artist !== undefined && title !== undefined ? { title, artist } : { title: bare };
}

/** Reads the tags of a song; never throws, and reads at most the file's first and last `TAG_PIECE` bytes. */
export function readTags(source: TagSource, fileName: string): Tags {
  const fallback = nameTags(fileName);
  let draft: Draft = {};
  try {
    draft = parse(new Pieces(source));
  } catch {
    draft = {};
  }
  const { title, ...rest } = draft;
  return {
    ...rest,
    title: title ?? fallback.title,
    ...(rest.artist === undefined && fallback.artist !== undefined && title === undefined ? { artist: fallback.artist } : {}),
  };
}

// The two pieces, each read once and only when asked for.
class Pieces {
  readonly size: number;
  readonly tailStart: number;
  readonly #source: TagSource;
  #head: Uint8Array | undefined;
  #tail: Uint8Array | undefined;

  constructor(source: TagSource) {
    this.#source = source;
    this.size = Number.isSafeInteger(source.size) && source.size > 0 ? source.size : 0;
    this.tailStart = Math.max(0, this.size - TAG_PIECE);
  }

  head(): Uint8Array {
    this.#head ??= this.size === 0 ? new Uint8Array(0) : this.#source.read(0, Math.min(this.size, TAG_PIECE)).subarray(0, TAG_PIECE);
    return this.#head;
  }

  /** The last piece; the first when the file is no longer than one piece. */
  tail(): Uint8Array {
    if (this.tailStart === 0) {
      return this.head();
    }
    this.#tail ??= this.#source.read(this.tailStart, this.size - this.tailStart).subarray(0, TAG_PIECE);
    return this.#tail;
  }
}

function parse(pieces: Pieces): Draft {
  const head = pieces.head();
  if (head.length >= 4 && ascii(head, 0, 4) === "fLaC") {
    return flac(head);
  }
  if (head.length >= 12 && ascii(head, 4, 4) === "ftyp") {
    return mp4(pieces);
  }
  return mp3(pieces);
}

// --- shared helpers ---

function ascii(bytes: Uint8Array, at: number, length: number): string {
  let out = "";
  for (let i = at; i < at + length && i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i] ?? 0);
  }
  return out;
}

const view = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const u32 = (bytes: Uint8Array, at: number): number => (at + 4 <= bytes.length ? view(bytes).getUint32(at) : 0);
const u32le = (bytes: Uint8Array, at: number): number => (at + 4 <= bytes.length ? view(bytes).getUint32(at, true) : 0);
const syncsafe = (bytes: Uint8Array, at: number): number =>
  ((bytes[at] ?? 0) & 0x7f) * 2_097_152 + ((bytes[at + 1] ?? 0) & 0x7f) * 16_384 + ((bytes[at + 2] ?? 0) & 0x7f) * 128 + ((bytes[at + 3] ?? 0) & 0x7f);

/** A whole number out of "3/12", "2019-05-01" or "7", between 1 and `max`; undefined for anything else. */
function number(text: string | undefined, max: number, year = false): number | undefined {
  const digits = group((year ? /(\d{4})/u : /^\s*(\d{1,9})/u).exec(text ?? ""), 1);
  const value = digits === undefined ? undefined : Number.parseInt(digits, 10);
  return value !== undefined && value >= 1 && value <= max ? value : undefined;
}

function utf8(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

function pickArt(_mime: string, bytes: Uint8Array): TagArt | undefined {
  if (bytes.length === 0 || bytes.length > TAG_ART_MAX) {
    return undefined;
  }
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if (jpeg) {
    return { mime: "image/jpeg", bytes: bytes.slice() };
  }
  return png ? { mime: "image/png", bytes: bytes.slice() } : undefined;
}

// --- MP3: ID3v2, ID3v1 and the length ---

const GENRES_V1 = [
  "Blues",
  "Classic Rock",
  "Country",
  "Dance",
  "Disco",
  "Funk",
  "Grunge",
  "Hip-Hop",
  "Jazz",
  "Metal",
  "New Age",
  "Oldies",
  "Other",
  "Pop",
  "R&B",
  "Rap",
  "Reggae",
  "Rock",
  "Techno",
  "Industrial",
  "Alternative",
  "Ska",
  "Death Metal",
  "Pranks",
  "Soundtrack",
  "Euro-Techno",
  "Ambient",
  "Trip-Hop",
  "Vocal",
  "Jazz+Funk",
  "Fusion",
  "Trance",
  "Classical",
  "Instrumental",
  "Acid",
  "House",
  "Game",
  "Sound Clip",
  "Gospel",
  "Noise",
  "Alternative Rock",
  "Bass",
  "Soul",
  "Punk",
  "Space",
  "Meditative",
  "Instrumental Pop",
  "Instrumental Rock",
  "Ethnic",
  "Gothic",
  "Darkwave",
  "Techno-Industrial",
  "Electronic",
  "Pop-Folk",
  "Eurodance",
  "Dream",
  "Southern Rock",
  "Comedy",
  "Cult",
  "Gangsta",
  "Top 40",
  "Christian Rap",
  "Pop/Funk",
  "Jungle",
] as const;

function genreOf(text: string | undefined): string | undefined {
  if (text === undefined) {
    return undefined;
  }
  const found = [/^\((\d{1,3})\)\s*(.*)$/u, /^(\d{1,3})$/u].map((pattern) => pattern.exec(text)).find((match) => match !== null) ?? null;
  const index = group(found, 1);
  const name = group(found, 2);
  if (index !== undefined) {
    return cleanText(name ?? "") ?? cleanText(GENRES_V1[Number.parseInt(index, 10)] ?? "");
  }
  return cleanText(text);
}

function decodeId3(body: Uint8Array, encoding: number): string {
  if (encoding === 1 || encoding === 2) {
    const marked = (body[0] === 0xff && body[1] === 0xfe) || (body[0] === 0xfe && body[1] === 0xff);
    const bigEndian = encoding === 2 || (body[0] === 0xfe && body[1] === 0xff);
    return new TextDecoder(bigEndian ? "utf-16be" : "utf-16le", { fatal: false }).decode(body.subarray(marked ? 2 : 0));
  }
  return encoding === 0 ? new TextDecoder("windows-1252", { fatal: false }).decode(body) : utf8(body);
}

/** A text frame's first string (a frame may hold several, separated by a null). */
function frameText(body: Uint8Array): string | undefined {
  if (body.length < 2) {
    return undefined;
  }
  const encoding = body[0] ?? 0;
  const wide = encoding === 1 || encoding === 2;
  const data = body.subarray(1);
  let end = data.length;
  for (let i = 0; i + (wide ? 1 : 0) < data.length; i += wide ? 2 : 1) {
    if (data[i] === 0 && (!wide || data[i + 1] === 0)) {
      end = i;
      break;
    }
  }
  return cleanText(decodeId3(data.subarray(0, end), encoding));
}

function apic(body: Uint8Array): TagArt | undefined {
  const encoding = body[0] ?? 0;
  let at = 1;
  const mimeStart = at;
  while (at < body.length && body[at] !== 0) {
    at++;
  }
  const mime = ascii(body, mimeStart, at - mimeStart);
  at += 2;
  const wide = encoding === 1 || encoding === 2;
  while (at < body.length && !(body[at] === 0 && (!wide || body[at + 1] === 0))) {
    at += wide ? 2 : 1;
  }
  at += wide ? 2 : 1;
  return at < body.length ? pickArt(mime, body.subarray(at)) : undefined;
}

/** Where the frames of an ID3v2 tag start: after its header, and after an extended header when it has one. */
function id3FramesAt(head: Uint8Array, major: number): number {
  if (((head[5] ?? 0) & 0x40) === 0) {
    return 10;
  }
  return 10 + (major === 4 ? syncsafe(head, 10) : u32(head, 10) + 4);
}

function id3v2(head: Uint8Array, draft: Draft): number {
  if (head.length < 10 || ascii(head, 0, 3) !== "ID3") {
    return 0;
  }
  const major = head[3] ?? 0;
  const total = 10 + syncsafe(head, 6);
  if (major !== 3 && major !== 4) {
    return total;
  }
  const end = Math.min(total, head.length);
  let at = id3FramesAt(head, major);
  while (at + 10 <= end) {
    const id = ascii(head, at, 4);
    const size = major === 4 ? syncsafe(head, at + 4) : u32(head, at + 4);
    if (!/^[A-Z0-9]{4}$/u.test(id) || size === 0 || at + 10 + size > end) {
      break;
    }
    applyFrame(id, head.subarray(at + 10, at + 10 + size), draft);
    at += 10 + size;
  }
  return total;
}

function applyFrame(id: string, body: Uint8Array, draft: Draft): void {
  if (id === "APIC") {
    draft.art ??= apic(body);
    return;
  }
  if (!id.startsWith("T")) {
    return;
  }
  const text = frameText(body);
  switch (id) {
    case "TIT2":
      draft.title ??= text;
      break;
    case "TPE1":
      draft.artist ??= text;
      break;
    case "TALB":
      draft.album ??= text;
      break;
    case "TPE2":
      draft.albumArtist ??= text;
      break;
    case "TRCK":
      draft.trackNo ??= number(text, 9999);
      break;
    case "TPOS":
      draft.discNo ??= number(text, 999);
      break;
    case "TYER":
    case "TDRC":
      draft.year ??= number(text, 9999, true);
      break;
    case "TCON":
      draft.genre ??= genreOf(text);
      break;
    case "TLEN": {
      const ms = number(text, 86_400_000);
      if (ms !== undefined) {
        draft.durationMs ??= ms;
      }
      break;
    }
    default:
      break;
  }
}

function id3v1(tail: Uint8Array, draft: Draft): number {
  if (tail.length < 128 || ascii(tail, tail.length - 128, 3) !== "TAG") {
    return 0;
  }
  const at = tail.length - 128;
  const field = (from: number, length: number): string | undefined => cleanText(ascii(tail, at + from, length).replace(/\0.*$/su, ""));
  draft.title ??= field(3, 30);
  draft.artist ??= field(33, 30);
  draft.album ??= field(63, 30);
  draft.year ??= number(field(93, 4), 9999, true);
  if ((tail[at + 125] ?? 1) === 0 && (tail[at + 126] ?? 0) !== 0) {
    draft.trackNo ??= tail[at + 126];
  }
  draft.genre ??= cleanText(GENRES_V1[tail[at + 127] ?? 255] ?? "");
  return 128;
}

const BITRATES_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320] as const;
const BITRATES_V2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] as const;
const RATES: Readonly<Record<number, readonly [number, number, number]>> = {
  3: [44_100, 48_000, 32_000],
  2: [22_050, 24_000, 16_000],
  0: [11_025, 12_000, 8_000],
};

interface FrameHead {
  readonly at: number;
  readonly mpeg1: boolean;
  readonly rate: number;
  readonly kbps: number;
  readonly sideInfo: number;
}

function sideInfoBytes(mpeg1: boolean, mono: boolean): number {
  if (mpeg1) {
    return mono ? 17 : 32;
  }
  return mono ? 9 : 17;
}

/** The index of the first frame sync at or after `from` within 64 KiB, or undefined. */
function frameSync(head: Uint8Array, from: number): number | undefined {
  const limit = Math.min(head.length - 4, from + 65_536);
  for (let at = from; at < limit; at++) {
    if ((head[at] ?? 0) === 0xff && ((head[at + 1] ?? 0) & 0xe0) === 0xe0) {
      return at;
    }
  }
  return undefined;
}

/** The first MPEG Layer III frame header in the 64 KiB after the tag; undefined for any other layer or a header that does not hold together. */
function firstFrame(head: Uint8Array, from: number): FrameHead | undefined {
  const at = frameSync(head, from);
  if (at === undefined) {
    return undefined;
  }
  const b1 = head[at + 1] ?? 0;
  const b2 = head[at + 2] ?? 0;
  const version = (b1 >> 3) & 3;
  const bitrateIndex = (b2 >> 4) & 15;
  const rate = RATES[version]?.[(b2 >> 2) & 3];
  const mpeg1 = version === 3;
  const kbps = (mpeg1 ? BITRATES_V1_L3 : BITRATES_V2_L3)[bitrateIndex];
  if (((b1 >> 1) & 3) !== 1 || version === 1 || rate === undefined || kbps === undefined || kbps === 0) {
    return undefined;
  }
  const mono = (((head[at + 3] ?? 0) >> 6) & 3) === 3;
  return { at, mpeg1, rate, kbps, sideInfo: sideInfoBytes(mpeg1, mono) };
}

/** The length of an MP3 from the first frame after the tag: the Xing/Info or VBRI frame count, else a constant bitrate's share of the file. */
function mp3Length(head: Uint8Array, from: number, audioBytes: number): number | undefined {
  const frame = firstFrame(head, from);
  if (frame === undefined) {
    return undefined;
  }
  const perFrame = frame.mpeg1 ? 1152 : 576;
  const xing = frame.at + 4 + frame.sideInfo;
  const counted = ["Xing", "Info"].includes(ascii(head, xing, 4)) && ((head[xing + 7] ?? 0) & 1) !== 0 ? u32(head, xing + 8) : 0;
  const vbri = ascii(head, frame.at + 36, 4) === "VBRI" ? u32(head, frame.at + 50) : 0;
  const frames = counted > 0 ? counted : vbri;
  if (frames > 0) {
    return Math.round((frames * perFrame * 1000) / frame.rate);
  }
  return audioBytes > 0 ? Math.round((audioBytes * 8) / frame.kbps) : undefined;
}

function mp3(pieces: Pieces): Draft {
  const draft: Draft = {};
  const head = pieces.head();
  const tagBytes = id3v2(head, draft);
  const tail = pieces.tail();
  const v1 = id3v1(tail, draft);
  const length = mp3Length(head, tagBytes, pieces.size - tagBytes - v1);
  if (length !== undefined && length > 0 && length <= 86_400_000) {
    draft.durationMs ??= length;
  }
  return draft;
}

// --- FLAC ---

function streamInfoLength(block: Uint8Array): number | undefined {
  if (block.length < 18) {
    return undefined;
  }
  const rate = ((block[10] ?? 0) << 12) | ((block[11] ?? 0) << 4) | ((block[12] ?? 0) >> 4);
  const samples = ((block[13] ?? 0) & 0x0f) * 2 ** 32 + u32(block, 14);
  return rate > 0 && samples > 0 ? Math.round((samples * 1000) / rate) : undefined;
}

function flacBlock(type: number, block: Uint8Array, draft: Draft): void {
  if (type === 0) {
    draft.durationMs = streamInfoLength(block);
  } else if (type === 4) {
    vorbisComments(block, draft);
  } else if (type === 6) {
    draft.art ??= flacPicture(block);
  }
}

function flac(head: Uint8Array): Draft {
  const draft: Draft = {};
  let at = 4;
  while (at + 4 <= head.length) {
    const flag = head[at] ?? 0;
    const length = ((head[at + 1] ?? 0) << 16) | ((head[at + 2] ?? 0) << 8) | (head[at + 3] ?? 0);
    if (at + 4 + length > head.length) {
      break;
    }
    flacBlock(flag & 0x7f, head.subarray(at + 4, at + 4 + length), draft);
    if ((flag & 0x80) !== 0) {
      break;
    }
    at += 4 + length;
  }
  return draft;
}

function vorbisComments(block: Uint8Array, draft: Draft): void {
  let at = 4 + u32le(block, 0);
  const count = u32le(block, at);
  at += 4;
  for (let i = 0; i < count && i < 512 && at + 4 <= block.length; i++) {
    const length = u32le(block, at);
    at += 4;
    if (at + length > block.length) {
      return;
    }
    const entry = utf8(block.subarray(at, at + length));
    at += length;
    const split = entry.indexOf("=");
    if (split < 1) {
      continue;
    }
    const key = entry.slice(0, split).toUpperCase();
    const value = cleanText(entry.slice(split + 1));
    switch (key) {
      case "TITLE":
        draft.title ??= value;
        break;
      case "ARTIST":
        draft.artist ??= value;
        break;
      case "ALBUM":
        draft.album ??= value;
        break;
      case "ALBUMARTIST":
        draft.albumArtist ??= value;
        break;
      case "TRACKNUMBER":
        draft.trackNo ??= number(value, 9999);
        break;
      case "DISCNUMBER":
        draft.discNo ??= number(value, 999);
        break;
      case "DATE":
      case "YEAR":
        draft.year ??= number(value, 9999, true);
        break;
      case "GENRE":
        draft.genre ??= value;
        break;
      default:
        break;
    }
  }
}

function flacPicture(block: Uint8Array): TagArt | undefined {
  const mimeLength = u32(block, 4);
  const mime = ascii(block, 8, mimeLength);
  let at = 8 + mimeLength;
  at += 4 + u32(block, at) + 16;
  const length = u32(block, at);
  at += 4;
  return length > 0 && at + length <= block.length ? pickArt(mime, block.subarray(at, at + length)) : undefined;
}

// --- MP4 / M4A ---

interface Box {
  readonly type: string;
  readonly start: number;
  readonly bodyAt: number;
  readonly end: number;
}

/** The boxes of `bytes` from `from` to `to`, by header only; a size that runs past `to` ends the box at `to`, and a size under its header ends the walk. */
function boxes(bytes: Uint8Array, from: number, to: number): Box[] {
  const out: Box[] = [];
  let at = from;
  while (at + 8 <= to && out.length < 4096) {
    let size = u32(bytes, at);
    let header = 8;
    if (size === 1) {
      size = u32(bytes, at + 8) * 2 ** 32 + u32(bytes, at + 12);
      header = 16;
    } else if (size === 0) {
      size = to - at;
    }
    if (size < header) {
      break;
    }
    out.push({ type: ascii(bytes, at + 4, 4), start: at, bodyAt: at + header, end: Math.min(to, at + size) });
    at += size;
  }
  return out;
}

/** The `moov` of an MP4 whose `moov` follows a large `mdat`: where the `mdat` ends, which can be read only when that place is inside the last piece. */
function moovAfterMdat(pieces: Pieces, top: readonly Box[]): { readonly bytes: Uint8Array; readonly box: Box } | undefined {
  const head = pieces.head();
  const mdat = top.find((box) => box.type === "mdat");
  if (mdat === undefined || mdat.end !== head.length) {
    return undefined;
  }
  const size = u32(head, mdat.start);
  const after = mdat.start + (size === 1 ? u32(head, mdat.start + 8) * 2 ** 32 + u32(head, mdat.start + 12) : size);
  if (after < pieces.tailStart || after >= pieces.size) {
    return undefined;
  }
  const tail = pieces.tail();
  const moov = boxes(tail, after - pieces.tailStart, tail.length).find((candidate) => candidate.type === "moov");
  return moov === undefined ? undefined : { bytes: tail, box: moov };
}

function mp4(pieces: Pieces): Draft {
  const head = pieces.head();
  const top = boxes(head, 0, head.length);
  const first = top.find((box) => box.type === "moov");
  const found = first === undefined ? moovAfterMdat(pieces, top) : { bytes: head, box: first };
  return found === undefined ? {} : moovTags(found.bytes, found.box);
}

function moovTags(bytes: Uint8Array, moov: Box): Draft {
  const draft: Draft = {};
  const children = boxes(bytes, moov.bodyAt, moov.end);
  const mvhd = children.find((box) => box.type === "mvhd");
  if (mvhd !== undefined) {
    const version = bytes[mvhd.bodyAt] ?? 0;
    const scaleAt = mvhd.bodyAt + (version === 1 ? 20 : 12);
    const scale = u32(bytes, scaleAt);
    const duration = version === 1 ? u32(bytes, scaleAt + 4) * 2 ** 32 + u32(bytes, scaleAt + 8) : u32(bytes, scaleAt + 4);
    if (scale > 0 && duration > 0 && duration / scale <= 86_400) {
      draft.durationMs = Math.round((duration * 1000) / scale);
    }
  }
  const udta = children.find((box) => box.type === "udta");
  const meta = (udta === undefined ? children : boxes(bytes, udta.bodyAt, udta.end)).find((box) => box.type === "meta");
  const ilst = meta === undefined ? undefined : boxes(bytes, meta.bodyAt + 4, meta.end).find((box) => box.type === "ilst");
  if (ilst === undefined) {
    return draft;
  }
  for (const item of boxes(bytes, ilst.bodyAt, ilst.end)) {
    const data = boxes(bytes, item.bodyAt, item.end).find((box) => box.type === "data");
    if (data === undefined) {
      continue;
    }
    const flags = u32(bytes, data.bodyAt) & 0xffffff;
    const value = bytes.subarray(data.bodyAt + 8, data.end);
    mp4Item(item.type, flags, value, draft);
  }
  return draft;
}

function mp4Item(type: string, flags: number, value: Uint8Array, draft: Draft): void {
  const text = (): string | undefined => cleanText(utf8(value));
  switch (type) {
    case "©nam":
      draft.title ??= text();
      break;
    case "©ART":
      draft.artist ??= text();
      break;
    case "©alb":
      draft.album ??= text();
      break;
    case "aART":
      draft.albumArtist ??= text();
      break;
    case "©day":
      draft.year ??= number(text(), 9999, true);
      break;
    case "©gen":
      draft.genre ??= text();
      break;
    case "gnre": {
      const index = ((value[0] ?? 0) << 8) | (value[1] ?? 0);
      draft.genre ??= cleanText(GENRES_V1[index - 1] ?? "");
      break;
    }
    case "trkn":
      draft.trackNo ??= number(String(((value[2] ?? 0) << 8) | (value[3] ?? 0)), 9999);
      break;
    case "disk":
      draft.discNo ??= number(String(((value[2] ?? 0) << 8) | (value[3] ?? 0)), 999);
      break;
    case "covr":
      draft.art ??= pickArt(flags === 14 ? "image/png" : "image/jpeg", value);
      break;
    default:
      break;
  }
}
