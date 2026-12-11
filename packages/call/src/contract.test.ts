import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, test } from "vitest";
import {
  checkHandedPart,
  checkOpenedPart,
  checkParts,
  type PartRecord,
  partBytes,
  partLengthMs,
  type SealedSegment,
  slotOfSylo,
  syloOfSlot,
} from "./contract.ts";
import { SEGMENT_BYTES } from "./recording.ts";

const part = (sequence: number, offsetMs: number, lengthMs: number, extra: Partial<PartRecord> = {}): PartRecord => ({
  id: `part-${String(sequence).padStart(11, "0")}-id`,
  sequence,
  offsetMs,
  lengthMs,
  segments: Math.ceil(lengthMs / 5000),
  header: "aGVhZGVy",
  open: false,
  ...extra,
});

const segmentsOf = (record: PartRecord, sizes: readonly number[]): SealedSegment[] =>
  sizes.map((audioBytes, index) => ({ part: record.id, index, sealed: "c2VhbGVk", audioBytes }));

describe("the parts handed over", () => {
  test("pass when in order, apart, closed, and with the segments their length takes", () => {
    expect(checkParts([part(0, 300, 61_000), part(1, 64_000, 4000)])).toBeUndefined();
    expect(checkParts([])).toBeUndefined();
  });

  test("are refused out of order, overlapping, open, with the wrong segment count, or with a repeated or malformed id", () => {
    expect(checkParts([part(1, 0, 1000)])).toBe("order");
    expect(checkParts([part(0, 0, 10_000), part(1, 9000, 1000)])).toBe("overlap");
    expect(checkParts([part(0, 0, 10_000, { segments: 3 })])).toBe("segments");
    expect(checkParts([part(0, 0, 1000), part(1, 2000, 1000, { id: part(0, 0, 0).id })])).toBe("id");
    expect(checkParts([part(0, 0, 1000, { id: "short" })])).toBe("id");
    expect(checkParts([part(0, 0, 1000, { open: true })])).toBe("open");
  });
});

describe("a part's length", () => {
  test("comes from its segments' audio", () => {
    expect(partLengthMs([SEGMENT_BYTES, SEGMENT_BYTES, 16_000])).toBe(11_000);
    expect(partLengthMs([])).toBe(0);
  });
});

describe("a handed-over part's segments", () => {
  const record = part(0, 0, 11_000);

  test("pass when they make the part its record says", () => {
    expect(checkHandedPart(record, segmentsOf(record, [SEGMENT_BYTES, SEGMENT_BYTES, 16_000]))).toBeUndefined();
  });

  test("are refused when they don't: a length that doesn't match the record, a missing, misplaced or foreign segment, a short middle one", () => {
    expect(checkHandedPart(record, segmentsOf(record, [SEGMENT_BYTES, SEGMENT_BYTES, 16_002]))).toBe("length");
    expect(checkHandedPart({ ...record, lengthMs: 12_000 }, segmentsOf(record, [SEGMENT_BYTES, SEGMENT_BYTES, 16_000]))).toBe("length");
    expect(checkHandedPart(record, segmentsOf(record, [SEGMENT_BYTES, SEGMENT_BYTES]))).toBe("count");
    const swapped = segmentsOf(record, [SEGMENT_BYTES, SEGMENT_BYTES, 16_000]).map((segment, index) => ({ ...segment, index: [1, 0, 2][index] ?? 0 }));
    expect(checkHandedPart(record, swapped)).toBe("order");
    const foreign = segmentsOf(record, [SEGMENT_BYTES, SEGMENT_BYTES, 16_000]).map((segment, index) => (index === 1 ? { ...segment, part: "other" } : segment));
    expect(checkHandedPart(record, foreign)).toBe("part");
    expect(checkHandedPart(record, segmentsOf(record, [SEGMENT_BYTES, 40_000, 56_000]))).toBe("size");
    expect(checkHandedPart(record, segmentsOf(record, [SEGMENT_BYTES, SEGMENT_BYTES, 15_999]))).toBe("size");
  });
});

describe("an opened part", () => {
  const id = new Uint8Array(16).fill(9);
  const place = { id: encodeBase64url(id), lengthMs: 5500 };

  test("matches the record when its id and its audio's length are the record's", () => {
    expect(checkOpenedPart(place, { part: id, audio: new Uint8Array(88_000), segments: 2 })).toBeUndefined();
  });

  test("is refused with another id, audio of another length, or segments that length doesn't take", () => {
    expect(checkOpenedPart(place, { part: new Uint8Array(16).fill(8), audio: new Uint8Array(88_000), segments: 2 })).toBe("id");
    expect(checkOpenedPart(place, { part: id, audio: new Uint8Array(80_000), segments: 1 })).toBe("length");
    expect(checkOpenedPart(place, { part: id, audio: new Uint8Array(88_001), segments: 2 })).toBe("length");
    expect(checkOpenedPart(place, { part: id, audio: new Uint8Array(88_000), segments: 3 })).toBe("length");
  });
});

describe("a part's bytes", () => {
  test("are its header and then its segments, nothing between", () => {
    expect(partBytes(Uint8Array.of(1, 2), [Uint8Array.of(3), Uint8Array.of(4, 5)])).toEqual(Uint8Array.of(1, 2, 3, 4, 5));
    expect(partBytes(Uint8Array.of(1), [])).toEqual(Uint8Array.of(1));
  });
});

describe("an account slot", () => {
  test("carries the Sylo's name both ways in the token's alphabet", () => {
    const name = `${"a".repeat(43)}.main`;
    const slot = slotOfSylo(name);
    expect(slot).toMatch(/^[A-Za-z0-9_-]{1,128}$/u);
    expect(syloOfSlot(slot)).toBe(name);
    expect(syloOfSlot(slotOfSylo("dev-user-7"))).toBe("dev-user-7");
  });

  test("refuses names no Sylo has and slots no Sylo's name makes", () => {
    expect(() => slotOfSylo("")).toThrow();
    expect(() => slotOfSylo("x".repeat(97))).toThrow();
    expect(syloOfSlot("")).toBeUndefined();
    expect(syloOfSlot("!!")).toBeUndefined();
    expect(syloOfSlot(encodeBase64url(Uint8Array.of(0xff, 0xfe)))).toBeUndefined();
  });
});
