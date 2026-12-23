// The bucket's request signing against AWS's own Signature Version 4 examples for S3, an object's address under Cloudflare R2's EU endpoint,
// and the blob store over HTTP against a fake that answers as R2 does: signatures, payload hashes, lengths, ranges and its error codes.
import { createHash, generateKeyPairSync } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkBlobs } from "./blob-check.ts";
import { bucketStore } from "./blob-store.ts";
import { loadConfig } from "./config.ts";
import { BucketError, bucket, EMPTY_SHA256, objectAddress, signer } from "./s3.ts";
import { S3StandIn, STANDIN_BUCKET, STANDIN_KEY } from "./test/s3-standin.ts";

// AWS's published example key, time and the signatures they give, from "Signature Calculations for the Authorization Header" in the S3 API
// reference: example values that sign nothing of ours.
const AWS = {
  // biome-ignore lint/security/noSecrets: AWS's published example access key id.
  accessKeyId: "AKIAIOSFODNN7EXAMPLE",
  // biome-ignore lint/security/noSecrets: AWS's published example secret key.
  secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  // biome-ignore lint/security/noSecrets: the signature AWS publishes for its GET Object example.
  getObject: "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
  // biome-ignore lint/security/noSecrets: the signature AWS publishes for its PUT Object example.
  putObject: "98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd",
  // biome-ignore lint/security/noSecrets: the signature AWS publishes for its GET Bucket Lifecycle example.
  lifecycle: "fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543",
  // biome-ignore lint/security/noSecrets: the signature AWS publishes for its list-objects example.
  list: "34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7",
} as const;
const TIME = Date.UTC(2013, 4, 24);
const SESSION = (() => {
  const jwk = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
  return { seed: String(jwk.d), publicKey: String(jwk.x) };
})();
const HOST = "examplebucket.s3.amazonaws.com";

function signatureOf(authorization: string | undefined): string | undefined {
  return (authorization ?? "").split("Signature=").at(1);
}

describe("Signature Version 4", () => {
  const sign = signer(AWS.accessKeyId, AWS.secret);
  const common = { host: HOST, time: TIME, region: "us-east-1", service: "s3" };

  it("signs AWS's GET Object example", () => {
    const headers = sign({ ...common, method: "GET", path: "/test.txt", query: "", headers: { range: "bytes=0-9" }, payloadHash: EMPTY_SHA256 });
    expect(headers.authorization).toBe(
      `AWS4-HMAC-SHA256 Credential=${AWS.accessKeyId}/20130524/us-east-1/s3/aws4_request, ` +
        `SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=${AWS.getObject}`,
    );
    expect(headers["x-amz-date"]).toBe("20130524T000000Z");
  });

  it("signs AWS's PUT Object example", () => {
    const payloadHash = createHash("sha256").update("Welcome to Amazon S3.").digest("hex");
    const headers = sign({
      ...common,
      method: "PUT",
      path: "/test%24file.text",
      query: "",
      headers: { date: "Fri, 24 May 2013 00:00:00 GMT", "x-amz-storage-class": "REDUCED_REDUNDANCY" },
      payloadHash,
    });
    expect(signatureOf(headers.authorization)).toBe(AWS.putObject);
  });

  it("signs AWS's GET Bucket Lifecycle and list-objects examples", () => {
    const lifecycle = sign({ ...common, method: "GET", path: "/", query: "lifecycle=", headers: {}, payloadHash: EMPTY_SHA256 });
    expect(signatureOf(lifecycle.authorization)).toBe(AWS.lifecycle);
    // biome-ignore lint/security/noSecrets: AWS's example query, not a secret.
    const list = sign({ ...common, method: "GET", path: "/", query: "max-keys=2&prefix=J", headers: {}, payloadHash: EMPTY_SHA256 });
    expect(signatureOf(list.authorization)).toBe(AWS.list);
  });
});

/** How the fake answers besides R2's own rules: refusing every request with a status, or ignoring the range a read asks for. */
interface Behaviour {
  refuse: number | undefined;
  ignoreRange: boolean;
}

/** An R2 refusal as R2 writes one: an XML body with its code, here carrying the fake's own secret to show none of it reaches an error. */
function refuse(outgoing: ServerResponse, status: number, code: string): void {
  outgoing.writeHead(status, { "content-type": "application/xml" });
  outgoing.end(`<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>test-secret</Message></Error>`);
}

/**
 * A fake of Cloudflare R2's S3 API as the backend uses it (R2's "S3 API compatibility" and "Error codes" pages): path-style addressing under
 * the account endpoint, Signature Version 4 for region `auto`, a PUT's Content-Length required (411 MissingContentLength) and its signed
 * SHA-256 checked (400 BadDigest), ranged reads answered 206 with Content-Range (416 InvalidRange past the end), 404 NoSuchKey or NoSuchBucket,
 * and a DELETE answered 204 whether or not the key was there.
 */
class FakeR2 {
  readonly objects = new Map<string, { readonly bytes: Buffer; readonly type: string }>();
  readonly seen: [string, string][] = [];
  readonly behaviour: Behaviour;
  readonly #bucket: string;
  readonly #verify = signer("test-key", "test-secret");

  constructor(bucketName: string, behaviour: Behaviour) {
    this.#bucket = bucketName;
    this.behaviour = behaviour;
  }

  handle(incoming: IncomingMessage, outgoing: ServerResponse, body: Buffer): void {
    const path = incoming.url ?? "";
    this.seen.push([incoming.method ?? "", path]);
    const hash = String(incoming.headers["x-amz-content-sha256"]);
    if (this.behaviour.refuse !== undefined) {
      refuse(outgoing, this.behaviour.refuse, "InternalError");
      return;
    }
    if (!this.#signedAsSent(incoming, hash)) {
      refuse(outgoing, 403, "SignatureDoesNotMatch");
      return;
    }
    if (!path.startsWith(`/${this.#bucket}/`)) {
      // biome-ignore lint/security/noSecrets: R2's error code, not a secret.
      refuse(outgoing, 404, "NoSuchBucket");
      return;
    }
    const key = path.slice(this.#bucket.length + 2);
    if (incoming.method === "PUT") {
      this.#put(key, incoming, body, outgoing);
    } else if (incoming.method === "GET") {
      this.#get(key, incoming.headers.range, outgoing);
    } else {
      this.objects.delete(key);
      outgoing.writeHead(204).end();
    }
  }

  #put(key: string, incoming: IncomingMessage, body: Buffer, outgoing: ServerResponse): void {
    if (incoming.headers["content-length"] === undefined) {
      refuse(outgoing, 411, "MissingContentLength");
      return;
    }
    if (createHash("sha256").update(body).digest("hex") !== incoming.headers["x-amz-content-sha256"]) {
      refuse(outgoing, 400, "BadDigest");
      return;
    }
    this.objects.set(key, { bytes: body, type: String(incoming.headers["content-type"] ?? "application/octet-stream") });
    outgoing.writeHead(200, { etag: '"0"' }).end();
  }

  #get(key: string, range: string | undefined, outgoing: ServerResponse): void {
    const stored = this.objects.get(key);
    if (stored === undefined) {
      refuse(outgoing, 404, "NoSuchKey");
      return;
    }
    const { bytes, type } = stored;
    if (range === undefined || this.behaviour.ignoreRange) {
      outgoing.writeHead(200, { "content-type": type, "content-length": String(bytes.length) }).end(bytes);
      return;
    }
    const [from = "", to = ""] = range.slice("bytes=".length).split("-");
    const first = Number(from);
    const last = to === "" ? bytes.length - 1 : Math.min(Number(to), bytes.length - 1);
    if (first >= bytes.length) {
      refuse(outgoing, 416, "InvalidRange");
      return;
    }
    const headers = { "content-type": type, "content-range": `bytes ${first}-${last}/${bytes.length}`, "content-length": String(last - first + 1) };
    outgoing.writeHead(206, headers).end(bytes.subarray(first, last + 1));
  }

  // Signs the request again as it arrived, for region `auto`, and compares: what the store sent is what it signed.
  #signedAsSent(incoming: IncomingMessage, payloadHash: string): boolean {
    const signed = (incoming.headers.authorization ?? "").split("SignedHeaders=").at(1) ?? "";
    const names = signed.slice(0, signed.indexOf(",")).split(";");
    const own = new Set(["host", "x-amz-date", "x-amz-content-sha256"]);
    const headers = Object.fromEntries(names.filter((name) => !own.has(name)).map((name) => [name, String(incoming.headers[name])]));
    const digits = String(incoming.headers["x-amz-date"]).replace(/\D/g, "");
    const part = (from: number, to: number): number => Number(digits.slice(from, to));
    const time = Date.UTC(part(0, 4), part(4, 6) - 1, part(6, 8), part(8, 10), part(10, 12), part(12, 14));
    const again = this.#verify({
      method: incoming.method ?? "",
      host: String(incoming.headers.host),
      path: incoming.url ?? "",
      query: "",
      headers,
      payloadHash,
      time,
      region: "auto",
      service: "s3",
    });
    return again.authorization === incoming.headers.authorization;
  }
}

describe("an object's address", () => {
  it("is path-style under an R2 account's EU endpoint, the bucket first in the path, by default", () => {
    // An R2 account id is 32 hex characters; its EU jurisdiction's endpoint puts `eu` after it.
    // biome-ignore lint/security/noSecrets: a made-up account id, not a secret.
    const host = `${"0123456789abcdef".repeat(2)}.eu.r2.cloudflarestorage.com`;
    const endpoint = `https://${host}`;
    const config = loadConfig({
      SYLO_ENV: "staging",
      EDGE_URL: "https://edge.example.com",
      // biome-ignore lint/security/noSecrets: a made-up database address for a config the test reads, never connected to.
      DATABASE_URL: "postgresql://sylo:password@postgres.example.invalid:5432/railway",
      DATABASE_TLS: "off",
      SESSION_TOKEN_KEY: `session-1:${SESSION.seed}`,
      SESSION_TOKEN_KEYS: JSON.stringify({ "session-1": SESSION.publicKey }),
      SERVICE_KEYS: JSON.stringify({ "edge-1": SESSION.publicKey }),
      BLOB_ENDPOINT: endpoint,
      BLOB_BUCKET: "sylo-staging-blobs",
      BLOB_REGION: "auto",
      BLOB_ACCESS_KEY_ID: "test-key",
      BLOB_SECRET_ACCESS_KEY: "test-secret",
    });
    if (config.blobs === undefined) {
      throw new Error("the bucket's variables made no bucket");
    }
    expect(objectAddress(config.blobs, "user/object")).toEqual({
      hostname: host,
      port: "",
      host,
      path: "/sylo-staging-blobs/user/object",
    });
    expect(objectAddress({ ...config.blobs, style: "virtual" }, "user/object")).toMatchObject({
      host: `sylo-staging-blobs.${host}`,
      path: "/user/object",
    });
    // The US jurisdiction's endpoint, which production's bucket answers at, differs only in that label of the host.
    const us = host.replace(".eu.", ".us.");
    expect(objectAddress({ ...config.blobs, endpoint: `https://${us}` }, "user/object")).toMatchObject({ host: us, path: "/sylo-staging-blobs/user/object" });
  });
});

describe("the blob store in R2", () => {
  const behaviour: Behaviour = { refuse: undefined, ignoreRange: false };
  const r2 = new FakeR2("sylo-staging-blobs", behaviour);
  let server: Server;
  let endpoint = "";

  beforeAll(async () => {
    server = createServer((incoming, outgoing) => {
      const chunks: Buffer[] = [];
      incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
      incoming.on("end", () => r2.handle(incoming, outgoing, Buffer.concat(chunks)));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    endpoint = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const config = (region = "auto") => ({
    endpoint,
    bucket: "sylo-staging-blobs",
    region,
    accessKeyId: "test-key",
    secretAccessKey: "test-secret",
    style: "path" as const,
  });
  const store = (region?: string) => bucketStore(bucket(config(region)));
  const text = async (stream: Readable) => {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.from(chunk as Uint8Array));
    }
    return Buffer.concat(chunks).toString();
  };
  const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest();

  it("puts bytes with their length and signed SHA-256, reads them from an offset and by range, and deletes them", async () => {
    const bytes = Buffer.from("header|payload");
    await store().put("user/object-1", Readable.from([bytes]), bytes.length, sha256(bytes));
    expect(r2.objects.get("user/object-1")).toEqual({ bytes, type: "application/octet-stream" });
    expect(await text(await store().get("user/object-1", 7))).toBe("payload");
    expect(await text(await store().get("user/object-1", 7, 3))).toBe("pay");
    await store().delete("user/object-1");
    await store().delete("user/object-1");
    expect(r2.objects.has("user/object-1")).toBe(false);
    await expect(store().get("user/object-1", 0)).rejects.toMatchObject({ status: 404 });
    expect(r2.seen.slice(0, 5)).toEqual([
      ["PUT", "/sylo-staging-blobs/user/object-1"],
      ["GET", "/sylo-staging-blobs/user/object-1"],
      ["GET", "/sylo-staging-blobs/user/object-1"],
      ["DELETE", "/sylo-staging-blobs/user/object-1"],
      ["DELETE", "/sylo-staging-blobs/user/object-1"],
    ]);
  });

  it("is refused for bytes that aren't the SHA-256 it signed, for a region other than auto, and past an object's end", async () => {
    await expect(store().put("user/object-2", Readable.from([Buffer.from("x")]), 1, new Uint8Array(32))).rejects.toMatchObject({ status: 400 });
    const bytes = Buffer.from("abc");
    await expect(store("eu-west-1").put("user/object-3", Readable.from([bytes]), 3, sha256(bytes))).rejects.toMatchObject({ status: 403 });
    await store().put("user/object-3", Readable.from([bytes]), 3, sha256(bytes));
    await expect(store().get("user/object-3", 3)).rejects.toMatchObject({ status: 416 });
    await expect(store().delete("../elsewhere")).rejects.toThrow();
  });

  it("passes the blob check's round trip, and the check names the step that fails and the status alone, a token that can't list among them", async () => {
    const standIn = new S3StandIn();
    await standIn.start();
    try {
      const lines: string[] = [];
      const out = { write: (line: string) => lines.push(line) };
      const at = (region: string) => bucketStore(bucket({ endpoint: standIn.endpoint, bucket: STANDIN_BUCKET, region, ...STANDIN_KEY, style: "path" }));
      expect(await checkBlobs(at("auto"), out)).toBe(true);
      expect(lines).toEqual(["put: ok", "get: ok", "get by range: ok", "delete: ok", "gone: ok", "list: ok"]);
      lines.length = 0;
      expect(await checkBlobs(at("eu-west-1"), out)).toBe(false);
      expect(lines).toEqual(["put: failed, the bucket answered 403"]);
      lines.length = 0;
      const unlisted = { ...at("auto"), namesOf: () => Promise.reject(new BucketError(403)) };
      expect(await checkBlobs(unlisted, out)).toBe(false);
      expect(lines.at(-1)).toBe("list: failed, the bucket answered 403");
      expect(standIn.objects.size).toBe(0);
    } finally {
      await standIn.stop();
    }
  });

  it("fails with the status alone, carrying none of what R2 said; a range R2 ignored is caught", async () => {
    behaviour.refuse = 503;
    try {
      const failed = await store()
        .put("user/object-4", Readable.from([Buffer.from("x")]), 1, sha256(Buffer.from("x")))
        .catch((error: unknown) => error);
      expect(failed).toBeInstanceOf(BucketError);
      expect(failed).toMatchObject({ code: "bucket.failed", status: 503 });
      expect(JSON.stringify(failed) + String((failed as Error).message)).not.toContain("test-secret");
    } finally {
      behaviour.refuse = undefined;
    }
    const bytes = Buffer.from("abc");
    await store().put("user/object-5", Readable.from([bytes]), 3, sha256(bytes));
    behaviour.ignoreRange = true;
    try {
      await expect(store().get("user/object-5", 1)).rejects.toBeInstanceOf(BucketError);
    } finally {
      behaviour.ignoreRange = false;
    }
  });
});
