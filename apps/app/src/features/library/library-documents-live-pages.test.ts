// The live source's page path through the store: the real `documentLibraryPages` over a fake connection hands every page, an empty one included, to the store.
import type { ArtifactRef } from "@sylo/protocol/client/artifacts";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { DocumentsEvent } from "@/core/chat/store";

const held = vi.hoisted(() => ({ chat: undefined as unknown, files: undefined as unknown }));

vi.mock("@/core/files/files", () => ({
  fileLibrary: async () => held.files,
  fileTree: async () => (held.files === undefined ? undefined : { files: held.files, folders: [] }),
  itemsDelete: async () => "done",
  fileUsage: async () => undefined,
  fileBytes: async () => ({ kind: "refused", code: "unavailable" }),
  fileDelete: async () => "done",
  appClear: async () => "failed",
}));
vi.mock("@/features/chat/live-chat", () => ({ liveChat: () => ({ chat: held.chat }) }));

import { createLibraryStore } from "./library-store";
import { liveSource } from "./live-source";

const AT = Date.UTC(2026, 10, 11, 12, 0, 0);
const doc = (n: number) =>
  ({
    id: `d${n}`.padEnd(22, "A"),
    kind: "document",
    format: "md",
    title: `Doc ${n}`,
    version: 1,
    bytes: 1,
    state: "ready",
    kept: true,
    excerpt: "",
    at: new Date(AT - n).toISOString(),
    changedAt: new Date(AT - n).toISOString(),
  }) as unknown as ArtifactRef;

/** A connection that answers each `artifacts_list` with the next of `pages`, the cursor being the page's number. */
function connection(pages: ArtifactRef[][]) {
  const listeners = new Set<(event: DocumentsEvent) => void>();
  return {
    takesDocuments: true,
    takesFiles: true,
    getSnapshot: () => ({ isOpen: true, status: { kind: "open" } }),
    subscribe: () => () => undefined,
    onDocuments: (listener: (event: DocumentsEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    listDocuments: (requestId: string, cursor?: string) => {
      const at = cursor === undefined ? 0 : Number(cursor);
      const event = {
        kind: "artifacts_page",
        requestId,
        outcome: "answered",
        artifacts: pages[at] ?? [],
        ...(at + 1 < pages.length ? { next: String(at + 1) } : {}),
      };
      queueMicrotask(() => {
        for (const listener of [...listeners]) listener(event as unknown as DocumentsEvent);
      });
    },
  };
}

const storeOf = () =>
  createLibraryStore({
    initial: [],
    loading: true,
    samples: false,
    source: liveSource,
    build: () => [],
    now: () => AT,
  });

beforeEach(() => {
  held.files = undefined;
});

describe("the live source's pages through the store", () => {
  it("keeps the bones when the files are unread and the Drive holds no documents (an empty first page)", async () => {
    held.chat = connection([[]]);
    const store = storeOf();
    expect(await store.getState().refresh()).toBe(false);
    expect(store.getState().loading).toBe(true);
    expect(store.getState().items).toEqual([]);
  });

  it("shows the pages as they come, and the whole list at the end", async () => {
    held.chat = connection([[doc(1), doc(2)], [doc(3)], [doc(4)]]);
    held.files = [];
    const store = storeOf();
    expect(await store.getState().refresh()).toBe(true);
    // the read answered on the first page; the rest is read on in the background
    expect(store.getState().items.length).toBeGreaterThanOrEqual(2);
    await vi.waitFor(() => expect(store.getState().documentsMore).toBeNull());
    expect(store.getState().items.map((i) => i.title)).toEqual(["Doc 1", "Doc 2", "Doc 3", "Doc 4"]);
  });
});
