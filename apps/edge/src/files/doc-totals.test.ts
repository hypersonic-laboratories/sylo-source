// The totals kept of the documents (`doc-totals.ts`) against what the tables hold: after a random mix of every write a document goes through (made, revised, deleted, hung on a
// message, kept, given a thumbnail, put as a blob, verified, flipped, swept, rolled back) each total equals a count of the tables, which is the old scan and the oracle here.
import { describe, expect, it } from "vitest";
import { DocTotals, WaitingTotals } from "./doc-totals.ts";
import { KEEP_OBJECT_COPIES_MS } from "./docs-move.ts";
import { type DocsRig, inDocsWorld } from "./test-docs-world.ts";

const AT = Date.UTC(2026, 10, 12, 12);

/** The counts the totals stand for, taken the way the code did before they were kept: a scan of every row. */
function counted(storage: DurableObjectStorage): { count: number; bytes: number; thumbs: number; unverified: number; uncopied: number } {
  const { sql } = storage;
  const one = (query: string): number => Number((sql.exec(query).one() as { n: number }).n);
  return {
    count: one("SELECT count(*) AS n FROM artifacts"),
    bytes: one("SELECT coalesce(sum(bytes), 0) AS n FROM artifacts"),
    thumbs: one("SELECT coalesce(sum(bytes), 0) AS n FROM artifact_thumbs"),
    unverified: one("SELECT count(*) AS n FROM artifact_bodies WHERE blob_ok = 0") + one("SELECT count(*) AS n FROM artifact_thumbs WHERE blob_ok = 0"),
    uncopied: one("SELECT count(*) AS n FROM artifacts WHERE copied IS NULL"),
  };
}

function waitingCounted(storage: DurableObjectStorage): { count: number; bytes: number } {
  const row = storage.sql.exec("SELECT count(*) AS n, coalesce(sum(bytes), 0) AS b FROM files WHERE state = 'waiting'").one() as { n: number; b: number };
  return { count: Number(row.n), bytes: Number(row.b) };
}

/** A small deterministic generator, so a failing mix is the same mix again. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const bodyOf = (next: () => number): string => "w".repeat(Math.floor(next() * 3000) + 1);

interface Mix {
  readonly rig: DocsRig;
  readonly next: () => number;
  readonly ids: string[];
  made: number;
  thumbs: number;
  flipped: boolean;
}

type Op = (mix: Mix, id: string, step: number) => Promise<void>;

/** The writes a document goes through, each with the weight it is drawn with. A write that needs a document is given one the mix holds. */
const OPS: readonly (readonly [number, Op])[] = [
  [
    14,
    async (mix, _id, step) => {
      const { store } = mix.rig.world;
      const id = `t${step}-${mix.made++}`;
      await store.artifacts.create({
        id,
        title: `title ${id}`,
        text: bodyOf(mix.next),
        state: "ready",
        now: AT + mix.made,
        outside: false,
        ...(mix.next() < 0.2 ? { picture: { width: 8, height: 8 } } : {}),
      });
      mix.ids.push(id);
    },
  ],
  [
    14,
    async (mix, id, step) => {
      const { store } = mix.rig.world;
      const got = await store.artifacts.get(id);
      if (got !== undefined) {
        await store.artifacts.revise(id, { text: bodyOf(mix.next) }, got.ref.version, AT + 1_000 + step);
      }
    },
  ],
  [
    6,
    async (mix, id, step) => {
      const { store } = mix.rig.world;
      const got = await store.artifacts.get(id);
      if (got !== undefined) {
        await store.artifacts.revise(id, { title: `renamed ${step}` }, got.ref.version, AT + 1_000 + step);
      }
    },
  ],
  [
    10,
    async (mix, id) => {
      expect(await mix.rig.world.store.artifacts.remove(id)).toBe(true);
      mix.ids.splice(mix.ids.indexOf(id), 1);
    },
  ],
  [
    6,
    async (mix, id) => {
      await mix.rig.world.store.artifacts.attach([id], 1 + Math.floor(mix.next() * 5));
    },
  ],
  [
    4,
    async (mix, id) => {
      await mix.rig.world.store.artifacts.keep(id, mix.next() < 0.5);
    },
  ],
  [
    12,
    async (mix, id) => {
      const { store } = mix.rig.world;
      const got = await store.artifacts.get(id);
      if (got !== undefined) {
        const bytes = new TextEncoder().encode(`thumb ${"p".repeat(Math.floor(mix.next() * 800) + 10)}`);
        await store.artifactThumbs.put(id, { of: String(got.ref.version), r: ++mix.thumbs, mime: "image/jpeg", w: 8, h: 8, bytes });
      }
    },
  ],
  [
    16,
    // A step of the move: puts and verifies a batch, copies words, flips when nothing is unverified.
    async (mix) => {
      await mix.rig.move.step();
      mix.flipped ||= mix.rig.move.state() === "flipped";
    },
  ],
  [
    4,
    // A thread's erasure takes every document made in it, with their blobs noted for the sweep.
    async (held, _id, step) => {
      const { store } = held.rig.world;
      const thread = `side-${step}`;
      const made = [`${thread}-a`, `${thread}-b`];
      for (const id of made) {
        await store.artifacts.create({ id, title: "in a thread", text: bodyOf(held.next), state: "ready", now: AT + step, outside: false, thread });
      }
      await store.transcript.erase(thread, AT + step);
      expect(await store.artifacts.get(made[0] as string)).toBeUndefined();
    },
  ],
  [
    4,
    // The 14 days pass: the object copies of verified rows are emptied.
    async (mix) => {
      mix.rig.clock.at += KEEP_OBJECT_COPIES_MS + 1;
      await mix.rig.settle();
    },
  ],
  [
    3,
    async (mix) => {
      if (mix.rig.move.state() === "flipped") {
        await mix.rig.move.rollback();
      } else {
        mix.rig.move.resume();
      }
    },
  ],
];

function draw(next: () => number): Op {
  const total = OPS.reduce((sum, [weight]) => sum + weight, 0);
  let left = next() * total;
  for (const [weight, op] of OPS) {
    left -= weight;
    if (left < 0) {
      return op;
    }
  }
  return OPS[0]?.[1] as Op;
}

async function driveMix(rig: DocsRig, seed: number, steps: number): Promise<boolean> {
  const { store, storage } = rig.world;
  const held: Mix = { rig, next: random(seed), ids: [], made: 0, thumbs: 0, flipped: false };
  for (let step = 0; step < steps; step++) {
    const id = held.ids[Math.floor(held.next() * held.ids.length)];
    // The first write is a document; later a write that needs one is given one.
    const op = id === undefined ? (OPS[0]?.[1] as Op) : draw(held.next);
    await op(held, id ?? "", seed * 1000 + step);
    const now = counted(storage);
    expect(new DocTotals(storage).read(), `after step ${step} of seed ${seed}`).toEqual(now);
    // What the object holds as its own is every document's and thumbnail's whole size, wherever it is held.
    expect(store.files.localBytes(), `local bytes after step ${step} of seed ${seed}`).toBe(now.bytes + now.thumbs);
    expect(store.files.unverified()).toBe(now.unverified);
    const usage = await store.artifacts.usage();
    expect({ count: usage.count, bytes: usage.bytes }).toEqual({ count: now.count, bytes: now.bytes });
  }
  return held.flipped;
}

describe("the totals kept of the documents", () => {
  it("totals.equal-recount: after a random mix of every write, each total equals a count of the tables", async () => {
    let flippedAny = false;
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      await inDocsWorld(async (rig) => {
        flippedAny = (await driveMix(rig, seed, 70)) || flippedAny;
        // Whatever the mix left, a count of the tables is what the totals say, and counting again changes nothing.
        expect(new DocTotals(rig.world.storage).recount()).toEqual(counted(rig.world.storage));
        expect(new DocTotals(rig.world.storage).read()).toEqual(counted(rig.world.storage));
      });
    }
    // The mixes reached the flip, so the blob_ok flips and the sweep were part of what was held equal.
    expect(flippedAny).toBe(true);
  }, 240_000);

  it("totals.backfill-once: an object kept before the totals were counts them once, exactly, and reads them in one row after", async () => {
    await inDocsWorld(async (rig) => {
      await rig.seed(12);
      await rig.settle();
      const { storage } = rig.world;
      storage.kv.delete("docs.totals");
      storage.kv.delete("files.waiting");
      const before = storage.kv.get("docs.totals");
      expect(before).toBeUndefined();
      // A first read counts the tables; the next is the kept row.
      expect(new DocTotals(storage).read()).toEqual(counted(storage));
      expect(storage.kv.get("docs.totals")).toEqual(counted(storage));
      expect(new WaitingTotals(storage).read()).toEqual(waitingCounted(storage));
      // A damaged row is counted again, never believed.
      storage.kv.put("docs.totals", { count: -4, bytes: "many" });
      expect(rig.world.store.files.localBytes()).toBe(counted(storage).bytes + counted(storage).thumbs);
      expect(storage.kv.get("docs.totals")).toEqual(counted(storage));
    });
  });

  it("totals.roll-back: a write that is rolled back takes its change to the totals with it", async () => {
    await inDocsWorld(async (rig) => {
      await rig.seed(3);
      const { storage } = rig.world;
      const held = new DocTotals(storage).read();
      expect(() =>
        storage.transactionSync(() => {
          new DocTotals(storage).around("never", () =>
            storage.sql.exec(
              "INSERT INTO artifacts (id, at, changed, version, state, kept, bytes, record, rev, sealed, picture) VALUES ('never', 1, 1, 1, 'ready', 0, 999, 'r-never', 1, X'00', 0)",
            ),
          );
          expect(new DocTotals(storage).read().count).toBe(held.count + 1);
          throw new Error("rolled back");
        }),
      ).toThrow("rolled back");
      expect(new DocTotals(storage).read()).toEqual(held);
      expect(held).toEqual(counted(storage));
    });
  });

  it("totals.waiting: the files that wait for a key are kept as they come, are stored and go", async () => {
    await inDocsWorld(async (rig) => {
      const { rows, storage } = rig.world;
      const put = (id: string, bytes: number) =>
        rows.putWaiting({ id, at: AT, bytes, sealed: new Uint8Array(4), work: "w", class: "files" }, [{ idx: 0, blob: `b-${id}`, sealed: new Uint8Array(2) }]);
      put("f1", 100);
      put("f2", 250);
      expect(rows.waiting()).toEqual({ count: 2, bytes: 350 });
      rows.stored("f1");
      expect(rows.waiting()).toEqual({ count: 1, bytes: 250 });
      rows.remove("f2");
      expect(rows.waiting()).toEqual({ count: 0, bytes: 0 });
      rows.remove("f1");
      expect(rows.waiting()).toEqual(waitingCounted(storage));
    });
  });
});
