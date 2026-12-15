// `DiskVolume` when the disk fails under it, with the failure made in Node's file API: a folder whose flush fails after a name was linked into it,
// and a file system that can't say its room. Apart from the conformance file, as the fake reaches every call this file makes.
import { createHash, randomBytes } from "node:crypto";
import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newObjectName, streamOf, type Volume, type VolumeResult } from "@sylo/protocol/volume";
import { afterEach, describe, expect, it, vi } from "vitest";
import { diskVolume } from "./disk-volume.ts";

const faults = vi.hoisted(() => ({ unsyncable: undefined as string | undefined, statfs: false }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const failure = (): Error => Object.assign(new Error("an input/output error"), { code: "EIO" });
  return {
    ...real,
    // The folder named `unsyncable` opens, and its flush fails, as a disk failing its write-back does.
    open: (...args: Parameters<typeof real.open>) =>
      String(args[0]) === faults.unsyncable ? Promise.resolve({ sync: () => Promise.reject(failure()), close: () => Promise.resolve() }) : real.open(...args),
    statfs: (...args: Parameters<typeof real.statfs>) => (faults.statfs ? Promise.reject(failure()) : real.statfs(...args)),
  };
});

const random = (length: number): Uint8Array => new Uint8Array(randomBytes(length));
const sha = (bytes: Uint8Array): Uint8Array => new Uint8Array(createHash("sha256").update(bytes).digest());
const code = (result: VolumeResult<unknown>): string => (result.ok ? "ok" : result.failure.code);

/** Every file under a folder, by its path from it, a temporary one too. */
function filesUnder(folder: string, prefix = ""): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(join(folder, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`],
  );
}

describe("DiskVolume on a failing disk", () => {
  const made: string[] = [];
  afterEach(async () => {
    faults.unsyncable = undefined;
    faults.statfs = false;
    for (const each of made.splice(0)) {
      await rm(each, { recursive: true, force: true, maxRetries: 10 });
    }
  });
  async function place(): Promise<{ readonly folder: string; readonly volume: Volume }> {
    const parent = await mkdtemp(join(tmpdir(), "disk-volume-faults-"));
    made.push(parent);
    const folder = join(parent, "blobs");
    await mkdir(folder);
    return { folder, volume: diskVolume({ id: "cloud", folder }) };
  }

  it("takes back a name whose folder could not be synced: the put answers unavailable, and its retry is stored, never told exists", async () => {
    const { folder, volume } = await place();
    const bytes = random(5_000);
    const name = newObjectName("vol", random);
    faults.unsyncable = join(folder, "vol");
    expect(code(await volume.put(name, streamOf(bytes), bytes.length, sha(bytes)))).toBe("unavailable");
    expect(await volume.head(name)).toEqual({ ok: true, value: null });
    expect(filesUnder(folder)).toEqual([]);
    faults.unsyncable = undefined;
    expect(code(await volume.put(name, streamOf(bytes), bytes.length, sha(bytes)))).toBe("ok");
    expect(filesUnder(folder)).toEqual([name]);
  });

  it("still writes when the file system can't say its room, as the folder is there, and says the place is failing, as space does", async () => {
    const { folder, volume } = await place();
    faults.statfs = true;
    const bytes = random(5_000);
    const name = newObjectName("vol", random);
    expect(code(await volume.put(name, streamOf(bytes), bytes.length, sha(bytes)))).toBe("ok");
    expect(filesUnder(folder)).toEqual([name]);
    const space = await volume.space();
    expect(space.state).toBe("failing");
    expect(space).not.toHaveProperty("free");
  });
});
