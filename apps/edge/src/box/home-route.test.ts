// The box's home route against the store (the browser-box spec, rules 173, 179 and 180): a backup written in parts to the one object the call
// names, read back whole, and every request refused that isn't the call's own.
import { env } from "cloudflare:workers";
import { HOME_PART_BYTES } from "@sylo/protocol/box/ops";
import { describe, expect, it } from "vitest";
import type { LogFields } from "../log.ts";
import { type HomeRouteProps, homeRoute } from "./home-route.ts";

const bucket = (env as unknown as { readonly BOX_BACKUPS: R2Bucket }).BOX_BACKUPS;
const TOKEN = "t".repeat(43);
const OTHER = "o".repeat(43);
const ROUTE = "http://home.sylo.internal";

function backupProps(key: string, most = 64 * 1024 * 1024): HomeRouteProps {
  return { mode: "backup", key, token: TOKEN, most };
}

function ask(method: string, path: string, body?: BodyInit, token = TOKEN, length?: number): Request {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (length !== undefined) {
    headers["content-length"] = String(length);
  }
  return new Request(`${ROUTE}${path}`, { method, headers, ...(body === undefined ? {} : { body }) });
}

function bytes(count: number, fill: number): Uint8Array {
  return new Uint8Array(count).fill(fill);
}

async function upload(props: HomeRouteProps, parts: readonly Uint8Array[]): Promise<{ readonly upload: string; readonly ended: Response }> {
  const begun = await homeRoute(ask("POST", "/backup"), bucket, props, () => undefined);
  expect(begun.status).toBe(200);
  const { upload: id } = (await begun.json()) as { upload: string };
  const tags: { n: number; etag: string }[] = [];
  for (const [at, part] of parts.entries()) {
    const put = await homeRoute(ask("PUT", `/backup/${encodeURIComponent(id)}/${at + 1}`, part, TOKEN, part.length), bucket, props, () => undefined);
    expect(put.status).toBe(200);
    tags.push({ n: at + 1, etag: ((await put.json()) as { etag: string }).etag });
  }
  const ended = await homeRoute(ask("POST", `/backup/${encodeURIComponent(id)}/end`, JSON.stringify({ parts: tags })), bucket, props, () => undefined);
  return { upload: id, ended };
}

describe("the box's home route", () => {
  it("writes a backup in parts to the call's one object, and a restore's call reads it back whole", async () => {
    const key = "sylo-a/object-one";
    const parts = [bytes(HOME_PART_BYTES, 1), bytes(1000, 2)];
    const { ended } = await upload(backupProps(key), parts);
    expect(ended.status).toBe(200);
    expect(await ended.json()).toEqual({ size: HOME_PART_BYTES + 1000 });
    const read = await homeRoute(ask("GET", "/restore"), bucket, { mode: "restore", key, token: TOKEN }, () => undefined);
    expect(read.status).toBe(200);
    expect(read.headers.get("content-length")).toBe(String(HOME_PART_BYTES + 1000));
    const body = new Uint8Array(await read.arrayBuffer());
    expect(body.length).toBe(HOME_PART_BYTES + 1000);
    expect([body[0], body[HOME_PART_BYTES - 1], body[HOME_PART_BYTES], body.at(-1)]).toEqual([1, 1, 2, 2]);
  });

  it("refuses another token, the other kind of call, a closed route and any other path, and logs only the op and status", async () => {
    const key = "sylo-a/object-two";
    const logged: LogFields[] = [];
    const log = (_event: string, fields: LogFields) => void logged.push(fields);
    expect((await homeRoute(ask("POST", "/backup", undefined, OTHER), bucket, backupProps(key), log)).status).toBe(401);
    expect((await homeRoute(ask("POST", "/backup"), bucket, { mode: "closed" }, log)).status).toBe(401);
    expect((await homeRoute(ask("GET", "/restore"), bucket, backupProps(key), log)).status).toBe(409);
    expect((await homeRoute(ask("POST", "/backup"), bucket, { mode: "restore", key, token: TOKEN }, log)).status).toBe(409);
    expect((await homeRoute(ask("GET", "/elsewhere"), bucket, backupProps(key), log)).status).toBe(404);
    expect((await homeRoute(ask("PATCH", "/backup"), bucket, backupProps(key), log)).status).toBe(404);
    expect((await homeRoute(ask("GET", "/restore"), bucket, { mode: "restore", key: "sylo-a/none", token: TOKEN }, log)).status).toBe(404);
    expect((await homeRoute(ask("POST", "/backup"), undefined, backupProps(key), log)).status).toBe(503);
    expect(logged).toEqual([
      { op: "begin", status: 401 },
      { op: "begin", status: 401 },
      { op: "read", status: 409 },
      { op: "begin", status: 409 },
      { op: "other", status: 404 },
      { op: "other", status: 404 },
      { op: "read", status: 404 },
      { op: "begin", status: 503 },
    ]);
    expect(await bucket.head(key)).toBeNull();
  });

  it("refuses a part past the cap or past the most parts, an end that doesn't read, and drops the upload", async () => {
    const key = "sylo-a/object-three";
    const props = backupProps(key, 1500);
    const begun = await homeRoute(ask("POST", "/backup"), bucket, props, () => undefined);
    const { upload: id } = (await begun.json()) as { upload: string };
    const path = `/backup/${encodeURIComponent(id)}`;
    expect((await homeRoute(ask("PUT", `${path}/1`, bytes(1600, 3), TOKEN, 1600), bucket, props, () => undefined)).status).toBe(413);
    expect((await homeRoute(ask("PUT", `${path}/2`, bytes(10, 3), TOKEN, 10), bucket, props, () => undefined)).status).toBe(413);
    expect((await homeRoute(ask("PUT", `${path}/1025`, bytes(10, 3), TOKEN, 10), bucket, backupProps(key), () => undefined)).status).toBe(413);
    expect((await homeRoute(ask("PUT", `${path}/0`, bytes(10, 3), TOKEN, 10), bucket, props, () => undefined)).status).toBe(404);
    expect((await homeRoute(ask("POST", `${path}/end`, "{not json"), bucket, props, () => undefined)).status).toBe(400);
    expect((await homeRoute(ask("DELETE", path), bucket, props, () => undefined)).status).toBe(204);
    expect(await bucket.head(key)).toBeNull();
  });

  it("refuses an end over 256 KiB unread when it says so, and lets one go once its bytes pass that", async () => {
    const key = "sylo-a/object-seven";
    const props = backupProps(key);
    const begun = await homeRoute(ask("POST", "/backup"), bucket, props, () => undefined);
    const { upload: id } = (await begun.json()) as { upload: string };
    const path = `/backup/${encodeURIComponent(id)}/end`;
    const said = ask("POST", path, new ReadableStream({ pull: () => undefined }), TOKEN, 262_145);
    expect((await homeRoute(said, bucket, props, () => undefined)).status).toBe(400);
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        sent += 65_536;
        controller.enqueue(new Uint8Array(65_536).fill(0x20));
      },
    });
    expect((await homeRoute(ask("POST", path, endless), bucket, props, () => undefined)).status).toBe(400);
    expect(sent).toBeLessThan(1024 * 1024);
  });

  it("refuses an end whose parts aren't every part in order", async () => {
    const key = "sylo-a/object-six";
    const props = backupProps(key);
    const begun = await homeRoute(ask("POST", "/backup"), bucket, props, () => undefined);
    const { upload: id } = (await begun.json()) as { upload: string };
    const put = await homeRoute(ask("PUT", `/backup/${encodeURIComponent(id)}/1`, bytes(5, 6), TOKEN, 5), bucket, props, () => undefined);
    const { etag } = (await put.json()) as { etag: string };
    for (const parts of [[], [{ n: 2, etag }], [{ n: 1, etag: "" }], [{ n: 1 }]]) {
      const ended = await homeRoute(ask("POST", `/backup/${encodeURIComponent(id)}/end`, JSON.stringify({ parts })), bucket, props, () => undefined);
      expect(ended.status, JSON.stringify(parts)).toBe(400);
    }
    const ended = await homeRoute(
      ask("POST", `/backup/${encodeURIComponent(id)}/end`, JSON.stringify({ parts: [{ n: 1, etag }] })),
      bucket,
      props,
      () => undefined,
    );
    expect(await ended.json()).toEqual({ size: 5 });
  });
});
