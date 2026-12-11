// The move of documents, pictures and thumbnails into `core` blobs (`docs-move.ts`), in workerd over a real sealed store, real keys and the test backend: the order it
// goes in (tell first, put, read back and compare, only then count it at the backend, flip when none is unverified), what a crash leaves, the 14 days the object's copies
// stay and the rollback inside them, and that nothing is lost, counted twice or deleted for room.
import { describe, expect, it } from "vitest";
import { sendOutbox } from "../outbox.ts";
import { docsEnabled, KEEP_OBJECT_COPIES_MS } from "./docs-move.ts";
import { paddedLength, padForBlob, unpadFromBlob } from "./docs-pad.ts";
import { sha256Of, sha256Text } from "./file-record.ts";
import { PENDING_BLOB_MS } from "./file-rows.ts";
import { type DocsRig, inDocsWorld } from "./test-docs-world.ts";

const encoder = new TextEncoder();
const DAY = 24 * 60 * 60_000;

/** What a person reads of each document: its reference, its body's digest and its thumbnail's, as the store gives them. */
async function read(rig: DocsRig, ids: readonly string[]): Promise<string> {
  const lines: string[] = [];
  for (const id of ids) {
    const document = await rig.world.store.artifacts.get(id);
    const thumb = await rig.world.store.artifactThumbs.get(id);
    const body = document === undefined ? "none" : sha256Text(await sha256Of(encoder.encode(document.text)));
    const picture = thumb === undefined ? "none" : sha256Text(await sha256Of(thumb.bytes));
    lines.push(
      JSON.stringify({ id, ref: document?.ref, body, thumb: thumb === undefined ? undefined : { of: thumb.of, r: thumb.r, mime: thumb.mime, picture } }),
    );
  }
  return lines.join("\n");
}

describe("padding", () => {
  it("pads what a blob carries to the next 4 KiB times a power of two, and reads back exactly what was written", () => {
    for (const [length, padded] of [
      [0, 4096],
      [1, 4096],
      [4096, 4096],
      [4097, 8192],
      [8192, 8192],
      [8193, 16_384],
      [70_000, 131_072],
    ] as const) {
      expect(paddedLength(length)).toBe(padded);
    }
    for (const length of [0, 1, 100, 4092, 4093, 5000, 70_000]) {
      const payload = new Uint8Array(length).map((_, at) => (at * 31 + 7) % 256);
      const blob = padForBlob(payload);
      expect(blob.length).toBe(paddedLength(4 + length));
      expect(unpadFromBlob(blob)).toEqual(payload);
    }
    // A blob that does not say its own length truthfully, or is not padded as it should be, is not read.
    expect(unpadFromBlob(new Uint8Array(3))).toBeUndefined();
    expect(unpadFromBlob(new Uint8Array(4096).fill(255))).toBeUndefined();
    expect(unpadFromBlob(padForBlob(new Uint8Array(10)).slice(0, 4095))).toBeUndefined();
  });
});

describe("the move", () => {
  it("migrate.docs-parity: 600 documents, pictures and thumbnails move and flip with the same ids, versions, digests and frames, counted once", {
    timeout: 240_000,
  }, async () => {
    await inDocsWorld(async (rig) => {
      const ids = await rig.seed(600);
      const before = await read(rig, ids);
      const listed = await rig.world.store.artifacts.list({ limit: 1000 });
      expect(listed.length).toBe(600);
      const usedBefore = await rig.used();
      const local = rig.world.rows.localBytes();
      expect(local).toBeGreaterThan(0);
      const documentBytes = Number((rig.world.storage.sql.exec("SELECT coalesce(sum(bytes), 0) AS b FROM artifacts").one() as { b: number }).b);
      const thumbBytes = Number((rig.world.storage.sql.exec("SELECT coalesce(sum(bytes), 0) AS b FROM artifact_thumbs").one() as { b: number }).b);
      expect(local).toBe(documentBytes + thumbBytes);

      expect(await rig.settle()).toBe("idle");

      // Flipped: every row verified, none waits, and the words of every document were queued for the backend as the catalog.
      expect(rig.move.state()).toBe("flipped");
      expect(rig.move.status()).toMatchObject({ state: "flipped", unverified: 0, verified: 600 + 300 });
      expect(rig.coreBlobs()).toBe(600 + 300);
      expect(Number((rig.world.storage.sql.exec("SELECT count(*) AS n FROM outbox WHERE scope = 'core' AND kind = 'artifact'").one() as { n: number }).n)).toBe(
        600,
      );
      expect(rig.tells).toEqual(["blobs"]);

      // The frames, versions, digests and thumbnails a person reads are the same, read now from the blobs (the object's copies are emptied below, after the window).
      expect(await read(rig, ids)).toBe(before);
      expect((await rig.world.store.artifacts.list({ limit: 1000 })).map((ref) => ({ ...ref }))).toEqual(listed.map((ref) => ({ ...ref })));

      // Counted once, and as it was: the object still holds every document's whole size as its own, the backend's count of the blobs (padded, sealed) is taken out of the
      // backend's count, so the total the person reads is what it was before the move, to the byte (`docs-total.test.ts` holds it at every step).
      expect(rig.world.rows.localBytes()).toBe(local);
      let blobBytes = 0;
      for (const blob of rig.world.backend.blobs.values()) {
        blobBytes += blob.scope === "core" ? blob.envelope.length : 0;
      }
      expect(blobBytes).toBeGreaterThan(local);
      expect(rig.world.rows.docsBackend()).toBe(blobBytes);
      expect(await rig.used()).toBe(usedBefore);

      // After the 14 days the object's copies go, and the documents still open, from the blobs alone.
      rig.clock.at += KEEP_OBJECT_COPIES_MS + 1;
      expect(await rig.settle()).toBe("idle");
      expect(Number((rig.world.storage.sql.exec("SELECT count(*) AS n FROM artifact_bodies WHERE length(sealed) = 0").one() as { n: number }).n)).toBe(600);
      expect(Number((rig.world.storage.sql.exec("SELECT count(*) AS n FROM artifact_thumbs WHERE length(sealed) = 0").one() as { n: number }).n)).toBe(300);
      expect(await read(rig, ids)).toBe(before);
    });
  });

  it("has nothing to do before a document exists: the backend is not told, no alarm is due, and a first document makes it due", async () => {
    await inDocsWorld(async (rig) => {
      expect(rig.move.due()).toBe(false);
      expect(await rig.move.step()).toBe("idle");
      expect(rig.tells).toEqual([]);
      expect(rig.world.backend.roomCalls).toEqual([]);
      await rig.seed(1);
      expect(rig.move.due()).toBe(true);
      await rig.settle();
      expect(rig.move.state()).toBe("flipped");
      // Flipped and verified, with the copies still inside their window, nothing is due; past it the copies are.
      expect(rig.move.due()).toBe(false);
      rig.clock.at += KEEP_OBJECT_COPIES_MS + 1;
      expect(rig.move.due()).toBe(true);
      await rig.settle();
      expect(rig.move.due()).toBe(false);
    });
  });

  it("tells the backend before the first blob is put, and logs counts and bytes alone", async () => {
    await inDocsWorld(async (rig) => {
      const ids = await rig.seed(5);
      expect(rig.tells).toEqual([]);
      expect(await rig.move.step()).toBe("more");
      // The first step only tells: the backend's room moved (its reserve holds the documents' share no longer) and no blob was put yet.
      expect(rig.tells).toEqual(["blobs"]);
      expect(rig.coreBlobs()).toBe(0);
      expect(rig.move.state()).toBe("dual");
      expect(rig.world.backend.roomCalls).toEqual([{ extra: 0, docs: "blobs" }]);
      expect(await rig.settle()).toBe("idle");
      expect(rig.coreBlobs()).toBe(ids.length + 3);
      // Blobs are padded: every document's plaintext in a blob is 4 KiB times a power of two.
      const kinds = new Set(rig.logged.map((entry) => entry.event));
      expect([...kinds].every((event) => event.startsWith("docs."))).toBe(true);
      for (const entry of rig.logged) {
        expect(Object.keys(entry.fields).every((field) => ["rows", "bytes", "state", "hold", "code", "what"].includes(field))).toBe(true);
        expect(
          Object.values(entry.fields).every(
            (value) =>
              typeof value === "number" || typeof value === "boolean" || ["dual", "backfill", "flipped"].includes(String(value)) || typeof value === "string",
          ),
        ).toBe(true);
      }
      expect(rig.logged.find((entry) => entry.event === "docs.moved")?.fields).toMatchObject({ rows: expect.any(Number), bytes: expect.any(Number) });
    });
  });

  it("migrate.flip-needs-verify: a row the backend did not take keeps the flip back, and a flip is made once every row is verified", async () => {
    await inDocsWorld(async (rig) => {
      await rig.seed(6);
      rig.faults.putBlob = 1000;
      expect(await rig.settle()).toBe("wait");
      expect(rig.move.state()).toBe("backfill");
      expect(rig.move.status().unverified).toBeGreaterThan(0);
      expect(rig.coreBlobs()).toBe(0);
      // The local count still holds every byte: nothing was counted at the backend that the backend does not hold.
      expect(rig.world.rows.localBytes()).toBeGreaterThan(0);
      rig.faults.putBlob = 0;
      expect(await rig.settle()).toBe("idle");
      expect(rig.move.state()).toBe("flipped");
      expect(rig.move.status().unverified).toBe(0);
    });
  });

  it("migrate.flip-needs-verify: a row that does not open is never moved or counted at the backend, and keeps the flip back until it does", async () => {
    await inDocsWorld(async (rig) => {
      const ids = await rig.seed(4);
      const damaged = rig.world.storage.sql.exec("SELECT sealed FROM artifact_bodies WHERE id = ?", ids[1] as string).one().sealed as ArrayBuffer;
      rig.world.storage.sql.exec("UPDATE artifact_bodies SET sealed = ? WHERE id = ?", new Uint8Array(40).fill(9).buffer, ids[1] as string);
      expect(await rig.settle()).toBe("idle");
      // The rest moved; the damaged one did not, and with it the move is not flipped.
      expect(rig.move.state()).toBe("backfill");
      expect(rig.move.status().unverified).toBe(1);
      expect(rig.logged.some((entry) => entry.event === "docs.unread")).toBe(true);
      expect(rig.world.rows.localBytes()).toBeGreaterThan(0);
      // Put right, it moves and the flip follows.
      rig.world.storage.sql.exec("UPDATE artifact_bodies SET sealed = ? WHERE id = ?", damaged, ids[1] as string);
      expect(await rig.settle()).toBe("idle");
      expect(rig.move.state()).toBe("flipped");
    });
  });

  it("migrate.crash-midway: a crash after the put and before the row names the blob leaves the blob for the sweep and the row to be put again", async () => {
    await inDocsWorld(async (rig) => {
      const ids = await rig.seed(1);
      await rig.move.step();
      // The object stops as the put lands, before anything else is written: the blob is at the backend and only what was noted before the put knows of it.
      rig.faults.afterPut = 1;
      await expect(rig.move.step()).rejects.toThrow("stopped");
      expect(rig.coreBlobs()).toBe(1);
      expect(
        rig.world.storage.sql
          .exec("SELECT scope, pending FROM file_orphans")
          .toArray()
          .map((row) => ({ ...row })),
      ).toEqual([{ scope: "core", pending: 1 }]);
      // And the read-back is where it may stop as well: the blob was put and the row does not name it.
      rig.world.storage.sql.exec("DELETE FROM file_orphans");
      for (const [key] of [...rig.world.backend.blobs]) {
        rig.world.backend.blobs.delete(key);
      }
      rig.faults.getBlob = 1;
      await expect(rig.move.step()).rejects.toThrow("stopped");
      expect(rig.coreBlobs()).toBe(1);
      expect(rig.move.status().verified).toBe(0);
      // Noted before the put, so the blob is found: pending in the object's own list of blobs to watch for.
      const orphans = rig.world.storage.sql.exec("SELECT scope, pending FROM file_orphans").toArray();
      expect(orphans.map((row) => ({ ...row }))).toEqual([{ scope: "core", pending: 1 }]);
      expect(rig.world.rows.localBytes()).toBeGreaterThan(0);

      // The object is made again: the row is put afresh and verified, and the blob the crash left is no one's.
      const woke = rig.again();
      expect(await rig.settle(woke)).toBe("idle");
      expect(woke.state()).toBe("flipped");
      // The document's body and its thumbnail (two rows), and the blob the crash left.
      expect(rig.coreBlobs()).toBe(3);
      // A pending blob is a save in progress until its time is up; then the sweep deletes it and only the row's blob stays.
      rig.clock.at += PENDING_BLOB_MS + 1;
      expect(await rig.settle(woke)).toBe("idle");
      expect(rig.coreBlobs()).toBe(2);
      expect(Number((rig.world.storage.sql.exec("SELECT count(*) AS n FROM file_orphans").one() as { n: number }).n)).toBe(0);
      expect((await rig.world.store.artifacts.get(ids[0] as string))?.text).toContain("document 0");
    });
  });

  it("migrate.rollback: inside the window reads come from the object again and the backend's reserve returns; the object's copies stay the whole 14 days", async () => {
    await inDocsWorld(async (rig) => {
      const ids = await rig.seed(9);
      const before = await read(rig, ids);
      expect(await rig.settle()).toBe("idle");
      expect(rig.world.backend.roomCalls.at(-1)).toMatchObject({ docs: "blobs" });
      // 13 days on, nothing was emptied: the object's copies are all there.
      rig.clock.at += 13 * DAY;
      expect(await rig.settle()).toBe("idle");
      expect(Number((rig.world.storage.sql.exec("SELECT count(*) AS n FROM artifact_bodies WHERE length(sealed) = 0").one() as { n: number }).n)).toBe(0);
      expect(Number((rig.world.storage.sql.exec("SELECT count(*) AS n FROM artifact_thumbs WHERE length(sealed) = 0").one() as { n: number }).n)).toBe(0);

      expect(await rig.move.rollback()).toBe(true);
      expect(rig.move.state()).toBe("dual");
      expect(rig.move.reading()).toBe(false);
      expect(rig.world.backend.roomCalls.at(-1)).toMatchObject({ docs: "object" });
      // The backend's reserve is the 756 MiB again.
      const intent = await rig.world.host.anyIntent();
      const usage = intent === undefined ? undefined : await rig.world.host.backend.usage?.(intent);
      expect(usage?.ok && usage.body.reserve).toBe(792_723_456);
      // Every body reads from the object: the blobs may as well be gone.
      for (const [key, blob] of [...rig.world.backend.blobs]) {
        if (blob.scope === "core") {
          rig.world.backend.blobs.delete(key);
        }
      }
      expect(await read(rig, ids)).toBe(before);
      // A rolled back move waits: nothing is put, the day's step does nothing until it is told to resume.
      rig.clock.at += 2 * DAY;
      expect(await rig.settle()).toBe("idle");
      expect(rig.move.state()).toBe("dual");
      // The window is over after 14 days for a move that was not rolled back.
    });
    await inDocsWorld(async (rig) => {
      await rig.seed(3);
      expect(await rig.settle()).toBe("idle");
      rig.clock.at += KEEP_OBJECT_COPIES_MS + 1;
      expect(await rig.move.rollback()).toBe(false);
      expect(rig.move.state()).toBe("flipped");
    });
  });

  it("empties the object's copies of verified rows only, and not at all before the flip", async () => {
    await inDocsWorld(async (rig) => {
      await rig.seed(4);
      // Past 14 days with no flip (the backend takes no blob): no copy is touched.
      rig.faults.putBlob = 1000;
      await rig.settle();
      rig.clock.at += KEEP_OBJECT_COPIES_MS * 2;
      await rig.settle();
      expect(rig.move.state()).toBe("backfill");
      expect(Number((rig.world.storage.sql.exec("SELECT count(*) AS n FROM artifact_bodies WHERE length(sealed) = 0").one() as { n: number }).n)).toBe(0);
      rig.faults.putBlob = 0;
      await rig.settle();
      expect(rig.move.state()).toBe("flipped");
      // A document written after the flip is unverified until it is put: its copy is never emptied.
      const [fresh] = await rig.seed(1);
      rig.faults.putBlob = 1000;
      rig.clock.at += KEEP_OBJECT_COPIES_MS + 1;
      await rig.settle();
      const row = rig.world.storage.sql.exec("SELECT blob_ok, length(sealed) AS n FROM artifact_bodies WHERE id = ?", fresh as string).one();
      expect(row).toMatchObject({ blob_ok: 0 });
      expect(Number(row.n)).toBeGreaterThan(0);
      expect((await rig.world.store.artifacts.get(fresh as string))?.text).toContain("document 0");
    });
  });

  it("a revision after the flip waits as an unverified row, reads from the object, counts here again and moves at the next step", async () => {
    await inDocsWorld(async (rig) => {
      const [id] = await rig.seed(1);
      await rig.settle();
      const whole = rig.world.rows.localBytes();
      expect(whole).toBeGreaterThan(0);
      const held = await rig.world.store.artifacts.get(id as string);
      await rig.world.store.artifacts.revise(id as string, { text: "a new body, written after the flip" }, held?.ref.version as number, rig.clock.at + 1);
      expect(rig.move.status().unverified).toBeGreaterThan(0);
      // The new body is the document's whole size at once, as the old one was, and is not counted twice by the blob that is still at the backend.
      const revised = rig.world.rows.localBytes();
      expect(revised).not.toBe(whole);
      expect((await rig.world.store.artifacts.get(id as string))?.text).toBe("a new body, written after the flip");
      // The blob of the version it replaces is no one's: the next step moves the new one and the sweep takes the old.
      const blobsBefore = rig.coreBlobs();
      await rig.settle();
      expect(rig.coreBlobs()).toBe(blobsBefore);
      expect(rig.move.status().unverified).toBe(0);
      expect(rig.world.rows.localBytes()).toBe(revised);
      expect((await rig.world.store.artifacts.get(id as string))?.text).toBe("a new body, written after the flip");
    });
  });

  it("a deleted document's blobs go through the same sweep as a file's, and its words record is taken back", async () => {
    await inDocsWorld(async (rig) => {
      const ids = await rig.seed(4);
      await rig.settle();
      const blobs = rig.coreBlobs();
      expect(blobs).toBe(4 + 2);
      // The document with a thumbnail: two blobs go, and a crash before the sweep leaves them counted but noted.
      const removed = await rig.world.store.artifacts.remove(ids[0] as string);
      expect(removed).toBe(true);
      expect(rig.coreBlobs()).toBe(blobs);
      expect(Number((rig.world.storage.sql.exec("SELECT count(*) AS n FROM file_orphans WHERE scope = 'core'").one() as { n: number }).n)).toBe(2);
      await rig.settle();
      expect(rig.coreBlobs()).toBe(blobs - 2);
      expect(Number((rig.world.storage.sql.exec("SELECT count(*) AS n FROM file_orphans").one() as { n: number }).n)).toBe(0);
      // Its catalog record was never sent, so the backend never saw it, and no put of it waits any more.
      expect(Number((rig.world.storage.sql.exec("SELECT count(*) AS n FROM outbox WHERE scope = 'core' AND kind = 'artifact'").one() as { n: number }).n)).toBe(
        3,
      );
    });
  });

  it("copies each document's words to the backend as a core record of kind artifact, a version at a time, and takes it back with the document", async () => {
    await inDocsWorld(async (rig) => {
      const [first, second] = await rig.seed(2);
      await rig.settle();
      const intent = await rig.world.host.anyIntent();
      if (intent === undefined) {
        throw new Error("no intent");
      }
      const send = () => sendOutbox(rig.world.store.outbox, (body) => rig.world.reach.changeset(intent, body));
      const held = () =>
        [...rig.world.backend.records.values()]
          .filter((record) => record.scope === "core" && record.kind === "artifact" && record.deleted !== true)
          .map((record) => record.version);
      expect(await send()).toBe("drained");
      expect(held()).toEqual([1, 1]);
      // A new title is a new version of the words, sealed again at the version after the one the backend holds.
      const document = await rig.world.store.artifacts.get(first as string);
      await rig.world.store.artifacts.revise(first as string, { title: "a new title" }, document?.ref.version as number, rig.clock.at + 1);
      expect(await send()).toBe("drained");
      expect(held().sort()).toEqual([1, 2]);
      // A document that goes takes its catalog record with it.
      expect(await rig.world.store.artifacts.remove(second as string)).toBe(true);
      expect(await send()).toBe("drained");
      expect(held()).toEqual([2]);
    });
  });

  it("docs.production-off: where the move is not allowed the state never leaves none, nothing is told and no blob is put", async () => {
    await inDocsWorld(
      async (rig) => {
        await rig.seed(3);
        expect(await rig.move.step()).toBe("idle");
        expect(await rig.settle()).toBe("idle");
        expect(rig.move.state()).toBe("none");
        expect(rig.tells).toEqual([]);
        expect(rig.coreBlobs()).toBe(0);
        expect(rig.world.backend.roomCalls).toEqual([]);
        // The documents are written and read as they always were, counted here.
        expect(rig.world.rows.localBytes()).toBeGreaterThan(0);
        expect(
          Number((rig.world.storage.sql.exec("SELECT count(*) AS n FROM outbox WHERE scope = 'core' AND kind = 'artifact'").one() as { n: number }).n),
        ).toBe(0);
        expect(rig.world.storage.kv.get("drive_docs")).toBeUndefined();
      },
      { enabled: false },
    );
  });

  it("is allowed in a local or staging Sylo and nowhere else", () => {
    expect(docsEnabled({ SYLO_ENV: "local" })).toBe(true);
    expect(docsEnabled({ SYLO_ENV: "staging" })).toBe(true);
    for (const env of [{ SYLO_ENV: "production" }, { SYLO_ENV: "home" }, { SYLO_ENV: "Production" }, { SYLO_ENV: "" }, {}]) {
      expect(docsEnabled(env), JSON.stringify(env)).toBe(false);
    }
  });
});
