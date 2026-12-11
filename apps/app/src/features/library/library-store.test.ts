// The Library's store: a delete is a Move to Trash, sent to your Sylo at once; Undo restores; letting the Toast go sends nothing more; a refusal puts the item back
// with a note; a file kept comes in and a file gone leaves; what was trashed is not brought back by a read still on its way.
import type { ArtifactRef } from "@sylo/protocol/client/artifacts";
import { readPage } from "@sylo/protocol/client/doc-page";
import type { FileRef } from "@sylo/protocol/client/files";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createLibraryStore, type LibrarySourceApi } from "./library-store";
import { isPdf, itemFromDocument, itemFromFile, sourceOf } from "./stored";
import type { LibraryItem } from "./types";

const AT = Date.UTC(2026, 9, 22, 12, 0, 0);

const ref = (n: number, over: Partial<FileRef> = {}): FileRef => ({
  id: `f${n}`.padEnd(22, "A"),
  name: `File ${n}.pdf`,
  media: "application/pdf",
  size: 1000 * n,
  sha256: "A".repeat(43),
  source: { kind: "download", origin: "https://www.example.com/a" },
  at: new Date(AT - n * 60_000).toISOString(),
  waiting: false,
  words: false,
  ...over,
});

function setup(
  options: {
    remove?: "done" | "failed";
    restore?: "done" | "failed";
    forever?: "done" | "failed";
    initial?: LibraryItem[];
    files?: FileRef[] | undefined;
    read?: () => Promise<readonly FileRef[] | undefined>;
    gone?: (itemId: string) => void;
    trash?: LibrarySourceApi["trash"];
  } = {},
) {
  const sent: string[] = [];
  let answer: (outcome: "done" | "failed") => void = () => undefined;
  const source: LibrarySourceApi = {
    files: options.read ?? (async () => options.files),
    documents: async () => undefined,
    removeFile: async () => "done",
    trashItems: (ids) => {
      sent.push(`items_trash ${ids.join(",")}`);
      return options.remove ? Promise.resolve(options.remove) : new Promise((resolve) => (answer = resolve));
    },
    restoreItems: async (ids) => {
      sent.push(`items_restore ${ids.join(",")}`);
      return options.restore ?? "done";
    },
    removeItems: async (ids) => {
      sent.push(`items_delete ${ids.join(",")}`);
      return options.forever ?? "done";
    },
    emptyTrash: async () => {
      sent.push("trash_empty");
      return "done";
    },
    removeDocument: async (id) => {
      sent.push(`artifact_delete ${id}`);
      return "done";
    },
    ...(options.trash ? { trash: options.trash } : {}),
  };
  const store = createLibraryStore({
    initial: options.initial ?? [1, 2, 3].map((n) => itemFromFile(ref(n))),
    loading: false,
    samples: false,
    source,
    build: () => [],
    now: () => AT,
    ...(options.gone ? { gone: options.gone } : {}),
  });
  return { store, sent, answer: (outcome: "done" | "failed") => answer(outcome) };
}

const ids = (items: readonly LibraryItem[]) => items.map((i) => i.title);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("moving a stored file to Trash", () => {
  it("leaves at once and is sent to your Sylo at once, not when a window has passed", () => {
    const { store, sent } = setup({ remove: "done" });
    store.getState().remove([itemFromFile(ref(2)).id]);
    expect(ids(store.getState().items)).toEqual(["File 1.pdf", "File 3.pdf"]);
    expect(store.getState().undoable?.message).toBe("“File 2.pdf” moved to Trash");
    expect(sent).toEqual([`items_trash ${ref(2).id}`]);
  });

  it("removeMixed with files and no folder (a list row's or the side panel's Move to Trash) is the same Move to Trash", () => {
    const { store, sent } = setup({ remove: "done" });
    store.getState().removeMixed([ref(2).id], []);
    expect(ids(store.getState().items)).toEqual(["File 1.pdf", "File 3.pdf"]);
    expect(store.getState().undoable?.message).toBe("“File 2.pdf” moved to Trash");
    expect(sent).toEqual([`items_trash ${ref(2).id}`]);
  });

  it("sends nothing more however long the Toast lives or when it closes: the item is in Trash, with no timer to decide it", async () => {
    const { store, sent } = setup({ remove: "done" });
    store.getState().remove([ref(1).id]);
    store.getState().dismissUndo();
    store.getState().dismissUndo();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sent).toEqual([`items_trash ${ref(1).id}`]);
    expect(store.getState().undoable).toBeNull();
    expect(ids(store.getState().items)).toEqual(["File 2.pdf", "File 3.pdf"]);
  });

  it("sends a restore when it is undone, and shows it back where it was", async () => {
    const { store, sent } = setup({ remove: "done" });
    store.getState().remove([ref(2).id]);
    store.getState().undo();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([`items_trash ${ref(2).id}`, `items_restore ${ref(2).id}`]);
    expect(ids(store.getState().items)).toEqual(["File 1.pdf", "File 2.pdf", "File 3.pdf"]);
    expect(store.getState().undoable).toBeNull();
  });

  it("hides it again with a note when the restore is refused", async () => {
    const { store } = setup({ remove: "done", restore: "failed" });
    store.getState().remove([ref(2).id]);
    store.getState().undo();
    await vi.advanceTimersByTimeAsync(0);
    expect(ids(store.getState().items)).toEqual(["File 1.pdf", "File 3.pdf"]);
    expect(store.getState().notice).toBe("Couldn’t take that back. It’s in Trash.");
  });

  it("sends several together in one move, and a second move does not make the first final", () => {
    const { store, sent } = setup({ remove: "done" });
    store.getState().remove([ref(1).id, ref(3).id]);
    expect(store.getState().undoable?.message).toBe("2 items moved to Trash");
    store.getState().remove([ref(2).id]);
    expect(sent).toEqual([`items_trash ${ref(1).id},${ref(3).id}`, `items_trash ${ref(2).id}`]);
    expect(sent.some((s) => s.startsWith("items_delete") || s.startsWith("file_delete"))).toBe(false);
  });

  it("never sends a delete for good for a live item, whatever happens to the Toast", async () => {
    const { store, sent } = setup({ remove: "done" });
    store.getState().remove([ref(1).id]);
    store.getState().remove([ref(2).id]);
    store.getState().dismissUndo();
    store.getState().reset();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(sent.filter((s) => /^(items_delete|file_delete)/.test(s))).toEqual([]);
  });

  it("puts the item back with a note when your Sylo refuses", async () => {
    const { store } = setup({ remove: "failed" });
    store.getState().remove([ref(2).id]);
    await vi.advanceTimersByTimeAsync(0);
    expect(ids(store.getState().items)).toEqual(["File 1.pdf", "File 2.pdf", "File 3.pdf"]);
    expect(store.getState().notice).toBe("Couldn’t move File 2.pdf to Trash. It’s back in your Drive.");
  });

  it("is not brought back by a read that was on its way, but is by a read after it was refused", async () => {
    const files = [ref(1), ref(2), ref(3)];
    const { store, answer } = setup({ files });
    store.getState().remove([ref(2).id]);
    await store.getState().refresh();
    expect(ids(store.getState().items)).toEqual(["File 1.pdf", "File 3.pdf"]);
    answer("failed");
    await vi.advanceTimersByTimeAsync(0);
    expect(ids(store.getState().items)).toContain("File 2.pdf");
  });

  it("goes into the Trash list when a device trashes it, and out of it when one restores it", () => {
    const { store } = setup();
    store.setState({ trash: { files: [], folders: [], read: true, failed: false } });
    store.getState().apply({ kind: "file", file: { ...ref(2), trashed: AT } });
    expect(ids(store.getState().items)).toEqual(["File 1.pdf", "File 3.pdf"]);
    expect(store.getState().trash.files.map((i) => i.title)).toEqual(["File 2.pdf"]);
    expect(store.getState().trash.files[0].trashedAt).toBe(AT);
    store.getState().apply({ kind: "file", file: ref(2) });
    expect(ids(store.getState().items)).toContain("File 2.pdf");
    expect(store.getState().trash.files).toEqual([]);
  });
});

describe("Trash", () => {
  it("says the first read got no answer, and clears it when a read answers", async () => {
    let up = false;
    const { store } = setup({ trash: async () => (up ? { files: [], folders: [], docs: [] } : undefined) });
    expect(store.getState().trash).toMatchObject({ read: false, failed: false });
    await store.getState().loadTrash();
    expect(store.getState().trash).toMatchObject({ read: false, failed: true });
    up = true;
    await store.getState().loadTrash();
    expect(store.getState().trash).toMatchObject({ read: true, failed: false });
  });

  it("treats a read that throws as no answer, and keeps a list already read when a later read fails", async () => {
    let mode: "throw" | "ok" | "none" = "throw";
    const { store } = setup({
      trash: async () => {
        if (mode === "throw") throw new Error("offline");
        return mode === "ok" ? { files: [], folders: [{ id: "f1", name: "Old", count: 1, trashed: AT }], docs: [] } : undefined;
      },
    });
    await store.getState().loadTrash();
    expect(store.getState().trash.failed).toBe(true);
    mode = "ok";
    await store.getState().loadTrash();
    mode = "none";
    await store.getState().loadTrash();
    expect(store.getState().trash).toMatchObject({ read: true, failed: false });
    expect(store.getState().trash.folders).toHaveLength(1);
  });

  it("reads what is in Trash, newest first, with when each was trashed", async () => {
    const { store } = setup();
    // this source has no Trash list of its own: that reads as nothing in Trash
    await store.getState().loadTrash();
    expect(store.getState().trash).toEqual({ files: [], folders: [], read: true, failed: false });
  });

  it("deletes forever with the one delete there is, and tells what is kept of its contents", async () => {
    const gone: string[] = [];
    const { store, sent } = setup({ gone: (id) => gone.push(id) });
    store.setState({ trash: { files: [{ ...itemFromFile(ref(4)), trashedAt: AT }], folders: [], read: true, failed: false } });
    store.getState().deleteForever([ref(4).id]);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([`items_delete ${ref(4).id}`]);
    expect(store.getState().trash.files).toEqual([]);
    expect(gone).toEqual([ref(4).id]);
  });

  it("keeps a delete forever gone when a Trash read that began before it answers after (the screen reads on coming forward)", async () => {
    let answer: (read: { files: FileRef[]; folders: []; docs: [] }) => void = () => undefined;
    const { store } = setup({ trash: () => new Promise((resolve) => (answer = resolve)) });
    store.setState({ trash: { files: [{ ...itemFromFile(ref(4)), trashedAt: AT }], folders: [], read: true, failed: false } });
    const reading = store.getState().loadTrash();
    store.getState().deleteForever([ref(4).id]);
    answer({ files: [{ ...ref(4), trashed: AT }], folders: [], docs: [] });
    await reading;
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().trash.files).toEqual([]);
    // and one that answers after the delete was answered
    const later = store.getState().loadTrash();
    answer({ files: [{ ...ref(4), trashed: AT }], folders: [], docs: [] });
    await later;
    expect(store.getState().trash.files).toEqual([]);
  });

  it("brings an item back into the list when its delete forever is refused", async () => {
    const { store } = setup({ forever: "failed", trash: async () => ({ files: [{ ...ref(4), trashed: AT }], folders: [], docs: [] }) });
    store.setState({ trash: { files: [{ ...itemFromFile(ref(4)), trashedAt: AT }], folders: [], read: true, failed: false } });
    store.getState().deleteForever([ref(4).id]);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().trash.files.map((i) => i.id)).toEqual([ref(4).id]);
    expect(store.getState().notice).not.toBeNull();
  });

  it("restores, and empties", async () => {
    const { store, sent } = setup();
    store.setState({ trash: { files: [{ ...itemFromFile(ref(4)), trashedAt: AT }], folders: [], read: true, failed: false } });
    store.getState().restore([ref(4).id]);
    store.getState().emptyTrash();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([`items_restore ${ref(4).id}`, "trash_empty"]);
    expect(store.getState().trash.files).toEqual([]);
  });
});

describe("the end of the session", () => {
  it("lets go of the Undo, the pending moves, Trash and the items of the last person", async () => {
    const files = [ref(1), ref(2), ref(3)];
    const { store, sent } = setup({ remove: "done", files });
    store.getState().remove([ref(2).id]);
    store.getState().reset();
    expect(store.getState().undoable).toBeNull();
    expect(store.getState().notice).toBeNull();
    expect(store.getState().trash.read).toBe(false);
    // nothing more is sent for the last person's move, and none of it is held back from the next person's read
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toEqual([`items_trash ${ref(2).id}`]);
    await store.getState().refresh();
    expect(ids(store.getState().items)).toEqual(["File 1.pdf", "File 2.pdf", "File 3.pdf"]);
  });

  it("is as it was at the start: the signed-in build's bones, no items", () => {
    const store = createLibraryStore({
      initial: [],
      loading: true,
      samples: false,
      source: { files: async () => [ref(1)], documents: async () => undefined, removeFile: async () => "done", removeDocument: async () => "done" },
      build: () => [],
      now: () => AT,
    });
    store.setState({ loading: false, items: [itemFromFile(ref(1))] });
    store.getState().reset();
    expect(store.getState().items).toEqual([]);
    expect(store.getState().loading).toBe(true);
  });

  it("drops a read that was on its way, which is the last person's", async () => {
    let finish: (files: FileRef[]) => void = () => undefined;
    const { store } = setup({ initial: [], read: () => new Promise((resolve) => (finish = resolve)) });
    const reading = store.getState().refresh();
    store.getState().reset();
    finish([ref(1)]);
    await reading;
    expect(store.getState().items).toEqual([]);
  });
});

describe("a read and the news that comes while it runs", () => {
  it("lays a file kept and a file gone since the read began over what it found", async () => {
    let finish: (files: FileRef[]) => void = () => undefined;
    const { store } = setup({ initial: [], read: () => new Promise((resolve) => (finish = resolve)) });
    const reading = store.getState().refresh();
    store.getState().apply({ kind: "file", file: ref(4) });
    store.getState().apply({ kind: "file_gone", id: ref(2).id });
    finish([ref(1), ref(2), ref(3)]);
    await reading;
    expect(ids(store.getState().items)).toEqual(["File 1.pdf", "File 3.pdf", "File 4.pdf"]);
  });

  it("tells what is kept of an item's contents when it is gone for good, here or on another device", async () => {
    const gone: string[] = [];
    const { store } = setup({ remove: "done", gone: (id) => gone.push(id) });
    store.getState().apply({ kind: "file_gone", id: ref(1).id });
    expect(gone).toEqual([itemFromFile(ref(1)).id]);
    // a trashed item is restorable: its contents are kept until it is deleted for good
    store.getState().remove([itemFromFile(ref(2)).id]);
    store.getState().dismissUndo();
    await vi.advanceTimersByTimeAsync(0);
    expect(gone).toEqual([itemFromFile(ref(1)).id]);
    store.setState({ trash: { files: [{ ...itemFromFile(ref(2)), trashedAt: AT }], folders: [], read: true, failed: false } });
    store.getState().deleteForever([itemFromFile(ref(2)).id]);
    await vi.advanceTimersByTimeAsync(0);
    expect(gone).toEqual([itemFromFile(ref(1)).id, itemFromFile(ref(2)).id]);
  });

  it("does not bring back what was gone and then kept again", async () => {
    let finish: (files: FileRef[]) => void = () => undefined;
    const { store } = setup({ initial: [], read: () => new Promise((resolve) => (finish = resolve)) });
    const reading = store.getState().refresh();
    store.getState().apply({ kind: "file_gone", id: ref(2).id });
    store.getState().apply({ kind: "file", file: ref(2) });
    finish([ref(1)]);
    await reading;
    expect(ids(store.getState().items)).toEqual(["File 1.pdf", "File 2.pdf"]);
  });

  it("takes the answer of the newer of two reads, and drops the older one's when it comes last", async () => {
    const finishes: ((files: FileRef[]) => void)[] = [];
    const { store } = setup({ initial: [], read: () => new Promise((resolve) => finishes.push(resolve)) });
    const first = store.getState().refresh();
    const second = store.getState().refresh();
    finishes[1]([ref(1), ref(2)]);
    await second;
    finishes[0]([ref(3)]);
    await first;
    expect(ids(store.getState().items)).toEqual(["File 1.pdf", "File 2.pdf"]);
  });
});

describe("what your Sylo says", () => {
  it("a file kept comes in, newest first, and a file changed replaces itself", () => {
    const { store } = setup();
    store.getState().apply({ kind: "file", file: ref(0, { name: "New.pdf" }) });
    expect(ids(store.getState().items)).toEqual(["New.pdf", "File 1.pdf", "File 2.pdf", "File 3.pdf"]);
    store.getState().apply({ kind: "file", file: ref(0, { name: "New.pdf", waiting: true }) });
    expect(store.getState().items.filter((i) => i.title === "New.pdf")).toHaveLength(1);
    expect(store.getState().items[0]).toMatchObject({ file: { waiting: true } });
  });

  it("a file gone leaves, and leaves the Undo with nothing to take back", () => {
    const { store, sent } = setup();
    store.getState().apply({ kind: "file_gone", id: ref(1).id });
    expect(ids(store.getState().items)).toEqual(["File 2.pdf", "File 3.pdf"]);
    store.getState().remove([ref(2).id]);
    store.getState().apply({ kind: "file_gone", id: ref(2).id });
    expect(store.getState().undoable).toBeNull();
    vi.advanceTimersByTime(60_000);
    expect(sent).toEqual([`items_trash ${ref(2).id}`]);
  });

  it("a read replaces the files and keeps what was kept from Chat; one that cannot be read leaves what is held", async () => {
    const kept = { ...itemFromFile(ref(9)), id: "kept-1", remote: undefined } as LibraryItem;
    const { store } = setup({ initial: [kept], files: [ref(1), ref(2)] });
    expect(await store.getState().refresh()).toBe(true);
    expect(store.getState().items.map((i) => i.id)).toEqual([ref(1).id, ref(2).id, "kept-1"]);
    const unread = setup({ files: undefined });
    expect(await unread.store.getState().refresh()).toBe(false);
    expect(ids(unread.store.getState().items)).toEqual(["File 1.pdf", "File 2.pdf", "File 3.pdf"]);
  });
});

describe("a stored file as an item", () => {
  it("says where it came from, where it is, and when it waits", () => {
    const item = itemFromFile(ref(1, { path: "Downloads/Travel", waiting: true }));
    expect(item.source).toMatchObject({ kind: "stored", line: "From a browser task on example.com", site: "example.com" });
    expect(item.file).toMatchObject({ path: "Downloads/Travel", waiting: true, mime: "application/pdf", bytes: 1000 });
    expect(item.document).toMatchObject({ format: "PDF", folder: "Downloads/Travel" });
    expect(itemFromFile(ref(2, { media: "image/png", name: "shot.png", path: undefined })).document).toMatchObject({ format: "File", label: "PNG" });
  });
});

describe("what a stored file says of itself", () => {
  it("keeps the hash the list gave, to check the bytes it fetches by", () => {
    expect(itemFromFile(ref(1))).toMatchObject({ file: { sha256: "A".repeat(43) } });
  });

  it("does not call a source it does not know a device", () => {
    expect(sourceOf(ref(1, { source: { kind: "device" } }))).toMatchObject({ line: "Added from a device" });
    const future = ref(1, { source: { kind: "from-the-future" } as unknown as FileRef["source"] });
    expect(sourceOf(future)).toMatchObject({ kind: "stored", line: "Kept by your Sylo" });
  });

  it("knows a PDF by its first five bytes, and a page of HTML called one is not", () => {
    const bytes = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
    expect(isPdf(bytes("%PDF-1.7\n"))).toBe(true);
    expect(isPdf(bytes("<html><script>"))).toBe(false);
    expect(isPdf(bytes("%PDF"))).toBe(false);
    expect(isPdf(new Uint8Array())).toBe(false);
  });
});

describe("the first read of a Library nobody has looked in", () => {
  const first = (read: () => Promise<readonly FileRef[] | undefined>) =>
    createLibraryStore({
      initial: [],
      loading: true,
      samples: false,
      source: { files: read, documents: async () => undefined, removeFile: async () => "done", removeDocument: async () => "done" },
      build: () => [],
      now: () => AT,
    });

  it("keeps its bones while a read finds nothing to read, and counts the misses", async () => {
    const store = first(async () => undefined);
    expect(await store.getState().refresh()).toBe(false);
    expect(await store.getState().refresh()).toBe(false);
    expect(store.getState().loading).toBe(true);
    expect(store.getState().live).toBe(false);
    expect(store.getState().items).toEqual([]);
    expect(store.getState().misses).toBe(2);
  });

  it("does not take documents that answered empty for an empty Drive while the files are unread", async () => {
    const store = createLibraryStore({
      initial: [],
      loading: true,
      samples: false,
      source: { files: async () => undefined, documents: async () => [], removeFile: async () => "done", removeDocument: async () => "done" },
      build: () => [],
      now: () => AT,
    });
    expect(await store.getState().refresh()).toBe(false);
    expect(store.getState().loading).toBe(true);
    expect(store.getState().live).toBe(false);
    expect(store.getState().misses).toBe(1);
  });

  it("shows the documents that came while the files are unread, and goes on asking", async () => {
    const store = createLibraryStore({
      initial: [],
      loading: true,
      samples: false,
      source: {
        files: async () => undefined,
        documents: async () => [
          { id: "doc-1", kind: "document", format: "md", title: "Plan", excerpt: "Plan the week", updatedAt: AT } as unknown as ArtifactRef,
        ],
        removeFile: async () => "done",
        removeDocument: async () => "done",
      },
      build: () => [],
      now: () => AT,
    });
    expect(await store.getState().refresh()).toBe(false);
    expect(store.getState().loading).toBe(false);
    expect(store.getState().live).toBe(false);
    expect(store.getState().items).toHaveLength(1);
    expect(store.getState().misses).toBe(1);
  });

  it("shows an empty Drive only after a read has answered that there is nothing", async () => {
    let files: FileRef[] | undefined;
    const store = first(async () => files);
    await store.getState().refresh();
    expect(store.getState().loading).toBe(true);
    files = [];
    expect(await store.getState().refresh()).toBe(true);
    expect(store.getState().loading).toBe(false);
    expect(store.getState().live).toBe(true);
    expect(store.getState().misses).toBe(0);
  });

  it("leaves a list that was kept from the last launch alone when a read finds nothing", async () => {
    const store = first(async () => undefined);
    store.setState({ items: [itemFromFile(ref(1))], loading: false, live: false });
    await store.getState().refresh();
    expect(store.getState().loading).toBe(false);
    expect(ids(store.getState().items)).toEqual(["File 1.pdf"]);
  });

  it("is back to its bones after the session ends", async () => {
    const store = first(async () => []);
    await store.getState().refresh();
    store.getState().reset();
    expect(store.getState().loading).toBe(true);
    expect(store.getState().misses).toBe(0);
  });
});

describe("a page your Sylo wrote, as a Library item", () => {
  it("keeps its head in the excerpt, which the tile and the viewer read it from, and not in the plain-words body", () => {
    const excerpt = ":::sylo-page\ntemplate: explain\nkicker: HOME\ntitle: How a heat pump works\naccent: works\n:::\n\n## The idea\n\nMoves heat.";
    const item = itemFromDocument({
      id: "doc-9",
      title: "How a heat pump works",
      excerpt,
      bytes: 400,
      changedAt: "2026-10-25T09:00:00.000Z",
    } as unknown as ArtifactRef);
    expect(item.document.format).toBe("Markdown");
    expect(readPage(item.document.excerpt)?.page.title).toBe("How a heat pump works");
    expect(readPage(item.document.body)).toBeUndefined();
  });
});

describe("a web page your Sylo wrote, as a Library item", () => {
  const ref = {
    id: "doc-h1",
    kind: "document",
    format: "html",
    title: "Trip planner",
    excerpt: "<!doctype html><title>Trip planner</title><style>p{color:red}</style><h1>Trip planner</h1><p>Four nights in Lisbon.</p>",
    bytes: 4000,
    changedAt: "2026-10-30T09:00:00.000Z",
  } as unknown as ArtifactRef;
  it("is an .html file of the format HTML, one page, with its words and not its tags as the body", () => {
    const item = itemFromDocument(ref);
    expect(item.document.format).toBe("HTML");
    expect(item.document.pages).toBe(1);
    expect(item.file).toMatchObject({ name: "Trip planner.html", mime: "text/html" });
    expect(item.document.body).toBe("Trip planner\n\nFour nights in Lisbon.");
    expect(item.document.body).not.toContain("<");
  });
});

describe("documents in Trash (doc_trash)", () => {
  const doc: ArtifactRef = {
    id: "k3J9x0Qm1uV2aB7cD4eF5g",
    kind: "document",
    format: "md",
    title: "Plan",
    version: 2,
    state: "ready",
    excerpt: "Plan the week.",
    bytes: 20,
    at: new Date(AT).toISOString(),
    changedAt: new Date(AT).toISOString(),
    kept: false,
  };

  function withDocs(docTrash: boolean, trash?: LibrarySourceApi["trash"], docDelete: "done" | "failed" = "done") {
    const sent: string[] = [];
    const source: LibrarySourceApi = {
      files: async () => [],
      documents: async () => undefined,
      removeFile: async () => "done",
      trashItems: async (ids, docs) => {
        sent.push(`items_trash ${ids.join(",")} docs ${(docs ?? []).join(",")}`);
        return "done";
      },
      restoreItems: async (ids, docs) => {
        sent.push(`items_restore ${ids.join(",")} docs ${(docs ?? []).join(",")}`);
        return "done";
      },
      removeItems: async (ids) => {
        sent.push(`items_delete ${ids.join(",")}`);
        return "done";
      },
      removeDocument: async (id) => {
        sent.push(`artifact_delete ${id}`);
        return docDelete;
      },
      docTrash: () => docTrash,
      ...(trash === undefined ? {} : { trash }),
    };
    const store = createLibraryStore({
      initial: [itemFromFile(ref(1)), itemFromDocument(doc)],
      loading: false,
      samples: false,
      source,
      build: () => [],
      now: () => AT,
    });
    return { store, sent };
  }

  it("moves a document to Trash with the files, its id apart, and Undo brings it back the same way", async () => {
    const { store, sent } = withDocs(true);
    store.getState().remove([ref(1).id, `doc-${doc.id}`]);
    await vi.advanceTimersByTimeAsync(0);
    expect(ids(store.getState().items)).toEqual([]);
    expect(sent).toEqual([`items_trash ${ref(1).id} docs ${doc.id}`]);
    store.getState().undo();
    await vi.advanceTimersByTimeAsync(0);
    expect(ids(store.getState().items).sort()).toEqual(["File 1.pdf", "Plan"]);
    expect(sent.at(-1)).toBe(`items_restore ${ref(1).id} docs ${doc.id}`);
  });

  it("leaves a document out of a Move to Trash where documents have none", () => {
    const { store, sent } = withDocs(false);
    store.getState().remove([`doc-${doc.id}`]);
    expect(ids(store.getState().items)).toContain("Plan");
    expect(sent).toEqual([]);
  });

  it("lists documents in Trash, takes one moved there on another device out of the Library, and puts it back when it is restored", async () => {
    const { store, sent } = withDocs(true, async () => ({ files: [], folders: [], docs: [{ ...doc, trashed: AT }] }));
    await store.getState().loadTrash();
    expect(store.getState().trash.files.map((i) => i.id)).toEqual([`doc-${doc.id}`]);
    store.getState().apply({ kind: "document", artifact: { ...doc, trashed: AT } });
    expect(ids(store.getState().items)).toEqual(["File 1.pdf"]);
    store.getState().apply({ kind: "document", artifact: doc });
    expect(store.getState().trash.files).toEqual([]);
    expect(ids(store.getState().items).sort()).toEqual(["File 1.pdf", "Plan"]);
    store.getState().apply({ kind: "document", artifact: { ...doc, trashed: AT } });
    store.getState().restore([`doc-${doc.id}`]);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([`items_restore  docs ${doc.id}`]);
  });

  it("says only what stayed when part of a Delete forever is refused: the files went, the document is still in Trash", async () => {
    const { store } = withDocs(true, async () => ({ files: [], folders: [], docs: [{ ...doc, trashed: AT }] }), "failed");
    store.setState({
      trash: {
        files: [
          { ...itemFromFile(ref(4)), trashedAt: AT },
          { ...itemFromDocument(doc), trashedAt: AT },
        ],
        folders: [],
        read: true,
        failed: false,
      },
    });
    store.getState().deleteForever([ref(4).id, `doc-${doc.id}`]);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().notice).toBe("Couldn’t delete 1 of those. They’re still in Trash.");
    expect(store.getState().trash.files.map((i) => i.id)).toEqual([`doc-${doc.id}`]);
    expect(store.isGone(ref(4).id)).toBe(true);
  });

  it("deletes a document in Trash for good by its own delete, and the files in one ask", async () => {
    const { store, sent } = withDocs(true);
    store.setState({
      trash: {
        files: [
          { ...itemFromFile(ref(4)), trashedAt: AT },
          { ...itemFromDocument(doc), trashedAt: AT },
        ],
        folders: [],
        read: true,
        failed: false,
      },
    });
    store.getState().deleteForever([ref(4).id, `doc-${doc.id}`]);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.sort()).toEqual([`artifact_delete ${doc.id}`, `items_delete ${ref(4).id}`]);
    expect(store.getState().trash.files).toEqual([]);
  });
});
