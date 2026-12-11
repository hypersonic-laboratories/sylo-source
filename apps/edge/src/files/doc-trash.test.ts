// Documents in the Drive's Trash (client protocol, change `doc_trash`): a move to Trash or a restore names them in `docs` beside files, all or none; Trash lists them;
// emptying Trash takes them; and a connection that did not say the capability names none.
import type { FileSave } from "@sylo/cli/context";
import type { FilesPageFrame } from "@sylo/protocol/client/files";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { inWorld, type World } from "./test-files-world.ts";

const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const opts = { folders: true, trash: true, docTrash: true } as const;
const MISSING = "A".repeat(22);
let counter = 0;

async function keep(world: World, name: string): Promise<string> {
  counter += 1;
  const saved = await world
    .files(`run:doc-trash${counter}`)
    .save({ bytes: text(`${name} body`), name, media: "text/plain", source: { kind: "output" } } satisfies FileSave);
  if (!saved.ok) {
    throw new Error(`not kept: ${saved.why}`);
  }
  return saved.entry.id;
}

async function written(world: World, title: string): Promise<string> {
  const docs = world.documents.documentsFor({ key: `turn:d${++counter}`, thread: () => undefined, owners: () => true, outside: () => false });
  return (await docs.write({ title, text: `# ${title}\n\nWords.`, append: false, more: false })).entry.id;
}

const code = (world: World): string | undefined => {
  const answer: ServerFrame | undefined = world.sent.at(-1);
  return answer?.type === "files_result" ? (answer.code ?? answer.outcome) : undefined;
};
const trash = (world: World, items: string[], docs?: string[]) =>
  world.desk.itemsTrash(world.socket, { type: "items_trash", opId: `t${++counter}`, items, ...(docs === undefined ? {} : { docs }) });
const restore = (world: World, items: string[], docs?: string[]) =>
  world.desk.itemsRestore(world.socket, { type: "items_restore", opId: `r${++counter}`, items, ...(docs === undefined ? {} : { docs }) });

async function trashPage(world: World): Promise<FilesPageFrame> {
  await world.desk.list(world.socket, { type: "files_list", requestId: `l${++counter}`, folder: "trash" });
  return world.sent.findLast((frame) => frame.type === "files_page") as FilesPageFrame;
}

const inTrash = async (world: World, id: string): Promise<boolean> => (await world.store.artifacts.refs([id]))[0]?.trashed !== undefined;

describe("documents in the Drive's Trash", () => {
  it("moves files and documents to Trash together, lists the documents in Trash, counts their bytes and puts them back", async () => {
    await inWorld(async (world) => {
      const file = await keep(world, "a.txt");
      const doc = await written(world, "Plan");
      await trash(world, [file], [doc]);
      expect(code(world)).toBe("done");
      expect(await inTrash(world, doc)).toBe(true);
      const page = await trashPage(world);
      expect(page.files.map((each) => each.id)).toEqual([file]);
      expect(page.docs?.map((each) => [each.id, typeof each.trashed])).toEqual([[doc, "number"]]);
      await world.desk.usage(world.socket, { type: "usage_get", requestId: "u-1" });
      const usage = world.sent.at(-1) as { used: number; trash: number };
      expect(usage.trash).toBeLessThanOrEqual(usage.used);
      await restore(world, [], [doc]);
      expect(code(world)).toBe("done");
      expect(await inTrash(world, doc)).toBe(false);
      expect((await trashPage(world)).docs).toBeUndefined();
    }, opts);
  });

  it("moves none when any is not where it would move from: a document missing leaves the files, and files refused put the documents back", async () => {
    await inWorld(async (world) => {
      const file = await keep(world, "a.txt");
      const doc = await written(world, "Plan");
      await trash(world, [file], [doc, MISSING]);
      expect(code(world)).toBe("not_found");
      expect(await inTrash(world, doc)).toBe(false);
      expect((await trashPage(world)).files).toEqual([]);
      await trash(world, ["fAAAAAAAAAAAAAAAAAAAAA"], [doc]);
      expect(code(world)).toBe("not_found");
      expect(await inTrash(world, doc)).toBe(false);
    }, opts);
  });

  it("puts back a document with the files beside it, and a refused restore leaves the document in Trash with its time", async () => {
    await inWorld(async (world) => {
      world.clock = Date.UTC(2026, 11, 1);
      const file = await keep(world, "a.txt");
      const doc = await written(world, "Plan");
      await trash(world, [file], [doc]);
      const went = (await world.store.artifacts.refs([doc]))[0]?.trashed;
      world.clock = Date.UTC(2026, 11, 5);
      await restore(world, ["fAAAAAAAAAAAAAAAAAAAAA"], [doc]);
      expect(code(world)).toBe("not_found");
      expect((await world.store.artifacts.refs([doc]))[0]?.trashed).toBe(went);
      await restore(world, [file], [doc]);
      expect(code(world)).toBe("done");
      expect(await inTrash(world, doc)).toBe(false);
    }, opts);
  });

  it("tells the device a document it could not delete at Empty Trash is still there, and answers for the files that went", async () => {
    await inWorld(async (world) => {
      const file = await keep(world, "a.txt");
      const doc = await written(world, "Plan");
      const other = await written(world, "Other");
      await trash(world, [file], [doc, other]);
      const remove = world.store.artifacts.remove.bind(world.store.artifacts);
      // the store finds no row to delete for one: it stays, as a delete that failed does
      vi.spyOn(world.store.artifacts, "remove").mockImplementation(async (id) => (id === doc ? false : remove(id)));
      world.sent.length = 0;
      await world.desk.trashEmpty(world.socket, { type: "trash_empty", opId: `e${++counter}` });
      expect(code(world)).toBe("done");
      expect(
        world.sent.filter((frame) => frame.type === "artifact").map((frame) => frame.type === "artifact" && [frame.artifact.id, typeof frame.artifact.trashed]),
      ).toEqual([[doc, "number"]]);
      expect(await world.store.artifacts.refs([doc, other])).toMatchObject([{ id: doc }]);
    }, opts);
  });

  it("refuses docs from a connection that did not say doc_trash, and lists it none", async () => {
    await inWorld(async (world) => {
      const doc = await written(world, "Plan");
      world.docPeer = false;
      await trash(world, [], [doc]);
      expect(code(world)).toBe("invalid");
      expect(await inTrash(world, doc)).toBe(false);
      world.docPeer = true;
      await trash(world, [], [doc]);
      world.docPeer = false;
      expect((await trashPage(world)).docs).toBeUndefined();
    }, opts);
  });

  it("empties the documents in Trash with the files, for good", async () => {
    await inWorld(async (world) => {
      const doc = await written(world, "Plan");
      const kept = await written(world, "Kept");
      await trash(world, [], [doc]);
      await world.desk.trashEmpty(world.socket, { type: "trash_empty", opId: `e${++counter}` });
      expect(code(world)).toBe("done");
      expect(await world.store.artifacts.refs([doc, kept])).toMatchObject([{ id: kept }]);
    }, opts);
  });
});
