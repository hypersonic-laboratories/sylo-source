// A home's blobs over a disk service, here a stand-in for the folder workerd serves (apps/home's tests run the real one): stored once by id,
// read back byte for byte, deleted once per key with a tombstone kept, and refused when they aren't the envelope their id needs.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { type Sylo, syloStub } from "../sylo.ts";
import { TestPerson } from "../test-backend.ts";
import { FakeDisk as TimedDisk } from "../test-disk.ts";
import { envelopeContext } from "./backend.ts";
import { BlobPlaces } from "./blob-places.ts";
import { homeVolume, LocalBlobs } from "./blobs.ts";
import { keepDisk } from "./disk.ts";

const person = new TestPerson();
const context = envelopeContext(SyloCrypto.instantiate(cryptoModule, { environment: "local" }));

function anyStorage(): DurableObjectStub<Sylo> {
  return syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
}

/** A writable disk service as workerd's answers: PUT writes a file, GET reads it or 404, DELETE removes it. */
class FakeDisk {
  readonly files = new Map<string, Uint8Array>();

  async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    if (request.method === "PUT") {
      this.files.set(path, new Uint8Array(await request.arrayBuffer()));
      return new Response(null, { status: 204 });
    }
    if (request.method === "DELETE") {
      return new Response(null, { status: this.files.delete(path) ? 204 : 404 });
    }
    const file = this.files.get(path);
    return file === undefined ? new Response(null, { status: 404 }) : new Response(file);
  }
}

function blob(id: string, text = "a file's sealed bytes"): Uint8Array {
  return person.seal("conversation", { use: "blob", scope: "conversation", id }, text);
}

describe("LocalBlobs", () => {
  it("stores a blob once, reads it back byte for byte, and answers the same bytes again as the first time", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const disk = new FakeDisk();
      const blobs = new LocalBlobs(state.storage, new BlobPlaces(state.storage, undefined, homeVolume({ HOME_BLOBS: disk as unknown as Fetcher })), context);
      const envelope = blob("blob-1");
      const put = await blobs.put("blob-1", envelope);
      expect(put).toMatchObject({ ok: true, body: { id: "blob-1", scope: "conversation", size: envelope.length } });
      expect([...disk.files.keys()]).toEqual(["/bl/blob-1"]);
      expect(await blobs.get("blob-1")).toEqual({ ok: true, body: envelope });
      expect(await blobs.put("blob-1", envelope)).toEqual(put);
      expect(await blobs.put("blob-1", blob("blob-1", "other bytes"))).toMatchObject({ ok: false, status: 409, code: "blob_exists" });
      expect(blobs.counted()).toEqual({ used: envelope.length, memory: 0, files: 0 });
    });
  });

  it("takes no new blob while the agent says the drive is low, answers one it holds as before, deletes, and takes them again once there's room", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const disk = new FakeDisk();
      const blobs = new LocalBlobs(state.storage, new BlobPlaces(state.storage, undefined, homeVolume({ HOME_BLOBS: disk as unknown as Fetcher })), context);
      const kept = blob("blob-kept");
      const put = await blobs.put("blob-kept", kept);
      keepDisk(state.storage.kv, "low");
      expect(await blobs.put("blob-new", blob("blob-new"))).toEqual({ ok: false, status: 507, code: "disk_full" });
      expect([...disk.files.keys()]).toEqual(["/bl/blob-kept"]);
      expect(await blobs.put("blob-kept", kept)).toEqual(put);
      expect(await blobs.delete("blob-kept", "idem-low-1")).toEqual({ ok: true, body: {} });
      keepDisk(state.storage.kv, "room");
      expect(await blobs.put("blob-new", blob("blob-new"))).toMatchObject({ ok: true, body: { id: "blob-new" } });
    });
  });

  it("keeps the first of two uploads of one id at once: one answer, one file, and the file is the bytes the row names", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const disk = new FakeDisk();
      const blobs = new LocalBlobs(state.storage, new BlobPlaces(state.storage, undefined, homeVolume({ HOME_BLOBS: disk as unknown as Fetcher })), context);
      const first = blob("blob-race", "first bytes");
      const second = blob("blob-race", "second bytes, not the first");
      const answers = await Promise.all([blobs.put("blob-race", first), blobs.put("blob-race", second)]);
      expect(answers.filter((each) => each.ok).length).toBe(1);
      expect(answers.find((each) => !each.ok)).toMatchObject({ status: 409, code: "blob_exists" });
      const winner = answers[0]?.ok === true ? first : second;
      expect(disk.files.get("/bl/blob-race")).toEqual(winner);
      expect(await blobs.get("blob-race")).toEqual({ ok: true, body: winner });
      expect(blobs.counted().used).toBe(winner.length);
    });
  });

  it("writes over a file no row names, which a crash between the file and its row leaves, and keeps one that holds the same bytes", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const disk = new FakeDisk();
      const blobs = new LocalBlobs(state.storage, new BlobPlaces(state.storage, undefined, homeVolume({ HOME_BLOBS: disk as unknown as Fetcher })), context);
      disk.files.set("/bl/blob-orphan", new Uint8Array([9, 9, 9]));
      const envelope = blob("blob-orphan");
      expect(await blobs.put("blob-orphan", envelope)).toMatchObject({ ok: true });
      expect(disk.files.get("/bl/blob-orphan")).toEqual(envelope);
      const again = blob("blob-orphan-2");
      disk.files.set("/bl/blob-orphan-2", again);
      expect(await blobs.put("blob-orphan-2", again)).toMatchObject({ ok: true });
      expect(await blobs.get("blob-orphan-2")).toEqual({ ok: true, body: again });
    });
  });

  it("refuses an id that differs from a stored one only in case, which would replace its file on a case-insensitive disk", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const disk = new FakeDisk();
      const blobs = new LocalBlobs(state.storage, new BlobPlaces(state.storage, undefined, homeVolume({ HOME_BLOBS: disk as unknown as Fetcher })), context);
      const envelope = blob("blobCase");
      await blobs.put("blobCase", envelope);
      expect(await blobs.put("BLOBcase", blob("BLOBcase", "other"))).toMatchObject({ ok: false, status: 409, code: "blob_exists" });
      expect([...disk.files.keys()]).toEqual(["/bl/blobCase"]);
      expect(await blobs.get("blobCase")).toEqual({ ok: true, body: envelope });
    });
  });

  it("deletes once per key and keeps a tombstone, so the id is never written again with other bytes", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const disk = new FakeDisk();
      const blobs = new LocalBlobs(state.storage, new BlobPlaces(state.storage, undefined, homeVolume({ HOME_BLOBS: disk as unknown as Fetcher })), context);
      const envelope = blob("blob-2");
      await blobs.put("blob-2", envelope);
      expect(await blobs.delete("blob-2", "idem-1")).toEqual({ ok: true, body: {} });
      expect(disk.files.size).toBe(0);
      expect(await blobs.get("blob-2")).toMatchObject({ ok: false, status: 404, code: "blob_not_found" });
      expect(await blobs.delete("blob-2", "idem-1")).toEqual({ ok: true, body: {} });
      expect(await blobs.delete("blob-3", "idem-1")).toMatchObject({ ok: false, status: 409, code: "id_reused" });
      // The first upload again is answered as before and stays deleted; other bytes are refused.
      expect(await blobs.put("blob-2", envelope)).toMatchObject({ ok: true });
      expect(await blobs.get("blob-2")).toMatchObject({ code: "blob_not_found" });
      expect(await blobs.put("blob-2", blob("blob-2", "other"))).toMatchObject({ code: "blob_exists" });
      // One never stored is answered as deleted, and its key isn't kept.
      expect(await blobs.delete("blob-4", "idem-2")).toEqual({ ok: true, body: {} });
      expect(await blobs.delete("blob-5", "idem-2")).toEqual({ ok: true, body: {} });
      // The tombstone is kept for good, so it counts as the backend counts one: the smaller of 256 and what it replaced (rule 79).
      expect(blobs.counted().used).toBe(Math.min(256, envelope.length));
    });
  });

  it("refuses what isn't an envelope, one sealed for another id or as a record, a bad id, and says unavailable without its folder", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const disk = new FakeDisk();
      const blobs = new LocalBlobs(state.storage, new BlobPlaces(state.storage, undefined, homeVolume({ HOME_BLOBS: disk as unknown as Fetcher })), context);
      expect(await blobs.put("blob-6", new Uint8Array([1, 2, 3]))).toMatchObject({ ok: false, status: 400, code: "invalid_envelope" });
      expect(await blobs.put("blob-6", blob("blob-7"))).toMatchObject({ code: "wrong_context" });
      const record = person.seal("core", { use: "record", scope: "core", kind: "note", id: "blob-6", version: 1 }, "{}");
      expect(await blobs.put("blob-6", record)).toMatchObject({ code: "wrong_context" });
      expect(await blobs.put("../up", blob("../up"))).toMatchObject({ code: "invalid_request" });
      expect(disk.files.size).toBe(0);
      const without = new LocalBlobs(state.storage, new BlobPlaces(state.storage, undefined, undefined), context);
      expect(await without.put("blob-8", blob("blob-8"))).toMatchObject({ ok: false, status: 503, code: "unavailable" });
    });
  });

  it("takes the files of an import and the uploads of the store through one set of turns: a file left by a crash is replaced once, whoever finds it", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const disk = new TimedDisk();
      // Every call is answered a moment later, so that two writers would be found between each other's steps.
      disk.before = () => new Promise((resolve) => setTimeout(resolve, 2));
      const blobs = new LocalBlobs(state.storage, new BlobPlaces(state.storage, undefined, homeVolume({ HOME_BLOBS: disk as unknown as Fetcher })), context);
      // The store and an import's files are written through its one volume of the folder.
      const files = blobs.files();
      expect(files).toBeDefined();
      expect(new LocalBlobs(state.storage, new BlobPlaces(state.storage, undefined, undefined), context).files()).toBeUndefined();
      const envelope = blob("blob-shared");
      disk.files.set("bl/blob-shared", new Uint8Array([9, 9, 9]));
      const [stored, written] = await Promise.all([
        blobs.put("blob-shared", envelope),
        files?.put("blob-shared", envelope).then(
          () => "written",
          () => "failed",
        ),
      ]);
      expect([stored.ok, written]).toEqual([true, "written"]);
      expect(disk.files.get("bl/blob-shared")).toEqual(envelope);
      expect(await blobs.get("blob-shared")).toEqual({ ok: true, body: envelope });
    });
  });
});
