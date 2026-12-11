// Capability `drive_trash`: deleted Drive items go to Trash for 30 days. Its frames go only to and from a connection that said it, and a trashed record has its own version.
import { describe, expect, it } from "vitest";
import { CAPS } from "./caps.ts";
import { receiveClientFrame } from "./codec.ts";
import { lockedRecordSchema } from "./drive-locked.ts";
import { fileRecordSchema, folderRecordSchema, TRASH_DAYS, usageFrameSchema } from "./files.ts";
import { CAP_LOWERINGS, forCaps, PROTOCOL_MINOR, type ServerFrame } from "./frames.ts";

const open = (caps: string[]) => ({ role: "client", minor: PROTOCOL_MINOR, caps: new Set(caps) }) as const;
const FILE = "fAAAAAAAAAAAAAAAAAAAAA";
const FOLDER = "dAAAAAAAAAAAAAAAAAAAAA";
const file = { name: "a.txt", media: "text/plain", size: 1, sha256: "A".repeat(43), source: { kind: "device" }, at: 1, pieces: [] } as const;
const ref = {
  id: FILE,
  name: "a.txt",
  media: "text/plain",
  size: 1,
  sha256: "A".repeat(43),
  source: { kind: "device" },
  at: "2026-11-21T00:00:00.000Z",
  waiting: false,
  words: false,
} as const;

describe("drive_trash", () => {
  it("is a capability without a minor, and Trash keeps items 30 days", () => {
    expect(CAPS.drive_trash).not.toHaveProperty("minor");
    expect(TRASH_DAYS).toBe(30);
    expect(CAP_LOWERINGS.some(([cap]) => cap === "drive_trash")).toBe(true);
  });

  it.each([
    { type: "items_trash", opId: "t-1", items: [FILE, FOLDER] },
    { type: "items_restore", opId: "t-2", items: [FOLDER] },
    { type: "trash_empty", opId: "t-3" },
    { type: "trash_empty", opId: "t-4", locked: true },
  ])("takes $type only from a connection that said it", (frame) => {
    const wire = JSON.stringify({ v: 1, ...frame });
    expect(receiveClientFrame("open", wire, open(["drive_folders"]))).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(receiveClientFrame("open", wire, open(["drive_folders", "drive_trash"]))).toMatchObject({ ok: true });
  });

  it("takes a list of Trash only from a connection that said it, and takes no time from a client", () => {
    const wire = JSON.stringify({ v: 1, type: "files_list", requestId: "r-1", folder: "trash" });
    expect(receiveClientFrame("open", wire, open(["drive_folders"]))).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", wire, open(["drive_folders", "drive_trash"]))).toMatchObject({ ok: true });
    const forged = JSON.stringify({ v: 1, type: "items_trash", opId: "t-1", items: [FILE], trashed: 1 });
    expect(receiveClientFrame("open", forged, open(["drive_trash"]))).toMatchObject({ ok: false });
  });

  it("a companion's connection is refused the frames as a device-only type", () => {
    const wire = JSON.stringify({ v: 1, type: "items_trash", opId: "t-1", items: [FILE] });
    expect(receiveClientFrame("open", wire, { ...open(["drive_trash"]), role: "companion" } as never)).toMatchObject({ ok: false });
  });

  it("a file record is version 3 exactly while trashed, a folder record version 2, a locked outer form version 2", () => {
    expect(fileRecordSchema.safeParse({ ...file, v: 2, folder: FOLDER }).success).toBe(true);
    expect(fileRecordSchema.safeParse({ ...file, v: 3, folder: FOLDER, trashed: { at: 5 } }).success).toBe(true);
    expect(fileRecordSchema.safeParse({ ...file, v: 2, folder: FOLDER, trashed: { at: 5 } }).success).toBe(false);
    expect(fileRecordSchema.safeParse({ ...file, v: 3, folder: FOLDER }).success).toBe(false);
    expect(fileRecordSchema.safeParse({ ...file, v: 3, trashed: { at: 5 }, path: "x" }).success).toBe(false);
    const folder = { name: "d", at: 1, changed: 1 };
    expect(folderRecordSchema.safeParse({ ...folder, v: 1 }).success).toBe(true);
    expect(folderRecordSchema.safeParse({ ...folder, v: 2, trashed: { at: 5 } }).success).toBe(true);
    expect(folderRecordSchema.safeParse({ ...folder, v: 1, trashed: { at: 5 } }).success).toBe(false);
    expect(folderRecordSchema.safeParse({ ...folder, v: 2 }).success).toBe(false);
    const b = "A".repeat(8);
    const locked = { locked: { lock: "A".repeat(22), kid: "A".repeat(22), wrap: b, sealed: b }, size: 1, sha256: b, pieces: [], at: 1 };
    expect(lockedRecordSchema.safeParse({ ...locked, v: 1 }).success).toBe(true);
    expect(lockedRecordSchema.safeParse({ ...locked, v: 2, trashed: { at: 5 } }).success).toBe(true);
    expect(lockedRecordSchema.safeParse({ ...locked, v: 1, trashed: { at: 5 } }).success).toBe(false);
    expect(lockedRecordSchema.safeParse({ ...locked, v: 2 }).success).toBe(false);
  });

  it("usage.trash is part of used, and parts still sum", () => {
    expect(usageFrameSchema.safeParse({ type: "usage", requestId: "r", used: 10, limit: 100, trash: 4 }).success).toBe(true);
    expect(usageFrameSchema.safeParse({ type: "usage", requestId: "r", used: 10, limit: 100, trash: 11 }).success).toBe(false);
  });

  it("is lowered away for a connection that did not say it", () => {
    const file1: ServerFrame = { type: "file", file: { ...ref, trashed: 5 } };
    expect(forCaps(file1, new Set(["drive_trash"]))).toEqual(file1);
    expect(forCaps(file1, new Set())).toEqual({ type: "file", file: ref });
    const usage: ServerFrame = { type: "usage", requestId: "r", used: 10, limit: 100, trash: 4 };
    expect(forCaps(usage, new Set())).toEqual({ type: "usage", requestId: "r", used: 10, limit: 100 });
    const folder: ServerFrame = { type: "folder", id: FOLDER, name: "d", at: ref.at, changed: ref.at, count: 0, trashed: 5 };
    expect(forCaps(folder, new Set(["drive_folders"]))).not.toHaveProperty("trashed");
  });
});
