// Capability `drive_folders`: a device adds a file in parts and keeps its own folders. Both go only to a connection that said it.
import { describe, expect, it } from "vitest";
import { CAPS, CAPS_MINOR } from "./caps.ts";
import { receiveClientFrame } from "./codec.ts";
import { FILE_PART_BYTES, filePutFrameSchema, fileRecordSchema, fileRefSchema } from "./files.ts";
import { CAP_LOWERINGS, forCaps, PROTOCOL_MINOR, type ServerFrame, serverFrameSchema } from "./frames.ts";

const open = (caps: string[]) => ({ role: "client", minor: PROTOCOL_MINOR, caps: new Set(caps) }) as const;
const FOLDER = "dAAAAAAAAAAAAAAAAAAAAA";
const FILE = "fAAAAAAAAAAAAAAAAAAAAA";
const first = { type: "file_put", opId: "u-1", part: 1, parts: 1, data: "aGk", total: 2, sha256: "A".repeat(43), name: "hi.txt" } as const;

describe("uploads under drive_folders", () => {
  it("are no capability of their own, and drive_folders has no minor", () => {
    expect(CAPS).not.toHaveProperty("drive_upload");
    expect(CAPS_MINOR).toBe(273);
  });

  it("file_put is unknown_frame without drive_folders", () => {
    const wire = JSON.stringify({ v: 1, ...first });
    expect(receiveClientFrame("open", wire, open([]))).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(receiveClientFrame("open", wire, open(["drive_folders"]))).toMatchObject({ ok: true });
  });

  it("names a folder on a connection that speaks drive_folders", () => {
    const wire = JSON.stringify({ v: 1, ...first, folder: FOLDER });
    expect(receiveClientFrame("open", wire, open([]))).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(receiveClientFrame("open", wire, open(["drive_folders"]))).toMatchObject({ ok: true });
  });

  it("part 1 describes the whole and later parts carry only data", () => {
    const parts = Math.ceil((FILE_PART_BYTES * 2 + 1) / FILE_PART_BYTES);
    const head = { ...first, total: FILE_PART_BYTES * 2 + 1, parts };
    expect(filePutFrameSchema.safeParse(head).success).toBe(true);
    expect(filePutFrameSchema.safeParse({ ...head, parts: 2 }).success).toBe(false);
    expect(filePutFrameSchema.safeParse({ type: "file_put", opId: "u-1", part: 2, parts, data: "aGk" }).success).toBe(true);
    expect(filePutFrameSchema.safeParse({ type: "file_put", opId: "u-1", part: 2, parts, data: "aGk", name: "x.txt" }).success).toBe(false);
    expect(filePutFrameSchema.safeParse({ ...head, part: 4 }).success).toBe(false);
    expect(filePutFrameSchema.safeParse({ ...first, sha256: undefined }).success).toBe(false);
  });
});

describe("drive_folders", () => {
  it("is a named capability with a lowering, and no minor", () => {
    expect(CAPS.drive_folders).not.toHaveProperty("minor");
    expect(CAP_LOWERINGS.some(([cap]) => cap === "drive_folders")).toBe(true);
  });

  it("the folder frames are unknown_frame without drive_folders", () => {
    const frames = [
      { type: "folder_make", opId: "m-1", name: "Taxes" },
      { type: "items_move", opId: "m-2", items: [FILE, FOLDER], to: FOLDER },
      { type: "item_rename", opId: "m-3", id: FOLDER, name: "Final" },
      { type: "items_delete", opId: "m-4", items: [FOLDER] },
    ];
    for (const frame of frames) {
      const wire = JSON.stringify({ v: 1, ...frame });
      expect(receiveClientFrame("open", wire, open([])), frame.type).toMatchObject({ ok: false, code: "unknown_frame" });
      expect(receiveClientFrame("open", wire, open(["drive_folders"])), frame.type).toMatchObject({ ok: true });
    }
  });

  it("a list of one folder is invalid_frame without drive_folders", () => {
    const wire = JSON.stringify({ v: 1, type: "files_list", requestId: "l-1", folder: FOLDER });
    expect(receiveClientFrame("open", wire, open([]))).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", wire, open(["drive_folders"]))).toMatchObject({ ok: true });
    expect(receiveClientFrame("open", JSON.stringify({ v: 1, type: "files_list", requestId: "l-1" }), open([]))).toMatchObject({ ok: true });
  });

  it("a move names 1 to 500 items, none twice", () => {
    const wire = (items: string[]) => JSON.stringify({ v: 1, type: "items_move", opId: "m-1", items });
    const caps = open(["drive_folders"]);
    expect(receiveClientFrame("open", wire([]), caps)).toMatchObject({ ok: false });
    expect(receiveClientFrame("open", wire([FILE, FILE]), caps)).toMatchObject({ ok: false });
    expect(receiveClientFrame("open", wire(Array.from({ length: 501 }, (_, i) => `f${String(i).padStart(21, "0")}`)), caps)).toMatchObject({ ok: false });
  });

  const ref = {
    id: FILE,
    name: "a.jpg",
    media: "image/jpeg",
    size: 10,
    sha256: "A".repeat(43),
    path: "Trips/Lisbon",
    source: { kind: "device" },
    at: new Date(0).toISOString(),
    waiting: false,
    words: false,
  } as const;
  const detailed = {
    ...ref,
    folder: FOLDER,
    changed: new Date(5).toISOString(),
    device: "dev-1",
    w: 4000,
    h: 3000,
    taken: new Date(1000).toISOString(),
    pages: 2,
  };

  it("a file's folder and details are lowered away, and its path stays", () => {
    expect(fileRefSchema.safeParse(detailed).success).toBe(true);
    const page = { type: "files_page", requestId: "l-1", files: [detailed], folders: [{ id: FOLDER, name: "Trips" }] } as unknown as ServerFrame;
    const lowered = forCaps(page, new Set());
    expect(lowered).toEqual({ type: "files_page", requestId: "l-1", files: [ref] });
    expect(serverFrameSchema.safeParse(lowered).success).toBe(true);
    expect(forCaps(page, new Set(["drive_folders"]))).toEqual(page);
    expect(forCaps({ type: "file", file: detailed } as ServerFrame, new Set())).toEqual({ type: "file", file: ref });
  });

  it("the folder frames are not sent to a connection that did not say drive_folders", () => {
    const folder = { type: "folder", id: FOLDER, name: "Trips", at: new Date(0).toISOString(), changed: new Date(0).toISOString(), count: 2 } as ServerFrame;
    expect(() => forCaps(folder, new Set())).toThrow();
    expect(() => forCaps({ type: "folder_gone", id: FOLDER }, new Set())).toThrow();
    expect(forCaps(folder, new Set(["drive_folders"]))).toEqual(folder);
  });

  it("a result carries the id and name made only with drive_folders", () => {
    const result = { type: "files_result", opId: "m-1", outcome: "done", id: FOLDER, name: "Taxes (2)" } as ServerFrame;
    expect(serverFrameSchema.safeParse(result).success).toBe(true);
    expect(forCaps(result, new Set())).toEqual({ type: "files_result", opId: "m-1", outcome: "done" });
    expect(serverFrameSchema.safeParse({ type: "files_result", opId: "m-1", outcome: "refused", code: "limit_reached" }).success).toBe(true);
    expect(serverFrameSchema.safeParse({ type: "files_result", opId: "m-1", outcome: "refused", code: "invalid", id: FOLDER }).success).toBe(false);
  });

  it("a record is version 1 with a path or version 2 with a folder, never both", () => {
    const base = { name: "a", media: "text/plain", size: 0, sha256: "A".repeat(43), source: { kind: "device" }, at: 0, pieces: [] };
    expect(fileRecordSchema.safeParse({ v: 1, ...base, path: "A/B" }).success).toBe(true);
    expect(fileRecordSchema.safeParse({ v: 2, ...base, folder: FOLDER, changed: 1, w: 3, h: 4 }).success).toBe(true);
    expect(fileRecordSchema.safeParse({ v: 2, ...base, path: "A/B" }).success).toBe(false);
    expect(fileRecordSchema.safeParse({ v: 1, ...base, folder: FOLDER }).success).toBe(false);
    expect(fileRecordSchema.safeParse({ v: 1, ...base, w: 3 }).success).toBe(false);
  });
});
