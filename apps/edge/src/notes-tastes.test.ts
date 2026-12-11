// A taste filed as a subject before a taste stopped being a page, in workerd: the one pass at a wake takes the subject off the notes that name
// it, words and author as they were, tells the devices as any change, and is done once a store.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { MAX_NOTES, type NoteSubject, type Page } from "@sylo/loop/store";
import type { NoteFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { NotesDesk, type NotesHost } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";

const GUINNESS: NoteSubject = { name: "Guinness", kind: "work" };
const OAKLAND: NoteSubject = { name: "Oakland", kind: "place" };
const SOJU: NoteSubject = { name: "Chamisul Fresh", kind: "interest" };

async function withDesk<T>(
  label: string,
  run: (desk: NotesDesk, sent: ServerFrame[], store: PlainStore) => Promise<T>,
  pages: readonly Page[] = [],
): Promise<T> {
  return runInDurableObject(syloStub(env, `${label}-${crypto.randomUUID()}`), async (_instance, state) => {
    const sent: ServerFrame[] = [];
    // The object ran its own pass at start, on an empty store, and marked it: the test's store is filled after, so it is not marked.
    state.storage.kv.delete("notes.tastesUnfiled");
    const store = new PlainStore(state.storage, "local");
    const host: NotesHost = {
      storage: state.storage,
      notes: store.notes,
      pages: async () => pages,
      keeping: async () => ({ state: "default" }),
      now: () => 5000,
      ready: () => true,
      broadcast: (frame) => sent.push(frame),
      sendTo: (_socket, frame) => sent.push(frame),
      rekey: () => undefined,
      serialize: (task) => task(),
      changed: () => undefined,
      failed: (error) => {
        throw error;
      },
    };
    return run(new NotesDesk(host), sent, store);
  });
}

const told = (sent: readonly ServerFrame[]): NoteFrame[] => sent.filter((frame) => frame.type === "note");

describe("the one-off pass that takes a taste off the subject it was filed as", () => {
  it("takes a taste off a pre-#637 {Guinness, work} fact so it lands on the person's own page, and keeps the rest as it was", async () => {
    await withDesk("tastes-guinness", async (desk, sent, store) => {
      const compound = await store.notes.add("You prefer soju to beer or Guinness", 1000, {
        outside: false,
        by: "sylo",
        about: [GUINNESS, OAKLAND],
        importance: 0.5,
      });
      const brand = await store.notes.add("You like Chamisul Fresh", 1001, { outside: false, by: "sylo", about: [SOJU], claim: "preference" });
      const home = await store.notes.add("You live in Oakland", 1002, { outside: false, by: "sylo", about: [OAKLAND], importance: 0.9 });
      const mine = await store.notes.add("I love Guinness", 1003, { outside: false, by: "you", about: [{ name: "Murphy's", kind: "org" }] });
      expect(await desk.unfileTastes()).toBe(2);
      const after = new Map((await store.notes.list({ limit: MAX_NOTES })).map((note) => [note.id, note]));
      expect(after.get(compound.id)).toMatchObject({ text: compound.text, by: "sylo", about: [OAKLAND], version: compound.version + 1 });
      expect(after.get(brand.id)).toMatchObject({ text: brand.text, version: brand.version + 1 });
      expect(after.get(brand.id)).not.toHaveProperty("about");
      expect(after.get(home.id)).toMatchObject({ about: [OAKLAND], version: home.version });
      expect(after.get(mine.id)).toMatchObject({ about: [{ name: "Murphy's", kind: "org" }], version: mine.version });
      expect(
        told(sent)
          .map((frame) => frame.note)
          .sort(),
      ).toEqual([compound.id, brand.id].sort());
      // Done once a store: a fact filed as a taste afterwards is left to the labeller's rules, not taken off again.
      sent.length = 0;
      expect(await desk.unfileTastes()).toBe(0);
      expect(told(sent)).toEqual([]);
    });
  });

  it("leaves a subject that notes make a page of, and a fact the person weighed", async () => {
    await withDesk("tastes-pages", async (desk, _sent, store) => {
      for (const text of ["Visited Lumen", "Lumen sent a bill", "Lumen called back"]) {
        await store.notes.add(text, 1000, { outside: false, by: "sylo", about: [{ name: "Lumen", kind: "org" }], importance: 0.3 });
      }
      const weighed = await store.notes.add("You like Guinness", 1001, { outside: false, by: "sylo", about: [GUINNESS], importance: 0.4 });
      await store.notes.edit(weighed.id, weighed.version, { importance: 0.4 }, 2000, "you");
      expect(await desk.unfileTastes()).toBe(0);
      const list = await store.notes.list({ limit: MAX_NOTES });
      expect(list.filter((note) => note.about !== undefined)).toHaveLength(4);
    });
  });

  it("leaves a subject whose page the person made their own, and a real organisation that no wording reads as a taste", async () => {
    const mine: Page = {
      id: "p".repeat(22),
      address: "work/guinness",
      title: "Guinness",
      article: "",
      version: 2,
      by: "you",
      at: 1,
      pins: [],
    } as unknown as Page;
    await withDesk(
      "tastes-theirs",
      async (desk, _sent, store) => {
        await store.notes.add("You prefer soju to beer or Guinness", 1000, { outside: false, by: "sylo", about: [GUINNESS] });
        await store.notes.add("You work at Lumen", 1001, { outside: false, by: "sylo", about: [{ name: "Lumen", kind: "org" }] });
        expect(await desk.unfileTastes()).toBe(0);
        expect((await store.notes.list({ limit: MAX_NOTES })).every((note) => note.about !== undefined)).toBe(true);
      },
      [mine],
    );
  });

  it("is done once a store: a store already marked is not read again", async () => {
    await withDesk("tastes-mark", async (desk, _sent, store) => {
      expect(await desk.unfileTastes()).toBe(0);
      await store.notes.add("You prefer soju to Guinness", 1000, { outside: false, by: "sylo", about: [GUINNESS] });
      // A store already marked is not read again (a later fact is the labeller's to file).
      expect(await desk.unfileTastes()).toBe(0);
      expect((await store.notes.list({ limit: MAX_NOTES }))[0]?.about).toEqual([GUINNESS]);
    });
  });
});
