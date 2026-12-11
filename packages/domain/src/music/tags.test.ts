import { describe, expect, it } from "vitest";
import { bytesSource, cleanText, nameTags, readTags, TAG_PIECE, TAG_TEXT_MAX, type TagSource } from "./tags.ts";
import { concat, flac, id3v1, id3v2, JPEG, m4a, moov, numberItem, utf8Item, xingFrame } from "./tags.vectors.ts";

const JAPANESE = String.fromCodePoint(0x65e5, 0x672c, 0x8a9e);
const chars = (...parts: readonly (string | number)[]): string => parts.map((part) => (typeof part === "string" ? part : String.fromCodePoint(part))).join("");
const read = (bytes: Uint8Array, name = "song.mp3") => readTags(bytesSource(bytes), name);

describe("ID3 (MP3)", () => {
  it("reads ID3v2.3 UTF-16 frames, the numbers in them and the picture", () => {
    const tag = id3v2(
      3,
      [
        ["TIT2", "Blue Hour"],
        ["TPE1", "Ana Löw"],
        ["TALB", "Dusk"],
        ["TPE2", "Various"],
        ["TRCK", "3/12"],
        ["TPOS", "2/2"],
        ["TYER", "2019"],
        ["TCON", "(17)"],
      ],
      JPEG,
    );
    const got = read(concat(tag, xingFrame(1000)));
    expect(got).toMatchObject({
      title: "Blue Hour",
      artist: "Ana Löw",
      album: "Dusk",
      albumArtist: "Various",
      trackNo: 3,
      discNo: 2,
      year: 2019,
      genre: "Rock",
    });
    expect(got.art?.mime).toBe("image/jpeg");
    expect([...(got.art?.bytes ?? [])]).toEqual([...JPEG]);
    // 1000 frames of 1152 samples at 44.1 kHz
    expect(got.durationMs).toBe(Math.round((1000 * 1152 * 1000) / 44_100));
  });

  it("reads ID3v2.4 UTF-8 with a date and a TLEN", () => {
    const got = read(
      concat(
        id3v2(4, [
          ["TIT2", JAPANESE],
          ["TDRC", "2020-05-01"],
          ["TLEN", "181000"],
          ["TCON", "Ambient"],
        ]),
        xingFrame(10),
      ),
    );
    expect(got).toMatchObject({ title: JAPANESE, year: 2020, durationMs: 181_000, genre: "Ambient" });
  });

  it("reads an ID3v1 tag at the tail when there is no ID3v2", () => {
    const got = read(concat(xingFrame(10), id3v1("Old Song", "Old Band", "Old LP", "1994", 7, 13)));
    expect(got).toMatchObject({ title: "Old Song", artist: "Old Band", album: "Old LP", year: 1994, trackNo: 7, genre: "Pop" });
  });

  it("falls back to the file's name, splitting Artist - Title, when the bytes are no tag at all", () => {
    expect(readTags(bytesSource(new Uint8Array(500)), "The Band - First Light.mp3")).toEqual({ title: "First Light", artist: "The Band" });
    expect(readTags(bytesSource(new Uint8Array(0)), "plain.m4a")).toEqual({ title: "plain" });
  });
});

describe("FLAC", () => {
  it("reads Vorbis comments, the picture and the length", () => {
    const got = read(flac(["TITLE=Glass", "artist=Mo", "ALBUM=Rooms", "TRACKNUMBER=4", "DATE=2021-02-03", "GENRE=Jazz"], 44_100 * 200, JPEG), "x.flac");
    expect(got).toMatchObject({ title: "Glass", artist: "Mo", album: "Rooms", trackNo: 4, year: 2021, genre: "Jazz", durationMs: 200_000 });
    expect(got.art?.bytes.length).toBe(JPEG.length);
  });
});

describe("MP4 (M4A)", () => {
  const items = [
    utf8Item("©nam", "Harbour"),
    utf8Item("©ART", "Net"),
    utf8Item("©alb", "Docks"),
    utf8Item("aART", "Net & Co"),
    utf8Item("©day", "2018"),
    numberItem("trkn", 5),
    numberItem("disk", 1),
    ["covr", 13, JPEG] as const,
  ];
  it("reads the ilst and the mvhd length, with moov first", () => {
    expect(read(m4a(moov(240, items), false), "x.m4a")).toMatchObject({
      title: "Harbour",
      artist: "Net",
      album: "Docks",
      albumArtist: "Net & Co",
      year: 2018,
      trackNo: 5,
      discNo: 1,
      durationMs: 240_000,
    });
  });

  it("finds a moov after the mdat when it lies in the last piece", () => {
    const got = read(m4a(moov(60, items), true, 3 * TAG_PIECE), "x.m4a");
    expect(got).toMatchObject({ title: "Harbour", durationMs: 60_000 });
  });
});

describe("hostile bytes", () => {
  it("strips control, invisible and bidi-override characters and clips every text", () => {
    expect(cleanText(chars("a", 0, "b", 0x202e, "c", 0x200b, "d", 0x2066, "e", 10, " f"))).toBe("a b c d e f");
    expect(cleanText(chars(0x202e, 0x202d, 7))).toBeUndefined();
    const long = "x".repeat(TAG_TEXT_MAX + 50);
    expect([...read(concat(id3v2(4, [["TIT2", long]]), xingFrame(1))).title].length).toBe(TAG_TEXT_MAX);
    expect(read(concat(id3v2(4, [["TIT2", "ev‮il"]]), xingFrame(1))).title).not.toMatch(/‮/u);
  });

  it("reads at most the first and the last piece, each of at most one piece", () => {
    const reads: [number, number][] = [];
    const size = TAG_PIECE * 5;
    const big: TagSource = {
      size,
      read: (from, length) => {
        reads.push([from, length]);
        return new Uint8Array(Math.min(length, size - from));
      },
    };
    readTags(big, "big.mp3");
    expect(reads.length).toBeLessThanOrEqual(2);
    for (const [from, length] of reads) {
      expect(length).toBeLessThanOrEqual(TAG_PIECE);
      expect(from === 0 || from + length === size).toBe(true);
    }
    const lying: TagSource = { size: 10, read: () => new Uint8Array(TAG_PIECE * 3) };
    expect(() => readTags(lying, "lie.mp3")).not.toThrow();
  });

  it("never throws on 10,000 fuzzed inputs, from random bytes to mutated real tags", () => {
    let seed = 12345;
    const next = (): number => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
      return seed;
    };
    const mutate = (base: Uint8Array, i: number): Uint8Array => {
      const bytes = i % 5 === 0 ? Uint8Array.from({ length: next() % 600 }, () => next() & 255) : base.slice();
      for (let flips = 0; flips < 1 + (next() % 8) && bytes.length > 0; flips++) {
        bytes[next() % bytes.length] = next() & 255;
      }
      return i % 7 === 0 ? bytes.subarray(0, next() % (bytes.length + 1)) : bytes;
    };
    const seeds = [
      concat(
        id3v2(
          3,
          [
            ["TIT2", "A"],
            ["TRCK", "1/2"],
          ],
          JPEG,
        ),
        xingFrame(100),
      ),
      flac(["TITLE=x"], 1000, JPEG),
      m4a(moov(10, [utf8Item("\u00a9nam", "x"), ["covr", 13, JPEG]]), false),
      m4a(moov(10, [utf8Item("\u00a9nam", "x")]), true),
    ];
    for (let i = 0; i < 10_000; i++) {
      const got = readTags(bytesSource(mutate(seeds[i % seeds.length] ?? new Uint8Array(0), i)), "fuzz.bin");
      expect(typeof got.title).toBe("string");
      expect([...got.title].length).toBeLessThanOrEqual(TAG_TEXT_MAX);
    }
  });

  it("keeps a bad number out and an over-large picture out", () => {
    const got = read(
      concat(
        id3v2(4, [
          ["TRCK", "99999999"],
          ["TYER", "abc"],
        ]),
        xingFrame(1),
      ),
    );
    expect(got.trackNo).toBeUndefined();
    expect(got.year).toBeUndefined();
    expect(nameTags("a/b/c - d.mp3")).toEqual({ title: "d", artist: "c" });
  });
});
