// Songs built in code for the tag reader's tests: the bytes of each format's tag, written the way each format writes it, so the vectors hold no recording and no person.
const encoder = new TextEncoder();

export const concat = (...parts: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};
const be32 = (n: number): Uint8Array => Uint8Array.of((n / 2 ** 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255);
const le32 = (n: number): Uint8Array => Uint8Array.of(n & 255, (n >> 8) & 255, (n >> 16) & 255, (n / 2 ** 24) & 255);
const syncsafe = (n: number): Uint8Array => Uint8Array.of((n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127);
const text = (value: string): Uint8Array => encoder.encode(value);

export const JPEG = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9);

/** An ID3v2 tag with text frames `[id, utf8 text]`, as version 3 (UTF-16 with a byte order mark) or 4 (UTF-8), and an optional picture. */
export function id3v2(major: 3 | 4, frames: readonly (readonly [string, string])[], art?: Uint8Array): Uint8Array {
  const out: Uint8Array[] = [];
  for (const [id, value] of frames) {
    let body: Uint8Array;
    if (major === 3) {
      const units = [...value].flatMap((ch) => {
        const code = ch.codePointAt(0) ?? 0;
        return code > 0xffff ? [0xd800 + ((code - 0x10000) >> 10), 0xdc00 + ((code - 0x10000) & 0x3ff)] : [code];
      });
      body = concat(Uint8Array.of(1, 0xff, 0xfe), ...units.map((unit) => Uint8Array.of(unit & 255, unit >> 8)));
    } else {
      body = concat(Uint8Array.of(3), text(value));
    }
    out.push(text(id), major === 4 ? syncsafe(body.length) : be32(body.length), Uint8Array.of(0, 0), body);
  }
  if (art !== undefined) {
    const body = concat(Uint8Array.of(0), text("image/jpeg"), Uint8Array.of(0, 3, 0), art);
    out.push(text("APIC"), major === 4 ? syncsafe(body.length) : be32(body.length), Uint8Array.of(0, 0), body);
  }
  const frameBytes = concat(...out);
  return concat(text("ID3"), Uint8Array.of(major, 0, 0), syncsafe(frameBytes.length), frameBytes);
}

/** A Xing header frame (MPEG-1 Layer III, 44.1 kHz, stereo) that counts `frames` frames, then padding to stand for the audio. */
export function xingFrame(frames: number, padding = 400): Uint8Array {
  const header = Uint8Array.of(0xff, 0xfb, 0x90, 0x00);
  const side = new Uint8Array(32);
  return concat(header, side, text("Xing"), Uint8Array.of(0, 0, 0, 1), be32(frames), new Uint8Array(padding));
}

/** An ID3v1 tag at the tail. */
export function id3v1(title: string, artist: string, album: string, year: string, track: number, genre: number): Uint8Array {
  const field = (value: string, length: number): Uint8Array => {
    const out = new Uint8Array(length);
    out.set(text(value).subarray(0, length));
    return out;
  };
  return concat(text("TAG"), field(title, 30), field(artist, 30), field(album, 30), field(year, 4), field("", 28), Uint8Array.of(0, track, genre));
}

/** A FLAC file: STREAMINFO (44.1 kHz, `samples`), Vorbis comments, and a picture. */
export function flac(comments: readonly string[], samples: number, art?: Uint8Array): Uint8Array {
  const info = new Uint8Array(34);
  // 20 bits of sample rate, 3 of channels, 5 of depth, 36 of samples, from byte 10
  const rate = 44_100;
  info[10] = (rate >> 12) & 255;
  info[11] = (rate >> 4) & 255;
  info[12] = ((rate & 15) << 4) | 0x02;
  info[13] = (samples / 2 ** 32) & 15;
  info.set(be32(samples % 2 ** 32), 14);
  const vendor = text("test");
  const entries = comments.map(text);
  const comment = concat(le32(vendor.length), vendor, le32(entries.length), ...entries.flatMap((entry) => [le32(entry.length), entry]));
  const picture = art === undefined ? undefined : concat(be32(3), be32(10), text("image/jpeg"), be32(0), new Uint8Array(16), be32(art.length), art);
  const block = (type: number, last: boolean, body: Uint8Array): Uint8Array =>
    concat(Uint8Array.of((last ? 0x80 : 0) | type, (body.length >> 16) & 255, (body.length >> 8) & 255, body.length & 255), body);
  return concat(text("fLaC"), block(0, false, info), block(4, picture === undefined, comment), ...(picture === undefined ? [] : [block(6, true, picture)]));
}

const box = (type: string, ...body: readonly Uint8Array[]): Uint8Array => {
  const inner = concat(...body);
  // a box type is four bytes, one for each character (an MP4 item such as the title starts with the byte 0xA9)
  return concat(
    be32(inner.length + 8),
    Uint8Array.from(type, (ch) => ch.charCodeAt(0)),
    inner,
  );
};
const dataBox = (flags: number, value: Uint8Array): Uint8Array => box("data", be32(flags), be32(0), value);

/** The `moov` box of an M4A: a 1 s-per-`seconds` `mvhd` and an `ilst`. */
export function moov(seconds: number, items: readonly (readonly [string, number, Uint8Array])[]): Uint8Array {
  const mvhd = box("mvhd", new Uint8Array(4), be32(0), be32(0), be32(1000), be32(seconds * 1000), new Uint8Array(80));
  const ilst = box("ilst", ...items.map(([type, flags, value]) => box(type, dataBox(flags, value))));
  return box("moov", mvhd, box("udta", box("meta", new Uint8Array(4), box("hdlr", new Uint8Array(24)), ilst)));
}
export const utf8Item = (type: string, value: string): readonly [string, number, Uint8Array] => [type, 1, text(value)];
export const numberItem = (type: string, n: number): readonly [string, number, Uint8Array] => [
  type,
  0,
  Uint8Array.of(0, 0, (n >> 8) & 255, n & 255, 0, 12, 0, 0),
];

/** An M4A with `moov` first, or after an `mdat` of `mdatBytes` bytes. */
export function m4a(moovBox: Uint8Array, moovAtEnd: boolean, mdatBytes = 2000): Uint8Array {
  const ftyp = box("ftyp", text("M4A "), be32(0), text("M4A "));
  const mdat = box("mdat", new Uint8Array(mdatBytes));
  return moovAtEnd ? concat(ftyp, mdat, moovBox) : concat(ftyp, moovBox, mdat);
}
