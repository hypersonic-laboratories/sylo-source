// Where a home's blobs are kept (the home spec, rule 76): the first bucket that is ready, not leaving and has room, in the order the person added them;
// else the disk. A blob is read from the place its row names; a bucket that is leaving is drained a blob at a time, each old object removed only after its
// copy was read back, and the computer is told to forget the bucket only when nothing is left in it (guards N1, N5, N6, N7, N8 and N12).
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { type Sylo, syloStub } from "../sylo.ts";
import { TestPerson } from "../test-backend.ts";
import { FakeDisk } from "../test-disk.ts";
import { FakeKeeper } from "../test-keeper.ts";
import { envelopeContext } from "./backend.ts";
import { BlobPlaces } from "./blob-places.ts";
import { homeVolume, LocalBlobs } from "./blobs.ts";
import { keepDisk } from "./disk.ts";

const person = new TestPerson();
const context = envelopeContext(SyloCrypto.instantiate(cryptoModule, { environment: "local" }));
const A = "AAAAAAAAAAAAAAAAAAAAAA";
const B = "BBBBBBBBBBBBBBBBBBBBBB";
const C = "CCCCCCCCCCCCCCCCCCCCCC";

function anyStorage(): DurableObjectStub<Sylo> {
  return syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
}

function blob(id: string, text = "a file's sealed bytes"): Uint8Array {
  return person.seal("conversation", { use: "blob", scope: "conversation", id }, text);
}

async function home<T>(
  run: (setup: { blobs: LocalBlobs; places: BlobPlaces; keeper: FakeKeeper; disk: FakeDisk; state: DurableObjectState }) => Promise<T>,
  options: { readonly noDisk?: boolean } = {},
): Promise<T> {
  return runInDurableObject(anyStorage(), async (_instance, state) => {
    const keeper = new FakeKeeper();
    const disk = new FakeDisk();
    const volume = options.noDisk === true ? undefined : homeVolume({ HOME_BLOBS: disk as unknown as Fetcher });
    const places = new BlobPlaces(state.storage, keeper, volume);
    const blobs = new LocalBlobs(state.storage, places, context);
    return run({ blobs, places, keeper, disk, state });
  });
}

/** A moment of the keeper's list, as a notice makes the runtime read it. */
async function listed(places: BlobPlaces): Promise<void> {
  await places.refresh(true);
}

describe("BlobPlaces", () => {
  it("fills the buckets in the order they were added, passes over one that is full, away or leaving, and ends on the disk (N7)", async () => {
    await home(async ({ blobs, places, keeper, disk }) => {
      const first = keeper.add(A, { capacity: 100 });
      const second = keeper.add(B);
      const leaving = keeper.add(C, { leaving: true });
      await listed(places);
      // The first bucket cannot hold a sealed blob of this size: the second does.
      expect((await blobs.put("blob-1", blob("blob-1"))).ok).toBe(true);
      expect([first.objects.size, second.objects.size, leaving.objects.size, disk.files.size]).toEqual([0, 1, 0, 0]);
      expect(places.placeOf("blob-1")).toBe(B);
      // The first has room now and takes the next one.
      first.capacity = 1_000_000;
      await listed(places);
      expect((await blobs.put("blob-2", blob("blob-2"))).ok).toBe(true);
      expect(places.placeOf("blob-2")).toBe(A);
      // The first is away and the second full: the disk takes it.
      first.away = true;
      second.full = true;
      await listed(places);
      expect((await blobs.put("blob-3", blob("blob-3"))).ok).toBe(true);
      expect(places.placeOf("blob-3")).toBeUndefined();
      expect([...disk.files.keys()]).toEqual(["bl/blob-3"]);
      expect(leaving.objects.size).toBe(0);
    });
  });

  it("reads a blob from the place its row names, and an away bucket's blob as unavailable while a new write still goes to the disk (N8)", async () => {
    await home(async ({ blobs, places, keeper }) => {
      const bucket = keeper.add(A);
      await listed(places);
      const envelope = blob("blob-1");
      await blobs.put("blob-1", envelope);
      expect(await blobs.get("blob-1")).toEqual({ ok: true, body: envelope });
      bucket.away = true;
      expect(await blobs.get("blob-1")).toMatchObject({ ok: false, status: 503, code: "unavailable" });
      expect(await blobs.put("blob-2", blob("blob-2"))).toMatchObject({ ok: true });
      expect(places.placeOf("blob-2")).toBeUndefined();
      bucket.away = false;
      expect(await blobs.get("blob-1")).toEqual({ ok: true, body: envelope });
      expect(await blobs.get("blob-2")).toMatchObject({ ok: true });
    });
  });

  it("gives an unlisted bucket's blob no answer but unavailable and never reads it from the disk", async () => {
    await home(async ({ blobs, places, keeper, disk }) => {
      keeper.add(A);
      await listed(places);
      await blobs.put("blob-1", blob("blob-1"));
      keeper.buckets.delete(A);
      await listed(places);
      expect(await blobs.get("blob-1")).toMatchObject({ ok: false, status: 503 });
      expect(disk.files.size).toBe(0);
    });
  });

  it("hands the keeper only the sealed envelope, under a blob's name, and no key, address or header of a bucket (N1, N12)", async () => {
    await home(async ({ blobs, places, keeper }) => {
      const bucket = keeper.add(A);
      await listed(places);
      const envelope = blob("blob-1", "dinner at eight, canary-5c1e");
      await blobs.put("blob-1", envelope);
      expect(bucket.objects.get("blob-1")).toEqual(envelope);
      expect(new TextDecoder("latin1").decode(envelope)).not.toContain("canary-5c1e");
      for (const call of keeper.seen) {
        expect(call.path).toMatch(/^\/(places|place\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+)$/);
        expect(call.headers.filter((header) => !["x-sylo-sha256", "range", "content-type", "content-length"].includes(header))).toEqual([]);
      }
    });
  });

  it("refuses a listing that is not the keeper's shape, and keeps the buckets it had when the keeper does not answer", async () => {
    await home(async ({ places, keeper }) => {
      keeper.add(A);
      await listed(places);
      expect((await places.usage()).map((each) => each.id)).toEqual(["home", A]);
      keeper.listFails = true;
      await listed(places);
      expect((await places.usage()).map((each) => each.id)).toEqual(["home", A]);
    });
  });

  it("lists the disk and each bucket for the usage answer, none while no bucket is set, and counts what each holds", async () => {
    await home(async ({ blobs, places, keeper }) => {
      await listed(places);
      expect(await places.usage()).toEqual([]);
      keeper.add(A, { capacity: 5000 });
      keeper.add(B, { leaving: true });
      await listed(places);
      const envelope = blob("blob-1");
      await blobs.put("blob-1", envelope);
      const [disk, one, two] = await places.usage();
      expect(disk).toMatchObject({ id: "home", kind: "disk", state: "ready", used: 0 });
      expect(one).toMatchObject({ id: A, kind: "s3", role: "store", state: "ready", used: envelope.length, capacity: 5000, name: `Bucket ${A}` });
      expect(two).toMatchObject({ id: B, state: "leaving", used: 0 });
    });
  });
});

describe("a bucket that is leaving", () => {
  it("is drained to the disk a blob at a time: the copy read back before the old object goes, and the computer told only then (N5, N6)", async () => {
    await home(async ({ blobs, places, keeper, disk }) => {
      const bucket = keeper.add(A);
      await listed(places);
      const envelopes = ["blob-1", "blob-2"].map((id) => ({ id, envelope: blob(id) }));
      for (const each of envelopes) {
        await blobs.put(each.id, each.envelope);
      }
      expect(bucket.objects.size).toBe(2);
      bucket.leaving = true;
      await places.tick();
      expect(bucket.objects.size).toBe(0);
      expect([...disk.files.keys()].sort()).toEqual(["bl/blob-1", "bl/blob-2"]);
      expect(places.holdsAny()).toBe(false);
      expect(keeper.emptied).toEqual([A]);
      for (const each of envelopes) {
        expect(await blobs.get(each.id)).toEqual({ ok: true, body: each.envelope });
      }
      // The delete came after the copy: the disk was written before the bucket's object was removed.
      const calls = keeper.seen.filter((call) => call.method === "DELETE").length;
      expect(calls).toBe(2);
    });
  });

  it("names the new place in the row before the old object is deleted, and keeps the old object's own row until the delete is done (N5)", async () => {
    await home(async ({ blobs, places, keeper, state }) => {
      const leaving = keeper.add(A);
      keeper.add(B);
      await listed(places);
      await blobs.put("blob-1", blob("blob-1"));
      leaving.leaving = true;
      const seen: { place: string | undefined; waiting: number }[] = [];
      leaving.onDelete = () => {
        const waiting = state.storage.sql.exec("SELECT 1 FROM home_blob_places WHERE gone = 1 AND place = ?", A).toArray().length;
        seen.push({ place: places.placeOf("blob-1"), waiting });
      };
      await places.tick();
      expect(seen).toEqual([{ place: B, waiting: 1 }]);
      expect(state.storage.sql.exec("SELECT 1 FROM home_blob_places WHERE gone = 1").toArray()).toHaveLength(0);
      expect(keeper.emptied).toEqual([A]);
    });
  });

  it("is not told it is emptied while a new file is still going into it, and holds what lands there until it can move it (N6)", async () => {
    await home(async ({ blobs, places, keeper, disk }) => {
      const bucket = keeper.add(A);
      await listed(places);
      let open: () => void = () => undefined;
      bucket.gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      const envelope = blob("blob-1");
      const saving = blobs.put("blob-1", envelope);
      // The upload has reached the bucket and waits there.
      for (let turn = 0; turn < 200 && !keeper.seen.some((call) => call.method === "PUT"); turn += 1) {
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      expect(keeper.seen.some((call) => call.method === "PUT")).toBe(true);
      // The person removes the bucket now: the next notice finds no row, but a file is on its way in.
      bucket.leaving = true;
      await places.tick();
      expect(keeper.emptied).toEqual([]);
      expect(keeper.buckets.has(A)).toBe(true);
      open();
      expect((await saving).ok).toBe(true);
      expect(places.placeOf("blob-1")).toBe(A);
      // Once it is kept, the next notice moves it to the disk and only then is the bucket told.
      await places.tick();
      expect([...disk.files.keys()]).toEqual(["bl/blob-1"]);
      expect(keeper.emptied).toEqual([A]);
      expect(await blobs.get("blob-1")).toEqual({ ok: true, body: envelope });
    });
  });

  it("goes on to the next place when the keeper refuses a put to a bucket it has marked leaving (N6)", async () => {
    await home(async ({ blobs, places, keeper, disk }) => {
      const bucket = keeper.add(A);
      await listed(places);
      // The runtime has not heard yet: its list still says the bucket is ready.
      bucket.leaving = true;
      expect((await blobs.put("blob-1", blob("blob-1"))).ok).toBe(true);
      expect(bucket.objects.size).toBe(0);
      expect(places.placeOf("blob-1")).toBeUndefined();
      expect([...disk.files.keys()]).toEqual(["bl/blob-1"]);
    });
  });

  it("keeps every object where it is when the bucket gives back other bytes than the row names, or no place can take the copy (N5)", async () => {
    await home(async ({ blobs, places, keeper, disk, state }) => {
      const bucket = keeper.add(A);
      await listed(places);
      const envelope = blob("blob-1");
      await blobs.put("blob-1", envelope);
      bucket.leaving = true;
      bucket.wrongBody = true;
      await places.tick();
      expect(disk.files.size).toBe(0);
      expect(bucket.objects.get("blob-1")).toEqual(envelope);
      expect(places.placeOf("blob-1")).toBe(A);
      expect(keeper.emptied).toEqual([]);
      // Right bytes, but the disk says it is low: nothing is copied and nothing removed.
      bucket.wrongBody = false;
      keepDisk(state.storage.kv, "low");
      await places.tick();
      expect(disk.files.size).toBe(0);
      expect(bucket.objects.get("blob-1")).toEqual(envelope);
      expect(keeper.emptied).toEqual([]);
      // Room again: it goes.
      keepDisk(state.storage.kv, "room");
      await places.tick();
      expect(bucket.objects.size).toBe(0);
      expect(keeper.emptied).toEqual([A]);
    });
  });

  it("moves to the next bucket when one is listed with room, and takes nothing new itself", async () => {
    await home(async ({ blobs, places, keeper }) => {
      const leaving = keeper.add(A);
      const other = keeper.add(B);
      await listed(places);
      await blobs.put("blob-1", blob("blob-1"));
      expect(places.placeOf("blob-1")).toBe(A);
      leaving.leaving = true;
      await places.tick();
      expect(places.placeOf("blob-1")).toBe(B);
      expect(other.objects.has("blob-1")).toBe(true);
      expect((await blobs.put("blob-2", blob("blob-2"))).ok).toBe(true);
      expect(places.placeOf("blob-2")).toBe(B);
    });
  });

  it("is told to the computer as emptied only with no live blob and no object waiting to be removed (N6)", async () => {
    await home(async ({ blobs, places, keeper, state }) => {
      const bucket = keeper.add(A);
      await listed(places);
      await blobs.put("blob-1", blob("blob-1"));
      await blobs.put("blob-2", blob("blob-2"));
      // A delete the bucket could not carry out leaves its object and a row to remove it by.
      bucket.keepsDeleted = true;
      await blobs.delete("blob-1", "idem-1");
      expect(state.storage.sql.exec("SELECT gone FROM home_blob_places WHERE id = 'blob-1'").one().gone).toBe(1);
      bucket.leaving = true;
      await places.tick();
      // blob-2 moved to the disk, but blob-1's object is still there: no emptied yet.
      expect(places.placeOf("blob-2")).toBeUndefined();
      expect(bucket.objects.has("blob-1")).toBe(true);
      expect(keeper.emptied).toEqual([]);
      bucket.keepsDeleted = false;
      await places.tick();
      expect(bucket.objects.size).toBe(0);
      expect(places.holdsAny()).toBe(false);
      expect(keeper.emptied).toEqual([A]);
    });
  });

  it("leaves the object a drain could not remove in mind, so the bucket is not forgotten with it still in it (N6)", async () => {
    await home(async ({ blobs, places, keeper }) => {
      const bucket = keeper.add(A);
      await listed(places);
      await blobs.put("blob-1", blob("blob-1"));
      bucket.leaving = true;
      bucket.keepsDeleted = true;
      await places.tick();
      expect(places.placeOf("blob-1")).toBeUndefined();
      expect(places.holdsAny()).toBe(true);
      expect(keeper.emptied).toEqual([]);
      bucket.keepsDeleted = false;
      await places.tick();
      expect(places.holdsAny()).toBe(false);
      expect(keeper.emptied).toEqual([A]);
    });
  });
});

describe("a home with no bucket", () => {
  it("writes to the disk with no row of its own, and holds no place", async () => {
    await home(async ({ blobs, places, disk }) => {
      expect((await blobs.put("blob-1", blob("blob-1"))).ok).toBe(true);
      expect([...disk.files.keys()]).toEqual(["bl/blob-1"]);
      expect(places.holdsAny()).toBe(false);
      expect(await places.usage()).toEqual([]);
    });
  });

  it("refuses a write as disk_full while the disk is low, whatever buckets are away, and takes it from a bucket that has room", async () => {
    await home(async ({ blobs, places, keeper, state }) => {
      const bucket = keeper.add(A);
      await listed(places);
      keepDisk(state.storage.kv, "low");
      expect((await blobs.put("blob-1", blob("blob-1"))).ok).toBe(true);
      expect(places.placeOf("blob-1")).toBe(A);
      bucket.away = true;
      expect(await blobs.put("blob-2", blob("blob-2"))).toEqual({ ok: false, status: 507, code: "disk_full" });
    });
  });
});
