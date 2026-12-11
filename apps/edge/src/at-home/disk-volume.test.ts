// `DiskVolume` over a stand-in for the folder workerd serves (apps/home's disk-volume test runs the same suite against workerd's own): the shared
// conformance suite every volume runs (volume.conformance), and what is particular to a disk: that a file is written only whole and right, a disk
// service that sends a whole file for a range, one that cannot be reached, and a folder holding files that are not objects.

import { newObjectName, readAll, streamOf } from "@sylo/protocol/volume";
import { runVolumeConformance } from "@sylo/vectors/volume-conformance";
import { describe, expect, it } from "vitest";
import { FakeDisk } from "../test-disk.ts";
import { diskVolume, type Turns, takeTurn } from "./disk-volume.ts";

function random(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let at = 0; at < length; at += 65_536) {
    crypto.getRandomValues(bytes.subarray(at, Math.min(at + 65_536, length)));
  }
  return bytes;
}

async function digestOf(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
}

for (const foldsCase of [false, true]) {
  runVolumeConformance({
    name: `DiskVolume over a stand-in for workerd's disk service${foldsCase ? ", on a disk that folds case" : ""}`,
    async make({ capacity }) {
      const disk = new FakeDisk();
      disk.foldsCase = foldsCase;
      const used = (): number => [...disk.files.values()].reduce((sum, bytes) => sum + bytes.length, 0);
      return {
        volume: diskVolume({ id: "disk", disk, ...(capacity === undefined ? {} : { room: { capacity, used } }) }),
        held: async () => new Map(disk.files),
        away: async () => {
          disk.away = true;
        },
        back: async () => {
          disk.away = false;
        },
        close: async () => undefined,
      };
    },
  });
}

describe("DiskVolume", () => {
  it("writes a file only whole and right: nothing reaches the folder for bytes that fail their length or digest, or a body that fails", async () => {
    const disk = new FakeDisk();
    const volume = diskVolume({ id: "disk", disk });
    const bytes = random(1_000);
    const name = newObjectName("vol", random);
    await volume.put(name, streamOf(bytes), bytes.length, await digestOf(random(1_000)));
    await volume.put(name, streamOf(bytes), bytes.length - 1, await digestOf(bytes));
    await volume.put(name, streamOf(bytes), bytes.length + 1, await digestOf(bytes));
    expect(disk.seen.filter((each) => each.startsWith("PUT"))).toEqual([]);
    expect(disk.files.size).toBe(0);
  });

  it("cuts a whole file to the range asked when the disk service ignores `Range`", async () => {
    const disk = new FakeDisk();
    disk.ignoresRange = true;
    const volume = diskVolume({ id: "disk", disk });
    const bytes = random(200_000);
    const name = newObjectName("vol", random);
    await volume.put(name, streamOf(bytes), bytes.length, await digestOf(bytes));
    for (const range of [{ start: 0, end: 10 }, { start: 70_000, end: 130_001 }, { start: 199_990 }, { start: 5, end: 500_000 }]) {
      const read = await volume.get(name, range);
      expect(read.ok && (await readAll(read.value)), JSON.stringify(range)).toEqual(bytes.subarray(range.start, range.end));
    }
  });

  it("works on a disk service that can't read a folder only when told it can't, reading no folder then", async () => {
    const disk = new FakeDisk();
    disk.foldersFail = true;
    const bytes = new Uint8Array([1, 2, 3]);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const name = newObjectName("vol", random);
    const asking = diskVolume({ id: "disk", disk });
    expect(await asking.put(name, streamOf(bytes), bytes.length, digest)).toMatchObject({ ok: false, failure: { code: "unavailable" } });
    expect(disk.files.size).toBe(0);

    const volume = diskVolume({ id: "disk", disk, unlisted: true });
    disk.seen.length = 0;
    expect((await volume.put(name, streamOf(bytes), bytes.length, digest)).ok).toBe(true);
    const read = await volume.get(name);
    expect(read.ok && (await readAll(read.value, 16))).toEqual(bytes);
    expect(await volume.head(name)).toEqual({ ok: true, value: { size: 3 } });
    expect((await volume.delete(name)).ok).toBe(true);
    const folder = name.slice(0, name.lastIndexOf("/") + 1);
    expect(disk.seen.filter((line) => line.endsWith(" ") || line.endsWith(` ${folder}`))).toEqual([]);
    // The folder's error says only that the disk service is there.
    expect(await volume.space()).toEqual({ state: "ready" });
    disk.away = true;
    expect(await volume.space()).toEqual({ state: "away" });
    disk.away = false;
    expect(await volume.list()).toMatchObject({ ok: false, failure: { code: "unavailable" } });
  });

  it("is away when its disk service cannot be reached, and says nothing of it but that", async () => {
    const disk = new FakeDisk();
    disk.away = true;
    const volume = diskVolume({ id: "disk", disk });
    const read = await volume.get(newObjectName("vol", random));
    expect(read).toEqual({ ok: false, failure: { code: "unavailable", status: 0 } });
    expect(await volume.space()).toEqual({ state: "away" });
  });

  it("lists only what is an object's name, skipping the files a folder gathers (a temporary, a hidden file)", async () => {
    const disk = new FakeDisk();
    const volume = diskVolume({ id: "disk", disk });
    const bytes = random(10);
    const name = newObjectName("vol", random);
    await volume.put(name, streamOf(bytes), bytes.length, await digestOf(bytes));
    disk.files.set(".DS_Store", random(5));
    disk.files.set("vol/note.txt", random(5));
    const listed = await volume.list();
    expect(listed.ok && listed.value.objects).toEqual([{ name, size: 10 }]);
  });

  it("sees a symlink planted a moment after the call before it, for it keeps no answer about the folder between calls", async () => {
    const disk = new FakeDisk();
    const volume = diskVolume({ id: "disk", disk });
    const bytes = random(10);
    const digest = await digestOf(bytes);
    // Calls that look at the folder's root, so that anything remembered of it would be remembered now.
    const first = newObjectName("vol", random);
    expect((await volume.put(first, streamOf(bytes), bytes.length, digest)).ok).toBe(true);
    expect((await volume.get(first)).ok).toBe(true);
    disk.links.set("late", "outside");
    for (const result of [
      await volume.put("late/x", streamOf(bytes), bytes.length, digest),
      await volume.get("late/x"),
      await volume.head("late/x"),
      await volume.delete("late/x"),
    ]) {
      expect(result).toEqual({ ok: false, failure: { code: "invalid_name" } });
    }
    expect([...disk.files.keys()]).toEqual([first]);
    expect(disk.seen.filter((each) => each.endsWith("late/x") && each.startsWith("PUT"))).toEqual([]);
  });

  it("asks for a file at the same time as it looks at its path, so a read waits for one round trip and not three", async () => {
    const disk = new FakeDisk();
    const volume = diskVolume({ id: "disk", disk });
    const bytes = random(10);
    const name = newObjectName("vol", random);
    await volume.put(name, streamOf(bytes), bytes.length, await digestOf(bytes));
    // Nothing about the path is answered until the file has been asked for.
    let asked: () => void = () => undefined;
    const fileAsked = new Promise<void>((resolve) => {
      asked = resolve;
    });
    disk.before = (method, path) => {
      if (path === name) {
        asked();
        return undefined;
      }
      return method === "GET" ? fileAsked : undefined;
    };
    const read = await Promise.race([volume.get(name), new Promise<"waited">((resolve) => setTimeout(() => resolve("waited"), 2_000))]);
    expect(read === "waited" ? "waited" : read.ok).toBe(true);
  });

  it("tells a put `unavailable` when a disk service never answers its length, and holds that name alone: the next put of it gives up too, other names are written", async () => {
    const disk = new FakeDisk();
    const volume = diskVolume({ id: "disk", disk, timeoutMs: 60 });
    const bytes = random(100);
    const name = newObjectName("vol", random);
    const other = newObjectName("vol", random);
    // The length of this name is never answered.
    disk.before = (method, path) => (method === "HEAD" && path === name ? new Promise<void>(() => undefined) : undefined);
    const stuck = volume.put(name, streamOf(bytes), bytes.length, await digestOf(bytes));
    const next = volume.put(name, streamOf(bytes), bytes.length, await digestOf(bytes));
    expect(await stuck).toEqual({ ok: false, failure: { code: "unavailable", status: 0 } });
    expect(await next).toEqual({ ok: false, failure: { code: "unavailable", status: 0 } });
    expect((await volume.put(other, streamOf(bytes), bytes.length, await digestOf(bytes))).ok).toBe(true);
    expect(disk.seen.filter((each) => each.startsWith("PUT"))).toEqual([`PUT ${other}`]);
  });

  it("keeps a name's turn while a write it sent may still land: the put told unavailable is found by the next, which is `exists`, and the folder holds one copy", async () => {
    const disk = new FakeDisk();
    const volume = diskVolume({ id: "disk", disk, timeoutMs: 300 });
    const first = random(100);
    const second = random(120);
    const name = newObjectName("vol", random);
    // The disk finishes this name's write well after the volume's time for it is up, and takes no notice of being aborted.
    disk.before = (method, path) => (method === "PUT" && path === name ? new Promise((resolve) => setTimeout(resolve, 400)) : undefined);
    const late = volume.put(name, streamOf(first), first.length, await digestOf(first));
    expect(await late).toEqual({ ok: false, failure: { code: "unavailable", status: 0 } });
    // A retry, made when the first put was answered: it waits for the write to settle.
    const next = volume.put(name, streamOf(second), second.length, await digestOf(second));
    // The next put waited for the write to settle, found the file, and wrote nothing beside it.
    expect(await next).toEqual({ ok: false, failure: { code: "exists" } });
    expect(disk.seen.filter((each) => each.startsWith("PUT"))).toEqual([`PUT ${name}`]);
    expect([...disk.files.keys()]).toEqual([name]);
    expect(disk.files.get(name)).toEqual(first);
  });

  it("does not take back a write it sent: a disk that never answers it holds that name and no other", async () => {
    const disk = new FakeDisk();
    const volume = diskVolume({ id: "disk", disk, timeoutMs: 60 });
    const bytes = random(100);
    const name = newObjectName("vol", random);
    const other = newObjectName("vol", random);
    // What a write is sent with: a signal would be a way to take it back, which a disk that may finish it does not allow.
    const signals: unknown[] = [];
    const fetch = disk.fetch.bind(disk);
    disk.fetch = (input, init) => {
      if (init?.method === "PUT") {
        signals.push(init.signal);
      }
      return fetch(input, init);
    };
    disk.before = (method, path) => (method === "PUT" && path === name ? new Promise<void>(() => undefined) : undefined);
    expect(await volume.put(name, streamOf(bytes), bytes.length, await digestOf(bytes))).toEqual({ ok: false, failure: { code: "unavailable", status: 0 } });
    expect(signals).toEqual([undefined]);
    expect(await volume.put(name, streamOf(bytes), bytes.length, await digestOf(bytes))).toEqual({ ok: false, failure: { code: "unavailable", status: 0 } });
    expect((await volume.put(other, streamOf(bytes), bytes.length, await digestOf(bytes))).ok).toBe(true);
  });

  it("does not take back a delete it sent either: it is sent with no signal, and a disk that never answers it holds that name and no other", async () => {
    const disk = new FakeDisk();
    const volume = diskVolume({ id: "disk", disk, timeoutMs: 60 });
    const bytes = random(100);
    const name = newObjectName("vol", random);
    const other = newObjectName("vol", random);
    const signals = new Map<string, unknown>();
    const fetch = disk.fetch.bind(disk);
    disk.fetch = (input, init) => {
      signals.set(init?.method ?? "GET", init?.signal);
      return fetch(input, init);
    };
    expect((await volume.put(name, streamOf(bytes), bytes.length, await digestOf(bytes))).ok).toBe(true);
    disk.before = (method, path) => (method === "DELETE" && path === name ? new Promise<void>(() => undefined) : undefined);
    expect(await volume.delete(name)).toEqual({ ok: false, failure: { code: "unavailable", status: 0 } });
    // The calls that can be taken back get a signal, the writes do not.
    expect(signals.get("HEAD")).toBeInstanceOf(AbortSignal);
    expect(signals.get("DELETE")).toBeUndefined();
    expect(signals.get("PUT")).toBeUndefined();
    // The delete holds its name's turn, so a put of it gives up too; another name is written.
    expect(await volume.put(name, streamOf(bytes), bytes.length, await digestOf(bytes))).toEqual({ ok: false, failure: { code: "unavailable", status: 0 } });
    expect((await volume.put(other, streamOf(bytes), bytes.length, await digestOf(bytes))).ok).toBe(true);
  });

  it("lets nothing a call began land after it was given up on: its write is not sent when the disk answers late", async () => {
    const disk = new FakeDisk();
    const volume = diskVolume({ id: "disk", disk, timeoutMs: 60 });
    const bytes = random(100);
    const name = newObjectName("vol", random);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    disk.before = (method, path) => (method === "HEAD" && path === name ? held : undefined);
    expect(await volume.put(name, streamOf(bytes), bytes.length, await digestOf(bytes))).toEqual({ ok: false, failure: { code: "unavailable", status: 0 } });
    // The disk answers the length it was asked, long after: the put it belonged to is over and writes nothing.
    release();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(disk.seen.filter((each) => each.startsWith("PUT"))).toEqual([]);
    expect(disk.files.size).toBe(0);
  });

  it("takes a put that gave up out of the line of its name: the turn goes to the next that still waits, and the name's line is empty at the end", async () => {
    const turns: Turns = new Map();
    const holder = await takeTurn(turns, "k", new AbortController().signal);
    const leaving = new AbortController();
    const first = takeTurn(turns, "k", leaving.signal);
    const second = takeTurn(turns, "k", new AbortController().signal);
    leaving.abort();
    expect(await first).toBeUndefined();
    expect(turns.get("k")).toHaveLength(1);
    holder?.();
    const next = await second;
    expect(next).toBeTypeOf("function");
    next?.();
    expect(turns.size).toBe(0);
    // Already past its time: no place in the line.
    expect(await takeTurn(turns, "k", AbortSignal.abort())).toBeUndefined();
    expect(turns.size).toBe(0);
  });

  it("makes a delete wait for a write of its name that may still land, so a late write is not left behind a delete that found nothing", async () => {
    const disk = new FakeDisk();
    const volume = diskVolume({ id: "disk", disk, timeoutMs: 200 });
    const bytes = random(100);
    const name = newObjectName("vol", random);
    // The write lands after the put's time is up, and takes no notice of being aborted.
    disk.before = (method, path) => (method === "PUT" && path === name ? new Promise((resolve) => setTimeout(resolve, 260)) : undefined);
    expect(await volume.put(name, streamOf(bytes), bytes.length, await digestOf(bytes))).toEqual({ ok: false, failure: { code: "unavailable", status: 0 } });
    // The undo of a failed upload: it runs after the write has settled, and removes what the write left.
    expect(await volume.delete(name)).toEqual({ ok: true, value: undefined });
    expect(disk.seen.filter((each) => each.startsWith("DELETE"))).toEqual([`DELETE ${name}`]);
    expect(disk.files.size).toBe(0);
    // The turn is free again: the name can be written.
    disk.before = undefined;
    expect((await volume.put(name, streamOf(bytes), bytes.length, await digestOf(bytes))).ok).toBe(true);
  });

  it("gives a put that waited for its turn the rest of its own time and not a new one", async () => {
    const disk = new FakeDisk();
    const volume = diskVolume({ id: "disk", disk, timeoutMs: 200 });
    const bytes = random(100);
    const name = newObjectName("vol", random);
    // The first put's write lands at 150 ms. The second asks the length of the name when its turn comes, and is never answered.
    let heads = 0;
    disk.before = (method, path) => {
      if (path !== name) {
        return undefined;
      }
      if (method === "PUT") {
        return new Promise((resolve) => setTimeout(resolve, 150));
      }
      heads += method === "HEAD" ? 1 : 0;
      return method === "HEAD" && heads > 1 ? new Promise<void>(() => undefined) : undefined;
    };
    const digest = await digestOf(bytes);
    const first = volume.put(name, streamOf(bytes), bytes.length, digest);
    const started = Date.now();
    const second = await volume.put(name, streamOf(bytes), bytes.length, digest);
    const waited = Date.now() - started;
    expect((await first).ok).toBe(true);
    expect(second).toEqual({ ok: false, failure: { code: "unavailable", status: 0 } });
    // A fresh time at 150 ms would answer at about 350.
    expect(waited).toBeLessThan(300);
  });
});
