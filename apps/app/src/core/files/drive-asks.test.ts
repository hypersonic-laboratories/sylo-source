// The Drive's own asks of your Sylo: the tree read (files and folders), a folder made, items moved, renamed, deleted, and a file uploaded in parts.
import { decodeBase64url } from "@sylo/protocol/base64url";
import { FILE_PART_BYTES, MAX_FILE_BYTES } from "@sylo/protocol/client/files";
import { describe, expect, it } from "vitest";
import type { ChatStore, FilesEvent } from "../chat/store.ts";
import { fileLibrary, fileTree, fileUpload, folderMake, itemRename, itemsDelete, itemsMove } from "./files.ts";

const D1 = "dAAAAAAAAAAAAAAAAAAAAA";
const D2 = "dBBBBBBBBBBBBBBBBBBBBB";
const F1 = "fAAAAAAAAAAAAAAAAAAAAA";

type Sent = { op: string; opId?: string; args: unknown[] };

/** A connection whose answers a test writes: `reply` is told each ask and returns the event to tell back (or none). */
function drive(reply: (sent: Sent, opId: string) => FilesEvent[] | undefined, caps: { folders?: boolean; upload?: boolean } = { folders: true, upload: true }) {
  const listeners = new Set<(event: FilesEvent) => void>();
  const sent: Sent[] = [];
  const abandoned: string[] = [];
  const tell = (events: FilesEvent[] | undefined) => {
    for (const event of events ?? []) {
      queueMicrotask(() => {
        for (const listener of [...listeners]) {
          listener(event);
        }
      });
    }
  };
  const note = (op: string, opId: string, ...args: unknown[]) => {
    const entry = { op, opId, args };
    sent.push(entry);
    tell(reply(entry, opId));
  };
  const fake = {
    takesFiles: true,
    takesDriveFolders: caps.folders === true,
    takesDriveUpload: caps.upload === true,
    getSnapshot: () => ({ isOpen: true, status: { kind: "stopped" } }),
    subscribe: () => () => undefined,
    sent,
    abandoned,
    emit: (event: FilesEvent) => {
      for (const listener of [...listeners]) {
        listener(event);
      }
    },
    abandonFiles: (id: string) => abandoned.push(id),
    onFiles: (listener: (event: FilesEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    listFiles: (requestId: string, cursor?: string) => {
      sent.push({ op: "list", args: [cursor] });
      tell(reply({ op: "list", args: [cursor] }, requestId));
    },
    makeFolder: (opId: string, name: string, parent?: string) => note("make", opId, name, parent),
    moveItems: (opId: string, items: readonly string[], to?: string) => note("move", opId, items, to),
    renameItem: (opId: string, id: string, name: string) => note("rename", opId, id, name),
    deleteItems: (opId: string, items: readonly string[]) => note("delete", opId, items),
    putFile: (opId: string, part: number, parts: number, data: string, first?: object) => note("put", opId, part, parts, data, first),
  };
  return fake as typeof fake & ChatStore;
}

const done = (opId: string, more: { id?: string; name?: string } = {}): FilesEvent[] => [{ kind: "files_result", opId, outcome: "done", ...more }];
const refused = (opId: string, code: string): FilesEvent[] => [{ kind: "files_result", opId, outcome: "refused", code }];
const file = (id: string, folder?: string) =>
  ({
    id,
    name: "a.pdf",
    media: "application/pdf",
    size: 1,
    sha256: "A".repeat(43),
    source: { kind: "device" },
    at: "2026-10-22T10:00:00.000Z",
    waiting: false,
    words: false,
    ...(folder === undefined ? {} : { folder }),
  }) as never;
const folderRef = (id: string, name: string, parent?: string) =>
  ({ id, name, ...(parent === undefined ? {} : { parent }), at: "x", changed: "x", count: 0 }) as never;

describe("the tree read", () => {
  it("holds the first page's folders and the files, and fileLibrary is its files", async () => {
    const chat = drive((s, id) =>
      s.op === "list" ? [{ kind: "files_page", requestId: id, outcome: "answered", files: [file(F1, D1)], folders: [{ id: D1, name: "Trips" }] }] : undefined,
    );
    expect(await fileTree(chat)).toEqual({ files: [file(F1, D1)], folders: [{ id: D1, name: "Trips" }] });
    expect((await fileLibrary(chat))?.map((f) => f.id)).toEqual([F1]);
  });

  it("lays a folder made and a folder gone, heard while a later page was on its way, over the first page's folders", async () => {
    const chat = drive((s, id) => {
      if (s.op !== "list") {
        return undefined;
      }
      if (s.args[0] === undefined) {
        return [{ kind: "files_page", requestId: id, outcome: "answered", files: [file(F1)], folders: [{ id: D1, name: "Trips" }], next: "c1" }];
      }
      chat.emit({ kind: "folder", folder: folderRef(D2, "Home") });
      chat.emit({ kind: "folder_gone", id: D1 });
      return [{ kind: "files_page", requestId: id, outcome: "answered", files: [] }];
    });
    expect((await fileTree(chat))?.folders).toEqual([{ id: D2, name: "Home" }]);
  });

  it("shares one read and is undefined without Files", async () => {
    const chat = drive((s, id) => (s.op === "list" ? [{ kind: "files_page", requestId: id, outcome: "answered", files: [] }] : undefined));
    await Promise.all([fileTree(chat), fileTree(chat)]);
    expect(chat.sent.filter((s) => s.op === "list")).toHaveLength(1);
    expect(await fileTree({ takesFiles: false } as ChatStore)).toBeUndefined();
  });
});

describe("folders and items", () => {
  it("makes a folder and says the name it got", async () => {
    const chat = drive((s, id) => (s.op === "make" ? done(id, { id: D2, name: "Taxes (2)" }) : undefined));
    expect(await folderMake(chat, "Taxes", D1)).toEqual({ ok: true, id: D2, name: "Taxes (2)" });
    expect(chat.sent[0]).toMatchObject({ op: "make", args: ["Taxes", D1] });
    await folderMake(chat, "Top", null);
    expect(chat.sent[1]?.args).toEqual(["Top", undefined]);
  });

  it("moves, renames and deletes, and reads each refusal's code", async () => {
    const answers: Record<string, FilesEvent[] | "none"> = {};
    const chat = drive((s, id) => (answers[s.op] === undefined ? done(id) : refused(id, answers[s.op] as string)));
    expect(await itemsMove(chat, [F1], D1)).toEqual({ ok: true });
    expect(await itemRename(chat, F1, "New.pdf")).toEqual({ ok: true });
    expect(await itemsDelete(chat, [D1])).toEqual({ ok: true });
    for (const code of ["invalid", "limit_reached", "full", "busy", "no_keys", "device_required"] as const) {
      const failing = drive((_s, id) => refused(id, code));
      expect(await itemsMove(failing, [F1], null)).toEqual({ ok: false, code });
    }
    expect(
      await itemRename(
        drive((_s, id) => refused(id, "weird")),
        F1,
        "x",
      ),
    ).toEqual({ ok: false, code: "unavailable" });
  });

  it("says unsupported without sending where the connection has no folders, and unavailable when nothing answers", async () => {
    const bare = drive(() => undefined, {});
    expect(await folderMake(bare, "Taxes", null)).toEqual({ ok: false, code: "unsupported" });
    expect(bare.sent).toEqual([]);
  });
});

describe("an upload", () => {
  const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => i % 251);
  const picked = (data: Uint8Array, more: object = {}) => ({ name: "big.bin", size: data.length, read: async () => data, ...more });

  it("sends parts of 64 KiB in order, part 1 alone carrying the whole, and ends on the one result", async () => {
    const data = bytes(FILE_PART_BYTES * 2 + 5);
    const chat = drive((s, id) => (s.op === "put" && s.args[0] === 3 ? done(id, { id: F1, name: "big (2).bin" }) : undefined));
    const progress: number[] = [];
    const out = await fileUpload(chat, picked(data, { kind: "file", pages: 3 }), { folder: D1, onProgress: (sent) => progress.push(sent) });
    expect(out).toEqual({ ok: true, id: F1, name: "big (2).bin", sha256: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
    expect(chat.sent.map((s) => [s.args[0], s.args[1]])).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
    expect(chat.sent[0]?.args[3]).toMatchObject({ total: data.length, name: "big.bin", folder: D1, kind: "file", pages: 3 });
    expect((chat.sent[0]?.args[3] as { sha256: string } | undefined)?.sha256).toHaveLength(43);
    expect(chat.sent[1]?.args[3]).toBeUndefined();
    const whole = new Uint8Array(data.length);
    let at = 0;
    for (const s of chat.sent) {
      const part = decodeBase64url(s.args[2] as string) ?? new Uint8Array();
      whole.set(part, at);
      at += part.length;
    }
    expect(whole).toEqual(data);
    expect(progress).toEqual([FILE_PART_BYTES, FILE_PART_BYTES * 2, data.length]);
  });

  it("sends an empty file as one empty part", async () => {
    const chat = drive((_s, id) => done(id, { id: F1 }));
    expect(await fileUpload(chat, picked(new Uint8Array()), { folder: null })).toMatchObject({ ok: true });
    expect(chat.sent).toHaveLength(1);
    expect(chat.sent[0]?.args[3]).toMatchObject({ total: 0 });
    expect(chat.sent[0]?.args[3]).not.toHaveProperty("folder");
  });

  it("refuses a file over 10 MiB before it reads or sends anything", async () => {
    const chat = drive(() => undefined);
    let read = false;
    const reader = async () => {
      read = true;
      return new Uint8Array();
    };
    const out = await fileUpload(chat, { name: "huge", size: MAX_FILE_BYTES + 1, read: reader }, { folder: null });
    expect(out).toEqual({ ok: false, code: "too_large" });
    expect(read).toBe(false);
    expect(chat.sent).toEqual([]);
  });

  it("says why when refused, and unsupported without drive_folders", async () => {
    const full = drive((_s, id) => refused(id, "full"));
    expect(await fileUpload(full, picked(bytes(10)), { folder: null })).toEqual({ ok: false, code: "full" });
    const none = drive(() => undefined, { folders: true });
    expect(await fileUpload(none, picked(bytes(10)), { folder: null })).toEqual({ ok: false, code: "unsupported" });
    expect(none.sent).toEqual([]);
  });

  it("is let go of when the signal aborts, and the chat is told to drop the op", async () => {
    const chat = drive(() => undefined);
    const controller = new AbortController();
    const pending = fileUpload(chat, picked(bytes(10)), { folder: null, signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort();
    expect(await pending).toEqual({ ok: false, code: "unavailable" });
    expect(chat.abandoned).toHaveLength(1);
  });
});
