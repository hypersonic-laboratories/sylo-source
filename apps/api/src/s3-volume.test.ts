// `S3Volume` against a local S3 stand-in: the shared conformance suite every volume runs (volume.conformance), and what is particular to a bucket:
// the only headers a put sends, each store refusal as the volume's failure with nothing of the answer's text, a store that ignores a range, a listing
// that holds foreign keys, and one bucket holding two volumes.
import { createHash } from "node:crypto";
import { newObjectName, readAll, streamOf, type Volume, type VolumeFailure } from "@sylo/protocol/volume";
import { runVolumeConformance } from "@sylo/vectors/volume-conformance";
import { afterEach, describe, expect, it } from "vitest";
import { bucketStore } from "./blob-store.ts";
import { bucket } from "./s3.ts";
import { s3Volume } from "./s3-volume.ts";
import { S3StandIn, STANDIN_BUCKET, STANDIN_KEY } from "./test/s3-standin.ts";

function sha(input: Uint8Array): Uint8Array {
  return new Uint8Array(createHash("sha256").update(input).digest());
}

async function standIn(): Promise<S3StandIn> {
  const place = new S3StandIn();
  await place.start();
  return place;
}

function volumeIn(
  place: S3StandIn,
  options: { readonly prefix?: string; readonly capacity?: number; readonly id?: string; readonly style?: "path" | "virtual" } = {},
): Volume {
  const config = { endpoint: place.endpoint, bucket: STANDIN_BUCKET, region: "auto", ...STANDIN_KEY, style: options.style ?? "path" } as const;
  const used = (): number => [...place.objects.values()].reduce((sum, held) => sum + held.length, 0);
  return s3Volume({
    id: options.id ?? "cloud",
    kind: "cloud",
    bucket: bucket(config),
    ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
    ...(options.capacity === undefined ? {} : { room: { capacity: options.capacity, used } }),
  });
}

runVolumeConformance({
  name: "S3Volume against a local S3 stand-in",
  async make({ capacity }) {
    const place = await standIn();
    return {
      volume: volumeIn(place, { prefix: "vol", ...(capacity === undefined ? {} : { capacity }) }),
      held: async () => new Map([...place.objects].map(([name, held]) => [name, new Uint8Array(held)])),
      away: () => place.away(),
      back: async () => place.back(),
      close: () => place.stop(),
    };
  },
});

const bytes = new Uint8Array(5_000).map((_, index) => index % 251);
const random = (length: number): Uint8Array => crypto.getRandomValues(new Uint8Array(length));

describe("S3Volume", () => {
  const places: S3StandIn[] = [];
  afterEach(async () => {
    for (const each of places.splice(0)) {
      await each.stop();
    }
  });
  async function fresh(): Promise<S3StandIn> {
    const made = await standIn();
    places.push(made);
    return made;
  }

  it("sends a put with its length, its signed SHA-256 and the content type, and no object metadata or tag", async () => {
    const store = await fresh();
    const volume = volumeIn(store);
    const name = newObjectName("cloud", random);
    expect((await volume.put(name, streamOf(bytes), bytes.length, sha(bytes))).ok).toBe(true);
    const put = store.seen.find((request) => request.method === "PUT");
    expect(Object.keys(put?.headers ?? {}).sort()).toEqual(
      ["authorization", "connection", "content-length", "content-type", "host", "if-none-match", "x-amz-content-sha256", "x-amz-date"].sort(),
    );
    expect(put?.headers["content-type"]).toBe("application/octet-stream");
    expect(put?.headers["if-none-match"]).toBe("*");
    expect(put?.headers["x-amz-content-sha256"]).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(put?.path).toBe(`/${STANDIN_BUCKET}/${name}`);
  });

  it("answers each store refusal as a failure with its code and status, and nothing of what the store said", async () => {
    const store = await fresh();
    const volume = volumeIn(store);
    const name = newObjectName("cloud", random);
    const cases: { fault: { status: number; code?: string; retryAfter?: number }; code: VolumeFailure["code"]; retryAfter?: number }[] = [
      { fault: { status: 403, code: "AccessDenied" }, code: "unavailable" },
      { fault: { status: 403, code: "SignatureDoesNotMatch" }, code: "unavailable" },
      { fault: { status: 500, code: "InternalError" }, code: "unavailable" },
      { fault: { status: 503, code: "ServiceUnavailable" }, code: "unavailable" },
      // biome-ignore lint/security/noSecrets: an S3 error code, not a secret.
      { fault: { status: 404, code: "NoSuchBucket" }, code: "unavailable" },
      { fault: { status: 503, code: "SlowDown", retryAfter: 7 }, code: "rate_limited", retryAfter: 7 },
      { fault: { status: 429, code: "TooManyRequests" }, code: "rate_limited" },
      { fault: { status: 507, code: "InsufficientStorage" }, code: "full" },
      { fault: { status: 403, code: "XMinioStorageFull" }, code: "full" },
      { fault: { status: 413, code: "EntityTooLarge" }, code: "too_large" },
      { fault: { status: 400, code: "BadDigest" }, code: "digest_mismatch" },
      // biome-ignore lint/security/noSecrets: an S3 error code, not a secret.
      { fault: { status: 400, code: "XAmzContentSHA256Mismatch" }, code: "digest_mismatch" },
      { fault: { status: 400, code: "SomethingElse" }, code: "unavailable" },
      { fault: { status: 404, code: "NoSuchKey" }, code: "not_found" },
      { fault: { status: 412, code: "PreconditionFailed" }, code: "exists" },
      { fault: { status: 412 }, code: "exists" },
      // Another write of the name is under way: not known to be taken, so a retry's answer, with a pace, and never `exists`.
      { fault: { status: 409, code: "ConditionalRequestConflict" }, code: "rate_limited", retryAfter: 1 },
      { fault: { status: 409 }, code: "rate_limited", retryAfter: 1 },
    ];
    for (const { fault, code, retryAfter } of cases) {
      store.fail(fault, fault, fault);
      const results = [await volume.put(name, streamOf(bytes), bytes.length, sha(bytes)), await volume.list(), await volume.get(name)];
      for (const result of results) {
        expect(result.ok, JSON.stringify(fault)).toBe(false);
        if (!result.ok) {
          expect(result.failure.code, JSON.stringify(fault)).toBe(code);
          expect(result.failure.status).toBe(fault.status);
          expect(result.failure.retryAfter).toBe(retryAfter);
          const shown = JSON.stringify(result.failure);
          for (const secret of ["standin-secret", "127.0.0.1", name, STANDIN_BUCKET, "host key bytes"]) {
            expect(shown).not.toContain(secret);
          }
        }
      }
      expect(store.objects.size).toBe(0);
    }
  });

  it("reads a range whole from a store that ignores it only from a start of 0, cut to the end asked, and refuses a later start", async () => {
    const store = await fresh();
    const volume = volumeIn(store);
    const name = newObjectName("cloud", random);
    await volume.put(name, streamOf(bytes), bytes.length, sha(bytes));
    // This store sends the whole object with a 200 whatever the range.
    const original = store.objects.get(name);
    expect(original).toBeDefined();
    const ignoring = s3Volume({
      id: "cloud",
      bucket: {
        send: async (request) => {
          const { headers: _range, ...rest } = request;
          return bucket({ endpoint: store.endpoint, bucket: STANDIN_BUCKET, region: "auto", ...STANDIN_KEY, style: "path" }).send(rest);
        },
      },
    });
    const head = await ignoring.get(name, { start: 0, end: 10 });
    expect(head.ok && (await readAll(head.value))).toEqual(bytes.subarray(0, 10));
    const later = await ignoring.get(name, { start: 10, end: 20 });
    expect(later.ok ? "ok" : later.failure.code).toBe("unavailable");
  });

  it("lists only the keys that are its own objects' names under its prefix, and keeps two volumes in one bucket apart", async () => {
    const store = await fresh();
    const one = volumeIn(store, { prefix: "one", id: "one" });
    const two = volumeIn(store, { prefix: "two", id: "two" });
    const a = newObjectName("one", random);
    const b = newObjectName("two", random);
    await one.put(a, streamOf(bytes), bytes.length, sha(bytes));
    await two.put(b, streamOf(bytes), bytes.length, sha(bytes));
    // Keys another tool left: a console's folder marker and a name with a dot.
    store.objects.set("one/", Buffer.alloc(0));
    store.objects.set("one/readme.txt", Buffer.from("not ours"));
    const listed = await one.list();
    expect(listed.ok && listed.value.objects.map((each) => each.name)).toEqual([a]);
    const other = await two.list();
    expect(other.ok && other.value.objects.map((each) => each.name)).toEqual([b]);
  });

  it("takes only names under its own prefix, in every call, so a volume never reaches another's objects in the bucket", async () => {
    const store = await fresh();
    const one = volumeIn(store, { prefix: "one", id: "one" });
    const two = volumeIn(store, { prefix: "two", id: "two" });
    const theirs = newObjectName("two", random);
    await two.put(theirs, streamOf(bytes), bytes.length, sha(bytes));
    const before = store.seen.length;
    for (const result of [
      await one.put(newObjectName("two", random), streamOf(bytes), bytes.length, sha(bytes)),
      await one.get(theirs),
      await one.head(theirs),
      await one.delete(theirs),
    ]) {
      expect(result.ok ? "ok" : result.failure.code).toBe("invalid_name");
    }
    // Nothing was sent to the store for them, and the other volume's object is still there.
    expect(store.seen.length).toBe(before);
    expect(store.objects.has(theirs)).toBe(true);
  });

  it("asks the place for its state, so an unreachable bucket is away at once and ready again once it is back", async () => {
    const store = await fresh();
    const volume = volumeIn(store);
    expect((await volume.space()).state).toBe("ready");
    await store.away();
    expect((await volume.space()).state).toBe("away");
    store.back();
    expect((await volume.space()).state).toBe("ready");
  });

  it("serves the blob store's calls as it always did: bytes put and read back whole and by range, a missing object a 404, and a delete", async () => {
    const store = await fresh();
    const blobs = bucketStore(bucket({ endpoint: store.endpoint, bucket: STANDIN_BUCKET, region: "auto", ...STANDIN_KEY, style: "path" }));
    expect(blobs.volume).toBe("cloud");
    const { Readable } = await import("node:stream");
    await blobs.put("user/object-1", Readable.from([Buffer.from(bytes)]), bytes.length, sha(bytes));
    const chunks: Buffer[] = [];
    for await (const chunk of await blobs.get("user/object-1", 100, 50)) {
      chunks.push(chunk as Buffer);
    }
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(bytes.subarray(100, 150)));
    await blobs.delete("user/object-1");
    await expect(blobs.get("user/object-1", 0)).rejects.toMatchObject({ status: 404 });
  });
});
