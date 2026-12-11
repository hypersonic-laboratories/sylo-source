// Requests to the blob bucket, an S3-compatible store, signed with AWS Signature Version 4: the bucket's own credential scheme, not Sylo
// protocol crypto. The secret access key stays in this module's closure: it signs a request's headers and nothing else, and no log line, error
// or error event carries it, a signature, a header or an object's name.
import { createHash, createHmac } from "node:crypto";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import type { Readable } from "node:stream";
import { ApiError } from "./errors.ts";

/** The bucket and its credentials, from the environment (`BLOB_*`). */
export interface BucketConfig {
  /** The store's endpoint: `https://` and a host, or `http://` on this machine. */
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** Whether the bucket is addressed as the host's first label (`virtual`) or the path's first segment (`path`). */
  readonly style: "virtual" | "path";
}

/** What a request signs: its method, host, canonical path and query, its headers, and the SHA-256 of its body in hex. */
export interface SigningInput {
  readonly method: string;
  readonly host: string;
  /** The path as it is sent, every segment already encoded. */
  readonly path: string;
  /** The canonical query: names and values encoded, sorted by name, joined by `&`. */
  readonly query: string;
  /** Headers to sign beside `host`, `x-amz-date` and `x-amz-content-sha256`, by lowercase name. */
  readonly headers: Readonly<Record<string, string>>;
  readonly payloadHash: string;
  readonly time: number;
  readonly region: string;
  readonly service: string;
}

const ALGORITHM = "AWS4-HMAC-SHA256";
/** The SHA-256 of no bytes, the body hash of a request without one. */
export const EMPTY_SHA256 = createHash("sha256").digest("hex");

function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

/** `20130524T000000Z`: the time as SigV4 writes it. */
export function amzDate(time: number): string {
  return new Date(time)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
}

/** Signs requests with one access key: the `Authorization` header and the headers it covers, for a request built elsewhere. */
export function signer(accessKeyId: string, secretAccessKey: string) {
  // The derived key for a day and region, kept rather than the secret recomputed into it on every request.
  let cached: { readonly scope: string; readonly key: Buffer } | undefined;
  const signingKey = (date: string, region: string, service: string): Buffer => {
    const scope = `${date}/${region}/${service}/aws4_request`;
    if (cached?.scope !== scope) {
      const key = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, date), region), service), "aws4_request");
      cached = { scope, key };
    }
    return cached.key;
  };
  return (input: SigningInput): Record<string, string> => {
    const stamp = amzDate(input.time);
    const date = stamp.slice(0, 8);
    const headers: Record<string, string> = { ...input.headers, host: input.host, "x-amz-date": stamp, "x-amz-content-sha256": input.payloadHash };
    const names = Object.keys(headers)
      .map((name) => name.toLowerCase())
      .sort();
    const canonicalHeaders = names.map((name) => `${name}:${String(headers[name]).trim().replace(/\s+/g, " ")}\n`).join("");
    const signedHeaders = names.join(";");
    const canonical = [input.method, input.path, input.query, canonicalHeaders, signedHeaders, input.payloadHash].join("\n");
    const scope = `${date}/${input.region}/${input.service}/aws4_request`;
    const toSign = [ALGORITHM, stamp, scope, sha256Hex(canonical)].join("\n");
    const signature = hmac(signingKey(date, input.region, input.service), toSign).toString("hex");
    const authorization = `${ALGORITHM} Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    const { host: _host, ...sent } = headers;
    return { ...sent, authorization };
  };
}

/**
 * The S3 error codes a store's answer is read for: a fixed set, so what a store's XML says is never kept, only which of these it named. Each tells
 * a refusal of the bytes (`BadDigest`) from one of the place (`NoSuchBucket`, `AccessDenied`) where the status alone can't.
 */
export const S3_CODES = [
  "AccessDenied",
  "BadDigest",
  "ConditionalRequestConflict",
  "EntityTooLarge",
  "InsufficientStorage",
  "InternalError",
  "InvalidDigest",
  "InvalidRange",
  // biome-ignore lint/security/noSecrets: an S3 error code, not a secret.
  "NoSuchBucket",
  "NoSuchKey",
  "PreconditionFailed",
  "QuotaExceeded",
  "RequestLimitExceeded",
  "ServiceUnavailable",
  "SignatureDoesNotMatch",
  "SlowDown",
  "Throttling",
  "TooManyRequests",
  // biome-ignore lint/security/noSecrets: an S3 error code, not a secret.
  "XAmzContentSHA256Mismatch",
  "XMinioStorageFull",
] as const;
export type S3Code = (typeof S3_CODES)[number];

/** A request the bucket refused or failed: its HTTP status, and which known code its answer named, the only content-free things it says. */
export class BucketError extends ApiError<"bucket.failed"> {
  readonly status: number;
  /** Which of `S3_CODES` the store's answer named, if any. */
  readonly s3Code: S3Code | undefined;
  /** The seconds a `Retry-After` header gave, when a store asked for a slower pace. */
  readonly retryAfter: number | undefined;
  constructor(status: number, detail: { readonly s3Code?: S3Code | undefined; readonly retryAfter?: number | undefined } = {}) {
    super("bucket.failed", `the bucket answered ${status}`);
    this.status = status;
    this.s3Code = detail.s3Code;
    this.retryAfter = detail.retryAfter;
  }
}

/** How long one request to the bucket may take, a 64 MiB upload included. */
const BUCKET_TIMEOUT_MS = 300_000;
/** How much of an error answer is read for its code, and for how long. */
const ERROR_BODY_BYTES = 4096;
const ERROR_BODY_MS = 5000;

/** Object names the backend makes: base64url ids and slashes, which need no encoding in a path. */
const OBJECT_NAME = /^[A-Za-z0-9_/-]{1,200}$/;

export interface Bucket {
  /**
   * Sends one signed request for an object (or, with no `name`, for the bucket: a listing), with a body of `length` bytes and their SHA-256 in
   * hex, and answers the response. A status outside 2xx rejects with a `BucketError`.
   */
  send(request: {
    readonly method: "GET" | "HEAD" | "PUT" | "DELETE";
    readonly name?: string;
    /** Query parameters, which are encoded and signed: the bucket's listing takes them. */
    readonly query?: Readonly<Record<string, string>>;
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: { readonly stream: Readable; readonly length: number; readonly sha256: string };
  }): Promise<IncomingMessage>;
}

/** Where an object is: the host the request goes to (and signs), and its path, the bucket in it for path-style URLs. */
export interface ObjectAddress {
  readonly hostname: string;
  readonly port: string;
  readonly host: string;
  readonly path: string;
}

/**
 * An object's address. Path style (`https://<endpoint>/<bucket>/<name>`) is what Cloudflare R2's account endpoint takes, a jurisdiction's
 * `<account id>.<jurisdiction>.r2.cloudflarestorage.com` among them (`eu` on staging, `us` in production); virtual-hosted style puts the bucket in the host instead.
 */
export function objectAddress(config: Pick<BucketConfig, "endpoint" | "bucket" | "style">, name: string): ObjectAddress {
  if (!OBJECT_NAME.test(name)) {
    throw new Error("an object name the backend doesn't make");
  }
  const endpoint = new URL(config.endpoint);
  const hostname = config.style === "virtual" ? `${config.bucket}.${endpoint.hostname}` : endpoint.hostname;
  const host = endpoint.port === "" ? hostname : `${hostname}:${endpoint.port}`;
  const path = config.style === "virtual" ? `/${name}` : `/${config.bucket}/${name}`;
  return { hostname, port: endpoint.port, host, path };
}

/** The bucket itself, where a listing is asked: the host the request goes to, and `/` for a virtual-hosted bucket, `/<bucket>` for a path-style one. */
export function bucketAddress(config: Pick<BucketConfig, "endpoint" | "bucket" | "style">): ObjectAddress {
  const endpoint = new URL(config.endpoint);
  const hostname = config.style === "virtual" ? `${config.bucket}.${endpoint.hostname}` : endpoint.hostname;
  const host = endpoint.port === "" ? hostname : `${hostname}:${endpoint.port}`;
  return { hostname, port: endpoint.port, host, path: config.style === "virtual" ? "/" : `/${config.bucket}` };
}

/** SigV4's URI encoding for a query's names and values: everything but letters, digits and `-_.~`, in upper-case hex. */
function encodeQuery(text: string): string {
  return encodeURIComponent(text).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** The canonical query SigV4 signs, and the request sends: names and values encoded, sorted by name, joined by `&`. */
export function canonicalQuery(query: Readonly<Record<string, string>>): string {
  return Object.entries(query)
    .map(([name, value]) => [encodeQuery(name), encodeQuery(value)] as const)
    .sort(([a], [b]) => Number(a > b) - Number(a < b))
    .map(([name, value]) => `${name}=${value}`)
    .join("&");
}

/** The known code a store's XML names in its `<Code>` element, if any. */
function codeIn(xml: string): S3Code | undefined {
  const named = xml.match(/<Code>([A-Za-z0-9]{1,64})<\/Code>/)?.[1];
  return S3_CODES.find((code) => code === named);
}

/** The code a store's error answer names, from the first few KiB of its body, when it is one of `S3_CODES`; the rest of the body is never kept. */
function codeOf(response: IncomingMessage): Promise<S3Code | undefined> {
  return new Promise((resolve) => {
    let text = "";
    // Whichever of the body's end, its failure and its close comes first answers; a promise takes only the first.
    const finish = (): void => {
      clearTimeout(timer);
      resolve(codeIn(text));
    };
    const timer = setTimeout(() => {
      response.destroy();
      finish();
    }, ERROR_BODY_MS);
    response.setEncoding("utf8");
    response.on("data", (chunk: string) => {
      if (text.length < ERROR_BODY_BYTES) {
        text += chunk;
      }
    });
    response.once("end", finish);
    response.once("error", finish);
    response.once("close", finish);
  });
}

function retryAfterOf(response: IncomingMessage): number | undefined {
  const seconds = Number(response.headers["retry-after"]);
  return Number.isInteger(seconds) && seconds >= 0 && seconds <= 86_400 ? seconds : undefined;
}

/** The bucket a config names, reached over HTTPS (or HTTP on this machine), each request signed when it is sent. */
export function bucket(config: BucketConfig, now: () => number = Date.now): Bucket {
  const endpoint = new URL(config.endpoint);
  const sign = signer(config.accessKeyId, config.secretAccessKey);
  const send = endpoint.protocol === "https:" ? httpsRequest : httpRequest;
  return {
    send: (request) => {
      const { hostname, host, path } = request.name === undefined ? bucketAddress(config) : objectAddress(config, request.name);
      const query = request.query === undefined ? "" : canonicalQuery(request.query);
      const body = request.body;
      const length = body === undefined ? {} : { "content-length": String(body.length) };
      const headers = sign({
        method: request.method,
        host,
        path,
        query,
        headers: { ...request.headers, ...length },
        payloadHash: body?.sha256 ?? EMPTY_SHA256,
        time: now(),
        region: config.region,
        service: "s3",
      });
      return new Promise((resolve, reject) => {
        const outgoing = send(
          {
            protocol: endpoint.protocol,
            hostname,
            port: endpoint.port,
            method: request.method,
            path: query === "" ? path : `${path}?${query}`,
            headers: { ...headers, host },
          },
          (response) => {
            const status = response.statusCode ?? 0;
            if (status < 200 || status > 299) {
              const retryAfter = retryAfterOf(response);
              void codeOf(response).then((s3Code) => reject(new BucketError(status, { s3Code, retryAfter })));
              return;
            }
            resolve(response);
          },
        );
        outgoing.setTimeout(BUCKET_TIMEOUT_MS, () => outgoing.destroy(new BucketError(0)));
        outgoing.on("error", () => reject(new BucketError(0)));
        if (body === undefined) {
          outgoing.end();
          return;
        }
        body.stream.once("error", () => outgoing.destroy(new BucketError(0)));
        body.stream.pipe(outgoing);
      });
    },
  };
}
