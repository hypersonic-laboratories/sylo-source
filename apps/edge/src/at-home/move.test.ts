// What a computer that took a Sylo in copies of the backend (rule 50's `sweep`) and deletes of the backend's copies after the tail (the home spec,
// rule 53; backend API rule 166), on a Durable Object's SQLite with a real crypto core: only what the home's store holds goes, a record or blob it
// doesn't hold yet is taken first, and one it can't take, or the backend can't serve now, stays at the backend as the only copy, for the next try.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import type { Log, LogFields } from "../log.ts";
import { type Sylo, syloStub } from "../sylo.ts";
import { TestPerson } from "../test-backend.ts";
import { envelopeContext } from "./backend.ts";
import { BlobPlaces } from "./blob-places.ts";
import { homeVolume, LocalBlobs } from "./blobs.ts";
import { keepDisk } from "./disk.ts";
import { KeeperClient } from "./keeper.ts";
import { deleteBackendCopies, type HomeLeaveRecord, leaveHolds, leftHome, SWEEP_LISTINGS, sweepBackend } from "./move.ts";
import { LocalRecords } from "./records.ts";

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

interface Listed {
  readonly scope: string;
  readonly kind: string;
  readonly id: string;
  readonly version: number;
  readonly envelope: Uint8Array;
}

/** The backend as the keeper passes a home device's requests to it: the listings, the blobs and the deletions a move's cleanup makes. */
class FakeBackend {
  readonly records: Listed[] = [];
  readonly blobs = new Map<string, { readonly scope: string; readonly bytes: Uint8Array }>();
  /** Blobs whose `get_blob` the backend can't answer now. */
  readonly failing = new Set<string>();
  /** What was deleted: records by `scope/kind/id@version`, blobs and deposits by id. */
  readonly deleted: string[] = [];
  /** Records a listing's page holds; all of a kind's on one page when unset. */
  pageSize: number | undefined;
  /** Kinds (`scope/kind`) whose listing the backend can't answer now. */
  readonly failingKinds = new Set<string>();
  /** Each page asked for (`scope/kind@after`), in the order asked. */
  readonly pagesAsked: string[] = [];
  /**
   * First pages held until this many listings are in flight at once, then the gate stays open. A listing that waits `gateMs` without it opening
   * goes on, so a sweep that lists one kind at a time fails the test on `gateOpened` instead of hanging it.
   */
  gateAt: number | undefined;
  gateMs = 500;
  gateOpened = false;
  readonly #waiting: (() => void)[] = [];
  /** How many listings were being answered at once, now and at most. */
  listing = 0;
  mostListing = 0;

  async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const path = url.pathname.slice(url.pathname.indexOf("/v1/"));
    if (request.method === "GET" && path === "/v1/kinds") {
      const kinds = [...new Set(this.records.map((each) => `${each.scope}/${each.kind}`))].map((pair) => {
        const [scope, kind] = pair.split("/");
        return { scope, kind, count: this.records.filter((each) => each.scope === scope && each.kind === kind).length };
      });
      return Response.json({ kinds });
    }
    const listed = path.match(/^\/v1\/records\/([a-z]+)\/([a-z-]+)$/);
    if (request.method === "GET" && listed !== null) {
      return this.#list(`${listed[1]}/${listed[2]}`, Number(url.searchParams.get("after") ?? 0));
    }
    if (request.method === "GET" && path === "/v1/blobs") {
      return Response.json({ stored: [...this.blobs].map(([id, held]) => ({ id, scope: held.scope, size: held.bytes.length, at: 1 })) });
    }
    return this.#change(request, path);
  }

  async #change(request: Request, path: string): Promise<Response> {
    const blob = path.match(/^\/v1\/blobs\/([A-Za-z0-9_-]+)$/)?.[1];
    if (blob !== undefined) {
      return this.#blob(request.method, blob);
    }
    if (request.method === "POST" && path === "/v1/changesets") {
      const { changes } = (await request.json()) as { changes: { op: string; scope: string; kind: string; id: string; version: number }[] };
      for (const change of changes.filter((each) => each.op === "delete")) {
        this.deleted.push(`${change.scope}/${change.kind}/${change.id}@${change.version}`);
        const at = this.records.findIndex((each) => each.scope === change.scope && each.kind === change.kind && each.id === change.id);
        this.records.splice(at, 1);
      }
      return Response.json({ cursor: 1, at: 1 });
    }
    if (request.method === "DELETE" && path.startsWith("/v1/deposits/")) {
      this.deleted.push(`deposit:${path.slice("/v1/deposits/".length)}`);
      return Response.json({});
    }
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  async #list(pair: string, after: number): Promise<Response> {
    this.pagesAsked.push(`${pair}@${after}`);
    this.listing += 1;
    this.mostListing = Math.max(this.mostListing, this.listing);
    await this.#gate(after);
    this.listing -= 1;
    if (this.failingKinds.has(pair)) {
      return Response.json({ error: "unavailable" }, { status: 503 });
    }
    const all = this.records
      .filter((each) => `${each.scope}/${each.kind}` === pair)
      .map((each) => ({ id: each.id, version: each.version, at: 1, envelope: encodeBase64url(each.envelope) }));
    const end = this.pageSize === undefined ? all.length : after + this.pageSize;
    return Response.json({ records: all.slice(after, end), ...(end < all.length ? { next: String(end) } : {}) });
  }

  async #gate(after: number): Promise<void> {
    if (this.gateAt === undefined || this.gateOpened || after !== 0) {
      return;
    }
    if (this.listing >= this.gateAt) {
      this.gateOpened = true;
      for (const open of this.#waiting.splice(0)) {
        open();
      }
      return;
    }
    let late = (): void => {};
    const timer = setTimeout(() => late(), this.gateMs);
    await Promise.race([
      new Promise<void>((resolve) => this.#waiting.push(resolve)),
      new Promise<void>((resolve) => {
        late = resolve;
      }),
    ]);
    clearTimeout(timer);
  }

  #blob(method: string, id: string): Response {
    if (method === "DELETE") {
      this.blobs.delete(id);
      this.deleted.push(id);
      return Response.json({});
    }
    if (this.failing.has(id)) {
      return Response.json({ error: "unavailable" }, { status: 503 });
    }
    const held = this.blobs.get(id);
    return held === undefined ? Response.json({ error: "blob_not_found" }, { status: 404 }) : new Response(held.bytes);
  }
}

function note(id: string, version: number, kind = "note"): Listed {
  const envelope = person.seal("core", { use: "record", scope: "core", kind, id, version }, JSON.stringify({ text: "Dentist on Monday" }));
  return { scope: "core", kind, id, version, envelope };
}

function sealedFile(id: string): Uint8Array {
  return person.seal("conversation", { use: "blob", scope: "conversation", id }, "a file's sealed bytes");
}

/** The home's stores over `storage`, the backend behind the keeper, and the log lines the cleanup writes. */
function cleanup(storage: DurableObjectStorage) {
  const backend = new FakeBackend();
  const records = new LocalRecords(storage, context);
  const blobs = new LocalBlobs(storage, new BlobPlaces(storage, undefined, homeVolume({ HOME_BLOBS: new FakeDisk() as unknown as Fetcher })), context);
  const lines: LogFields[] = [];
  const log: Log = (event, fields) => {
    if (event === "home.move") {
      lines.push(fields);
    }
  };
  const client = new KeeperClient(backend as unknown as Fetcher, encodeBase64url(person.account));
  const run = () => deleteBackendCopies({ client, records, blobs, packageIds: ["pkg-move-m", "pkg-move-0"], intents: ["routine-1"], log });
  const sweep = () => sweepBackend({ client, records, blobs, log });
  return { backend, records, blobs, lines, run, sweep };
}

describe("the copy of the backend's scopes", () => {
  /** Seven kinds of three records each, listed two to a page, and the order the store was asked to take them in. */
  function sevenKinds(storage: DurableObjectStorage) {
    const world = cleanup(storage);
    const kinds = ["note", "todo", "fact", "page", "place", "person", "routine"];
    for (const kind of kinds) {
      world.backend.records.push(note(`${kind}-1`, 1, kind), note(`${kind}-2`, 1, kind), note(`${kind}-3`, 1, kind));
    }
    world.backend.pageSize = 2;
    world.backend.gateAt = SWEEP_LISTINGS;
    const taken: string[] = [];
    const take = world.records.take.bind(world.records);
    world.records.take = (record) => {
      taken.push(record.id);
      return take(record);
    };
    return { ...world, kinds, taken };
  }

  it("takes every record of every kind, page by page, in the kinds' order, with several kinds' listings asked for at once", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { backend, kinds, taken, lines, sweep } = sevenKinds(state.storage);
      backend.blobs.set("blob-a", { scope: "conversation", bytes: sealedFile("blob-a") });

      expect(await sweep()).toMatchObject({ records: 21, blobs: 1 });
      expect(taken).toEqual(kinds.flatMap((kind) => [`${kind}-1`, `${kind}-2`, `${kind}-3`]));
      // The kinds' first pages overlap up to the bound and never past it; each kind's second page follows its first.
      expect(backend.gateOpened).toBe(true);
      expect(backend.mostListing).toBe(SWEEP_LISTINGS);
      for (const kind of kinds) {
        expect(backend.pagesAsked.indexOf(`core/${kind}@2`)).toBeGreaterThan(backend.pagesAsked.indexOf(`core/${kind}@0`));
      }
      expect(backend.pagesAsked).toHaveLength(kinds.length * 2);
      expect(lines.at(-1)).toMatchObject({ step: "swept", records: 21, blobs: 1 });

      // A second copy takes nothing it holds.
      expect(await sweep()).toMatchObject({ records: 0, blobs: 0 });
    });
  });

  it("stops at the first kind the store refuses or the backend can't list, in the kinds' order, whatever a later listing answered", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { backend, taken, sweep } = sevenKinds(state.storage);
      backend.failingKinds.add("core/fact");
      keepDisk(state.storage.kv, "low");
      await expect(sweep()).rejects.toMatchObject({ code: "disk_full" });
      expect(taken).toEqual(["note-1"]);

      keepDisk(state.storage.kv, "room");
      taken.length = 0;
      await expect(sweep()).rejects.toThrow("list_records answered 503");
      expect(taken).toEqual(["note-1", "note-2", "note-3", "todo-1", "todo-2", "todo-3"]);
    });
  });
});

describe("the backend's copies after a move in", () => {
  it("deletes only what the home's store holds, taking first what it didn't, and keeps a blob the backend can't serve now for the next try", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { backend, records, blobs, lines, run } = cleanup(state.storage);
      const held = note("held", 1);
      expect(records.take({ ...held, at: 1 })).toBe("taken");
      const missed = note("missed", 2);
      backend.records.push(held, missed);
      expect((await blobs.put("blob-held", sealedFile("blob-held"))).ok).toBe(true);
      for (const id of ["blob-held", "blob-missed", "blob-down"]) {
        backend.blobs.set(id, { scope: "conversation", bytes: sealedFile(id) });
      }
      backend.failing.add("blob-down");

      expect(await run()).toBe(false);
      // The record the store didn't hold is in it now, at the backend's version, before the backend's copy went.
      expect(records.take({ ...missed, at: 1 })).toBe("held");
      expect(blobs.holds("blob-missed")).toBe(true);
      expect(backend.deleted).toEqual(
        expect.arrayContaining(["core/note/held@2", "core/note/missed@3", "blob-held", "blob-missed", "pkg-move-m", "pkg-move-0", "deposit:routine-1"]),
      );
      expect(backend.deleted).not.toContain("blob-down");
      expect(backend.blobs.has("blob-down")).toBe(true);
      expect(blobs.holds("blob-down")).toBe(false);
      expect(lines.at(-1)).toMatchObject({ step: "deleted", records: 2, kept: 1, code: "unavailable", whole: 0 });

      // The confirmation late: the backend serves it at the next start's try, the store takes it, and only then does it go.
      backend.failing.delete("blob-down");
      expect(await run()).toBe(true);
      expect(blobs.holds("blob-down")).toBe(true);
      expect(backend.deleted).toContain("blob-down");
      expect(lines.at(-1)).toMatchObject({ step: "deleted", kept: 0, whole: 1 });
      expect(lines.at(-1)).not.toHaveProperty("code");
    });
  });

  // A row the store holds is not enough: only one at the backend's version or newer is. An older one is brought up to the backend's first.
  it("takes the backend's newer version over an older one the store holds before it deletes it, and leaves a newer one the store holds as it is", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { backend, records, run } = cleanup(state.storage);
      const versionOf = (id: string) => {
        const got = records.getRecord("core", "note", id);
        return got.ok ? got.body.version : undefined;
      };
      expect(records.take({ ...note("behind", 1), at: 1 })).toBe("taken");
      expect(records.take({ ...note("ahead", 5), at: 1 })).toBe("taken");
      backend.records.push(note("behind", 3), note("ahead", 3));

      expect(await run()).toBe(true);
      expect(versionOf("behind")).toBe(3);
      expect(versionOf("ahead")).toBe(5);
      expect(backend.deleted).toEqual(expect.arrayContaining(["core/note/behind@4", "core/note/ahead@4"]));
      expect(backend.records).toEqual([]);
    });
  });

  it("deletes no record or blob the store can't take, however often it tries, and deletes them once it took them", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { backend, records, blobs, lines, run } = cleanup(state.storage);
      const record = note("full", 4);
      backend.records.push(record);
      backend.blobs.set("blob-full", { scope: "conversation", bytes: sealedFile("blob-full") });
      // The computer's disk below the home's line: its store takes nothing new.
      keepDisk(state.storage.kv, "low");

      for (let attempt = 0; attempt < 2; attempt += 1) {
        expect(await run()).toBe(false);
        expect(backend.deleted.filter((each) => each === "core/note/full@5" || each === "blob-full")).toEqual([]);
        expect(lines.at(-1)).toMatchObject({ step: "deleted", records: 0, kept: 2, code: "disk_full", whole: 0 });
      }
      expect(backend.records).toHaveLength(1);
      expect(backend.blobs.has("blob-full")).toBe(true);

      keepDisk(state.storage.kv, "room");
      expect(await run()).toBe(true);
      expect(records.take({ ...record, at: 1 })).toBe("held");
      expect(blobs.holds("blob-full")).toBe(true);
      expect(backend.deleted).toEqual(expect.arrayContaining(["core/note/full@5", "blob-full"]));
    });
  });
});

// A leave for the cloud (the home spec, rule 65): what tells that the computer left, and how long the runtime holds for it.
describe("a leave's record", () => {
  const here = new Uint8Array(16).fill(1);
  const there = new Uint8Array(16).fill(2);
  const record: HomeLeaveRecord = { id: "a", statement: "b", exp: 1000, home: encodeBase64url(here) };

  it("says the computer left on a chain naming no home, or another device than the one the leave began on", () => {
    expect(leftHome(record, null, undefined)).toBe(true);
    expect(leftHome(record, there, undefined)).toBe(true);
    expect(leftHome(record, here, there)).toBe(false);
  });

  it("takes this computer's own device for a record of an earlier build, which names none", () => {
    const earlier: HomeLeaveRecord = { id: "a", statement: "b", exp: 1000 };
    expect(leftHome(earlier, there, here)).toBe(true);
    expect(leftHome(earlier, here, here)).toBe(false);
    expect(leftHome(earlier, null, undefined)).toBe(true);
    // With no ticket yet, only a chain naming no home tells.
    expect(leftHome(earlier, there, undefined)).toBe(false);
  });

  it("holds until the statement's end, then until the chain was read once, and for good once the computer left", () => {
    expect(leaveHolds(undefined, 0)).toBe(false);
    expect(leaveHolds(record, 999)).toBe(true);
    expect(leaveHolds(record, 1000)).toBe(true);
    expect(leaveHolds({ ...record, looked: true }, 1000)).toBe(false);
    expect(leaveHolds({ ...record, looked: true, gone: true }, 10_000_000)).toBe(true);
  });
});
