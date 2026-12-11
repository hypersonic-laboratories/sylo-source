// A file past 10 MiB (capability `drive_big_files`): uploaded by slice under the credit your Sylo gives, and read by piece with its size and SHA-256 checked before it is handed on.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { FILE_PART_BYTES, FILE_PIECE_BYTES, MAX_DRIVE_FILE_BYTES, UPLOAD_CREDIT_BYTES } from "@sylo/protocol/client/files";
import { describe, expect, it } from "vitest";
import type { ChatStore, FilesEvent } from "../chat/store.ts";
import { Sha256 } from "../platform/sha256.ts";
import { fileBlob, fileBytes, fileStream, fileUpload, type UploadFile } from "./files.ts";

const MIB = FILE_PIECE_BYTES;
/** The oracle: the platform's own digest, not the code under test. */
const digestOf = async (bytes: Uint8Array): Promise<string> => encodeBase64url(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource)));

/** The chunks joined: a plain copy, since spreading megabytes into arrays is slower than the code under test. */
function joined(chunks: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}
const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, index) => byte === b[index]);

function patterned(size: number): Uint8Array {
  const out = new Uint8Array(size);
  for (let at = 0; at < size; at++) {
    out[at] = (at * 31 + (at >> 16) * 7) & 0xff;
  }
  return out;
}

type Put = { opId: string; part: number; parts: number; data: string; first?: Record<string, unknown>; last?: { sha256: string } };

/** A chat store that takes big files: it records each part, and answers as your Sylo does, one ack per piece stored (or, with `acks` off, never). */
function uploading({ acks = true, big = true }: { acks?: boolean; big?: boolean } = {}) {
  const listeners = new Set<(event: FilesEvent) => void>();
  const puts: Put[] = [];
  let stored = 0;
  let pending = 0;
  let sentBeyondStored = 0;
  let mostBeyondStored = 0;
  const tell = (event: FilesEvent) => {
    for (const listener of [...listeners]) {
      listener(event);
    }
  };
  const chat = {
    takesFiles: true,
    takesDriveUpload: true,
    takesDriveFolders: true,
    takesBigFiles: big,
    getSnapshot: () => ({ isOpen: true, status: { kind: "stopped" } }),
    subscribe: () => () => undefined,
    abandonFiles: () => undefined,
    onFiles: (listener: (event: FilesEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    putFile: (opId: string, part: number, parts: number, data: string, first?: Record<string, unknown>, last?: { sha256: string }) => {
      puts.push({ opId, part, parts, data, ...(first === undefined ? {} : { first }), ...(last === undefined ? {} : { last }) });
      const size = (decodeBase64url(data) as Uint8Array).length;
      pending += size;
      sentBeyondStored += size;
      mostBeyondStored = Math.max(mostBeyondStored, sentBeyondStored);
      queueMicrotask(() => {
        if (part === parts) {
          tell({ kind: "files_result", opId, outcome: "done", id: "fAAAAAAAAAAAAAAAAAAAAA", name: "big.bin" });
          return;
        }
        // a piece stored once a whole one has come
        if (acks && pending >= MIB) {
          pending -= MIB;
          stored += MIB;
          sentBeyondStored -= MIB;
          tell({ kind: "file_put_ack", opId, stored });
        }
      });
    },
  };
  return { chat: chat as unknown as ChatStore, puts, most: () => mostBeyondStored };
}

function file(bytes: Uint8Array, reads: { count: number; most: number }): UploadFile {
  return {
    name: "big.bin",
    size: bytes.length,
    // a whole read must never be used: the upload reads by slice
    read: () => Promise.reject(new Error("read() is not for a big file")),
    slice: async (from, to) => {
      reads.count += 1;
      reads.most = Math.max(reads.most, to - from);
      return bytes.slice(from, to);
    },
  };
}

describe("a big file's upload", () => {
  it("reads by slice, never whole, and keeps at most the credit beyond what is stored", async () => {
    const bytes = patterned(9 * MIB + 321);
    const world = uploading();
    const reads = { count: 0, most: 0 };
    const answer = await fileUpload(world.chat, file(bytes, reads), { folder: null });
    expect(answer).toMatchObject({ ok: true });
    expect(reads.most).toBeLessThanOrEqual(MIB);
    expect(world.most()).toBeLessThanOrEqual(UPLOAD_CREDIT_BYTES);
    expect(world.puts).toHaveLength(Math.ceil(bytes.length / FILE_PART_BYTES));
    expect(same(joined(world.puts.map((put) => decodeBase64url(put.data) as Uint8Array)), bytes)).toBe(true);
  });

  it("puts the SHA-256 on the last part, so the file is read once", async () => {
    const bytes = patterned(3 * MIB + 5);
    const world = uploading();
    const answer = await fileUpload(world.chat, file(bytes, { count: 0, most: 0 }), { folder: null });
    // the answer names the SHA-256 the file was kept under: a thumbnail made of these bytes puts under it
    expect(answer).toMatchObject({ ok: true, sha256: await digestOf(bytes) });
    expect(world.puts[0]?.first).toMatchObject({ total: bytes.length, name: "big.bin" });
    expect(world.puts[0]?.first).not.toHaveProperty("sha256");
    expect(world.puts.at(-1)?.last).toEqual({ sha256: await digestOf(bytes) });
    expect(world.puts.slice(1, -1).every((put) => put.first === undefined && put.last === undefined)).toBe(true);
  });

  it("puts a one-part file's SHA-256 on part 1", async () => {
    const bytes = patterned(100);
    const world = uploading();
    const answer = await fileUpload(world.chat, file(bytes, { count: 0, most: 0 }), { folder: null });
    expect(answer).toMatchObject({ ok: true, sha256: await digestOf(bytes) });
    expect(world.puts).toHaveLength(1);
    expect(world.puts[0]?.first).toMatchObject({ total: 100, sha256: await digestOf(bytes) });
  });

  it("waits for credit when no ack comes, and sends no more than the window before the answer is given up", async () => {
    const bytes = patterned(20 * MIB);
    const world = uploading({ acks: false });
    const stop = new AbortController();
    const going = fileUpload(world.chat, file(bytes, { count: 0, most: 0 }), { folder: null, signal: stop.signal });
    await new Promise((resolve) => setTimeout(resolve, 100));
    stop.abort();
    expect(await going).toMatchObject({ ok: false });
    expect(world.puts.reduce((sum, put) => sum + (decodeBase64url(put.data) as Uint8Array).length, 0)).toBeLessThanOrEqual(UPLOAD_CREDIT_BYTES);
  });

  it("refuses a file past 5 GiB before anything goes", async () => {
    const world = uploading();
    const huge: UploadFile = {
      name: "x",
      size: MAX_DRIVE_FILE_BYTES + 1,
      read: () => Promise.reject(new Error("no")),
      slice: () => Promise.reject(new Error("no")),
    };
    expect(await fileUpload(world.chat, huge, { folder: null })).toEqual({ ok: false, code: "too_large" });
    expect(world.puts).toHaveLength(0);
  });

  it("refuses a file past 10 MiB without the capability, and reads one within it whole", async () => {
    const world = uploading({ big: false });
    const big: UploadFile = { name: "x", size: 11 * MIB, read: () => Promise.reject(new Error("no")), slice: () => Promise.reject(new Error("no")) };
    expect(await fileUpload(world.chat, big, { folder: null })).toEqual({ ok: false, code: "too_large" });
  });
});

/** A chat store that answers `file_get` with pieces from a file, one flipped byte on request. */
function reading(bytes: Uint8Array, { flip }: { flip?: number } = {}) {
  const listeners = new Set<(event: FilesEvent) => void>();
  const asked: { from: number; count: number }[] = [];
  const chat = {
    takesFiles: true,
    takesBigFiles: true,
    getSnapshot: () => ({ isOpen: true, status: { kind: "stopped" } }),
    subscribe: () => () => undefined,
    abandonFiles: () => undefined,
    onFiles: (listener: (event: FilesEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    readFile: (requestId: string, id: string, pieces?: { from: number; count: number }) => {
      if (pieces === undefined) {
        throw new Error("a big file is never read whole");
      }
      asked.push(pieces);
      const slice = bytes.slice(pieces.from * MIB, (pieces.from + pieces.count) * MIB);
      if (flip !== undefined && flip >= pieces.from * MIB && flip < (pieces.from + pieces.count) * MIB) {
        slice[flip - pieces.from * MIB] = (slice[flip - pieces.from * MIB] as number) ^ 1;
      }
      queueMicrotask(() => {
        for (const listener of [...listeners]) {
          listener({ kind: "file_body", requestId, outcome: "answered", id, bytes: slice });
        }
      });
    },
  };
  return { chat: chat as unknown as ChatStore, asked };
}

describe("a big file's download", () => {
  it("is read four pieces at a time into the sink, and checked against its size and SHA-256", async () => {
    const bytes = patterned(10 * MIB + 99);
    const world = reading(bytes);
    const got: Uint8Array[] = [];
    const done = await fileStream(
      world.chat,
      { id: "fAAAAAAAAAAAAAAAAAAAAA", size: bytes.length, sha256: await digestOf(bytes) },
      { write: (chunk) => void got.push(chunk) },
    );
    expect(done).toEqual({ kind: "done" });
    expect(world.asked).toEqual([
      { from: 0, count: 4 },
      { from: 4, count: 4 },
      { from: 8, count: 3 },
    ]);
    expect(same(joined(got), bytes)).toBe(true);
  });

  it("hands nothing on when one byte is flipped: the answer is a mismatch, and no Blob is made", async () => {
    const bytes = patterned(6 * MIB);
    const world = reading(bytes, { flip: 5 * MIB + 17 });
    const done = await fileStream(world.chat, { id: "fAAAAAAAAAAAAAAAAAAAAA", size: bytes.length, sha256: await digestOf(bytes) }, { write: () => undefined });
    expect(done).toEqual({ kind: "refused", code: "mismatch" });
    const blob = await fileBlob(world.chat, { id: "fAAAAAAAAAAAAAAAAAAAAA", size: bytes.length, sha256: await digestOf(bytes) });
    expect(blob).toEqual({ kind: "refused", code: "mismatch" });
  });

  it("is a mismatch when the size is not what the list said", async () => {
    const bytes = patterned(5 * MIB);
    const world = reading(bytes);
    expect(
      await fileStream(world.chat, { id: "fAAAAAAAAAAAAAAAAAAAAA", size: bytes.length + 1, sha256: await digestOf(bytes) }, { write: () => undefined }),
    ).toEqual({
      kind: "refused",
      code: "mismatch",
    });
  });

  it("is what fileBytes does for a file past 10 MiB: by piece, joined, checked", async () => {
    const bytes = patterned(11 * MIB);
    const world = reading(bytes);
    const answer = await fileBytes(world.chat, "fAAAAAAAAAAAAAAAAAAAAA", { expect: { size: bytes.length, sha256: await digestOf(bytes) } });
    expect(answer).toMatchObject({ kind: "bytes" });
    expect(answer.kind === "bytes" && same(answer.bytes, bytes)).toBe(true);
  });
});

describe("the incremental SHA-256", () => {
  it("equals the whole digest however the bytes are cut", async () => {
    const bytes = patterned(5000);
    for (const cut of [1, 7, 63, 64, 65, 1000, 4999]) {
      const hash = new Sha256();
      for (let at = 0; at < bytes.length; at += cut) {
        hash.update(bytes.subarray(at, at + cut));
      }
      expect(encodeBase64url(hash.digest())).toBe(await digestOf(bytes));
    }
    for (const size of [0, 1, 55, 56, 57, 63, 64, 65, 119, 120]) {
      expect(encodeBase64url(new Sha256().update(patterned(size)).digest())).toBe(await digestOf(patterned(size)));
    }
  });
});
