// The computer's keeper as the runtime's service binding reaches it (the home spec, rule 76), for the tests of what is built on its places: `GET /places`
// lists the buckets, `/place/<id>/<blob>` puts, reads, measures and removes an object, `POST /place/<id>/emptied` forgets a bucket. It holds the objects in a
// map, never a key or an address, as the real keeper's answers to the runtime hold none.
//
// What a test can turn on: a bucket `away` (the call throws, as a service that does not answer), `full` (a put is refused `full`), `wrongBody` (a read answers
// other bytes than were put), `keepsDeleted` (a delete answers 503 and keeps the object), `capacity` and `leaving` for the list.
import type { KeeperService } from "./at-home/keeper-volume.ts";

export interface FakeBucket {
  readonly id: string;
  name: string;
  capacity: number;
  leaving: boolean;
  away: boolean;
  full: boolean;
  wrongBody: boolean;
  keepsDeleted: boolean;
  /** A put waits for this before it is stored (an upload that takes its time). */
  gate: Promise<void> | undefined;
  /** Called as a delete arrives, before it is done. */
  onDelete: (() => void) | undefined;
  readonly objects: Map<string, Uint8Array>;
}

export class FakeKeeper implements KeeperService {
  readonly buckets = new Map<string, FakeBucket>();
  /** Every call, as the method, the path and the names of the headers the runtime sent. */
  readonly seen: { readonly method: string; readonly path: string; readonly headers: readonly string[] }[] = [];
  readonly emptied: string[] = [];
  free = 10_000_000;
  /** The list is refused (a keeper that does not answer it). */
  listFails: boolean = false;

  add(id: string, options: Partial<Omit<FakeBucket, "id" | "objects">> = {}): FakeBucket {
    const bucket: FakeBucket = {
      id,
      name: `Bucket ${id}`,
      capacity: 1_000_000,
      leaving: false,
      away: false,
      full: false,
      wrongBody: false,
      keepsDeleted: false,
      gate: undefined,
      onDelete: undefined,
      objects: new Map(),
      ...options,
    };
    this.buckets.set(id, bucket);
    return bucket;
  }

  async fetch(input: string, init?: RequestInit): Promise<Response> {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    this.seen.push({ method: request.method, path, headers: [...request.headers.keys()].sort() });
    if (path === "/places" && request.method === "GET") {
      return this.#list();
    }
    const parts = path.split("/");
    const bucket = parts[1] === "place" ? this.buckets.get(parts[2] ?? "") : undefined;
    if (bucket === undefined) {
      return Response.json({ error: "no_place" }, { status: 404 });
    }
    if (bucket.away) {
      throw new TypeError("the bucket does not answer");
    }
    if (request.method === "POST" && parts[3] === "emptied") {
      this.emptied.push(bucket.id);
      this.buckets.delete(bucket.id);
      return new Response(null, { status: 204 });
    }
    return blobCall(bucket, request, parts[3] ?? "");
  }

  #list(): Response {
    if (this.listFails) {
      throw new TypeError("the keeper does not answer");
    }
    return Response.json({
      free: this.free,
      places: [...this.buckets.values()].map((each) => ({ id: each.id, name: each.name, role: "store", capacity: each.capacity, leaving: each.leaving })),
    });
  }
}

/** A put of one object into a bucket that answers. */
async function putCall(bucket: FakeBucket, request: Request, blob: string): Promise<Response> {
  if (bucket.leaving || bucket.full) {
    return Response.json({ error: "full" }, { status: 507 });
  }
  if (bucket.objects.has(blob)) {
    return Response.json({ error: "exists" }, { status: 409 });
  }
  const body = new Uint8Array(await request.arrayBuffer());
  await bucket.gate;
  bucket.objects.set(blob, body);
  return new Response(null, { status: 201 });
}

/** A put, read, measure or delete of one object of a bucket that answers. */
async function blobCall(bucket: FakeBucket, request: Request, blob: string): Promise<Response> {
  const held = bucket.objects.get(blob);
  switch (request.method) {
    case "PUT":
      return putCall(bucket, request, blob);
    case "GET": {
      if (held === undefined) {
        return Response.json({ error: "not_found" }, { status: 404 });
      }
      return new Response(bucket.wrongBody ? new Uint8Array(held.length) : held, { status: 200 });
    }
    case "HEAD":
      return held === undefined ? new Response(null, { status: 404 }) : new Response(null, { status: 200, headers: { "x-sylo-length": String(held.length) } });
    case "DELETE": {
      bucket.onDelete?.();
      if (bucket.keepsDeleted) {
        return Response.json({ error: "unavailable" }, { status: 503 });
      }
      return new Response(null, { status: held !== undefined && bucket.objects.delete(blob) ? 204 : 404 });
    }
    default:
      return new Response(null, { status: 405 });
  }
}
