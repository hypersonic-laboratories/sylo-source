// The person's own folders on the desk (change `drive_folders`): make, move, rename, delete, the migration of `path` strings and what is sealed.
import type { FileSave } from "@sylo/cli/context";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { FilesPageFrame } from "@sylo/protocol/client/files";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { encodeFileRecord, fileContext } from "./file-record.ts";
import { FilesDesk } from "./files-desk.ts";
import { inWorld, type World } from "./test-files-world.ts";

const MARKER = "kumquat-marker";
const text = (value: string): Uint8Array => new TextEncoder().encode(value);
let counter = 0;

/** A file the person's own work keeps, under a work of its own so no task cap is met. */
async function keep(world: World, name: string, path?: string, body = name): Promise<string> {
  counter += 1;
  const saved = await world
    .files(`run:seed${counter}`)
    .save({ bytes: text(body), name, media: "text/plain", source: { kind: "output" }, ...(path === undefined ? {} : { path }) } satisfies FileSave);
  if (!saved.ok) {
    throw new Error(`not kept: ${saved.why}`);
  }
  return saved.entry.id;
}

/** A version 2 file with no bytes, written straight to the working copy: what a Drive of hundreds of files is made of, without hundreds of saves. */
function seed(world: World, name: string, folder?: string, kind: "output" | "attachment" = "output"): string {
  counter += 1;
  const id = `f${String(counter).padStart(21, "0")}`;
  const record = {
    v: 2 as const,
    name,
    media: "text/plain",
    size: 0,
    sha256: encodeBase64url(new Uint8Array(32)),
    ...(folder === undefined ? {} : { folder }),
    changed: 1_000_000 + counter,
    source: { kind },
    at: 1_000_000 + counter,
    pieces: [],
  };
  world.rows.putStored(
    { id, at: record.at, bytes: 0, sealed: world.keys.seal(fileContext(id, 1), encodeFileRecord(record)), work: "run:seeded", class: "files" },
    [],
  );
  world.rows.workEnded("run:seeded");
  // as a Drive that has been in use is: the backend already holds it
  world.rows.synced(id, 1);
  return id;
}

const result = (world: World): ServerFrame | undefined => world.sent.at(-1);

async function makeFolder(world: World, name: string, parent?: string): Promise<string> {
  await world.desk.folderMake(world.socket, { type: "folder_make", opId: `m${++counter}`, name, ...(parent === undefined ? {} : { parent }) });
  const answer = result(world);
  if (answer?.type !== "files_result" || answer.outcome !== "done" || answer.id === undefined) {
    throw new Error(`not made: ${JSON.stringify(answer)}`);
  }
  return answer.id;
}

async function list(world: World, folder?: string): Promise<FilesPageFrame> {
  await world.desk.list(world.socket, { type: "files_list", requestId: `l${++counter}`, ...(folder === undefined ? {} : { folder }) });
  return world.sent.at(-1) as FilesPageFrame;
}

const records = (world: World): { id: string; version: number }[] => [
  ...world.rows.all().map((row) => ({ id: row.id, version: row.version })),
  ...world.rows.folders().map((row) => ({ id: row.id, version: row.version })),
];

describe("folders", () => {
  it("folder.empty-survives: a made folder with no files lists after a reload and on another connection", async () => {
    await inWorld(
      async (world) => {
        const id = await makeFolder(world, "Wedding");
        expect(result(world)).toMatchObject({ outcome: "done", name: "Wedding" });
        expect(world.broadcast).toContainEqual(expect.objectContaining({ type: "folder", id, name: "Wedding", count: 0 }));
        // the object woke again over the same storage: a new desk, another connection
        const woke = new FilesDesk(world.host);
        await woke.list({} as WebSocket, { type: "files_list", requestId: "again" });
        expect(world.sent.at(-1)).toMatchObject({ type: "files_page", requestId: "again", folders: [{ id, name: "Wedding" }] });
      },
      { folders: true },
    );
  });

  it("answers the folder commands to any work, not only the person's own turn", async () => {
    await inWorld(
      async (world) => {
        const task = world.files("run:1", false);
        await expect(task.folders?.({ depth: 2, limit: 10 })).resolves.toBeDefined();
      },
      { folders: true },
    );
  });

  it("makes the same folder once, and a nested one under it with every level named", async () => {
    await inWorld(
      async (world) => {
        const a = await makeFolder(world, "Wedding");
        expect(await makeFolder(world, "wedding")).toBe(a);
        const made = await world.files("turn:1").makeFolder?.("Wedding/Venues/Shortlist/2027");
        expect(made).toEqual({ path: "Wedding/Venues/Shortlist/2027", made: 3 });
        const tree = await world.files("turn:1").folders?.({ depth: 8, limit: 50 });
        expect(tree?.lines.map((line) => line.path)).toEqual(["Wedding", "Wedding/Venues", "Wedding/Venues/Shortlist", "Wedding/Venues/Shortlist/2027"]);
      },
      { folders: true },
    );
  });

  it("tree.move-one-record: renaming or moving a folder that holds 500 files and 30 nested folders writes one record and no blob", async () => {
    await inWorld(
      async (world) => {
        const top = await makeFolder(world, "Archive");
        let at = top;
        let second = top;
        for (let level = 0; level < 30; level++) {
          at = await makeFolder(world, `Level ${level}`, at);
          second = level === 1 ? at : second;
        }
        await keep(world, "real.txt", "Archive/Level 0/Level 1", "a real file with bytes");
        for (let index = 0; index < 500; index++) {
          seed(world, `f${index}.txt`, second);
        }
        const other = await makeFolder(world, "Elsewhere");
        const before = records(world);
        const blobs = world.backend.blobs.size;
        await world.desk.itemRename(world.socket, { type: "item_rename", opId: "r1", id: top, name: "Archive 2027" });
        expect(result(world)).toMatchObject({ outcome: "done", name: "Archive 2027" });
        await world.desk.itemsMove(world.socket, { type: "items_move", opId: "r2", items: [top], to: other });
        expect(result(world)).toMatchObject({ outcome: "done" });
        const changed = records(world).filter((now) => before.find((was) => was.id === now.id)?.version !== now.version);
        // one folder record, rewritten twice: its next version is written again in place until the backend takes it
        expect(changed.map((each) => each.id)).toEqual([top]);
        expect(world.backend.blobs.size).toBe(blobs);
        const tree = await world.files("turn:1").folders?.({ depth: 3, limit: 50 });
        expect(tree?.lines.slice(0, 3).map((line) => line.path)).toEqual(["Elsewhere", "Elsewhere/Archive 2027", "Elsewhere/Archive 2027/Level 0"]);
        const sub = await world.files("turn:1").list({ path: "Elsewhere/Archive 2027", limit: 30 });
        expect(sub[0]?.path).toBe("Elsewhere/Archive 2027/Level 0/Level 1");
      },
      { folders: true },
    );
  });

  it("tree.no-cycle: moving A into its grandchild, and two moves at once, leave no cycle and refuse one as invalid", async () => {
    await inWorld(
      async (world) => {
        const a = await makeFolder(world, "A");
        const b = await makeFolder(world, "B", a);
        const c = await makeFolder(world, "C", b);
        await world.desk.itemsMove(world.socket, { type: "items_move", opId: "x1", items: [a], to: c });
        expect(result(world)).toMatchObject({ outcome: "refused", code: "invalid" });
        const x = await makeFolder(world, "X");
        const y = await makeFolder(world, "Y");
        await Promise.all([
          world.desk.itemsMove(world.socket, { type: "items_move", opId: "x2", items: [x], to: y }),
          world.desk.itemsMove(world.socket, { type: "items_move", opId: "x3", items: [y], to: x }),
        ]);
        const answers = world.sent.filter((frame) => frame.type === "files_result" && (frame.opId === "x2" || frame.opId === "x3"));
        expect(answers.filter((frame) => frame.type === "files_result" && frame.outcome === "refused")).toHaveLength(1);
        const tree = await world.files("turn:1").folders?.({ depth: 8, limit: 50 });
        expect(tree?.lines).toHaveLength(5);
        expect(new Set(tree?.lines.map((line) => line.path)).size).toBe(5);
      },
      { folders: true },
    );
  });

  it("a move is all or nothing, and a name that clashes is numbered and told", async () => {
    await inWorld(
      async (world) => {
        const one = await keep(world, "Return.pdf");
        const dir = await makeFolder(world, "Taxes");
        await keep(world, "return.PDF", "Taxes");
        const before = records(world);
        await world.desk.itemsMove(world.socket, { type: "items_move", opId: "m1", items: [one, "fZZZZZZZZZZZZZZZZZZZZZ"], to: dir });
        expect(result(world)).toMatchObject({ outcome: "refused", code: "not_found" });
        expect(records(world)).toEqual(before);
        await world.desk.itemsMove(world.socket, { type: "items_move", opId: "m2", items: [one], to: dir });
        expect(result(world)).toMatchObject({ outcome: "done", name: "Return (2).pdf" });
        const page = await list(world, dir);
        expect(page.files.map((file) => file.name).sort()).toEqual(["Return (2).pdf", "return.PDF"]);
        expect(page.files.every((file) => file.folder === dir && file.path === "Taxes")).toBe(true);
      },
      { folders: true },
    );
  });

  it("folder.refused-move-leaves-nothing: a refused model move makes no folder and pins no attachment", async () => {
    await inWorld(
      async (world) => {
        const a = await makeFolder(world, "A");
        const attached = seed(world, "chat.txt", undefined, "attachment");
        const before = world.rows.folders().length;
        // A is moved into A/B, a folder of its own: refused as a cycle after the path would have been made
        const moved = await world.files("turn:cycle").moveItems?.({ files: [attached], folder: "A", path: "A/B" });
        expect(moved).toBeUndefined();
        expect(world.rows.folders().length).toBe(before);
        expect(world.rows.pinned(attached)).toBe(false);
        expect(world.rows.folders().map((row) => row.id)).toEqual([a]);
      },
      { folders: true },
    );
  });

  it("folder.first-page-cap: past 500 folders or 120 KB the first page stops and the rest follow as folder frames", async () => {
    await inWorld(
      async (world) => {
        const files = world.files("turn:many");
        const total = 560;
        for (let index = 0; index < total; index++) {
          await files.makeFolder?.(`Parent ${index % 8}/Child ${index}`);
        }
        const before = world.sent.length;
        const page = await list(world);
        const rest = world.sent.slice(before).filter((frame) => frame.type === "folder");
        expect(page.folders?.length).toBe(500);
        expect(rest.length).toBe(total + 8 - 500);
        expect(JSON.stringify(page).length).toBeLessThanOrEqual(120_000 + 2_000);
      },
      { folders: true },
    );
  }, 90_000);

  it("folder.app-readonly: an app's file can't be moved, renamed or deleted from the person's side", async () => {
    await inWorld(
      async (world) => {
        const dir = await makeFolder(world, "Mine");
        const app = world.desk.filesForApp("price-watch");
        const put = await app.put(text("x"), "prices.csv", "text/csv");
        const id = put.ok ? put.file.id : "";
        const before = records(world);
        await world.desk.itemsMove(world.socket, { type: "items_move", opId: "a1", items: [id], to: dir });
        expect(result(world)).toMatchObject({ outcome: "refused", code: "invalid" });
        await world.desk.itemRename(world.socket, { type: "item_rename", opId: "a2", id, name: "x.csv" });
        expect(result(world)).toMatchObject({ outcome: "refused", code: "invalid" });
        await world.desk.itemsDelete(world.socket, { type: "items_delete", opId: "a3", items: [id] });
        expect(result(world)).toMatchObject({ outcome: "refused", code: "invalid" });
        expect(records(world)).toEqual(before);
        expect(world.rows.get(id)).toBeDefined();
      },
      { folders: true },
    );
  });

  it("refuses the folder frames when folders are off, as production does", async () => {
    await inWorld(async (world) => {
      await world.desk.folderMake(world.socket, { type: "folder_make", opId: "m1", name: "Nope" });
      expect(result(world)).toMatchObject({ outcome: "refused", code: "unavailable" });
      expect(world.rows.folders()).toEqual([]);
      const id = await keep(world, "a.txt", "Old/Path");
      const row = world.rows.get(id);
      expect(row).toBeDefined();
      expect((await list(world)).files[0]).toMatchObject({ path: "Old/Path" });
      expect((await list(world)).files[0]).not.toHaveProperty("folder");
    });
  });

  it("folder.delete-crash: a folder of 3 levels and 60 files, cut off midway, resumes to all gone with usage back", async () => {
    await inWorld(
      async (world) => {
        const baseline = await usedBytes(world);
        const top = await makeFolder(world, "Taxes");
        const mid = await makeFolder(world, "2025", top);
        const low = await makeFolder(world, "Receipts", mid);
        for (let index = 0; index < 60; index++) {
          const where = [top, mid, low][index % 3];
          if (index < 6) {
            await keep(world, `r${index}.txt`, ["Taxes", "Taxes/2025", "Taxes/2025/Receipts"][index % 3], `receipt ${index} ${"x".repeat(100)}`);
          } else {
            seed(world, `r${index}.txt`, where);
          }
        }
        await keep(world, "keep.txt", undefined, "stays");
        expect(await usedBytes(world)).toBeGreaterThan(baseline);
        // the backend loses the answers of the deletes of records: the journal keeps what is left
        world.lose = 100_000;
        await world.desk.itemsDelete(world.socket, { type: "items_delete", opId: "d1", items: [top] });
        expect(result(world)).toMatchObject({ outcome: "done" });
        const gone = await list(world);
        expect(gone.files.map((file) => file.name)).toEqual(["keep.txt"]);
        expect(gone.folders ?? []).toEqual([]);
        expect(world.rows.goneItems().length).toBeGreaterThan(0);
        world.lose = 0;
        world.desk.keysCame();
        await waitFor(() => world.rows.goneItems().length === 0);
        expect(world.rows.all()).toHaveLength(1);
        expect(world.rows.folders()).toHaveLength(0);
        expect(world.backend.blobs.size).toBe(1);
        expect(
          world.broadcast
            .filter((frame) => frame.type === "folder_gone")
            .map((frame) => frame.type === "folder_gone" && frame.id)
            .sort(),
        ).toEqual([top, mid, low].sort());
      },
      { folders: true },
    );
  });

  it("folders.migrate: 2,000 version 1 files in 40 nested paths are in the same places after, and a list never misses one midway", async () => {
    await inWorld(
      async (world) => {
        // the rewritten records are sent to the backend by a settle, not by this test: no key is granted to send them with
        world.granted = false;
        const paths = Array.from({ length: 40 }, (_, index) => `Top ${index % 5}/Mid ${index % 8}/Leaf ${index}`);
        const placed = new Map<string, string>();
        for (let index = 0; index < 2000; index++) {
          const path = paths[index % paths.length] as string;
          const id = `f${String(index).padStart(21, "0")}`;
          const record = {
            v: 1 as const,
            name: `file ${index}.txt`,
            media: "text/plain",
            size: 0,
            sha256: encodeBase64url(new Uint8Array(32)),
            path,
            source: { kind: "output" as const },
            at: 1_000_000 + index,
            pieces: [],
          };
          world.rows.putStored(
            { id, at: record.at, bytes: 0, sealed: world.keys.seal(fileContext(id, 1), encodeFileRecord(record)), work: "run:old", class: "files" },
            [],
          );
          world.rows.workEnded("run:old");
          placed.set(id, path);
        }
        // the first read after the deploy: every path has a folder, whether or not the records were rewritten yet
        const all = await world.files("turn:1").list({ limit: 5000 });
        expect(all).toHaveLength(2000);
        expect(all.every((entry) => entry.path === placed.get(entry.id))).toBe(true);
        await world.desk.migrated();
        const after = await world.files("turn:1").list({ limit: 5000 });
        expect(after.every((entry) => entry.path === placed.get(entry.id))).toBe(true);
        expect(world.rows.all().every((row) => world.keys.open(fileContext(row.id, row.version), row.sealed).length > 0)).toBe(true);
        const sample = world.rows.all()[0];
        const opened = sample === undefined ? "" : new TextDecoder().decode(world.keys.open(fileContext(sample.id, sample.version), sample.sealed));
        expect(opened).toContain('"v":2');
        expect(opened).not.toContain('"path"');
      },
      { folders: true },
    );
  }, 60_000);

  it("details.sealed: the details round-trip in the sealed record and no row carries a name or a detail in the clear", async () => {
    await inWorld(
      async (world) => {
        const dir = await makeFolder(world, `Folder ${MARKER}`);
        const id = await keep(world, `Named ${MARKER}.txt`, `Folder ${MARKER}`);
        const row = world.rows.get(id);
        expect(row).toBeDefined();
        const sealed = [...world.rows.all().map((each) => each.sealed), ...world.rows.folders().map((each) => each.sealed)];
        expect(sealed.some((envelope) => holds(envelope, text(MARKER)))).toBe(false);
        const child = await makeFolder(world, `Inner ${MARKER}`, dir);
        const tables = [
          ...world.storage.sql.exec(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'",
          ),
        ];
        const dump = tables.flatMap((table) => [...world.storage.sql.exec(`SELECT * FROM "${table.name as string}"`)]);
        // no name in a row, and no row says which folder it is in: a folder's own id is its key, and nothing else carries another folder's id
        expect(dump.some((each) => JSON.stringify(each).includes(MARKER))).toBe(false);
        const rowsOf = [...world.storage.sql.exec("SELECT * FROM folders")].concat([...world.storage.sql.exec("SELECT * FROM files")]);
        for (const held of rowsOf) {
          const { id: rowKey, ...columns } = held as Record<string, unknown>;
          expect(JSON.stringify(columns).includes(dir) || JSON.stringify(columns).includes(child), String(rowKey)).toBe(false);
        }
        expect(world.logged.some((each) => each.includes(MARKER))).toBe(false);
        expect([...world.backend.blobs.values()].some((blob) => holds(blob.envelope, text(MARKER)))).toBe(false);
        expect([...world.backend.records.values()].some((record) => holds(record.envelope, text(MARKER)))).toBe(false);
      },
      { folders: true },
    );
  });
});

function holds(haystack: Uint8Array, needle: Uint8Array): boolean {
  outer: for (let at = 0; at + needle.length <= haystack.length; at++) {
    for (let i = 0; i < needle.length; i++) {
      if (haystack[at + i] !== needle[i]) {
        continue outer;
      }
    }
    return true;
  }
  return false;
}

async function usedBytes(world: World): Promise<number> {
  const intent = await world.host.anyIntent();
  const answer = intent === undefined ? undefined : await world.reach.usage(intent);
  return answer?.ok === true ? answer.body.used : 0;
}

async function waitFor(done: () => boolean): Promise<void> {
  for (let tries = 0; tries < 400 && !done(); tries++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  expect(done()).toBe(true);
}
