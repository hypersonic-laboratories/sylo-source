// What the Library keeps for its next launch (./cached.ts): the items list, lightened, only when it is your Sylo's.
import type { ArtifactRef } from "@sylo/protocol/client/artifacts";
import type { FileRef } from "@sylo/protocol/client/files";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { closeCache, openCache, writeCached } from "../../core/cache/cache.ts";
import type { CacheSealer, CacheShelf } from "../../core/cache/sealed-cache.ts";
import { isKeptItem, isKeptLibrary, KEEP_BYTES, KEEP_ITEMS, KEPT_VERSION, keepLibrary, LIBRARY_SLOT, type LibraryLike, libraryToKeep } from "./cached";
import type { DriveFolder } from "./drive-tree";
import { createLibraryStore } from "./library-store";
import { itemFromFile, itemFromRef } from "./stored";
import type { LibraryItem, LibrarySource } from "./types";

// the cache's own shelf (MMKV) is a native module; these tests hand it an in-memory one
vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));

function shelf(): CacheShelf {
  const bytes = new Map<string, Uint8Array>();
  const texts = new Map<string, string>();
  return {
    getBytes: (key) => bytes.get(key),
    setBytes: (key, value) => void bytes.set(key, value),
    getText: (key) => texts.get(key),
    setText: (key, value) => void texts.set(key, value),
    remove: (key) => void (bytes.delete(key), texts.delete(key)),
    clear: () => (bytes.clear(), texts.clear()),
  };
}
const sealer: CacheSealer = { owner: "a.d1", seal: (_slot, plain) => plain, open: (_slot, envelope) => envelope };

type State = { items: LibraryItem[]; live: boolean; folders?: readonly DriveFolder[] };
function store(initial: State, gone?: (id: string) => boolean): LibraryLike {
  let state = initial;
  const listeners = new Set<(s: State, p: State) => void>();
  return {
    getState: () => state,
    ...(gone ? { isGone: gone } : {}),
    setState: (partial) => {
      const previous = state;
      state = { ...state, ...partial };
      for (const listener of listeners) listener(state, previous);
    },
    subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
  };
}

const AT = 1_760_000_000_000;
const file = (name: string) => ({ name, mime: "application/pdf", path: `library/${name}`, bytes: 1234 });
const source = { kind: "chat" as const, at: AT, quote: "q".repeat(900), reply: "r".repeat(900) };
const doc = (id: string): LibraryItem => ({
  id,
  kind: "document",
  title: `Doc ${id}`,
  by: "sylo",
  addedAt: AT,
  source,
  file: file(`${id}.pdf`),
  document: { format: "PDF", pages: 3, excerpt: "e".repeat(900), body: "b".repeat(50_000) },
});
const link = (id: string): LibraryItem => ({
  id,
  kind: "link",
  title: id,
  by: "you",
  addedAt: AT,
  source,
  link: { url: "https://casalume.ca", domain: "casalume.ca" },
});
const sample: LibraryItem = {
  id: "pepper",
  kind: "photo",
  title: "Pepper",
  by: "you",
  addedAt: AT,
  source,
  file: file("pepper.webp"),
  photo: { image: 7, width: 10, height: 10 },
};
const pod: LibraryItem = { ...sample, id: "from-pod", photo: { image: { uri: "https://pod.example/t/1.jpg" }, width: 10, height: 10 } } as LibraryItem;

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  closeCache({ wipe: false });
  vi.useRealTimers();
});

function lastLaunch(where: CacheShelf, items: LibraryItem[]): void {
  const first = store({ items: [], live: false });
  const stop = keepLibrary(first);
  openCache(sealer, where);
  first.setState({ items, live: true });
  vi.advanceTimersByTime(1_000);
  closeCache({ wipe: false });
  stop();
}

describe("the folders kept with the list", () => {
  const trips: DriveFolder = { id: "d-trips", name: "Trips", at: AT, changed: AT };
  const inTrips = (): LibraryItem => ({ ...doc("in-trips"), inFolder: "d-trips" });

  test("come back with their files in them, and a list kept before folders existed restores as it was", () => {
    const where = shelf();
    const first = store({ items: [], live: false });
    const stop = keepLibrary(first);
    openCache(sealer, where);
    first.setState({ items: [inTrips()], live: true, folders: [trips] });
    vi.advanceTimersByTime(1_000);
    closeCache({ wipe: false });
    stop();
    const next = store({ items: [], live: false });
    const stopNext = keepLibrary(next);
    openCache(sealer, where);
    expect(next.getState().folders).toEqual([trips]);
    expect(next.getState().items[0].inFolder).toBe("d-trips");
    stopNext();
    const old = libraryToKeep([doc("a")]);
    expect(old).not.toHaveProperty("folders");
    expect(isKeptLibrary(old)).toBe(true);
  });

  test("a folder that arrived while the cache was opening stays, and none is kept for a list that is not your Sylo's", () => {
    const where = shelf();
    lastLaunch(where, [doc("a")]);
    const next = store({ items: [], live: false, folders: [{ id: "d-new", name: "New" }] });
    const stop = keepLibrary(next);
    openCache(sealer, where);
    expect(next.getState().folders).toEqual([{ id: "d-new", name: "New" }]);
    stop();
  });
});

describe("the Library kept for the next launch", () => {
  test("is restored before anything live has come, without the contents, and is not live", () => {
    const where = shelf();
    lastLaunch(where, [doc("a"), link("b"), pod]);
    const next = store({ items: [], live: false });
    const stop = keepLibrary(next);
    openCache(sealer, where);
    const { items, live } = next.getState();
    expect(items.map((i) => i.id)).toEqual(["a", "b", "from-pod"]);
    expect(live).toBe(false);
    // the contents are read when it opens; the tile's own text is here
    expect(items[0].kind === "document" && items[0].document.body).toBe("");
    expect(items[0].kind === "document" && items[0].document.excerpt.length).toBeLessThan(700);
    stop();
  });

  test("is not restored over your Sylo's list", () => {
    const where = shelf();
    lastLaunch(where, [doc("old")]);
    const next = store({ items: [doc("new")], live: true });
    const stop = keepLibrary(next);
    openCache(sealer, where);
    expect(next.getState().items.map((i) => i.id)).toEqual(["new"]);
    stop();
  });

  test("drops a slot of another shape", () => {
    expect(isKeptLibrary({ v: KEPT_VERSION, items: [doc("a")] })).toBe(true);
    for (const bad of [
      null,
      { v: 1, items: [doc("a")] },
      { v: KEPT_VERSION + 1, items: [] },
      { v: KEPT_VERSION },
      { v: KEPT_VERSION, items: [{ id: "a", kind: "document" }] },
      { v: KEPT_VERSION, items: [{ ...link("a"), kind: "folder" }] },
      { v: KEPT_VERSION, items: [sample] },
    ]) {
      expect(isKeptLibrary(bad)).toBe(false);
    }
    const where = shelf();
    openCache(sealer, where);
    writeCached(LIBRARY_SLOT, { v: KEPT_VERSION, items: [{ id: 1 }] });
    closeCache({ wipe: false });
    const next = store({ items: [], live: false });
    const stop = keepLibrary(next);
    openCache(sealer, where);
    expect(next.getState().items).toEqual([]);
    stop();
  });

  test("never keeps the samples or a bundled picture, and never writes an unsent list over a kept one", () => {
    const where = shelf();
    lastLaunch(where, [doc("a")]);
    // a launch whose list is the samples (or emptied) and changes: nothing is written
    const next = store({ items: [], live: false });
    const stop = keepLibrary(next);
    openCache(sealer, where);
    next.setState({ items: [doc("sample"), sample], live: false });
    next.setState({ items: [], live: false });
    vi.advanceTimersByTime(1_000);
    closeCache({ wipe: false });
    stop();
    const again = store({ items: [], live: false });
    const stop2 = keepLibrary(again);
    openCache(sealer, where);
    expect(again.getState().items.map((i) => i.id)).toEqual(["a"]);
    stop2();
    // and a bundled picture (a module id) is not a thing a next launch could find
    expect(libraryToKeep([sample, pod]).items.map((i) => i.id)).toEqual(["from-pod"]);
  });

  test("is bounded: the most a person keeps, within the byte cap", () => {
    const many = Array.from({ length: 500 }, (_, i) => doc(`d${i}`));
    const kept = libraryToKeep(many);
    expect(kept.items.length).toBeLessThanOrEqual(KEEP_ITEMS);
    expect(JSON.stringify(kept.items).length).toBeLessThanOrEqual(KEEP_BYTES);
  });
});

// What a real account's list is made of: the items ./stored.ts makes from the files and documents your Sylo sent, every one with a `stored` source.
// The cache once refused all of them (it knew only the errand and the chat sources), so a signed-in launch never drew its kept list and waited for the network.
describe("the list your Sylo sent, as it is kept", () => {
  const fileRef = (n: number, over: Partial<FileRef> = {}): FileRef => ({
    id: `f${n}`.padEnd(22, "A"),
    name: `File ${n}.pdf`,
    media: "application/pdf",
    size: 1000 * n,
    sha256: "A".repeat(43),
    source: { kind: "attachment" },
    at: new Date(AT - n * 60_000).toISOString(),
    waiting: false,
    words: false,
    ...over,
  });
  const artifact = (id: string, over: Partial<ArtifactRef> = {}): ArtifactRef => ({
    id: id.padEnd(22, "A"),
    kind: "document",
    format: "md",
    title: "Lisbon trip plan",
    version: 1,
    state: "ready",
    excerpt: "# Lisbon",
    bytes: 400,
    at: new Date(AT).toISOString(),
    changedAt: new Date(AT).toISOString(),
    kept: false,
    ...over,
  });
  const sent = (): LibraryItem[] => [
    itemFromFile(fileRef(1)),
    itemFromFile(fileRef(2, { name: "Receipt.png", media: "image/png", source: { kind: "download", origin: "https://www.example.com/a" } })),
    itemFromFile(fileRef(3, { source: { kind: "output" } })),
    itemFromRef(artifact("doc1")),
    itemFromRef(artifact("page1", { format: "html", title: "Page", excerpt: "<html><body><h1>Hi</h1></body></html>" })),
    itemFromRef(artifact("pic1", { kind: "picture", format: "webp", excerpt: "512x384" })),
    itemFromRef({ ...artifact("later1"), kind: "sheet", format: "csv" } as unknown as ArtifactRef),
  ];

  test("every item made of a file or a document is one the cache takes", () => {
    const items = sent();
    expect(items.every((item) => item.source.kind === ("stored" satisfies LibrarySource["kind"]))).toBe(true);
    for (const item of items) expect(isKeptItem(JSON.parse(JSON.stringify(item))), item.title).toBe(true);
    expect(libraryToKeep(items).items).toHaveLength(items.length);
  });

  test("comes back on the next launch, whole, before the network has answered", () => {
    const where = shelf();
    lastLaunch(where, sent());
    const next = store({ items: [], live: false });
    const stop = keepLibrary(next);
    openCache(sealer, where);
    expect(next.getState().items.map((i) => i.id)).toEqual(sent().map((i) => i.id));
    expect(next.getState().live).toBe(false);
    stop();
  });

  test("an item it cannot read costs that item, not the whole list", () => {
    const where = shelf();
    openCache(sealer, where);
    writeCached(LIBRARY_SLOT, { v: KEPT_VERSION, items: [...JSON.parse(JSON.stringify(sent())), { id: "odd", kind: "folder" }] });
    closeCache({ wipe: false });
    const next = store({ items: [], live: false });
    const stop = keepLibrary(next);
    openCache(sealer, where);
    expect(next.getState().items).toHaveLength(sent().length);
    stop();
  });

  test("the files and documents that came before the cache opened are kept with what it restores, newest first", () => {
    const where = shelf();
    lastLaunch(where, sent());
    const fresh = itemFromFile(fileRef(9, { at: new Date(AT + 60_000).toISOString() }));
    const next = store({ items: [fresh], live: false });
    const stop = keepLibrary(next);
    openCache(sealer, where);
    const newestFirst = [fresh, ...sent()].sort((a, b) => b.addedAt - a.addedAt).map((i) => i.id);
    expect(next.getState().items.map((i) => i.id)).toEqual(newestFirst);
    expect(next.getState().items[0]?.id).toBe(fresh.id);
    stop();
  });

  test("one that arrived and is also kept is held once", () => {
    const where = shelf();
    lastLaunch(where, sent());
    const again = sent()[0] as LibraryItem;
    const next = store({ items: [again], live: false });
    const stop = keepLibrary(next);
    openCache(sealer, where);
    expect(next.getState().items.filter((i) => i.id === again.id)).toHaveLength(1);
    expect(next.getState().items).toHaveLength(sent().length);
    stop();
  });

  // What left while the cache was opening must not come back from the list kept at the last launch (deleted here with its Undo pending, or on another device).
  const realStore = () =>
    createLibraryStore({
      initial: [],
      loading: true,
      samples: false,
      source: {
        files: async () => undefined,
        documents: async () => undefined,
        removeFile: () => new Promise(() => undefined),
        removeDocument: async () => "done",
      },
      build: () => [],
      now: () => AT,
    });

  test("a file your Sylo says is gone before the cache opens stays gone", () => {
    const where = shelf();
    lastLaunch(where, sent());
    const next = realStore();
    const stop = keepLibrary(next);
    const gone = sent()[1] as LibraryItem;
    next.getState().apply({ kind: "file_gone", id: gone.remote?.id ?? "" });
    openCache(sealer, where);
    expect(next.getState().items.map((i) => i.id)).toEqual(
      sent()
        .filter((i) => i.id !== gone.id)
        .map((i) => i.id),
    );
    stop();
  });

  test("an item deleted here, its Undo still pending, stays gone", () => {
    const where = shelf();
    lastLaunch(where, sent());
    const next = realStore();
    const stop = keepLibrary(next);
    const first = sent()[0] as LibraryItem;
    // the item is held (it arrived before the cache opened), then deleted
    next.getState().apply({ kind: "file", file: fileRef(1) });
    next.getState().remove([first.id]);
    openCache(sealer, where);
    expect(next.getState().items.some((i) => i.id === first.id)).toBe(false);
    stop();
  });

  test("when every kept item has left, the bones stay rather than an empty Library", () => {
    const where = shelf();
    lastLaunch(where, [sent()[0] as LibraryItem]);
    const next = store({ items: [], live: false }, () => true);
    const stop = keepLibrary(next);
    openCache(sealer, where);
    expect(next.getState().items).toEqual([]);
    expect((next.getState() as { loading?: boolean }).loading).toBeUndefined();
    stop();
  });

  test("a restored item is cleaned like a kept one: no body, and no origin to let a page run scripts", () => {
    const where = shelf();
    openCache(sealer, where);
    const forged = JSON.parse(JSON.stringify(itemFromFile(fileRef(3, { source: { kind: "output" } })))) as LibraryItem & { file: { origin?: string } };
    expect(forged.file.origin).toBe("output");
    const page = JSON.parse(JSON.stringify(itemFromRef(artifact("page1", { format: "html" })))) as LibraryItem & { document: { body: string } };
    page.document.body = "<script>1</script>";
    writeCached(LIBRARY_SLOT, { v: KEPT_VERSION, items: [forged, page] });
    closeCache({ wipe: false });
    const next = store({ items: [], live: false });
    const stop = keepLibrary(next);
    openCache(sealer, where);
    const [a, b] = next.getState().items as [LibraryItem & { file: { origin?: string } }, LibraryItem & { document: { body: string } }];
    expect(a.file.origin).toBeUndefined();
    expect(b.document.body).toBe("");
    stop();
  });

  test("an item whose delete address is not a file or a document is not drawn", () => {
    const item = JSON.parse(JSON.stringify(sent()[0]));
    expect(isKeptItem(item)).toBe(true);
    expect(isKeptItem({ ...item, remote: { kind: "device", id: "x" } })).toBe(false);
    expect(isKeptItem({ ...item, remote: { kind: "file" } })).toBe(false);
    expect(isKeptItem({ ...item, remote: "f1" })).toBe(false);
    expect(isKeptItem({ ...item, thumb: "x" })).toBe(false);
  });
});
