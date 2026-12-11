// The extracting tar's standard input (the browser-box spec, rule 176): GNU tar exits at the archive's end marker without reading what is
// written after it, so the pipe closing under the writer is no failure of the restore; the archiver's exit status says how it went. And whose
// failure a tar's is (rule 177): the box's disk, the tar killed, or the archive itself, read from its exit and its words.

import { chmod, mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ArchiveFailed, archiveFault, tarArchiver } from "./home-archive.ts";

/** A `tar` that reads one block of its input and exits, as one does at an archive's end marker, with the status it is given. */
async function leavingTar(folder: string, status: number): Promise<string> {
  const program = join(folder, `tar-${status}`);
  await writeFile(program, `#!/bin/sh\nhead -c 1024 >/dev/null\nexit ${status}\n`);
  await chmod(program, 0o755);
  return program;
}

/** A `tar` that reads a block, says `words` on its error output and ends as `end` says: a status, or killed by a signal. */
async function sayingTar(folder: string, name: string, words: string, end: string): Promise<string> {
  const program = join(folder, name);
  await writeFile(program, `#!/bin/sh\nhead -c 1024 >/dev/null\necho '${words}' >&2\n${end}\n`);
  await chmod(program, 0o755);
  return program;
}

/** More bytes than a pipe holds, so the writer is still writing when the tar has gone. */
function archive(): Readable {
  return Readable.from(Array.from({ length: 64 }, () => Buffer.alloc(256 * 1024)));
}

describe.skipIf(process.platform === "win32")("an archive extracted by a tar that exits before its input ends", () => {
  let folder = "";

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "sylo-archive-test-"));
  });

  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it("takes the input to its end, and ends well when the tar's status is 0", async () => {
    for (let round = 0; round < 5; round++) {
      const unpacking = tarArchiver(await leavingTar(folder, 0)).unpack(folder, []);
      await pipeline(archive(), unpacking.input);
      await expect(unpacking.ended).resolves.toBeUndefined();
    }
  });

  it("fails by the tar's status alone when it is not 0", async () => {
    const unpacking = tarArchiver(await leavingTar(folder, 2)).unpack(folder, []);
    unpacking.ended.catch(() => undefined);
    await pipeline(archive(), unpacking.input);
    await expect(unpacking.ended).rejects.toBeInstanceOf(ArchiveFailed);
  });
});

describe("whose failure a tar's is", () => {
  it("reads GNU tar's words in the C locale: the disk's, its memory's, or else the archive's", () => {
    expect(archiveFault(2, "tar: a/r: Wrote only 7168 of 10240 bytes\ntar: Exiting with failure status due to previous errors\n")).toBe("disk");
    expect(archiveFault(2, "tar: Sylo/x: Cannot open: No space left on device\n")).toBe("disk");
    expect(archiveFault(2, "tar: Sylo: Cannot mkdir: Disk quota exceeded\n")).toBe("disk");
    expect(archiveFault(2, "tar: Sylo/y: Cannot open: Permission denied\n")).toBe("disk");
    expect(archiveFault(2, "tar: memory exhausted\n")).toBe("killed");
    expect(archiveFault(null, "")).toBe("killed");
    expect(archiveFault(2, "tar: This does not look like a tar archive\ntar: Exiting with failure status due to previous errors\n")).toBe("archive");
    expect(archiveFault(2, "tar: Sylo/../x: Member name contains '..'\n")).toBe("archive");
    expect(archiveFault(2, "")).toBe("archive");
  });
});

describe.skipIf(process.platform === "win32")("a tar that fails, as the archiver reads it", () => {
  let folder = "";

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "sylo-archive-fault-"));
  });

  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it("keeps what a quick tar wrote until the reader comes, even when the tar has gone by then", async () => {
    const program = join(folder, "tar-quick");
    await writeFile(program, "#!/bin/sh\nhead -c 4096 /dev/zero\n");
    await chmod(program, 0o755);
    const packing = tarArchiver(program).pack(folder, [Buffer.from("a")], []);
    await packing.ended;
    let bytes = 0;
    for await (const chunk of packing.output) {
      bytes += (chunk as Buffer).length;
    }
    expect(bytes).toBe(4096);
  });

  it("says killed for a tar ended by a signal it wasn't sent, disk for its full disk, and archive for a refused archive", async () => {
    for (const [words, end, fault] of [
      ["", "kill -9 $$", "killed"],
      ["tar: a/r: Wrote only 7168 of 10240 bytes", "exit 2", "disk"],
      ["tar: This does not look like a tar archive", "exit 2", "archive"],
    ] as const) {
      const unpacking = tarArchiver(await sayingTar(folder, `tar-${fault}`, words, end)).unpack(folder, []);
      unpacking.ended.catch(() => undefined);
      await pipeline(archive(), unpacking.input);
      await expect(unpacking.ended, fault).rejects.toMatchObject({ fault });
    }
  });
});

describe.skipIf(process.platform !== "linux")("GNU tar's own failures, on Linux as in the box", () => {
  let folder = "";

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "sylo-archive-gnu-"));
  });

  afterAll(async () => {
    await chmod(join(folder, "shut"), 0o755).catch(() => undefined);
    await rm(folder, { recursive: true, force: true });
  });

  it("says archive for bytes that are no archive", async () => {
    const unpacking = tarArchiver().unpack(folder, []);
    unpacking.ended.catch(() => undefined);
    await pipeline(Readable.from([Buffer.alloc(4096, 0x41)]), unpacking.input);
    await expect(unpacking.ended).rejects.toMatchObject({ fault: "archive" });
  });

  it.skipIf(process.getuid?.() === 0)("says disk for an archive it can't write where it extracts", async () => {
    await mkdir(join(folder, "from/Sylo"), { recursive: true });
    await writeFile(join(folder, "from/Sylo/a.md"), "a");
    const packing = tarArchiver().pack(join(folder, "from"), [Buffer.from("Sylo")], []);
    await mkdir(join(folder, "shut"), { mode: 0o555 });
    const unpacking = tarArchiver().unpack(join(folder, "shut"), []);
    unpacking.ended.catch(() => undefined);
    await pipeline(packing.output, unpacking.input);
    await packing.ended;
    await expect(unpacking.ended).rejects.toMatchObject({ fault: "disk" });
  });

  it("packs a sparse file as the little it holds", async () => {
    await mkdir(join(folder, "sparse"), { recursive: true });
    await writeFile(join(folder, "sparse/huge"), "");
    await truncate(join(folder, "sparse/huge"), 200 * 1024 ** 3);
    const packing = tarArchiver().pack(folder, [Buffer.from("sparse")], []);
    let bytes = 0;
    for await (const chunk of packing.output as AsyncIterable<Buffer>) {
      bytes += chunk.length;
    }
    await packing.ended;
    expect(bytes).toBeLessThan(1024 * 1024);
  });
});
