// One thing is one note for every writer (lab), at the one place every note add passes: the notes desk's in-step add. A task's
// command, a turn's, the memory sweep's and an outcome's all reach it, so none can keep a second live note beside one that says the same thing,
// whatever the store holds it as (plain or sensitive) and however many other notes the person has. An import is as it was.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { sameNote } from "@sylo/loop/routine-raised";
import { type KeepingRead, type Note, NoteRefused, type NoteStore } from "@sylo/loop/store";
import { GUIDE_PAGES } from "@sylo/mepedia/seed-guide";
import { LEGACY_SOURCE, MEMORY_SOURCE, type WorkSource } from "@sylo/protocol/client/work-source";
import { describe, expect, it } from "vitest";
import { type DreamCard, type DreamHost, DreamingDesk } from "./dreaming-desk.ts";
import { MepediaSeed, seededNotes } from "./mepedia-seed.ts";
import { editWithRetry } from "./note-edit-retry.ts";
import { NotesDesk, type NotesHost, type NoteWork, SameNoteRefused } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { keptByKeeper } from "./test-kept.ts";
import { touchedId } from "./touched-note.ts";

const NOW = Date.UTC(2026, 10, 10, 12);
const FOUR_THIRTY = "Dentist Thu Nov 12 at 4:30 pm";
const THREE = "Dentist Thu Nov 12 at 3 pm";
const NAMES = ["a", "b", "c", "d", "e", "f", "g", "h"] as const;

const logged: [string, Record<string, unknown>][] = [];

/** A desk over a plain store, with the mode's `oneNote` as given; the desk and the store to put the person's own notes in. */
async function setUp<T>(
  name: string,
  oneNote: boolean | undefined,
  body: (desk: NotesDesk, store: PlainStore["notes"]) => Promise<T>,
  supersedes?: boolean,
  extra: Partial<NotesHost> = {},
): Promise<T> {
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
      ...(oneNote === undefined ? {} : { oneNote: () => oneNote }),
      ...(supersedes === undefined ? {} : { supersedes: () => supersedes }),
      ...extra,
    };
    return body(keptByKeeper(new NotesDesk(host)), store);
  });
}

// The cost tests below read what the same-thing check opens, so their adds skip the slot search (`addsBeside`), which reads notes of its own.
const workOf = (cause: NoteWork["cause"]): NoteWork => ({
  source: () => LEGACY_SOURCE,
  outside: () => false,
  thread: () => undefined,
  cause,
  ...(cause === "turn" ? { turn: "t-1" } : {}),
  ...(cause === "run" ? { runId: "run-1" } : {}),
});

const liveTexts = async (store: PlainStore["notes"]): Promise<string[]> => (await store.list({ limit: 50 })).map((note) => note.text);

describe("one thing is one note, at the desk every writer reaches (lab, oneNote)", () => {
  it.each(["run", "turn", "sweep"] as const)("a %s's note saying what a live plain note does is refused, and one live note is left", async (cause) => {
    await setUp(`one-note-desk-plain-${cause}`, true, async (desk, store) => {
      await store.add(FOUR_THIRTY, NOW - 1000, { outside: false, by: "you" });
      await expect(desk.announcing(workOf(cause)).add(THREE, NOW, { outside: false })).rejects.toBeInstanceOf(NoteRefused);
      expect(await liveTexts(store)).toEqual([FOUR_THIRTY]);
    });
  });

  it("the same when the live note is sensitive, and the refusal says nothing of its words", async () => {
    await setUp("one-note-desk-sensitive", true, async (desk, store) => {
      await store.add(FOUR_THIRTY, NOW - 1000, { outside: false, by: "you", sensitive: true });
      const refusal: unknown = await desk
        .announcing(workOf("run"))
        .add(THREE, NOW, { outside: false })
        .catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(NoteRefused);
      expect(String((refusal as Error).message)).not.toMatch(/dentist|4:30|pm/iu);
      expect(await liveTexts(store)).toEqual([FOUR_THIRTY]);
    });
  });

  it("the live note is found among many others that hold the new words better and are newer", async () => {
    await setUp("one-note-desk-crowd", true, async (desk, store) => {
      await store.add(FOUR_THIRTY, NOW - 100_000, { outside: false, by: "you", sensitive: true });
      for (const [place, name] of NAMES.entries()) {
        await store.add(`Dentist Thu Nov ${place + 1} at 3 pm, bring ${name} 12 forms`, NOW - 50_000 + place, { outside: false, by: "you" });
      }
      await store.add("Dentist Thu Nov 9 at 3 pm, bring i 12 forms", NOW - 1, { outside: false, by: "you" });
      const before = (await store.list({ limit: 50 })).length;
      await expect(desk.announcing(workOf("run")).add(THREE, NOW, { outside: false })).rejects.toBeInstanceOf(NoteRefused);
      expect(await store.count()).toBe(before);
    });
  });

  it("a different note on the same day, and a note that replaces the very one it is about, are kept", async () => {
    await setUp("one-note-desk-kept", true, async (desk, store) => {
      const old = await store.add(FOUR_THIRTY, NOW - 1000, { outside: false });
      const run = desk.announcing(workOf("run"));
      await run.add("Factor menu by Nov 12", NOW, { outside: false });
      // What `commandNotesOf` hands the desk for `--replaces`: a member the store's own origin does not name.
      await run.add(THREE, NOW, { outside: false, ...{ replaces: old.id } });
      expect(await store.count()).toBe(3);
    });
  });

  it("a first save's card told again stands as saved when the note only gained a topic, a key or the mark since; changed words or a replacement still say changed", async () => {
    await setUp("one-note-desk-receipt-tagged", true, async (desk, store) => {
      const kept = await store.add("Physio on Tuesdays", NOW - 1000, { outside: false });
      expect((await desk.receiptStanding(kept.id, kept.version, false, true)).standing).toBe("current");
      // The filing gives it a topic and a key, and the mark with them: the words are as they were saved.
      const tagged = await store.edit(kept.id, kept.version, { topic: "health", key: "physio", sensitive: true }, NOW, "sylo");
      if (tagged.outcome !== "done") {
        throw new Error("not tagged");
      }
      expect(tagged.note.version).toBeGreaterThan(kept.version);
      expect(await desk.receiptStanding(kept.id, kept.version, false, true)).toEqual({ standing: "current" });
      // A card of another kind at that version, and one for a version the note has not reached, are as they were.
      expect((await desk.receiptStanding(kept.id, kept.version, false)).standing).toBe("changed");
      expect((await desk.receiptStanding(kept.id, tagged.note.version + 1, false, true)).standing).toBe("changed");
      // Words that changed later are a change.
      const worded = await store.edit(kept.id, tagged.note.version, { text: "Physio on Thursdays" }, NOW + 1, "sylo");
      expect(worded.outcome).toBe("done");
      expect((await desk.receiptStanding(kept.id, kept.version, false, true)).standing).toBe("changed");
      // A plain note that only gained a topic is shown as it reads now; one a newer fact replaced is a change.
      const seat = await store.add("Prefers the aisle seat", NOW - 900, { outside: false });
      const filed = await store.edit(seat.id, seat.version, { topic: "travel" }, NOW, "sylo");
      if (filed.outcome !== "done") {
        throw new Error("not filed");
      }
      expect(await desk.receiptStanding(seat.id, seat.version, false, true)).toMatchObject({
        standing: "current",
        shown: { note: seat.id, version: filed.note.version, text: "Prefers the aisle seat", topic: "travel" },
      });
      expect((await store.edit(seat.id, filed.note.version, { faded: true }, NOW + 1, "sylo")).outcome).toBe("done");
      expect((await desk.receiptStanding(seat.id, seat.version, false, true)).standing).toBe("changed");
    });
  });

  it("a note added plain and marked sensitive afterwards still refuses the same thing, and the read that tells own changes no longer returns it", async () => {
    await setUp("one-note-desk-marked-later", true, async (desk, store) => {
      const old = await store.add(FOUR_THIRTY, NOW - 1000, { outside: false, by: "you" });
      const marked = await store.edit(old.id, old.version, { sensitive: true }, NOW, "you");
      expect(marked.outcome).toBe("done");
      await expect(desk.announcing(workOf("run")).add(THREE, NOW, { outside: false })).rejects.toBeInstanceOf(NoteRefused);
      expect(await liveTexts(store)).toEqual([FOUR_THIRTY]);
      // The query `Sylo.#ownNoteSource` reads a changed note with: a note marked sensitive since it was changed is left out before its words are read.
      expect(await store.list({ limit: 1, offset: 0, before: old.id + 1, leaveOutSensitive: true, leaveOutFaded: true })).toEqual([]);
    });
  });

  it("a faded note is no live note: the same words are a new note again", async () => {
    await setUp("one-note-desk-faded", true, async (desk, store) => {
      const old = await store.add(FOUR_THIRTY, NOW - 1000, { outside: false, by: "you" });
      await store.edit(old.id, old.version, { faded: true }, NOW, "you");
      await desk.announcing(workOf("run")).add(THREE, NOW, { outside: false });
      expect(await store.count()).toBe(2);
    });
  });

  it("an import's lines are exact-only, and keep both notes", async () => {
    await setUp("one-note-desk-import", true, async (desk, store) => {
      await store.add(FOUR_THIRTY, NOW - 1000, { outside: false, by: "you" });
      await desk.announcing(workOf("import")).add(THREE, NOW, { outside: false, by: "import" });
      expect(await store.count()).toBe(2);
    });
  });
});

/** The store with a count of the notes its reads hand back: what a sealed store would open (decrypt). */
function counting(store: NoteStore): { readonly notes: NoteStore; readonly opened: () => number; readonly reset: () => void } {
  let opened = 0;
  const notes = new Proxy(store, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== "function") {
        return value;
      }
      if (property === "list" || property === "search") {
        return async (...args: unknown[]): Promise<readonly unknown[]> => {
          const found = (await (value as (...each: unknown[]) => Promise<readonly unknown[]>).apply(target, args)) as readonly unknown[];
          opened += found.length;
          return found;
        };
      }
      return value.bind(target);
    },
  });
  return {
    notes,
    opened: () => opened,
    reset: () => {
      opened = 0;
    },
  };
}

/** A desk over a counting store, with the person's own `crowd` notes already kept. */
async function crowded<T>(
  name: string,
  crowd: number,
  body: (desk: NotesDesk, store: PlainStore["notes"], spy: ReturnType<typeof counting>) => Promise<T>,
): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local").notes;
    for (let at = 0; at < crowd; at += 1) {
      await store.add(`Crowd note ${at} about pottery glaze ${at * 7}`, NOW - 1_000_000 + at, { outside: false, by: "you" });
    }
    const spy = counting(store);
    const host: NotesHost = {
      storage: state.storage,
      notes: spy.notes,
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
    const desk = keptByKeeper(new NotesDesk(host));
    // The notes written straight to the store are followed, as the object follows any writer that reaches it.
    await desk.changedAnew();
    return body(desk, store, spy);
  });
}

describe("the check reads a memory-only index, not the notes (lab)", () => {
  it("50 adds after the first open no note, and the first opens at most 200 of 250", async () => {
    await crowded("one-note-index-cost", 250, async (desk, _store, spy) => {
      const run = desk.announcing({ ...workOf("run"), addsBeside: true });
      await run.add("Garden journal entry zero about tomatoes", NOW, { outside: false });
      expect(spy.opened()).toBeGreaterThan(0);
      expect(spy.opened()).toBeLessThanOrEqual(200);
      spy.reset();
      for (let at = 1; at <= 50; at += 1) {
        await run.add(`Garden journal entry ${at} about ${at * 3} tomatoes`, NOW + at, { outside: false });
      }
      expect(spy.opened()).toBe(0);
    });
  });

  it("the checked add opens none either, and still refuses what a live note says", async () => {
    await crowded("one-note-index-checked", 60, async (desk, store, spy) => {
      await desk.addChecked(FOUR_THIRTY, NOW, { outside: false, by: "sylo" });
      spy.reset();
      for (let at = 0; at < 50; at += 1) {
        await desk.addChecked(`Checked journal entry ${at} about ${at * 5} peppers`, NOW + at, { outside: false, by: "sylo" });
      }
      await expect(desk.addChecked(THREE, NOW, { outside: false, by: "sylo" })).rejects.toBeInstanceOf(SameNoteRefused);
      expect(spy.opened()).toBe(0);
      expect(await store.count()).toBe(111);
    });
  });

  it("a sensitivity flip, an edit and a removal keep the index right, with no note opened", async () => {
    await crowded("one-note-index-changes", 30, async (desk, store, spy) => {
      const run = desk.announcing({ ...workOf("run"), addsBeside: true });
      const old = await run.add(FOUR_THIRTY, NOW - 1000, { outside: false, by: "you" });
      await expect(run.add(THREE, NOW, { outside: false })).rejects.toBeInstanceOf(SameNoteRefused);
      spy.reset();
      // Marked sensitive: still one live note on the thing.
      const marked = await run.edit(old.id, old.version, { sensitive: true }, NOW, "you");
      expect(marked.outcome).toBe("done");
      await expect(run.add(THREE, NOW, { outside: false })).rejects.toBeInstanceOf(SameNoteRefused);
      // Edited to another day: the old day is free, the new one is taken.
      const moved = await run.edit(old.id, old.version + 1, { text: "Dentist Fri Nov 13 at 9 am" }, NOW, "you");
      expect(moved.outcome).toBe("done");
      await run.add(THREE, NOW, { outside: false });
      await expect(run.add("Dentist Fri Nov 13 at 10 am", NOW, { outside: false })).rejects.toBeInstanceOf(SameNoteRefused);
      // Removed: its day is free again.
      await run.remove({ ids: [old.id] }, NOW);
      await run.add("Dentist Fri Nov 13 at 10 am", NOW, { outside: false });
      // Faded: a faded note is no live note.
      const three = (await store.list({ limit: 5 })).find((note) => note.text === THREE);
      expect(three).toBeDefined();
      await run.edit(three?.id ?? 0, three?.version ?? 0, { faded: true }, NOW, "you");
      await run.add(FOUR_THIRTY, NOW, { outside: false });
      expect(spy.opened()).toBe(0);
    });
  });

  it("a writer that reached the raw store is followed once the desk is told, reading only the notes it changed", async () => {
    await crowded("one-note-index-raw", 40, async (desk, store, spy) => {
      const run = desk.announcing({ ...workOf("run"), addsBeside: true });
      await run.add("Warm up the index", NOW, { outside: false });
      const old = await store.add(FOUR_THIRTY, NOW - 1000, { outside: false, by: "you" });
      await desk.changedAnew();
      spy.reset();
      await expect(run.add(THREE, NOW, { outside: false })).rejects.toBeInstanceOf(SameNoteRefused);
      expect(spy.opened()).toBeLessThanOrEqual(1);
      await store.edit(old.id, old.version, { text: "Dentist Fri Nov 13 at 9 am" }, NOW, "you");
      await desk.changedAnew();
      await run.add(THREE, NOW, { outside: false });
      await store.remove({ ids: [old.id] }, NOW);
      await desk.changedAnew();
      await run.add("Dentist Fri Nov 13 at 9 am", NOW, { outside: false });
      expect(spy.opened()).toBeLessThanOrEqual(3);
    });
  });

  it("the index is dropped when the keys lock: the next check reads the notes again", async () => {
    await crowded("one-note-index-lock", 40, async (desk, _store, spy) => {
      const run = desk.announcing(workOf("run"));
      await run.add("Warm up the index", NOW, { outside: false });
      spy.reset();
      await run.add("Still warm", NOW, { outside: false });
      expect(spy.opened()).toBe(0);
      desk.forget();
      await run.add("Cold again", NOW, { outside: false });
      expect(spy.opened()).toBeGreaterThan(0);
    });
  });
});

const SETTING: KeepingRead = { state: "default" };

describe("the writers that reach the raw store file through the checked add (lab)", () => {
  it("a kept habit card whose fact is a live note's words files nothing, and the card is kept", async () => {
    await runInDurableObject(syloStub(env, "one-note-dreaming"), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local").notes;
      const host: NotesHost = {
        storage: state.storage,
        notes: store,
        keeping: async () => SETTING,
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
      const desk = keptByKeeper(new NotesDesk(host));
      await store.add(FOUR_THIRTY, NOW - 1000, { outside: false, by: "you", sensitive: true });
      const cards: DreamCard[] = [];
      const logs: string[] = [];
      const dream: DreamHost & { readonly addNote: NotesDesk["addChecked"] } = {
        log: (event, fields) => void logs.push(JSON.stringify({ event, ...fields })),
        storage: state.storage,
        now: () => NOW,
        model: () => undefined,
        names: () => ({ person: "Mira" }),
        notes: store,
        addNote: (text, at, origin) => desk.addChecked(text, at, origin),
        source: MEMORY_SOURCE,
        pages: { list: async () => [] },
        keeping: async () => SETTING,
        serialize: (task) => task(),
        similar: () => [],
        cards: { list: async () => [...cards], put: async (card) => void cards.push(card) },
        busy: () => false,
        failed: (error) => {
          throw error;
        },
      };
      const app: WorkSource = { app: "a-calendar", by: "app", action: "summarize" };
      const dreaming = new DreamingDesk(dream);
      expect(await dreaming.proposeApp(THREE, "Calendar", app)).toBe("done");
      const id = cards.at(-1)?.proposal.id ?? "";
      expect(await dreaming.answer(id, true)).toBe("kept");
      expect(await liveTexts(store)).toEqual([FOUR_THIRTY]);
      expect(cards.at(-1)?.state).toBe("kept");
      expect(logs.map((line) => JSON.parse(line) as Record<string, unknown>)).toContainEqual({
        event: "pages.dreaming",
        outcome: "kept",
        kind: "habit",
        same: 1,
      });
      expect(logs.join("")).not.toMatch(/dentist|4:30/iu);
    });
  });

  it("a seed guide note equal to a person's note is refused: nothing of theirs is adopted, edited or removed", async () => {
    await runInDurableObject(syloStub(env, "one-note-seed"), async (_instance, state) => {
      const plain = new PlainStore(state.storage, "local");
      const store = plain.notes;
      const host: NotesHost = {
        storage: state.storage,
        notes: store,
        keeping: async () => SETTING,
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
      const desk = keptByKeeper(new NotesDesk(host));
      const guide = GUIDE_PAGES[0];
      const words = Object.values(guide?.notes ?? {})[1] ?? "";
      expect(words).not.toBe("");
      const theirs = await store.add(words, NOW - 5000, { outside: false, by: "you" });
      const seed = new MepediaSeed({
        kept: state.storage.kv,
        ready: () => true,
        named: () => true,
        names: () => ({ person: "Jo", sylo: "Max" }),
        startedAt: () => NOW - 10_000,
        now: () => NOW,
        dayOf: async () => "2026-11-10",
        keeping: async () => SETTING,
        pages: plain.pages,
        notes: store,
        addNote: (text, at, origin, own) => desk.addChecked(text, at, origin, own),
        notesChanged: async () => undefined,
        serialize: (task) => task(),
        tell: async () => undefined,
        settle: async () => undefined,
        failed: (error) => {
          throw error;
        },
      });
      seed.sweep();
      await seed.settled();
      expect(seededNotes(state.storage.kv).has(theirs.id)).toBe(false);
      const live = await store.list({ limit: 100 });
      expect(live.filter((note) => note.text === words)).toHaveLength(1);
      const kept = live.find((note) => note.id === theirs.id);
      expect(kept).toMatchObject({ by: "you", version: 1, text: words });
      // The guide page that rests on that sentence is not made, and none of the seed's other notes are left behind it.
      expect(await plain.pages.get({ address: guide?.address ?? "" })).toBeUndefined();
      expect(live.map((note) => note.id)).toEqual([theirs.id]);
      // Another wake leaves the person's note alone too.
      seed.sweep();
      await seed.settled();
      expect((await store.list({ limit: 100 })).map((note) => [note.id, note.version])).toEqual([[theirs.id, 1]]);
    });
  });

  it("the seed's own dated notes are not held against each other: the person's page and their Sylo's are both made", async () => {
    await runInDurableObject(syloStub(env, "one-note-seed-own"), async (_instance, state) => {
      const plain = new PlainStore(state.storage, "local");
      const store = plain.notes;
      const desk = keptByKeeper(
        new NotesDesk({
          storage: state.storage,
          notes: store,
          keeping: async () => SETTING,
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
        }),
      );
      const seed = new MepediaSeed({
        kept: state.storage.kv,
        ready: () => true,
        named: () => true,
        names: () => ({ person: "Jack", sylo: "Max" }),
        startedAt: () => NOW - 10_000,
        now: () => NOW,
        dayOf: async () => "2026-11-10",
        keeping: async () => SETTING,
        pages: plain.pages,
        notes: store,
        addNote: (text, at, origin, own) => desk.addChecked(text, at, origin, own),
        notesChanged: async () => undefined,
        serialize: (task) => task(),
        tell: async () => undefined,
        settle: async () => undefined,
        failed: (error) => {
          throw error;
        },
      });
      seed.sweep();
      await seed.settled();
      const addresses = (await plain.pages.list({ limit: 50 })).map((page) => page.address).sort();
      expect(addresses).toEqual(["concept/sylo", "concept/your-sylo", "person/you"]);
    });
  });

  it("an account seeded without your Sylo's page gets it on its next wake, once", async () => {
    await runInDurableObject(syloStub(env, "one-note-seed-repair"), async (_instance, state) => {
      const plain = new PlainStore(state.storage, "local");
      const store = plain.notes;
      const deskOf = () =>
        keptByKeeper(
          new NotesDesk({
            storage: state.storage,
            notes: store,
            keeping: async () => SETTING,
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
          }),
        );
      const seedWith = (addNote: ConstructorParameters<typeof MepediaSeed>[0]["addNote"]) =>
        new MepediaSeed({
          kept: state.storage.kv,
          ready: () => true,
          named: () => true,
          names: () => ({ person: "Jack", sylo: "Max" }),
          startedAt: () => NOW - 10_000,
          now: () => NOW,
          dayOf: async () => "2026-11-10",
          keeping: async () => SETTING,
          pages: plain.pages,
          notes: store,
          addNote,
          notesChanged: async () => undefined,
          serialize: (task) => task(),
          tell: async () => undefined,
          settle: async () => undefined,
          failed: (error) => {
            throw error;
          },
        });
      // the seed as it was: the checked add held each note against all the others, so the Sylo's dated note was refused
      const first = deskOf();
      const before = seedWith((text, at, origin) => first.addChecked(text, at, origin));
      before.sweep();
      await before.settled();
      expect((await plain.pages.list({ limit: 50 })).map((page) => page.address).sort()).toEqual(["concept/sylo", "person/you"]);
      // a later wake: the object starts again, and its desk with it
      const later = deskOf();
      const now = seedWith((text, at, origin, own) => later.addChecked(text, at, origin, own));
      now.sweep();
      await now.settled();
      expect((await plain.pages.list({ limit: 50 })).map((page) => page.address).sort()).toEqual(["concept/sylo", "concept/your-sylo", "person/you"]);
    });
  });
});

describe("the index answers as `sameNote` does over the same notes", () => {
  const livePhrases = [
    "Dentist Thu Nov 12 at 4:30 pm",
    "Pick up Zoë's parcel on May 3, bring the receipt",
    "Café Müller booking Dec 24 for four people",
    "Call mum",
    "Sylo wants a quiet week on Monday Jan 5",
    "Passport renewal due Nov 12, photo needed",
  ];
  const askedPhrases = [
    "Dentist Thu Nov 12 at 3 pm",
    "dentist thu nov 12 at 4:30 PM!",
    "Dentist appointment on Thursday Nov 12 at 3 pm.",
    "Parcel for Zoe on 3 May, receipt needed",
    "Cafe Muller Dec 24 table for five",
    "Café Müller booking Dec 24 for four people",
    "CALL MUM",
    "Call mum on Nov 12",
    "Monday Jan 5 Sylo week",
    "Photo for passport Nov 12",
    "Nothing like any of it",
  ];

  /** What the check must say of `asked` over `kept`: the newest exact note, else the newest same-thing one, by `sameNote` alone. */
  function expectedOf(asked: string, kept: readonly { readonly id: number; readonly text: string }[]): { id: number; exact: boolean } | undefined {
    let expected: { id: number; exact: boolean } | undefined;
    for (const note of [...kept].reverse()) {
      const found = sameNote(asked, note.text);
      if (found === "exact") {
        return { id: note.id, exact: true };
      }
      if (found === "same") {
        expected ??= { id: note.id, exact: false };
      }
    }
    return expected;
  }

  it("refuses the same notes with the same note's number and the same exactness, sensitive ones included", async () => {
    await setUp("one-note-index-parity", true, async (desk, store) => {
      const kept: { id: number; text: string }[] = [];
      for (const [at, text] of livePhrases.entries()) {
        kept.push(await store.add(text, NOW - 10_000 + at, { outside: false, by: "you", ...(at % 2 === 0 ? { sensitive: true } : {}) }));
      }
      const run = desk.announcing(workOf("run"));
      for (const asked of askedPhrases) {
        const expected = expectedOf(asked, kept);
        const outcome = await run.add(asked, NOW, { outside: false }).then(
          (added) => added,
          (error: unknown) => error,
        );
        if (expected === undefined) {
          expect(outcome, asked).not.toBeInstanceOf(Error);
          await run.remove({ ids: [(outcome as { id: number }).id] }, NOW);
        } else {
          expect(outcome, asked).toBeInstanceOf(SameNoteRefused);
          expect({ id: (outcome as SameNoteRefused).id, exact: (outcome as SameNoteRefused).exact }, asked).toEqual(expected);
        }
      }
    });
  });
});

/** A desk whose serialised steps are counted: what the store was asked, in order, and inside which step. */
async function counted<T>(
  name: string,
  oneNote: boolean | undefined,
  body: (desk: NotesDesk, store: PlainStore["notes"], log: string[]) => Promise<T>,
  own?: number[],
): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local").notes;
    const log: string[] = [];
    const watching = new Set<PropertyKey>(["add", "edit", "remove"]);
    const watched: PlainStore["notes"] = new Proxy(store, {
      get: (target, property) => {
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === "function"
          ? (...args: unknown[]) => {
              if (watching.has(property)) {
                log.push(String(property));
              }
              return value.apply(target, args);
            }
          : value;
      },
    });
    const host: NotesHost = {
      storage: state.storage,
      notes: watched,
      keeping: async () => ({ state: "default" }),
      now: () => NOW,
      ready: () => true,
      broadcast: () => undefined,
      sendTo: () => undefined,
      rekey: () => undefined,
      serialize: async (task) => {
        log.push("step");
        const done = await task();
        log.push("end");
        return done;
      },
      changed: () => undefined,
      failed: (error) => {
        throw error;
      },
      keepAlive: () => undefined,
      ownChange: (id) => own?.push(id),
      ...(oneNote === undefined ? {} : { oneNote: () => oneNote }),
    };
    return body(keptByKeeper(new NotesDesk(host)), store, log);
  });
}

const liveOf = async (store: PlainStore["notes"]) => (await store.list({ limit: 50 })).filter((note) => note.faded !== true);

describe("a replacement is one step at the desk (lab, oneNote)", () => {
  it.each(["turn", "run"] as const)("a %s's replacement keeps the new note and fades the old behind it, inside one serialised step", async (cause) => {
    await counted(`one-step-${cause}`, true, async (desk, store, log) => {
      const old = await store.add(FOUR_THIRTY, NOW - 1000, { outside: false });
      log.length = 0;
      const kept = await desk.announcing(workOf(cause)).add(THREE, NOW, { outside: false, ...{ replaces: old.id, replacesVersion: old.version } });
      expect(log).toEqual(["step", "add", "edit", "end"]);
      expect((await liveOf(store)).map((note) => note.text)).toEqual([THREE]);
      const [was] = await store.list({ limit: 1, offset: 0, before: old.id + 1 });
      expect(was).toMatchObject({ faded: true, replacedBy: kept.id });
    });
  });

  it("an old note whose version moved, one that is gone, faded or the person's own: nothing is written and the refusal names its number alone", async () => {
    await counted("one-step-refused", true, async (desk, store, log) => {
      const old = await store.add(FOUR_THIRTY, NOW - 1000, { outside: false });
      await store.edit(old.id, old.version, { importance: 0.7 }, NOW - 500, "sylo");
      const own = await store.add("Pharmacy Fri Nov 13 at 9 am", NOW - 900, { outside: false, by: "you" });
      const gone = await store.add("Plumber Mon Nov 16 at 8 am", NOW - 800, { outside: false });
      await store.remove({ ids: [gone.id] }, NOW - 700);
      log.length = 0;
      const run = desk.announcing(workOf("run"));
      for (const replaces of [
        { replaces: old.id, replacesVersion: old.version },
        { replaces: gone.id, replacesVersion: gone.version },
        { replaces: own.id, replacesVersion: own.version },
        { replaces: 99, replacesVersion: 1 },
      ]) {
        const refusal: unknown = await run.add(THREE, NOW, { outside: false, ...replaces }).catch((error: unknown) => error);
        expect(refusal).toBeInstanceOf(SameNoteRefused);
        expect(String((refusal as Error).message)).not.toMatch(/dentist|4:30|pm/iu);
      }
      expect(log.filter((each) => each !== "step" && each !== "end")).toEqual([]);
      expect((await liveOf(store)).map((note) => note.text).sort()).toEqual([FOUR_THIRTY, "Pharmacy Fri Nov 13 at 9 am"].sort());
      // faded already
      const fresh = await store.list({ limit: 1, offset: 0, before: old.id + 1 });
      await store.edit(old.id, fresh[0]?.version ?? 0, { faded: true }, NOW, "sylo");
      const now = await store.list({ limit: 1, offset: 0, before: old.id + 1 });
      await expect(run.add(THREE, NOW, { outside: false, ...{ replaces: old.id, replacesVersion: now[0]?.version } })).rejects.toBeInstanceOf(SameNoteRefused);
      expect((await liveOf(store)).map((note) => note.text)).toEqual(["Pharmacy Fri Nov 13 at 9 am"]);
    });
  });
});

describe("the same words are no change at the desk (lab, oneNote)", () => {
  const spellings = [THREE, "dentist thu nov 12 AT 3 PM", "Dentist Thu Nov 12 at 3 pm."];

  it.each(spellings.map((each, at) => [at, each] as const))(
    "D1: a replacement with the note's own words (%#, %j) writes nothing: no add, no edit, no own change, the old note answered as it is",
    async (at, again) => {
      const own: number[] = [];
      await counted(
        `same-words-add-${at}`,
        true,
        async (desk, store, log) => {
          const old = await store.add(THREE, NOW - 1000, { outside: false });
          log.length = 0;
          const answered = await desk.announcing(workOf("run")).add(again, NOW, { outside: false, ...{ replaces: old.id, replacesVersion: old.version } });
          expect(answered).toMatchObject({ id: old.id, version: old.version, text: THREE });
          expect(log.filter((each) => each !== "step" && each !== "end")).toEqual([]);
          expect(own).toEqual([]);
          expect((await store.list({ limit: 10 })).map((note) => [note.id, note.faded === true])).toEqual([[old.id, false]]);
        },
        own,
      );
    },
  );

  it("D1: the same holds when the note is sensitive, and when another live note holds the words too", async () => {
    const own: number[] = [];
    await counted(
      "same-words-add-sensitive",
      true,
      async (desk, store, log) => {
        const old = await store.add(THREE, NOW - 1000, { outside: false, sensitive: true });
        log.length = 0;
        const answered = await desk
          .announcing(workOf("turn"))
          .add("dentist thu nov 12 at 3 pm", NOW, { outside: false, ...{ replaces: old.id, replacesVersion: old.version } });
        expect(answered.id).toBe(old.id);
        expect(log.filter((each) => each !== "step" && each !== "end")).toEqual([]);
        expect(own).toEqual([]);
      },
      own,
    );
  });

  it.each([
    ["the sensitive mark", { sensitive: true }],
    ["a topic", { topic: "health" }],
    ["a date it lasts until", { until: "2026-11-12" }],
    ["an importance", { importance: 0.8 }],
  ] as const)(
    "D1: a re-save of the same words that adds %s is a change: the one-step replacement is kept with it and the old note faded",
    async (_name, more) => {
      await counted(`same-words-add-more-${_name}`, true, async (desk, store, log) => {
        const old = await store.add(THREE, NOW - 1000, { outside: false });
        log.length = 0;
        const kept = await desk
          .announcing(workOf("run"))
          .add("dentist thu nov 12 at 3 pm", NOW, { outside: false, ...more, ...{ replaces: old.id, replacesVersion: old.version } });
        expect(kept.id).not.toBe(old.id);
        expect(kept).toMatchObject(more);
        expect(log.filter((each) => each !== "step" && each !== "end")).toEqual(["add", "edit"]);
        const [was] = await store.list({ limit: 1, offset: 0, before: old.id + 1 });
        expect(was).toMatchObject({ faded: true, replacedBy: kept.id });
        expect((await liveOf(store)).map((note) => note.id)).toEqual([kept.id]);
      });
    },
  );

  it("D1: a stale version or a faded note is still refused by number, never answered as unchanged", async () => {
    await counted("same-words-add-stale", true, async (desk, store, log) => {
      const old = await store.add(THREE, NOW - 1000, { outside: false });
      await store.edit(old.id, old.version, { importance: 0.7 }, NOW - 500, "sylo");
      log.length = 0;
      await expect(
        desk.announcing(workOf("run")).add(THREE, NOW, { outside: false, ...{ replaces: old.id, replacesVersion: old.version } }),
      ).rejects.toBeInstanceOf(SameNoteRefused);
      expect(log.filter((each) => each !== "step" && each !== "end")).toEqual([]);
    });
  });

  it.each(spellings.map((each, at) => [at, each] as const).slice(1))(
    "D2: a turn's edit of the note to its own words (%#, %j) writes nothing, tells nothing and counts no own change",
    async (at, again) => {
      const own: number[] = [];
      await counted(
        `same-words-edit-${at}`,
        true,
        async (desk, store, log) => {
          const old = await store.add(THREE, NOW - 1000, { outside: false });
          log.length = 0;
          const edit = await desk.announcing(workOf("turn")).edit(old.id, old.version, { text: again }, NOW, "sylo");
          expect(edit).toMatchObject({ outcome: "done", note: { id: old.id, version: old.version, text: THREE } });
          expect(edit.outcome === "done" ? edit.was : "none").toBeUndefined();
          expect(log.filter((each) => each !== "step" && each !== "end")).toEqual([]);
          expect(own).toEqual([]);
        },
        own,
      );
    },
  );

  it("D2: an edit at a version the command did not read still comes back changed, and an edit that also moves the topic is written", async () => {
    const own: number[] = [];
    await counted(
      "same-words-edit-other",
      true,
      async (desk, store, log) => {
        const old = await store.add(THREE, NOW - 1000, { outside: false });
        await store.edit(old.id, old.version, { importance: 0.7 }, NOW - 500, "sylo");
        log.length = 0;
        const stale = await desk.announcing(workOf("turn")).edit(old.id, old.version, { text: THREE.toLowerCase() }, NOW, "sylo");
        expect(stale.outcome).toBe("changed");
        const [now] = await store.list({ limit: 1 });
        const topic = await desk.announcing(workOf("turn")).edit(old.id, now?.version ?? 0, { text: THREE.toLowerCase(), topic: "Health" }, NOW, "sylo");
        expect(topic).toMatchObject({ outcome: "done", note: { topic: "Health" } });
        expect(log.filter((each) => each === "edit")).toHaveLength(2);
      },
      own,
    );
  });

  it("D3: a replacement with different words is still one step: the new note kept, the old one faded, one own change", async () => {
    const own: number[] = [];
    await counted(
      "same-words-different",
      true,
      async (desk, store, log) => {
        const old = await store.add(FOUR_THIRTY, NOW - 1000, { outside: false });
        log.length = 0;
        const kept = await desk.announcing(workOf("run")).add(THREE, NOW, { outside: false, ...{ replaces: old.id, replacesVersion: old.version } });
        expect(kept.id).not.toBe(old.id);
        expect(log).toEqual(["step", "add", "edit", "end"]);
        expect(own).toEqual([kept.id]);
        expect((await liveOf(store)).map((note) => note.text)).toEqual([THREE]);
      },
      own,
    );
  });
});

describe("a note that carries an open attribute replaces the one live note of that attribute at the desk (lab, supersedesInCode)", () => {
  const live = async (store: PlainStore["notes"]): Promise<string[]> => (await store.list({ limit: 50, leaveOutFaded: true })).map((note) => note.text);

  it("the same subject and attribute replaces whatever the words, and an event or another attribute leaves it alone", async () => {
    await setUp(
      "supersede-desk-keyed",
      true,
      async (desk, store) => {
        await store.add("Lives in Porto", NOW - 1000, { outside: false, by: "you", key: "city" });
        await desk.announcing(workOf("turn")).add("Works as a nurse", NOW, { outside: false, key: "job" });
        await desk.announcing(workOf("turn")).add("Had dinner in Lisbon on Friday", NOW, { outside: false, key: "city", claim: "event" });
        expect(await live(store)).toContain("Lives in Porto");
        await desk.announcing(workOf("turn")).add("Moved to Lisbon", NOW, { outside: false, key: "city" });
        expect((await live(store)).filter((text) => /Porto|Lisbon$/u.test(text))).toEqual(["Moved to Lisbon"]);
      },
      true,
    );
  });

  it("an accumulating attribute adds a line", async () => {
    await setUp(
      "supersede-desk-keyed-many",
      true,
      async (desk, store) => {
        await store.add("Allergic to peanuts", NOW - 1000, { outside: false, by: "you", key: "allergy" });
        await desk.announcing(workOf("turn")).add("Allergic to shellfish", NOW, { outside: false, key: "allergy" });
        expect(await live(store)).toHaveLength(2);
      },
      true,
    );
  });
});

describe("a changed fact retires the one live note in its slot at the desk (lab, supersedesInCode)", () => {
  const Old = "my k7q locker at the pool is A1234";
  const New = "they moved me, my k7q locker is now B5678";
  const states = async (store: PlainStore["notes"]): Promise<{ text: string; faded?: true; replacedBy?: number; until?: string }[]> =>
    (await store.list({ limit: 50 })).map(({ text, faded, replacedBy, until }) => ({
      text,
      ...(faded === true ? { faded } : {}),
      ...(replacedBy === undefined ? {} : { replacedBy }),
      ...(until === undefined ? {} : { until }),
    }));

  it.each(["turn", "run"] as const)("a %s's changed locker fades the person's own note behind it, dated today, in the same step", async (cause) => {
    await setUp(
      `supersede-desk-${cause}`,
      true,
      async (desk, store) => {
        logged.length = 0;
        const old = await store.add(Old, NOW - 1000, { outside: false, by: "you" });
        const added = await desk.announcing(workOf(cause)).add(New, NOW, { outside: false });
        const kept = await states(store);
        expect(kept).toContainEqual({ text: Old, faded: true, replacedBy: added.id, until: "2026-11-10" });
        expect(kept.filter((each) => each.faded !== true).map((each) => each.text)).toEqual([New]);
        expect(old.id).not.toBe(added.id);
        expect(logged.filter(([event]) => event === "note.filed")).toEqual([["note.filed", { slot: 1, replaced: 1, by: "code" }]]);
      },
      true,
    );
  });

  it("the turn that said the replaced value is kept as history, and the replacing note's own turn is not (bench update-locker)", async () => {
    const kept: { id: number; seqs: readonly number[] }[] = [];
    const replaced = async (notes: readonly { id: number; seqs: readonly number[] }[]) => {
      kept.push(...notes);
      return true;
    };
    const pairs = [
      ["my T1A3Y57 locker at the pool is A9543", "they moved me, my T1A3Y57 locker is now B9543"],
      ["I set a personal best in the T7JZLGV charity 5K, 27:12", "training for another T7JZLGV charity 5K. my personal best is now 25:50, hoping to beat it"],
    ] as const;
    for (const [name, on, [was, now]] of [
      ["replaced-turns-lab", true, pairs[0]],
      ["replaced-turns-5k", true, pairs[1]],
    ] as const) {
      kept.length = 0;
      await setUp(
        name,
        true,
        async (desk, store) => {
          const old = await store.add(was, NOW - 1000, { outside: false, by: "you", seq: 7 });
          await desk.announcing(workOf("turn")).add(now, NOW, { outside: false, seq: 9 });
          expect(kept).toEqual(on ? [{ id: old.id, seqs: [7] }] : []);
        },
        on,
        { replaced },
      );
    }
  });

  it("a correction's old words are history too: the note's turn is kept as replaced (bench correct-spelling, v-correct)", async () => {
    const kept: { id: number; seqs: readonly number[] }[] = [];
    const replaced = async (notes: readonly { id: number; seqs: readonly number[] }[]) => {
      kept.push(...notes);
      return true;
    };
    for (const [on, text] of [
      [true, "my TKN6IIX dentist is Dr Lee"],
      [true, "my mum's name is TMNZW5WRosa"],
    ] as const) {
      kept.length = 0;
      await setUp(
        `outdated-${String(on)}-${text.length}`,
        true,
        async (desk, store) => {
          const old = await store.add(text, NOW - 1000, { outside: false, by: "you", seq: 7 });
          await desk.outdated(old);
          expect(kept).toEqual(on ? [{ id: old.id, seqs: [7] }] : []);
        },
        on,
        { replaced },
      );
    }
  });

  it.each(["turn", "run"] as const)(
    "a %s that is a model writer of the person's work (addsBeside) retires nothing: its changed locker and its dentist time are saved beside the old notes",
    async (cause) => {
      await setUp(
        `supersede-desk-beside-${cause}`,
        true,
        async (desk, store) => {
          logged.length = 0;
          const old = await store.add(Old, NOW - 1000, { outside: false, by: "you" });
          const dentist = await store.add("You have a dentist appointment Tuesday at 2 pm", NOW - 900, { outside: false, by: "sylo" });
          const writer = desk.announcing({ ...workOf(cause), addsBeside: true });
          const added = await writer.add(New, NOW, { outside: false });
          await writer.add("You have a dentist checkup Tuesday at 4:30 pm", NOW, { outside: false });
          const kept = await states(store);
          expect(kept.filter((each) => each.faded === true)).toEqual([]);
          expect(kept.map((each) => each.text)).toEqual(
            expect.arrayContaining([Old, New, "You have a dentist appointment Tuesday at 2 pm", "You have a dentist checkup Tuesday at 4:30 pm"]),
          );
          expect(new Set([old.id, dentist.id, added.id]).size).toBe(3);
          expect(logged.filter(([event]) => event === "note.filed")).toEqual([]);
        },
        true,
      );
    },
  );

  it("another slot, another place, a scoped note, two candidates, an import, a sweep and an outside turn retire nothing", async () => {
    await setUp(
      "supersede-desk-never",
      true,
      async (desk, store) => {
        await store.add("my k7q gym locker is A1234", NOW - 3000, { outside: false, by: "you" });
        await store.add("I like an aisle seat", NOW - 2000, { outside: false, by: "you" });
        await store.add("seat: middle if nothing else", NOW - 1000, { outside: false, by: "you" });
        const run = desk.announcing(workOf("run"));
        await run.add("the k7q gate code is B5678", NOW, { outside: false });
        await run.add("my k7q pool locker is C9999", NOW, { outside: false });
        await run.add("I want a window seat now", NOW, { outside: false });
        await desk.announcing(workOf("sweep")).add("my k7q gym locker is now D1111", NOW, { outside: false });
        await desk.announcing({ ...workOf("run"), outside: () => true }).add("my k7q gym locker is now E2222", NOW, { outside: true });
        await desk.announcing(workOf("import")).add("my k7q gym locker is now F3333", NOW, { outside: false, by: "import" });
        expect((await states(store)).filter((each) => each.faded === true)).toEqual([]);
      },
      true,
    );
    await setUp(
      "supersede-desk-scoped",
      true,
      async (desk, store) => {
        await store.add("I like an aisle seat", NOW - 1000, { outside: false, by: "you" });
        await desk.announcing(workOf("run")).add("window seat for the March trip only", NOW, { outside: false });
        expect((await states(store)).filter((each) => each.faded === true)).toEqual([]);
      },
      true,
    );
  });
});

describe("the number of the live note that says exactly these words (`exactNote`)", () => {
  it("is the live note's number for the same words (case, spacing and punctuation folded), sensitive notes included, and nothing for another wording", async () => {
    await setUp("one-note-exact", true, async (desk, store) => {
      const plain = await store.add("Dentist checkup Sat Nov 14 at 3 pm, routine cleaning", NOW - 2000, { outside: false, by: "you" });
      const secret = await store.add("the spare key is under the blue pot", NOW - 1000, { outside: false, by: "you", sensitive: true });
      expect(await desk.exactNote("dentist  checkup Sat Nov 14 at 3 PM, routine cleaning.")).toBe(plain.id);
      expect(await desk.exactNote("The spare key is under the blue pot")).toBe(secret.id);
      // another wording of the same fact is not an exact repeat (the desk keeps both), and words no note holds are none
      expect(await desk.exactNote("under the blue pot is the spare key")).toBeUndefined();
      expect(await desk.exactNote("Dentist checkup Sat Nov 14 at 3 pm")).toBeUndefined();
    });
  });
});

describe("a turn's edit says nothing of words that did not change (lab, oneNote)", () => {
  const frames: { readonly type: string; readonly was?: unknown; readonly turn?: string; readonly cause?: string; readonly version?: number }[] = [];
  const extra: Partial<NotesHost> = { broadcast: (frame) => void frames.push(frame as (typeof frames)[number]) };
  const kept = (): (typeof frames)[number][] => frames.filter((frame) => frame.type === "note");

  it("a repeat's source and count with the same words writes no text and tells no `was` and no turn", async () => {
    frames.length = 0;
    await setUp(
      "one-note-same-words-turn",
      true,
      async (desk, store) => {
        const first = await store.add("{user}'s locker is A4.", NOW - 1000, { outside: false, by: "sylo" });
        const edit = await desk.announcing(workOf("turn")).edit(first.id, first.version, { text: first.text, reinforce: true }, NOW, "sylo");
        expect(edit.outcome).toBe("done");
        expect((await store.list({ limit: 5 })).map((note) => note.text)).toEqual(["{user}'s locker is A4."]);
        const [frame] = kept();
        expect(frame?.was).toBeUndefined();
        expect(frame?.turn).toBeUndefined();
      },
      undefined,
      extra,
    );
  });

  it("a filing of the same words by a turn tells no `was` and no turn, and a change of the words tells the old words and the turn", async () => {
    frames.length = 0;
    await setUp(
      "one-note-filing-and-change",
      true,
      async (desk, store) => {
        const first = await store.add("{user}'s locker is A4.", NOW - 1000, { outside: false, by: "sylo" });
        const filed = await desk.announcing(workOf("turn")).edit(first.id, first.version, { topic: "Gym" }, NOW, "sylo");
        expect(filed.outcome).toBe("done");
        const [quiet] = kept();
        expect(quiet?.was).toBeUndefined();
        expect(quiet?.turn).toBeUndefined();
        const now = filed.outcome === "done" ? filed.note : first;
        const changed = await desk.announcing(workOf("turn")).edit(now.id, now.version, { text: "{user}'s locker is B12." }, NOW + 1, "sylo");
        expect(changed.outcome).toBe("done");
        const loud = kept().at(-1);
        expect(loud?.turn).toBe("t-1");
        expect(JSON.stringify(loud?.was)).toContain("A4");
      },
      undefined,
      extra,
    );
  });
});

describe("a correction's edit is tried again once when only the version moved, and is never reported made when it was lost (lab)", () => {
  const Dentist = "The person's dentist is Dr Park.";
  const settle = async (store: PlainStore["notes"], id: number, between: (note: Note) => Promise<void>) => {
    let injected = false;
    const done = await editWithRetry(
      async () => (await store.list({ limit: 1, offset: 0, before: id + 1 }))[0],
      async (note) => {
        // A write that lands between the keeper's read and its edit: the sweep filing or citing the same note.
        if (!injected) {
          injected = true;
          await between(note);
        }
        return store.edit(note.id, note.version, { text: "The person's dentist is Dr Leigh." }, NOW, "sylo");
      },
    );
    return { done, held: (await store.list({ limit: 1, offset: 0, before: id + 1 }))[0]?.text };
  };

  it("a sweep edit between the read and the edit moves the version: the note ends at Dr Leigh after one retry", async () => {
    await setUp("note-edit-retry-version", true, async (_desk, store) => {
      const note = await store.add(Dentist, NOW - 1000, { outside: false, by: "sylo" });
      const { done, held } = await settle(store, note.id, async (seen) => {
        await store.edit(seen.id, seen.version, { reinforce: true }, NOW, "sylo");
      });
      expect(done).toEqual({ outcome: "edited", retried: true });
      expect(held).toBe("The person's dentist is Dr Leigh.");
    });
  });

  it("a second change of the words fails closed: conflict, and the note is as the sweep left it", async () => {
    await setUp("note-edit-retry-words", true, async (_desk, store) => {
      const note = await store.add(Dentist, NOW - 1000, { outside: false, by: "sylo" });
      const { done, held } = await settle(store, note.id, async (seen) => {
        await store.edit(seen.id, seen.version, { text: "The person's dentist is Dr Lee." }, NOW, "sylo");
      });
      expect(done).toEqual({ outcome: "conflict", reason: "changed" });
      expect(held).toBe("The person's dentist is Dr Lee.");
    });
  });

  it("a write that wins the second try too is a conflict, never an edit", async () => {
    await setUp("note-edit-retry-twice", true, async (_desk, store) => {
      const note = await store.add(Dentist, NOW - 1000, { outside: false, by: "sylo" });
      const done = await editWithRetry(
        async () => (await store.list({ limit: 1, offset: 0, before: note.id + 1 }))[0],
        async (seen) => {
          await store.edit(seen.id, seen.version, { reinforce: true }, NOW, "sylo");
          return store.edit(seen.id, seen.version, { text: "The person's dentist is Dr Leigh." }, NOW, "sylo");
        },
      );
      expect(done).toEqual({ outcome: "conflict", reason: "retry" });
    });
  });
});

describe("the note a turn touched is found by its id, set after the write (lab)", () => {
  it("the desk tells a turn's work the id of each note it adds, once it is written", async () => {
    await setUp("touched-by-id-add", true, async (desk, store) => {
      const wrote: { id: number; seq: number | undefined }[] = [];
      const added = await desk
        .announcing({ ...workOf("turn"), wrote: (id, seq) => wrote.push({ id, seq }) })
        .add("The person's flight is Delta 123.", NOW, { outside: false });
      expect(wrote).toEqual([{ id: added.id, seq: undefined }]);
      expect((await store.list({ limit: 5 })).map((each) => each.id)).toEqual([added.id]);
    });
  });

  it("the record names the note by id after upkeep refiled it and moved its time: found, and not found past its life, in another thread; a sensitive note is found like any other", () => {
    const held = { thread: "", seq: 4, at: NOW, id: 20 };
    const now = { thread: "", before: 6, at: NOW + 60_000, life: 30 * 60_000 };
    const refiled = [{ id: 19 }, { id: 20 }];
    expect(touchedId(held, now, refiled)).toBe(20);
    expect(touchedId(held, { ...now, at: NOW + 31 * 60_000 }, refiled)).toBeUndefined();
    expect(touchedId(held, { ...now, thread: "side" }, refiled)).toBeUndefined();
    expect(touchedId(held, { ...now, before: 4 }, refiled)).toBeUndefined();
    const sensitive = [{ id: 20, sensitive: true }];
    expect(touchedId(held, now, sensitive)).toBe(20);
    expect(touchedId({ thread: "", seq: 4, at: NOW }, now, refiled)).toBeUndefined();
  });
});
