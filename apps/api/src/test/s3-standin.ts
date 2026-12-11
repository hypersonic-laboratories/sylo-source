// A local stand-in for an S3-compatible store as Sylo's volumes use one (Cloudflare R2's S3 API, and what Wasabi, Backblaze B2 and MinIO share with it):
// path-style addressing under one bucket, Signature Version 4 checked as it arrived, a PUT's Content-Length required and its signed SHA-256 checked
// (400 BadDigest) before anything is kept, a PUT with `If-None-Match: *` refused (412 PreconditionFailed) for a key that is there, a PUT cut short kept nowhere, ranged reads (206 with Content-Range, 416 InvalidRange), HEAD, a DELETE
// answered 204 whether or not the key was there, and ListObjectsV2 with prefix, start-after and max-keys in byte order of the keys.
// Its faults are the tests': a place that is away (every connection dropped), and the next requests answered with a chosen status and code.
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { signer } from "../s3.ts";

export const STANDIN_BUCKET = "volumes";
export const STANDIN_KEY = { accessKeyId: "standin-key", secretAccessKey: "standin-secret" } as const;
const REGION = "auto";
// biome-ignore lint/security/noSecrets: an S3 error code, not a secret.
const NO_SUCH_BUCKET = "NoSuchBucket";

/** An answer the stand-in gives instead of serving the next request: the status, the S3 code in its body, and a Retry-After. */
export interface Fault {
  readonly status: number;
  readonly code?: string;
  readonly retryAfter?: number;
}

function xml(outgoing: ServerResponse, status: number, code: string, headers: Record<string, string> = {}): void {
  outgoing.writeHead(status, { "content-type": "application/xml", ...headers });
  outgoing.end(`<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>standin-secret host key bytes</Message></Error>`);
}

export class S3StandIn {
  readonly objects = new Map<string, Buffer>();
  /** Every request as it came, for what was sent: its method, path, and header names. */
  readonly seen: { readonly method: string; readonly path: string; readonly headers: Record<string, string | string[] | undefined> }[] = [];
  readonly #faults: Fault[] = [];
  readonly #verify = signer(STANDIN_KEY.accessKeyId, STANDIN_KEY.secretAccessKey);
  readonly #server: Server;
  #port = 0;
  #away: boolean = false;

  constructor() {
    this.#server = this.#make();
  }

  #make(): Server {
    return createServer((incoming, outgoing) => {
      if (this.#away) {
        incoming.socket.destroy();
        return;
      }
      this.#serve(incoming, outgoing);
    });
  }

  get endpoint(): string {
    return `http://127.0.0.1:${this.#port}`;
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.#server.listen(this.#port, "127.0.0.1", resolve));
    this.#port = (this.#server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  /** The next request is answered with this fault, and then those after it as they come. */
  fail(...faults: Fault[]): void {
    this.#faults.push(...faults);
  }

  /** Every connection is dropped, as an unreachable store's is, until it is brought back. */
  async away(): Promise<void> {
    this.#away = true;
    this.#server.closeAllConnections();
  }

  back(): void {
    this.#away = false;
  }

  #serve(incoming: IncomingMessage, outgoing: ServerResponse): void {
    const chunks: Buffer[] = [];
    let complete = false;
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
    incoming.on("end", () => {
      complete = true;
      this.#handle(incoming, outgoing, Buffer.concat(chunks));
    });
    // A request cut short (the client gave up part way) has no end: nothing is kept of it.
    incoming.on("close", () => {
      if (!complete) {
        outgoing.destroy();
      }
    });
  }

  /** The refusal the next request is met with, if any: a fault the test set, a signature that is not what was sent, a bucket that is not this one. */
  #refusal(incoming: IncomingMessage, url: URL): { readonly status: number; readonly code: string; readonly headers: Record<string, string> } | undefined {
    const fault = this.#faults.shift();
    if (fault !== undefined) {
      return {
        status: fault.status,
        code: fault.code ?? "InternalError",
        headers: fault.retryAfter === undefined ? {} : { "retry-after": String(fault.retryAfter) },
      };
    }
    if (!this.#signedAsSent(incoming, url)) {
      return { status: 403, code: "SignatureDoesNotMatch", headers: {} };
    }
    const inBucket = url.pathname === `/${STANDIN_BUCKET}` || url.pathname.startsWith(`/${STANDIN_BUCKET}/`);
    return inBucket ? undefined : { status: 404, code: NO_SUCH_BUCKET, headers: {} };
  }

  #handle(incoming: IncomingMessage, outgoing: ServerResponse, body: Buffer): void {
    const method = incoming.method ?? "";
    const url = new URL(incoming.url ?? "/", "http://standin");
    this.seen.push({ method, path: url.pathname, headers: { ...incoming.headers } });
    const refusal = this.#refusal(incoming, url);
    if (refusal !== undefined) {
      xml(outgoing, refusal.status, refusal.code, refusal.headers);
      return;
    }
    const key = url.pathname.slice(STANDIN_BUCKET.length + 2);
    if (key === "" && method === "GET") {
      this.#list(url, outgoing);
    } else if (method === "PUT") {
      this.#put(key, incoming, body, outgoing);
    } else if (method === "GET" || method === "HEAD") {
      this.#get(key, method, incoming.headers.range, outgoing);
    } else if (method === "DELETE") {
      this.objects.delete(key);
      outgoing.writeHead(204).end();
    } else {
      xml(outgoing, 405, "MethodNotAllowed");
    }
  }

  #put(key: string, incoming: IncomingMessage, body: Buffer, outgoing: ServerResponse): void {
    if (incoming.headers["content-length"] === undefined) {
      xml(outgoing, 411, "MissingContentLength");
      return;
    }
    if (createHash("sha256").update(body).digest("hex") !== incoming.headers["x-amz-content-sha256"]) {
      xml(outgoing, 400, "BadDigest");
      return;
    }
    // `If-None-Match: *` is a put of a name that must not be there yet, decided with the write itself, as a store does for concurrent puts.
    if (incoming.headers["if-none-match"] === "*" && this.objects.has(key)) {
      xml(outgoing, 412, "PreconditionFailed");
      return;
    }
    this.objects.set(key, body);
    outgoing.writeHead(200, { etag: '"0"' }).end();
  }

  #get(key: string, method: string, range: string | undefined, outgoing: ServerResponse): void {
    const stored = this.objects.get(key);
    if (stored === undefined) {
      if (method === "HEAD") {
        outgoing.writeHead(404).end();
      } else {
        xml(outgoing, 404, "NoSuchKey");
      }
      return;
    }
    const type = "application/octet-stream";
    const send = (status: number, headers: Record<string, string>, bytes: Buffer): void => {
      outgoing.writeHead(status, { "content-type": type, "content-length": String(bytes.length), ...headers });
      outgoing.end(method === "HEAD" ? undefined : bytes);
    };
    if (range === undefined) {
      send(200, {}, stored);
      return;
    }
    const [from = "", to = ""] = range.slice("bytes=".length).split("-");
    const first = Number(from);
    const last = to === "" ? stored.length - 1 : Math.min(Number(to), stored.length - 1);
    if (first >= stored.length || last < first) {
      xml(outgoing, 416, "InvalidRange");
      return;
    }
    send(206, { "content-range": `bytes ${first}-${last}/${stored.length}` }, stored.subarray(first, last + 1));
  }

  #list(url: URL, outgoing: ServerResponse): void {
    const prefix = url.searchParams.get("prefix") ?? "";
    const after = url.searchParams.get("start-after") ?? "";
    const max = Math.min(Number(url.searchParams.get("max-keys") ?? "1000"), 1000);
    const keys = [...this.objects.keys()].filter((key) => key.startsWith(prefix) && key > after).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    const page = keys.slice(0, max);
    const contents = page.map((key) => `<Contents><Key>${key}</Key><Size>${this.objects.get(key)?.length ?? 0}</Size></Contents>`).join("");
    outgoing.writeHead(200, { "content-type": "application/xml" });
    outgoing.end(
      `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>${STANDIN_BUCKET}</Name><KeyCount>${page.length}</KeyCount>` +
        `<MaxKeys>${max}</MaxKeys><IsTruncated>${keys.length > max}</IsTruncated>${contents}</ListBucketResult>`,
    );
  }

  // Signs the request again as it arrived, and compares: what the store sent is what it signed, query included.
  #signedAsSent(incoming: IncomingMessage, url: URL): boolean {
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
      path: url.pathname,
      query: url.search.slice(1),
      headers,
      payloadHash: String(incoming.headers["x-amz-content-sha256"]),
      time,
      region: REGION,
      service: "s3",
    });
    return again.authorization === incoming.headers.authorization;
  }
}
