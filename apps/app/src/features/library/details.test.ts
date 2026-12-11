// What the Details sheet and pane list: only what is known. A file, a picture with its pixels and date taken, a PDF with its pages, an upload with its device.
import { describe, expect, it } from "vitest";

import { detailRows, folderRows, fromLine } from "./details";
import { buildTree } from "./drive-tree";
import { takenFrom } from "./taken";
import type { LibraryItem } from "./types";

const NOW = Date.UTC(2026, 10, 11, 15, 0, 0);
const tree = buildTree([
  { id: "trips", name: "Trips", at: NOW - 3 * 86_400_000, changed: NOW - 86_400_000 },
  { id: "mtl", name: "Montreal", parent: "trips" },
]);

const stored = (over: Record<string, unknown> = {}, file: Record<string, unknown> = {}) =>
  ({
    id: "f1",
    kind: "document",
    title: "Porter receipt.pdf",
    by: "you",
    addedAt: NOW - 86_400_000,
    inFolder: "mtl",
    source: { kind: "stored", at: 0, line: "Added from a device" },
    remote: { kind: "file", id: "f1" },
    file: { name: "Porter receipt.pdf", mime: "application/pdf", path: "Files", bytes: 2_400_000, ...file },
    document: { format: "PDF", label: "PDF", pages: 0, excerpt: "", body: "" },
    ...over,
  }) as LibraryItem;

const row = (rows: ReturnType<typeof detailRows>, label: string) => rows.find((r) => r.label === label);

describe("a file's details", () => {
  it("lists what it is, where it is and where it came from", () => {
    const rows = detailRows(stored(), tree, NOW);
    expect(rows.map((r) => r.label)).toEqual(["Kind", "Size", "Where", "Added", "From"]);
    expect(row(rows, "Kind")?.value).toBe("PDF");
    expect(row(rows, "Size")?.value).toBe("2.4 MB");
    expect(row(rows, "Where")).toEqual({ label: "Where", value: "Drive › Trips › Montreal", goes: { folder: "mtl" } });
    expect(row(rows, "From")?.value).toBe("Added from a device");
  });

  it("puts a file at the top in the Drive", () => {
    const { inFolder: _in, ...top } = stored() as LibraryItem & { inFolder?: string };
    expect(row(detailRows(top as LibraryItem, tree, NOW), "Where")).toMatchObject({ value: "Drive", goes: { folder: null } });
  });

  it("adds a picture's pixels and date taken, only when they are known", () => {
    const pic = stored({ title: "Pepper.jpg" }, { name: "Pepper.jpg", mime: "image/jpeg", px: { w: 4032, h: 3024 }, taken: NOW - 9 * 86_400_000 });
    const rows = detailRows(pic, tree, NOW);
    expect(row(rows, "Dimensions")?.value).toBe("4032 × 3024");
    expect(row(rows, "Date taken")?.value).toMatch(/^Mon, Nov\s[23]$/);
    const bare = detailRows(stored({}, { mime: "image/jpeg" }), tree, NOW);
    expect(row(bare, "Dimensions")).toBeUndefined();
    expect(row(bare, "Date taken")).toBeUndefined();
  });

  it("adds a PDF's pages and when it last changed", () => {
    const rows = detailRows(stored({}, { pages: 6, changed: NOW - 3_600_000 }), tree, NOW);
    expect(row(rows, "Pages")?.value).toBe("6");
    expect(row(rows, "Changed")?.value).toMatch(/^(Today|Yesterday) at /);
    expect(row(detailRows(stored(), tree, NOW), "Pages")).toBeUndefined();
  });

  it("says an upload came from a device, by name when there is one", () => {
    const up = stored({}, { device: "dev-1" });
    expect(fromLine(up)).toBe("Uploaded from another device");
    expect(fromLine(up, (id) => (id === "dev-1" ? "Jack’s iPhone" : undefined))).toBe("Uploaded from Jack’s iPhone");
    expect(row(detailRows(up, tree, NOW), "From")?.value).toBe("Uploaded from another device");
  });

  it("gives a link its address and no size", () => {
    const link = {
      id: "l1",
      kind: "link",
      title: "Casa Lume",
      by: "you",
      addedAt: NOW,
      source: { kind: "chat", at: NOW, quote: "save this" },
      link: { url: "https://casalume.example.com", domain: "casalume.example.com" },
    } as LibraryItem;
    const rows = detailRows(link, tree, NOW);
    expect(row(rows, "Address")?.value).toBe("https://casalume.example.com");
    expect(row(rows, "Size")).toBeUndefined();
    expect(row(rows, "From")?.value).toBe("Chat: “save this”");
  });
});

describe("a folder's details", () => {
  it("says what it holds at every level, where it is and when", () => {
    const files = [stored({ inFolder: "mtl" }), stored({ id: "f2", inFolder: "trips" }, { bytes: 600_000 })];
    const rows = folderRows(tree.node("trips") as never, tree, files, NOW);
    expect(rows.map((r) => r.label)).toEqual(["Kind", "Holds", "Where", "Added", "Changed"]);
    expect(row(rows, "Holds")?.value).toBe("1 folder, 2 files (3 MB)");
    expect(row(rows, "Where")).toMatchObject({ value: "Drive", goes: { folder: null } });
    expect(folderRows(tree.node("mtl") as never, tree, [], NOW).find((r) => r.label === "Holds")?.value).toBe("Nothing yet");
  });
});

describe("a photo's date taken", () => {
  it("reads the camera's EXIF stamp as local time", () => {
    expect(takenFrom({ DateTimeOriginal: "2026:09:14 18:03:12" })).toBe(new Date(2026, 8, 14, 18, 3, 12).getTime());
    expect(takenFrom({ DateTimeDigitized: "2026:09:14 18:03:12" })).toBe(new Date(2026, 8, 14, 18, 3, 12).getTime());
  });

  it("never invents one", () => {
    expect(takenFrom(undefined)).toBeUndefined();
    expect(takenFrom({})).toBeUndefined();
    expect(takenFrom({ DateTimeOriginal: "yesterday" })).toBeUndefined();
    expect(takenFrom({ DateTimeOriginal: 12 })).toBeUndefined();
  });
});
