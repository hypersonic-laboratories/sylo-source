// The conformance suite every volume implementation runs (Drive spec, section 2; test `volume.conformance`): the same cases against Sylo's cloud
// bucket (`S3Volume` against a local S3 stand-in), a computer's blob folder (`DiskVolume` against workerd's disk service), and each place Drive
// adds after them (an S3-compatible bucket, another cloud drive). A volume that passes is a place Drive may put sealed bytes on: put and get by
// name and by range, a put cut short and retried, listing in order, deletes that repeat, room, a place that is away, and every failure as a typed
// value with a code and nothing else. The suite writes only random bytes, and checks what the place itself shows it holds.
//
// Each runtime's tests call `runVolumeConformance` with a harness that makes a fresh volume (and shows what it holds); the suite imports only
// the standard `ReadableStream`, `crypto` and `TextEncoder`, so it runs on Node and in workerd.

import {
  type ByteRange,
  type ByteStream,
  isObjectName,
  newObjectName,
  readAll,
  scan,
  streamOf,
  type Volume,
  type VolumeFailureCode,
  type VolumeResult,
} from "@sylo/protocol/volume";
import { afterEach, describe, expect, it } from "vitest";

/** A volume made for one test, and what only the harness can see or do to the place behind it. */
export interface VolumeUnderTest {
  readonly volume: Volume;
  /** Every object the place holds, as the place shows it (its files, its bucket's keys), by name: what a thief of the place would read. */
  readonly held: () => Promise<ReadonlyMap<string, Uint8Array>>;
  /** Takes the place away (an unplugged disk, an unreachable bucket) and brings it back, with what it held. */
  readonly away: () => Promise<void>;
  readonly back: () => Promise<void>;
  readonly close: () => Promise<void>;
}

export interface VolumeHarness {
  /** What the implementation is called in the test names. */
  readonly name: string;
  /**
   * A fresh, empty volume under the prefix `vol`. With `capacity`, a volume whose owner gave it that many bytes and counts what it holds as
   * the sum of its objects' sizes.
   */
  readonly make: (options: { readonly capacity?: number }) => Promise<VolumeUnderTest>;
  /** A volume whose place can't list what it holds runs all but the listings. */
  readonly unlisted?: boolean;
}

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let at = 0; at < length; at += 65_536) {
    crypto.getRandomValues(bytes.subarray(at, Math.min(at + 65_536, length)));
  }
  return bytes;
}

const random = (length: number): Uint8Array => randomBytes(length);

async function digestOf(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
}

/** A body in chunks of `size` bytes, as a stream hands them. */
function chunked(bytes: Uint8Array, size: number): ByteStream {
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.subarray(at, at + size));
      at += size;
    },
  });
}

/** A body that gives `first` bytes and then fails, as a connection lost part way does. */
function cutShort(bytes: Uint8Array, first: number): ByteStream {
  let sent = false;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!sent) {
        sent = true;
        controller.enqueue(bytes.subarray(0, first));
        return;
      }
      controller.error(new Error("the connection was lost"));
    },
  });
}

function same(a: Uint8Array | undefined, b: Uint8Array): boolean {
  return a !== undefined && a.length === b.length && a.every((byte, index) => byte === b[index]);
}

function succeeded<T>(result: VolumeResult<T>): T {
  if (!result.ok) {
    throw new Error(`expected success, the volume answered ${result.failure.code} (status ${result.failure.status ?? "none"})`);
  }
  return result.value;
}

function expectFailure(result: VolumeResult<unknown>, code: VolumeFailureCode): void {
  expect(result.ok ? "ok" : result.failure.code).toBe(code);
  if (!result.ok) {
    // A failure is content-free: a code, and for a provider's answer its status, a retry time: nothing it said.
    expect(Object.keys(result.failure).every((key) => ["code", "status", "retryAfter"].includes(key))).toBe(true);
  }
}

async function bytesOf(result: VolumeResult<ByteStream>): Promise<Uint8Array> {
  const bytes = await readAll(succeeded(result));
  if (bytes === undefined) {
    throw new Error("the stream failed");
  }
  return bytes;
}

async function store(volume: Volume, bytes: Uint8Array, name = newObjectName("vol", random)): Promise<string> {
  succeeded(await volume.put(name, chunked(bytes, 40_000), bytes.length, await digestOf(bytes)));
  return name;
}

/** That a name reads the bytes a put of it stored, through the volume and in the place itself. */
async function expectHolds(volume: Volume, held: ReadonlyMap<string, Uint8Array>, name: string, bytes: Uint8Array): Promise<void> {
  expect(await bytesOf(await volume.get(name)), name).toEqual(bytes);
  expect(same(held.get(name), bytes), `${name} held`).toBe(true);
}

/** Puts three names that differ only in case at once: each put is stored or told `exists`, one is stored, and what a stored one reads is its own bytes. */
async function putCaseVariantsAtOnce(volume: Volume, held: VolumeUnderTest["held"], round: number): Promise<void> {
  const names = [`vol/Race${round}Abc`, `vol/race${round}abc`, `vol/RACE${round}ABC`];
  const bodies = names.map((_, at) => random(30_000 + at * 7_000));
  const results = await Promise.all(
    names.map(async (name, at) => {
      const bytes = bodies[at] ?? new Uint8Array();
      return volume.put(name, chunked(bytes, 5_000), bytes.length, await digestOf(bytes));
    }),
  );
  expect(results.filter((each) => each.ok).length, `round ${round}`).toBeGreaterThanOrEqual(1);
  for (const each of results.filter((result) => !result.ok)) {
    expectFailure(each, "exists");
  }
  for (const [at, result] of results.entries()) {
    if (result.ok) {
      await expectHolds(volume, await held(), names[at] ?? "", bodies[at] ?? new Uint8Array());
    }
  }
}

export function runVolumeConformance(harness: VolumeHarness): void {
  describe(`volume.conformance: ${harness.name}`, () => {
    const open: VolumeUnderTest[] = [];
    afterEach(async () => {
      for (const each of open.splice(0)) {
        await each.close();
      }
    });
    async function made(capacity?: number): Promise<VolumeUnderTest> {
      const under = await harness.make(capacity === undefined ? {} : { capacity });
      open.push(under);
      return under;
    }

    it("stores an object by name and reads it back byte for byte, with its size", async () => {
      const { volume, held } = await made();
      const bytes = random(150_000);
      const name = await store(volume, bytes);
      expect(await bytesOf(await volume.get(name))).toEqual(bytes);
      expect(succeeded(await volume.head(name))).toEqual({ size: bytes.length });
      expect([...(await held()).keys()]).toEqual([name]);
      expect(same((await held()).get(name), bytes)).toBe(true);
    });

    it("stores and reads an empty object", async () => {
      const { volume } = await made();
      const name = await store(volume, new Uint8Array(0));
      expect((await bytesOf(await volume.get(name))).length).toBe(0);
      expect(succeeded(await volume.head(name))).toEqual({ size: 0 });
    });

    it("takes a body however the stream chunks it", async () => {
      const { volume } = await made();
      const bytes = random(70_000);
      for (const size of [1_000, 33_333, 70_000]) {
        const name = newObjectName("vol", random);
        succeeded(await volume.put(name, chunked(bytes, size), bytes.length, await digestOf(bytes)));
        expect(await bytesOf(await volume.get(name))).toEqual(bytes);
      }
    });

    it("reads a range from a start up to an end, to the end, and past the end as its end", async () => {
      const { volume } = await made();
      const bytes = random(10_000);
      const name = await store(volume, bytes);
      const cases: ByteRange[] = [
        { start: 0, end: 1 },
        { start: 0, end: 10 },
        { start: 100, end: 4_196 },
        { start: 9_990 },
        { start: 9_999, end: 20_000 },
        { start: 0, end: 20_000 },
        { start: 5_000 },
      ];
      for (const range of cases) {
        const want = bytes.subarray(range.start, range.end);
        expect(await bytesOf(await volume.get(name, range)), JSON.stringify(range)).toEqual(want);
      }
    });

    it("refuses a range that starts at or past the end, or ends before it starts, or is not whole numbers, and any range of an empty object", async () => {
      const { volume } = await made();
      const name = await store(volume, random(1_000));
      expectFailure(await volume.get(name, { start: 1_000 }), "range");
      expectFailure(await volume.get(name, { start: 5_000, end: 6_000 }), "range");
      expectFailure(await volume.get(name, { start: 10, end: 10 }), "range");
      expectFailure(await volume.get(name, { start: 10, end: 5 }), "range");
      expectFailure(await volume.get(name, { start: 0, end: Number.POSITIVE_INFINITY }), "range");
      expectFailure(await volume.get(name, { start: 0, end: 2.5 }), "range");
      expectFailure(await volume.get(name, { start: 0.5, end: 10 }), "range");
      expectFailure(await volume.get(name, { start: -1 }), "range");
      expectFailure(await volume.get(name, { start: Number.NaN }), "range");
      const empty = await store(volume, new Uint8Array(0));
      expectFailure(await volume.get(empty, { start: 0 }), "range");
      expectFailure(await volume.get(empty, { start: 0, end: 10 }), "range");
      expect((await bytesOf(await volume.get(empty))).length).toBe(0);
    });

    it("resumes a read: what a lost read missed is a range from where it stopped", async () => {
      const { volume } = await made();
      const bytes = random(300_000);
      const name = await store(volume, bytes);
      const reader = succeeded(await volume.get(name)).getReader();
      const first = await reader.read();
      const got = first.value ?? new Uint8Array(0);
      await reader.cancel();
      expect(got.length).toBeGreaterThan(0);
      const rest = await bytesOf(await volume.get(name, { start: got.length }));
      expect(same(new Uint8Array([...got, ...rest]), bytes)).toBe(true);
    });

    it("answers a missing object as not_found to a get, null to a head, and done to a delete", async () => {
      const { volume } = await made();
      const name = newObjectName("vol", random);
      expectFailure(await volume.get(name), "not_found");
      expectFailure(await volume.get(name, { start: 0, end: 10 }), "not_found");
      expect(succeeded(await volume.head(name))).toBeNull();
      succeeded(await volume.delete(name));
    });

    it("deletes once and again, and the object is gone", async () => {
      const { volume, held } = await made();
      const name = await store(volume, random(5_000));
      const other = await store(volume, random(5_000));
      succeeded(await volume.delete(name));
      succeeded(await volume.delete(name));
      expectFailure(await volume.get(name), "not_found");
      expect(succeeded(await volume.head(name))).toBeNull();
      expect([...(await held()).keys()]).toEqual([other]);
    });

    it("writes a name once: a second put of it, with the same bytes or other ones, is exists and changes nothing", async () => {
      const { volume, held } = await made();
      const bytes = random(20_000);
      const name = await store(volume, bytes);
      expectFailure(await volume.put(name, streamOf(bytes), bytes.length, await digestOf(bytes)), "exists");
      const other = random(30_000);
      expectFailure(await volume.put(name, chunked(other, 7_000), other.length, await digestOf(other)), "exists");
      expect(await bytesOf(await volume.get(name))).toEqual(bytes);
      expect(succeeded(await volume.head(name))).toEqual({ size: bytes.length });
      expect((await held()).size).toBe(1);
      expect(same((await held()).get(name), bytes)).toBe(true);
      // Once it is deleted the name is free again.
      succeeded(await volume.delete(name));
      succeeded(await volume.put(name, streamOf(other), other.length, await digestOf(other)));
      expect(await bytesOf(await volume.get(name))).toEqual(other);
    });

    it("stores one whole object when two puts of a name run at once, and tells the other exists", async () => {
      const { volume, held } = await made();
      for (let round = 0; round < 5; round++) {
        const name = newObjectName("vol", random);
        const first = random(120_000);
        const second = random(90_000);
        const results = await Promise.all([
          volume.put(name, chunked(first, 9_000), first.length, await digestOf(first)),
          volume.put(name, chunked(second, 9_000), second.length, await digestOf(second)),
        ]);
        expect(results.filter((each) => each.ok).length, `round ${round}`).toBe(1);
        const loser = results.find((each) => !each.ok);
        expect(loser).toBeDefined();
        if (loser !== undefined) {
          expectFailure(loser, "exists");
        }
        // Both callers agree which one stands: the bytes of the put that was told ok.
        const winner = results[0]?.ok === true ? first : second;
        expect(await bytesOf(await volume.get(name))).toEqual(winner);
        expect(same((await held()).get(name), winner)).toBe(true);
      }
      expect((await held()).size).toBe(5);
    });

    it("does not let a name that differs only in case replace an object", async () => {
      const { volume, held } = await made();
      const upper = "vol/CaseNameAbc";
      const lower = "vol/casenameabc";
      const bytes = random(2_000);
      const other = random(3_000);
      await store(volume, bytes, upper);
      // On a disk that tells the two apart they are two objects; on one that does not, the second is the first, which is exists. Never a replacement.
      const second = await volume.put(lower, streamOf(other), other.length, await digestOf(other));
      expect(await bytesOf(await volume.get(upper))).toEqual(bytes);
      expect(same((await held()).get(upper), bytes)).toBe(true);
      if (!second.ok) {
        expectFailure(second, "exists");
        expect((await held()).size).toBe(1);
      } else {
        expect(await bytesOf(await volume.get(lower))).toEqual(other);
      }
    });

    it("keeps what every put told ok when names that differ only in case are put at once: a disk that folds case has one file for them, never a replaced one", async () => {
      const { volume, held } = await made();
      for (let round = 0; round < 10; round++) {
        await putCaseVariantsAtOnce(volume, held, round);
      }
      // Ten rounds of real files at once: a machine busy with the other test files can take past the usual five seconds.
    }, 30_000);

    it("stores nothing for bytes that are not the digest, or not the length, given", async () => {
      const { volume, held } = await made();
      const bytes = random(20_000);
      const digest = await digestOf(bytes);
      const name = newObjectName("vol", random);
      expectFailure(await volume.put(name, streamOf(bytes), bytes.length, await digestOf(random(20_000))), "digest_mismatch");
      expectFailure(await volume.put(name, streamOf(bytes), bytes.length + 1, digest), "digest_mismatch");
      expectFailure(await volume.put(name, streamOf(bytes), bytes.length - 1, digest), "digest_mismatch");
      expect(succeeded(await volume.head(name))).toBeNull();
      expect((await held()).size).toBe(0);
      // And the name is still free to be written properly.
      succeeded(await volume.put(name, streamOf(bytes), bytes.length, digest));
      expect(await bytesOf(await volume.get(name))).toEqual(bytes);
    });

    it("keeps nothing of a put cut short, and takes the retry of it", async () => {
      const { volume, held } = await made();
      const bytes = random(400_000);
      const digest = await digestOf(bytes);
      const name = newObjectName("vol", random);
      const cut = await volume.put(name, cutShort(bytes, 100_000), bytes.length, digest);
      expect(cut.ok).toBe(false);
      expect(succeeded(await volume.head(name))).toBeNull();
      expect((await held()).size).toBe(0);
      succeeded(await volume.put(name, chunked(bytes, 65_536), bytes.length, digest));
      expect(await bytesOf(await volume.get(name))).toEqual(bytes);
    });

    it.skipIf(harness.unlisted)("takes names of up to four segments and lists them all, and refuses a name of more", async () => {
      const { volume } = await made();
      const deepest = "vol/a/b/c";
      await store(volume, random(10), deepest);
      await store(volume, random(11), "vol/a/d");
      expect(succeeded(await volume.list()).objects.map((each) => each.name)).toEqual([deepest, "vol/a/d"]);
      const bytes = random(10);
      const tooDeep = "vol/a/b/c/d";
      expect(isObjectName(tooDeep)).toBe(false);
      expectFailure(await volume.put(tooDeep, streamOf(bytes), bytes.length, await digestOf(bytes)), "invalid_name");
      expectFailure(await volume.get(tooDeep), "invalid_name");
      expect(succeeded(await volume.list()).objects.length).toBe(2);
    });

    it("answers a name that is not an object's name as invalid_name, to every call", async () => {
      const { volume } = await made();
      const bytes = random(10);
      for (const name of ["", "/vol/a", "vol//a", "vol/../a", "vol/a b", "vol/a.b", "vol/a?x=1", "a/b/c/d/e"]) {
        expect(isObjectName(name)).toBe(false);
        expectFailure(await volume.put(name, streamOf(bytes), bytes.length, await digestOf(bytes)), "invalid_name");
        expectFailure(await volume.get(name), "invalid_name");
        expectFailure(await volume.head(name), "invalid_name");
        expectFailure(await volume.delete(name), "invalid_name");
      }
      expectFailure(await volume.list({ after: "vol/a b" }), "invalid_name");
    });

    it.skipIf(harness.unlisted)("lists its objects in byte order of their names, a page at a time, resuming after any name", async () => {
      const { volume } = await made();
      // Names of mixed depth, where a slash sorts after a hyphen and before a digit.
      const names = ["vol/a1", "vol/b-x", "vol/b/y", "vol/b0", "vol/c", "vol/d/e/f", "vol/d/e0"];
      const sizes = new Map<string, number>();
      for (const name of [...names].reverse()) {
        const bytes = random(100 + names.indexOf(name));
        await store(volume, bytes, name);
        sizes.set(name, bytes.length);
      }
      const all = succeeded(await volume.list());
      expect(all.objects.map((each) => each.name)).toEqual(names);
      expect(all.objects.map((each) => each.size)).toEqual(names.map((name) => sizes.get(name)));
      expect(all.more).toBe(false);

      const walked: string[] = [];
      let after: string | undefined;
      for (let pages = 0; pages < 10; pages++) {
        const page = succeeded(await volume.list(after === undefined ? { limit: 3 } : { after, limit: 3 }));
        walked.push(...page.objects.map((each) => each.name));
        const last = page.objects.at(-1);
        if (!page.more || last === undefined) {
          break;
        }
        after = last.name;
      }
      expect(walked).toEqual(names);

      // After a name that is not there, and exactly as many as are left.
      expect(succeeded(await volume.list({ after: "vol/b" })).objects.map((each) => each.name)).toEqual(names.slice(1));
      expect(succeeded(await volume.list({ after: "vol/b-" })).objects.map((each) => each.name)).toEqual(names.slice(1));
      expect(succeeded(await volume.list({ after: "vol/b/y" })).objects.map((each) => each.name)).toEqual(names.slice(3));
      expect(succeeded(await volume.list({ after: "vol/c", limit: 2 }))).toMatchObject({ more: false });
      expect(succeeded(await volume.list({ limit: names.length })).more).toBe(false);
      expect(succeeded(await volume.list({ limit: names.length - 1 })).more).toBe(true);
      expect(succeeded(await volume.list({ after: "vol/d/e0" }))).toEqual({ objects: [], more: false });
      succeeded(await volume.delete("vol/c"));
      expect(succeeded(await volume.list()).objects.map((each) => each.name)).not.toContain("vol/c");
    });

    it.skipIf(harness.unlisted)("scans every object across pages, and lists none for an empty volume", async () => {
      const { volume } = await made();
      expect(succeeded(await volume.list())).toEqual({ objects: [], more: false });
      for (let each = 0; each < 5; each++) {
        await store(volume, random(10 + each));
      }
      const seen: string[] = [];
      const walk = scan(volume);
      for (let next = await walk.next(); !next.done; next = await walk.next()) {
        seen.push(next.value.name);
      }
      expect(seen.length).toBe(5);
      expect([...seen].sort()).toEqual(seen);
    });

    it("refuses a put the room it was given has no space for, stores nothing, and has room again after a delete", async () => {
      const { volume, held } = await made(1_000);
      const first = await store(volume, random(600));
      const name = newObjectName("vol", random);
      const bytes = random(600);
      expectFailure(await volume.put(name, streamOf(bytes), bytes.length, await digestOf(bytes)), "full");
      expect((await held()).size).toBe(1);
      expect(await volume.space()).toMatchObject({ used: 600, capacity: 1_000, state: "ready" });
      succeeded(await volume.delete(first));
      succeeded(await volume.put(name, streamOf(bytes), bytes.length, await digestOf(bytes)));
      expect(await volume.space()).toMatchObject({ used: 600, capacity: 1_000 });
    });

    it("says it is ready with nothing given, and fails no put for room", async () => {
      const { volume } = await made();
      expect((await volume.space()).state).toBe("ready");
      await store(volume, random(100_000));
    });

    it("answers a place that is away as unavailable to every call, says so, and is whole when it is back", async () => {
      const { volume, away, back, held } = await made();
      const bytes = random(30_000);
      const name = await store(volume, bytes);
      // The place is asked, not remembered: it is away before any call has found out.
      expect((await volume.space()).state).toBe("ready");
      await away();
      expect((await volume.space()).state).toBe("away");
      expectFailure(await volume.get(name), "unavailable");
      expectFailure(await volume.head(name), "unavailable");
      expectFailure(await volume.put(newObjectName("vol", random), streamOf(bytes), bytes.length, await digestOf(bytes)), "unavailable");
      expectFailure(await volume.delete(name), "unavailable");
      expectFailure(await volume.list(), "unavailable");
      expect((await volume.space()).state).toBe("away");
      await back();
      expect((await volume.space()).state).toBe("ready");
      expect(await bytesOf(await volume.get(name))).toEqual(bytes);
      expect((await held()).size).toBe(1);
    });
  });
}
