// `DiskVolume` over a folder of this machine: the shared conformance suite every volume runs (volume.conformance), with what the folder holds read
// from the disk itself, and what is particular to a folder: a name or a link that would lead out of it, a put seen only once it is whole, two puts
// of a name racing, what a crashed put leaves behind, a disk with no room, and who may read the files.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ByteStream, newObjectName, readAll, streamOf, type Volume, type VolumeResult } from "@sylo/protocol/volume";
import { runVolumeConformance } from "@sylo/vectors/volume-conformance";
import { afterEach, describe, expect, it } from "vitest";
import { diskVolume, isFolder } from "./disk-volume.ts";

/** Every file under a folder, by its path from it, a temporary one too: what a thief of the folder would read. */
function filesUnder(folder: string, prefix = ""): [string, Uint8Array][] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry): [string, Uint8Array][] => {
    const path = join(folder, entry.name);
    return entry.isDirectory() ? filesUnder(path, `${prefix}${entry.name}/`) : [[`${prefix}${entry.name}`, new Uint8Array(readFileSync(path))]];
  });
}

const objectsUnder = (folder: string): [string, Uint8Array][] => filesUnder(folder).filter(([name]) => !name.startsWith(".incoming/"));

runVolumeConformance({
  name: "DiskVolume over a folder",
  async make({ capacity }) {
    const parent = await mkdtemp(join(tmpdir(), "disk-volume-"));
    const folder = join(parent, "blobs");
    await mkdir(folder);
    const used = (): number => objectsUnder(folder).reduce((sum, [, bytes]) => sum + bytes.length, 0);
    return {
      volume: diskVolume({ id: "cloud", folder, ...(capacity === undefined ? {} : { room: { capacity, used } }) }),
      held: async () => new Map(filesUnder(folder)),
      // A disk that is unmounted: the folder's path holds nothing until it is back.
      away: () => rename(folder, join(parent, "aside")),
      back: () => rename(join(parent, "aside"), folder),
      close: () => rm(parent, { recursive: true, force: true, maxRetries: 10 }),
    };
  },
});

const random = (length: number): Uint8Array => new Uint8Array(randomBytes(length));
const sha = (bytes: Uint8Array): Uint8Array => new Uint8Array(createHash("sha256").update(bytes).digest());
const code = (result: VolumeResult<unknown>): string => (result.ok ? "ok" : result.failure.code);

async function bytesAt(volume: Volume, name: string): Promise<Uint8Array | undefined> {
  const got = await volume.get(name);
  return got.ok ? readAll(got.value) : undefined;
}

/** A body that gives its first `at` bytes, then waits: `reached` once the volume asks for more, so the first part is on the disk; `go` or `fail` then. */
function paused(bytes: Uint8Array, at: number): { readonly body: ByteStream; readonly reached: Promise<void>; go(): void; fail(): void } {
  let reach: () => void = () => undefined;
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  let release: (proceed: boolean) => void = () => undefined;
  const gate = new Promise<boolean>((resolve) => {
    release = resolve;
  });
  let pulls = 0;
  // No queue ahead of the reader: each part is asked for only when the volume reads, so `reached` means the first part was written.
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        pulls += 1;
        if (pulls === 1) {
          controller.enqueue(bytes.subarray(0, at));
          return;
        }
        reach();
        if (!(await gate)) {
          controller.error(new Error("the connection was lost"));
          return;
        }
        controller.enqueue(bytes.subarray(at));
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  return { body, reached, go: () => release(true), fail: () => release(false) };
}

describe("DiskVolume", () => {
  const made: string[] = [];
  afterEach(async () => {
    for (const each of made.splice(0)) {
      await rm(each, { recursive: true, force: true, maxRetries: 10 });
    }
  });
  /** A new empty folder for a volume, inside a parent of its own that also holds what is outside it. */
  async function place(): Promise<{ readonly parent: string; readonly folder: string; readonly volume: Volume }> {
    const parent = await mkdtemp(join(tmpdir(), "disk-volume-"));
    made.push(parent);
    const folder = join(parent, "blobs");
    await mkdir(folder);
    return { parent, folder, volume: diskVolume({ id: "cloud", folder }) };
  }

  it("is the cloud's own place, of the disk kind", async () => {
    const { volume } = await place();
    expect([volume.id, volume.kind]).toEqual(["cloud", "disk"]);
  });

  it("keeps every name inside its folder: a name that would climb out, or name a path of its own, is refused before the disk is touched", async () => {
    const { parent, folder, volume } = await place();
    writeFileSync(join(parent, "outside"), "bytes outside the volume");
    const bytes = random(10);
    for (const name of ["..", "../outside", "vol/../../outside", "vol/..", ".incoming/x", "/outside", "C:/outside", "vol\\..\\outside", "vol/%2e%2e/outside"]) {
      expect(code(await volume.put(name, streamOf(bytes), bytes.length, sha(bytes))), name).toBe("invalid_name");
      expect(code(await volume.get(name)), name).toBe("invalid_name");
      expect(code(await volume.head(name)), name).toBe("invalid_name");
      expect(code(await volume.delete(name)), name).toBe("invalid_name");
    }
    expect(readdirSync(parent).sort()).toEqual(["blobs", "outside"]);
    expect(readFileSync(join(parent, "outside"), "utf8")).toBe("bytes outside the volume");
    expect(readdirSync(folder)).toEqual([]);
  });

  it("refuses every call through a link in its folder, lists nothing beyond one, and leaves what it points to as it was", async () => {
    const { parent, folder, volume } = await place();
    const outside = join(parent, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "secret"), "bytes outside the volume");
    // A junction on Windows, which needs no privilege there; a plain symlink elsewhere.
    symlinkSync(outside, join(folder, "dirlink"), "junction");
    const bytes = random(10);
    expect(code(await volume.get("dirlink/secret"))).toBe("invalid_name");
    expect(code(await volume.head("dirlink/secret"))).toBe("invalid_name");
    expect(code(await volume.delete("dirlink/secret"))).toBe("invalid_name");
    expect(code(await volume.put("dirlink/planted", streamOf(bytes), bytes.length, sha(bytes)))).toBe("invalid_name");
    const listed = await volume.list();
    expect(listed.ok && listed.value).toEqual({ objects: [], more: false });
    expect(readdirSync(outside)).toEqual(["secret"]);
    expect(readFileSync(join(outside, "secret"), "utf8")).toBe("bytes outside the volume");
    // A real folder beside the link still works.
    const name = newObjectName("vol", random);
    expect(code(await volume.put(name, streamOf(bytes), bytes.length, sha(bytes)))).toBe("ok");
    expect((await volume.list()).ok).toBe(true);
  });

  it("writes nothing through a link where its puts wait, and sweeps nothing beyond it", async () => {
    const { parent, folder, volume } = await place();
    const outside = join(parent, "outside");
    mkdirSync(outside);
    const old = join(outside, "old.part");
    writeFileSync(old, "a file outside the volume, older than a day");
    const dayAgo = (Date.now() - 25 * 60 * 60 * 1000) / 1000;
    utimesSync(old, dayAgo, dayAgo);
    symlinkSync(outside, join(folder, ".incoming"), "junction");
    const bytes = random(10);
    expect(code(await volume.put(newObjectName("vol", random), streamOf(bytes), bytes.length, sha(bytes)))).toBe("unavailable");
    expect(readdirSync(outside)).toEqual(["old.part"]);
  });

  it.skipIf(process.platform === "win32")("refuses a link to a file in its place, to a put as to a read", async () => {
    const { parent, folder, volume } = await place();
    writeFileSync(join(parent, "secret"), "bytes outside the volume");
    symlinkSync(join(parent, "secret"), join(folder, "filelink"));
    const bytes = random(10);
    expect(code(await volume.get("filelink"))).toBe("invalid_name");
    expect(code(await volume.head("filelink"))).toBe("invalid_name");
    expect(code(await volume.delete("filelink"))).toBe("invalid_name");
    expect(code(await volume.put("filelink", streamOf(bytes), bytes.length, sha(bytes)))).toBe("invalid_name");
    expect(readFileSync(join(parent, "secret"), "utf8")).toBe("bytes outside the volume");
    const listed = await volume.list();
    expect(listed.ok && listed.value.objects).toEqual([]);
  });

  it("shows nothing of a put until it is whole, checked and linked in under its name", async () => {
    const { folder, volume } = await place();
    const bytes = random(200_000);
    const name = newObjectName("vol", random);
    const body = paused(bytes, 120_000);
    const put = volume.put(name, body.body, bytes.length, sha(bytes));
    await body.reached;
    // The first part is on the disk, in a file of its own that no call names.
    expect(filesUnder(folder).map(([path, written]) => [path.startsWith(".incoming/"), written.length])).toEqual([[true, 120_000]]);
    expect(await volume.head(name)).toEqual({ ok: true, value: null });
    expect(code(await volume.get(name))).toBe("not_found");
    expect(await volume.list()).toEqual({ ok: true, value: { objects: [], more: false } });
    body.go();
    expect(code(await put)).toBe("ok");
    expect(await bytesAt(volume, name)).toEqual(bytes);
    expect(filesUnder(folder).map(([path]) => path)).toEqual([name]);
  });

  it("keeps nothing of a put whose body fails after part of it was written, under its name or anywhere else", async () => {
    const { folder, volume } = await place();
    const bytes = random(200_000);
    const name = newObjectName("vol", random);
    const body = paused(bytes, 120_000);
    const put = volume.put(name, body.body, bytes.length, sha(bytes));
    await body.reached;
    body.fail();
    expect(code(await put)).toBe("unavailable");
    expect(await volume.head(name)).toEqual({ ok: true, value: null });
    expect(filesUnder(folder)).toEqual([]);
  });

  it("stores the put that links first when two of a name race, tells the other exists, and leaves no file of the loser's", async () => {
    const { folder, volume } = await place();
    const name = newObjectName("vol", random);
    const first = random(90_000);
    const second = random(70_000);
    const one = paused(first, 50_000);
    const other = paused(second, 50_000);
    const putOne = volume.put(name, one.body, first.length, sha(first));
    const putOther = volume.put(name, other.body, second.length, sha(second));
    await Promise.all([one.reached, other.reached]);
    // Both are half written; the later one to start finishes first, and its bytes are what the name holds.
    other.go();
    expect(code(await putOther)).toBe("ok");
    one.go();
    expect(code(await putOne)).toBe("exists");
    expect(filesUnder(folder)).toEqual([[name, second]]);
  });

  it("lists no file a crashed put left behind, and removes one left a day or more at its first put", async () => {
    const { folder, volume } = await place();
    mkdirSync(join(folder, ".incoming"));
    const stale = join(folder, ".incoming", "a1b2c3.part");
    const recent = join(folder, ".incoming", "d4e5f6.part");
    writeFileSync(stale, random(1_000));
    writeFileSync(recent, random(1_000));
    const dayAgo = (Date.now() - 25 * 60 * 60 * 1000) / 1000;
    utimesSync(stale, dayAgo, dayAgo);
    // A file beside the objects whose name has a dot is no object's either.
    mkdirSync(join(folder, "vol"));
    writeFileSync(join(folder, "vol", "x.part"), random(10));
    expect(await volume.list()).toEqual({ ok: true, value: { objects: [], more: false } });
    expect(code(await volume.get("vol/x"))).toBe("not_found");

    const bytes = random(100);
    const name = newObjectName("vol", random);
    expect(code(await volume.put(name, streamOf(bytes), bytes.length, sha(bytes)))).toBe("ok");
    // A put still running in another process may own the recent one: it stays.
    expect(readdirSync(join(folder, ".incoming"))).toEqual(["d4e5f6.part"]);
    const listed = await volume.list();
    expect(listed.ok && listed.value.objects).toEqual([{ name, size: 100 }]);
  });

  it("answers a put larger than the disk has room for as full before a byte is written, and says the disk's room", async () => {
    const { folder, volume } = await place();
    const space = await volume.space();
    expect(space.state).toBe("ready");
    expect(space.free).toBeGreaterThan(0);
    expect(space).not.toHaveProperty("capacity");
    const body = streamOf(random(10));
    expect(code(await volume.put(newObjectName("vol", random), body, Number.MAX_SAFE_INTEGER, sha(random(10))))).toBe("full");
    expect(filesUnder(folder)).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("writes its files and folders for the backend's own user alone", async () => {
    const { folder, volume } = await place();
    const bytes = random(100);
    const name = newObjectName("vol", random);
    expect(code(await volume.put(name, streamOf(bytes), bytes.length, sha(bytes)))).toBe("ok");
    expect(statSync(join(folder, ...name.split("/"))).mode & 0o077).toBe(0);
    expect(statSync(join(folder, "vol")).mode & 0o077).toBe(0);
    expect(statSync(join(folder, ".incoming")).mode & 0o077).toBe(0);
  });

  it("refuses a name that runs through an object, as no file can be a folder too", async () => {
    const { volume } = await place();
    const bytes = random(10);
    expect(code(await volume.put("vol/a", streamOf(bytes), bytes.length, sha(bytes)))).toBe("ok");
    expect(code(await volume.put("vol/a/b", streamOf(bytes), bytes.length, sha(bytes)))).toBe("invalid_name");
    expect(code(await volume.get("vol/a/b"))).toBe("not_found");
    expect(await volume.head("vol/a/b")).toEqual({ ok: true, value: null });
  });
});

describe("isFolder", () => {
  it("is true for a folder, false for a file and for a path with nothing at it", async () => {
    const parent = await mkdtemp(join(tmpdir(), "disk-volume-"));
    try {
      writeFileSync(join(parent, "file"), "x");
      expect(await isFolder(parent)).toBe(true);
      expect(await isFolder(join(parent, "file"))).toBe(false);
      expect(await isFolder(join(parent, "missing"))).toBe(false);
    } finally {
      await rm(parent, { recursive: true, force: true, maxRetries: 10 });
    }
  });
});
