// A picture your Sylo made, in the Library: a photo whose WebP is fetched by id, listed with the documents and shown as a tile, not as a Markdown document.
import type { ArtifactRef } from "@sylo/protocol/client/artifacts";
import { describe, expect, it, vi } from "vitest";

import { isKeptItem, libraryToKeep } from "./cached";
import { createLibraryStore, type LibrarySourceApi } from "./library-store";
import { itemFromDocument, itemFromPicture, itemFromRef, photoOfPicture } from "./stored";
import { inFilter } from "./types";

// the cache's own shelf (MMKV) is a native module, and ./cached.ts reaches it
vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));

const AT = Date.UTC(2026, 9, 26, 12, 0, 0);
const ref = (over: Partial<ArtifactRef> = {}): ArtifactRef => ({
  id: "AAAAAAAAAAAAAAAAAAAAAA",
  kind: "picture",
  format: "webp",
  title: "A purple sunset over rolling hills",
  version: 1,
  state: "ready",
  excerpt: "512x384",
  bytes: 4000,
  at: "2026-10-26T09:00:00.000Z",
  changedAt: "2026-10-26T09:05:00.000Z",
  kept: false,
  ...over,
});
const doc = ref({ id: "BBBBBBBBBBBBBBBBBBBBBB", kind: "document", format: "md", title: "Lisbon trip plan", excerpt: "# Lisbon" });

describe("a picture as a Library item", () => {
  it("is a photo in the picture's proportions, held by the document that has its WebP", () => {
    const item = itemFromPicture(ref());
    expect(item).toMatchObject({
      kind: "photo",
      id: "doc-AAAAAAAAAAAAAAAAAAAAAA",
      title: "A purple sunset over rolling hills",
      by: "sylo",
      remote: { kind: "document", id: "AAAAAAAAAAAAAAAAAAAAAA" },
      photo: { width: 512, height: 384 },
    });
    // no pixels yet: they are fetched when a tile draws it
    expect(item.photo.image).toEqual({ uri: "" });
  });

  it("is a .webp file of the size the WebP is (the body is its base64 text)", () => {
    expect(itemFromPicture(ref()).file).toEqual({ name: "A purple sunset over rolling hills.webp", mime: "image/webp", path: "Pictures", bytes: 3000 });
  });

  it("is in Photos, and not in Documents or Files", () => {
    const item = itemFromPicture(ref());
    expect(inFilter(item, "photos")).toBe(true);
    expect(inFilter(item, "documents")).toBe(false);
    expect(inFilter(item, "files")).toBe(false);
  });

  it("is yours (Saved) once you kept it, and your Sylo's before", () => {
    expect(itemFromPicture(ref({ kept: true })).by).toBe("you");
    expect(itemFromPicture(ref({ kept: false })).by).toBe("sylo");
  });

  it("is the same item when it was saved from a chat card, so the next read replaces it rather than doubling it", () => {
    const saved = photoOfPicture({ id: "AAAAAAAAAAAAAAAAAAAAAA", title: "A sunset", width: 512, height: 384, bytes: 4000, at: AT, kept: true });
    expect(saved.id).toBe(itemFromPicture(ref()).id);
    expect(saved.by).toBe("you");
  });

  it("is a size of 1 by 1 for an excerpt that says none, never a crash", () => {
    expect(itemFromPicture(ref({ excerpt: "" })).photo).toMatchObject({ width: 1, height: 1 });
  });
});

describe("a ref by its kind", () => {
  it("is a Markdown document for a document, as it was", () => {
    expect(itemFromRef(doc)).toEqual(itemFromDocument(doc));
    expect(itemFromRef(doc).kind).toBe("document");
  });

  it("is a photo for a picture", () => {
    expect(itemFromRef(ref()).kind).toBe("photo");
  });

  it("is a plain file row for a kind a later version adds", () => {
    const later = itemFromRef({ ...ref(), kind: "sheet", format: "csv", title: "Budget" } as unknown as ArtifactRef);
    expect(later).toMatchObject({ kind: "document", title: "Budget", file: { name: "Budget", bytes: 4000 }, document: { format: "File", label: "CSV" } });
  });
});

describe("the list for the next launch", () => {
  it("keeps a picture's tile saved from a chat, which draws a quiet frame until its WebP is fetched", () => {
    const item = photoOfPicture(
      { id: "AAAAAAAAAAAAAAAAAAAAAA", title: "A sunset", width: 512, height: 384, bytes: 4000, at: AT, kept: true },
      { kind: "chat", at: AT, quote: "a sunset" },
    );
    expect(isKeptItem(JSON.parse(JSON.stringify(item)))).toBe(true);
    expect(libraryToKeep([item]).items).toHaveLength(1);
  });
});

describe("reading the library", () => {
  it("lists documents, pictures and a kind it doesn't know side by side", async () => {
    const source: LibrarySourceApi = {
      files: async () => [],
      documents: async () => [doc, ref(), { ...ref({ id: "CCCCCCCCCCCCCCCCCCCCCC" }), kind: "sheet", format: "csv" } as unknown as ArtifactRef],
      removeFile: async () => "done",
      removeDocument: async () => "done",
    };
    const store = createLibraryStore({ initial: [], loading: true, samples: false, source, build: () => [], now: () => AT });
    expect(await store.getState().refresh()).toBe(true);
    const kinds = store
      .getState()
      .items.map((i) => [i.id, i.kind])
      .sort();
    expect(kinds).toEqual([
      ["doc-AAAAAAAAAAAAAAAAAAAAAA", "photo"],
      ["doc-BBBBBBBBBBBBBBBBBBBBBB", "document"],
      ["doc-CCCCCCCCCCCCCCCCCCCCCC", "document"],
    ]);
  });
});
