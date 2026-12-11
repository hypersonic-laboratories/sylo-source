// The notes desk keeps a note the person's own words asked for beside one that only says the same thing about the same day: the host's `asked` is
// read from the command's origin, only the same words are refused, and the other note is named by its number alone. Every other writer is refused as it was.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { NoteRefused } from "@sylo/loop/store";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, it } from "vitest";
import { NotesDesk, type NotesHost, type NoteWork, SameNoteRefused } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { keptByKeeper } from "./test-kept.ts";

const NOW = Date.UTC(2026, 10, 12, 12);
const DENTIST = "Dentist checkup tomorrow, Fri Nov 13 at 3 pm, routine cleaning";
const SAM = "Call Sam tomorrow, Fri Nov 13 at 9 am";

async function setUp<T>(name: string, body: (desk: NotesDesk, store: PlainStore["notes"]) => Promise<T>): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local").notes;
    const host: NotesHost = {
      storage: state.storage,
      notes: store,
      keeping: async () => ({ state: "default" }),
      now: () => NOW,
      ready: () => true,
      broadcast: () => undefined,
      sendTo: () => undefined,
      rekey: () => undefined,
      serialize: (task) => task(),
      changed: () => undefined,
      failed: (error) => {
        throw error;
      },
      keepAlive: () => undefined,
      oneNote: () => true,
    };
    return body(keptByKeeper(new NotesDesk(host)), store);
  });
}

const turn: NoteWork = { source: () => LEGACY_SOURCE, outside: () => false, thread: () => undefined, cause: "turn", turn: "t-1" };
const texts = async (store: PlainStore["notes"]): Promise<string[]> => (await store.list({ limit: 50 })).map((note) => note.text);

describe("a note the person asked for (lab, oneNote)", () => {
  it("P2-a: kept beside a sensitive note that shares its date and a word, which is told by number alone", async () => {
    await setUp("asked-near", async (desk, store) => {
      const dentist = await store.add(DENTIST, NOW - 1000, { outside: false, by: "you", sensitive: true });
      const told: number[] = [];
      const kept = await desk.announcing(turn).add(SAM, NOW, { outside: false, ...{ asked: true, near: (id: number) => void told.push(id) } });
      expect(kept.text).toBe(SAM);
      expect(told).toEqual([dentist.id]);
      expect(await texts(store)).toEqual([SAM, DENTIST]);
    });
  });

  it("R9-r2 guard 2: a reworded note of the same subject with no date is kept beside the first and told by number; an unrelated one is not, and a note nobody asked for is never refused for it", async () => {
    await setUp("asked-near-undated", async (desk, store) => {
      const park = await store.add("my dentist is Dr. Park on Elm Street", NOW - 1000, { outside: false, by: "you", sensitive: true });
      const told: number[] = [];
      const near = { outside: false, ...{ asked: true, near: (id: number) => void told.push(id) } };
      const reworded = await desk.announcing(turn).add("Dr. Park on Elm Street is my dentist", NOW, near);
      expect(reworded.text).toBe("Dr. Park on Elm Street is my dentist");
      expect(told).toEqual([park.id]);
      // two notes that only share one word are no one thing
      await desk.announcing(turn).add("Dr. Lee is on Oak Avenue", NOW + 1, near);
      expect(told).toEqual([park.id]);
      // a note nobody asked for is kept as it always was: the closeness refuses nothing and tells no one
      const unasked = await desk.announcing(turn).add("Dr. Park on Elm Street, my dentist, is great", NOW + 2, { outside: false });
      expect(unasked.text).toContain("great");
      expect(await texts(store)).toHaveLength(4);
    });
  });

  it("A4-fix: a short note (two content words) said again in other words is told as close by number, every time, and one that shares a single word is not", async () => {
    await setUp("asked-near-short", async (desk, store) => {
      const patel = await store.add("my dentist is Dr. Patel", NOW - 1000, { outside: false, by: "you", sensitive: true });
      const told: number[] = [];
      const near = { outside: false, ...{ asked: true, near: (id: number) => void told.push(id) } };
      const reworded = await desk.announcing(turn).add("Dr. Patel is my dentist", NOW, near);
      expect(reworded.text).toBe("Dr. Patel is my dentist");
      expect(told).toEqual([patel.id]);
      await desk.announcing(turn).add("my dentist is on Elm Street", NOW + 1, near);
      expect(told).toEqual([patel.id]);
      expect(await texts(store)).toHaveLength(3);
    });
  });

  it("R9-r2 guard 1: the same words are an exact repeat whatever else the person typed between, so a repeat of a saved note is never saved twice", async () => {
    await setUp("asked-repeat", async (desk, store) => {
      const first = await store.add("my dentist is Dr. Park on Elm Street", NOW - 1000, { outside: false, by: "you" });
      const refusal: unknown = await desk
        .announcing(turn)
        .add("my dentist is Dr. Park on Elm Street.", NOW, { outside: false, ...{ asked: true, near: () => undefined } })
        .catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(SameNoteRefused);
      expect(refusal).toMatchObject({ id: first.id, exact: true });
    });
  });

  it("P2-c: the same words are not written twice, asked or not: the refusal is exact", async () => {
    await setUp("asked-exact", async (desk, store) => {
      const sam = await store.add(SAM, NOW - 1000, { outside: false, by: "you" });
      const refusal: unknown = await desk
        .announcing(turn)
        .add(SAM, NOW, { outside: false, ...{ asked: true, near: () => undefined } })
        .catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(SameNoteRefused);
      expect(refusal).toMatchObject({ id: sam.id, exact: true });
      expect(await texts(store)).toEqual([SAM]);
    });
  });

  it("P2-d: not asked (the model on its own, a run, a sweep), the same pair is refused as it was, and a forged ask in any other form asks nothing", async () => {
    for (const cause of ["turn", "run", "sweep"] as const) {
      await setUp(`asked-not-${cause}`, async (desk, store) => {
        await store.add(DENTIST, NOW - 1000, { outside: false, by: "you", sensitive: true });
        const work: NoteWork = { ...turn, cause, ...(cause === "run" ? { runId: "run-1" } : {}) };
        await expect(desk.announcing(work).add(SAM, NOW, { outside: false })).rejects.toBeInstanceOf(NoteRefused);
        // not `true`: no ask
        await expect(desk.announcing(work).add(SAM, NOW, { outside: false, ...{ asked: "yes" } })).rejects.toBeInstanceOf(NoteRefused);
        expect(await texts(store)).toEqual([DENTIST]);
      });
    }
  });

  it("P2-d: what the desk stores holds nothing of the ask: the origin is cleaned before the store sees it", async () => {
    await setUp("asked-clean", async (desk, store) => {
      const kept = await desk.announcing(turn).add(SAM, NOW, { outside: false, ...{ asked: true, near: () => undefined } });
      expect(Object.keys(kept)).not.toContain("asked");
      expect(Object.keys(kept)).not.toContain("near");
      expect(await store.count()).toBe(1);
    });
  });
});
