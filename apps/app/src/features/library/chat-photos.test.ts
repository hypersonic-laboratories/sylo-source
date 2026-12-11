// A photo sent in Chat is kept in the Library as a file (source `attachment`, a WebP). Where the Library files it is decided by what it is, not by how it got
// there: it is under Files, as every stored file is, and under Photos, where its empty state says chat photos land.
import type { FileRef } from "@sylo/protocol/client/files";
import { describe, expect, it, vi } from "vitest";

import { itemFromFile } from "./stored";
import { FILTERS, inFilter, isPicture, type LibraryFilter, type LibraryItem } from "./types";

/** How many items each filter holds, as the chips count them (words.ts `counts`, which this test does not load: it reaches the app's aliases). */
const countsOf = (items: readonly LibraryItem[]) => Object.fromEntries(FILTERS.map((f: LibraryFilter) => [f, items.filter((i) => inFilter(i, f)).length]));

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));

const file = (over: Partial<FileRef> = {}): FileRef =>
  ({
    id: "fAAAAAAAAAAAAAAAAAAAAA",
    name: "pearl-6613.webp",
    media: "image/webp",
    size: 5000,
    sha256: "x",
    at: "2026-11-03T10:00:00.000Z",
    source: { kind: "attachment" },
    waiting: false,
    words: false,
    ...over,
  }) as unknown as FileRef;

describe("a photo sent in Chat, in the Library", () => {
  const sent = itemFromFile(file());

  it("is in Photos, and in Files and Saved as before", () => {
    expect(inFilter(sent, "photos")).toBe(true);
    expect(inFilter(sent, "files")).toBe(true);
    expect(inFilter(sent, "saved")).toBe(true);
    expect(inFilter(sent, "documents")).toBe(false);
  });

  it("counts under Photos, so the chip is not zero while the Files hold pictures", () => {
    const items = [sent, itemFromFile(file({ id: "fBBBBBBBBBBBBBBBBBBBBB", name: "notes-quince.txt", media: "text/plain", source: { kind: "attachment" } }))];
    expect(countsOf(items)).toMatchObject({ files: 2, photos: 1 });
    expect(items.filter((i) => inFilter(i, "photos")).map((i) => i.title)).toEqual(["pearl-6613.webp"]);
  });

  it("is a picture whatever source put it there: a download, a device, a task", () => {
    for (const source of [{ kind: "device" }, { kind: "output" }, { kind: "download", origin: "https://example.com/a" }] as const) {
      expect(isPicture(itemFromFile(file({ name: "kettle.png", media: "image/png", source: source as FileRef["source"] })))).toBe(true);
    }
  });

  it("goes by the name when the type is vague, as every other screen reads a file", () => {
    expect(isPicture(itemFromFile(file({ name: "kettle.jpg", media: "application/octet-stream" })))).toBe(true);
  });

  it("is not a picture when it only looks like one: a PDF, a text file, an SVG (which is a page of markup)", () => {
    expect(isPicture(itemFromFile(file({ name: "a.pdf", media: "application/pdf" })))).toBe(false);
    expect(isPicture(itemFromFile(file({ name: "a.txt", media: "text/plain" })))).toBe(false);
    expect(isPicture(itemFromFile(file({ name: "a.svg", media: "image/svg+xml" })))).toBe(false);
  });

  it("is not a picture when its name says png but it is stored as markup (an SVG or a page)", () => {
    for (const media of ["image/svg+xml", "text/html", "application/xhtml+xml", "IMAGE/SVG+XML; charset=utf-8"]) {
      expect(isPicture(itemFromFile(file({ name: "kettle.png", media })))).toBe(false);
    }
    // the file still sits under Files
    expect(inFilter(itemFromFile(file({ name: "kettle.png", media: "image/svg+xml" })), "files")).toBe(true);
    expect(inFilter(itemFromFile(file({ name: "kettle.png", media: "image/svg+xml" })), "photos")).toBe(false);
  });

  it("leaves Photos empty when the Files hold no pictures", () => {
    expect(countsOf([itemFromFile(file({ name: "a.txt", media: "text/plain" }))]).photos).toBe(0);
  });
});
