// `api.blobs.volume` (the Drive spec, section 2.2): every blob is written with the volume of the store that holds its object, `cloud` for the
// backend's own bucket, and a blob whose row names another volume is never read from this one by another's name.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type BlobStore, memoryStore } from "../blob-store.ts";
import { BucketError } from "../s3.ts";
import { startBackend, type TestBackend } from "../test/backend.ts";
import { realCore } from "../test/core.ts";
import { asApp, enrollPerson, ok, proven, request } from "../test/sylo.ts";

let backend: TestBackend;
const store = memoryStore();
// A store that answers the next puts as another write of the name still under way (the S3 conflict), as many times as `conflicts` says.
const flaky = { conflicts: 0, tried: 0, names: [] as string[] };
const flakyStore: BlobStore & { readonly objects: Map<string, Uint8Array> } = {
  ...(store.volume === undefined ? {} : { volume: store.volume }),
  objects: store.objects,
  async put(name, body, length, sha256) {
    flaky.tried++;
    flaky.names.push(name);
    if (flaky.conflicts > 0) {
      flaky.conflicts--;
      body.destroy();
      throw new BucketError(409, { retryAfter: 1 });
    }
    return store.put(name, body, length, sha256);
  },
  get: (name, start, length) => store.get(name, start, length),
  delete: (name) => store.delete(name),
  namesOf: (owner) => store.namesOf(owner),
};

beforeAll(async () => {
  backend = await startBackend({ core: await realCore(), blobs: flakyStore, devNames: ["blob-volume-1", "blob-volume-2"] });
});
afterAll(() => backend.close());

describe("a blob's volume", () => {
  it("is the cloud's for every blob written, and reads stay on the volume a row names", async () => {
    const person = await enrollPerson(backend, "blob-volume-1");
    const seal = (id: string) =>
      ok(
        person.device.seal({
          chain: person.chain,
          scope: "conversation",
          ctx: { use: "blob", scope: "conversation", id },
          plaintext: new TextEncoder().encode(id),
          now: backend.clock.now,
        }),
      ).envelope;
    const sealed = new Map([
      ["v1", seal("v1")],
      ["v2", seal("v2")],
    ]);
    for (const [id, envelope] of sealed) {
      expect((await backend.send(proven(person, request("PUT", `/v1/blobs/${id}`, envelope)))).status).toBe(200);
    }
    const volumes = async () => (await backend.pool.query("SELECT id, volume FROM api.blobs ORDER BY id")).rows;
    expect(await volumes()).toEqual([
      { id: "v1", volume: "cloud" },
      { id: "v2", volume: "cloud" },
    ]);
    expect((await backend.send(asApp(person, request("GET", "/v1/blobs/v1")))).body).toEqual(sealed.get("v1"));

    // A row that says another volume holds the object is not read from this one; the other blob still is.
    await backend.pool.query("UPDATE api.blobs SET volume = $1 WHERE id = 'v2'", [encodeBase64url(new Uint8Array(16).fill(5))]);
    // The answer is begun and then ended with no bytes of it, as it is when the bucket fails to read.
    await expect(backend.send(asApp(person, request("GET", "/v1/blobs/v2")))).rejects.toThrow();
    expect((await backend.send(asApp(person, request("GET", "/v1/blobs/v1")))).body).toEqual(sealed.get("v1"));

    // A delete goes to the volume its row names: the object of one this backend does not hold is left alone, and the held one's is removed.
    const objects = async () => (await backend.pool.query("SELECT id, object FROM api.blobs ORDER BY id")).rows as { id: string; object: string }[];
    const [first, second] = await objects();
    expect(store.objects.has(String(first?.object)) && store.objects.has(String(second?.object))).toBe(true);
    for (const [id, key] of [
      ["v1", encodeBase64url(new Uint8Array(16).fill(1))],
      ["v2", encodeBase64url(new Uint8Array(16).fill(2))],
    ] as const) {
      expect((await backend.send(proven(person, request("DELETE", `/v1/blobs/${id}?idem=${key}`)))).json).toEqual({});
    }
    expect(store.objects.has(String(first?.object))).toBe(false);
    expect(store.objects.has(String(second?.object))).toBe(true);
  });

  it("asks a store again, under a new name, when it says another write of the name is still under way, and gives up when it keeps saying so", async () => {
    const person = await enrollPerson(backend, "blob-volume-2");
    const seal = (id: string) =>
      ok(
        person.device.seal({
          chain: person.chain,
          scope: "conversation",
          ctx: { use: "blob", scope: "conversation", id },
          plaintext: new TextEncoder().encode(id),
          now: backend.clock.now,
        }),
      ).envelope;
    const before = store.objects.size;
    flaky.conflicts = 2;
    flaky.tried = 0;
    flaky.names = [];
    expect((await backend.send(proven(person, request("PUT", "/v1/blobs/c1", seal("c1"))))).status).toBe(200);
    expect(flaky.tried).toBe(3);
    // Each try is under a name of its own: another write of a name that is under way is no reason to ask for that name again.
    expect(new Set(flaky.names).size).toBe(3);
    expect(store.objects.size).toBe(before + 1);
    // A store that never settles it is a failure of the store, as any other, after the attempts.
    flaky.conflicts = 10;
    flaky.tried = 0;
    const refused = await backend.send(proven(person, request("PUT", "/v1/blobs/c2", seal("c2")))).then(
      (answer) => answer.status,
      () => "failed",
    );
    expect(refused).not.toBe(200);
    expect(flaky.tried).toBe(3);
    expect(store.objects.size).toBe(before + 1);
    flaky.conflicts = 0;
  });
});
