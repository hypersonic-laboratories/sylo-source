// The Library's caps for an account whose documents are held in the Drive (`drive_docs` is `flipped`, `docs-move.ts`; Drive spec D5, 2.2 E): 600 documents and
// pictures and 256 MiB of body are no limit then, the Drive's one room question (`FilesDesk.growthRoom`) is, and the caps are asked at each write, so they lift at the flip
// and return with a rollback. In workerd over a real sealed store, real keys and the test backend, as `docs-move.test.ts` is.
import { MAX_ARTIFACTS, MAX_ARTIFACTS_TOTAL_BYTES } from "@sylo/protocol/client/artifacts";
import { describe, expect, it } from "vitest";
import { sendOutbox } from "../outbox.ts";
import { FilesDesk } from "./files-desk.ts";
import { type DocsRig, inDocsWorld } from "./test-docs-world.ts";

const AT = Date.UTC(2026, 10, 12, 12);

/** Makes the account hold `count` documents in all, by rows that count and nothing else: the caps read the table's count and bytes, and this is what fills it fast. */
function fill(rig: DocsRig, count: number, bytes = 10): void {
  const { sql } = rig.world.storage;
  const held = Number((sql.exec("SELECT count(*) AS n FROM artifacts").one() as { n: number }).n);
  for (let at = held; at < count; at++) {
    sql.exec(
      "INSERT INTO artifacts (id, at, changed, version, state, kept, bytes, seq, run_id, thread, record, rev, sealed, picture, app) VALUES (?, ?, ?, 1, 'ready', 0, ?, NULL, NULL, NULL, ?, 1, X'00', 0, NULL)",
      `filler-${at}`,
      AT + at,
      AT + at,
      bytes,
      `filler-record-${at}`,
    );
  }
}

const make = (rig: DocsRig, id: string) =>
  rig.world.store.artifacts.create({ id, title: `title ${id}`, text: `words of ${id}`, state: "ready", now: AT + 10_000, outside: false });

/** A document made and moved to the backend, so the machine can flip: the account is `flipped` when this answers. */
async function flipped(rig: DocsRig): Promise<void> {
  await rig.seed(1);
  expect(await rig.settle()).toBe("idle");
  expect(rig.move.state()).toBe("flipped");
}

describe("the caps of a flipped account", () => {
  it("caps.lifted: the 601st document saves for a flipped account, and a non-flipped account still stops at 600", async () => {
    await inDocsWorld(async (rig) => {
      await rig.seed(1);
      fill(rig, MAX_ARTIFACTS);
      // Not moved: the caps hold as they always did.
      expect(rig.move.state()).toBe("none");
      await expect(make(rig, "d-none")).rejects.toMatchObject({ code: "full" });
      expect(await rig.world.store.artifacts.room(10, 1)).toBe(false);
      // The flip lifts them.
      expect(await rig.settle()).toBe("idle");
      expect(rig.move.state()).toBe("flipped");
      expect(await rig.world.store.artifacts.room(10, 1)).toBe(true);
      expect((await make(rig, "d-601")).version).toBe(1);
      expect((await rig.world.store.artifacts.usage()).count).toBe(MAX_ARTIFACTS + 1);
      expect((await make(rig, "d-602")).version).toBe(1);
    });
  });

  it("caps.lifted: the 256 MiB of body is no limit either, and a revision may grow past it", async () => {
    await inDocsWorld(async (rig) => {
      await rig.seed(1);
      fill(rig, 3, MAX_ARTIFACTS_TOTAL_BYTES);
      await expect(make(rig, "d-big-none")).rejects.toMatchObject({ code: "full" });
      expect(await rig.settle()).toBe("idle");
      const made = await make(rig, "d-big");
      expect(made.version).toBe(1);
      const revised = await rig.world.store.artifacts.revise("d-big", { text: "a longer body than the one it had" }, 1, AT + 20_000);
      expect(revised?.version).toBe(2);
    });
  });

  it("caps.live: the caps lift at the flip, not at construction, and return when the account is rolled back to dual", async () => {
    await inDocsWorld(async (rig) => {
      await flipped(rig);
      fill(rig, MAX_ARTIFACTS);
      // The store was built before the flip and is not rebuilt: it asks the state at each write.
      expect((await make(rig, "d-1")).version).toBe(1);
      expect(await rig.move.rollback()).toBe(true);
      expect(rig.move.state()).toBe("dual");
      await expect(make(rig, "d-2")).rejects.toMatchObject({ code: "full" });
      expect(await rig.world.store.artifacts.room(10, 1)).toBe(false);
      // Back to moving: the caps stay until it flips again.
      rig.move.resume();
      await expect(make(rig, "d-3")).rejects.toMatchObject({ code: "full" });
      expect(await rig.settle()).toBe("idle");
      expect(rig.move.state()).toBe("flipped");
      expect((await make(rig, "d-4")).version).toBe(1);
    });
  });

  it("caps.full-drive: a full Drive still stops a flipped account's document, picture and revision, by the one room question", async () => {
    await inDocsWorld(async (rig) => {
      const { world } = rig;
      // A desk made for each question takes a fresh count, as a refusal always does (an "ok" may come from one under ten seconds old).
      world.store.bindDriveRoom((total, backend) => new FilesDesk(world.host).growthRoom(total, backend));
      await flipped(rig);
      fill(rig, MAX_ARTIFACTS);
      expect((await make(rig, "d-room")).version).toBe(1);
      // The plan's storage is nearly all used: the caps are lifted, and the Drive's room still says no.
      world.backend.usageLimit = 1000;
      await expect(make(rig, "d-full")).rejects.toMatchObject({ code: "full" });
      expect(await world.store.artifacts.room(500_000, 1)).toBe(false);
      await expect(world.store.artifacts.revise("d-room", { text: "x".repeat(5000) }, 1, AT + 30_000)).rejects.toMatchObject({ code: "full" });
      // Room again, and the same writes pass.
      world.backend.usageLimit = undefined;
      expect((await make(rig, "d-after")).version).toBe(1);
    });
  });
});

describe("the usage frame of a flipped account", () => {
  const speaks = (rig: DocsRig, docs: () => boolean) => new FilesDesk({ ...rig.world.host, docsInDrive: docs });

  it("caps.notice: says the documents are held in the Drive only while the account is flipped, and follows a rollback", async () => {
    await inDocsWorld(async (rig) => {
      const desk = speaks(rig, () => rig.move.state() === "flipped");
      const ask = async (requestId: string) => {
        await desk.usage(rig.world.socket, { type: "usage_get", requestId });
        return rig.world.sent.at(-1);
      };
      await rig.seed(1);
      expect(await ask("u-none")).not.toHaveProperty("docsInDrive");
      expect(await rig.settle()).toBe("idle");
      expect(await ask("u-flipped")).toMatchObject({ type: "usage", requestId: "u-flipped", docsInDrive: true });
      expect(await rig.move.rollback()).toBe(true);
      expect(await ask("u-back")).not.toHaveProperty("docsInDrive");
      // A desk with no word of the move (a home, an object where the move is off) never says it.
      await new FilesDesk(rig.world.host).usage(rig.world.socket, { type: "usage_get", requestId: "u-home" });
      expect(rig.world.sent.at(-1)).not.toHaveProperty("docsInDrive");
    });
  });
});

describe("the sweep after the flip", () => {
  it("due.orphans: a document deleted after the flip wakes the sweep, and the blob stops counting at the backend once it ran", async () => {
    await inDocsWorld(async (rig) => {
      const ids = await rig.seed(4);
      expect(await rig.settle()).toBe("idle");
      expect(rig.move.state()).toBe("flipped");
      expect(rig.move.due()).toBe(false);
      const blobs = rig.coreBlobs();
      expect(await rig.world.store.artifacts.remove(ids[0] as string)).toBe(true);
      // The blobs are noted to be deleted and are still counted: the alarm has something to do.
      expect(rig.coreBlobs()).toBe(blobs);
      expect(rig.move.due()).toBe(true);
      expect(await rig.settle()).toBe("idle");
      expect(rig.coreBlobs()).toBeLessThan(blobs);
      expect(rig.move.due()).toBe(false);
    });
  });

  it("due.orphans: also in a rollback's hold, where nothing else moves", async () => {
    await inDocsWorld(async (rig) => {
      const ids = await rig.seed(2);
      expect(await rig.settle()).toBe("idle");
      expect(await rig.move.rollback()).toBe(true);
      expect(rig.move.due()).toBe(false);
      expect(await rig.world.store.artifacts.remove(ids[0] as string)).toBe(true);
      expect(rig.move.due()).toBe(true);
      await rig.settle();
      expect(rig.move.due()).toBe(false);
    });
  });
});

describe("the catalog record of a deleted document", () => {
  it("words.no-leak: a document deleted while its first version was sent and its second was not leaves no record at the backend", async () => {
    await inDocsWorld(async (rig) => {
      const [id] = await rig.seed(1);
      expect(await rig.settle()).toBe("idle");
      const intent = await rig.world.host.anyIntent();
      if (intent === undefined) {
        throw new Error("no intent");
      }
      const send = () => sendOutbox(rig.world.store.outbox, (body) => rig.world.reach.changeset(intent, body));
      const held = () =>
        [...rig.world.backend.records.values()].filter((record) => record.scope === "core" && record.kind === "artifact" && record.deleted !== true).length;
      expect(await send()).toBe("drained");
      expect(held()).toBe(1);
      // A new title is a second version of the words, queued and not sent; then the document goes.
      const document = await rig.world.store.artifacts.get(id as string);
      await rig.world.store.artifacts.revise(id as string, { title: "a new title" }, document?.ref.version as number, rig.clock.at + 1);
      expect(await rig.world.store.artifacts.remove(id as string)).toBe(true);
      expect(await send()).toBe("drained");
      expect(held()).toBe(0);
    });
  });
});
