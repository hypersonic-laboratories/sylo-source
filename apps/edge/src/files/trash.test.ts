// Trash (client protocol, change `drive_trash`): a delete is a move to Trash for 30 days, restorable; the 30 days run with no key, and what is in Trash is not in the Drive for anyone.
import type { FileSave } from "@sylo/cli/context";
import type { FilesPageFrame } from "@sylo/protocol/client/files";
import { TRASH_DAYS } from "@sylo/protocol/client/files";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { FILE_TABLES } from "./file-rows.ts";
import { inWorld, type World } from "./test-files-world.ts";

const MARKER = "persimmon-marker";
const DAY = 86_400_000;
const text = (value: string): Uint8Array => new TextEncoder().encode(value);
let counter = 0;

async function keep(world: World, name: string, path?: string): Promise<string> {
  counter += 1;
  const saved = await world
    .files(`run:trash${counter}`)
    .save({ bytes: text(`${name} body`), name, media: "text/plain", source: { kind: "output" }, ...(path === undefined ? {} : { path }) } satisfies FileSave);
  if (!saved.ok) {
    throw new Error(`not kept: ${saved.why}`);
  }
  return saved.entry.id;
}

const last = (world: World): ServerFrame | undefined => world.sent.at(-1);
const code = (world: World): string | undefined => {
  const answer = last(world);
  return answer?.type === "files_result" ? (answer.code ?? answer.outcome) : undefined;
};

async function list(world: World, folder?: string): Promise<FilesPageFrame> {
  await world.desk.list(world.socket, { type: "files_list", requestId: `l${++counter}`, ...(folder === undefined ? {} : { folder }) });
  return world.sent.at(-1) as FilesPageFrame;
}
const names = (page: FilesPageFrame): string[] => page.files.map((file) => file.name).sort();
const trash = (world: World, ...items: string[]) => world.desk.itemsTrash(world.socket, { type: "items_trash", opId: `t${++counter}`, items });
const restore = (world: World, ...items: string[]) => world.desk.itemsRestore(world.socket, { type: "items_restore", opId: `r${++counter}`, items });
const del = (world: World, ...items: string[]) => world.desk.itemsDelete(world.socket, { type: "items_delete", opId: `x${++counter}`, items });
const folderIdOf = async (world: World, name: string): Promise<string> => {
  const page = await list(world);
  const found = page.folders?.find((folder) => folder.name === name);
  if (found === undefined) {
    throw new Error(`no folder ${name}`);
  }
  return found.id;
};
const backendDeleted = (world: World, id: string): boolean => world.backend.recordsOf(world.person).find((record) => record.id === id)?.deleted === true;
/** Every value of every table this store writes, as text. */
function storedText(world: World): string {
  const rows: string[] = [];
  for (const table of FILE_TABLES) {
    for (const row of world.storage.sql.exec(`SELECT * FROM ${table}`).toArray()) {
      for (const value of Object.values(row)) {
        rows.push(value instanceof ArrayBuffer ? new TextDecoder("latin1").decode(value) : String(value));
      }
    }
  }
  return rows.join("\n");
}
const opts = { folders: true, trash: true } as const;

describe("trash", () => {
  it("trash.list-restore: a trashed file leaves the list, is listed in Trash with when it went, and a restore puts it back in its folder", async () => {
    await inWorld(async (world) => {
      const id = await keep(world, "a.txt", "Trips");
      await keep(world, "b.txt");
      const trips = await folderIdOf(world, "Trips");
      await trash(world, id);
      expect(code(world)).toBe("done");
      expect(names(await list(world))).toEqual(["b.txt"]);
      expect(names(await list(world, trips))).toEqual([]);
      const trashed = await list(world, "trash");
      expect(trashed.files.map((file) => ({ name: file.name, trashed: typeof file.trashed }))).toEqual([{ name: "a.txt", trashed: "number" }]);
      expect(world.broadcast).toContainEqual(expect.objectContaining({ type: "file", file: expect.objectContaining({ id, trashed: expect.any(Number) }) }));
      await restore(world, id);
      expect(code(world)).toBe("done");
      expect(names(await list(world, trips))).toEqual(["a.txt"]);
      expect((await list(world, "trash")).files).toEqual([]);
      const told = world.broadcast.at(-1);
      expect(told).toMatchObject({ type: "file", file: { id } });
      expect((told as { file: object }).file).not.toHaveProperty("trashed");
    }, opts);
  });

  it("trash.restore-moved: a restore into a deleted folder lands at the top, and a name taken meanwhile gets (2)", async () => {
    await inWorld(async (world) => {
      const id = await keep(world, "a.txt", "Trips");
      const trips = await folderIdOf(world, "Trips");
      await trash(world, id);
      // the folder is deleted for good while the file is in Trash
      await trash(world, trips);
      await del(world, trips);
      expect(code(world)).toBe("done");
      await keep(world, "a.txt");
      await restore(world, id);
      expect(code(world)).toBe("done");
      expect(last(world)).toMatchObject({ name: "a (2).txt" });
      expect(names(await list(world))).toEqual(["a (2).txt", "a.txt"]);
    }, opts);
  });

  it("trash.boundary: on a drive_trash connection a delete takes trash roots only, and a live item is invalid and still there", async () => {
    await inWorld(async (world) => {
      const id = await keep(world, "a.txt");
      await del(world, id);
      expect(code(world)).toBe("invalid");
      await world.desk.remove(world.socket, { type: "file_delete", opId: "fd-1", id });
      expect(code(world)).toBe("invalid");
      expect(backendDeleted(world, id)).toBe(false);
      expect(names(await list(world))).toEqual(["a.txt"]);
      await trash(world, id);
      await del(world, id);
      expect(code(world)).toBe("done");
      expect(backendDeleted(world, id)).toBe(true);
      expect([...world.backend.blobs.values()].filter((blob) => blob.scope === "files")).toEqual([]);
    }, opts);
  });

  it("trash.old-peer: a connection without the capability is sent gone at a trash and the item at a restore, and its delete is for good as before", async () => {
    await inWorld(async (world) => {
      world.trashPeer = false;
      const id = await keep(world, "a.txt");
      await trash(world, id);
      expect(world.older).toContainEqual({ type: "file_gone", id });
      world.older.length = 0;
      await restore(world, id);
      expect(world.older).toEqual([expect.objectContaining({ type: "file", file: expect.objectContaining({ id }) })]);
      const folder = await keep(world, "c.txt", "Docs");
      const docs = await folderIdOf(world, "Docs");
      await trash(world, docs);
      expect(world.older).toEqual(
        expect.arrayContaining([
          { type: "file_gone", id: folder },
          { type: "folder_gone", id: docs },
        ]),
      );
      world.older.length = 0;
      await restore(world, docs);
      expect(world.older).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "file", file: expect.objectContaining({ id: folder }) }),
          expect.objectContaining({ type: "folder", id: docs }),
        ]),
      );
      await del(world, id);
      expect(code(world)).toBe("done");
      expect(backendDeleted(world, id)).toBe(true);
    }, opts);
  });

  it("trash.sweep: due on day 30 with no intent held it is in no list and every connection is told; its bytes leave the backend when keys come", async () => {
    await inWorld(async (world) => {
      world.clock = 1_900_000_000_000;
      const id = await keep(world, "a.txt");
      await trash(world, id);
      const at = world.clock;
      world.granted = false;
      world.clock = at + TRASH_DAYS * DAY - 1;
      expect(world.desk.trashSweep()).toBe(at + TRASH_DAYS * DAY);
      expect((await list(world, "trash")).files.map((file) => file.id)).toEqual([id]);
      world.broadcast.length = 0;
      world.clock = at + TRASH_DAYS * DAY;
      world.desk.trashSweep();
      expect(world.broadcast).toContainEqual({ type: "file_gone", id });
      expect((await list(world, "trash")).files).toEqual([]);
      expect(names(await list(world))).toEqual([]);
      // no intent: the sealed bytes are still at the backend
      expect(backendDeleted(world, id)).toBe(false);
      expect([...world.backend.blobs.values()].some((blob) => blob.scope === "files")).toBe(true);
      await world.grant();
      await vi.waitFor(() => expect(backendDeleted(world, id)).toBe(true));
      await vi.waitFor(() => expect([...world.backend.blobs.values()].filter((blob) => blob.scope === "files")).toEqual([]));
      expect(world.rows.trashRoots()).toEqual([]);
    }, opts);
  });

  it("trash.count: a trashed folder counts what restoring it brings back, not a child trashed on its own earlier", async () => {
    await inWorld(async (world) => {
      world.clock = 1_900_000_000_000;
      const gone = await keep(world, "gone.txt", "Dir");
      await keep(world, "stays.txt", "Dir");
      const dir = await folderIdOf(world, "Dir");
      await trash(world, gone);
      await trash(world, dir);
      const page = await list(world, "trash");
      expect(page.folders).toEqual([expect.objectContaining({ id: dir, count: 1 })]);
    }, opts);
  });

  it("trash.subtree: the children of a trashed folder are in no list, and a purge with keys deletes each record and blob under it", async () => {
    await inWorld(async (world) => {
      world.clock = 1_900_000_000_000;
      const one = await keep(world, "one.txt", "Dir");
      const two = await keep(world, "two.txt", "Dir/Inner");
      const dir = await folderIdOf(world, "Dir");
      await trash(world, dir);
      expect(names(await list(world))).toEqual([]);
      expect((await list(world, "trash")).folders).toEqual([expect.objectContaining({ id: dir, name: "Dir", count: 2, trashed: expect.any(Number) })]);
      // no listing inside a trashed folder
      await world.desk.list(world.socket, { type: "files_list", requestId: "in-1", folder: dir });
      expect(last(world)).toMatchObject({ type: "files_page", code: "not_found" });
      // the 30 days, then the keys: the folder is journalled unexpanded, and the drain expands it with keys
      world.granted = false;
      world.clock += TRASH_DAYS * DAY;
      world.desk.trashSweep();
      expect(backendDeleted(world, one)).toBe(false);
      await world.grant();
      await vi.waitFor(() => expect([backendDeleted(world, one), backendDeleted(world, two), backendDeleted(world, dir)]).toEqual([true, true, true]));
      expect([...world.backend.blobs.values()].filter((blob) => blob.scope === "files")).toEqual([]);
    }, opts);
  });

  it("trash.empty: Empty Trash deletes every plain trash root for good", async () => {
    await inWorld(async (world) => {
      const one = await keep(world, "one.txt");
      const two = await keep(world, "two.txt");
      const live = await keep(world, "live.txt");
      await trash(world, one, two);
      await world.desk.trashEmpty(world.socket, { type: "trash_empty", opId: "e-1" });
      expect(code(world)).toBe("done");
      expect([backendDeleted(world, one), backendDeleted(world, two), backendDeleted(world, live)]).toEqual([true, true, false]);
      expect(names(await list(world))).toEqual(["live.txt"]);
    }, opts);
  });

  it("trash.refusals: an item already in Trash or under a trashed folder is not_found, and a restore of a live item is not_found", async () => {
    await inWorld(async (world) => {
      const id = await keep(world, "a.txt", "Dir");
      const dir = await folderIdOf(world, "Dir");
      await trash(world, dir);
      await trash(world, id);
      expect(code(world)).toBe("not_found");
      await trash(world, dir);
      expect(code(world)).toBe("not_found");
      await restore(world, id);
      expect(code(world)).toBe("not_found");
      const live = await keep(world, "b.txt");
      await restore(world, live);
      expect(code(world)).toBe("not_found");
    }, opts);
  });

  it("trash.unseen: your Sylo does not list, read or find a trashed file, and a save into a trashed folder's path makes a new live folder", async () => {
    await inWorld(async (world) => {
      const id = await keep(world, "secret.txt", "Dir");
      const sylo = world.files("run:reader");
      expect((await sylo.list({ limit: 10 })).map((file) => file.name)).toContain("secret.txt");
      const dir = await folderIdOf(world, "Dir");
      await trash(world, dir);
      expect(await sylo.list({ limit: 10 })).toEqual([]);
      expect(await sylo.info(id)).toBeUndefined();
      expect(await sylo.read(id, 0, 100)).toBeUndefined();
      const saved = await world
        .files("run:writer")
        .save({ bytes: text("new"), name: "new.txt", media: "text/plain", source: { kind: "output" }, path: "Dir" } satisfies FileSave);
      expect(saved.ok).toBe(true);
      const page = await list(world);
      expect(page.folders?.filter((folder) => folder.name === "Dir")).toHaveLength(1);
      expect(names(await list(world, page.folders?.find((folder) => folder.name === "Dir")?.id))).toEqual(["new.txt"]);
    }, opts);
  });

  it("trash.device-reads: a device's socket reads the bytes of a trashed file, and your Sylo's lookups still cannot", async () => {
    await inWorld(async (world) => {
      const id = await keep(world, "a.txt");
      await trash(world, id);
      await world.desk.get(world.socket, { type: "file_get", requestId: "g-1", id });
      expect(world.sent.at(-1)).toMatchObject({ type: "file_body", id, part: 1 });
      expect(await world.files("run:reader").info(id)).toBeUndefined();
      expect(await world.files("run:reader").read(id, 0, 100)).toBeUndefined();
    }, opts);
  });

  it("trash.many-folders: trashed folders past a first page follow as folder frames with trashed", async () => {
    await inWorld(async (world) => {
      const ids: string[] = [];
      for (let n = 0; n < 3; n++) {
        await keep(world, `f${n}.txt`, `Dir${n}`);
        ids.push(await folderIdOf(world, `Dir${n}`));
      }
      await trash(world, ...ids);
      await list(world, "trash");
      const told = world.sent.filter((frame) => frame.type === "folder" && frame.trashed !== undefined).length;
      const paged = (world.sent.findLast((frame) => frame.type === "files_page") as FilesPageFrame).folders?.length ?? 0;
      expect(told + paged).toBeGreaterThanOrEqual(3);
    }, opts);
  });

  it("trash.clear-column: the object's storage holds no name or folder in the clear, only a time, for what is in Trash", async () => {
    await inWorld(async (world) => {
      const id = await keep(world, `${MARKER}.txt`, MARKER);
      const dir = await folderIdOf(world, MARKER);
      await trash(world, id);
      await trash(world, dir);
      expect(
        world.rows
          .trashRoots()
          .map((root) => root.id)
          .sort(),
      ).toEqual([id, dir].sort());
      expect(world.rows.firstTrashed()).toEqual(expect.any(Number));
      const rows = storedText(world);
      expect(rows).not.toContain(MARKER);
      const columns = world.storage.sql
        .exec("PRAGMA table_info(files)")
        .toArray()
        .map((column) => column.name);
      expect(columns).toContain("trashed");
      expect(world.logged.filter((line) => line.startsWith("files.trash")).every((line) => !line.includes(MARKER) && !line.includes(id))).toBe(true);
    }, opts);
  });

  it("trash.usage: usage counts what is in Trash, as part of used", async () => {
    await inWorld(async (world) => {
      const id = await keep(world, "a.txt");
      await keep(world, "b.txt");
      await world.desk.usage(world.socket, { type: "usage_get", requestId: "u-0" });
      expect(last(world)).toMatchObject({ trash: 0 });
      await trash(world, id);
      await world.desk.usage(world.socket, { type: "usage_get", requestId: "u-1" });
      const usage = last(world) as { used: number; trash: number };
      expect(usage.trash).toBeGreaterThan(0);
      expect(usage.trash).toBeLessThanOrEqual(usage.used);
    }, opts);
  });
});

// `sylo files trash` (the commands spec, rule 276): the command's way in takes the step a device's move to Trash takes, so what it moves can be put back, and it
// reaches what the work's other commands reach. Breaks if the command's trash deletes for good where Trash is kept, or reaches a file the work can't list.
describe("sylo files trash, the command's way in", () => {
  it("moves the files the work reaches to Trash, from where a restore puts them back, and finds none for an id it does not reach", async () => {
    await inWorld(async (world) => {
      const id = await keep(world, "a.txt", "Trips");
      const other = await keep(world, "b.txt");
      // biome-ignore lint/security/noSecrets: an example file id, not a secret
      const none = "fNoSuchFileNoSuchFile1";
      const done = await world.files("turn:own").trash?.([none, id]);
      expect(done?.map((each) => each.outcome)).toEqual(["not_found", "trashed"]);
      expect(done?.[1]).toMatchObject({ entry: { id, name: "a.txt", path: "Trips" } });
      expect(names(await list(world))).toEqual(["b.txt"]);
      expect(backendDeleted(world, id)).toBe(false);
      expect((await list(world, "trash")).files.map((file) => file.name)).toEqual(["a.txt"]);
      expect(await world.files("turn:own").info(id)).toBeUndefined();
      // a file in Trash is not one the work reaches: a second trash finds none
      expect((await world.files("turn:own").trash?.([id]))?.map((each) => each.outcome)).toEqual(["not_found"]);
      await restore(world, id);
      expect(code(world)).toBe("done");
      expect(names(await list(world, await folderIdOf(world, "Trips")))).toEqual(["a.txt"]);
      expect((await list(world, "trash")).files).toEqual([]);
      expect(await world.files("turn:own").info(other)).toMatchObject({ name: "b.txt" });
    }, opts);
  });

  it("reaches what the work's other commands reach: a task that is not the person's finds none of another work's files, the same as an id none has", async () => {
    await inWorld(async (world) => {
      const id = await keep(world, "a.txt");
      const task = world.files("run:someone-else", false);
      expect(await task.info(id)).toBeUndefined();
      expect((await task.trash?.([id]))?.map((each) => each.outcome)).toEqual(["not_found"]);
      expect(names(await list(world))).toEqual(["a.txt"]);
    }, opts);
  });

  it("deletes for good where the Drive keeps no Trash, as a device's delete is there", async () => {
    await inWorld(async (world) => {
      const id = await keep(world, "a.txt");
      const done = await world.files("turn:own").trash?.([id]);
      expect(done?.map((each) => each.outcome)).toEqual(["deleted"]);
      expect(backendDeleted(world, id)).toBe(true);
      expect(await world.files("turn:own").info(id)).toBeUndefined();
    });
  });
});
