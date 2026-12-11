// A device adds a file to the Drive (capability `drive_folders`): streamed in parts, kept byte for byte, the record last, the digest checked, an idle upload let go.
import { createHash } from "node:crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { FILE_PART_BYTES, FILE_PIECE_BYTES, type FilePutFrame } from "@sylo/protocol/client/files";
import { describe, expect, it } from "vitest";
import { FilesDesk } from "./files-desk.ts";
import { inWorld, type World } from "./test-files-world.ts";

const digestOf = (bytes: Uint8Array): string => encodeBase64url(new Uint8Array(createHash("sha256").update(bytes).digest()));

function randomBytes(size: number, seed = 1): Uint8Array {
  const out = new Uint8Array(size);
  let state = seed;
  for (let at = 0; at < size; at++) {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    out[at] = state >> 16;
  }
  return out;
}

/** The parts of an upload, as a device sends them. */
function parts(opId: string, bytes: Uint8Array, first: Partial<FilePutFrame> = {}): FilePutFrame[] {
  const count = Math.max(1, Math.ceil(bytes.length / FILE_PART_BYTES));
  return Array.from({ length: count }, (_, index) => {
    const data = encodeBase64url(bytes.subarray(index * FILE_PART_BYTES, (index + 1) * FILE_PART_BYTES));
    return index === 0
      ? ({ type: "file_put", opId, part: 1, parts: count, data, total: bytes.length, sha256: digestOf(bytes), name: "upload.bin", ...first } as FilePutFrame)
      : ({ type: "file_put", opId, part: index + 1, parts: count, data } as FilePutFrame);
  });
}

async function send(world: World, frames: readonly FilePutFrame[]): Promise<void> {
  for (const frame of frames) {
    await world.desk.put(world.socket, frame);
  }
}

const answerOf = (world: World, opId: string) => world.sent.filter((frame) => frame.type === "files_result" && frame.opId === opId).at(-1);

async function fetched(world: World, id: string): Promise<Uint8Array> {
  const before = world.sent.length;
  await world.desk.get(world.socket, { type: "file_get", requestId: `g-${id}`, id });
  const chunks = world.sent
    .slice(before)
    .flatMap((frame) => (frame.type === "file_body" && frame.data !== undefined ? [decodeBase64url(frame.data) as Uint8Array] : []));
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89,
]);
const HEIC = Uint8Array.from([
  0,
  0,
  0,
  24,
  0x66,
  0x74,
  0x79,
  0x70,
  0x68,
  0x65,
  0x69,
  0x63,
  0,
  0,
  0,
  0,
  0x6d,
  0x69,
  0x66,
  0x31,
  0x68,
  0x65,
  0x69,
  0x63,
  ...randomBytes(500),
]);

describe("uploads", () => {
  it("upload.orig-bytes: a HEIC and a PNG come back byte for byte, found from their bytes, as a device's", async () => {
    await inWorld(
      async (world) => {
        await send(world, parts("u1", PNG, { name: "pixel.png" }));
        await send(world, parts("u2", HEIC, { name: "IMG_0001.HEIC", w: 4032, h: 3024, taken: Date.UTC(2026, 5, 1), kind: "photo" }));
        const png = answerOf(world, "u1");
        const heic = answerOf(world, "u2");
        expect(png).toMatchObject({ outcome: "done", name: "pixel.png" });
        expect(heic).toMatchObject({ outcome: "done" });
        const pngId = png?.type === "files_result" ? (png.id as string) : "";
        const heicId = heic?.type === "files_result" ? (heic.id as string) : "";
        expect(await fetched(world, pngId)).toEqual(PNG);
        expect(await fetched(world, heicId)).toEqual(HEIC);
        const refs = world.broadcast.flatMap((frame) => (frame.type === "file" ? [frame.file] : []));
        expect(refs.find((ref) => ref.id === pngId)).toMatchObject({ media: "image/png", source: { kind: "device" } });
        expect(refs.find((ref) => ref.id === heicId)).toMatchObject({
          media: "image/heic",
          source: { kind: "device" },
          w: 4032,
          h: 3024,
          taken: new Date(Date.UTC(2026, 5, 1)).toISOString(),
          device: "dTestDeviceAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        });
      },
      { folders: true },
    );
  });

  it("upload.streams: an 8 MiB upload never holds more than one piece and one part, and the record is written last", async () => {
    await inWorld(
      async (world) => {
        const body = randomBytes(8 * FILE_PIECE_BYTES + 12_345, 7);
        const seenRows: number[] = [];
        const put = world.host.backend.putBlob;
        const host = {
          ...world.host,
          backend: {
            ...world.host.backend,
            putBlob: (...args: Parameters<typeof put>) => {
              seenRows.push(world.rows.all().length);
              return put(...args);
            },
          },
        };
        const desk = new FilesDesk(host);
        for (const frame of parts("big", body, { name: "big.bin" })) {
          await desk.put(world.socket, frame);
        }
        const done = answerOf(world, "big");
        expect(done).toMatchObject({ outcome: "done" });
        expect(desk.uploadPeakHeld).toBeLessThanOrEqual(FILE_PIECE_BYTES + FILE_PART_BYTES);
        expect(seenRows.length).toBe(9);
        expect(seenRows.every((rows) => rows === 0)).toBe(true);
        expect(world.rows.all()).toHaveLength(1);
        const back = await fetched(world, done?.type === "files_result" ? (done.id as string) : "");
        expect(back.length).toBe(body.length);
        expect(digestOf(back)).toBe(digestOf(body));
      },
      { folders: true },
    );
  }, 60_000);

  it("upload.digest: a wrong sha256 deletes the pieces, refuses unavailable and leaves no record", async () => {
    await inWorld(
      async (world) => {
        const body = randomBytes(FILE_PIECE_BYTES + 5000, 3);
        await send(world, parts("bad", body, { sha256: digestOf(randomBytes(10)) }));
        expect(answerOf(world, "bad")).toMatchObject({ outcome: "refused", code: "unavailable" });
        expect(world.rows.all()).toHaveLength(0);
        expect(world.backend.blobs.size).toBe(0);
      },
      { folders: true },
    );
  });

  it("upload.full-first: a full Drive refuses before the first part is taken", async () => {
    await inWorld(
      async (world) => {
        world.backend.usageLimit = 1000;
        const put = world.host.backend.putBlob;
        let puts = 0;
        const desk = new FilesDesk({
          ...world.host,
          backend: {
            ...world.host.backend,
            putBlob: (...args: Parameters<typeof put>) => {
              puts += 1;
              return put(...args);
            },
          },
        });
        const frames = parts("full", randomBytes(3 * FILE_PART_BYTES), { name: "full.bin" });
        await desk.put(world.socket, frames[0] as FilePutFrame);
        expect(answerOf(world, "full")).toMatchObject({ outcome: "refused", code: "full" });
        expect(puts).toBe(0);
      },
      { folders: true },
    );
  });

  it("refuses a fourth open upload as busy, and no key as no_keys", async () => {
    await inWorld(
      async (world) => {
        const two = (opId: string) => parts(opId, randomBytes(2 * FILE_PART_BYTES), { name: `${opId}.bin` });
        for (const opId of ["a", "b", "c"]) {
          await world.desk.put(world.socket, two(opId)[0] as FilePutFrame);
        }
        await world.desk.put(world.socket, two("d")[0] as FilePutFrame);
        expect(answerOf(world, "d")).toMatchObject({ outcome: "refused", code: "busy" });
        await world.desk.closed(world.socket);
        world.granted = false;
        await world.desk.put(world.socket, two("e")[0] as FilePutFrame);
        expect(answerOf(world, "e")).toMatchObject({ outcome: "refused", code: "no_keys" });
      },
      { folders: true },
    );
  });

  it("lets an upload with no part go, deleting its pieces", async () => {
    await inWorld(
      async (world) => {
        const desk = new FilesDesk({ ...world.host, uploadIdleMs: 30 });
        const frames = parts("idle", randomBytes(3 * FILE_PIECE_BYTES, 9), { name: "idle.bin" });
        for (const frame of frames.slice(0, 20)) {
          await desk.put(world.socket, frame);
        }
        expect(world.backend.blobs.size).toBeGreaterThan(0);
        await new Promise((resolve) => setTimeout(resolve, 150));
        expect(answerOf(world, "idle")).toMatchObject({ outcome: "refused", code: "unavailable" });
        expect(world.backend.blobs.size).toBe(0);
        expect(world.rows.all()).toHaveLength(0);
      },
      { folders: true },
    );
  });

  it("answers a repeated part of a finished upload as it was, and puts the file into the named folder with a numbered name", async () => {
    await inWorld(
      async (world) => {
        await world.desk.folderMake(world.socket, { type: "folder_make", opId: "mk", name: "Trips" });
        const made = answerOf(world, "mk");
        const folder = made?.type === "files_result" ? (made.id as string) : "";
        await send(world, parts("p1", PNG, { name: "a.png", folder }));
        await send(world, parts("p2", PNG, { name: "A.PNG", folder }));
        expect(answerOf(world, "p2")).toMatchObject({ outcome: "done", name: "A (2).PNG" });
        const before = world.sent.length;
        await world.desk.put(world.socket, (parts("p1", PNG, { name: "a.png", folder }) as FilePutFrame[])[0] as FilePutFrame);
        expect(world.sent.length).toBe(before + 1);
        expect(world.rows.all()).toHaveLength(2);
        await send(world, parts("p3", PNG, { name: "ghost.png", folder: "dZZZZZZZZZZZZZZZZZZZZZ" }));
        expect(answerOf(world, "p3")).toMatchObject({ outcome: "refused", code: "not_found" });
      },
      { folders: true },
    );
  });

  it("drops out-of-bounds details and keeps none for a file that is no picture", async () => {
    await inWorld(
      async (world) => {
        await send(world, parts("pic", PNG, { name: "p.png", w: 70_000, h: 10, taken: Date.UTC(1980, 0, 1) }));
        await send(world, parts("doc", new TextEncoder().encode("plain words"), { name: "n.txt", w: 10, h: 10, taken: Date.UTC(2026, 0, 1) }));
        const refs = world.broadcast.flatMap((frame) => (frame.type === "file" ? [frame.file] : []));
        const pic = refs.find((ref) => ref.name === "p.png");
        const doc = refs.find((ref) => ref.name === "n.txt");
        expect(pic).not.toHaveProperty("w");
        expect(pic).not.toHaveProperty("taken");
        expect(doc).toMatchObject({ media: "text/plain", words: true });
        expect(doc).not.toHaveProperty("w");
        expect(doc).not.toHaveProperty("taken");
      },
      { folders: true },
    );
  });

  it("upload.cap: a file past 10 MiB is refused before room is asked or a byte is stored", async () => {
    await inWorld(
      async (world) => {
        const frame = parts("big", new Uint8Array(1), { name: "big.bin", total: 10 * 1024 * 1024 + 1 })[0] as FilePutFrame;
        await world.desk.put(world.socket, frame);
        expect(answerOf(world, "big")).toMatchObject({ outcome: "refused", code: "invalid" });
        expect(world.backend.blobs.size).toBe(0);
      },
      { folders: true },
    );
  });

  it("upload.words-bound: words are read from a text file of one piece, and none from one a byte longer", async () => {
    await inWorld(
      async (world) => {
        const text = (size: number) => new TextEncoder().encode("word ".repeat(Math.ceil(size / 5)).slice(0, size));
        await send(world, parts("w1", text(FILE_PIECE_BYTES), { name: "one.txt" }));
        await send(world, parts("w2", text(FILE_PIECE_BYTES + 1), { name: "two.txt" }));
        const refs = world.broadcast.flatMap((frame) => (frame.type === "file" ? [frame.file] : []));
        expect(refs.find((ref) => ref.name === "one.txt")).toMatchObject({ media: "text/plain", words: true });
        expect(refs.find((ref) => ref.name === "two.txt")).toMatchObject({ words: false });
      },
      { folders: true },
    );
  });
});
