// The Library's folders: read with the files, kept at what your Sylo says (`folder`, `folder_gone`), deleted with an Undo and one delete sent when the window
// closes, and a stored file carrying its folder and details.
import type { FileRef, FolderNode, FolderRef } from "@sylo/protocol/client/files";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createLibraryStore, type LibrarySourceApi } from "./library-store";
import { itemFromFile } from "./stored";

const AT = Date.UTC(2026, 9, 22, 12, 0, 0);
const D = (c: string) => `d${c.repeat(21)}`;
const [TRIPS, MTL, HOME, BILLS] = [D("A"), D("B"), D("C"), D("D")];

const ref = (n: number, over: Partial<FileRef> = {}): FileRef => ({
  id: `f${n}`.padEnd(22, "A"),
  name: `File ${n}.pdf`,
  media: "application/pdf",
  size: 1000 * n,
  sha256: "A".repeat(43),
  source: { kind: "device" },
  at: new Date(AT - n * 60_000).toISOString(),
  waiting: false,
  words: false,
  ...over,
});
const node = (id: string, name: string, parent?: string): FolderNode => ({ id, name, ...(parent === undefined ? {} : { parent }) });
const folderRef = (id: string, name: string, parent?: string): FolderRef => ({
  id,
  name,
  ...(parent === undefined ? {} : { parent }),
  at: new Date(AT).toISOString(),
  changed: new Date(AT).toISOString(),
  count: 0,
});

const NODES = [node(TRIPS, "Trips"), node(MTL, "Montreal", TRIPS), node(HOME, "Home"), node(BILLS, "Bills", HOME)];
const FILES = [ref(1, { folder: MTL }), ref(2, { folder: BILLS }), ref(3), ref(4, { folder: TRIPS })];

function setup(over: { tree?: LibrarySourceApi["tree"]; trashItems?: LibrarySourceApi["trashItems"] } = {}) {
  const sent: string[][] = [];
  const restored: string[][] = [];
  const source: LibrarySourceApi = {
    files: async () => undefined,
    tree: over.tree ?? (async () => ({ files: FILES, folders: NODES })),
    documents: async () => undefined,
    removeFile: async () => "done",
    removeDocument: async () => "done",
    trashItems:
      over.trashItems ??
      (async (ids) => {
        sent.push([...ids]);
        return "done";
      }),
    restoreItems: async (ids) => {
      restored.push([...ids]);
      return "done";
    },
  };
  const store = createLibraryStore({ initial: [], loading: true, samples: false, source, build: () => [], now: () => AT });
  return { store, sent, restored };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("reading the folders", () => {
  it("holds the folders the read found, and puts each file in its folder", async () => {
    const { store } = setup();
    expect(store.getState().folders).toEqual([]);
    expect(await store.getState().refresh()).toBe(true);
    expect(
      store
        .getState()
        .folders.map((f) => f.name)
        .sort(),
    ).toEqual(["Bills", "Home", "Montreal", "Trips"]);
    expect(store.getState().folders.find((f) => f.id === MTL)?.parent).toBe(TRIPS);
    const inFolder = Object.fromEntries(store.getState().items.map((i) => [i.title, i.inFolder]));
    expect(inFolder).toEqual({ "File 1.pdf": MTL, "File 2.pdf": BILLS, "File 3.pdf": undefined, "File 4.pdf": TRIPS });
  });

  it("lays a folder made and a folder gone, heard while the read was on its way, over its answer", async () => {
    let finish: (tree: { files: FileRef[]; folders: FolderNode[] }) => void = () => undefined;
    const { store } = setup({ tree: () => new Promise((resolve) => (finish = resolve)) });
    const reading = store.getState().refresh();
    store.getState().apply({ kind: "folder", folder: folderRef(D("E"), "Taxes") });
    store.getState().apply({ kind: "folder_gone", id: HOME });
    finish({ files: FILES, folders: NODES });
    await reading;
    const names = store.getState().folders.map((f) => f.name);
    expect(names).toContain("Taxes");
    expect(names).not.toContain("Home");
    expect(names).not.toContain("Bills");
  });

  it("leaves the folders as they were when the read could not be had", async () => {
    const { store } = setup();
    await store.getState().refresh();
    const again = setup({ tree: async () => undefined });
    again.store.setState({ folders: store.getState().folders });
    expect(await again.store.getState().refresh()).toBe(false);
    expect(again.store.getState().folders).toHaveLength(4);
  });

  it("keeps the folders when the source has no tree, and reads the files as before", async () => {
    const plain = createLibraryStore({
      initial: [],
      loading: true,
      samples: false,
      source: { files: async () => [ref(3)], documents: async () => undefined, removeFile: async () => "done", removeDocument: async () => "done" },
      build: () => [],
      now: () => AT,
    });
    plain.setState({ folders: [{ id: HOME, name: "Home" }] });
    await plain.getState().refresh();
    expect(plain.getState().folders).toHaveLength(1);
    expect(plain.getState().items).toHaveLength(1);
  });
});

describe("what is heard of folders", () => {
  it("a folder kept comes in and changes by its id", async () => {
    const { store } = setup();
    await store.getState().refresh();
    store.getState().apply({ kind: "folder", folder: folderRef(D("E"), "Taxes", HOME) });
    store.getState().apply({ kind: "folder", folder: folderRef(D("E"), "Taxes 2026", HOME) });
    expect(
      store
        .getState()
        .folders.filter((f) => f.parent === HOME)
        .map((f) => f.name)
        .sort(),
    ).toEqual(["Bills", "Taxes 2026"]);
  });

  it("a folder gone takes the folders and the files under it", async () => {
    const { store } = setup();
    await store.getState().refresh();
    store.getState().apply({ kind: "folder_gone", id: TRIPS });
    expect(
      store
        .getState()
        .folders.map((f) => f.name)
        .sort(),
    ).toEqual(["Bills", "Home"]);
    expect(
      store
        .getState()
        .items.map((i) => i.title)
        .sort(),
    ).toEqual(["File 2.pdf", "File 3.pdf"]);
  });
});

describe("deleting folders", () => {
  it("hides the folder, what is under it and its files at once, and sends one Move to Trash at once", async () => {
    const { store, sent } = setup();
    await store.getState().refresh();
    store.getState().removeFolders([TRIPS]);
    expect(
      store
        .getState()
        .folders.map((f) => f.name)
        .sort(),
    ).toEqual(["Bills", "Home"]);
    expect(
      store
        .getState()
        .items.map((i) => i.title)
        .sort(),
    ).toEqual(["File 2.pdf", "File 3.pdf"]);
    expect(store.getState().undoable?.message).toBe("“Trips” moved to Trash");
    // the folder alone is named: your Sylo trashes everything under it
    expect(sent).toEqual([[TRIPS]]);
  });

  it("a mixed move of a file and a folder is one Undo: both hidden together, both back together, one send and one restore", async () => {
    const { store, sent, restored } = setup();
    await store.getState().refresh();
    const before = { folders: store.getState().folders, items: store.getState().items };
    const loose = store.getState().items.find((i) => i.title === "File 3.pdf");
    expect(loose).toBeDefined();
    store.getState().removeMixed([loose?.id ?? ""], [TRIPS]);
    expect(store.getState().items.map((i) => i.title)).toEqual(["File 2.pdf"]);
    expect(store.getState().undoable?.message).toBe("2 items moved to Trash");
    store.getState().undo();
    expect(store.getState().folders).toEqual(before.folders);
    expect(store.getState().items).toEqual(before.items);
    expect(restored).toEqual([[TRIPS, loose?.id]]);
    store.getState().removeMixed([loose?.id ?? ""], [TRIPS]);
    store.getState().dismissUndo();
    expect(sent).toEqual([
      [TRIPS, loose?.id],
      [TRIPS, loose?.id],
    ]);
    expect(store.getState().undoable).toBeNull();
  });

  it("says how many when it is more than one, and sends them in the one move", async () => {
    const { store, sent } = setup();
    await store.getState().refresh();
    store.getState().removeFolders([TRIPS, HOME]);
    expect(store.getState().undoable?.message).toBe("2 items moved to Trash");
    expect(store.getState().folders).toEqual([]);
    store.getState().dismissUndo();
    expect(sent).toEqual([[TRIPS, HOME]]);
  });

  it("Undo puts every folder and file back where it was and restores them", async () => {
    const { store, sent, restored } = setup();
    await store.getState().refresh();
    const before = { folders: store.getState().folders, items: store.getState().items };
    store.getState().removeFolders([TRIPS]);
    store.getState().undo();
    expect(store.getState().folders).toEqual(before.folders);
    expect(store.getState().items).toEqual(before.items);
    vi.advanceTimersByTime(60_000);
    expect(sent).toEqual([[TRIPS]]);
    expect(restored).toEqual([[TRIPS]]);
  });

  it("keeps the Undo when your Sylo tells this device its folder is in Trash, and Undo then brings the folder and its files back", async () => {
    const { store, restored } = setup();
    await store.getState().refresh();
    const before = { folders: store.getState().folders, items: store.getState().items };
    store.getState().removeFolders([TRIPS]);
    store.getState().apply({ kind: "folder", folder: { ...folderRef(TRIPS, "Trips"), trashed: AT, count: 2 } });
    expect(store.getState().undoable?.message).toBe("“Trips” moved to Trash");
    store.getState().undo();
    expect(store.getState().folders).toEqual(before.folders);
    expect(store.getState().items).toEqual(before.items);
    expect(restored).toEqual([[TRIPS]]);
  });

  it("a refusal puts everything back with a note", async () => {
    const { store } = setup({ trashItems: async () => "failed" });
    await store.getState().refresh();
    const before = store.getState().folders.length;
    store.getState().removeFolders([TRIPS]);
    store.getState().dismissUndo();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().folders).toHaveLength(before);
    expect(store.getState().items.map((i) => i.title)).toContain("File 1.pdf");
    expect(store.getState().notice).toBe("Couldn’t move Trips to Trash. It’s back in your Drive.");
  });

  it("a read or a folder heard while the delete is pending does not bring it back", async () => {
    let answer: (outcome: "done" | "failed") => void = () => undefined;
    const { store } = setup({ trashItems: () => new Promise((resolve) => (answer = resolve)) });
    await store.getState().refresh();
    store.getState().removeFolders([TRIPS]);
    store.getState().dismissUndo();
    await store.getState().refresh();
    store.getState().apply({ kind: "folder", folder: folderRef(TRIPS, "Trips") });
    expect(store.getState().folders.map((f) => f.id)).not.toContain(TRIPS);
    expect(store.getState().items.map((i) => i.title)).not.toContain("File 1.pdf");
    answer("done");
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().folders.map((f) => f.id)).not.toContain(TRIPS);
  });

  it("deletes nothing for an id that is no folder here", async () => {
    const { store } = setup();
    await store.getState().refresh();
    store.getState().removeFolders([D("Z")]);
    expect(store.getState().undoable).toBeNull();
  });

  it("a later move is sent at once and does not make the first final", async () => {
    const { store, sent } = setup();
    await store.getState().refresh();
    store.getState().removeFolders([TRIPS]);
    store.getState().removeFolders([HOME]);
    expect(sent).toEqual([[TRIPS], [HOME]]);
  });
});

describe("a stored file's facts", () => {
  it("carries its folder and what the record says of it", () => {
    const item = itemFromFile(
      ref(1, { folder: MTL, changed: "2026-10-01T10:00:00.000Z", device: "Jack’s iPhone", w: 4032, h: 3024, taken: "2026-09-30T08:00:00.000Z", pages: 3 }),
    );
    expect(item.inFolder).toBe(MTL);
    expect(item.file).toMatchObject({
      changed: Date.parse("2026-10-01T10:00:00.000Z"),
      device: "Jack’s iPhone",
      px: { w: 4032, h: 3024 },
      taken: Date.parse("2026-09-30T08:00:00.000Z"),
      pages: 3,
      path: "Files",
    });
    const plain = itemFromFile(ref(2));
    expect(plain.inFolder).toBeUndefined();
    expect(plain.file.px).toBeUndefined();
  });
});
