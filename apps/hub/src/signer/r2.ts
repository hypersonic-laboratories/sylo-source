// The Hub's bucket on Cloudflare R2, through its S3 interface: AWS Signature Version 4 over `fetch`, with the keys of a token that is scoped to the one bucket. It has a `get` and a
// `put` and nothing else (no delete). The token is read from the unit's private credentials directory by the caller and never logged.

import { createHash, createHmac } from "node:crypto";
import type { Bucket } from "./upload.ts";

export interface R2Config {
  readonly accountId: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** Prefix of every key, `v1/`. */
  readonly prefix?: string;
  readonly fetcher?: typeof fetch;
  readonly now?: () => Date;
}

const hmac = (key: Buffer | string, data: string): Buffer => createHmac("sha256", key).update(data).digest();
const hex = (data: Uint8Array | string): string => createHash("sha256").update(data).digest("hex");
const encodePath = (path: string): string => path.split("/").map(encodeURIComponent).join("/");

/** The `Authorization` header of AWS Signature Version 4 for one request with no query string: pure, so it is checked against the published example. */
export function authorization(input: {
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly payloadHash: string;
  readonly region: string;
  readonly date: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}): string {
  const day = input.date.slice(0, 8);
  const names = Object.keys(input.headers).sort();
  const canonical = [input.method, input.path, "", ...names.map((name) => `${name}:${input.headers[name]}`), "", names.join(";"), input.payloadHash].join("\n");
  const scope = `${day}/${input.region}/s3/aws4_request`;
  const sts = ["AWS4-HMAC-SHA256", input.date, scope, hex(canonical)].join("\n");
  const signing = hmac(hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, day), input.region), "s3"), "aws4_request");
  const signature = createHmac("sha256", signing).update(sts).digest("hex");
  return `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`;
}

export function r2Bucket(config: R2Config): Bucket {
  const host = `${config.accountId}.r2.cloudflarestorage.com`;
  const fetcher = config.fetcher ?? fetch;
  const prefix = config.prefix ?? "v1/";

  async function request(method: "GET" | "PUT", key: string, body: Uint8Array | undefined, extra: Record<string, string>): Promise<Response> {
    const path = `/${config.bucket}/${encodePath(prefix + key)}`;
    const date = (config.now?.() ?? new Date()).toISOString().replaceAll(/[:-]|\.\d{3}/gu, "");
    const payload = hex(body ?? "");
    const headers: Record<string, string> = { host, "x-amz-content-sha256": payload, "x-amz-date": date, ...extra };
    headers.authorization = authorization({
      method,
      path,
      headers,
      payloadHash: payload,
      region: "auto",
      date,
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    });
    const { host: _host, ...send } = headers;
    return fetcher(`https://${host}${path}`, {
      method,
      headers: send,
      ...(body === undefined ? {} : { body: Buffer.from(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
  }

  return {
    async get(key) {
      const response = await request("GET", key, undefined, {});
      if (response.status === 404) {
        return undefined;
      }
      if (!response.ok) {
        throw new Error(`the bucket answered ${response.status} to a read of ${key}`);
      }
      return new Uint8Array(await response.arrayBuffer());
    },
    async put(key, bytes, options) {
      const immutable = key !== "head";
      const response = await request("PUT", key, bytes, {
        "cache-control": immutable ? "public, max-age=31536000, immutable" : "public, max-age=60",
        "content-type": "application/octet-stream",
        ...(options.onlyNew ? { "if-none-match": "*" } : {}),
      });
      if (!response.ok) {
        throw new Error(`the bucket answered ${response.status} to a write of ${key}`);
      }
    },
  };
}
