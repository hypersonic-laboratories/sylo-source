// What the person reads of the Drive through the move of documents into blobs (`doc-totals.ts` `DocsBackend`, `files-desk.ts` `shownUsed`): the padded blob form is by design,
// but the person must not pay for it. The usage frame's `used`, the Storage breakdown's parts and the bytes past the plan show each document's, picture's and thumbnail's own,
// unpadded size, so the move leaves the total and every category as it was, to the byte, at every step of it; and a blob put and not yet verified is counted once.
import { describe, expect, it } from "vitest";
import { sendOutbox } from "../outbox.ts";
import { type RecordContext, recordKinds } from "../sealed-store.ts";
import { BLOB_SEAL_OVERHEAD, DocsBackend, docBlobLength } from "./doc-totals.ts";
import { KEEP_OBJECT_COPIES_MS } from "./docs-move.ts";
import { FilesDesk } from "./files-desk.ts";
import { refusesGrowth } from "./storage-overage.ts";
import { type DocsRig, inDocsWorld } from "./test-docs-world.ts";

const encoder = new TextEncoder();

interface Shown {
  readonly used: number;
  readonly parts: string;
}

/** What the usage frame says now: the total and each category, through the desk a client asks. */
async function shown(rig: DocsRig): Promise<Shown> {
  const { world } = rig;
  const desk = new FilesDesk({ ...world.host, localBytes: () => world.rows.localBytes() });
  await desk.usage(world.socket, { type: "usage_get", requestId: `u-${world.sent.length}` });
  const frame = world.sent.at(-1);
  if (frame === undefined || frame.type !== "usage" || "code" in frame) {
    throw new Error(`no usage: ${JSON.stringify(frame)}`);
  }
  const { used } = frame;
  const parts = frame.parts ?? [];
  if (used === undefined) {
    throw new Error("the frame has no total");
  }
  expect(
    parts.reduce((sum, part) => sum + part.bytes, 0),
    "the parts add up to the total",
  ).toBe(used);
  return { used, parts: parts.map((part) => `${part.class}=${part.bytes}`).join(" ") };
}

/** What the backend counts of the live blobs of `core`. */
function coreBlobBytes(rig: DocsRig): number {
  let bytes = 0;
  for (const blob of rig.world.backend.blobs.values()) {
    bytes += blob.scope === "core" ? blob.envelope.length : 0;
  }
  return bytes;
}

/** What the backend counts of the documents' move, read from the backend's own tables and never from what the object kept: blobs and tombstones of `core`, catalog records. */
function backendDocs(rig: DocsRig): number {
  const { backend } = rig.world;
  let bytes = 0;
  for (const blob of backend.blobs.values()) {
    bytes += blob.scope === "core" ? blob.envelope.length : 0;
  }
  for (const tombstone of backend.tombstones.values()) {
    bytes += tombstone.scope === "core" ? tombstone.bytes : 0;
  }
  for (const record of backend.records.values()) {
    if (record.scope === "core" && record.kind === "artifact") {
      bytes += record.deleted === true ? Math.min(256, record.was ?? 0) : record.envelope.length;
    }
  }
  return bytes;
}

async function realUsed(rig: DocsRig): Promise<number> {
  const intent = await rig.world.host.anyIntent();
  const answer = intent === undefined ? undefined : await rig.world.reach.usage(intent);
  if (answer === undefined || !answer.ok) {
    throw new Error("no usage");
  }
  return answer.body.used;
}

/** The documents' own bytes, bodies and thumbnails, as the tables hold them whatever the move has done. */
function wholeDocuments(rig: DocsRig): number {
  const one = (query: string): number => Number((rig.world.storage.sql.exec(query).one() as { n: number }).n);
  return one("SELECT coalesce(sum(bytes), 0) AS n FROM artifacts") + one("SELECT coalesce(sum(bytes), 0) AS n FROM artifact_thumbs");
}

/** Sends everything the outbox holds, as the object does between steps. */
async function flush(rig: DocsRig): Promise<void> {
  const intent = await rig.world.host.anyIntent();
  if (intent === undefined) {
    throw new Error("no intent");
  }
  for (let round = 0; round < 20 && (await sendOutbox(rig.world.store.outbox, (body) => rig.world.reach.changeset(intent, body))) !== "drained"; round++) {
    // Until drained.
  }
}

/** A chat message, a note of the memory and an attachment: what the account holds beside its documents. */
function others(rig: DocsRig): void {
  const { world } = rig;
  const put = (ctx: RecordContext, text: string): void => {
    world.store.copies.put(ctx, world.keys.seal(ctx, encoder.encode(text)));
  };
  put({ use: "record", scope: "conversation", kind: recordKinds.message, id: "chat-1", version: 1 }, "a message ".repeat(40));
  put({ use: "record", scope: "conversation", kind: recordKinds.message, id: "chat-2", version: 1 }, "another message ".repeat(17));
  put({ use: "record", scope: "core", kind: recordKinds.note, id: "memory-1", version: 1 }, "a note of the memory ".repeat(23));
  world.storage.sql.exec("INSERT INTO attachments (id, at, by, bytes, record, version, sealed) VALUES ('att-1', 1, NULL, 12345, 'att-rec-1', 1, x'00')");
}

describe("the total the person reads, through the move into blobs", () => {
  it("drive.total-through-move: the total and each category are the same to the byte before the move, in dual, at every row of the backfill (put, not yet verified), flipped, sent to the backend and after the 14 days", {
    timeout: 240_000,
  }, async () => {
    await inDocsWorld(async (rig) => {
      await rig.seed(14);
      others(rig);
      await flush(rig);
      const before = await shown(rig);
      expect(before.used).toBeGreaterThan(wholeDocuments(rig));
      expect(rig.world.rows.docsBackend()).toBe(0);

      const checked: string[] = [];
      const same = async (when: string): Promise<void> => {
        const now = await shown(rig);
        expect(now, when).toEqual(before);
        checked.push(when);
      };

      // Every row of the backfill, between its put and its verify, and the rows before it already verified.
      rig.hooks.beforeVerify = async () => {
        await same(`row ${checked.length}: blob put, not yet verified`);
      };

      await same("none");
      expect(await rig.move.step()).toBe("more");
      expect(rig.move.state()).toBe("dual");
      await same("dual");
      await flush(rig);
      await same("dual, words sent");
      // The backfill: a few batches, every row put and read back in turn.
      for (let batch = 0; batch < 20 && (await rig.move.step()) === "more" && rig.move.state() === "backfill"; batch++) {
        // each batch is one step
      }
      expect(checked.filter((when) => when.includes("blob put")).length).toBeGreaterThanOrEqual(14);
      await same("after the batch");
      await rig.settle();
      rig.hooks.beforeVerify = undefined;
      expect(rig.move.state()).toBe("flipped");
      await same("flipped");
      await flush(rig);
      await same("flipped, catalog sent");

      // What the backend counts of it is more, and its wall (`backend` of the sample) is that count; the person's total is not.
      const real = await realUsed(rig);
      expect(backendDocs(rig)).toBeGreaterThan(wholeDocuments(rig));
      expect(real).toBeGreaterThan(before.used);
      expect(real - backendDocs(rig) + wholeDocuments(rig) + 12_345).toBe(before.used);
      expect(rig.world.rows.docsBackend()).toBe(backendDocs(rig));

      rig.clock.at += KEEP_OBJECT_COPIES_MS + 1;
      await rig.settle();
      expect(Number((rig.world.storage.sql.exec("SELECT count(*) AS n FROM artifact_bodies WHERE length(sealed) = 0").one() as { n: number }).n)).toBe(14);
      await same("after the 14 days");
    });
  });

  it("drive.total-add-delete: documents added, revised and deleted while the move runs are each counted at their own size, and the move adds nothing", {
    timeout: 240_000,
  }, async () => {
    await inDocsWorld(async (rig) => {
      others(rig);
      const ids = await rig.seed(8);
      await flush(rig);
      /** The total the person should read: what the backend counts of everything but the documents' move, the attachments and every document's whole size. */
      const expected = async (): Promise<number> => (await realUsed(rig)) - backendDocs(rig) + wholeDocuments(rig) + 12_345;
      const agree = async (when: string): Promise<void> => {
        const now = await shown(rig);
        expect(now.used, when).toBe(await expected());
        expect(rig.world.rows.docsBackend(), `${when}: what the object kept equals what the backend counts`).toBe(backendDocs(rig));
      };
      const baseline = (await realUsed(rig)) - backendDocs(rig) + 12_345;
      await agree("none");
      expect(await rig.move.step()).toBe("more");
      // Added while in dual, and between the rows of the backfill.
      let added = 0;
      rig.hooks.beforeVerify = async () => {
        await agree(`during the backfill, ${added} added`);
        if (added < 3) {
          added += 1;
          await rig.world.store.artifacts.create({
            id: `late${added}`,
            title: `late ${added}`,
            text: `a document made during the move ${"x".repeat(added * 700)}`,
            state: "ready",
            now: rig.clock.at + added,
            outside: false,
          });
        }
      };
      await rig.move.step();
      rig.hooks.beforeVerify = undefined;
      await agree("backfill");
      await rig.settle();
      expect(rig.move.state()).toBe("flipped");
      await flush(rig);
      await agree("flipped");

      // Deleted after the flip: the blobs wait for the sweep (still counted at the backend, not shown), then leave tombstones at the backend, which are not shown either.
      const removed = await rig.world.store.artifacts.remove(ids[0] as string);
      expect(removed).toBe(true);
      await agree("deleted, blobs waiting for the sweep");
      await rig.settle();
      await flush(rig);
      await agree("deleted, swept");
      expect(rig.world.rows.docsBackend()).toBe(backendDocs(rig));
      // A revision after the flip waits as an unverified row and is its new whole size at once, the blob it replaces still at the backend.
      const held = await rig.world.store.artifacts.get(ids[1] as string);
      await rig.world.store.artifacts.revise(
        ids[1] as string,
        { text: "a body written after the flip ".repeat(50) },
        held?.ref.version as number,
        rig.clock.at + 9,
      );
      await agree("revised, new blob not yet put");
      await rig.settle();
      await flush(rig);
      await agree("revised, moved");
      // Every document gone: what is shown is what the account held beside them, whatever tombstones and catalog records the backend still counts.
      for (const id of [...ids.slice(1), "late1", "late2", "late3"]) {
        await rig.world.store.artifacts.remove(id);
      }
      await rig.settle();
      await flush(rig);
      await agree("all deleted");
      expect((await shown(rig)).used).toBe(baseline);
      expect(wholeDocuments(rig)).toBe(0);
      expect(backendDocs(rig)).toBeGreaterThan(0);
    });
  });

  it("drive.total-rollback: a rollback to dual inside the window, and the move taken up again, leave the total as it was", async () => {
    await inDocsWorld(async (rig) => {
      await rig.seed(7);
      others(rig);
      await flush(rig);
      const before = await shown(rig);
      await rig.settle();
      await flush(rig);
      expect(rig.move.state()).toBe("flipped");
      expect(await shown(rig)).toEqual(before);
      // Back to dual: reads come from the object again, the backend's blobs stay where they are and are still taken out of its count.
      expect(await rig.move.rollback()).toBe(true);
      expect(rig.move.state()).toBe("dual");
      expect(await shown(rig)).toEqual(before);
      expect(rig.world.rows.docsBackend()).toBe(backendDocs(rig));
      // Taken up again from the start: the rows that were verified stay verified, nothing is put twice, and nothing is counted twice.
      rig.move.resume();
      await rig.settle();
      await flush(rig);
      expect(rig.move.state()).toBe("flipped");
      expect(await shown(rig)).toEqual(before);
      expect(rig.world.rows.docsBackend()).toBe(backendDocs(rig));
    });
  });

  it("drive.total-put-failed: a blob whose put the backend refused was never counted, and the total is as it was", async () => {
    await inDocsWorld(async (rig) => {
      await rig.seed(5);
      others(rig);
      await flush(rig);
      const before = await shown(rig);
      rig.faults.putBlob = 1000;
      expect(await rig.settle()).toBe("wait");
      expect(rig.coreBlobs()).toBe(0);
      expect(rig.world.rows.docsBackend()).toBe(0);
      expect(await shown(rig)).toEqual(before);
      // The refused puts are deleted by the sweep: the backend holds none of them, so nothing is taken out and nothing is added.
      rig.faults.putBlob = 0;
      expect(await rig.settle()).toBe("idle");
      await flush(rig);
      expect(await shown(rig)).toEqual(before);
      expect(rig.world.rows.docsBackend()).toBe(backendDocs(rig));
    });
  });

  it("drive.total-wall: the backend's wall is still its real count: a save is refused for the padded blob it will be even where the person's total has room", async () => {
    await inDocsWorld(async (rig) => {
      await rig.seed(6);
      await rig.settle();
      await flush(rig);
      const real = await realUsed(rig);
      const person = await shown(rig);
      expect(real).toBeGreaterThan(person.used);
      // A test limit (no reserve) 100 bytes over the backend's real count.
      expect((await rig.world.reach.setRoom(0, real + 100)).ok).toBe(true);
      const desk = new FilesDesk({ ...rig.world.host, localBytes: () => rig.world.rows.localBytes() });
      expect(await desk.growthRoom(50, 50)).toBe("ok");
      expect(await desk.growthRoom(50, 150)).toBe("full");
      // The sample's two numbers keep their meaning: `used` is what the person reads (what the overage is taken from), `backend` the backend's own count.
      const sample = { used: person.used, backend: real, limit: real + 100, reserve: 0, told: 0 };
      expect(refusesGrowth(sample, 50, 50)).toBe(false);
      expect(refusesGrowth(sample, 50, 150)).toBe(true);
      expect(refusesGrowth({ ...sample, used: real }, 150, 50)).toBe(true);
    });
  });

  it("drive.total-estimate: a blob the object kept no size of is given the size its bytes make, which is what the backend counts, and a lost total is counted again from what is kept", async () => {
    await inDocsWorld(async (rig) => {
      await rig.seed(9);
      await rig.settle();
      await flush(rig);
      const { storage } = rig.world;
      const kept = rig.world.rows.docsBackend();
      expect(kept).toBe(backendDocs(rig));
      // The seal's own bytes are what the estimate rests on.
      expect(BLOB_SEAL_OVERHEAD).toBe(260);
      expect(coreBlobBytes(rig)).toBeGreaterThanOrEqual(9 * (4096 + BLOB_SEAL_OVERHEAD));
      // A total lost or damaged is made again from the sizes kept.
      storage.kv.delete("docs.backend");
      expect(new DocsBackend(storage).read()).toBe(kept);
      storage.kv.put("docs.backend", { live: -1, gone: "many" });
      expect(new DocsBackend(storage).read()).toBe(kept);
      // A move made before sizes were kept: no size is held, and each verified row is given the size its bytes make, the backend's own count of its blob, exactly.
      for (const [key] of [...storage.kv.list({ prefix: "docs." })]) {
        if (key !== "docs.totals") {
          storage.kv.delete(key);
        }
      }
      expect(new DocsBackend(storage).read()).toBe(coreBlobBytes(rig));
      expect(docBlobLength(0)).toBe(4096 + BLOB_SEAL_OVERHEAD);
    });
  });
});
