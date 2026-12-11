import type { FileSave } from "@sylo/cli/context";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { DRIVE_CLASSES } from "@sylo/protocol/client/drive";
import { FILE_PART_BYTES, type FilesPageFrame, MAX_FILE_BYTES, MAX_FILES_PAGE, MAX_WORK_FILES } from "@sylo/protocol/client/files";
import { MAX_FRAME_BYTES, type ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { AccountSpend } from "../account-spend.ts";
import type { AppSeal } from "../hub-apps/app-seal.ts";
import { runWork } from "../run-work.ts";
import type { SealedAppKv } from "../sealed-app-kv.ts";
import { SEALED_TABLES } from "../sealed-store.ts";
import { STORAGE_SPARKS_PER_BYTE_DAY } from "../sparks.ts";
import { reachesRole } from "../sylo.ts";
import type { LiveIntent } from "../sylo-keys.ts";
import type { TestBackend } from "../test-backend.ts";
import { testRunGuard } from "../test-guards.ts";
import { driveAppOf } from "./drive-usage.ts";
import { copyBound, decodeFileRecord, encodeFileRecord, fileBlobContext, fileContext, sealedBound } from "./file-record.ts";
import { type FileBackend, FilesDesk, type FilesDeskHost } from "./files-desk.ts";
import { extraOf, StorageOverage } from "./storage-overage.ts";

const RESERVE = 792_723_456;

import { bytes, inWorld, type World } from "./test-files-world.ts";

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, index) => byte === b[index]);

const CANARY = "zanzibar-quarterly";
const WORDS = `The ${CANARY} return: refund of 412 dollars.`;
const encoder = new TextEncoder();
/** The work a run is kept under, from its source, as the object makes it for every desk. */
const runOf = (id: string, source: Parameters<typeof runWork>[1], owners: () => boolean = () => true) =>
  runWork(id, source, { thread: () => undefined, owners, outside: () => false, books: () => () => testRunGuard() });

function pdf(size = 0): Uint8Array {
  const head = encoder.encode(`%PDF-1.4 ${CANARY}\n`);
  const out = new Uint8Array(Math.max(size, head.length));
  out.set(head);
  for (let at = head.length; at < out.length; at++) {
    out[at] = at % 251;
  }
  return out;
}

/** Whether `needle` appears anywhere in `haystack`, byte for byte. */
function holds(haystack: Uint8Array, needle: Uint8Array): boolean {
  for (let at = 0; at + needle.length <= haystack.length; at++) {
    let same = true;
    for (let i = 0; same && i < needle.length; i++) {
      same = haystack[at + i] === needle[i];
    }
    if (same) {
      return true;
    }
  }
  return false;
}

/** Whether any marker is in the bytes of any blob. */
function heldBy(blobs: Iterable<{ readonly envelope: Uint8Array }>, markers: readonly Uint8Array[]): boolean {
  return [...blobs].some((blob) => markers.some((marker) => holds(blob.envelope, marker)));
}

function download(file: Uint8Array, words = true): FileSave {
  return {
    bytes: file,
    name: `${CANARY}.pdf`,
    media: "application/pdf",
    source: { kind: "download", origin: "https://tax.example" },
    ...(words ? { words: { text: WORDS, cut: false } } : {}),
  };
}

/** Everything the object keeps in the clear, as text a name or a word could be found in. */
function dump(storage: DurableObjectStorage): string {
  const values: string[] = [];
  for (const table of SEALED_TABLES) {
    for (const row of storage.sql.exec(`SELECT * FROM ${table}`)) {
      for (const value of Object.values(row)) {
        values.push(value instanceof ArrayBuffer ? new TextDecoder().decode(value) : String(value));
      }
    }
  }
  return values.join("\n");
}

function fileBlobs(backend: TestBackend): number {
  return [...backend.blobs.values()].filter((blob) => blob.scope === "files").length;
}

async function fetched(world: World, id: string): Promise<{ readonly bytes?: Uint8Array; readonly code?: string; readonly parts: number }> {
  world.sent.length = 0;
  await world.desk.get(world.socket, { type: "file_get", requestId: "g-1", id });
  const parts = world.sent.flatMap((frame) => (frame.type === "file_body" ? [frame] : []));
  const code = parts.find((part) => part.code !== undefined)?.code;
  if (code !== undefined) {
    return { code, parts: parts.length };
  }
  const joined = parts.flatMap((part) => [...bytes(part.data ?? "")]);
  return { bytes: Uint8Array.from(joined), parts: parts.length };
}

/** A file with the longest name, folder and origin the record allows, so a page of them is the longest a page gets. */
function longest(index: number): FileSave {
  return {
    bytes: pdf(10),
    name: String.fromCodePoint(0x1f600 + (index % 40)).repeat(254) + String(index % 10),
    media: "application/pdf",
    path: String.fromCodePoint(0x1f680).repeat(255),
    source: { kind: "download", origin: `https://example.com/${"a".repeat(2000)}` },
  };
}

/** Every page of the list, followed by each `next`. */
async function listed(world: World): Promise<FilesPageFrame[]> {
  const pages: FilesPageFrame[] = [];
  let cursor: string | undefined;
  do {
    await world.desk.list(world.socket, { type: "files_list", requestId: `l-${pages.length}`, ...(cursor === undefined ? {} : { cursor }) });
    const page = world.sent.at(-1);
    if (page?.type !== "files_page") {
      throw new Error("no page");
    }
    pages.push(page);
    cursor = page.next;
  } while (cursor !== undefined);
  return pages;
}

describe("the person's Files", { timeout: 60_000 }, () => {
  it("keeps a file sealed under files: pieces, words and record at the backend, nothing of it in the clear here or in the logs", async () => {
    await inWorld(async (world) => {
      const file = pdf(2_500_000);
      const saved = await world.files("turn:1").save(download(file));
      expect(saved.ok).toBe(true);
      const entry = saved.ok ? saved.entry : undefined;
      expect(entry).toMatchObject({ name: `${CANARY}.pdf`, media: "application/pdf", size: file.length, waiting: false, words: true });
      // Three pieces of 1048576 bytes at most, and the words.
      expect(fileBlobs(world.backend)).toBe(4);
      const records = world.backend.recordsOf(world.person).filter((record) => record.scope === "files");
      expect(records.map(({ kind, version }) => ({ kind, version }))).toEqual([{ kind: "file", version: 1 }]);
      // Long markers only: a 4-byte magic such as `%PDF` shows up by chance in megabytes of random ciphertext (it failed main once).
      const head = file.slice(0, `%PDF-1.4 ${CANARY}\n`.length);
      const body = file.slice(1_000_000, 1_000_064);
      for (const word of [CANARY, "application/pdf", new TextDecoder().decode(head), "tax.example", "refund"]) {
        expect(dump(world.storage)).not.toContain(word);
        expect(world.logged.join("\n")).not.toContain(word);
        for (const blob of world.backend.blobs.values()) {
          expect(new TextDecoder().decode(blob.envelope)).not.toContain(word);
        }
      }
      expect(heldBy(world.backend.blobs.values(), [head, body])).toBe(false);
      expect(world.broadcast).toEqual([{ type: "file", file: expect.objectContaining({ id: entry?.id, name: `${CANARY}.pdf`, waiting: false }) }]);
      const got = await fetched(world, entry?.id ?? "");
      expect(got.parts).toBe(Math.ceil(file.length / FILE_PART_BYTES));
      expect(got.bytes).toEqual(file);
      expect(await world.files("turn:2").read(entry?.id ?? "", 0, 1000)).toEqual({ text: WORDS, total: [...WORDS].length });
      expect(await world.files("turn:2").byDigest(entry?.sha256 ?? new Uint8Array(), file.length)).toMatchObject({ id: entry?.id });
      expect(await world.files("turn:2").byDigest(entry?.sha256 ?? new Uint8Array(), file.length + 1)).toBeUndefined();
    });
  });

  it("lists newest first, fetches, counts the storage and deletes for good", async () => {
    await inWorld(async (world) => {
      const first = await world.files("turn:1").save({ ...download(pdf(10)), name: "first.pdf" });
      const second = await world.files("turn:1").save({ ...download(pdf(20), false), name: "second.pdf", path: "Taxes/2025" });
      await world.desk.list(world.socket, { type: "files_list", requestId: "l-1" });
      const page = world.sent.at(-1);
      expect(page?.type === "files_page" ? page.files.map((file) => [file.name, file.path, file.words]) : page).toEqual([
        ["second.pdf", "Taxes/2025", false],
        ["first.pdf", undefined, true],
      ]);
      await world.desk.usage(world.socket, { type: "usage_get", requestId: "u-1" });
      const usage = world.sent.at(-1);
      expect(usage).toMatchObject({ type: "usage", requestId: "u-1", limit: 5_000_000_000 });
      expect(usage?.type === "usage" ? usage.used : 0).toBeGreaterThan(30);
      const id = second.ok ? second.entry.id : "";
      await world.desk.remove(world.socket, { type: "file_delete", opId: "d-1", id });
      expect(world.sent.at(-1)).toEqual({ type: "files_result", opId: "d-1", outcome: "done" });
      expect(world.broadcast.at(-1)).toEqual({ type: "file_gone", id });
      // The first file's piece and words are all the backend holds.
      expect(fileBlobs(world.backend)).toBe(2);
      expect(world.backend.recordsOf(world.person).find((record) => record.id === id)?.deleted).toBe(true);
      expect(await fetched(world, id)).toEqual({ code: "not_found", parts: 1 });
      await world.desk.remove(world.socket, { type: "file_delete", opId: "d-2", id });
      expect(world.sent.at(-1)).toEqual({ type: "files_result", opId: "d-2", outcome: "refused", code: "not_found" });
      expect(first.ok).toBe(true);
    });
  });

  it("keeps a save made with no files key waiting, sealed to the scope's public key, and stores it when a key comes", async () => {
    await inWorld(
      async (world) => {
        const file = pdf(1_200_000);
        const saved = await world.files("run:1").save(download(file));
        expect(saved).toMatchObject({ ok: true, entry: { waiting: true } });
        expect(fileBlobs(world.backend)).toBe(0);
        expect(world.backend.recordsOf(world.person).filter((record) => record.scope === "files")).toEqual([]);
        expect(dump(world.storage)).not.toContain(CANARY);
        expect(world.broadcast).toEqual([{ type: "file", file: expect.objectContaining({ waiting: true }) }]);
        await world.desk.list(world.socket, { type: "files_list", requestId: "l-1" });
        expect(world.sent.at(-1)).toEqual({ type: "files_page", requestId: "l-1", files: [], code: "no_keys" });
        await world.grant();
        await world.desk.list(world.socket, { type: "files_list", requestId: "l-2" });
        const page = world.sent.at(-1);
        expect(page?.type === "files_page" ? page.files.map((each) => each.waiting) : page).toEqual([false]);
        expect(fileBlobs(world.backend)).toBe(3);
        expect(world.broadcast.at(-1)).toEqual({ type: "file", file: expect.objectContaining({ waiting: false }) });
        const id = saved.ok ? saved.entry.id : "";
        expect((await fetched(world, id)).bytes).toEqual(file);
        expect(dump(world.storage)).not.toContain(CANARY);
      },
      { granted: false },
    );
  });

  it("lets a task that may not read what is sensitive reach only the files it kept", async () => {
    await inWorld(async (world) => {
      const mine = await world.files("turn:1").save({ ...download(pdf(10)), name: "mine.pdf" });
      const theirs = await world.files("run:9", false).save({ ...download(pdf(10)), name: "theirs.pdf" });
      const mineId = mine.ok ? mine.entry.id : "";
      const theirsId = theirs.ok ? theirs.entry.id : "";
      const task = world.files("run:9", false);
      expect((await task.list({ limit: 50 })).map((entry) => entry.name)).toEqual(["theirs.pdf"]);
      expect(await task.info(mineId)).toBeUndefined();
      expect(await task.open(mineId)).toBeUndefined();
      // The same bytes under two ids: the task finds its own copy, never the person's.
      expect(await task.byDigest(mine.ok ? mine.entry.sha256 : new Uint8Array(), mine.ok ? mine.entry.size : 0)).toMatchObject({ id: theirsId });
      expect((await world.files("turn:2").list({ limit: 50 })).map((entry) => entry.name).sort()).toEqual(["mine.pdf", "theirs.pdf"]);
    });
  });

  it("refuses past the caps and the quota, and leaves no blob of a refused save", async () => {
    await inWorld(async (world) => {
      expect(await world.files("turn:1").save(download(new Uint8Array(MAX_FILE_BYTES + 1)))).toEqual({ ok: false, why: "too_big" });
      for (let index = 0; index < MAX_WORK_FILES; index++) {
        expect(await world.files("run:2").save({ ...download(pdf(10), false), name: `f${index}.pdf` })).toMatchObject({ ok: true });
      }
      expect(await world.files("run:2").save(download(pdf(10)))).toEqual({ ok: false, why: "task_cap" });
      const before = fileBlobs(world.backend);
      world.backend.blobQuota = [...world.backend.blobs.values()].reduce((sum, blob) => sum + blob.envelope.length, 0) + 1_500_000;
      expect(await world.files("turn:3").save(download(pdf(2_200_000)))).toEqual({ ok: false, why: "full" });
      expect(fileBlobs(world.backend)).toBe(before);
    });
  });

  it("lists the places in the storage answer only when the host has some, and none where it keeps no bucket (N10)", async () => {
    await inWorld(async (world) => {
      const places = [
        { id: "home", kind: "disk" as const, role: "store" as const, used: 10, capacity: 100, state: "ready" as const },
        { id: "AAAAAAAAAAAAAAAAAAAAAA", kind: "s3" as const, role: "store" as const, used: 5, capacity: 50, state: "leaving" as const, name: "Photos" },
      ];
      await world.files("turn:1").save({ ...download(pdf(10)), name: "first.pdf" });
      await world.desk.usage(world.socket, { type: "usage_get", requestId: "u-none" });
      expect(world.sent.at(-1)).not.toHaveProperty("places");
      await new FilesDesk({ ...world.host, places: () => Promise.resolve([]) }).usage(world.socket, { type: "usage_get", requestId: "u-empty" });
      expect(world.sent.at(-1)).not.toHaveProperty("places");
      await new FilesDesk({ ...world.host, places: () => Promise.resolve(places) }).usage(world.socket, { type: "usage_get", requestId: "u-some" });
      expect(world.sent.at(-1)).toMatchObject({ type: "usage", requestId: "u-some", places });
    });
  });

  it("answers before paid work whether a save would be kept: the work's caps with its files on their way, a listed account, a key's room and the storage", async () => {
    await inWorld(async (world) => {
      const files = world.files("turn:room");
      expect(await files.room(MAX_FILE_BYTES, 0)).toBe("ok");
      expect(await files.room(MAX_FILE_BYTES + 1, 0)).toBe("unavailable");
      for (let index = 0; index < MAX_WORK_FILES - 1; index++) {
        expect((await files.save({ ...download(pdf(10), false), name: `f${index}.pdf` })).ok).toBe(true);
      }
      // one place is left: the next fits, and two do not
      expect(await files.room(1000, 0)).toBe("ok");
      expect(await files.room(1000, 1)).toBe("task_cap");
      expect(await world.files("turn:other").room(1000, 1)).toBe("ok");
      // the person's storage, near its limit
      world.backend.usageLimit = 1000;
      expect(await world.files("turn:other").room(5000, 0)).toBe("full");
      world.backend.usageLimit = undefined;
      world.listed = false;
      expect(await world.files("turn:other").room(1000, 0)).toBe("unavailable");
    });
  });

  it("holds no save to the plan's storage where the place's own disk is the limit, and keeps the work's caps there", async () => {
    await inWorld(async (world) => {
      const desk = new FilesDesk({ ...world.host, quota: false });
      const files = desk.filesFor({ key: "turn:disk", owners: () => true });
      world.backend.usageLimit = 1000;
      expect(await files.room(5000, 0)).toBe("ok");
      expect(await files.room(MAX_FILE_BYTES + 1, 0)).toBe("unavailable");
      expect(await files.room(1000, MAX_WORK_FILES)).toBe("task_cap");
    });
  });

  it("room.pod-disk: where the place's own disk is the limit, the room question is the disk's: full while the agent says the drive is under its line", async () => {
    await inWorld(async (world) => {
      let low = false;
      const desk = new FilesDesk({ ...world.host, quota: false, diskLow: () => low });
      expect(await desk.growthRoom(10_000, 10_000)).toBe("ok");
      expect(await desk.filesFor({ key: "turn:disk", owners: () => true }).room(1000, 0)).toBe("ok");
      low = true;
      expect(await desk.growthRoom(10_000, 10_000)).toBe("full");
      expect(await desk.filesFor({ key: "turn:disk", owners: () => true }).room(1000, 0)).toBe("full");
      low = false;
      expect(await desk.growthRoom(10_000, 10_000)).toBe("ok");
    });
  });

  it("refuses a file whose bytes don't match its record, and one whose account lists no files", async () => {
    await inWorld(async (world) => {
      const saved = await world.files("turn:1").save(download(pdf(10)));
      const id = saved.ok ? saved.entry.id : "";
      const key = [...world.backend.blobs.keys()].find((each) => world.backend.blobs.get(each)?.scope === "files") ?? "";
      const blob = key.split("/").at(-1) ?? "";
      // Sealed rightly under the piece's own id, but other bytes: only the record's digest tells them apart.
      world.backend.blobs.set(key, {
        scope: "files",
        envelope: world.keys.seal(
          fileBlobContext(blob),
          pdf(10).map((byte, at) => (at === 3 ? byte ^ 1 : byte)),
        ),
      });
      expect(await fetched(world, id)).toEqual({ code: "unavailable", parts: 1 });
      world.listed = false;
      expect(await world.files("turn:1").save(download(pdf(10)))).toEqual({ ok: false, why: "no_files" });
      // A command says there are no Files yet, never an outage to retry; a client frame keeps its code.
      const refused = await world
        .files("turn:1")
        .list({ limit: 5 })
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      expect(refused).toMatchObject({ error: { code: "not_allowed" } });
      expect(JSON.stringify((refused as { error: unknown }).error)).not.toMatch(/right now|try again|moment/iu);
      await world.desk.list(world.socket, { type: "files_list", requestId: "l-1" });
      expect(world.sent.at(-1)).toEqual({ type: "files_page", requestId: "l-1", files: [], code: "unavailable" });
    });
  });

  it("answers no read busy for a count: far past the old 30 a minute, usage and list reads all answer", async () => {
    await inWorld(async (world) => {
      for (let index = 0; index < 300; index++) {
        await world.desk.usage(world.socket, { type: "usage_get", requestId: `u-${index}` });
      }
      expect(world.sent.every((frame) => frame.type === "usage" && frame.code === undefined)).toBe(true);
      await world.desk.list(world.socket, { type: "files_list", requestId: "l-1" });
      expect(world.sent.at(-1)).toMatchObject({ type: "files_page", requestId: "l-1" });
      expect(world.sent.at(-1)).not.toHaveProperty("code", "busy");
    });
  });

  it("sends a record again as the same changeset after a lost answer, and goes on to the files after it", async () => {
    await inWorld(async (world) => {
      world.lose = 1;
      const first = await world.files("turn:1").save({ ...download(pdf(10), false), name: "first.pdf" });
      const firstId = first.ok ? first.entry.id : "";
      expect(world.rows.get(firstId)?.synced).toBe(false);
      const second = await world.files("turn:1").save({ ...download(pdf(20), false), name: "second.pdf" });
      const secondId = second.ok ? second.entry.id : "";
      world.desk.keysCame();
      await world.desk.list(world.socket, { type: "files_list", requestId: "l-1" });
      expect([firstId, secondId].map((id) => world.rows.get(id)?.synced)).toEqual([true, true]);
      // The first put went twice under one id; the backend answered the second as the first.
      expect(world.backend.changesetIds[2]).toBe(world.backend.changesetIds[0]);
      expect(world.backend.recordsOf(world.person).map((record) => record.version)).toEqual([1, 1]);
    });
  });

  it("deletes again as the same changeset after a lost answer", async () => {
    await inWorld(async (world) => {
      const saved = await world.files("turn:1").save(download(pdf(10)));
      const id = saved.ok ? saved.entry.id : "";
      world.lose = 1;
      await world.desk.remove(world.socket, { type: "file_delete", opId: "d-1", id });
      expect(world.sent.at(-1)).toEqual({ type: "files_result", opId: "d-1", outcome: "refused", code: "unavailable" });
      await world.desk.remove(world.socket, { type: "file_delete", opId: "d-2", id });
      expect(world.sent.at(-1)).toEqual({ type: "files_result", opId: "d-2", outcome: "done" });
      const ids = world.backend.changesetIds;
      expect(ids.at(-1)).toBe(ids.at(-2));
      expect(world.backend.recordsOf(world.person).find((record) => record.id === id)?.deleted).toBe(true);
      expect(fileBlobs(world.backend)).toBe(0);
    });
  });

  it("writes a move made before the backend took the record at the same version, and sends it as that version", async () => {
    await inWorld(async (world) => {
      world.backend.changesetRefusals.push({ status: 503, code: "unavailable" });
      const saved = await world.files("turn:1").save(download(pdf(10), false));
      const id = saved.ok ? saved.entry.id : "";
      expect(world.rows.get(id)).toMatchObject({ version: 1, synced: false });
      world.backend.changesetRefusals.push({ status: 503, code: "unavailable" });
      await world.files("turn:1").move(id, { name: "renamed.pdf" });
      expect(world.rows.get(id)).toMatchObject({ version: 1, synced: false });
      world.desk.keysCame();
      await world.desk.list(world.socket, { type: "files_list", requestId: "l-1" });
      expect(world.rows.get(id)?.synced).toBe(true);
      const kept = world.backend.recordsOf(world.person).find((record) => record.id === id);
      expect(kept?.version).toBe(1);
      expect(decodeFileRecord(world.keys.open(fileContext(id, 1), kept?.envelope ?? new Uint8Array()))?.name).toBe("renamed.pdf");
    });
  });

  it("deletes at the version after the backend's when a move was never taken, and counts a record the backend never had as gone", async () => {
    await inWorld(async (world) => {
      const saved = await world.files("turn:1").save(download(pdf(10)));
      const id = saved.ok ? saved.entry.id : "";
      world.backend.changesetRefusals.push({ status: 503, code: "unavailable" });
      await world.files("turn:1").move(id, { name: "moved.pdf" });
      expect(world.rows.get(id)).toMatchObject({ version: 2, synced: false });
      await world.desk.remove(world.socket, { type: "file_delete", opId: "d-1", id });
      expect(world.sent.at(-1)).toEqual({ type: "files_result", opId: "d-1", outcome: "done" });
      expect(world.backend.recordsOf(world.person).find((record) => record.id === id)).toMatchObject({ version: 2, deleted: true });
      expect(fileBlobs(world.backend)).toBe(0);
      // A file the backend never took at all.
      world.backend.changesetRefusals.push({ status: 503, code: "unavailable" });
      const never = await world.files("turn:1").save(download(pdf(10)));
      const neverId = never.ok ? never.entry.id : "";
      expect(world.rows.get(neverId)?.synced).toBe(false);
      await world.desk.remove(world.socket, { type: "file_delete", opId: "d-2", id: neverId });
      expect(world.sent.at(-1)).toEqual({ type: "files_result", opId: "d-2", outcome: "done" });
      expect(world.backend.recordsOf(world.person).find((record) => record.id === neverId)).toBeUndefined();
      expect(fileBlobs(world.backend)).toBe(0);
    });
  });

  it("leaves a record that doesn't open out of the list instead of failing it", async () => {
    await inWorld(async (world) => {
      const good = await world.files("turn:1").save({ ...download(pdf(10), false), name: "good.pdf" });
      const bad = await world.files("turn:1").save({ ...download(pdf(10), false), name: "bad.pdf" });
      const badId = bad.ok ? bad.entry.id : "";
      world.storage.sql.exec("UPDATE files SET sealed = ? WHERE id = ?", new Uint8Array(40).fill(7).buffer, badId);
      await world.desk.list(world.socket, { type: "files_list", requestId: "l-1" });
      const page = world.sent.at(-1);
      expect(page).toEqual({ type: "files_page", requestId: "l-1", files: [expect.objectContaining({ id: good.ok ? good.entry.id : "" })] });
      expect((await world.files("turn:2").list({ limit: 50 })).map((entry) => entry.name)).toEqual(["good.pdf"]);
      expect(world.logged).toContain('files.unreadable {"code":"open_failed"}');
    });
  });

  it("leaves no blob pending once a record names it, deletes stale pending ones and keeps a save in progress's", async () => {
    await inWorld(async (world) => {
      const saved = await world.files("turn:1").save(download(pdf(10)));
      expect(saved.ok).toBe(true);
      const count = () => Number(world.storage.sql.exec("SELECT count(*) AS n FROM file_orphans").one().n);
      expect(count()).toBe(0);
      world.rows.pending(["stalePendingBlob000000"], Date.now() - 11 * 60_000);
      world.rows.pending(["freshPendingBlob000000"], Date.now());
      world.desk.keysCame();
      await world.desk.list(world.socket, { type: "files_list", requestId: "l-1" });
      expect(world.storage.sql.exec("SELECT blob FROM file_orphans").toArray()).toEqual([{ blob: "freshPendingBlob000000" }]);
    });
  });

  it("deletes the orphans before it sends a record again, so a record the backend refuses leaves none counting", async () => {
    await inWorld(async (world) => {
      world.backend.changesetRefusals.push({ status: 503, code: "unavailable" }, { status: 503, code: "unavailable" });
      const saved = await world.files("turn:1").save(download(pdf(10), false));
      const id = saved.ok ? saved.entry.id : "";
      world.rows.orphaned(["orphanedBlob00000000000"], Date.now());
      world.desk.keysCame();
      await world.desk.list(world.socket, { type: "files_list", requestId: "l-1" });
      expect(world.storage.sql.exec("SELECT count(*) AS n FROM file_orphans").one().n).toBe(0);
      expect(world.rows.get(id)).toBeDefined();
    });
  });

  it("notes the blobs of a waiting file that is deleted, to be deleted when a key comes", async () => {
    await inWorld(async (world) => {
      world.granted = false;
      const saved = await world.files("run:1").save(download(pdf(10)));
      const id = saved.ok ? saved.entry.id : "";
      expect(world.rows.get(id)?.state).toBe("waiting");
      const blobs = world.rows.waitingBlobs(id).map((blob) => blob.blob);
      await world.desk.remove(world.socket, { type: "file_delete", opId: "d-1", id });
      expect(world.sent.at(-1)).toEqual({ type: "files_result", opId: "d-1", outcome: "done" });
      expect(world.storage.sql.exec("SELECT blob, pending FROM file_orphans ORDER BY blob").toArray()).toEqual(
        blobs.sort().map((blob) => ({ blob, pending: 0 })),
      );
      world.granted = true;
      world.desk.keysCame();
      await world.desk.list(world.socket, { type: "files_list", requestId: "l-1" });
      expect(world.storage.sql.exec("SELECT count(*) AS n FROM file_orphans").one().n).toBe(0);
    });
  });

  it("fits every page in a frame when the files are the longest allowed, and lists each file once", async () => {
    await inWorld(async (world) => {
      const ids = new Set<string>();
      for (let index = 0; index < 50; index++) {
        const saved = await world.files(`turn:${Math.floor(index / 10)}`).save(longest(index));
        expect(saved.ok).toBe(true);
        ids.add(saved.ok ? saved.entry.id : "");
      }
      const pages = await listed(world);
      expect(pages.length).toBeGreaterThan(1);
      for (const page of pages) {
        expect(new TextEncoder().encode(JSON.stringify(page)).length).toBeLessThan(MAX_FRAME_BYTES);
        expect(page.files.length).toBeLessThanOrEqual(MAX_FILES_PAGE);
      }
      expect(pages.flatMap((page) => page.files.map((file) => file.id))).toHaveLength(50);
      expect(new Set(pages.flatMap((page) => page.files.map((file) => file.id)))).toEqual(ids);
    });
  });

  it("opens only the rows of the page it lists", async () => {
    await inWorld(async (world) => {
      for (let index = 0; index < MAX_FILES_PAGE + 10; index++) {
        expect((await world.files(`turn:${index}`).save({ ...download(pdf(10), false), name: `f${index}.pdf` })).ok).toBe(true);
      }
      const opened = vi.spyOn(world.keys, "open");
      await world.desk.list(world.socket, { type: "files_list", requestId: "l-1" });
      const page = world.sent.at(-1);
      expect(page?.type === "files_page" ? [page.files.length, page.next === undefined] : page).toEqual([MAX_FILES_PAGE, false]);
      expect(opened.mock.calls.length).toBeLessThanOrEqual(MAX_FILES_PAGE + 1);
      opened.mockRestore();
    });
  });

  it("asks for one intent to read a file of three pieces, and one fetch at a time", async () => {
    await inWorld(async (world) => {
      const saved = await world.files("turn:1").save(download(pdf(2_500_000), false));
      const id = saved.ok ? saved.entry.id : "";
      world.counts.intents = 0;
      expect((await fetched(world, id)).bytes?.length).toBe(2_500_000);
      expect(world.counts.intents).toBe(1);
      world.sent.length = 0;
      await Promise.all([1, 2, 3].map((each) => world.desk.get(world.socket, { type: "file_get", requestId: `g-${each}`, id })));
      expect(world.sent.filter((frame) => frame.type === "file_body" && frame.part === frame.parts)).toHaveLength(3);
      expect(world.counts.mostReading).toBe(1);
    });
  });

  it("seals a save that waits at once when a key is held but no intent is", async () => {
    await inWorld(async (world) => {
      world.granted = false;
      const saved = await world.files("run:1").save(download(pdf(10)));
      expect(saved).toMatchObject({ ok: true, entry: { waiting: true } });
      const id = saved.ok ? saved.entry.id : "";
      expect(world.rows.get(id)).toMatchObject({ state: "waiting", authed: true });
      expect(world.rows.waitingBlobs(id).every((blob) => blob.authed)).toBe(true);
    });
  });

  it("counts a work's files before a save is made, so saves made together can't pass the cap, and gives a failed save's back", async () => {
    await inWorld(async (world) => {
      const saves = await Promise.all(
        Array.from({ length: MAX_WORK_FILES + 5 }, (_, index) => world.files("run:7").save({ ...download(pdf(10), false), name: `f${index}.pdf` })),
      );
      expect(saves.filter((saved) => saved.ok)).toHaveLength(MAX_WORK_FILES);
      expect(saves.filter((saved) => !saved.ok && saved.why === "task_cap")).toHaveLength(5);
      world.backend.blobQuota = 1;
      for (let index = 0; index < MAX_WORK_FILES + 2; index++) {
        expect(await world.files("run:8").save(download(pdf(10), false))).toEqual({ ok: false, why: "full" });
      }
      world.backend.blobQuota = undefined;
      expect((await world.files("run:8").save(download(pdf(10), false))).ok).toBe(true);
    });
  });

  it("keeps a work's reach and its caps in storage, so a new desk over it, after the object was evicted, still counts what the task kept", async () => {
    await inWorld(async (world) => {
      const mine = await world.files("turn:1").save({ ...download(pdf(10), false), name: "mine.pdf" });
      const kept: string[] = [];
      for (let index = 0; index < MAX_WORK_FILES - 1; index++) {
        const saved = await world.files("run:5", false).save({ ...download(pdf(10), false), name: `f${index}.pdf` });
        kept.push(saved.ok ? saved.entry.id : "");
      }
      const woke = new FilesDesk(world.host);
      const task = woke.filesFor({ key: "run:5", owners: () => false });
      expect(await task.list({ limit: 50 })).toHaveLength(MAX_WORK_FILES - 1);
      expect(await task.info(kept[0] ?? "")).toMatchObject({ id: kept[0] });
      const mineId = mine.ok ? mine.entry.id : "";
      expect(await task.info(mineId)).toBeUndefined();
      expect(await task.read(mineId, 0, 10)).toBeUndefined();
      // The caps count what was kept before: one more fits, the next does not.
      expect((await task.save({ ...download(pdf(10), false), name: "last.pdf" })).ok).toBe(true);
      expect(await task.save({ ...download(pdf(10), false), name: "over.pdf" })).toEqual({ ok: false, why: "task_cap" });
      // A work that ended owns nothing, and its caps are free for a key made again.
      woke.workEnded("run:5");
      expect(await task.list({ limit: 50 })).toEqual([]);
    });
  });

  it("says a work opens every file only when it is the person's own live turn", async () => {
    await inWorld(async (world) => {
      const desk = world.desk;
      let live = true;
      const turn = desk.filesFor({ key: "turn:1", owners: () => live, attached: () => live });
      expect(turn.reachesAll).toBe(true);
      // a task that may read what is sensitive owns the files it did not save, but never what was sent in a message (rule 774)
      expect(desk.filesFor({ key: "run:5", owners: () => true }).reachesAll).toBe(false);
      expect(desk.filesFor({ key: "run:6", owners: () => false }).reachesAll).toBe(false);
      // asked when read, as every list asks it: a turn that ended is no longer the person's
      live = false;
      expect(turn.reachesAll).toBe(false);
    });
  });

  it("counts a work's files and bytes from its rows, waiting ones too", async () => {
    await inWorld(
      async (world) => {
        await world.files("run:6", false).save(download(pdf(1000), false));
        await world.files("run:6", false).save({ ...download(pdf(2000), false), name: "two.pdf" });
        await world.files("turn:1").save({ ...download(pdf(5000), false), name: "other.pdf" });
        expect(world.rows.keptBy("run:6")).toEqual({ count: 2, bytes: 3000 });
        world.desk.workEnded("run:6");
        expect(world.rows.keptBy("run:6")).toEqual({ count: 0, bytes: 0 });
      },
      { granted: false },
    );
  });

  it("opens only the rows a task kept when it lists, finds by digest, reads or moves", async () => {
    await inWorld(async (world) => {
      for (let index = 0; index < 6; index++) {
        await world.files("turn:1").save({ ...download(pdf(10 + index), false), name: `person${index}.pdf` });
      }
      const mine = await world.files("run:3", false).save({ ...download(pdf(40)), name: "mine.pdf" });
      const open = vi.spyOn(world.keys, "open");
      const task = world.files("run:3", false);
      expect(await task.list({ limit: 50 })).toHaveLength(1);
      expect(await task.byDigest(mine.ok ? mine.entry.sha256 : new Uint8Array(), 40)).toMatchObject({ name: "mine.pdf" });
      expect(open).toHaveBeenCalledTimes(2);
    });
  });

  it("answers a task that did not keep a file the same as for an id that is not one, for read and move too", async () => {
    await inWorld(async (world) => {
      const theirs = await world.files("turn:1").save({ ...download(pdf(10)), name: "theirs.pdf" });
      const id = theirs.ok ? theirs.entry.id : "";
      const task = world.files("run:4", false);
      expect(await task.read(id, 0, 100)).toEqual(await task.read(`f${"B".repeat(21)}`, 0, 100));
      expect(await task.move(id, { name: "stolen.pdf" })).toBeUndefined();
      expect(await task.move(`f${"B".repeat(21)}`, { name: "stolen.pdf" })).toBeUndefined();
      expect(await task.open(id)).toBeUndefined();
      // The person's own work reads and moves it, and the task's attempt changed nothing.
      expect(await world.files("turn:2").read(id, 0, 100)).toEqual({ text: WORDS, total: [...WORDS].length });
      expect(await world.files("turn:2").move(id, { name: "renamed.pdf" })).toMatchObject({ name: "renamed.pdf" });
      expect(world.broadcast.filter((frame) => frame.type === "file").map((frame) => (frame.type === "file" ? frame.file.name : ""))).toEqual([
        "theirs.pdf",
        "renamed.pdf",
      ]);
    });
  });

  it("matches a query against a download's host, not its whole address", async () => {
    await inWorld(async (world) => {
      const files = world.files("turn:1");
      await files.save({ ...download(pdf(10), false), name: "a.pdf", source: { kind: "download", origin: "https://tax.example/secret-path?token=zebra" } });
      expect(await files.list({ query: "tax.example", limit: 10 })).toHaveLength(1);
      expect(await files.list({ query: "zebra", limit: 10 })).toHaveLength(0);
      expect(await files.list({ query: "secret-path", limit: 10 })).toHaveLength(0);
      expect(await files.list({ query: "https", limit: 10 })).toHaveLength(0);
    });
  });

  it("saves over one piece one at a time, and small ones together", async () => {
    await inWorld(async (world) => {
      let puts = 0;
      let most = 0;
      const put = world.host.backend.putBlob.bind(world.host.backend);
      vi.spyOn(world.host.backend, "putBlob").mockImplementation(async (intent, id, envelope) => {
        puts += 1;
        most = Math.max(most, puts);
        try {
          await new Promise((resolve) => setTimeout(resolve, 5));
          return await put(intent, id, envelope);
        } finally {
          puts -= 1;
        }
      });
      const big = await Promise.all(
        [1, 2, 3].map((index) => world.files(`run:b${index}`).save({ ...download(pdf(1_048_577 + index), false), name: `big${index}.pdf` })),
      );
      expect(big.every((saved) => saved.ok)).toBe(true);
      // Each big file is two pieces, put one after the other; one file at a time keeps it at one blob in flight.
      expect(most).toBe(1);
      most = 0;
      await Promise.all([1, 2, 3].map((index) => world.files(`run:s${index}`).save({ ...download(pdf(10), false), name: `small${index}.pdf` })));
      expect(most).toBeGreaterThan(1);
    });
  });

  describe("a browser's reads", () => {
    /** A second desk over the same rows, the way the Sylo makes one: a browser is told apart by its socket, and its intent is asked for by it. */
    async function browserDesk(
      world: World,
      host: Partial<FilesDeskHost>,
    ): Promise<{ readonly desk: FilesDesk; readonly browser: WebSocket; readonly used: LiveIntent[] }> {
      const used: LiveIntent[] = [];
      const backend: FileBackend = {
        ...world.host.backend,
        getBlob: (intent, id) => {
          used.push(intent);
          return world.host.backend.getBlob(intent, id);
        },
      };
      return { desk: new FilesDesk({ ...world.host, backend, ...host }), browser: {} as WebSocket, used };
    }

    it("run under the intent the host names for the browser, and never ask for a device's", async () => {
      await inWorld(async (world) => {
        const saved = await world.files("turn:1").save(download(pdf(10), false));
        const id = saved.ok ? saved.entry.id : "";
        const own = await world.host.intent();
        expect(own).toBeDefined();
        const { desk, browser, used } = await browserDesk(world, { intent: async (socket) => (socket === undefined ? undefined : own) });
        world.counts.intents = 0;
        world.sent.length = 0;
        await desk.get(browser, { type: "file_get", requestId: "g-1", id });
        expect(world.sent.some((frame) => frame.type === "file_body" && frame.code === undefined)).toBe(true);
        expect(used.length).toBeGreaterThan(0);
        expect(used.every((intent) => intent === own)).toBe(true);
        expect(world.counts.intents).toBe(0);
      });
    });

    it("are answered no_keys when the grant ended while the read waited, and read nothing", async () => {
      await inWorld(async (world) => {
        const saved = await world.files("turn:1").save(download(pdf(10), false));
        const id = saved.ok ? saved.entry.id : "";
        const own = await world.host.intent();
        let live = true;
        // The grant ends while the intent is being asked for, as it does when a read waited behind others.
        const { desk, browser, used } = await browserDesk(world, {
          mayRead: () => live,
          intent: async () => {
            live = false;
            return own;
          },
        });
        world.sent.length = 0;
        await desk.get(browser, { type: "file_get", requestId: "g-1", id });
        expect(world.sent.at(-1)).toMatchObject({ type: "file_body", code: "no_keys" });
        expect(used).toEqual([]);
        world.sent.length = 0;
        await desk.usage(browser, { type: "usage_get", requestId: "u-1" });
        expect(world.sent.at(-1)).toMatchObject({ type: "usage", code: "no_keys" });
      });
    });

    it("are answered no_keys when the grant ended while a settle ran, and ask no device for anything", async () => {
      await inWorld(async (world) => {
        const saved = await world.files("turn:1").save(download(pdf(10), false));
        const id = saved.ok ? saved.entry.id : "";
        const own = await world.host.intent();
        const checks = { n: 0 };
        // Live when the read starts, ended by the time the settle it waited behind is done.
        const { desk, browser, used } = await browserDesk(world, {
          mayRead: () => {
            checks.n += 1;
            return checks.n === 1;
          },
          intent: async () => own,
        });
        world.counts.intents = 0;
        world.sent.length = 0;
        await desk.get(browser, { type: "file_get", requestId: "g-1", id });
        expect(world.sent.at(-1)).toMatchObject({ type: "file_body", code: "no_keys" });
        expect(used).toEqual([]);
        expect(world.counts.intents).toBe(0);
      });
    });
  });

  it("sends a browser's connection each file kept and each file gone, as it does a device's", () => {
    const ref = {
      id: `f${"A".repeat(21)}`,
      name: "a.pdf",
      media: "application/pdf",
      size: 1,
      sha256: "A".repeat(43),
      source: { kind: "device" },
      at: "2026-10-22T09:00:00.000Z",
      waiting: false,
      words: false,
    } as const;
    for (const frame of [
      { type: "file", file: ref },
      { type: "file_gone", id: ref.id },
    ] as const) {
      expect(reachesRole(frame, "client")).toBe(true);
      expect(reachesRole(frame, "companion")).toBe(true);
    }
    expect(reachesRole({ type: "usage", requestId: "u-1", code: "busy" }, "companion")).toBe(true);
  });
});

/** A picture the media says is one; its bytes are any. */
function picture(size: number): FileSave {
  return { bytes: pdf(size), name: "holiday.png", media: "image/png", source: { kind: "device" } };
}

type Usage = Extract<ServerFrame, { type: "usage" }> & { readonly used: number };

async function lookUsage(world: World, desk: FilesDesk = world.desk): Promise<Usage> {
  await desk.usage(world.socket, { type: "usage_get", requestId: `u-${world.sent.length}` });
  const frame = world.sent.at(-1);
  if (frame?.type !== "usage" || frame.parts === undefined || frame.used === undefined) {
    throw new Error(`no usage: ${JSON.stringify(frame)}`);
  }
  return { ...frame, used: frame.used };
}

/** Saves a picture with its thumbnail, so the file has a record and two blobs at the backend; answers its id. */
async function pictureWithThumb(world: World, index: number): Promise<string> {
  const saved = await world.files(`turn:${index}`).save(picture(10_000 + index));
  const id = saved.ok ? saved.entry.id : "";
  const row = world.rows.get(id);
  const record = row === undefined ? undefined : decodeFileRecord(world.keys.open(fileContext(id, row.version), row.sealed));
  const put = { id, of: record?.sha256 ?? "", r: 1, mime: "image/webp" as const, w: 100, h: 100, bytes: new Uint8Array(4000) };
  expect(await world.desk.putThumb(world.socket, put)).toBe("done");
  return id;
}

/** A desk that counts what only the object holds, the documents and pictures it keeps, as the real object does (`localBytes`). */
function deskWithDocuments(world: World): FilesDesk {
  const held = () => (world.storage.sql.exec("SELECT coalesce(sum(bytes), 0) AS b FROM artifacts").one() as { b: number }).b;
  return new FilesDesk({ ...world.host, localBytes: held });
}

const partsSum = (usage: Usage) => (usage.parts ?? []).reduce((total, part) => total + part.bytes, 0);
const bytesOf = (usage: Usage, name: (typeof DRIVE_CLASSES)[number]) => usage.parts?.find((part) => part.class === name)?.bytes;

/** A record the backend holds as the person's, of a size, so a part read from the backend's count of a kind has something to read. */
function holdRecord(world: World, scope: string, kind: string, id: string, size: number): void {
  world.backend.records.set(`${encodeBase64url(world.person.account)}/${scope}/${kind}/${id}`, {
    scope,
    kind,
    id,
    version: 1,
    envelope: new Uint8Array(size),
    at: Date.now(),
  });
}

describe("the Drive's usage", () => {
  it("splits what is counted into the five parts of the bar, which always add up to it, each file, picture and memory in its own", async () => {
    await inWorld(async (world) => {
      const empty = await lookUsage(world);
      expect(empty.parts?.map((part) => part.class)).toEqual([...DRIVE_CLASSES]);
      expect(partsSum(empty)).toBe(empty.used);
      const file = pdf(3000);
      const photo = picture(5000);
      await world.files("turn:1").save(download(file, false));
      await world.files("turn:1").save(photo);
      holdRecord(world, "core", "note", "n1", 700);
      holdRecord(world, "core", "journal-entry", "j1", 300);
      holdRecord(world, "conversation", "message", "m1", 900);
      const usage = await lookUsage(world);
      expect(partsSum(usage)).toBe(usage.used);
      expect(bytesOf(usage, "files")).toBe(file.length);
      expect(bytesOf(usage, "photos")).toBe(photo.bytes.length);
      expect(bytesOf(usage, "memory")).toBe(1000);
      expect(bytesOf(usage, "apps")).toBe(0);
      // What no part claims is Other: the conversation's record and the envelopes round what was kept.
      expect(bytesOf(usage, "other")).toBe(usage.used - file.length - photo.bytes.length - 1000);
      expect(bytesOf(usage, "other") ?? 0).toBeGreaterThanOrEqual(900);
    });
  });

  it("takes a delete out of its part at once, and a picture and a file are told apart by what they are", async () => {
    await inWorld(async (world) => {
      const kept = await world.files("turn:1").save(picture(4000));
      await world.files("turn:1").save(download(pdf(2000), false));
      const before = await lookUsage(world);
      expect(bytesOf(before, "photos")).toBe(4000);
      const id = kept.ok ? kept.entry.id : "";
      await world.desk.remove(world.socket, { type: "file_delete", opId: "d-1", id });
      const after = await lookUsage(world);
      expect(bytesOf(after, "photos")).toBe(0);
      expect(bytesOf(after, "files")).toBe(2000);
      expect(partsSum(after)).toBe(after.used);
      expect(after.used).toBeLessThan(before.used);
    });
  });

  it("counts a file once through a lost answer and the resend of its record", async () => {
    await inWorld(async (world) => {
      world.lose = 1;
      await world.files("run:1").save(download(pdf(2500), false));
      world.desk.keysCame();
      await new Promise((resolve) => setTimeout(resolve, 50));
      const usage = await lookUsage(world);
      expect(bytesOf(usage, "files")).toBe(2500);
      expect(partsSum(usage)).toBe(usage.used);
    });
  });

  it("reads a file kept before the bar once, with a key, and counts it as Files until then", async () => {
    await inWorld(async (world) => {
      await world.files("turn:1").save(picture(4000));
      world.storage.sql.exec("UPDATE files SET class = NULL");
      expect(world.rows.drive.fileBytes()).toEqual({ files: 4000, photos: 0 });
      const usage = await lookUsage(world);
      expect(bytesOf(usage, "photos")).toBe(4000);
      expect(world.rows.drive.fileBytes()).toEqual({ files: 0, photos: 4000 });
    });
  });

  it("counts a document and its picture in the object's own storage, a picture as Photos and video, and no more once they are gone", async () => {
    await inWorld(async (world) => {
      world.storage.sql.exec(
        "INSERT INTO artifacts (id, at, changed, version, state, kept, bytes, record, rev, sealed, picture) VALUES ('a1', 1, 1, 1, 'ready', 0, 800, 'r1', 1, X'00', 1), ('a2', 1, 1, 1, 'ready', 0, 500, 'r2', 1, X'00', 0), ('a3', 1, 1, 1, 'ready', 0, 100, 'r3', 1, X'00', NULL)",
      );
      world.storage.sql.exec(
        "INSERT INTO artifact_thumbs (id, made_of, r, kind, bytes, record, rev, sealed) VALUES ('a1', '1', 1, 'image', 50, 't1', 1, X'00')",
      );
      const desk = new FilesDesk({ ...world.host, localBytes: () => 1450 });
      const usage = await lookUsage(world, desk);
      expect(bytesOf(usage, "photos")).toBe(850);
      expect(bytesOf(usage, "files")).toBe(600);
      expect(partsSum(usage)).toBe(usage.used);
      world.storage.sql.exec("DELETE FROM artifacts");
      expect(world.rows.drive.documentBytes()).toEqual({ files: 0, photos: 0 });
    });
  });

  describe("apps", () => {
    it("counts the files an app's task kept as that app's, in the Apps part and in no other, one line for each app, from the rows of the files themselves", async () => {
      await inWorld(async (world) => {
        const mine = await world.files("turn:1").save(download(pdf(1000), false));
        await world.files("run:1", true, "price-watch").save(download(pdf(4000), false));
        await world.files("run:1", true, "price-watch").save(picture(2500));
        await world.files("run:2", true, "notes-plus").save(download(pdf(1500), false));
        const usage = await lookUsage(world);
        expect(usage.apps).toEqual([
          { app: "price-watch", files: 6500, data: 0, count: 2 },
          { app: "notes-plus", files: 1500, data: 0, count: 1 },
        ]);
        expect(bytesOf(usage, "apps")).toBe(8000);
        // The person's own file is Files; an app's picture is the app's, not Photos and video, so no byte is counted twice.
        expect(bytesOf(usage, "files")).toBe(1000);
        expect(bytesOf(usage, "photos")).toBe(0);
        expect(partsSum(usage)).toBe(usage.used);
        expect(mine.ok).toBe(true);
      });
    });

    it("takes the app from the source of the run that kept the file: a Hub app's call names one, nothing else does", async () => {
      expect(runOf("7", { app: "a-price-watch", by: "app", action: "watch" })).toMatchObject({ key: "run:7", runId: "7", app: "price-watch" });
      for (const source of [
        undefined,
        { app: "chat", by: "person" } as const,
        { app: "remote", by: "app" } as const,
        { app: "a-Not_An_App", by: "app" } as const,
      ]) {
        expect(runOf("7", source).app).toBeUndefined();
      }
      await inWorld(async (world) => {
        const work = (id: string, app: string | undefined) =>
          world.desk.filesFor(runOf(id, app === undefined ? undefined : { app: `a-${app}`, by: "app", action: "watch" }));
        await work("1", "price-watch").save(download(pdf(4000), false));
        await work("2", undefined).save(download(pdf(700), false));
        const usage = await lookUsage(world);
        expect(usage.apps).toEqual([{ app: "price-watch", files: 4000, data: 0, count: 1 }]);
        expect(bytesOf(usage, "apps")).toBe(4000);
        expect(bytesOf(usage, "files")).toBe(700);
      });
    });

    it("counts the documents and pictures an app's task made as that app's too, with their thumbnails, in the Apps part and in no other, and a chat's own as the person's", async () => {
      await inWorld(async (world) => {
        const work = (key: string, app?: string) => ({
          key,
          runId: key.slice(4),
          thread: () => undefined,
          owners: () => false,
          outside: () => false,
          ...(app === undefined ? {} : { app }),
        });
        await world.documents.documentsFor(work("run:1", "price-watch")).write({ title: "Prices", text: "x".repeat(900), append: false, more: false });
        await world.documents.addPicture(work("run:1", "price-watch"), { title: "Chart", webp: new Uint8Array(3000), width: 10, height: 10 });
        await world.documents.addPicture(work("run:2", "notes-plus"), { title: "Cover", webp: new Uint8Array(1200), width: 10, height: 10 });
        await world.files("run:1", true, "price-watch").save(download(pdf(4000), false));
        // The person's own document and picture, and a task no app started.
        await world.documents.documentsFor(work("run:3")).write({ title: "Mine", text: "y".repeat(500), append: false, more: false });
        await world.documents.addPicture(work("run:3"), { title: "Mine too", webp: new Uint8Array(700), width: 10, height: 10 });
        const usage = await lookUsage(world, deskWithDocuments(world));
        const [watch, notes] = usage.apps ?? [];
        expect(watch?.app).toBe("price-watch");
        expect(watch?.count).toBe(3);
        expect(watch?.files).toBeGreaterThan(4000 + 3000 + 900);
        expect(notes).toMatchObject({ app: "notes-plus", count: 1 });
        expect(notes?.files).toBeGreaterThanOrEqual(1200);
        expect(bytesOf(usage, "apps")).toBe((watch?.files ?? 0) + (notes?.files ?? 0));
        // Nothing of an app's is also Files or Photos; what is left of them is the person's own.
        expect(bytesOf(usage, "photos")).toBeGreaterThanOrEqual(700);
        expect(bytesOf(usage, "photos")).toBeLessThan(1200);
        expect(bytesOf(usage, "files")).toBeGreaterThanOrEqual(500);
        expect(bytesOf(usage, "files")).toBeLessThan(900);
        expect(partsSum(usage)).toBe(usage.used);
      });
    });

    it("takes the app from one work object for every kind of storage: the object a run is kept under names it once, and the files and the documents desks are both handed that object", async () => {
      await inWorld(async (world) => {
        const source = { app: "a-price-watch", by: "app", action: "watch" } as const;
        const run = runOf("9", source, () => false);
        expect(run.app).toBe("price-watch");
        expect(driveAppOf(source)).toBe(run.app);
        await world.desk.filesFor(run).save(download(pdf(1000), false));
        await world.documents.documentsFor(run).write({ title: "Note", text: "z".repeat(300), append: false, more: false });
        const usage = await lookUsage(world, deskWithDocuments(world));
        expect(usage.apps).toEqual([{ app: "price-watch", files: expect.any(Number), data: 0, count: 2 }]);
        expect(usage.apps?.[0]?.files).toBe(1300);
        // The same object for a run no app started names none, for either desk.
        const mine = runOf("10", { app: "chat", by: "person" }, () => false);
        expect(mine.app).toBeUndefined();
        await world.desk.filesFor(mine).save(download(pdf(500), false));
        await world.documents.documentsFor(mine).write({ title: "Mine", text: "y".repeat(100), append: false, more: false });
        expect((await lookUsage(world, deskWithDocuments(world))).apps).toEqual(usage.apps);
      });
    });

    it("keeps no counter for documents either: deleting an app's picture takes it out of the app's line at once", async () => {
      await inWorld(async (world) => {
        const work = { key: "run:1", runId: "1", thread: () => undefined, owners: () => false, outside: () => false, app: "price-watch" };
        const first = await world.documents.addPicture(work, { title: "A", webp: new Uint8Array(2000), width: 10, height: 10 });
        await world.documents.addPicture(work, { title: "B", webp: new Uint8Array(500), width: 10, height: 10 });
        expect((await lookUsage(world, deskWithDocuments(world))).apps).toEqual([{ app: "price-watch", files: expect.any(Number), data: 0, count: 2 }]);
        world.storage.sql.exec("DELETE FROM artifacts WHERE id = ?", first.id);
        const usage = await lookUsage(world, deskWithDocuments(world));
        expect(usage.apps).toEqual([{ app: "price-watch", files: expect.any(Number), data: 0, count: 1 }]);
        expect(usage.apps?.[0]?.files).toBeLessThan(1500);
      });
    });

    it("keeps no counter: deleting an app's file takes it out of the app's line at once, a retry that saves again adds only the new file, and an app with nothing left has no line", async () => {
      await inWorld(async (world) => {
        const first = await world.files("run:1", true, "price-watch").save(download(pdf(4000), false));
        const second = await world.files("run:1", true, "price-watch").save(download(pdf(900), false));
        expect((await lookUsage(world)).apps).toEqual([{ app: "price-watch", files: 4900, data: 0, count: 2 }]);
        await world.desk.remove(world.socket, { type: "file_delete", opId: "d-1", id: first.ok ? first.entry.id : "" });
        expect((await lookUsage(world)).apps).toEqual([{ app: "price-watch", files: 900, data: 0, count: 1 }]);
        await world.desk.remove(world.socket, { type: "file_delete", opId: "d-2", id: second.ok ? second.entry.id : "" });
        const usage = await lookUsage(world);
        expect(usage.apps).toEqual([]);
        expect(bytesOf(usage, "apps")).toBe(0);
      });
    });

    it("counts an app's file kept while a key was away once it is stored, as it did while it waited", async () => {
      await inWorld(
        async (world) => {
          await world.files("run:1", true, "price-watch").save(download(pdf(3000), false));
          expect(world.rows.drive.appRows()).toEqual([{ app: "price-watch", files: 3000, data: 0, count: 1 }]);
          await world.grant();
          await world.desk.list(world.socket, { type: "files_list", requestId: "l-1" });
          expect(world.rows.drive.appRows()).toEqual([{ app: "price-watch", files: 3000, data: 0, count: 1 }]);
          expect(world.rows.all().every((row) => row.state === "stored")).toBe(true);
        },
        { granted: false },
      );
    });

    it("cuts an app part past what is counted, so the five still add up", async () => {
      await inWorld(async (world) => {
        await world.files("run:1", true, "price-watch").save(download(pdf(3000), false));
        world.storage.sql.exec("UPDATE files SET bytes = 10000000");
        const usage = await lookUsage(world);
        expect(partsSum(usage)).toBe(usage.used);
        expect(bytesOf(usage, "apps")).toBe(usage.used);
      });
    });
  });

  describe("tasks", () => {
    it("tells what the tasks and chats kept on each day as one line for the day, from the files still kept, and keeps telling it after the task ends", async () => {
      // One read of the clock for the whole test: the files are kept on the day it asks about, whenever it runs.
      vi.useFakeTimers({ toFake: ["Date"] });
      await inWorld(async (world) => {
        await world.files("run:7").save({ ...download(pdf(1000), false), name: "a.pdf" });
        const second = await world.files("run:7").save({ ...download(pdf(2000), false), name: "b.pdf" });
        await world.files("run:7").save({ ...download(pdf(3000), false), name: "c.pdf" });
        await world.files("turn:2").save({ ...download(pdf(500), false), name: "d.pdf" });
        world.desk.workEnded("run:7");
        // A task and a chat on one day are one line for it (commands spec, rule 235).
        expect(world.rows.drive.taskLines(Date.now()).map((line) => [line.count, line.bytes])).toEqual([[4, 6500]]);
        await world.desk.remove(world.socket, { type: "file_delete", opId: "d-1", id: second.ok ? second.entry.id : "" });
        expect(world.rows.drive.taskLines(Date.now()).map((line) => [line.count, line.bytes])).toEqual([[3, 4500]]);
        const told = await world.desk.driveUsage();
        expect(told.tasks).toHaveLength(1);
        expect(told.tasks.reduce((total, task) => total + task.bytes, 0)).toBe(4500);
        expect(told.tasks.map((task) => task.day)).toEqual([new Date().toISOString().slice(0, 10)]);
      }).finally(() => vi.useRealTimers());
    });

    it("tells each day once when files were kept on several days, newest first", async () => {
      await inWorld(async (world) => {
        const clock = { at: Date.UTC(2026, 10, 3, 12) };
        const kept = async (key: string, size: number) => {
          await world.files(key).save(download(pdf(size), false));
        };
        await kept("run:1", 100);
        await kept("turn:1", 200);
        world.storage.sql.exec("UPDATE files SET at = ?", clock.at);
        await kept("run:2", 400);
        await kept("run:3", 800);
        world.storage.sql.exec("UPDATE files SET at = ? WHERE at != ?", clock.at + 86_400_000, clock.at);
        const lines = world.rows.drive.taskLines(clock.at + 86_400_000);
        expect(lines).toEqual([
          { day: "2026-11-04", count: 2, bytes: 1200 },
          { day: "2026-11-03", count: 2, bytes: 300 },
        ]);
      });
    });

    it("forgets which task kept a file after the days a task's line is kept, and keeps the file", async () => {
      await inWorld(async (world) => {
        await world.files("run:7").save(download(pdf(1000), false));
        const later = Date.now() + 15 * 86_400_000;
        world.rows.drive.forgetOldTasks(later);
        expect(world.rows.drive.taskLines(later)).toEqual([]);
        expect(world.rows.drive.fileBytes().files).toBe(1000);
      });
    });
  });

  describe("what the team is told", () => {
    it("keeps no per-day numbers and logs none: no day's sizes by class or app leave the object, and nothing is kept to log them from", async () => {
      await inWorld(async (world) => {
        const clock = { at: Date.UTC(2026, 10, 5, 12) };
        const saved = await world.files("turn:1").save({ ...download(pdf(3 * 1024 * 1024), true), name: "Secret Tax Return.pdf" });
        await world.files("run:1", true, "price-watch").save(download(pdf(2 * 1024 * 1024), false));
        for (const day of [0, 1, 2]) {
          clock.at += day * 86_400_000;
          await lookUsage(world, new FilesDesk({ ...world.host, now: () => clock.at, localBytes: () => 3 * 1024 * 1024 }));
        }
        expect(world.logged.filter((line) => line.startsWith("drive."))).toEqual([]);
        const tables = world.storage.sql
          .exec("SELECT name FROM sqlite_master WHERE type = 'table'")
          .toArray()
          .map((row) => String(row.name));
        expect(tables.filter((name) => name.startsWith("drive_"))).toEqual([]);
        const text = world.logged.join("\n");
        for (const nameless of ["Secret", "Tax", "price-watch", "turn:1", saved.ok ? saved.entry.id : "x", "run:"]) {
          expect(text).not.toContain(nameless);
        }
      });
    });
  });

  describe("deletions", () => {
    it("adds up after the backend has kept its tombstones for good: the room they take is Other, and nothing is told of it, however many files were deleted", async () => {
      await inWorld(async (world) => {
        const ids: string[] = [];
        for (let index = 0; index < 12; index += 1) {
          ids.push(await pictureWithThumb(world, index));
        }
        for (const [index, id] of ids.entries()) {
          await world.desk.remove(world.socket, { type: "file_delete", opId: `d-${index}`, id });
        }
        // The backend still counts what it keeps for good: a tombstone for every blob and every record, which no row explains.
        const accountPrefix = `${encodeBase64url(world.person.account)}/`;
        const tombstoned = [...world.backend.tombstones.keys()].filter((key) => key.startsWith(accountPrefix));
        expect(tombstoned.length).toBeGreaterThanOrEqual(ids.length * 2);
        expect(world.backend.recordsOf(world.person).filter((record) => record.deleted === true)).toHaveLength(ids.length);
        // A heavy clean-up: a few thousand more deletions leave their tombstones, past the 1 MiB a check of the backend's count against the rows would allow.
        for (let index = 0; index < 5000; index += 1) {
          world.backend.tombstones.set(`${accountPrefix}old-${index}`, { scope: "files", bytes: 256 });
        }
        const gone = await lookUsage(world);
        await lookUsage(world);
        expect(world.backend.blobs.size).toBe(0);
        expect(world.rows.drive.fileBytes()).toEqual({ files: 0, photos: 0 });
        expect(bytesOf(gone, "files")).toBe(0);
        expect(bytesOf(gone, "photos")).toBe(0);
        expect(gone.used).toBeGreaterThan(0);
        expect(bytesOf(gone, "other")).toBe(gone.used);
        expect(partsSum(gone)).toBe(gone.used);
        expect(world.logged.filter((line) => line.startsWith("drive."))).toEqual([]);
      });
    });

    it("looks the same at a Drive whose rows were written before the Drive's bar: nothing waits on a row to say what it holds, and nothing is told", async () => {
      await inWorld(async (world) => {
        await world.files("turn:1").save(download(pdf(2000), true));
        await world.files("turn:2").save(picture(3000));
        world.storage.sql.exec("UPDATE files SET class = NULL, run = NULL, app = NULL");
        const usage = await lookUsage(world);
        expect(bytesOf(usage, "files")).toBe(2000);
        expect(bytesOf(usage, "photos")).toBe(3000);
        expect(partsSum(usage)).toBe(usage.used);
        expect(world.logged.filter((line) => line.startsWith("drive."))).toEqual([]);
      });
    });
  });

  describe("the room a paid-for save asks for", () => {
    it("asks only for what is used and the limit: it neither reads old rows for their class nor forgets old tasks, which a look at the storage does", async () => {
      await inWorld(async (world) => {
        await world.files("turn:1").save(picture(4000));
        world.storage.sql.exec("UPDATE files SET class = NULL");
        await world.files("turn:1").save(download(pdf(1000), false));
        expect(world.storage.sql.exec("SELECT count(*) AS n FROM files WHERE class IS NULL").one()).toEqual({ n: 1 });
        const later = Date.now() + 20 * 86_400_000;
        const desk = new FilesDesk({ ...world.host, now: () => later });
        expect(await desk.filesFor({ key: "turn:2", owners: () => true }).room(900, 0)).toBe("ok");
        expect(world.storage.sql.exec("SELECT count(*) AS n FROM files WHERE class IS NULL").one()).toEqual({ n: 1 });
        expect(world.storage.sql.exec("SELECT count(*) AS n FROM files WHERE run IS NOT NULL").one()).toEqual({ n: 2 });
        await lookUsage(world);
        expect(world.storage.sql.exec("SELECT count(*) AS n FROM files WHERE class IS NULL").one()).toEqual({ n: 0 });
        await lookUsage(world, desk);
        expect(world.storage.sql.exec("SELECT count(*) AS n FROM files WHERE run IS NOT NULL").one()).toEqual({ n: 0 });
      });
    });
  });

  it("answers a work's `sylo files usage` from the same count, and keeps every name out of the object's clear storage", async () => {
    await inWorld(async (world) => {
      await world.files("turn:1").save({ ...download(pdf(2000), true), name: "private-name.pdf" });
      const told = await world.files("turn:1").usage?.();
      expect(told?.parts.map((part) => part.class)).toEqual([...DRIVE_CLASSES]);
      expect(told?.parts.reduce((total, part) => total + part.bytes, 0)).toBe(told?.used);
      expect(dump(world.storage)).not.toContain("private-name");
    });
  });
});

describe("a Hub app's own files in the person's Files", () => {
  it("keeps them under the app's own work key with the app's caps, not a task's, and lists them to the Drive and to no work of the person's", async () => {
    await inWorld(async (world) => {
      const store = world.desk.filesForApp("price-watch");
      // A task is held to MAX_WORK_FILES; an app's folder is not.
      for (let index = 0; index <= MAX_WORK_FILES; index++) {
        expect(await store.put(encoder.encode(`file ${index}`), `f${index}.txt`, "text/plain")).toMatchObject({ ok: true });
      }
      expect(world.rows.keptBy("app:price-watch").count).toBe(MAX_WORK_FILES + 1);
      expect(await world.files("run:task", false).save(download(pdf(10), false))).toMatchObject({ ok: true });
      const kept = world.rows.ownedBy("app:price-watch");
      expect(kept.every((row) => row.work === "app:price-watch")).toBe(true);
      const usage = await lookUsage(world);
      expect(usage.apps?.find((line) => line.app === "price-watch")).toMatchObject({
        files: kept.reduce((sum, row) => sum + row.bytes, 0),
        count: MAX_WORK_FILES + 1,
      });
      // The Drive's own list shows them, as it shows a task's; no work of the person's does.
      const page = await listed(world);
      expect(page.flatMap((each) => each.files).filter((file) => file.name.startsWith("f")).length).toBe(MAX_WORK_FILES + 1);
      expect(await world.files("turn:person", true).list({ limit: 100 })).toHaveLength(1);
      // They are read only from the person's side: only Clear and Remove delete them.
      const first = kept[0]?.id ?? "";
      await world.desk.remove(world.socket, { type: "file_delete", opId: "d-app", id: first });
      expect(world.rows.get(first)).toBeDefined();
    });
  });

  it("file_delete of an app's own file is not_found and the file stays", async () => {
    await inWorld(async (world) => {
      const store = world.desk.filesForApp("price-watch");
      const put = await store.put(encoder.encode("one"), "one.txt", "text/plain");
      const id = put.ok ? put.file.id : "";
      const mine = await world.files("turn:person", true).save(download(pdf(100), false));
      world.sent.length = 0;
      await world.desk.remove(world.socket, { type: "file_delete", opId: "d-1", id });
      expect(world.sent.at(-1)).toEqual({ type: "files_result", opId: "d-1", outcome: "refused", code: "not_found" });
      expect(world.rows.get(id)).toBeDefined();
      // A person's own file still goes.
      await world.desk.remove(world.socket, { type: "file_delete", opId: "d-2", id: mine.ok ? mine.entry.id : "" });
      expect(world.sent.at(-1)).toEqual({ type: "files_result", opId: "d-2", outcome: "done" });
      expect(world.rows.get(mine.ok ? mine.entry.id : "")).toBeUndefined();
    });
  });

  it("keep moves the rows to the person: no put, Files grows, the app's line drops, from_app is the app", async () => {
    await inWorld(async (world) => {
      const store = world.desk.filesForApp("price-watch");
      const one = await store.put(encoder.encode("one"), "one.txt", "text/plain");
      const two = await store.put(pdf(2000), "two.pdf", "application/pdf");
      const ids = [one, two].map((each) => (each.ok ? each.file.id : ""));
      const before = await lookUsage(world);
      expect(before.apps?.find((line) => line.app === "price-watch")).toMatchObject({ count: 2 });
      const puts = world.backend.blobs.size;
      world.broadcast.length = 0;
      expect(await store.keep()).toBe(2);
      // No bytes were sent or copied.
      expect(world.backend.blobs.size).toBe(puts);
      for (const id of ids) {
        const row = world.rows.get(id);
        expect(row).toMatchObject({ work: undefined, app: undefined, fromApp: "price-watch" });
      }
      expect(world.rows.ownedBy("app:price-watch")).toEqual([]);
      expect(world.desk.appsWithFiles()).toEqual([]);
      const after = await lookUsage(world);
      expect(after.apps?.find((line) => line.app === "price-watch")).toBeUndefined();
      expect(bytesOf(after, "files") ?? 0).toBeGreaterThan(bytesOf(before, "files") ?? 0);
      expect(after.used).toBe(before.used);
      // A device is told each file is the person's now, with whose it came from.
      const told = world.broadcast.flatMap((frame) => (frame.type === "file" ? [frame.file] : []));
      expect(told.map((file) => file.fromApp)).toEqual(["price-watch", "price-watch"]);
      expect(told.every((file) => file.appFolder === undefined && file.app === undefined)).toBe(true);
      // They are the person's to delete now.
      world.sent.length = 0;
      await world.desk.remove(world.socket, { type: "file_delete", opId: "d-kept", id: ids[0] ?? "" });
      expect(world.sent.at(-1)).toEqual({ type: "files_result", opId: "d-kept", outcome: "done" });
    });
  });

  it("lists an app's own file with its app and appFolder, and a kept or copied one with fromApp", async () => {
    await inWorld(async (world) => {
      const store = world.desk.filesForApp("price-watch");
      const put = await store.put(encoder.encode("hello"), "hello.txt", "text/plain");
      const id = put.ok ? put.file.id : "";
      const listing = async () => (await listed(world)).flatMap((page) => page.files);
      expect((await listing()).find((file) => file.id === id)).toMatchObject({ app: "price-watch", appFolder: true });
      const apps = { keep: async () => "done" as const, clear: async () => "done" as const };
      const desk = new FilesDesk({ ...world.host, apps });
      world.sent.length = 0;
      await desk.copy(world.socket, { type: "file_copy", opId: "c-1", id });
      expect(world.sent.at(-1)).toEqual({ type: "files_result", opId: "c-1", outcome: "done" });
      const files = await listing();
      const copy = files.find((file) => file.id !== id && file.name === "hello.txt");
      expect(copy).toMatchObject({ fromApp: "price-watch" });
      expect(copy?.appFolder).toBeUndefined();
      expect(copy?.app).toBeUndefined();
      // The app's own file stays where it was.
      expect(files.find((file) => file.id === id)).toMatchObject({ app: "price-watch", appFolder: true });
      expect(world.rows.get(id)).toMatchObject({ work: "app:price-watch" });
      const row = world.rows.get(copy?.id ?? "");
      expect(row).toMatchObject({ work: undefined, app: undefined, fromApp: "price-watch" });
      world.sent.length = 0;
      await desk.get(world.socket, { type: "file_get", requestId: "g-copy", id: copy?.id ?? "" });
      const body = world.sent.flatMap((frame) => (frame.type === "file_body" ? [frame] : []));
      expect(new TextDecoder().decode(bytes(body[0]?.data ?? ""))).toBe("hello");
    });
  });

  it("file_copy of a person's own file or a task's file is not_found", async () => {
    await inWorld(async (world) => {
      const mine = await world.files("turn:person", true).save(download(pdf(100), false));
      const task = await world.files("run:task", false).save(download(pdf(100), false));
      const rows = world.rows.drive;
      for (const [index, target] of [mine, task].entries()) {
        world.sent.length = 0;
        await world.desk.copy(world.socket, { type: "file_copy", opId: `c-${index}`, id: target.ok ? target.entry.id : "" });
        expect(world.sent.at(-1)).toEqual({ type: "files_result", opId: `c-${index}`, outcome: "refused", code: "not_found" });
      }
      world.sent.length = 0;
      await world.desk.copy(world.socket, { type: "file_copy", opId: "c-none", id: "f".padEnd(22, "z") });
      expect(world.sent.at(-1)).toMatchObject({ outcome: "refused", code: "not_found" });
      expect(rows.runKept("run:task").files).toBe(1);
    });
  });

  it("file_copy answers full when the Drive has no room for the copy, and keeps nothing", async () => {
    await inWorld(async (world) => {
      const store = world.desk.filesForApp("price-watch");
      const put = await store.put(pdf(4000), "big.pdf", "application/pdf");
      const id = put.ok ? put.file.id : "";
      world.backend.usageLimit = (await lookUsage(world)).used + 100;
      world.sent.length = 0;
      await world.desk.copy(world.socket, { type: "file_copy", opId: "c-full", id });
      expect(world.sent.at(-1)).toEqual({ type: "files_result", opId: "c-full", outcome: "refused", code: "full" });
      expect(world.rows.get(id)).toMatchObject({ work: "app:price-watch" });
      expect(world.storage.sql.exec("SELECT count(*) AS n FROM files").one().n).toBe(1);
    });
  });

  it("a backend disk_full is full, and drive_full to an app", async () => {
    await inWorld(async (world) => {
      const full: FileBackend = { ...world.host.backend, putBlob: async () => ({ ok: false, status: 507, code: "disk_full" }) };
      const desk = new FilesDesk({ ...world.host, backend: full });
      expect(await desk.filesForApp("price-watch").put(encoder.encode("x"), "x.txt", "text/plain")).toEqual({
        ok: false,
        refusal: { code: "drive_full", where: "drive" },
      });
      expect(await desk.filesFor({ key: "turn:person", owners: () => true }).save(download(pdf(100), false))).toEqual({ ok: false, why: "full" });
    });
  });

  it("answers a file of the person's, another app's and nothing's the same way, and removes only its own", async () => {
    await inWorld(async (world) => {
      const mine = world.desk.filesForApp("mine");
      const other = world.desk.filesForApp("other");
      const theirs = await world.files("turn:person", true).save(download(pdf(100), false));
      const others = await other.put(encoder.encode("not yours"), "o.txt", "text/plain");
      const id = others.ok ? others.file.id : "";
      const mark = vi.spyOn(world.rows, "get");
      const answers: { read: unknown; remove: unknown; lookups: number }[] = [];
      for (const target of [theirs.ok ? theirs.entry.id : "", id, "f".padEnd(22, "z"), "", "x".repeat(300)]) {
        mark.mockClear();
        answers.push({ read: await mine.read(target, 1000), remove: await mine.remove(target), lookups: mark.mock.calls.length });
      }
      mark.mockRestore();
      expect(answers.map((each) => each.read)).toEqual(Array(5).fill({ ok: false, why: "not_found" }));
      expect(answers.map((each) => each.remove)).toEqual(Array(5).fill("not_found"));
      expect(new Set(answers.map((each) => each.lookups)).size).toBe(1);
      expect(world.rows.get(id)).toBeDefined();
      expect(world.rows.get(theirs.ok ? theirs.entry.id : "")).toBeDefined();
    });
  });

  it("deletes every file of the app on a wipe, and leaves the rest where a key is missing for a later pass", async () => {
    await inWorld(async (world) => {
      const store = world.desk.filesForApp("price-watch");
      await store.put(encoder.encode("one"), "one.txt", "text/plain");
      await store.put(encoder.encode("two"), "two.txt", "text/plain");
      expect(world.desk.appsWithFiles()).toEqual(["price-watch"]);
      world.granted = false;
      expect(await store.wipe()).toEqual({ gone: 0, left: 2 });
      expect(world.desk.appsWithFiles()).toEqual(["price-watch"]);
      await world.grant();
      expect(await store.wipe()).toEqual({ gone: 2, left: 0 });
      expect(world.desk.appsWithFiles()).toEqual([]);
      expect(world.rows.ownedBy("app:price-watch")).toEqual([]);
    });
  });

  it("refuses to give a person's work an app's key, and an app's files an id the Hub never gives", async () => {
    await inWorld(async (world) => {
      expect(() => world.desk.filesFor({ key: "app:price-watch", owners: () => true })).toThrow();
      expect(() => world.desk.filesFor({ key: "turn:1", owners: () => true, caps: { files: 1_000_000, bytes: 1e12 } })).toThrow();
      expect(() => world.desk.filesForApp("Not An App")).toThrow();
    });
  });
});

const DAY_MS = 86_400_000;

/**
 * A desk over the world with a Sparks balance and a staging account's test limit, and a count of what only the object holds that a test can move, as the real object
 * adds it to the backend's count (`localBytes`). The clock is the overage's own, so a test moves a day without waiting.
 */
function overageDesk(world: World, host: Partial<FilesDeskHost> = {}) {
  const values = new Map<string, unknown>();
  const storage = {
    kv: {
      get: (key: string) => values.get(key),
      put: (key: string, value: unknown) => void values.set(key, value),
      delete: (key: string) => values.delete(key),
    },
  } as unknown as DurableObjectStorage;
  const kept = { local: 0, now: Date.now() };
  let overage: StorageOverage | undefined;
  const spend = new AccountSpend({
    storage,
    now: () => kept.now,
    ceiling: () => ({ usd: 1, calls: 100 }),
    plan: () => ({ id: "free", sparksPerWeek: 1e15 }),
    log: () => undefined,
    alert: () => undefined,
    balanceChanged: () => void overage?.retell(),
  });
  overage = new StorageOverage({ storage, now: () => kept.now, spend, tell: async (extra, limit) => (await world.reach.setRoom(extra, limit)).ok });
  const desk = new FilesDesk({ ...world.host, overage, localBytes: () => kept.local, ...host });
  const usage = async () => {
    await desk.usage(world.socket, { type: "usage_get", requestId: `u-${world.sent.length}` });
    const frame = world.sent.at(-1);
    if (frame?.type !== "usage" || frame.used === undefined || frame.limit === undefined) {
      throw new Error(`no usage: ${JSON.stringify(frame)}`);
    }
    return { used: frame.used, limit: frame.limit, overage: frame.overage };
  };
  const save = (key: string, file: Uint8Array) => desk.filesFor({ key, owners: () => true }).save({ ...download(file, false), name: `${key}.pdf` });
  const room = (key: string, size: number) => desk.filesFor({ key, owners: () => true }).room(size, 0);
  return { kept, spend, overage, desk, usage, save, room };
}

describe("storage past the plan, in the Drive", { timeout: 60_000 }, () => {
  it("storage.full-readonly: unpaid and over, a save is refused while the listing, a read and a delete work; paid, the save is kept", async () => {
    await inWorld(async (world) => {
      const values = new Map<string, unknown>();
      const storage = {
        kv: {
          get: (key: string) => values.get(key),
          put: (key: string, value: unknown) => void values.set(key, value),
          delete: (key: string) => values.delete(key),
        },
      } as unknown as DurableObjectStorage;
      let overage: StorageOverage | undefined;
      const spend = new AccountSpend({
        storage,
        now: () => Date.now(),
        ceiling: () => ({ usd: 1, calls: 100 }),
        plan: () => ({ id: "free", sparksPerWeek: 1e15 }),
        log: () => undefined,
        alert: () => undefined,
        balanceChanged: () => void overage?.retell(),
      });
      overage = new StorageOverage({ storage, now: () => Date.now(), spend, tell: async (extra, limit) => (await world.reach.setRoom(extra, limit)).ok });
      const desk = new FilesDesk({ ...world.host, overage });
      const own = (key: string) => desk.filesFor({ key, owners: () => true });
      const ids: string[] = [];
      for (let index = 0; index < 3; index++) {
        const saved = await own(`turn:${index}`).save({ ...download(pdf(10_000), false), name: `keep-${index}.pdf` });
        ids.push(saved.ok ? saved.entry.id : "");
      }
      expect(ids.every((id) => id !== "")).toBe(true);
      // A staging account whose limit is below what it keeps, with nothing in the balance to carry the rest.
      expect(await overage.testLimit(20_000)).toBe(true);
      await desk.usage(world.socket, { type: "usage_get", requestId: "u-1" });
      const frame = world.sent.at(-1);
      expect(frame).toMatchObject({ type: "usage", overage: { held: true, balance: 0 } });
      expect(frame?.type === "usage" ? (frame.overage?.bytes ?? 0) : 0).toBeGreaterThan(0);
      // Growth waits.
      expect(await own("turn:new").save({ ...download(pdf(10_000), false), name: "new.pdf" })).toEqual({ ok: false, why: "full" });
      // Nothing else does: the listing, a read and a delete.
      await desk.list(world.socket, { type: "files_list", requestId: "l-1" });
      expect(world.sent.at(-1)).toMatchObject({ type: "files_page" });
      expect((await fetched({ ...world, desk }, ids[0] ?? "")).bytes?.length).toBe(10_000);
      await desk.remove(world.socket, { type: "file_delete", opId: "d-1", id: ids[1] ?? "" });
      expect(world.sent.at(-1)).toEqual({ type: "files_result", opId: "d-1", outcome: "done" });
      // Paid: the balance carries a gigabyte or more, the backend is told, and the save is kept.
      spend.credit(7_500_000, "top-up");
      await overage.retell();
      expect(world.backend.roomCalls.at(-1)?.extra).toBeGreaterThan(0);
      expect(await own("turn:paid").save({ ...download(pdf(10_000), false), name: "paid.pdf" })).toMatchObject({ ok: true });
    });
  });

  it("storage.over-total: what is kept past the plan is the total the person reads less the plan, with what only the object holds counted", async () => {
    await inWorld(async (world) => {
      const { kept, overage, usage, save } = overageDesk(world);
      for (let index = 0; index < 3; index++) {
        expect(await save(`turn:${index}`, pdf(10_000))).toMatchObject({ ok: true });
      }
      kept.local = 30_000_000;
      expect(await overage.testLimit(20_000)).toBe(true);
      const seen = await usage();
      const backendAlone = seen.used - kept.local;
      expect(backendAlone).toBeGreaterThan(seen.limit);
      // The line and the bar are one number: used less the limit, never the backend's count alone.
      expect(seen.overage?.bytes).toBe(seen.used - seen.limit);
      expect(seen.overage?.bytes).toBe(backendAlone - seen.limit + kept.local);
      expect(seen.overage?.monthly).toBe(Math.ceil((seen.used - seen.limit) * STORAGE_SPARKS_PER_BYTE_DAY * 30));
    });
  });

  it("storage.over-booked-total: a day kept books the Sparks of the total past the plan, local bytes included", async () => {
    await inWorld(async (world) => {
      const { kept, spend, overage, desk, usage, save } = overageDesk(world);
      for (let index = 0; index < 3; index++) {
        expect(await save(`turn:${index}`, pdf(10_000))).toMatchObject({ ok: true });
      }
      kept.local = 40_000_000;
      spend.credit(10_000_000, "top-up");
      await overage.retell();
      expect(await overage.testLimit(20_000)).toBe(true);
      const first = await usage();
      const over = first.used - first.limit;
      expect(first.overage).toMatchObject({ bytes: over, held: false });
      const before = spend.balance();
      kept.now += DAY_MS;
      expect(await desk.look()).toMatchObject({ bytes: over });
      expect(before - spend.balance()).toBe(Math.floor(over * STORAGE_SPARKS_PER_BYTE_DAY + 1e-9));
      // The backend's count alone would have booked a small fraction of it.
      expect(before - spend.balance()).toBeGreaterThan(Math.floor((over - kept.local) * STORAGE_SPARKS_PER_BYTE_DAY) * 10);
    });
  });

  it("storage.held-at-the-refusal: held turns on at the byte where the desk's own room check refuses growth", async () => {
    await inWorld(async (world) => {
      const { kept, spend, overage, usage, save, room } = overageDesk(world);
      expect(await save("turn:0", pdf(10_000))).toMatchObject({ ok: true });
      expect(await overage.testLimit(20_000)).toBe(true);
      spend.credit(7_500, "top-up");
      await overage.retell();
      const extra = extraOf(spend.balance());
      expect(extra).toBeGreaterThan(0);
      expect(world.backend.roomCalls.at(-1)?.extra).toBe(extra);
      const backendAlone = (await usage()).used;
      // Exactly at the limit and the extra: a save that grows by one byte has no room and held says so.
      kept.local = 20_000 + extra - backendAlone;
      const atLimit = await usage();
      expect(atLimit.used).toBe(atLimit.limit + extra);
      expect(atLimit.overage).toMatchObject({ held: true });
      expect(await room("turn:full", 1)).toBe("full");
      // One byte under: held is off and the same save has room.
      kept.local -= 1;
      const under = await usage();
      expect(under.used).toBe(under.limit + extra - 1);
      expect(under.overage).toMatchObject({ held: false });
      expect(await room("turn:fits", 1)).toBe("ok");
      expect(await room("turn:fits", 2)).toBe("full");
    });
  });

  it("storage.parked-offered-again: a count that shows room and a delete offer the outbox's parked changes again, and a count of a full Drive does not", async () => {
    await inWorld(async (world) => {
      const offered: boolean[] = [];
      const { kept, desk, usage, save } = overageDesk(world, { freed: (immediately) => void offered.push(immediately) });
      const saved = await save("turn:0", pdf(10_000));
      expect(saved).toMatchObject({ ok: true });
      // Full: the Drive's total is at the limit, so a count of it offers nothing.
      offered.length = 0;
      kept.local = 5_000_000_000;
      await usage();
      expect(offered).toEqual([]);
      // Room returns (the bytes only the object held are gone): the next count offers the parked changes, not at once.
      kept.local = 0;
      await desk.look();
      await usage();
      expect(offered.length).toBeGreaterThan(0);
      expect(offered.every((immediately) => !immediately)).toBe(true);
      // A delete frees room and offers them at once.
      offered.length = 0;
      await desk.remove(world.socket, { type: "file_delete", opId: "d-1", id: saved.ok ? saved.entry.id : "" });
      expect(offered).toContain(true);
    });
  });

  it("storage.paid-saves-to-the-balance: with the backend's reserve in force, an unpaid save past the limit less the reserve waits, and a paid one is kept up to the plan and the balance", async () => {
    await inWorld(async (world) => {
      // The backend's rule 79 with its reserve: the wall stands at 100 kB of blobs until a balance opens it.
      const plan = RESERVE + 100_000;
      world.backend.usageLimit = plan;
      const { kept, spend, overage, usage, save, room } = overageDesk(world);
      kept.local = 1_000_000;
      const first = await usage();
      expect(first.limit).toBe(plan);
      // Unpaid: the backend keeps the reserve, so the save is refused although the total the person reads is far under the plan.
      expect(await save("turn:unpaid", pdf(1_200_000))).toEqual({ ok: false, why: "full" });
      // Paid: the backend is told the room and the reserve together, so its wall and the edge's fall at the same total.
      spend.credit(7_500, "top-up");
      await overage.retell();
      const room1 = extraOf(spend.balance());
      expect(room1).toBeGreaterThan(0);
      expect(world.backend.roomCalls.at(-1)?.extra).toBe(room1 + RESERVE);
      expect(await room("turn:paid", 1_200_000)).toBe("ok");
      expect(await save("turn:paid", pdf(1_200_000))).toMatchObject({ ok: true });
      const after = await usage();
      expect(after.used).toBeLessThanOrEqual(plan + room1);
      // The backend's own count is past what telling the room alone would have allowed (100 kB and the room), which is what the reserve in the tell is for.
      expect(after.used - kept.local).toBeGreaterThan(100_000 + room1);
    });
  });

  it("storage.edge-wall-at-plan-plus-balance: the desk refuses at the plan and the balance, not at that and the reserve the backend was also told", async () => {
    await inWorld(async (world) => {
      const plan = RESERVE + 100_000;
      world.backend.usageLimit = plan;
      const { kept, spend, overage, usage, room } = overageDesk(world);
      await usage();
      spend.credit(7_500, "top-up");
      await overage.retell();
      const carried = extraOf(spend.balance());
      const backendAlone = (await usage()).used;
      kept.local = plan + carried - backendAlone;
      const at = await usage();
      expect(at.used).toBe(plan + carried);
      expect(at.overage).toMatchObject({ held: true });
      expect(await room("turn:over", 1)).toBe("full");
      kept.local -= 1;
      const under = await usage();
      expect(under.used).toBe(plan + carried - 1);
      expect(under.overage).toMatchObject({ held: false });
      expect(await room("turn:fits", 1)).toBe("ok");
      expect(await room("turn:fits", 2)).toBe("full");
    });
  });

  /** Saves `count` files of `size` bytes each, so the backend holds them, and answers the backend's own count. */
  async function fill(save: (key: string, file: Uint8Array) => Promise<unknown>, usage: () => Promise<{ used: number }>, count: number, size: number) {
    for (let index = 0; index < count; index++) {
      expect(await save(`turn:fill-${index}`, pdf(size))).toMatchObject({ ok: true });
    }
    return (await usage()).used;
  }

  it("storage.save-meets-the-total: a Drive write is refused at the total the person reads though the backend, counting its own bytes, would take it", async () => {
    await inWorld(async (world) => {
      const { kept, overage, desk, usage, save } = overageDesk(world);
      // The backend holds about 4 MB of a 10 MB limit; what only the object holds brings the total to 24 MB, past the plan, with nothing in the balance.
      await fill(save, usage, 4, 1_000_000);
      expect(await overage.testLimit(10_000_000)).toBe(true);
      kept.local = 20_000_000;
      const seen = await usage();
      expect(seen.used).toBeGreaterThan(seen.limit);
      expect(seen.overage).toMatchObject({ held: true });
      const blobs = fileBlobs(world.backend);
      world.logged.length = 0;
      // A tool's save, an app's put and a chat attachment's Drive copy are all refused before anything is sent.
      expect(await save("turn:new", pdf(1_000_000))).toEqual({ ok: false, why: "full" });
      expect(await desk.filesForApp("price-watch").put(pdf(1_000_000), "big.pdf", "application/pdf")).toEqual({
        ok: false,
        refusal: { code: "drive_full", where: "drive" },
      });
      expect(await desk.keepAttached({ bytes: pdf(1_000_001), name: "att.pdf", media: "application/pdf" })).toBeUndefined();
      expect(world.logged.some((line) => line.startsWith("files.attached") && line.includes('"outcome":"refused"') && line.includes('"why":"full"'))).toBe(
        true,
      );
      expect(fileBlobs(world.backend)).toBe(blobs);
      // Nothing the person can read as theirs was held back: with what only the object holds out of the total, the same write is kept.
      kept.local = 0;
      expect(await desk.filesForApp("price-watch").put(pdf(1_000), "mine.pdf", "application/pdf")).toMatchObject({ ok: true });
    });
  });

  it("storage.paid-stops-at-plan-plus-balance: a Drive write is kept up to the plan and what the balance carries, counting what only the object holds, and no further", async () => {
    await inWorld(async (world) => {
      const { kept, spend, overage, usage, save } = overageDesk(world);
      const first = await fill(save, usage, 4, 1_000_000);
      expect(first).toBeGreaterThan(4_000_000);
      expect(await overage.testLimit(5_000_000)).toBe(true);
      spend.credit(7_500, "top-up");
      await overage.retell();
      const room = extraOf(spend.balance());
      expect(room).toBeGreaterThan(900_000);
      // 700 kB of room in the total, 1.7 MB or more on the backend's own wall: the total binds.
      kept.local = 5_000_000 + room - 700_000 - first;
      const before = await usage();
      expect(before.used).toBe(5_000_000 + room - 700_000);
      expect(await save("turn:big", pdf(800_000))).toEqual({ ok: false, why: "full" });
      // 400 kB less held by the object is 400 kB more room: the same save is kept.
      kept.local -= 400_000;
      expect(await save("turn:big", pdf(800_000))).toMatchObject({ ok: true });
      expect((await usage()).used).toBeLessThanOrEqual(5_000_000 + room);
    });
  });

  it("storage.paid-stops-at-plan-plus-balance with the backend's reserve: the room it opens is the balance's, not that and the reserve", async () => {
    await inWorld(async (world) => {
      const plan = RESERVE + 100_000;
      world.backend.usageLimit = plan;
      const { kept, spend, overage, usage, save } = overageDesk(world);
      await usage();
      spend.credit(7_500, "top-up");
      await overage.retell();
      const room = extraOf(spend.balance());
      const backendAlone = (await usage()).used;
      // The total is 1 MB under the plan and the balance; the backend, told the room and the reserve, would take far more.
      kept.local = plan + room - 1_000_000 - backendAlone;
      expect((await usage()).used).toBe(plan + room - 1_000_000);
      expect(await save("turn:big", pdf(1_500_000))).toEqual({ ok: false, why: "full" });
      expect(await save("turn:fits", pdf(500_000))).toMatchObject({ ok: true });
    });
  });

  it("storage.save-count-cached: saves well within both walls share one count, and a save the count would refuse is asked fresh, so a top-up lets it through", async () => {
    await inWorld(async (world) => {
      const clock = { at: Date.now() };
      let asked = 0;
      const backend: FileBackend = {
        ...world.host.backend,
        usage: (intent) => {
          asked += 1;
          return world.host.backend.usage?.(intent) ?? Promise.resolve({ ok: false, status: 0, code: "unavailable" });
        },
      };
      const { kept, spend, overage, usage, save } = overageDesk(world, { now: () => clock.at, backend });
      await fill(save, usage, 1, 100_000);
      expect(await overage.testLimit(5_000_000)).toBe(true);
      kept.local = 0;
      asked = 0;
      clock.at += 11_000;
      for (let index = 0; index < 8; index++) {
        expect(await save(`turn:small-${index}`, pdf(10_000))).toMatchObject({ ok: true });
      }
      expect(asked).toBe(1);
      // Past ten seconds the next one counts again.
      clock.at += 11_000;
      expect(await save("turn:later", pdf(10_000))).toMatchObject({ ok: true });
      expect(asked).toBe(2);
      // Held by the object up to 100 kB under the plan: the cache would refuse a 500 kB save, so it asks fresh, and is refused on that.
      kept.local = 5_000_000 - (await usage()).used + kept.local - 100_000;
      asked = 0;
      expect(await save("turn:wait", pdf(500_000))).toEqual({ ok: false, why: "full" });
      expect(asked).toBe(1);
      // A top-up lifts the backend's room: the refusal did not rest on what the cache held, so the next save is let through.
      spend.credit(7_500, "top-up");
      await overage.retell();
      asked = 0;
      expect(await save("turn:wait", pdf(500_000))).toMatchObject({ ok: true });
      expect(asked).toBe(1);
    });
  });

  it("storage.save-fails-closed: a count that cannot be taken refuses the save as unavailable, and nothing reaches the backend (room-unreachable.test.ts)", async () => {
    await inWorld(async (world) => {
      const flags: { limited: boolean } = { limited: false as boolean };
      const backend: FileBackend = {
        ...world.host.backend,
        usage: (intent) =>
          flags.limited
            ? Promise.resolve({ ok: false, status: 429, code: "rate_limited" })
            : (world.host.backend.usage?.(intent) ?? Promise.resolve({ ok: false, status: 0, code: "unavailable" })),
      };
      const { kept, overage, usage, save } = overageDesk(world, { backend });
      await fill(save, usage, 1, 100_000);
      expect(await overage.testLimit(1_000_000)).toBe(true);
      kept.local = 5_000_000;
      await usage();
      expect(await save("turn:refused", pdf(10_000))).toEqual({ ok: false, why: "full" });
      flags.limited = true;
      const blobs = fileBlobs(world.backend);
      expect(await save("turn:open", pdf(10_000))).toEqual({ ok: false, why: "unavailable" });
      expect(fileBlobs(world.backend)).toBe(blobs);
    });
  });

  it("storage.sealed-size-bound: what a save asks for is never less than the sealed blobs and record take at the backend", async () => {
    await inWorld(async (world) => {
      // The bound is taken from the sealing code's own sizes: a header and a tag for each chunk of 65536 bytes.
      for (const size of [0, 1, 1000, 65_535, 65_536, 65_537, 1_048_576]) {
        const sealed = world.keys.seal(fileBlobContext("a".repeat(22)), new Uint8Array(size));
        expect(sealed.length).toBeLessThanOrEqual(sealedBound(size));
        expect(sealedBound(size) - sealed.length).toBeLessThan(400);
      }
      // A real attachment copy: what the backend then holds is within the bound and not far under it.
      const before = (await lookUsage(world)).used;
      const text = "word ".repeat(40_000);
      const body = encoder.encode(text);
      const kept = await world.desk.keepAttached({ bytes: body, name: "notes.txt", media: "text/plain", words: text.slice(0, 100_000) });
      expect(kept?.kept).toBe(true);
      const grew = (await lookUsage(world)).used - before;
      const bound = copyBound({ main: body.length, words: 100_000, preview: 0, name: "notes.txt" });
      expect(grew).toBeLessThanOrEqual(bound);
      expect(bound - grew).toBeLessThan(2_000);
      // The record the bound counts is the one written.
      const row = world.rows.get(kept?.id ?? "");
      const record = row === undefined ? undefined : decodeFileRecord(world.keys.open(fileContext(row.id, 1), row.sealed));
      expect(record).toBeDefined();
      expect(row?.sealed.length).toBeLessThanOrEqual(sealedBound(encodeFileRecord(record as NonNullable<typeof record>).length));
    });
  });

  it("storage.save-asks-sealed-size: a save whose raw size fits but whose sealed blob and record do not is refused, and one whose sealed size fits is kept", async () => {
    await inWorld(async (world) => {
      const { kept, overage, usage, save } = overageDesk(world);
      await fill(save, usage, 1, 20_000);
      expect(await overage.testLimit(1_000_000)).toBe(true);
      const size = 50_000;
      const used = (await usage()).used;
      // Room for the raw bytes and 300 more: the blob alone takes 261 more and the record about as much again.
      kept.local = 1_000_000 - used - size - 300;
      await usage();
      const blobs = fileBlobs(world.backend);
      expect(await save("turn:tight", pdf(size))).toEqual({ ok: false, why: "full" });
      expect(fileBlobs(world.backend)).toBe(blobs);
      // Room for what it takes sealed: kept, and the backend's own wall (rule 79) agrees.
      kept.local = 1_000_000 - used - size - 3_000;
      expect(await save("turn:fits", pdf(size))).toMatchObject({ ok: true });
      expect((await usage()).used).toBeLessThanOrEqual(1_000_000);
    });
  });
});

/** Whether each blob of a file holds the inner layer's header once its outer layer is open, and, where it does, that the bound for what a save asks the Drive for was never short of it. */
function expectInner(world: World, blobs: readonly string[], inner: boolean): void {
  const header = encoder.encode("app-seal");
  for (const blob of blobs) {
    const envelope = [...world.backend.blobs].find(([key]) => key.endsWith(blob))?.[1].envelope as Uint8Array;
    const plain = world.keys.open(fileBlobContext(blob), envelope);
    expect(holds(plain, header)).toBe(inner);
    if (inner) {
      expect(envelope.length).toBeLessThanOrEqual(sealedBound(plain.length - 160 - 16, true));
    }
  }
}

describe("a Hub app's own files under the app seal", () => {
  const App = "price-watch";
  const innerHeader = encoder.encode("app-seal");

  /** The record of a stored file as the object keeps it, its outer layer opened: the plaintext before the inner layer comes off. */
  const recordPlain = (world: World, id: string): Uint8Array => {
    const row = world.rows.get(id);
    if (row === undefined) {
      throw new Error("no such row");
    }
    return world.keys.open(fileContext(id, row.version), row.sealed);
  };

  it("app-file-sealed: an app's pieces, words and record carry the inner header under the app's key, a person's own file does not, and the bound counts the header", async () => {
    await inWorld(
      async (world) => {
        const store = world.desk.filesForApp(App);
        const body = pdf(3000);
        const put = await store.put(body, "report.pdf", "application/pdf");
        expect(put.ok).toBe(true);
        const id = put.ok ? put.file.id : "";
        const mine = await world.files("turn:1").save(download(pdf(3000)));
        expect(mine.ok).toBe(true);
        const myId = mine.ok ? mine.entry.id : "";
        // The app's record: an inner layer for the app, not JSON; the person's: JSON as before.
        const appRecord = recordPlain(world, id);
        expect(appRecord[0]).not.toBe(0x7b);
        expect(holds(appRecord, innerHeader)).toBe(true);
        expect(holds(appRecord, encoder.encode(App))).toBe(true);
        expect(recordPlain(world, myId)[0]).toBe(0x7b);
        // Read back through the app seal: the record names the pieces; each piece's envelope opens to an inner layer, and the person's to the bytes.
        const record = decodeFileRecord((world.appSeal as AppSeal).open(App, fileContext(id, world.rows.get(id)?.version ?? 1), appRecord));
        expect(record?.size).toBe(body.length);
        expectInner(world, [...(record?.pieces ?? []), ...(record?.words === undefined ? [] : [record.words.blob])], true);
        expectInner(world, decodeFileRecord(recordPlain(world, myId))?.pieces ?? [], false);
        expect(sealedBound(1000, true)).toBeGreaterThan(sealedBound(1000));
        // The app reads its bytes back, and the person's own work does not see the app's file.
        const read = await store.read(id, 1_000_000);
        expect(read.ok && sameBytes(read.bytes, body)).toBe(true);
        expect(await world.files("turn:1").info(id)).toBeUndefined();
        // Another app asking for this id finds nothing, and one that is not the app seal's opens nothing.
        expect((await world.desk.filesForApp("other-app").read(id, 1_000_000)).ok).toBe(false);
      },
      { appSealed: true },
    );
  });

  it("app-file-sealed: the app's thumbnail is sealed under its key too, and reads back", async () => {
    await inWorld(
      async (world) => {
        const store = world.desk.filesForApp(App);
        const put = await store.put(encoder.encode("\u0089PNG pretend picture bytes"), "pic.bin", "application/octet-stream");
        const id = put.ok ? put.file.id : "";
        const row = world.rows.get(id);
        const record = decodeFileRecord((world.appSeal as AppSeal).open(App, fileContext(id, row?.version ?? 1), recordPlain(world, id)));
        const thumb = { id, of: record?.sha256 ?? "", r: 1, mime: "image/webp" as const, w: 100, h: 100, bytes: new Uint8Array(4000).fill(7) };
        expect(await world.desk.putThumb(world.socket, thumb)).toBe("done");
        const after = decodeFileRecord((world.appSeal as AppSeal).open(App, fileContext(id, world.rows.get(id)?.version ?? 1), recordPlain(world, id)));
        expect(after?.thumb).toBeDefined();
        const envelope = [...world.backend.blobs].find(([key]) => key.endsWith(after?.thumb?.blob ?? "-"))?.[1].envelope as Uint8Array;
        expect(holds(world.keys.open(fileBlobContext(after?.thumb?.blob ?? ""), envelope), innerHeader)).toBe(true);
        const read = await world.desk.readThumb(world.socket, id);
        expect("bytes" in read && read.bytes.length).toBe(4000);
      },
      { appSealed: true },
    );
  });

  it("keep copies each app-sealed file out as the person's own, so Remove destroying the app's key leaves them readable", async () => {
    await inWorld(
      async (world) => {
        const store = world.desk.filesForApp(App);
        const one = await store.put(encoder.encode("kept one"), "one.txt", "text/plain");
        const two = await store.put(pdf(2000), "two.pdf", "application/pdf");
        expect(one.ok && two.ok).toBe(true);
        expect(await store.keep()).toBe(2);
        expect(world.rows.ownedBy(`app:${App}`)).toEqual([]);
        const kept = world.rows.all().filter((row) => row.fromApp === App);
        expect(kept).toHaveLength(2);
        // They are the person's: JSON records, no inner layer, readable with no folder key.
        for (const row of kept) {
          expect(world.keys.open(fileContext(row.id, row.version), row.sealed)[0]).toBe(0x7b);
        }
        (world.appSeal as AppSeal).shred(App, "delete");
        const files = world.files("turn:9");
        const opened = await Promise.all(kept.map((row) => files.open(row.id)));
        expect(opened.map((each) => each?.entry.name).sort()).toEqual(["one.txt", "two.pdf"]);
        expect(opened.some((each) => each !== undefined && sameBytes(each.bytes, encoder.encode("kept one")))).toBe(true);
      },
      { appSealed: true },
    );
  });

  /** The rows of a work as the object keeps them, to be put back as a lagged delete or a restored copy would put them. */
  const takeRows = (world: World, work: string): Record<string, SqlStorageValue>[] =>
    world.storage.sql.exec("SELECT * FROM files WHERE work = ?", work).toArray();
  const putBack = (world: World, rows: Record<string, SqlStorageValue>[]): void => {
    for (const row of rows) {
      const columns = Object.keys(row);
      world.storage.sql.exec(
        `INSERT INTO files (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
        ...columns.map((column) => row[column] ?? null),
      );
    }
  };

  describe("rows sealed under a key that is gone (stale-delete)", () => {
    /** Three files of the app, a Clear (the wipe and the key replaced), and the old rows put back: sealed under a key that is gone, so none of them opens. */
    const staleAfterClear = async (world: World): Promise<string[]> => {
      const store = world.desk.filesForApp(App);
      for (const name of ["a.txt", "b.txt", "c.txt"]) {
        expect((await store.put(encoder.encode(`body of ${name}`), name, "text/plain")).ok).toBe(true);
      }
      const old = takeRows(world, `app:${App}`);
      expect(old).toHaveLength(3);
      expect(await store.wipe()).toEqual({ gone: 3, left: 0 });
      (world.appSeal as AppSeal).shred(App, "replace");
      putBack(world, old);
      return old.map((row) => String(row.id));
    };

    it("stale-delete.clear: a Clear after the old rows came back deletes them, so none is left, the Apps line is zero and the key may be replaced", async () => {
      await inWorld(
        async (world) => {
          const ids = await staleAfterClear(world);
          const store = world.desk.filesForApp(App);
          // They do not open: the app sees nothing, and the folder still holds the three rows.
          expect(await store.list(10)).toEqual({ ok: true, files: [] });
          expect(world.rows.ownedBy(`app:${App}`)).toHaveLength(3);
          expect(world.rows.keptBy(`app:${App}`).bytes).toBeGreaterThan(0);
          const kidBefore = (world.appSeal as AppSeal).kid(App);
          world.broadcast.length = 0;
          expect(await store.wipe()).toEqual({ gone: 3, left: 0 });
          expect(world.rows.ownedBy(`app:${App}`)).toEqual([]);
          expect(world.rows.keptBy(`app:${App}`)).toEqual({ count: 0, bytes: 0 });
          expect(world.desk.appsWithFiles()).toEqual([]);
          expect(world.broadcast.filter((frame) => frame.type === "file_gone").map((frame) => (frame.type === "file_gone" ? frame.id : ""))).toEqual(
            expect.arrayContaining(ids),
          );
          // The Hub desk then replaces the key, as no file row of the app is left.
          const kv = world.appKv as SealedAppKv;
          kv.wipe(App, { mode: "replace", held: () => world.desk.appsWithFiles().includes(App) });
          expect((world.appSeal as AppSeal).kid(App)).not.toEqual(kidBefore);
          // The record of each is deleted at the backend, as for any file.
          for (const id of ids) {
            expect(world.backend.recordsOf(world.person).find((record) => record.id === id)?.deleted).toBe(true);
          }
        },
        { appSealed: true },
      );
    });

    it("stale-delete.keep: Save its files to Drive saves the readable files and removes the unreadable ones, so the app's folder is empty", async () => {
      await inWorld(
        async (world) => {
          const ids = await staleAfterClear(world);
          const store = world.desk.filesForApp(App);
          // The app writes again under its new key; one readable file beside the three stale rows.
          expect((await store.put(encoder.encode("fresh"), "fresh.txt", "text/plain")).ok).toBe(true);
          expect(world.rows.ownedBy(`app:${App}`)).toHaveLength(4);
          expect(await store.keep()).toBe(1);
          expect(world.rows.ownedBy(`app:${App}`)).toEqual([]);
          expect(world.desk.appsWithFiles()).toEqual([]);
          for (const id of ids) {
            expect(world.rows.get(id)).toBeUndefined();
          }
          const kept = world.rows.all().filter((row) => row.fromApp === App);
          expect(kept).toHaveLength(1);
          const files = world.files("turn:9");
          const opened = await files.open(kept[0]?.id ?? "");
          expect(opened?.entry.name).toBe("fresh.txt");
        },
        { appSealed: true },
      );
    });

    it("stale-delete.remove: plain Remove leaves no row and the app's own removal of an unreadable row of its folder works", async () => {
      await inWorld(
        async (world) => {
          const ids = await staleAfterClear(world);
          const store = world.desk.filesForApp(App);
          // The app removes one by its id; the Remove (wipe) takes the rest.
          expect(await store.remove(ids[0] ?? "")).toBe("removed");
          expect(world.rows.get(ids[0] ?? "")).toBeUndefined();
          expect(await store.wipe()).toEqual({ gone: 2, left: 0 });
          expect(world.rows.ownedBy(`app:${App}`)).toEqual([]);
          (world.appKv as SealedAppKv).wipe(App, { mode: "delete", held: () => world.desk.appsWithFiles().includes(App) });
          expect(world.appSeal?.hasKey(App)).toBe(false);
        },
        { appSealed: true },
      );
    });

    it("stale-delete.backend-down: a delete the backend does not take leaves the row, to be tried again", async () => {
      await inWorld(
        async (world) => {
          const ids = await staleAfterClear(world);
          const store = world.desk.filesForApp(App);
          world.lose = 3;
          const first = await store.wipe();
          expect(first.left).toBeGreaterThan(0);
          expect(world.rows.ownedBy(`app:${App}`).length).toBe(first.left);
          world.lose = 0;
          expect(await store.wipe()).toEqual({ gone: first.left, left: 0 });
          for (const id of ids) {
            expect(world.rows.get(id)).toBeUndefined();
          }
        },
        { appSealed: true },
      );
    });

    it("stale-delete.isolation: an app's wipe, removal and keep never delete another app's rows or the person's, and the person's own delete of an app's row is not_found", async () => {
      await inWorld(
        async (world) => {
          const beta = "beta-app";
          const ids = await staleAfterClear(world);
          const theirs = world.desk.filesForApp(beta);
          const put = await theirs.put(encoder.encode("beta's"), "beta.txt", "text/plain");
          const betaId = put.ok ? put.file.id : "";
          const mine = await world.files("turn:person", true).save(download(pdf(100), false));
          const mineId = mine.ok ? mine.entry.id : "";
          // Beta's own folder has a stale row too, which only beta's wipe may delete.
          const betaOld = takeRows(world, `app:${beta}`);
          (world.appSeal as AppSeal).shred(beta, "replace");
          expect(await theirs.read(betaId, 1000)).toEqual({ ok: false, why: "not_found" });
          // Another app, the person's and nothing's ids are all not_found to alpha's removal; alpha's keep hands over nothing of beta's.
          const alpha = world.desk.filesForApp(App);
          expect(await alpha.remove(betaId)).toBe("not_found");
          expect(await alpha.remove(mineId)).toBe("not_found");
          expect(await alpha.wipe()).toEqual({ gone: 3, left: 0 });
          expect(await alpha.keep()).toBe(0);
          expect(world.rows.get(betaId)).toBeDefined();
          expect(world.rows.get(mineId)).toBeDefined();
          expect(world.rows.ownedBy(`app:${beta}`)).toHaveLength(betaOld.length);
          // The person's delete of an app's folder row finds nothing, as for an id nothing has; it is Clear and Remove that delete there.
          expect(ids).toHaveLength(3);
          const again = takeRows(world, `app:${beta}`);
          await world.desk.remove(world.socket, { type: "file_delete", opId: "d-1", id: String(again[0]?.id) });
          expect(world.sent.at(-1)).toEqual({ type: "files_result", opId: "d-1", outcome: "refused", code: "not_found" });
          expect(world.rows.get(betaId)).toBeDefined();
          // The person's own file goes by their delete as ever.
          await world.desk.remove(world.socket, { type: "file_delete", opId: "d-2", id: mineId });
          expect(world.sent.at(-1)).toEqual({ type: "files_result", opId: "d-2", outcome: "done" });
          expect(world.rows.get(mineId)).toBeUndefined();
          // Beta's wipe takes its own row sealed under its gone key, and nothing else.
          expect(await theirs.wipe()).toEqual({ gone: 1, left: 0 });
          expect(world.rows.get(betaId)).toBeUndefined();
        },
        { appSealed: true },
      );
    });

    it("stale-delete.scope: a wipe handed another app's rows by a slip of a lookup does not delete them, though their key is gone", async () => {
      await inWorld(
        async (world) => {
          const beta = "beta-app";
          const theirs = world.desk.filesForApp(beta);
          const put = await theirs.put(encoder.encode("beta's"), "beta.txt", "text/plain");
          const betaId = put.ok ? put.file.id : "";
          (world.appSeal as AppSeal).shred(beta, "replace");
          const rows = world.host.rows;
          const leaky = new Proxy(rows, {
            get: (target, name) => {
              if (name === "ownedBy") {
                return () => rows.ownedBy(`app:${beta}`);
              }
              const member = Reflect.get(target, name, target);
              return typeof member === "function" ? member.bind(target) : member;
            },
          });
          const desk = new FilesDesk({ ...world.host, rows: leaky });
          // Alpha's wipe is given beta's row: it is not alpha's, so it is not deleted by its id, and it is counted as left.
          expect(await desk.filesForApp(App).wipe()).toEqual({ gone: 0, left: 1 });
          expect(world.rows.get(betaId)).toBeDefined();
        },
        { appSealed: true },
      );
    });
  });

  it("a file put under a key that a Clear replaced meanwhile is not kept: no row under a key that is gone", async () => {
    await inWorld(
      async (world) => {
        const store = world.desk.filesForApp(App);
        const first = await store.put(encoder.encode("first"), "first.txt", "text/plain");
        expect(first.ok).toBe(true);
        // The key is replaced as the next put's blob is going up, as a Clear that began meanwhile would.
        const seal = world.appSeal as AppSeal;
        const upload = world.host.backend.putBlob;
        let moved = false;
        (world.host.backend as { putBlob: typeof upload }).putBlob = async (intent, id, envelope) => {
          if (!moved) {
            moved = true;
            seal.shred(App, "replace");
          }
          return upload(intent, id, envelope);
        };
        const second = await store.put(encoder.encode("second"), "second.txt", "text/plain");
        expect(second.ok).toBe(false);
        expect(world.rows.ownedBy(`app:${App}`).length).toBeLessThanOrEqual(1);
      },
      { appSealed: true },
    );
  });

  it("store.cross-app: an app handed another app's file id, or its rows, with the lookup's filter gone, is answered as if there were nothing, and opens nothing as the other app", async () => {
    await inWorld(
      async (world) => {
        const beta = "beta-app";
        const secret = encoder.encode("the secret of beta");
        const put = await world.desk.filesForApp(beta).put(secret, "beta.txt", "text/plain");
        const id = put.ok ? put.file.id : "";
        expect(id).not.toBe("");
        const seal = world.appSeal as AppSeal;
        // The app whose files these are asked for is alpha, which has a key of its own and a file of its own.
        const own = await world.desk.filesForApp(App).put(encoder.encode("alpha's own"), "alpha.txt", "text/plain");
        expect(own.ok).toBe(true);
        const opened: string[] = [];
        const open = seal.open.bind(seal);
        vi.spyOn(seal, "open").mockImplementation((app, ctx, sealed) => {
          opened.push(app);
          return open(app, ctx, sealed);
        });
        // A store whose `work` filter is gone: beta's rows are given whenever alpha's are asked for, and beta's row says it is alpha's, as a slip in a lookup would.
        const rows = world.host.rows;
        const leaky = new Proxy(rows, {
          get: (target, name) => {
            if (name === "ownedBy") {
              return () => rows.ownedBy(`app:${beta}`);
            }
            if (name === "get") {
              return (rowId: string) => {
                const row = rows.get(rowId);
                return row === undefined || row.work !== `app:${beta}` ? row : { ...row, work: `app:${App}` };
              };
            }
            const member = Reflect.get(target, name, target);
            return typeof member === "function" ? member.bind(target) : member;
          },
        });
        const desk = new FilesDesk({ ...world.host, rows: leaky });
        const read = await desk.filesForApp(App).read(id, 1_000_000);
        expect(read).toEqual({ ok: false, why: "not_found" });
        const list = await desk.filesForApp(App).list(100);
        expect(list).toEqual({ ok: true, files: [] });
        // Every inner layer was tried as alpha, and never as beta: the app is the one the call was loaded for.
        expect(opened.length).toBeGreaterThan(0);
        expect(new Set(opened)).toEqual(new Set([App]));
        // Beta's own folder still reads for beta.
        const mine = await world.desk.filesForApp(beta).read(id, 1_000_000);
        expect(mine.ok && sameBytes(mine.bytes, secret)).toBe(true);
      },
      { appSealed: true },
    );
  });

  it("a file written before the app seal still reads, lists and gets a thumbnail while the seal is on, and a Clear removes it", async () => {
    await inWorld(
      async (world) => {
        // A desk with no app seal wrote it, as a Sylo before the seal did.
        const { appSeal, ...before } = world.host;
        expect(appSeal).toBeDefined();
        const body = encoder.encode("written before the seal");
        const put = await new FilesDesk(before).filesForApp(App).put(body, "old.txt", "text/plain");
        const id = put.ok ? put.file.id : "";
        expect(recordPlain(world, id)[0]).toBe(0x7b);
        const store = world.desk.filesForApp(App);
        const read = await store.read(id, 1_000_000);
        expect(read.ok && sameBytes(read.bytes, body)).toBe(true);
        const list = await store.list(10);
        expect(list.ok && list.files.map((file) => file.name)).toEqual(["old.txt"]);
        const sha = decodeFileRecord(recordPlain(world, id))?.sha256 ?? "";
        const thumb = { id, of: sha, r: 1, mime: "image/webp" as const, w: 100, h: 100, bytes: new Uint8Array(3000).fill(5) };
        expect(await world.desk.putThumb(world.socket, thumb)).toBe("done");
        const after = decodeFileRecord(recordPlain(world, id));
        expect(after?.thumb).toBeDefined();
        const read2 = await world.desk.readThumb(world.socket, id);
        expect("bytes" in read2 && read2.bytes.length).toBe(3000);
        // The app seal never touched it: its record and its thumbnail are still as a Sylo before the seal wrote them.
        expect(world.appSeal?.hasKey(App)).toBe(false);
        expect(await store.wipe()).toEqual({ gone: 1, left: 0 });
        expect(world.rows.get(id)).toBeUndefined();
      },
      { appSealed: true },
    );
  });

  it("keep answers unavailable, not done, when a copy of an app-sealed file fails, and the app's file stays", async () => {
    await inWorld(
      async (world) => {
        const store = world.desk.filesForApp(App);
        const put = await store.put(encoder.encode("kept one"), "one.txt", "text/plain");
        expect(put.ok).toBe(true);
        (world.host.backend as { putBlob: FileBackend["putBlob"] }).putBlob = () => Promise.resolve({ ok: false, code: "unavailable" } as never);
        expect(await store.keep()).toBe(0);
        expect(world.rows.ownedBy(`app:${App}`)).toHaveLength(1);
      },
      { appSealed: true },
    );
  });

  it("without the app seal an app's files are sealed under files alone, as before, and keep hands the rows over where they are", async () => {
    await inWorld(async (world) => {
      const store = world.desk.filesForApp(App);
      const put = await store.put(encoder.encode("legacy"), "legacy.txt", "text/plain");
      expect(recordPlain(world, put.ok ? put.file.id : "")[0]).toBe(0x7b);
      const puts = world.backend.blobs.size;
      expect(await store.keep()).toBe(1);
      expect(world.backend.blobs.size).toBe(puts);
    });
  });
});
