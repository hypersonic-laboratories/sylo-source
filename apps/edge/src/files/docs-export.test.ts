// A move or a backup carries the documents' bodies after the 14-day sweep (`docs-move.ts`, `exportWithBodies`). On a flipped account the object's own copies of the bodies,
// pictures and thumbnails are emptied once the window is past, and a package carries the object's tables alone: without the step under test it would carry a body-less row
// and a home that took it in would lose the document. These tests export through the real package code, wipe the object, import into a fresh one with the move off, and
// read every body and thumbnail back byte for byte.
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { activationSigner, exportPackage, importPackage, type PackageRefusal } from "../package.ts";
import { SealedStore } from "../sealed-store.ts";
import syloSource from "../sylo.ts?raw";
import { anyStub, Blobs, keysFor, makeEveryTable, packageKeys } from "../test-package.ts";
import { bodiesMissing, DocsMove, exportWithBodies, KEEP_OBJECT_COPIES_MS } from "./docs-move.ts";
import { type DocsRig, inDocsWorld } from "./test-docs-world.ts";

/** What a person reads of each document and thumbnail: the body's text, the picture's bytes and its words. */
interface Held {
  readonly text: string | undefined;
  readonly version: number | undefined;
  readonly thumb: { readonly of: string; readonly r: number; readonly mime: string; readonly bytes: number[] } | undefined;
}

async function heldBy(store: SealedStore, ids: readonly string[]): Promise<Record<string, Held>> {
  const held: Record<string, Held> = {};
  for (const id of ids) {
    const document = await store.artifacts.get(id);
    const thumb = await store.artifactThumbs.get(id);
    held[id] = {
      text: document?.text,
      version: document?.ref.version,
      thumb: thumb === undefined ? undefined : { of: thumb.of, r: thumb.r, mime: thumb.mime, bytes: [...thumb.bytes] },
    };
  }
  return held;
}

function count(rig: DocsRig, sql: string): number {
  return Number((rig.world.storage.sql.exec(sql).one() as { n: number }).n);
}

/** A flipped account whose 14 days are past and whose object copies the sweep emptied. */
async function swept(rig: DocsRig, documents: number): Promise<{ readonly ids: string[]; readonly before: Record<string, Held> }> {
  const ids = await rig.seed(documents, { sizes: [300, 1_500, 5_000, 9_000, 70_000] });
  expect(await rig.settle()).toBe("idle");
  expect(rig.move.state()).toBe("flipped");
  const before = await heldBy(rig.world.store, ids);
  rig.clock.at += KEEP_OBJECT_COPIES_MS + 1;
  expect(await rig.settle()).toBe("idle");
  expect(count(rig, "SELECT count(*) AS n FROM artifact_bodies WHERE length(sealed) = 0")).toBe(documents);
  expect(count(rig, "SELECT count(*) AS n FROM artifact_thumbs WHERE length(sealed) = 0")).toBeGreaterThan(0);
  expect(bodiesMissing(rig.world.storage)).toBeGreaterThan(documents);
  return { ids, before };
}

const MOVE = crypto.getRandomValues(new Uint8Array(32));

/** The package the object makes for a move to a computer, which its own activation signs; `keys` are what it holds, and the person's last head names no home yet. */
function packageOf(rig: DocsRig, sink: Blobs) {
  return exportPackage({
    storage: rig.world.storage,
    keys: packageKeys(rig.world.keys, rig.world.person),
    signer: activationSigner(rig.world.keys),
    sink,
    purpose: "move",
    move: MOVE,
    now: () => Date.now(),
  });
}

/** The export as the object runs it: through the door under test, then the package code. */
function exportOf(rig: DocsRig, sink: Blobs, move: DocsMove | null = rig.move) {
  return exportWithBodies(move ?? undefined, rig.world.storage, () => packageOf(rig, sink));
}

/** What a home reads after it took the package in place of a storage of its own: a fresh object, the move off, so every body is read from the object's copy. */
async function atHome(rig: DocsRig, blobs: Blobs, manifest: Uint8Array, ids: readonly string[]): Promise<Record<string, Held>> {
  const signer = rig.world.keys.activationKeyObject;
  return runInDurableObject(anyStub(), async (_instance, state) => {
    const keys = await keysFor(state.storage, rig.world.person);
    makeEveryTable(state.storage);
    const taken = await importPackage({
      storage: state.storage,
      keys: packageKeys(keys, rig.world.person),
      source: blobs,
      manifest,
      expected: { purpose: "move", move: MOVE, signer },
    });
    if (!taken.ok) {
      throw new Error(`the import was refused: ${taken.code}`);
    }
    return heldBy(new SealedStore(state.storage, keys), ids);
  });
}

const refused = (answer: { readonly ok: boolean }): PackageRefusal => {
  expect(answer.ok).toBe(false);
  return answer as PackageRefusal;
};

describe("a package after the sweep", () => {
  it("docs.export-after-sweep: 24 documents, pictures and thumbnails past the 14 days export, the object is wiped, and a fresh home reads every one back byte for byte", {
    timeout: 240_000,
  }, async () => {
    await inDocsWorld(async (rig) => {
      const { ids, before } = await swept(rig, 24);
      const blobs = new Blobs();
      const done = await exportOf(rig, blobs);
      expect(done.ok).toBe(true);
      if (!done.ok) {
        return;
      }
      // Every copy was put back for the package, and none is missing from it.
      expect(bodiesMissing(rig.world.storage)).toBe(0);
      expect(rig.logged.some((each) => each.event === "docs.hydrated")).toBe(true);

      // The object is gone, and so are the backend's blobs: nothing but the package is left to read from.
      rig.world.storage.deleteAll();
      for (const [id, blob] of [...rig.world.backend.blobs]) {
        if (blob.scope === "core") {
          rig.world.backend.blobs.delete(id);
        }
      }
      expect(rig.coreBlobs()).toBe(0);

      const after = await atHome(rig, blobs, done.manifest, ids);
      expect(Object.keys(after).length).toBe(24);
      for (const id of ids) {
        expect(after[id]?.text, `the body of ${id}`).toBe(before[id]?.text);
        expect(after[id]?.text?.length).toBeGreaterThan(0);
        expect(after[id]?.version).toBe(before[id]?.version);
        expect(after[id]?.thumb, `the thumbnail of ${id}`).toEqual(before[id]?.thumb);
      }
      expect(Object.values(before).filter((each) => each.thumb !== undefined).length).toBe(12);
    });
  });

  it("docs.export-total: the ledger of what the backend counts of the move travels in the package with the tables it describes, and the object that took it reads the same total", {
    timeout: 240_000,
  }, async () => {
    await inDocsWorld(async (rig) => {
      const { ids } = await swept(rig, 9);
      const own = rig.world.rows.localBytes();
      const footprint = rig.world.rows.docsBackend();
      expect(footprint).toBeGreaterThan(own);
      const blobs = new Blobs();
      const done = await exportOf(rig, blobs);
      expect(done.ok).toBe(true);
      if (!done.ok) {
        return;
      }
      rig.world.storage.deleteAll();
      const signer = rig.world.keys.activationKeyObject;
      const read = await runInDurableObject(anyStub(), async (_instance, state) => {
        const keys = await keysFor(state.storage, rig.world.person);
        makeEveryTable(state.storage);
        const taken = await importPackage({
          storage: state.storage,
          keys: packageKeys(keys, rig.world.person),
          source: blobs,
          manifest: done.manifest,
          expected: { purpose: "move", move: MOVE, signer },
        });
        expect(taken.ok).toBe(true);
        const { files } = new SealedStore(state.storage, keys);
        return { own: files.localBytes(), footprint: files.docsBackend(), kept: state.storage.kv.get("docs.backend") };
      });
      // The documents' own bytes come from the tables and the footprint from the rows the package carried: both as they were, not made again from nothing.
      expect(read.own).toBe(own);
      expect(read.footprint).toBe(footprint);
      expect(read.kept).toBeDefined();
      expect(ids.length).toBe(9);
    });
  });

  it("docs.export-after-sweep: the control, a package made without the step carries the emptied copies and the home reads nothing", {
    timeout: 240_000,
  }, async () => {
    await inDocsWorld(async (rig) => {
      const { ids } = await swept(rig, 6);
      const blobs = new Blobs();
      const done = await packageOf(rig, blobs);
      expect(done.ok).toBe(true);
      if (!done.ok) {
        return;
      }
      const after = await atHome(rig, blobs, done.manifest, ids);
      expect(Object.values(after).every((each) => each.text === undefined && each.thumb === undefined)).toBe(true);
      // So the door refuses it, with no move to put the copies back as with one that cannot.
      const sink = new Blobs();
      expect(refused(await exportOf(rig, sink, null)).code).toBe("unavailable");
      expect(sink.held.size).toBe(0);
    });
  });

  it("docs.export-unreadable: a blob that cannot be read refuses the export, and no part is sent", async () => {
    await inDocsWorld(async (rig) => {
      await swept(rig, 6);
      const [victim] = [...rig.world.backend.blobs].filter(([, blob]) => blob.scope === "core");
      rig.world.backend.blobs.delete((victim as [string, unknown])[0]);
      const sink = new Blobs();
      expect(refused(await exportOf(rig, sink)).code).toBe("unavailable");
      expect(sink.held.size).toBe(0);
      expect(bodiesMissing(rig.world.storage)).toBeGreaterThan(0);

      // A backend that stops mid-read is the same: refused, never thrown, and the hold is let go.
      rig.faults.getBlob = 1;
      expect(refused(await exportOf(rig, sink)).code).toBe("unavailable");
      expect(rig.faults.getBlob).toBe(0);
      expect(sink.held.size).toBe(0);
      // The sweep is not held for good: the copies put back before the refusal are emptied by the next step.
      expect(await rig.settle()).toBe("idle");
      expect(count(rig, "SELECT count(*) AS n FROM artifact_bodies WHERE length(sealed) = 0")).toBe(6);
    });
  });

  it("docs.export-unreadable: with no key naming core the export is refused as a missing session is, so the caller asks for one", async () => {
    await inDocsWorld(async (rig) => {
      await swept(rig, 3);
      const mute = new DocsMove({
        storage: rig.world.storage,
        enabled: true,
        now: () => rig.clock.at,
        intent: async () => undefined,
        backend: rig.world.host.backend,
        tell: async () => true,
        seal: (ctx, plaintext) => rig.world.keys.seal(ctx, plaintext),
        open: (ctx, envelope) => rig.world.keys.open(ctx, envelope),
        rows: rig.world.rows,
        store: rig.world.store.docsAccess,
      });
      const sink = new Blobs();
      expect(refused(await exportOf(rig, sink, mute)).code).toBe("no_session");
      expect(sink.held.size).toBe(0);
    });
  });

  it("docs.export-hold: the sweep never empties a copy while an export holds, and does once it lets go", async () => {
    await inDocsWorld(async (rig) => {
      const ids = await rig.seed(9);
      expect(await rig.settle()).toBe("idle");
      const release = rig.move.hold();
      rig.clock.at += KEEP_OBJECT_COPIES_MS + 1;
      expect(rig.move.due()).toBe(false);
      expect(await rig.settle()).toBe("idle");
      expect(count(rig, "SELECT count(*) AS n FROM artifact_bodies WHERE length(sealed) = 0")).toBe(0);
      expect(count(rig, "SELECT count(*) AS n FROM artifact_thumbs WHERE length(sealed) = 0")).toBe(0);
      release();
      release();
      expect(rig.move.due()).toBe(true);
      expect(await rig.settle()).toBe("idle");
      expect(count(rig, "SELECT count(*) AS n FROM artifact_bodies WHERE length(sealed) = 0")).toBe(ids.length);
      expect(count(rig, "SELECT count(*) AS n FROM artifact_thumbs WHERE length(sealed) = 0")).toBe(5);
    });
  });

  it("docs.export-hold: two exports hold the sweep until the last lets go, and the copies put back are emptied again afterwards", async () => {
    await inDocsWorld(async (rig) => {
      const { ids, before } = await swept(rig, 6);
      const first = rig.move.hold();
      const second = rig.move.hold();
      const sink = new Blobs();
      expect((await exportOf(rig, sink)).ok).toBe(true);
      expect(bodiesMissing(rig.world.storage)).toBe(0);
      first();
      expect(rig.move.due()).toBe(false);
      second();
      // The export's own hold is let go too: the sweep that was due empties what was put back, and the account reads as before from the blobs.
      expect(rig.move.due()).toBe(true);
      expect(await rig.settle()).toBe("idle");
      expect(count(rig, "SELECT count(*) AS n FROM artifact_bodies WHERE length(sealed) = 0")).toBe(6);
      expect(await heldBy(rig.world.store, ids)).toEqual(before);
    });
  });

  it("docs.export-rewritten: a document written again while its copy is put back is not overwritten with the old body, and its new one is exported", async () => {
    await inDocsWorld(async (rig) => {
      const { ids, before } = await swept(rig, 6);
      const target = ids[1] as string;
      let rewritten = false;
      // A backend that writes the target document again as the first blob is read: after the row was chosen and before it is written.
      const racing = new DocsMove({
        storage: rig.world.storage,
        enabled: true,
        now: () => rig.clock.at,
        intent: () => rig.world.host.anyIntent(),
        backend: {
          putBlob: (...args) => rig.world.host.backend.putBlob(...args),
          deleteBlob: (...args) => rig.world.host.backend.deleteBlob(...args),
          getBlob: async (...args) => {
            const answer = await rig.world.host.backend.getBlob(...args);
            if (!rewritten) {
              rewritten = true;
              const held = await rig.world.store.artifacts.get(target);
              await rig.world.store.artifacts.revise(target, { text: "written again meanwhile" }, held?.ref.version as number, rig.clock.at + 1);
            }
            return answer;
          },
        },
        tell: async () => true,
        seal: (ctx, plaintext) => rig.world.keys.seal(ctx, plaintext),
        open: (ctx, envelope) => rig.world.keys.open(ctx, envelope),
        rows: rig.world.rows,
        store: rig.world.store.docsAccess,
      });
      const blobs = new Blobs();
      const done = await exportOf(rig, blobs, racing);
      expect(rewritten).toBe(true);
      expect(done.ok).toBe(true);
      if (!done.ok) {
        return;
      }
      const after = await atHome(rig, blobs, done.manifest, ids);
      expect(after[target]?.text).toBe("written again meanwhile");
      for (const id of ids.filter((each) => each !== target)) {
        expect(after[id]?.text).toBe(before[id]?.text);
        expect(after[id]?.thumb).toEqual(before[id]?.thumb);
      }
    });
  });

  it("docs.export-unchanged: an account that has not flipped exports as it did, puts nothing back and asks the backend for nothing", async () => {
    await inDocsWorld(async (rig) => {
      const ids = await rig.seed(9);
      const before = await heldBy(rig.world.store, ids);
      const reads = rig.world.requests.length;
      const blobs = new Blobs();
      const done = await exportOf(rig, blobs);
      expect(done.ok).toBe(true);
      if (!done.ok) {
        return;
      }
      expect(rig.world.requests.length).toBe(reads);
      expect(rig.logged.some((each) => each.event === "docs.hydrated")).toBe(false);
      expect(rig.move.state()).toBe("none");
      expect(await atHome(rig, blobs, done.manifest, ids)).toEqual(before);
    });
  });

  it("docs.export-unchanged: where the move is off nothing is put back and nothing is refused, and a hole that is there is never exported", async () => {
    await inDocsWorld(
      async (rig) => {
        const ids = await rig.seed(6);
        const before = await heldBy(rig.world.store, ids);
        const blobs = new Blobs();
        const done = await exportOf(rig, blobs);
        expect(done.ok).toBe(true);
        if (!done.ok) {
          return;
        }
        expect(await atHome(rig, blobs, done.manifest, ids)).toEqual(before);
        // A row that names a blob and holds no copy (which no deployment where the move is off ever makes) is refused, not exported empty.
        rig.world.storage.sql.exec("UPDATE artifact_bodies SET blob = 'x', blob_ok = 1, sealed = X'' WHERE id = ?", ids[0] as string);
        const sink = new Blobs();
        expect(refused(await exportOf(rig, sink)).code).toBe("unavailable");
        expect(sink.held.size).toBe(0);
      },
      { enabled: false },
    );
  });

  it("docs.export-door: the object's one export goes through the door, and nothing else in it makes a package of the tables", () => {
    // Every move's package (the cloud's move to a computer, the tail a computer's move back leaves) and every backup the object makes is `Sylo.exportPackage`.
    expect(syloSource.match(/(?<!\.)\bexportPackage\(\{/gu)?.length).toBe(1);
    expect(syloSource).toMatch(/exportWithBodies\(this\.#docsMove, this\.ctx\.storage, \(\) =>\s+exportPackage\(\{/u);
  });
});
