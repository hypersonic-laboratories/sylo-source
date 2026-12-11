// `DiskVolume` over workerd's own disk service, the folder a home keeps its blobs in, served on a socket of a workerd of the pinned binary: the
// shared conformance suite every volume runs (volume.conformance), with what the folder holds read from the disk itself. This is the ground truth the
// edge's stand-in for the disk service (apps/edge/src/at-home/disk-volume.test.ts) is checked against.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { type DiskService, diskVolume } from "@sylo/edge/src/at-home/disk-volume.ts";
import { newObjectName, streamOf } from "@sylo/protocol/volume";
import { runVolumeConformance } from "@sylo/vectors/volume-conformance";
import { afterAll, describe, expect, it } from "vitest";
import { unlistedBlobsOn } from "./build.ts";
import { type Running, startWorkerd, workerdBinary } from "./workerd.ts";

const CONFIG = `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "blobs", disk = (writable = true))],
  sockets = [(name = "http", http = (), service = "blobs")],
);
`;

setFlagsFromString("--expose-gc");
const collect = runInNewContext("gc") as () => void;

const root = mkdtempSync(join(tmpdir(), "sylo disk volume-"));

afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A workerd serving a new empty folder as a writable disk service on a socket of its own, and a binding to it as a Worker has. */
async function serveFolder(): Promise<{ readonly folder: string; readonly running: Running; readonly state: { away: boolean }; readonly disk: DiskService }> {
  const config = join(root, "config.capnp");
  writeFileSync(config, CONFIG);
  const folder = join(root, `folder-${crypto.randomUUID()}`);
  mkdirSync(folder);
  const running = await startWorkerd(workerdBinary().path, [
    "serve",
    "--experimental",
    `--directory-path=blobs=${folder}`,
    "--socket-addr=http=127.0.0.1:0",
    "--control-fd=3",
    config,
  ]);
  const state: { away: boolean } = { away: false };
  const disk: DiskService = {
    fetch: async (input, init) => {
      if (state.away) {
        throw new TypeError("the disk service is not there");
      }
      return fetch(input.replace("http://blobs", `http://127.0.0.1:${running.port}`), init);
    },
  };
  return { folder, running, state, disk };
}

/** The files under a folder, by their path from it. */
function filesUnder(folder: string, prefix = ""): [string, Uint8Array][] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    return statSync(path).isDirectory()
      ? filesUnder(path, `${prefix}${name}/`)
      : [[`${prefix}${name}`, new Uint8Array(readFileSync(path))] as [string, Uint8Array]];
  });
}

/** Windows' workerd answers 500 to every read of a folder, which a home built there says (`unlistedBlobsOn`). */
const unlisted = unlistedBlobsOn(process.platform);

runVolumeConformance({
  name: "DiskVolume over workerd's disk service",
  unlisted,
  async make({ capacity }) {
    const { folder, running, state, disk } = await serveFolder();
    const used = (): number => filesUnder(folder).reduce((sum, [, bytes]) => sum + bytes.length, 0);
    return {
      volume: diskVolume({ id: "disk", disk, ...(capacity === undefined ? {} : { room: { capacity, used } }), ...(unlisted ? { unlisted: true } : {}) }),
      held: async () => new Map(filesUnder(folder)),
      away: async () => {
        state.away = true;
      },
      back: async () => {
        state.away = false;
      },
      close: () => running.stop(),
    };
  },
});

describe("workerd's disk service", () => {
  it("answers as the volume reads it: a range as 206 with its Content-Range, a folder as a JSON list, a missing file's delete as 404", async () => {
    const { disk, running } = await serveFolder();
    const put = await disk.fetch("http://blobs/ab/abc", { method: "PUT", body: new Uint8Array([1, 2, 3, 4, 5]) });
    expect(put.status).toBe(204);
    const range = await disk.fetch("http://blobs/ab/abc", { headers: { range: "bytes=1-2" } });
    expect([range.status, range.headers.get("content-range")]).toEqual([206, "bytes 1-2/5"]);
    // When this answers a list on Windows too, a home needs `unlistedBlobs` no more.
    const folder = await disk.fetch("http://blobs/ab/");
    if (unlisted) {
      expect(folder.status).toBe(500);
    } else {
      expect(await folder.json()).toEqual([{ name: "abc", type: "file" }]);
    }
    expect((await disk.fetch("http://blobs/ab/abc", { method: "DELETE" })).status).toBe(204);
    expect((await disk.fetch("http://blobs/ab/abc", { method: "DELETE" })).status).toBe(404);
    await running.stop();
  });
});

describe.skipIf(unlisted)("DiskVolume in a folder that holds symlinks", () => {
  it("refuses every call through one, lists nothing beyond it, and leaves the folder it points to as it was", async () => {
    const { folder, disk, running } = await serveFolder();
    const outside = join(root, `outside-${crypto.randomUUID()}`);
    mkdirSync(outside);
    writeFileSync(join(outside, "secret"), "bytes outside the volume");
    symlinkSync(outside, join(folder, "dirlink"));
    symlinkSync(join(outside, "secret"), join(folder, "filelink"));
    const volume = diskVolume({ id: "disk", disk });
    const bytes = new Uint8Array([1, 2, 3]);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const code = (result: { readonly ok: boolean; readonly failure?: { readonly code: string } }): string => (result.ok ? "ok" : String(result.failure?.code));
    expect(code(await volume.get("dirlink/secret"))).toBe("invalid_name");
    expect(code(await volume.head("dirlink/secret"))).toBe("invalid_name");
    expect(code(await volume.get("filelink"))).toBe("invalid_name");
    expect(code(await volume.put("dirlink/planted", streamOf(bytes), bytes.length, digest))).toBe("invalid_name");
    expect(code(await volume.put("filelink", streamOf(bytes), bytes.length, digest))).toBe("invalid_name");
    expect(code(await volume.delete("dirlink/secret"))).toBe("invalid_name");
    const listed = await volume.list();
    expect(listed.ok && listed.value.objects).toEqual([]);
    expect(readFileSync(join(outside, "secret"), "utf8")).toBe("bytes outside the volume");
    expect(existsSync(join(outside, "planted"))).toBe(false);
    // A real folder beside the links still works.
    const name = newObjectName("vol", () => crypto.getRandomValues(new Uint8Array(16)));
    expect(code(await volume.put(name, streamOf(bytes), bytes.length, digest))).toBe("ok");
    await running.stop();
  });

  it("refuses a put through a symlink planted right after a call that looked at the folder, as soon as it is there", async () => {
    const { folder, disk, running } = await serveFolder();
    const outside = join(root, `outside-${crypto.randomUUID()}`);
    mkdirSync(outside);
    const volume = diskVolume({ id: "disk", disk });
    const bytes = new Uint8Array([4, 5, 6]);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const name = newObjectName("vol", () => crypto.getRandomValues(new Uint8Array(16)));
    expect((await volume.put(name, streamOf(bytes), bytes.length, digest)).ok).toBe(true);
    // The folder's root has just been listed by that put; nothing may be remembered of it.
    symlinkSync(outside, join(folder, "late"));
    const put = await volume.put("late/x", streamOf(bytes), bytes.length, digest);
    expect(put).toEqual({ ok: false, failure: { code: "invalid_name" } });
    expect(existsSync(join(outside, "x"))).toBe(false);
    await running.stop();
  });
});

describe("DiskVolume behind a disk service that never answers a write", () => {
  it("holds that name alone and none of the bodies of the puts that gave up waiting for it: a client that retries cannot run the process out of memory", async () => {
    const { disk: real, running } = await serveFolder();
    const parked = newObjectName("vol", () => crypto.getRandomValues(new Uint8Array(16)));
    // The write of the parked name is sent and never answered. The request stays with whatever holds it in flight (an I/O layer does), so the
    // promise of it is kept here: nothing but the line of the name's turns may then be what lets the puts waiting behind it be collected.
    const inFlight: Promise<Response>[] = [];
    const disk: DiskService = {
      fetch: (input, init) => {
        if (init?.method !== "PUT" || !input.endsWith(parked)) {
          return real.fetch(input, init);
        }
        const never = new Promise<Response>(() => undefined);
        inFlight.push(never);
        return never;
      },
    };
    const volume = diskVolume({ id: "disk", disk, timeoutMs: 50, ...(unlisted ? { unlisted: true } : {}) });
    const random = (length: number): Uint8Array => {
      const bytes = new Uint8Array(length);
      for (let at = 0; at < length; at += 65_536) {
        crypto.getRandomValues(bytes.subarray(at, Math.min(at + 65_536, length)));
      }
      return bytes;
    };
    const put = async (name: string, bytes: Uint8Array) =>
      volume.put(name, streamOf(bytes), bytes.length, new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))));
    const small = random(100);
    expect(await put(parked, small)).toEqual({ ok: false, failure: { code: "unavailable", status: 0 } });
    const settle = async (): Promise<number> => {
      for (let each = 0; each < 5; each += 1) {
        collect();
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return process.memoryUsage().arrayBuffers;
    };
    const before = await settle();
    // Forty puts of 4 MiB of the parked name, each given up on while it waits for the turn.
    const answers = await Promise.all(Array.from({ length: 40 }, () => put(parked, random(4 << 20))));
    for (const answer of answers) {
      expect(answer).toEqual({ ok: false, failure: { code: "unavailable", status: 0 } });
    }
    const retained = ((await settle()) - before) / 1_048_576;
    // 160 MiB stay when the line of the name keeps each put's closure and the closure its body; none do when a waiter that gave up leaves the line.
    expect(inFlight).toHaveLength(1);
    expect(retained).toBeLessThan(8);
    // Other names are written, before and after.
    expect(
      (
        await put(
          newObjectName("vol", () => crypto.getRandomValues(new Uint8Array(16))),
          small,
        )
      ).ok,
    ).toBe(true);
    await running.stop();
  }, 60_000);
});
