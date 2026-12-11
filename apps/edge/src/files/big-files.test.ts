// A Drive file past 10 MiB (capability `drive_big_files`): uploaded under a credit window that is enforced before the queue, acked by piece, read by piece, never opened whole.
import { createHash } from "node:crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { FILE_PART_BYTES, FILE_PIECE_BYTES, type FilePutFrame, MAX_DRIVE_FILE_BYTES, MAX_FILE_BYTES, UPLOAD_ADMIT_BYTES } from "@sylo/protocol/client/files";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { encodeFileRecord, fileContext } from "./file-record.ts";
import { FilesDesk } from "./files-desk.ts";
import { inWorld, type World } from "./test-files-world.ts";

const MIB = FILE_PIECE_BYTES;
const digestOf = (bytes: Uint8Array): string => encodeBase64url(new Uint8Array(createHash("sha256").update(bytes).digest()));

/** Bytes that differ from piece to piece, cheaply. */
function patterned(size: number): Uint8Array {
  const out = new Uint8Array(size);
  for (let at = 0; at < size; at++) {
    out[at] = (at * 31 + (at >> 16) * 7) & 0xff;
  }
  return out;
}

type Where = "first" | "last";

/** The parts of an upload, with the SHA-256 on part 1 or on the last part. */
function* parts(opId: string, bytes: Uint8Array, where: Where = "first", extra: Partial<FilePutFrame> = {}): Generator<FilePutFrame> {
  const count = Math.max(1, Math.ceil(bytes.length / FILE_PART_BYTES));
  const digest = digestOf(bytes);
  for (let index = 0; index < count; index++) {
    const part = index + 1;
    const data = encodeBase64url(bytes.subarray(index * FILE_PART_BYTES, part * FILE_PART_BYTES));
    const head = part === 1 ? { total: bytes.length, name: "big.bin", ...extra } : {};
    const sha = (where === "first" && part === 1) || (where === "last" && part === count) ? { sha256: digest } : {};
    yield { type: "file_put", opId, part, parts: count, data, ...head, ...sha } as FilePutFrame;
  }
}

const resultOf = (world: World, opId: string) => world.sent.filter((frame) => frame.type === "files_result" && frame.opId === opId).at(-1);
const acks = (world: World, opId: string) => world.sent.filter((frame) => frame.type === "file_put_ack" && frame.opId === opId);

/** Each frame is admitted, then taken, as the object does for a device that waits on its acks. */
async function upload(world: World, frames: Iterable<FilePutFrame>): Promise<void> {
  for (const frame of frames) {
    if (world.desk.admit(world.socket, frame)) {
      await world.desk.put(world.socket, frame);
    }
  }
}

function bodyOf(frames: readonly ServerFrame[]): { bytes: Uint8Array; parts: number[]; total: number | undefined; codes: string[] } {
  const bodies = frames.filter((frame) => frame.type === "file_body");
  const chunks = bodies.flatMap((frame) => (frame.data === undefined ? [] : [decodeBase64url(frame.data) as Uint8Array]));
  const bytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return {
    bytes,
    parts: bodies.flatMap((frame) => (frame.part === undefined ? [] : [frame.part])),
    total: bodies.find((frame) => frame.parts !== undefined)?.parts,
    codes: bodies.flatMap((frame) => (frame.code === undefined ? [] : [frame.code])),
  };
}

async function ranged(world: World, id: string, from: number, count: number): Promise<ReturnType<typeof bodyOf>> {
  const before = world.sent.length;
  await world.desk.get(world.socket, { type: "file_get", requestId: `r-${from}-${count}`, id, pieces: { from, count } });
  return bodyOf(world.sent.slice(before));
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

describe("big files: upload", () => {
  it("big.window: a device that ignores its acks is ended busy with at most the window admitted, and its pieces are deleted", async () => {
    await inWorld(
      async (world) => {
        const body = patterned(16 * MIB);
        const frames = [...parts("flood", body)];
        // a first piece is taken, as a device that went on sending would have had it
        await upload(world, frames.slice(0, 20));
        expect(acks(world, "flood")).toHaveLength(1);
        expect(world.backend.blobs.size).toBe(1);
        let dropped = 0;
        for (const frame of frames.slice(20)) {
          if (!world.desk.admit(world.socket, frame)) {
            dropped += 1;
          }
        }
        await settle();
        // 20 parts were taken and stored a piece of; 8 MiB more fit the window and the rest of the 256 parts were dropped unqueued
        expect(dropped).toBe(frames.length - 20 - (UPLOAD_ADMIT_BYTES + MIB - 20 * FILE_PART_BYTES) / FILE_PART_BYTES);
        expect(world.desk.uploadPeakAdmitted).toBeLessThanOrEqual(UPLOAD_ADMIT_BYTES);
        expect(world.sent.filter((frame) => frame.type === "files_result" && frame.opId === "flood")).toEqual([
          { type: "files_result", opId: "flood", outcome: "refused", code: "busy" },
        ]);
        expect(world.backend.blobs.size).toBe(0);
        expect(world.rows.all()).toHaveLength(0);
        // what was already queued is let go with no second answer
        await world.desk.put(world.socket, frames[20] as FilePutFrame);
        expect(world.sent.filter((frame) => frame.type === "files_result" && frame.opId === "flood")).toHaveLength(1);
      },
      { folders: true, big: true },
    );
  });

  it("big.window: a device that waits for its acks is never ended, whatever the size", async () => {
    await inWorld(
      async (world) => {
        const body = patterned(12 * MIB + 5);
        await upload(world, parts("ok", body));
        expect(resultOf(world, "ok")).toMatchObject({ outcome: "done" });
        expect(world.desk.uploadPeakAdmitted).toBeLessThanOrEqual(UPLOAD_ADMIT_BYTES);
      },
      { folders: true, big: true },
    );
  }, 25_000);

  it("big.peak: a 32 MiB upload never holds more than a piece and a part, acks every piece, and its record names 32 pieces", async () => {
    await inWorld(
      async (world) => {
        const body = patterned(32 * MIB);
        await upload(world, parts("peak", body, "last"));
        const done = resultOf(world, "peak");
        expect(done).toMatchObject({ outcome: "done" });
        expect(world.desk.uploadPeakHeld).toBeLessThanOrEqual(MIB + FILE_PART_BYTES);
        const told = acks(world, "peak");
        expect(told).toHaveLength(32);
        expect(told.at(-1)).toMatchObject({ stored: 32 * MIB });
        const ref = world.broadcast.flatMap((frame) => (frame.type === "file" ? [frame.file] : [])).at(-1);
        expect(ref).toMatchObject({ size: 32 * MIB, sha256: digestOf(body) });
        const id = done?.type === "files_result" ? (done.id as string) : "";
        expect(digestOf((await ranged(world, id, 31, 1)).bytes)).toBe(digestOf(body.subarray(31 * MIB)));
        expect((await ranged(world, id, 32, 1)).codes).toEqual(["unavailable"]);
      },
      { folders: true, big: true },
    );
  }, 25_000);

  it("big.sha-last: a SHA-256 on the last part is the one checked, and a wrong one deletes the pieces", async () => {
    await inWorld(
      async (world) => {
        const body = patterned(3 * MIB + 1);
        await upload(world, parts("last-ok", body, "last"));
        expect(resultOf(world, "last-ok")).toMatchObject({ outcome: "done" });
        const wrong = [...parts("last-bad", body, "last")];
        (wrong.at(-1) as { sha256?: string }).sha256 = digestOf(patterned(5));
        await upload(world, wrong);
        expect(resultOf(world, "last-bad")).toMatchObject({ outcome: "refused", code: "unavailable" });
        const none = [...parts("none", body, "first")].map((frame) =>
          frame.part === 1 ? ({ ...frame, sha256: undefined } as unknown as FilePutFrame) : frame,
        );
        await upload(world, none);
        expect(resultOf(world, "none")).toMatchObject({ outcome: "refused" });
        expect(world.rows.all()).toHaveLength(1);
        expect(world.backend.blobs.size).toBe(4);
      },
      { folders: true, big: true },
    );
  }, 25_000);

  it("big.cap: the ceiling is 5 GiB and a file past 10 MiB needs the capability, each refused before room is asked", async () => {
    await inWorld(
      async (world) => {
        const head = (opId: string, total: number, extra: Partial<FilePutFrame> = {}) =>
          ({
            type: "file_put",
            opId,
            part: 1,
            parts: Math.ceil(total / FILE_PART_BYTES),
            data: "AA",
            total,
            name: "x.bin",
            sha256: digestOf(new Uint8Array(1)),
            ...extra,
          }) as FilePutFrame;
        await world.desk.put(world.socket, head("over", MAX_DRIVE_FILE_BYTES + 1));
        expect(resultOf(world, "over")).toMatchObject({ outcome: "refused", code: "invalid" });
        expect(world.backend.blobs.size).toBe(0);
        world.bigPeer = false;
        await world.desk.put(world.socket, head("without", MAX_FILE_BYTES + 1));
        expect(resultOf(world, "without")).toMatchObject({ outcome: "refused", code: "invalid" });
      },
      { folders: true, big: true },
    );
  });
});

describe("big files: read", () => {
  /** A 12 MiB file kept through the real upload path: past what the object opens whole. */
  async function kept(world: World): Promise<{ id: string; body: Uint8Array }> {
    const body = patterned(12 * MIB + 777);
    await upload(world, parts("k", body));
    const done = resultOf(world, "k");
    if (done?.type !== "files_result" || done.id === undefined) {
      throw new Error("not kept");
    }
    return { id: done.id, body };
  }

  it("big.range: pieces {from, count} are exactly those bytes, numbered from 1, one piece held at a time", async () => {
    await inWorld(
      async (world) => {
        const { id, body } = await kept(world);
        const mid = await ranged(world, id, 2, 3);
        expect(digestOf(mid.bytes)).toBe(digestOf(body.subarray(2 * MIB, 5 * MIB)));
        expect(mid.total).toBe(48);
        expect(mid.parts).toEqual(Array.from({ length: 48 }, (_, i) => i + 1));
        const tail = await ranged(world, id, 11, 4);
        expect(digestOf(tail.bytes)).toBe(digestOf(body.subarray(11 * MIB)));
        expect(tail.total).toBe(Math.ceil((MIB + 777) / FILE_PART_BYTES) + 0);
        expect(world.desk.fetchPeakHeld).toBeLessThan(5 * MIB);
        expect(world.desk.fetchPeakHeld).toBeLessThanOrEqual(MIB);
        const past = await ranged(world, id, 13, 1);
        expect(past.codes).toEqual(["unavailable"]);
      },
      { folders: true, big: true },
    );
  }, 25_000);

  it("big.whole-bound: a whole file_get and a command's read of a file past 10 MiB are refused with no blob fetched", async () => {
    await inWorld(
      async (world) => {
        const { id } = await kept(world);
        const reads: string[] = [];
        const get = world.host.backend.getBlob;
        const desk = new FilesDesk({
          ...world.host,
          backend: {
            ...world.host.backend,
            getBlob: (...args: Parameters<typeof get>) => {
              reads.push(String(args[1]));
              return get(...args);
            },
          },
        });
        const before = world.sent.length;
        await desk.get(world.socket, { type: "file_get", requestId: "whole", id });
        expect(bodyOf(world.sent.slice(before)).codes).toEqual(["unavailable"]);
        const files = desk.filesFor({ key: "run:read", owners: () => true, attached: () => true } as never);
        await expect(files.open(id)).rejects.toMatchObject({ error: { code: "limit_reached" } });
        expect(reads).toEqual([]);
      },
      { folders: true, big: true },
    );
  }, 25_000);

  it("big.old-list: a connection without the capability is never listed a file past 10 MiB", async () => {
    await inWorld(
      async (world) => {
        const { id } = await kept(world);
        const small = new Uint8Array(100).fill(7);
        await upload(world, parts("small", small));
        const listed = async (): Promise<number[]> => {
          const before = world.sent.length;
          await world.desk.list(world.socket, { type: "files_list", requestId: `l${before}` });
          const page = world.sent.slice(before).find((frame) => frame.type === "files_page");
          return page?.type === "files_page" ? page.files.map((file) => file.size).sort((a, b) => a - b) : [];
        };
        expect(await listed()).toEqual([100, 12 * MIB + 777]);
        world.bigPeer = false;
        expect(await listed()).toEqual([100]);
        expect(id).toBeTruthy();
      },
      { folders: true, big: true },
    );
  }, 25_000);

  it("big.unknown-op: a later part of an upload nothing knows is dropped before the queue", async () => {
    await inWorld(
      async (world) => {
        const frame = { type: "file_put", opId: "ghost", part: 2, parts: 3, data: "AA" } as FilePutFrame;
        expect(world.desk.admit(world.socket, frame)).toBe(false);
      },
      { folders: true, big: true },
    );
  });

  it("big.old-client: a connection without the capability cannot read by piece", async () => {
    await inWorld(
      async (world) => {
        const { id } = await kept(world);
        world.bigPeer = false;
        const refused = await ranged(world, id, 0, 1);
        expect(refused.codes).toEqual(["unavailable"]);
        expect(refused.bytes.length).toBe(0);
      },
      { folders: true, big: true },
    );
  });
});

describe("big files: delete", () => {
  it("big.delete: a 600-piece file's blobs go in batches of at most 500, the alarm finishing the rest", async () => {
    await inWorld(
      async (world) => {
        const ids = Array.from({ length: 600 }, (_, i) =>
          encodeBase64url(new Uint8Array(16).map((_byte, at) => (at < 2 ? (i >> (8 * at)) & 0xff : 7))).padEnd(22, "A"),
        );
        const id = `f${"d".repeat(21)}`;
        const record = {
          v: 2 as const,
          name: "huge.bin",
          media: "application/octet-stream",
          size: 600 * MIB,
          sha256: encodeBase64url(new Uint8Array(32)),
          changed: 1,
          source: { kind: "device" as const },
          at: 1,
          pieces: ids,
        };
        world.rows.putStored(
          { id, at: 1, bytes: record.size, sealed: world.keys.seal(fileContext(id, 1), encodeFileRecord(record)), work: "upload:x", class: "files" },
          ids,
        );
        world.rows.workEnded("upload:x");
        world.rows.synced(id, 1);
        const perEvent: number[] = [];
        let count = 0;
        const deleteBlob = world.host.backend.deleteBlob;
        const desk = new FilesDesk({
          ...world.host,
          backend: {
            ...world.host.backend,
            deleteBlob: (...args: Parameters<typeof deleteBlob>) => {
              count += 1;
              return deleteBlob(...args);
            },
          },
        });
        await desk.remove(world.socket, { type: "file_delete", opId: "del", id });
        perEvent.push(count);
        expect(perEvent[0]).toBeLessThanOrEqual(500);
        expect(world.woken.length).toBeGreaterThan(0);
        count = 0;
        await desk.sweepBlobs();
        perEvent.push(count);
        expect(perEvent[1]).toBeLessThanOrEqual(500);
        expect((perEvent[0] as number) + (perEvent[1] as number)).toBe(600);
        expect(world.rows.orphans(Date.now() + 10 ** 9, "files", 1000)).toEqual([]);
      },
      { folders: true, big: true },
    );
  });
});
