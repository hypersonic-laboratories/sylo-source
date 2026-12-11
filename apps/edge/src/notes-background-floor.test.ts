// A note the person's words asked for is theirs, and no background pass changes it: code's own act for their ask keeps it `by: "you"`, and the notes
// desk, at the one place every change passes, refuses a sweep's or an import's change that would remove, fade, replace or reword a note the person wrote or whose importance they set, whatever the
// pass's own check said. A pass's own facts (`by: "sylo"`) are changed as they were.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { NoteRefused, type NoteStore } from "@sylo/loop/store";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, it } from "vitest";
import { MEMORY_UPKEEP, NotesDesk, type NotesHost, type NoteWork } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { keptByKeeper } from "./test-kept.ts";

const NOW = Date.UTC(2026, 10, 14, 12);
const DENTIST = "The dentist appointment is next Tuesday at 2 pm";
const WORDED = "I have a dentist appointment next Tuesday at 2 pm";

const logged: [string, Record<string, unknown>][] = [];

async function setUp<T>(name: string, oneNote: boolean | undefined, body: (desk: NotesDesk, store: PlainStore["notes"]) => Promise<T>): Promise<T> {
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
      log: (event, fields) => {
        logged.push([event, fields ?? {}]);
      },
      ...(oneNote === undefined ? {} : { oneNote: () => oneNote, supersedes: () => oneNote }),
    };
    return body(keptByKeeper(new NotesDesk(host)), store);
  });
}

const turn = (extra: Partial<NoteWork> = {}): NoteWork => ({
  source: () => LEGACY_SOURCE,
  outside: () => false,
  thread: () => undefined,
  cause: "turn",
  turn: "t-1",
  ...extra,
});
const sweep = (cause: "sweep" | "import" = "sweep"): NoteWork => ({ ...MEMORY_UPKEEP, cause });

const byOf = async (store: PlainStore["notes"], id: number) => (await store.list({ limit: 50 })).find((note) => note.id === id);

/** The refusal of a change, or "done". */
async function tried(change: Promise<unknown>): Promise<string> {
  return change.then(
    () => "done",
    (error: unknown) => (error instanceof NoteRefused ? error.code : String(error)),
  );
}

describe("a note code keeps for the person's ask is theirs (lab, P10-a)", () => {
  it("P10-a: code's own note act stores the note `by: you`; a model's plain note and a note kept by a task stay your Sylo's", async () => {
    await setUp("floor-stamp", true, async (desk, store) => {
      const asked = await desk.announcing(turn({ forPerson: true })).add(DENTIST, NOW, { outside: false });
      expect(asked.by).toBe("you");
      expect((await byOf(store, asked.id))?.by).toBe("you");
      const model = await desk.announcing(turn()).add("Likes oat milk in coffee", NOW, { outside: false });
      expect(model.by).toBe("sylo");
      const task = await desk.announcing({ ...turn(), cause: "run", runId: "r-1" }).add("Parks behind the office", NOW, { outside: false });
      expect(task.by).toBe("sylo");
    });
  });

  it("P10-a: the words of an edit act are theirs (`by: you`), and a change that gives no words leaves who wrote them", async () => {
    await setUp("floor-edit-stamp", true, async (desk, store) => {
      const kept = await store.add("Dentist next Tuesday at 2 pm", NOW - 1000, { outside: false, by: "sylo" });
      const edit = await desk.announcing(turn({ forPerson: true })).edit(kept.id, kept.version, { text: DENTIST }, NOW, "sylo");
      expect(edit.outcome).toBe("done");
      expect((await byOf(store, kept.id))?.by).toBe("you");
      const other = await store.add("Parks behind the office", NOW - 900, { outside: false, by: "sylo" });
      await desk.announcing(turn({ forPerson: true })).edit(other.id, other.version, { topic: "Work" }, NOW, "sylo");
      expect((await byOf(store, other.id))?.by).toBe("sylo");
    });
  });
});

describe("no background pass changes a note the person wrote, at the notes desk (lab, P10-d)", () => {
  const changes = [
    [
      "a fade (cleanup, own-state cleanup, the short-fact pass)",
      (store: NoteStore, id: number, version: number) => store.edit(id, version, { faded: true }, NOW, "sylo"),
    ],
    [
      "a replacement (supersede)",
      (store: NoteStore, id: number, version: number) => store.edit(id, version, { faded: true, replacedBy: 99, until: "2026-11-14" }, NOW, "sylo"),
    ],
    ["new words (details move, sweep)", (store: NoteStore, id: number, version: number) => store.edit(id, version, { text: WORDED }, NOW, "sylo")],
    ["a new weight (weight pass)", (store: NoteStore, id: number, version: number) => store.edit(id, version, { importance: 0.2 }, NOW, "sylo")],
    ["a removal by number", (store: NoteStore, id: number) => store.remove({ ids: [id] }, NOW)],
    ["a removal that names what it saw", (store: NoteStore, id: number, version: number) => store.removeSeen([{ id, version }], NOW)],
  ] as const;

  describe.each(["sweep", "import"] as const)("by %s work", (cause) => {
    it.each(changes)("P10-d: %s is refused not_yours, and the note is as it was", async (_name, change) => {
      await setUp(`floor-${cause}-${_name.length}`, true, async (desk, store) => {
        const mine = await store.add(DENTIST, NOW - 1000, { outside: false, by: "you" });
        logged.length = 0;
        expect(await tried(change(desk.announcing(sweep(cause)), mine.id, mine.version))).toBe("not_yours");
        expect(await byOf(store, mine.id)).toMatchObject({ text: DENTIST, version: mine.version });
        expect((await byOf(store, mine.id))?.faded).not.toBe(true);
        expect(logged).toContainEqual(["notes.op", expect.objectContaining({ outcome: "refused", code: "not_yours" })]);
        // nothing of the note's words or number is in the log
        expect(JSON.stringify(logged)).not.toMatch(/dentist|Tuesday/iu);
      });
    });
  });

  it("P10-d: a note whose importance the person set is theirs too, whoever wrote its words", async () => {
    await setUp("floor-pinned", true, async (desk, store) => {
      const note = await store.add("Parks behind the office", NOW - 1000, { outside: false, by: "sylo" });
      const pinned = await store.edit(note.id, note.version, { importance: 0.9 }, NOW, "you");
      expect(pinned.outcome === "done" && pinned.note.importanceBy).toBe("you");
      const version = pinned.outcome === "done" ? pinned.note.version : 0;
      expect(await tried(desk.announcing(sweep()).edit(note.id, version, { faded: true }, NOW, "sylo"))).toBe("not_yours");
    });
  });

  it("P10-d: a replacement a sweep's add asks for (supersede) is refused, and the new note is not kept", async () => {
    await setUp("floor-supersede", true, async (desk, store) => {
      const mine = await store.add(DENTIST, NOW - 1000, { outside: false, by: "you" });
      const origin = { outside: false, replaces: mine.id, replacesVersion: mine.version } as Parameters<NoteStore["add"]>[2];
      expect(await tried(desk.announcing(sweep()).add("The dentist appointment moved to Wednesday at 4 pm", NOW, origin))).toBe("not_yours");
      expect((await store.list({ limit: 50 })).map((note) => note.id)).toEqual([mine.id]);
      expect((await byOf(store, mine.id))?.faded).not.toBe(true);
    });
  });

  it("P10-d: a pass that only files, cites or counts one more saying is not refused", async () => {
    await setUp("floor-metadata", true, async (desk, store) => {
      const mine = await store.add(DENTIST, NOW - 1000, { outside: false, by: "you" });
      expect(await tried(desk.announcing(sweep()).edit(mine.id, mine.version, { key: "dentist", topic: "Health" }, NOW, "sylo"))).toBe("done");
      const now = await byOf(store, mine.id);
      expect(await tried(desk.announcing(sweep()).edit(mine.id, now?.version ?? 0, { reinforce: true }, NOW, "sylo"))).toBe("done");
      expect(await byOf(store, mine.id)).toMatchObject({ text: DENTIST, key: "dentist", by: "you" });
    });
  });

  it("P10-d: the person's own turn changes their note (a task and a turn are not background)", async () => {
    await setUp("floor-turn", true, async (desk, store) => {
      const mine = await store.add(DENTIST, NOW - 1000, { outside: false, by: "you" });
      expect(await tried(desk.announcing(turn()).edit(mine.id, mine.version, { text: WORDED }, NOW, "sylo"))).toBe("done");
      const again = await byOf(store, mine.id);
      expect(await tried(desk.announcing({ ...turn(), cause: "run", runId: "r-1" }).remove({ ids: [mine.id] }, NOW))).toBe("done");
      expect(again?.text).toBe(WORDED);
      expect(await byOf(store, mine.id)).toBeUndefined();
    });
  });

  it("P10-c: a note your Sylo kept on its own is changed by a background pass as before", async () => {
    await setUp("floor-sylos-own", true, async (desk, store) => {
      const own = await store.add("Likes oat milk in coffee", NOW - 1000, { outside: false, by: "sylo" });
      const imported = await store.add("Parks behind the office", NOW - 900, { outside: false, by: "import" });
      expect(await tried(desk.announcing(sweep()).edit(own.id, own.version, { faded: true }, NOW, "sylo"))).toBe("done");
      expect(await tried(desk.announcing(sweep("import")).remove({ ids: [imported.id] }, NOW))).toBe("done");
      expect((await byOf(store, own.id))?.faded).toBe(true);
    });
  });
});
