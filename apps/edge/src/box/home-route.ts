// The route the box writes its home's backup through and reads it back from (the browser-box spec, rule 173): the runtime hands the box's
// requests to `http://home.sylo.internal/` to this entrypoint, which streams them into the store or out of it. Your Sylo names, for each call,
// the one object, the token and what the call may do, as the entrypoint's props; the box names none of it. No byte of a backup passes
// through your Sylo's Durable Object.
import { WorkerEntrypoint } from "cloudflare:workers";
import { HOME_PART_BYTES, MAX_HOME_PARTS } from "@sylo/protocol/box/ops";
import { parseStrictJson } from "@sylo/protocol/json";
import { type Log, logEvent } from "../log.ts";

/** What one backup's or restore's call allows (rule 180): its object, its token and its kind; `closed` once the call ended, refusing all. */
export type HomeRouteProps =
  | { readonly mode: "backup"; readonly key: string; readonly token: string; readonly most: number }
  | { readonly mode: "restore"; readonly key: string; readonly token: string }
  | { readonly mode: "closed" };

export interface HomeRouteEnv {
  /** The backups' bucket, one per environment in its jurisdiction (staging's the EU, production's the United States); none until the environment's bucket exists. */
  readonly BOX_BACKUPS?: R2Bucket;
}

/** The entrypoint the runtime's outbound handler calls, with your Sylo's props for the call under way. */
export class BoxHomeRoute extends WorkerEntrypoint<HomeRouteEnv, HomeRouteProps> {
  override fetch(request: Request): Promise<Response> {
    return homeRoute(request, this.env.BOX_BACKUPS, this.ctx.props);
  }
}

type Asked =
  | { readonly kind: "begin" }
  | { readonly kind: "part"; readonly upload: string; readonly n: number }
  | { readonly kind: "end"; readonly upload: string }
  | { readonly kind: "drop"; readonly upload: string }
  | { readonly kind: "read" };

const PART = /^\/backup\/([^/]+)\/([1-9][0-9]{0,3})$/;
const END = /^\/backup\/([^/]+)\/end$/;
const UPLOAD = /^\/backup\/([^/]+)$/;
const BEARER = /^Bearer ([A-Za-z0-9_-]{1,64})$/;
/** An end's body: at most 1024 parts of a number and a tag each. */
const MAX_END_BYTES = 262_144;

/** Rule 173's request a method and path name, or undefined for any other. */
function asked(request: Request): Asked | undefined {
  const { pathname } = new URL(request.url);
  switch (request.method) {
    case "POST": {
      if (pathname === "/backup") {
        return { kind: "begin" };
      }
      const [, ending] = pathname.match(END) ?? [];
      const upload = decoded(ending);
      return upload === undefined ? undefined : { kind: "end", upload };
    }
    case "PUT": {
      const [, named, n] = pathname.match(PART) ?? [];
      const upload = decoded(named);
      return upload === undefined ? undefined : { kind: "part", upload, n: Number(n) };
    }
    case "DELETE": {
      const [, dropped] = pathname.match(UPLOAD) ?? [];
      const upload = decoded(dropped);
      return upload === undefined ? undefined : { kind: "drop", upload };
    }
    case "GET":
      return pathname === "/restore" ? { kind: "read" } : undefined;
    default:
      return undefined;
  }
}

/** An upload's id as a path names it, percent-decoded; undefined for none, or one that doesn't decode. */
function decoded(named: string | undefined): string | undefined {
  try {
    return named === undefined ? undefined : decodeURIComponent(named);
  } catch {
    return undefined;
  }
}

async function digest(text: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
}

/** The call's token, compared in constant time; a closed route has none. */
async function tokenHolds(request: Request, props: HomeRouteProps): Promise<boolean> {
  const [, given] = (request.headers.get("authorization") ?? "").match(BEARER) ?? [];
  if (props.mode === "closed" || given === undefined) {
    return false;
  }
  return crypto.subtle.timingSafeEqual(await digest(given), await digest(props.token));
}

function json(status: number, body: Readonly<Record<string, unknown>>): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

const empty = (status: number): Response => new Response(null, { status });

/** Rule 173, in its order: the request, the token, the call's kind, then the store. Logs counts and codes alone (rule 61). */
export async function homeRoute(request: Request, bucket: R2Bucket | undefined, props: HomeRouteProps, log: Log = logEvent): Promise<Response> {
  const what = asked(request);
  const answer = await answerFor(what, request, bucket, props).catch(() => empty(503));
  log("box.home_route", { op: what?.kind ?? "other", status: answer.status });
  if (answer.status >= 400) {
    // A body the route didn't read is let go of, so the box's request ends.
    await request.body?.cancel().catch(() => undefined);
  }
  return answer;
}

async function answerFor(what: Asked | undefined, request: Request, bucket: R2Bucket | undefined, props: HomeRouteProps): Promise<Response> {
  if (what === undefined) {
    return empty(404);
  }
  if (!(await tokenHolds(request, props))) {
    return empty(401);
  }
  if (props.mode === "closed" || (props.mode === "restore") !== (what.kind === "read")) {
    return empty(409);
  }
  if (bucket === undefined) {
    return empty(503);
  }
  if (props.mode === "restore") {
    const object = await bucket.get(props.key);
    return object === null ? empty(404) : new Response(object.body, { headers: { "content-length": String(object.size), "cache-control": "no-store" } });
  }
  switch (what.kind) {
    case "begin":
      return json(200, { upload: (await bucket.createMultipartUpload(props.key)).uploadId });
    case "part":
      return part(bucket, props, what.upload, what.n, request);
    case "end":
      return end(bucket, props, what.upload, request);
    case "drop":
      await bucket.resumeMultipartUpload(props.key, what.upload).abort();
      return empty(204);
    default:
      return empty(404);
  }
}

// A part of rule 173's size, within the cap: streamed into the store with its length known, never held whole.
async function part(bucket: R2Bucket, props: { readonly key: string; readonly most: number }, upload: string, n: number, request: Request): Promise<Response> {
  const length = Number(request.headers.get("content-length") ?? Number.NaN);
  const fits = Number.isSafeInteger(length) && length >= 1 && length <= HOME_PART_BYTES && n <= MAX_HOME_PARTS;
  if (!fits || (n - 1) * HOME_PART_BYTES + length > props.most || request.body === null) {
    return empty(413);
  }
  const body = request.body.pipeThrough(new FixedLengthStream(length));
  const uploaded = await bucket.resumeMultipartUpload(props.key, upload).uploadPart(n, body);
  return json(200, { etag: uploaded.etag });
}

// Every part in order, then the store's own check of their sizes; a backup over the cap is deleted rather than kept (rule 179).
async function end(bucket: R2Bucket, props: { readonly key: string; readonly most: number }, upload: string, request: Request): Promise<Response> {
  const text = await textWithin(request, MAX_END_BYTES);
  const parts = text === undefined ? undefined : readParts(text);
  if (parts === undefined) {
    return empty(400);
  }
  const object = await bucket.resumeMultipartUpload(props.key, upload).complete(parts);
  if (object.size > props.most) {
    await bucket.delete(props.key);
    return empty(413);
  }
  return json(200, { size: object.size });
}

/** A body's text when it holds at most `most` bytes: one that says it holds more is refused unread, and one read past it is let go of there. */
async function textWithin(request: Request, most: number): Promise<string | undefined> {
  const said = Number(request.headers.get("content-length") ?? 0);
  if (!Number.isFinite(said) || said > most || request.body === null) {
    return request.body === null ? "" : undefined;
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let read = 0;
  for (;;) {
    const next = await reader.read();
    if (next.done) {
      break;
    }
    read += next.value.length;
    if (read > most) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(next.value);
  }
  const whole = new Uint8Array(read);
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.length;
  }
  return new TextDecoder().decode(whole);
}

function readParts(text: string): R2UploadedPart[] | undefined {
  const parsed = parseStrictJson(text);
  const listed = parsed.ok && typeof parsed.value === "object" && parsed.value !== null ? Reflect.get(parsed.value, "parts") : undefined;
  if (!Array.isArray(listed) || listed.length < 1 || listed.length > MAX_HOME_PARTS) {
    return undefined;
  }
  const parts: R2UploadedPart[] = [];
  for (const [at, each] of listed.entries()) {
    const n: unknown = typeof each === "object" && each !== null ? Reflect.get(each, "n") : undefined;
    const etag: unknown = typeof each === "object" && each !== null ? Reflect.get(each, "etag") : undefined;
    if (n !== at + 1 || typeof etag !== "string" || etag === "" || etag.length > 256) {
      return undefined;
    }
    parts.push({ partNumber: n, etag });
  }
  return parts;
}
