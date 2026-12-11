// A big upload that does not finish (capability `drive_big_files`): the pieces it stored are deleted when it stalls or its connection closes.
import { createHash } from "node:crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { FILE_PART_BYTES, FILE_PIECE_BYTES, type FilePutFrame } from "@sylo/protocol/client/files";
import { describe, expect, it } from "vitest";
import { FilesDesk } from "./files-desk.ts";
import { inWorld } from "./test-files-world.ts";

const MIB = FILE_PIECE_BYTES;

function patterned(size: number): Uint8Array {
  const out = new Uint8Array(size);
  for (let at = 0; at < size; at++) {
    out[at] = (at * 31 + (at >> 16) * 7) & 0xff;
  }
  return out;
}

/** The first `count` parts of an upload of `bytes`, the SHA-256 on part 1. */
function firstParts(opId: string, bytes: Uint8Array, count: number): FilePutFrame[] {
  const all = Math.ceil(bytes.length / FILE_PART_BYTES);
  const sha256 = encodeBase64url(new Uint8Array(createHash("sha256").update(bytes).digest()));
  return Array.from({ length: count }, (_, index) => {
    const part = index + 1;
    const head = part === 1 ? { total: bytes.length, name: "big.bin", sha256 } : {};
    return {
      type: "file_put",
      opId,
      part,
      parts: all,
      data: encodeBase64url(bytes.subarray(index * FILE_PART_BYTES, part * FILE_PART_BYTES)),
      ...head,
    } as FilePutFrame;
  });
}

describe("big files: an upload that does not finish leaves no piece behind", () => {
  it("one that stalls after four pieces is let go, its pieces deleted and its device told", async () => {
    await inWorld(
      async (world) => {
        const desk = new FilesDesk({ ...world.host, uploadIdleMs: 30 });
        for (const frame of firstParts("stalled", patterned(10 * MIB), 64)) {
          await desk.put(world.socket, frame);
        }
        expect(world.backend.blobs.size).toBe(4);
        await new Promise((resolve) => setTimeout(resolve, 150));
        expect(world.sent.filter((frame) => frame.type === "files_result" && frame.opId === "stalled")).toEqual([
          { type: "files_result", opId: "stalled", outcome: "refused", code: "unavailable" },
        ]);
        expect(world.backend.blobs.size).toBe(0);
        expect(world.rows.all()).toHaveLength(0);
      },
      { folders: true, big: true },
    );
  });

  it("one whose connection closes after four pieces has its pieces deleted", async () => {
    await inWorld(
      async (world) => {
        for (const frame of firstParts("closed", patterned(10 * MIB), 64)) {
          await world.desk.put(world.socket, frame);
        }
        expect(world.backend.blobs.size).toBe(4);
        await world.desk.closed(world.socket);
        expect(world.backend.blobs.size).toBe(0);
        expect(world.rows.all()).toHaveLength(0);
      },
      { folders: true, big: true },
    );
  });
});
