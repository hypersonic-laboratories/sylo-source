// The blob routes over a folder (`diskStore`, a backend with no S3 server) against the real backend and crypto core: an upload lands as one file
// named by its object, holding exactly the bytes checked, is read back whole from its header on, and leaves the folder once its delete commits;
// a read the client walks away from lets go of its file at once.
import { readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type BlobStore, diskStore } from "../blob-store.ts";
import { startBackend, type TestBackend } from "../test/backend.ts";
import { realCore } from "../test/core.ts";
import { asApp, enrollPerson, headerOf, ok, type Person, proven, request } from "../test/sylo.ts";

let backend: TestBackend;
let parent: string;
let folder: string;
/** Every stream the folder's store gave a read, in order. */
const opened: Readable[] = [];

beforeAll(async () => {
  parent = await mkdtemp(join(tmpdir(), "blob-disk-"));
  folder = join(parent, "blobs");
  await mkdir(folder);
  const store = diskStore(folder);
  const watched: BlobStore = {
    ...store,
    async get(name, start, length) {
      const stream = await store.get(name, start, length);
      opened.push(stream);
      return stream;
    },
  };
  backend = await startBackend({ core: await realCore(), blobs: watched, devNames: ["blob-disk-1", "blob-disk-2", "blob-disk-3"] });
});
afterAll(async () => {
  await backend.close();
  await rm(parent, { recursive: true, force: true, maxRetries: 10 });
});

/** Every file under a folder, by its path from it. */
function filesUnder(at: string, prefix = ""): string[] {
  return readdirSync(at, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(join(at, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`],
  );
}

function sealBlob(person: Person, id: string, text: string): Uint8Array {
  return ok(
    person.device.seal({
      chain: person.chain,
      scope: "conversation",
      ctx: { use: "blob", scope: "conversation", id },
      plaintext: new TextEncoder().encode(text),
      now: backend.clock.now,
    }),
  ).envelope;
}

describe("blobs in a folder", () => {
  it("keeps an upload as one file under its object's name, serves it back whole, and removes the file once its delete commits", async () => {
    const person = await enrollPerson(backend, "blob-disk-1");
    const envelope = sealBlob(person, "d1", "a photo kept on this machine");
    const put = await backend.send(proven(person, request("PUT", "/v1/blobs/d1", envelope)));
    expect(put.json).toEqual({ id: "d1", scope: "conversation", size: envelope.length, at: backend.clock.now });

    const rows = await backend.pool.query("SELECT object, volume FROM api.blobs WHERE id = 'd1'");
    const { object, volume } = rows.rows[0] as { object: string; volume: string };
    expect(volume).toBe("cloud");
    // The one file is the object, named as its row says, holding the very bytes uploaded; nothing is left of the put that wrote it.
    expect(filesUnder(folder)).toEqual([object]);
    expect(new Uint8Array(readFileSync(join(folder, ...object.split("/"))))).toEqual(envelope);

    // Read from the header on: the row's header, then the folder's bytes from where the first header ended.
    const read = await backend.send(asApp(person, request("GET", "/v1/blobs/d1")));
    expect([read.status, read.headers["content-type"]]).toEqual([200, "application/octet-stream"]);
    expect(read.body).toEqual(envelope);

    const removed = await backend.send(proven(person, request("DELETE", `/v1/blobs/d1?idem=${encodeBase64url(new Uint8Array(16).fill(7))}`)));
    expect(removed.json).toEqual({});
    expect(filesUnder(folder)).toEqual([]);
  });

  it("refuses an upload while the folder is away, writing no row, and takes it once the folder is back", async () => {
    const person = await enrollPerson(backend, "blob-disk-2");
    const envelope = sealBlob(person, "d2", "kept once the disk is back");
    await rename(folder, join(parent, "aside"));
    try {
      // A failure that isn't a refusal (rule 8): the request may be retried.
      const refused = await backend.send(proven(person, request("PUT", "/v1/blobs/d2", envelope)));
      expect([refused.status, refused.json]).toEqual([500, { error: "internal" }]);
      expect((await backend.pool.query("SELECT 1 FROM api.blobs WHERE id = 'd2'")).rowCount).toBe(0);
    } finally {
      await rename(join(parent, "aside"), folder);
    }
    expect((await backend.send(proven(person, request("PUT", "/v1/blobs/d2", envelope)))).status).toBe(200);
    expect((await backend.send(asApp(person, request("GET", "/v1/blobs/d2")))).body).toEqual(envelope);
  });

  it("lets go of a read's file as soon as the client goes away, not when the stream is collected", async () => {
    const person = await enrollPerson(backend, "blob-disk-3");
    // 20 MiB, far more than the connection's buffers hold, so the client leaves while most of the file is still unread.
    const header = headerOf(person.crypto, sealBlob(person, "d3", "x"));
    const envelope = new Uint8Array(header.length + 320 * 65_552);
    envelope.set(header);
    envelope.fill(9, header.length);
    expect((await backend.send({ ...proven(person, request("PUT", "/v1/blobs/d3", envelope)), chunked: true })).status).toBe(200);
    const read = asApp(person, request("GET", "/v1/blobs/d3"));
    const before = opened.length;
    const url = new URL(backend.url);
    await new Promise<void>((resolve, reject) => {
      const sent = httpRequest(
        { host: url.hostname, port: url.port, method: "GET", path: read.target, headers: Object.fromEntries(read.headers ?? []), agent: false },
        (response) => {
          expect(response.statusCode).toBe(200);
          response.once("data", () => {
            response.destroy();
            resolve();
          });
        },
      );
      sent.on("error", reject);
      sent.end();
    });
    const stream = opened[before];
    expect(stream).toBeDefined();
    await vi.waitFor(() => expect(stream?.destroyed).toBe(true), { timeout: 5_000 });
    expect(stream?.readableEnded).toBe(false);
  });
});
