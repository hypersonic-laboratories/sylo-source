// A long Library's documents are read a page at a time (client protocol rule 438), and the list shows what has come while the rest is on its way. A page adds
// and updates items and takes none away; only a read that reaches the last page may take away an item it did not see; a read that stops early keeps every
// page that came; an event that arrives mid-way (a document written, one deleted) still lands.
import type { ArtifactRef } from "@sylo/protocol/client/artifacts";
import { describe, expect, it } from "vitest";

import { createLibraryStore, type DocumentPages, type LibrarySourceApi } from "./library-store";

const AT = Date.UTC(2026, 10, 11, 12, 0, 0);
/** Document `n`: the higher the number, the older (the server sends newest first). */
const doc = (n: number, over: Partial<ArtifactRef> = {}): ArtifactRef =>
  ({
    id: `d${n}`.padEnd(22, "A"),
    kind: "document",
    format: "md",
    title: `Doc ${n}`,
    version: 1,
    bytes: 40,
    state: "ready",
    kept: true,
    excerpt: "",
    at: new Date(AT - n * 1000).toISOString(),
    changedAt: new Date(AT - n * 1000).toISOString(),
    ...over,
  }) as unknown as ArtifactRef;
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => doc(from + i));

/** A source whose documents read the test steps by hand: `page` hands one over, `end` finishes the read with the whole list or with nothing (stopped). */
function rig() {
  let pages: DocumentPages | undefined;
  let end: (whole: readonly ArtifactRef[] | undefined) => void = () => undefined;
  let reads = 0;
  const source: LibrarySourceApi = {
    files: async () => [],
    documents: (given) => {
      reads += 1;
      pages = given;
      return new Promise((resolve) => {
        end = resolve;
      });
    },
    removeFile: async () => "done",
    removeDocument: async () => "done",
  };
  const store = createLibraryStore({ initial: [], loading: true, samples: false, source, build: () => [], now: () => AT });
  const titles = () => store.getState().items.map((i) => i.title);
  return {
    store,
    titles,
    reads: () => reads,
    page: (refs: ArtifactRef[]) => pages?.onPage(refs),
    stopped: () => pages?.stop() === true,
    end: (whole: readonly ArtifactRef[] | undefined) => end(whole),
  };
}

describe("a long Library's documents", () => {
  it("show the pages that have come while the rest is on its way, and say it is whole only at the end", async () => {
    const r = rig();
    const read = r.store.getState().refresh();
    r.page(range(1, 3));
    // the read answers on the first page: the screen has items, not bones, and says more is coming
    expect(await read).toBe(true);
    expect(r.titles()).toEqual(["Doc 1", "Doc 2", "Doc 3"]);
    expect(r.store.getState().loading).toBe(false);
    expect(r.store.getState().documentsMore).toBe("loading");
    expect(r.store.getState().live).toBe(true);
    r.page(range(4, 5));
    expect(r.titles()).toEqual(["Doc 1", "Doc 2", "Doc 3", "Doc 4", "Doc 5"]);
    expect(r.store.getState().documentsMore).toBe("loading");
    r.end(range(1, 5));
    await Promise.resolve();
    await Promise.resolve();
    expect(r.titles()).toHaveLength(5);
    expect(r.store.getState().documentsMore).toBeNull();
  });

  it("deliver all 10000 of them, the list growing a page at a time", async () => {
    const r = rig();
    const everything = range(1, 10_000);
    const read = r.store.getState().refresh();
    const sizes: number[] = [];
    for (let at = 0; at < everything.length; at += 30) {
      r.page(everything.slice(at, at + 30));
      sizes.push(r.store.getState().items.length);
      if (at === 0) await read;
    }
    expect(sizes[0]).toBe(30);
    expect(sizes[sizes.length - 1]).toBe(10_000);
    expect(sizes.every((size, i) => i === 0 || size > sizes[i - 1])).toBe(true);
    expect(r.store.getState().documentsMore).toBe("loading");
    r.end(everything);
    await Promise.resolve();
    await Promise.resolve();
    expect(r.store.getState().items).toHaveLength(10_000);
    expect(new Set(r.store.getState().items.map((i) => i.id)).size).toBe(10_000);
    expect(r.store.getState().documentsMore).toBeNull();
  });

  it("lose a deleted document only once a whole pass has gone by, never to a part of one", async () => {
    const r = rig();
    // a whole pass: three documents
    const first = r.store.getState().refresh();
    r.end(range(1, 3));
    await first;
    expect(r.titles()).toEqual(["Doc 1", "Doc 2", "Doc 3"]);
    // Doc 3 is deleted elsewhere (while this device was away): a pass that has come to Doc 1 and Doc 2 has not seen it, and has not seen the end either
    const second = r.store.getState().refresh();
    r.page(range(1, 2));
    await second;
    expect(r.titles()).toEqual(["Doc 1", "Doc 2", "Doc 3"]);
    // the pass stops short: every page that came stays, Doc 3 with them, and the list says some is not here
    r.end(undefined);
    await Promise.resolve();
    await Promise.resolve();
    expect(r.titles()).toEqual(["Doc 1", "Doc 2", "Doc 3"]);
    expect(r.store.getState().documentsMore).toBe("stopped");
    // the next read starts over and reaches the end: now Doc 3 is gone
    const third = r.store.getState().refresh();
    r.page(range(1, 2));
    await third;
    r.end(range(1, 2));
    await Promise.resolve();
    await Promise.resolve();
    expect(r.titles()).toEqual(["Doc 1", "Doc 2"]);
    expect(r.store.getState().documentsMore).toBeNull();
    expect(r.reads()).toBe(3);
  });

  it("do not start another pass while one is on its way", async () => {
    const r = rig();
    const first = r.store.getState().refresh();
    r.page(range(1, 2));
    await first;
    expect(await r.store.getState().refresh()).toBe(true);
    expect(r.reads()).toBe(1);
  });

  it("take a document written mid-pass, and do not bring back one deleted mid-pass when a later page names it", async () => {
    const r = rig();
    const read = r.store.getState().refresh();
    r.page(range(1, 2));
    await read;
    // Doc 7 is deleted (the page naming it was read before the delete), and Doc 0 is written
    r.store.getState().apply({ kind: "document_gone", id: doc(7).id });
    r.store.getState().apply({ kind: "document", artifact: doc(0) });
    r.page(range(5, 8));
    expect(r.titles()).toEqual(["Doc 0", "Doc 1", "Doc 2", "Doc 5", "Doc 6", "Doc 8"]);
    // the pass ends with a list that still names Doc 7 and has not heard of Doc 0: the events win
    r.end([...range(1, 8)]);
    await Promise.resolve();
    await Promise.resolve();
    expect(r.titles()).toEqual(["Doc 0", "Doc 1", "Doc 2", "Doc 3", "Doc 4", "Doc 5", "Doc 6", "Doc 8"]);
    expect(r.titles()).not.toContain("Doc 7");
    expect(r.titles()).toContain("Doc 0");
  });

  it("keep a newer version an event brought over the older one a page carries", async () => {
    const r = rig();
    const read = r.store.getState().refresh();
    r.page([doc(1)]);
    await read;
    r.store.getState().apply({ kind: "document", artifact: doc(1, { version: 4, title: "Doc 1 again" }) });
    r.page([doc(1), doc(2)]);
    expect(r.titles()).toEqual(["Doc 1 again", "Doc 2"]);
  });

  it("stop at the next page when the session ends, and keep none of what the stopped read says", async () => {
    const r = rig();
    const read = r.store.getState().refresh();
    r.page(range(1, 2));
    await read;
    r.store.getState().reset();
    expect(r.stopped()).toBe(true);
    r.page(range(3, 4));
    r.end(range(1, 4));
    await Promise.resolve();
    await Promise.resolve();
    expect(r.titles()).toEqual([]);
    expect(r.store.getState().documentsMore).toBeNull();
  });

  it("keep the bones when the files are unread and the pages that came were empty, as for a source that reads at once", async () => {
    const source: LibrarySourceApi = {
      files: async () => undefined,
      documents: async (pages) => {
        pages?.onPage([]);
        return [];
      },
      removeFile: async () => "done",
      removeDocument: async () => "done",
    };
    const store = createLibraryStore({ initial: [], loading: true, samples: false, source, build: () => [], now: () => AT });
    expect(await store.getState().refresh()).toBe(false);
    // the list is unknown: no "Nothing here yet" about a Library nobody has looked in
    expect(store.getState().loading).toBe(true);
    expect(store.getState().misses).toBe(1);
  });

  it("keep answering for a source that reads at once, and say nothing is outstanding", async () => {
    const source: LibrarySourceApi = {
      files: async () => [],
      documents: async () => range(1, 4),
      removeFile: async () => "done",
      removeDocument: async () => "done",
    };
    const store = createLibraryStore({ initial: [], loading: true, samples: false, source, build: () => [], now: () => AT });
    expect(await store.getState().refresh()).toBe(true);
    expect(store.getState().items).toHaveLength(4);
    expect(store.getState().documentsMore).toBeNull();
  });
});
