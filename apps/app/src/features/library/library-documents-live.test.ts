// The Library stays mounted as a tab and reads its list once. A document your Sylo writes afterwards (`sylo doc` in a chat turn, a routine, a task) reaches it
// as a `document` event, the way a file reaches it as a `file`: the server broadcasts `{type:"artifact"}` to every connection (apps/edge/src/artifacts.ts), the
// session turns it into an `artifact` event, the chat store tells its documents listener (core/chat/store.ts), and features/library/link.ts applies it.
import type { ArtifactRef } from "@sylo/protocol/client/artifacts";
import { describe, expect, it } from "vitest";

import { createLibraryStore, type LibrarySourceApi } from "./library-store";

const AT = Date.UTC(2026, 9, 31, 12, 0, 0);
const doc = (id: string, over: Partial<ArtifactRef> = {}): ArtifactRef =>
  ({
    id: id.padEnd(22, "A"),
    kind: "document",
    format: "md",
    title: "Trip notes",
    version: 1,
    bytes: 40,
    state: "ready",
    kept: true,
    excerpt: "Lisbon, three days",
    at: new Date(AT).toISOString(),
    changedAt: new Date(AT).toISOString(),
    ...over,
  }) as unknown as ArtifactRef;

function rig() {
  let server: ArtifactRef[] = [];
  let reads = 0;
  let gate: Promise<void> | undefined;
  const source: LibrarySourceApi = {
    files: async () => [],
    documents: async () => {
      reads += 1;
      const answer = [...server];
      if (gate !== undefined) {
        await gate;
      }
      return answer;
    },
    removeFile: async () => "done",
    removeDocument: async () => "done",
  };
  const store = createLibraryStore({ initial: [], loading: true, samples: false, source, build: () => [], now: () => AT });
  return {
    store,
    save: (d: ArtifactRef) => void (server = [...server.filter((s) => s.id !== d.id), d]),
    reads: () => reads,
    /** The next reads answer with what the server holds now, and finish when the returned function is called. */
    slow: () => {
      let open: () => void = () => undefined;
      gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      return () => {
        gate = undefined;
        open();
      };
    },
  };
}

const titles = (store: ReturnType<typeof rig>["store"]) => store.getState().items.map((i) => i.title);

describe("a document saved in a chat turn after the Library was first read", () => {
  it("is in the list when the event comes, with no second read", async () => {
    const { store, save, reads } = rig();
    expect(await store.getState().refresh()).toBe(true); // first read: empty, "Nothing here yet"
    expect(store.getState().items).toEqual([]);
    const saved = doc("d1");
    save(saved);
    store.getState().apply({ kind: "document", artifact: saved });
    expect(titles(store)).toEqual(["Trip notes"]);
    expect(reads()).toBe(1);
  });

  it("changes in place when a later version comes, and not at all when the same or an older one comes again", async () => {
    const { store } = rig();
    await store.getState().refresh();
    store.getState().apply({ kind: "document", artifact: doc("d1", { version: 2, title: "Trip notes v2" }) });
    store.getState().apply({ kind: "document", artifact: doc("d1", { version: 1, title: "Trip notes" }) });
    store.getState().apply({ kind: "document", artifact: doc("d1", { version: 2, title: "Trip notes v2" }) });
    expect(titles(store)).toEqual(["Trip notes v2"]);
    store.getState().apply({ kind: "document", artifact: doc("d1", { version: 3, title: "Trip notes v3" }) });
    expect(titles(store)).toEqual(["Trip notes v3"]);
  });

  it("leaves the list when it is deleted, on this device or another", async () => {
    const { store, save } = rig();
    save(doc("d1"));
    save(doc("d2", { title: "Other" }));
    await store.getState().refresh();
    expect(titles(store).sort()).toEqual(["Other", "Trip notes"]);
    store.getState().apply({ kind: "document_gone", id: doc("d1").id });
    expect(titles(store)).toEqual(["Other"]);
  });

  it("is not lost by a read that began before it was written and answers after", async () => {
    const { store, save, slow } = rig();
    const open = slow();
    const reading = store.getState().refresh();
    const saved = doc("d9", { title: "Written during the read" });
    save(saved);
    store.getState().apply({ kind: "document", artifact: saved });
    open();
    await reading;
    expect(titles(store)).toEqual(["Written during the read"]);
  });

  it("is not brought back by a read that began before it was deleted", async () => {
    const { store, save, slow } = rig();
    save(doc("d1"));
    const open = slow();
    const reading = store.getState().refresh(); // the server still holds it when this read asks
    store.getState().apply({ kind: "document_gone", id: doc("d1").id });
    open();
    await reading;
    expect(titles(store)).toEqual([]);
  });

  it("is in the list after a pull to refresh as well (the read itself is right)", async () => {
    const { store, save, reads } = rig();
    await store.getState().refresh();
    save(doc("d2"));
    expect(store.getState().items).toHaveLength(0); // what the owner saw for five minutes, before the events reached the list
    expect(await store.getState().refresh()).toBe(true);
    expect(store.getState().items).toHaveLength(1);
    expect(reads()).toBe(2);
  });
});
