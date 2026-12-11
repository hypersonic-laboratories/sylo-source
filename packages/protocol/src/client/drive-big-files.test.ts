// Capability `drive_big_files`: a Drive file up to 5 GiB, uploaded under a per-piece credit and read by piece. Every new member goes only to a connection that said it.
import { describe, expect, it } from "vitest";
import { ADVERTISED_CAPS, CAPS } from "./caps.ts";
import { encodeServerFrame, receiveClientFrame } from "./codec.ts";
import {
  FILE_PART_BYTES,
  fileGetFrameSchema,
  filePutAckFrameSchema,
  filePutFrameSchema,
  fileRecordSchema,
  MAX_DRIVE_FILE_BYTES,
  MAX_DRIVE_PARTS,
  MAX_DRIVE_PIECES,
  MAX_FILE_BYTES,
  MAX_GET_PIECES,
} from "./files.ts";
import { CAP_LOWERINGS, forCaps, PROTOCOL_MINOR, type ServerFrame } from "./frames.ts";

const open = (caps: string[]) => ({ role: "client", minor: PROTOCOL_MINOR, caps: new Set(caps) }) as const;
const ID = "fAAAAAAAAAAAAAAAAAAAAA";
const SHA = "A".repeat(43);
const wire = (frame: object): string => JSON.stringify({ v: 1, ...frame });
const big = {
  type: "file_put",
  opId: "u-1",
  part: 1,
  parts: Math.ceil((MAX_FILE_BYTES + 1) / FILE_PART_BYTES),
  data: "aGk",
  total: MAX_FILE_BYTES + 1,
  sha256: SHA,
  name: "big.bin",
};
const FILE = {
  id: ID,
  name: "big.bin",
  media: "application/octet-stream",
  size: 20_000_000,
  sha256: SHA,
  source: { kind: "device" },
  at: "2026-12-01T00:00:00.000Z",
  waiting: false,
  words: false,
};

describe("capability drive_big_files", () => {
  it("is a named capability with no minor, advertised, with a lowering", () => {
    expect(CAPS.drive_big_files).not.toHaveProperty("minor");
    expect(ADVERTISED_CAPS).toContain("drive_big_files");
    expect(CAP_LOWERINGS.some(([cap]) => cap === "drive_big_files")).toBe(true);
  });

  it("takes a file past 10 MiB, parts past 160 and a SHA-256 on a later part only from a connection that said it", () => {
    const caps = ["drive_folders"];
    expect(receiveClientFrame("open", wire(big), open(caps))).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", wire(big), open([...caps, "drive_big_files"]))).toMatchObject({ ok: true });
    const last = { type: "file_put", opId: "u-1", part: 161, parts: 161, data: "aGk", sha256: SHA };
    expect(receiveClientFrame("open", wire(last), open(caps))).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", wire(last), open([...caps, "drive_big_files"]))).toMatchObject({ ok: true });
    // a file within 10 MiB is as it was
    const small = { ...big, total: 2, parts: 1 };
    expect(receiveClientFrame("open", wire(small), open(caps))).toMatchObject({ ok: true });
  });

  it("bounds the upload at 5 GiB and its parts at 81920", () => {
    const head = { ...big, total: MAX_DRIVE_FILE_BYTES, parts: MAX_DRIVE_PARTS };
    expect(filePutFrameSchema.safeParse(head).success).toBe(true);
    expect(filePutFrameSchema.safeParse({ ...head, total: MAX_DRIVE_FILE_BYTES + 1, parts: MAX_DRIVE_PARTS + 1 }).success).toBe(false);
    expect(MAX_DRIVE_PIECES).toBe(5120);
  });

  it("puts the SHA-256 on part 1 or on the last part, and a later non-last part carries none", () => {
    const parts = 3;
    const { sha256: _kept, ...first } = { ...big, total: FILE_PART_BYTES * 2 + 1, parts };
    expect(filePutFrameSchema.safeParse(first).success).toBe(true);
    expect(filePutFrameSchema.safeParse({ type: "file_put", opId: "u", part: 3, parts, data: "aGk", sha256: SHA }).success).toBe(true);
    expect(filePutFrameSchema.safeParse({ type: "file_put", opId: "u", part: 2, parts, data: "aGk", sha256: SHA }).success).toBe(false);
    const { sha256: _dropped, ...single } = { ...big, total: 2, parts: 1 };
    expect(filePutFrameSchema.safeParse(single).success).toBe(false);
  });

  it("reads by piece, one to four, only from a connection that said it", () => {
    const get = { type: "file_get", requestId: "r-1", id: ID, pieces: { from: 3, count: MAX_GET_PIECES } };
    expect(receiveClientFrame("open", wire(get), open([]))).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", wire(get), open(["drive_big_files"]))).toMatchObject({ ok: true });
    expect(fileGetFrameSchema.safeParse({ ...get, pieces: { from: 0, count: MAX_GET_PIECES + 1 } }).success).toBe(false);
    expect(fileGetFrameSchema.safeParse({ ...get, pieces: { from: 0, count: 0 } }).success).toBe(false);
    expect(fileGetFrameSchema.safeParse({ ...get, pieces: { from: MAX_DRIVE_PIECES, count: 1 } }).success).toBe(false);
    expect(receiveClientFrame("open", wire({ type: "file_get", requestId: "r-1", id: ID }), open([]))).toMatchObject({ ok: true });
  });

  it("sends file_put_ack only to a connection that said it", () => {
    const ack: ServerFrame = { type: "file_put_ack", opId: "u-1", stored: 1_048_576 };
    expect(filePutAckFrameSchema.safeParse(ack).success).toBe(true);
    expect(() => encodeServerFrame(ack, { minor: PROTOCOL_MINOR, caps: new Set<string>() })).toThrow();
    expect(JSON.parse(encodeServerFrame(ack, { minor: PROTOCOL_MINOR, caps: new Set(["drive_big_files"]) }))).toMatchObject({
      type: "file_put_ack",
      stored: 1_048_576,
    });
  });

  it("never lists a file past 10 MiB to a connection that did not say it", () => {
    const page: ServerFrame = { type: "files_page", requestId: "p", files: [FILE as never, { ...FILE, id: "fBBBBBBBBBBBBBBBBBBBBB", size: 1000 } as never] };
    const lowered = forCaps(page, new Set()) as typeof page;
    expect(lowered.files.map((file) => file.size)).toEqual([1000]);
    expect(forCaps(page, new Set(["drive_big_files"]))).toBe(page);
    expect(() => encodeServerFrame({ type: "file", file: FILE as never }, { minor: PROTOCOL_MINOR, caps: new Set<string>() })).toThrow();
  });

  it("a record may name 5120 pieces and no more", () => {
    const piece = (i: number) => `${String(i).padStart(22, "A")}`;
    const record = {
      v: 2,
      name: "a",
      media: "text/plain",
      size: MAX_DRIVE_FILE_BYTES,
      sha256: SHA,
      changed: 1,
      source: { kind: "device" },
      at: 1,
      pieces: Array.from({ length: MAX_DRIVE_PIECES }, (_, i) => piece(i)),
    };
    expect(fileRecordSchema.safeParse(record).success).toBe(true);
    expect(fileRecordSchema.safeParse({ ...record, pieces: [...record.pieces, piece(99_999)] }).success).toBe(false);
  });
});
